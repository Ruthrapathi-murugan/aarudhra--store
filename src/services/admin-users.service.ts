import "server-only";
import { Types } from "mongoose";
import { connectDB } from "@/lib/mongodb";
import { AppError, badRequest, conflict, forbidden, notFound, serviceUnavailable } from "@/lib/errors";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { hashPassword, hmacHash, randomNumericCode, safeEqual, verifyPassword } from "@/lib/security/crypto";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { verifyFirebaseStaffToken } from "@/lib/firebase-verify";
import { getFirebaseAdminAuth } from "@/lib/firebase-admin";
import type { CurrentAdmin } from "@/lib/auth/admin-session";
import { revokeAdminSessions } from "@/lib/auth/admin-session";
import { assignableRoles, type StaffRole } from "@/lib/permissions";
import { AdminUser } from "@/models/AdminUser";
import { AdminPasswordResetChallenge } from "@/models/AdminPasswordResetChallenge";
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
 * decides the role. Password recovery synchronizes both Firebase and the store.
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

const RESET_CODE_TTL_MS = 10 * 60_000;
const RESET_RESEND_COOLDOWN_MS = 60_000;
const RESET_MAX_ATTEMPTS = 5;

function requireAdminPasswordResetConfig() {
  const env = getEnv();
  if (
    !env.RESEND_API_KEY ||
    !env.RESEND_FROM_EMAIL ||
    !env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    !env.FIREBASE_ADMIN_CLIENT_EMAIL ||
    !env.FIREBASE_ADMIN_PRIVATE_KEY
  ) {
    throw serviceUnavailable("Admin password recovery is not configured for this store.");
  }
  return env;
}

function resetCodeHash(adminId: string, code: string) {
  return hmacHash(`admin-password-reset:${adminId}:${code}`, getEnv().AUTH_SECRET);
}

async function sendAdminResetCode(to: string, code: string) {
  const env = requireAdminPasswordResetConfig();
  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL,
        to: [to],
        subject: `${env.NEXT_PUBLIC_STORE_NAME} admin password reset code`,
        text: `Your admin password reset code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
        html: `<p>Your admin password reset code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:5px">${code}</p><p>It expires in 10 minutes. If you did not request this, ignore this email.</p>`,
      }),
    });
  } catch (err) {
    logger.error("Resend admin password reset request failed", { errorName: err instanceof Error ? err.name : "UnknownError" });
    throw new AppError(502, "PASSWORD_RESET_SEND_FAILED", "We couldn't send the reset code. Please try again later.");
  }

  if (!response.ok) {
    logger.error("Resend admin password reset request failed", { httpStatus: response.status });
    throw new AppError(502, "PASSWORD_RESET_SEND_FAILED", "We couldn't send the reset code. Please try again later.");
  }
}

/** Sends an OTP only for an active staff account; callers always return a generic response. */
export async function requestAdminPasswordReset(email: string, ip: string) {
  const env = requireAdminPasswordResetConfig();
  await connectDB();

  const normalizedEmail = email.trim().toLowerCase();
  await enforceRateLimit(
    `admin-password-reset:email:${hmacHash(normalizedEmail, env.AUTH_SECRET)}`,
    5,
    60 * 60,
    "Too many reset requests. Please try again later.",
  );

  const admin = await AdminUser.findOne({ email: normalizedEmail, status: "active" }).select("email").lean();
  if (!admin) return;

  const now = new Date();
  const pending = await AdminPasswordResetChallenge.findOne({
    adminId: admin._id,
    consumedAt: { $exists: false },
    invalidatedAt: { $exists: false },
    expiresAt: { $gt: now },
  })
    .sort({ createdAt: -1 })
    .lean();
  if (pending && pending.resendAfter > now) return;

  await AdminPasswordResetChallenge.updateMany(
    { adminId: admin._id, consumedAt: { $exists: false }, invalidatedAt: { $exists: false } },
    { $set: { invalidatedAt: now } },
  );

  const code = randomNumericCode();
  const challenge = await AdminPasswordResetChallenge.create({
    adminId: admin._id,
    otpHash: resetCodeHash(String(admin._id), code),
    attemptCount: 0,
    maxAttempts: RESET_MAX_ATTEMPTS,
    expiresAt: new Date(now.getTime() + RESET_CODE_TTL_MS),
    resendAfter: new Date(now.getTime() + RESET_RESEND_COOLDOWN_MS),
    ip,
  });

  try {
    await sendAdminResetCode(admin.email, code);
  } catch (err) {
    await AdminPasswordResetChallenge.updateOne({ _id: challenge._id }, { $set: { invalidatedAt: new Date() } });
    throw err;
  }
}

