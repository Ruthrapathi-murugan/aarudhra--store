import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const firebaseMocks = vi.hoisted(() => ({
  getApps: vi.fn(),
  initializeApp: vi.fn(),
  getAuth: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  verifyPasswordResetCode: vi.fn(),
  confirmPasswordReset: vi.fn(),
}));

vi.mock("firebase/app", () => ({
  getApps: firebaseMocks.getApps,
  initializeApp: firebaseMocks.initializeApp,
}));

vi.mock("firebase/auth", () => ({
  getAuth: firebaseMocks.getAuth,
  sendPasswordResetEmail: firebaseMocks.sendPasswordResetEmail,
  verifyPasswordResetCode: firebaseMocks.verifyPasswordResetCode,
  confirmPasswordReset: firebaseMocks.confirmPasswordReset,
}));

import {
  confirmStaffPasswordReset,
  sendStaffPasswordResetEmail,
  staffPasswordResetErrorMessage,
  verifyStaffPasswordResetCode,
} from "@/lib/firebase-client";

const config = {
  apiKey: "test-api-key",
  authDomain: "store.test.firebaseapp.com",
  projectId: "store-test",
};
const auth = { languageCode: "en" };

describe("Admin Firebase password reset", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: "https://store.test" } });
    firebaseMocks.getApps.mockReturnValue([]);
    firebaseMocks.initializeApp.mockReturnValue({ name: "admin-auth" });
    firebaseMocks.getAuth.mockReturnValue(auth);
    firebaseMocks.sendPasswordResetEmail.mockResolvedValue(undefined);
    firebaseMocks.verifyPasswordResetCode.mockResolvedValue("admin@store.test");
    firebaseMocks.confirmPasswordReset.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("sends a reset email with a return URL for the current site", async () => {
    await sendStaffPasswordResetEmail(config, "admin@store.test");

    expect(firebaseMocks.initializeApp).toHaveBeenCalledWith(config, "admin-auth");
    expect(firebaseMocks.sendPasswordResetEmail).toHaveBeenCalledWith(auth, "admin@store.test", {
      url: "https://store.test/admin/login",
    });
  });

  it("preserves Firebase failures so the login page can report them", async () => {
    const error = Object.assign(new Error("Too many requests"), { code: "auth/too-many-requests" });
    firebaseMocks.sendPasswordResetEmail.mockRejectedValueOnce(error);

    await expect(sendStaffPasswordResetEmail(config, "admin@store.test")).rejects.toBe(error);
  });

  it("verifies and consumes reset codes through Firebase Auth", async () => {
    await expect(verifyStaffPasswordResetCode(config, "one-time-code")).resolves.toBe("admin@store.test");
    await confirmStaffPasswordReset(config, "one-time-code", "Strong-Password-123");

    expect(firebaseMocks.verifyPasswordResetCode).toHaveBeenCalledWith(auth, "one-time-code");
    expect(firebaseMocks.confirmPasswordReset).toHaveBeenCalledWith(auth, "one-time-code", "Strong-Password-123");
  });

  it("marks only Firebase expired or invalid action codes as expired-link errors", () => {
    expect(staffPasswordResetErrorMessage({ code: "auth/expired-action-code" })).toMatch(/expired/);
    expect(staffPasswordResetErrorMessage({ code: "auth/network-request-failed" })).toMatch(/Network error/);
  });
});
