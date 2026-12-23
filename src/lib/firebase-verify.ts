import "server-only";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { getEnv } from "@/lib/env";
import { AppError } from "@/lib/errors";

/**
 * Verifies a Firebase Authentication ID token (RS256) against Google's published
 * keys, per https://firebase.google.com/docs/auth/admin/verify-id-tokens — without
 * the Admin SDK or a service-account key.
 */
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

let jwks: JWTVerifyGetKey = createRemoteJWKSet(new URL(JWKS_URL), { cacheMaxAge: 6 * 60 * 60 * 1000 });

/** Tests only. */
export function setFirebaseKeysForTests(keys: JWTVerifyGetKey | null) {
  jwks = keys ?? createRemoteJWKSet(new URL(JWKS_URL));
}

export type FirebaseIdentity =
  | { provider: "phone"; uid: string; phoneNumber: string }
  | { provider: "google"; uid: string; email: string; name: string };

const invalidToken = () => new AppError(401, "INVALID_TOKEN", "Sign-in could not be verified. Please try again.");

/** Checks signature, project, freshness and subject; returns the payload and its sign-in provider. */
async function verifyFreshToken(idToken: string) {
  const projectId = getEnv().NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!projectId) throw new AppError(503, "NOT_CONFIGURED", "Sign-in is not configured.");

  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, jwks, {
      algorithms: ["RS256"],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      maxTokenAge: "10 minutes", // only accept a freshly completed sign-in
      clockTolerance: 30,
    }));
  } catch {
    throw invalidToken();
  }

  const authTime = typeof payload.auth_time === "number" ? payload.auth_time : 0;
  if (!payload.sub || authTime * 1000 > Date.now() + 30_000) throw invalidToken();
  const signInProvider = (payload.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider;
  return { payload, signInProvider, uid: payload.sub };
}

/** Customer sign-in: Firebase phone or Google tokens only. */
export async function verifyFirebaseToken(idToken: string): Promise<FirebaseIdentity> {
  const { payload, signInProvider, uid } = await verifyFreshToken(idToken);

  if (signInProvider === "phone") {
    const phone = typeof payload.phone_number === "string" ? payload.phone_number : "";
    if (!phone) throw invalidToken();
    return { provider: "phone", uid, phoneNumber: phone };
  }

  if (signInProvider === "google.com") {
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    // Only accept Google accounts whose email Google itself has verified.
    if (!email || payload.email_verified !== true) throw invalidToken();
    const name = typeof payload.name === "string" ? payload.name.slice(0, 100) : "";
    return { provider: "google", uid, email, name };
  }

  throw invalidToken();
}

/**
 * Staff sign-in: Firebase email/password tokens only. The email must be verified,
 * otherwise anyone could register a Firebase account under a staff member's email.
 */
export async function verifyFirebaseStaffToken(idToken: string): Promise<{ uid: string; email: string }> {
  const { payload, signInProvider, uid } = await verifyFreshToken(idToken);
  if (signInProvider !== "password") throw invalidToken();
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (!email) throw invalidToken();
  if (payload.email_verified !== true) {
    throw new AppError(401, "EMAIL_NOT_VERIFIED", "Verify your email first: open the link we emailed you, then sign in again.");
  }
  return { uid, email };
}

/** Back-compat helper for phone-only callers. */
export async function verifyFirebasePhoneToken(idToken: string) {
  const id = await verifyFirebaseToken(idToken);
  if (id.provider !== "phone") throw invalidToken();
  return { phoneNumber: id.phoneNumber, uid: id.uid };
}
