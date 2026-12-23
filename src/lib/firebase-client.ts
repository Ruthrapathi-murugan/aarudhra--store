"use client";

import type { ConfirmationResult, RecaptchaVerifier } from "firebase/auth";

export type FirebaseWebConfig = { apiKey: string; authDomain: string; projectId: string; appId?: string };

/**
 * Firebase Phone Auth for the login page. The SDK is imported lazily so it never
 * weighs down other pages. Firebase sends the SMS, enforces code expiry/attempts and
 * runs invisible reCAPTCHA; we only keep its ID token long enough to exchange it for
 * the store's own session.
 */
async function getAuthInstance(config: FirebaseWebConfig) {
  const [{ initializeApp, getApps }, { getAuth }] = await Promise.all([import("firebase/app"), import("firebase/auth")]);
  const app = getApps().find((candidate) => candidate.name === "admin-auth") ?? initializeApp(config, "admin-auth");
  const auth = getAuth(app);
  auth.languageCode = "en";
  return auth;
}

let verifier: RecaptchaVerifier | null = null;

export async function sendFirebaseOtp(config: FirebaseWebConfig, phoneE164: string, recaptchaContainerId: string): Promise<ConfirmationResult> {
  const auth = await getAuthInstance(config);
  const { RecaptchaVerifier, signInWithPhoneNumber } = await import("firebase/auth");
  if (!verifier) verifier = new RecaptchaVerifier(auth, recaptchaContainerId, { size: "invisible" });
  try {
    return await signInWithPhoneNumber(auth, phoneE164, verifier);
  } catch (err) {
    // A used/expired reCAPTCHA must be recreated before the next attempt.
    verifier.clear();
    verifier = null;
    throw err;
  }
}

export async function confirmFirebaseOtp(confirmation: ConfirmationResult, code: string, config: FirebaseWebConfig): Promise<string> {
  const cred = await confirmation.confirm(code);
  const idToken = await cred.user.getIdToken();
  // The store uses its own session cookie; drop the Firebase browser session.
  const auth = await getAuthInstance(config);
  await auth.signOut().catch(() => undefined);
  return idToken;
}

/* ------------------------------ Google sign-in ------------------------------ */

const REDIRECT_FLAG = "aas_google_redirect";

async function tokenAndSignOut(config: FirebaseWebConfig, user: { getIdToken: () => Promise<string> }) {
  const idToken = await user.getIdToken();
  // The store uses its own session cookie; drop the Firebase browser session.
  const auth = await getAuthInstance(config);
  await auth.signOut().catch(() => undefined);
  return idToken;
}

async function googleProvider() {
  const { GoogleAuthProvider } = await import("firebase/auth");
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}

/** Google account picker in a popup; returns a Firebase ID token for the server. */
export async function signInWithGoogle(config: FirebaseWebConfig): Promise<string> {
  const auth = await getAuthInstance(config);
  const { signInWithPopup } = await import("firebase/auth");
  const cred = await signInWithPopup(auth, await googleProvider());
  return tokenAndSignOut(config, cred.user);
}

/** Fallback for browsers that block popups: full-page redirect to Google. */
export async function startGoogleRedirect(config: FirebaseWebConfig) {
  const auth = await getAuthInstance(config);
  const { signInWithRedirect } = await import("firebase/auth");
  try {
    sessionStorage.setItem(REDIRECT_FLAG, "1");
  } catch {
    /* ignore */
  }
  await signInWithRedirect(auth, await googleProvider());
}

/** After returning from a Google redirect, returns the ID token (or null if none pending). */
export async function completeGoogleRedirect(config: FirebaseWebConfig): Promise<string | null> {
  let pending = false;
  try {
    pending = sessionStorage.getItem(REDIRECT_FLAG) === "1";
    sessionStorage.removeItem(REDIRECT_FLAG);
  } catch {
    /* ignore */
  }
  if (!pending) return null; // avoid loading Firebase on every visit to the login page
  const auth = await getAuthInstance(config);
  const { getRedirectResult } = await import("firebase/auth");
  const result = await getRedirectResult(auth);
  return result ? tokenAndSignOut(config, result.user) : null;
}

/* ------------------------- Staff email/password sign-in ------------------------- */

/** Link shown after the user finishes on Firebase's email verification page. */
function backToAdminLogin() {
  return { url: `${window.location.origin}/admin/login` };
}

/** Retries without the "continue" link if this domain isn't in Firebase's Authorized domains yet. */
async function withContinueFallback(send: (settings?: { url: string }) => Promise<void>) {
  try {
    await send(backToAdminLogin());
  } catch (err) {
    const code = (err as { code?: string })?.code ?? "";
    if (!["auth/unauthorized-continue-uri", "auth/invalid-continue-uri", "auth/missing-continue-uri"].includes(code)) throw err;
    await send();
  }
}

/**
 * Signs in to the staff member's Firebase email/password account and returns its ID
 * token. If the email isn't verified yet, Firebase emails a verification link instead.
 */
