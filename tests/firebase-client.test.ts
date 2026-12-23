import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const firebaseMocks = vi.hoisted(() => ({
  getApps: vi.fn(),
  initializeApp: vi.fn(),
  getAuth: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));

vi.mock("firebase/app", () => ({
  getApps: firebaseMocks.getApps,
  initializeApp: firebaseMocks.initializeApp,
}));

vi.mock("firebase/auth", () => ({
  getAuth: firebaseMocks.getAuth,
  sendPasswordResetEmail: firebaseMocks.sendPasswordResetEmail,
}));

import { sendStaffPasswordResetEmail } from "@/lib/firebase-client";

const config = {
  apiKey: "test-api-key",
  authDomain: "store.test.firebaseapp.com",
  projectId: "store-test",
};
const auth = { languageCode: "en" };

describe("Admin Firebase password reset", () => {
  beforeEach(() => {
    firebaseMocks.getApps.mockReturnValue([]);
    firebaseMocks.initializeApp.mockReturnValue({ name: "admin-auth" });
    firebaseMocks.getAuth.mockReturnValue(auth);
    firebaseMocks.sendPasswordResetEmail.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("sends a reset email using the configured admin Firebase app", async () => {
    await sendStaffPasswordResetEmail(config, "admin@store.test");

    expect(firebaseMocks.initializeApp).toHaveBeenCalledWith(config, "admin-auth");
    expect(firebaseMocks.sendPasswordResetEmail).toHaveBeenCalledWith(auth, "admin@store.test");
  });

  it("preserves Firebase failures so the login page can report them", async () => {
    const error = Object.assign(new Error("Too many requests"), { code: "auth/too-many-requests" });
    firebaseMocks.sendPasswordResetEmail.mockRejectedValueOnce(error);

    await expect(sendStaffPasswordResetEmail(config, "admin@store.test")).rejects.toBe(error);
  });
});
