import "server-only";
import { Types } from "mongoose";
import { connectDB } from "@/lib/mongodb";
import { AppError, badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { hashPassword, verifyPassword } from "@/lib/security/crypto";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { verifyFirebaseStaffToken } from "@/lib/firebase-verify";
import type { FirebaseAdminAuth } from "@/lib/firebase-admin";
import type { CurrentAdmin } from "@/lib/auth/admin-session";
import { revokeAdminSessions } from "@/lib/auth/admin-session";
import { assignableRoles, type StaffRole } from "@/lib/permissions";
import { AdminUser } from "@/models/AdminUser";
import { audit } from "./audit.service";

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
// Pre-computed scrypt hash of a random string; verifying against it keeps timing
// similar whether or not the email exists.
let dummyHash: string | null = null;

const INVALID = () => new AppError(401, "INVALID_CREDENTIALS", "Incorrect username or password.");

/** `login` is either the account's email or its username (already trimmed + lower-cased). */
export async function authenticateAdmin(login: string, password: string, ip: string) {
  await connectDB();
  await enforceRateLimit(`admin-login:ip:${ip}`, 20, 15 * 60, "Too many sign-in attempts. Please wait 15 minutes.");
  await enforceRateLimit(`admin-login:id:${login}`, 10, 15 * 60, "Too many sign-in attempts. Please wait 15 minutes.");

  const admin = await AdminUser.findOne(login.includes("@") ? { email: login } : { username: login }).select("+passwordHash");
  if (!admin) {
    dummyHash ??= await hashPassword(`dummy-${Math.random()}`);
    await verifyPassword(password, dummyHash);
    throw INVALID();
  }
  if (admin.lockedUntil && admin.lockedUntil > new Date()) {
    throw new AppError(423, "LOCKED", "This account is temporarily locked after repeated failed sign-ins. Try again later.");
  }
  const ok = await verifyPassword(password, admin.passwordHash);
  if (!ok) {
    const failed = (admin.failedLoginCount ?? 0) + 1;
    await AdminUser.updateOne(
      { _id: admin._id },
      {
        $set: {
          failedLoginCount: failed >= MAX_FAILED ? 0 : failed,
          ...(failed >= MAX_FAILED ? { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } : {}),
        },
      },
    );
    if (failed >= MAX_FAILED) await audit({ id: String(admin._id), name: admin.name, role: admin.role as StaffRole, ip }, "admin.locked", "admin", admin._id, {});
    throw INVALID();
  }
  if (admin.status !== "active") throw INVALID();

  await AdminUser.updateOne({ _id: admin._id }, { $set: { failedLoginCount: 0, lastLoginAt: new Date() }, $unset: { lockedUntil: 1 } });
  await audit({ id: String(admin._id), name: admin.name, role: admin.role as StaffRole, ip }, "admin.login", "admin", admin._id, {});
  return admin;
}

/**
 * Sign-in with the staff member's Firebase email/password account. Firebase checks the
 * password; the store matches the verified email to an active staff account, which still
 * decides the role. Owner-managed password changes update both Firebase and the store.
 */
export async function authenticateAdminWithFirebase(idToken: string, ip: string) {
  await connectDB();
  await enforceRateLimit(`admin-login:ip:${ip}`, 20, 15 * 60, "Too many sign-in attempts. Please wait 15 minutes.");
  const { email } = await verifyFirebaseStaffToken(idToken);

  const admin = await AdminUser.findOne({ email, status: "active" });
  if (!admin) throw forbidden(`${email} isn't linked to an active staff account.`);

  // Firebase has its own brute-force protection; a good sign-in clears the store-password lockout.
  await AdminUser.updateOne({ _id: admin._id }, { $set: { failedLoginCount: 0, lastLoginAt: new Date() }, $unset: { lockedUntil: 1 } });
  await audit({ id: String(admin._id), name: admin.name, role: admin.role as StaffRole, ip }, "admin.login", "admin", admin._id, { method: "firebase" });
  return admin;
}

export async function listAdmins() {
  await connectDB();
  return AdminUser.find().sort({ createdAt: 1 }).lean();
}

export async function createAdminUser(
  input: { name: string; email: string; role: StaffRole; password: string },
  actor: CurrentAdmin | null,
) {
  await connectDB();
  if (actor && !assignableRoles(actor.role).includes(input.role)) throw forbidden("You can't assign this role.");
  if (await AdminUser.exists({ email: input.email })) throw conflict("A staff account with this email already exists.", { field: "email" });
  const admin = await AdminUser.create({
    name: input.name,
    email: input.email,
    role: input.role,
    passwordHash: await hashPassword(input.password),
    passwordChangedAt: new Date(),
    createdBy: actor ? new Types.ObjectId(actor.id) : undefined,
  });
  await audit(actor, "admin.create", "admin", admin._id, { email: admin.email, role: admin.role });
  return admin;
}

export async function updateAdminUser(
  id: string,
  input: { role?: StaffRole; status?: "active" | "disabled"; password?: string },
  actor: CurrentAdmin,
) {
  await connectDB();
  const target = await AdminUser.findById(id);
  if (!target) throw notFound("Staff account not found.");
  if (input.password && actor.role !== "owner") throw forbidden("Only an owner can change a staff password.");
  if (String(target._id) === actor.id && (input.role || input.status === "disabled")) {
    throw badRequest("You can't change your own role or disable your own account.");
  }
  if (input.role && !assignableRoles(actor.role).includes(input.role)) throw forbidden("You can't assign this role.");

  // Never leave the store without an active owner.
  if ((input.role && input.role !== "owner") || input.status === "disabled") {
    if (target.role === "owner") {
      const owners = await AdminUser.countDocuments({ role: "owner", status: "active", _id: { $ne: target._id } });
      if (owners === 0) throw badRequest("At least one active owner account is required.");
    }
  }
  const changes: Record<string, unknown> = {};
  let firebaseAuth: FirebaseAdminAuth | undefined;
  let firebaseUid: string | undefined;
  if (input.role) target.role = changes.role = input.role;
  if (input.status) target.status = changes.status = input.status;
  if (input.password) {
    const passwordHash = await hashPassword(input.password);
    const { getFirebaseAdminAuth } = await import("@/lib/firebase-admin");
    firebaseAuth = getFirebaseAdminAuth();
    let firebaseUser: Awaited<ReturnType<typeof firebaseAuth.getUserByEmail>>;
    try {
      firebaseUser = await firebaseAuth.getUserByEmail(target.email);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "auth/user-not-found") {
        throw new AppError(409, "FIREBASE_ACCOUNT_NOT_FOUND", "Create the matching Firebase account before changing this password.");
      }
      logger.error("Could not find the staff member's Firebase account", { providerCode: typeof code === "string" ? code : "UNKNOWN" });
      throw new AppError(502, "FIREBASE_PASSWORD_UPDATE_FAILED", "We couldn't verify the Firebase account. No password was changed.");
    }

    try {
      await firebaseAuth.updateUser(firebaseUser.uid, { password: input.password });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      logger.error("Firebase staff password update failed", { providerCode: typeof code === "string" ? code : "UNKNOWN" });
      throw new AppError(502, "FIREBASE_PASSWORD_UPDATE_FAILED", "Firebase couldn't update this password. The store password was not changed.");
    }
    firebaseUid = firebaseUser.uid;
    target.passwordHash = passwordHash;
    target.passwordChangedAt = new Date();
    changes.password = "changed";
  }
  try {
    await target.save();
  } catch (err) {
    if (firebaseUid) {
      logger.error("MongoDB password update failed after Firebase password changed", {
        adminId: String(target._id),
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      throw new AppError(502, "PASSWORD_SYNC_FAILED", "Firebase was updated, but the store password wasn't. Retry the same password or contact an owner.");
    }
    throw err;
  }
  let firebaseSessionsNotRevoked = false;
  if (firebaseAuth && firebaseUid) {
    try {
      await firebaseAuth.revokeRefreshTokens(firebaseUid);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      logger.error("Firebase sessions could not be revoked after password update", { providerCode: typeof code === "string" ? code : "UNKNOWN" });
      firebaseSessionsNotRevoked = true;
    }
  }
  if (input.status === "disabled" || input.password || input.role) await revokeAdminSessions(target._id);
  await audit(actor, "admin.update", "admin", target._id, changes);
  if (firebaseSessionsNotRevoked) {
    throw new AppError(502, "PASSWORD_SESSION_REVOCATION_FAILED", "Both passwords were updated, but Firebase sessions couldn't be revoked. Retry the password change.");
  }
  return target;
}