export async function signInStaffWithPassword(config: FirebaseWebConfig, email: string, password: string): Promise<{ idToken: string } | { unverified: true }> {
  const auth = await getAuthInstance(config);
  const { signInWithEmailAndPassword, sendEmailVerification } = await import("firebase/auth");
  const cred = await signInWithEmailAndPassword(auth, email, password);
  if (!cred.user.emailVerified) {
    // Firebase throttles repeat emails; the user just gets the earlier link.
    await withContinueFallback((s) => sendEmailVerification(cred.user, s)).catch(() => undefined);
    await auth.signOut().catch(() => undefined);
    return { unverified: true };
  }
  return { idToken: await tokenAndSignOut(config, cred.user) };
}

/** Requests a Firebase password-reset email for an admin login email. */
export async function sendStaffPasswordResetEmail(config: FirebaseWebConfig, email: string): Promise<void> {
  const auth = await getAuthInstance(config);
  const { sendPasswordResetEmail } = await import("firebase/auth");
  await sendPasswordResetEmail(auth, email, {
    url: new URL("/admin/login", window.location.origin).toString(),
  });
}

/** Validates a reset code and returns the Firebase account email without consuming the code. */
export async function verifyStaffPasswordResetCode(config: FirebaseWebConfig, code: string): Promise<string> {
  const auth = await getAuthInstance(config);
  const { verifyPasswordResetCode } = await import("firebase/auth");
  return verifyPasswordResetCode(auth, code);
}

/** Completes the Firebase password reset for a previously verified reset code. */
export async function confirmStaffPasswordReset(config: FirebaseWebConfig, code: string, password: string): Promise<void> {
  const auth = await getAuthInstance(config);
  const { confirmPasswordReset } = await import("firebase/auth");
  await confirmPasswordReset(auth, code, password);
}

/** Gives reset-code failures distinct messages instead of treating every failure as expiry. */
export function staffPasswordResetErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? "";
  const map: Record<string, string> = {
    "auth/expired-action-code": "This reset link has expired. Request a new reset email.",
    "auth/invalid-action-code": "This reset link is invalid or has already been used. Request a new reset email.",
    "auth/weak-password": "Choose a stronger password.",
    "auth/user-disabled": "This staff account has been disabled in Firebase.",
    "auth/user-not-found": "This reset link is no longer valid. Request a new reset email.",
    "auth/network-request-failed": "Network error. Check your connection and try again.",
    "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
    "auth/invalid-api-key": "Firebase reset is misconfigured. Check the Firebase web API key.",
    "auth/app-not-authorized": "This app is not authorized for Firebase reset. Check the Firebase project settings.",
  };
  return map[code] ?? "We couldn't complete this password reset. Please try again or request a new reset email.";
}

/** Friendly messages for the staff email/password flows. */
export function staffFirebaseErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? "";
  const map: Record<string, string> = {
    "auth/invalid-email": "Enter a valid email address.",
    "auth/missing-email": "Enter your staff email.",
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/wrong-password": "Incorrect email or password.",
    "auth/user-not-found": "Incorrect email or password.",
    "auth/user-disabled": "This staff login has been disabled in Firebase.",
    "auth/operation-not-allowed": "Email/password sign-in is not enabled in Firebase (Authentication → Sign-in method).",
    "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
    "auth/network-request-failed": "Network error. Check your connection and try again.",
    "auth/invalid-api-key": "Firebase sign-in is misconfigured. Check the Firebase web API key.",
    "auth/app-not-authorized": "This app is not authorized for Firebase sign-in. Check the Firebase project settings.",
    "auth/unauthorized-domain": "This website address is not authorised for sign-in yet (add it in Firebase → Authentication → Authorized domains).",
    "auth/configuration-not-found": "Email/password sign-in is not configured for this Firebase project.",
    "auth/unauthorized-continue-uri": "The reset return URL is not authorized in Firebase Authentication settings.",
    "auth/invalid-continue-uri": "The reset return URL is invalid. Check the deployed site URL.",
  };
  return map[code] ?? firebaseErrorMessage(err);
}

/** Maps Firebase error codes to friendly messages. */
export function firebaseErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? "";
  const map: Record<string, string> = {
    "auth/invalid-phone-number": "Please enter a valid 10-digit mobile number.",
    "auth/too-many-requests": "Too many attempts. Please wait a while and try again.",
    "auth/quota-exceeded": "OTP service is busy right now. Please try again later.",
    "auth/invalid-verification-code": "Incorrect OTP. Please check the code and try again.",
    "auth/code-expired": "This OTP has expired. Please request a new one.",
    "auth/missing-verification-code": "Enter the 6-digit code.",
    "auth/captcha-check-failed": "Security check failed. Please refresh the page and try again.",
    "auth/network-request-failed": "Network error. Check your connection and try again.",
    "auth/operation-not-allowed": "Phone sign-in is not enabled for this store yet.",
    "auth/billing-not-enabled": "Phone sign-in is not enabled for this store yet.",
    "auth/unauthorized-domain": "This website address is not authorised for sign-in yet (add it in Firebase → Authentication → Authorized domains).",
    "auth/configuration-not-found": "Sign-in is not enabled for this store yet.",
    "auth/popup-closed-by-user": "Sign-in was cancelled.",
    "auth/cancelled-popup-request": "Sign-in was cancelled.",
    "auth/account-exists-with-different-credential": "This email is already linked to another sign-in method.",
    "auth/user-disabled": "This Google account has been disabled.",
  };
  return map[code] ?? "We couldn't complete sign-in. Please try again.";
}
