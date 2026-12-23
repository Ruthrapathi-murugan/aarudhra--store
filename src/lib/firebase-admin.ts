import "server-only";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { ConfigurationError, getEnv } from "@/lib/env";

export type FirebaseAdminAuth = {
  getUserByEmail(email: string): Promise<{ uid: string; email?: string }>;
  updateUser(uid: string, properties: { password: string }): Promise<unknown>;
  revokeRefreshTokens(uid: string): Promise<void>;
};

let testAuth: FirebaseAdminAuth | undefined;

export function setFirebaseAdminAuthForTests(auth?: FirebaseAdminAuth) {
  testAuth = auth;
}

export function getFirebaseAdminAuth(): FirebaseAdminAuth {
  if (testAuth) return testAuth;

  const env = getEnv();
  if (!env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || !env.FIREBASE_ADMIN_CLIENT_EMAIL || !env.FIREBASE_ADMIN_PRIVATE_KEY) {
    throw new ConfigurationError("Owner-managed password changes require Firebase Admin credentials and the Firebase project ID.");
  }

  const appName = "admin-password-recovery";
  const app =
    getApps().find((candidate) => candidate.name === appName) ??
    initializeApp(
      {
        projectId: env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        credential: cert({
          projectId: env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
          clientEmail: env.FIREBASE_ADMIN_CLIENT_EMAIL,
          privateKey: env.FIREBASE_ADMIN_PRIVATE_KEY.replace(/\\n/g, "\n"),
        }),
      },
      appName,
    );

  return getAuth(app);
}