/** Verifies an emailed OTP, updates Firebase and MongoDB, then invalidates all sessions. */
export async function confirmAdminPasswordReset(input: { email: string; code: string; password: string }) {
  requireAdminPasswordResetConfig();
  await connectDB();

  const admin = await AdminUser.findOne({ email: input.email.trim().toLowerCase(), status: "active" }).select("+passwordHash");
  if (!admin) throw new AppError(400, "OTP_EXPIRED", "This reset code is invalid or expired. Request a new code.");

  const now = new Date();
  const candidate = await AdminPasswordResetChallenge.findOne({
    adminId: admin._id,
    consumedAt: { $exists: false },
    invalidatedAt: { $exists: false },
    expiresAt: { $gt: now },
  })
    .sort({ createdAt: -1 });
  if (!candidate) throw new AppError(400, "OTP_EXPIRED", "This reset code is invalid or expired. Request a new code.");
  if (candidate.processingAt) throw new AppError(409, "RESET_IN_PROGRESS", "A reset is already in progress. Please try again shortly.");

  const matches = safeEqual(candidate.otpHash, resetCodeHash(String(admin._id), input.code));
  const claimChanges = matches
    ? { $inc: { attemptCount: 1 }, $set: { processingAt: now } }
    : {
        $inc: { attemptCount: 1 },
        ...(candidate.attemptCount + 1 >= candidate.maxAttempts ? { $set: { invalidatedAt: now } } : {}),
      };
  const claimed = await AdminPasswordResetChallenge.findOneAndUpdate(
    {
      _id: candidate._id,
      attemptCount: candidate.attemptCount,
      consumedAt: { $exists: false },
      invalidatedAt: { $exists: false },
      processingAt: { $exists: false },
      expiresAt: { $gt: now },
    },
    claimChanges,
    { new: true },
  );
  if (!claimed) throw new AppError(409, "RESET_IN_PROGRESS", "This reset code is already being used. Please try again shortly.");

  if (!matches) {
    const attemptsRemaining = Math.max(0, candidate.maxAttempts - claimed.attemptCount);
    throw new AppError(
      attemptsRemaining === 0 ? 429 : 400,
      attemptsRemaining === 0 ? "RATE_LIMITED" : "OTP_INCORRECT",
      attemptsRemaining === 0 ? "Too many incorrect codes. Request a new code." : "The code is incorrect.",
      { attemptsRemaining },
    );
  }

  try {
    const newPasswordHash = await hashPassword(input.password);
    const firebaseAuth = getFirebaseAdminAuth();
    const firebaseUser = await firebaseAuth.getUserByEmail(admin.email);
    await firebaseAuth.updateUser(firebaseUser.uid, { password: input.password });
    await firebaseAuth.revokeRefreshTokens(firebaseUser.uid);

    const updated = await AdminUser.updateOne(
      { _id: admin._id, status: "active" },
      {
        $set: { passwordHash: newPasswordHash, passwordChangedAt: new Date(), failedLoginCount: 0 },
        $unset: { lockedUntil: 1 },
      },
    );
    if (updated.modifiedCount !== 1) throw new AppError(409, "ADMIN_CHANGED", "The staff account changed during reset. Please request a new code.");

    await revokeAdminSessions(admin._id);
    await audit(null, "admin.password_reset", "admin", admin._id, { method: "email_otp" });

    const consumed = await AdminPasswordResetChallenge.updateOne(
      { _id: claimed._id, processingAt: claimed.processingAt },
      { $set: { consumedAt: new Date() }, $unset: { processingAt: 1 } },
    );
    if (consumed.modifiedCount !== 1) throw new AppError(409, "RESET_IN_PROGRESS", "The reset could not be completed. Please try the code again.");
  } catch (err) {
    try {
      await AdminPasswordResetChallenge.updateOne({ _id: claimed._id, processingAt: claimed.processingAt }, { $unset: { processingAt: 1 } });
    } catch (releaseError) {
      logger.error("Could not release admin password reset challenge", {
        challengeId: String(claimed._id),
        errorName: releaseError instanceof Error ? releaseError.name : "UnknownError",
      });
    }
    if (err instanceof AppError) throw err;
    const code = (err as { code?: string })?.code;
    logger.error("Admin password reset did not complete", { providerCode: typeof code === "string" ? code : "UNKNOWN" });
    throw new AppError(502, "PASSWORD_RESET_FAILED", "We couldn't finish resetting your password. Try the same code again or contact the store owner.");
  }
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
  if (input.role) target.role = changes.role = input.role;
  if (input.status) target.status = changes.status = input.status;
  if (input.password) {
    target.passwordHash = await hashPassword(input.password);
    target.passwordChangedAt = new Date();
    changes.password = "changed";
  }
  await target.save();
  if (input.status === "disabled" || input.password || input.role) await revokeAdminSessions(target._id);
  await audit(actor, "admin.update", "admin", target._id, changes);
  return target;
}
