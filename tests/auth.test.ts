import { afterEach, describe, expect, it, vi } from "vitest";
import { setOtpProviderForTests, SmsProviderError, type OtpProvider } from "@/lib/sms";
import { requestOtp, verifyOtp } from "@/services/auth.service";
import { OtpChallenge } from "@/models/OtpChallenge";
import { User } from "@/models/User";
import { AdminUser } from "@/models/AdminUser";
import { AdminSession } from "@/models/AdminSession";
import { AdminPasswordResetChallenge } from "@/models/AdminPasswordResetChallenge";
import { setFirebaseAdminAuthForTests, type FirebaseAdminAuth } from "@/lib/firebase-admin";
import { verifyPassword } from "@/lib/security/crypto";
import { POST as verifyRoute } from "@/app/api/auth/otp/verify/route";
import { POST as requestRoute } from "@/app/api/auth/otp/request/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { POST as createProductRoute } from "@/app/api/admin/products/route";
import { PATCH as settingsRoute } from "@/app/api/admin/settings/route";
import { POST as adminLoginRoute } from "@/app/api/admin/auth/login/route";
import { POST as adminPasswordResetRoute } from "@/app/api/admin/auth/password-reset/route";
import { POST as confirmAdminPasswordResetRoute } from "@/app/api/admin/auth/password-reset/confirm/route";
import { adminCookie, customerCookie, makeAdmin, makeCustomer, noParams, request } from "./helpers";

/** Captures codes instead of sending SMS. */
function captureProvider() {
  const sent: { phone: string; code: string | null }[] = [];
  const p: OtpProvider = { name: "test", managed: false, send: async (phone, code) => void sent.push({ phone, code }) };
  setOtpProviderForTests(p);
  return sent;
}

afterEach(() => {
  setOtpProviderForTests(null);
  setFirebaseAdminAuthForTests();
});

const PHONE = "98765 43210";
const E164 = "+919876543210";

describe("OTP request", () => {
  it("normalizes the phone, stores only a hash and sends the code", async () => {
    const sent = captureProvider();
    const res = await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    expect(res.phoneNumber).toBe(E164);
    expect(sent).toHaveLength(1);
    const code = sent[0]!.code!;
    expect(code).toMatch(/^\d{6}$/);
    const ch = await OtpChallenge.findOne({ phoneNumber: E164 }).lean();
    expect(ch?.otpHash).toBeTruthy();
    expect(ch?.otpHash).not.toContain(code);
    expect(JSON.stringify(ch)).not.toContain(`"${code}"`);
  });

  it("rejects invalid phone numbers", async () => {
    captureProvider();
    await expect(requestOtp({ phone: "12345", ip: "1.1.1.1" })).rejects.toMatchObject({ status: 400, code: "INVALID_PHONE" });
    await expect(requestOtp({ phone: "0441234567", ip: "1.1.1.1" })).rejects.toMatchObject({ status: 400 }); // landline
  });

  it("enforces the resend cooldown", async () => {
    captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    await expect(requestOtp({ phone: PHONE, ip: "1.1.1.1" })).rejects.toMatchObject({ status: 429 });
  });

  it("rate-limits OTP requests per phone number", async () => {
    captureProvider();
    for (let i = 0; i < 5; i++) {
      await requestOtp({ phone: PHONE, ip: `10.0.0.${i}` });
      await OtpChallenge.updateMany({}, { $set: { resendAfter: new Date(0) } }); // skip cooldown
    }
    await expect(requestOtp({ phone: PHONE, ip: "10.0.0.99" })).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
  });

  it("never pretends an OTP was sent when the provider fails", async () => {
    setOtpProviderForTests({ name: "broken", managed: false, send: async () => { throw new SmsProviderError("down", "broken"); } });
    await expect(requestOtp({ phone: PHONE, ip: "1.1.1.1" })).rejects.toMatchObject({ status: 502, code: "OTP_SEND_FAILED" });
    const ch = await OtpChallenge.findOne({ phoneNumber: E164 }).lean();
    expect(ch?.invalidatedAt).toBeTruthy();
  });

  it("does not expose dev codes through the API response in production-like mode", async () => {
    captureProvider();
    const res = await requestRoute(request("/api/auth/otp/request", { body: { phone: PHONE } }), noParams);
    const body = await res.json();
    expect(res.status).toBe(200);
    // Test provider is not the console provider; the code is never echoed back.
    expect(body.devCode).toBeUndefined();
  });

  it("isolates the dev console provider: code shown in development, refused in production", async () => {
    setOtpProviderForTests(null); // SMS_PROVIDER=console in the test env
    const res = await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    expect(res.devCode).toMatch(/^\d{6}$/);

    const { getOtpProvider } = await import("@/lib/sms");
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    try {
      await expect(getOtpProvider().send(E164, "123456", 5)).rejects.toThrow(/disabled in production/);
    } finally {
      (process.env as Record<string, string>).NODE_ENV = prev!;
    }
  });
});

describe("OTP verification", () => {
  it("verifies a valid OTP, creates the customer and sets a session cookie", async () => {
    const sent = captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    const res = await verifyRoute(request("/api/auth/otp/verify", { body: { phone: PHONE, code: sent[0]!.code } }), noParams);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/aas_session=/);
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    const user = await User.findOne({ phoneNumber: E164 }).lean();
    expect(user?.phoneVerified).toBe(true);
    expect(user?.role).toBe("customer");

    const token = cookie.split(";")[0]!;
    const me = await meRoute(request("/api/auth/me", { cookie: token }), noParams);
    expect((await me.json()).user.phoneNumber).toBe(E164);
  });

  it("rejects an invalid OTP and counts attempts", async () => {
    const sent = captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    const wrong = sent[0]!.code === "000000" ? "111111" : "000000";
    await expect(verifyOtp({ phone: PHONE, code: wrong, ip: "1.1.1.1" })).rejects.toMatchObject({ status: 400, code: "OTP_INCORRECT", details: { attemptsRemaining: 4 } });
  });

  it("locks the challenge after the maximum number of attempts (brute-force protection)", async () => {
    const sent = captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    const wrong = sent[0]!.code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) await expect(verifyOtp({ phone: PHONE, code: wrong, ip: "1.1.1.1" })).rejects.toMatchObject({ code: "OTP_INCORRECT" });
    await expect(verifyOtp({ phone: PHONE, code: wrong, ip: "1.1.1.1" })).rejects.toMatchObject({ status: 429 });
    // Even the correct code no longer works.
    await expect(verifyOtp({ phone: PHONE, code: sent[0]!.code!, ip: "1.1.1.1" })).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it("rejects an expired OTP", async () => {
    const sent = captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    await OtpChallenge.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(verifyOtp({ phone: PHONE, code: sent[0]!.code!, ip: "1.1.1.1" })).rejects.toMatchObject({ status: 400, code: "OTP_EXPIRED" });
  });

  it("prevents OTP reuse", async () => {
    const sent = captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    await verifyOtp({ phone: PHONE, code: sent[0]!.code!, ip: "1.1.1.1" });
    await expect(verifyOtp({ phone: PHONE, code: sent[0]!.code!, ip: "1.1.1.1" })).rejects.toMatchObject({ code: "OTP_EXPIRED" });
  });

  it("only the newest OTP is valid after a resend", async () => {
    const sent = captureProvider();
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    await OtpChallenge.updateMany({}, { $set: { resendAfter: new Date(0) } });
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    if (sent[0]!.code !== sent[1]!.code) {
      await expect(verifyOtp({ phone: PHONE, code: sent[0]!.code!, ip: "1.1.1.1" })).rejects.toMatchObject({ code: "OTP_INCORRECT" });
    }
    await expect(verifyOtp({ phone: PHONE, code: sent[1]!.code!, ip: "1.1.1.1" })).resolves.toBeTruthy();
  });

  it("blocks suspended accounts", async () => {
    const sent = captureProvider();
    await User.create({ phoneNumber: E164, accountStatus: "suspended" });
    await requestOtp({ phone: PHONE, ip: "1.1.1.1" });
    await expect(verifyOtp({ phone: PHONE, code: sent[0]!.code!, ip: "1.1.1.1" })).rejects.toMatchObject({ status: 403 });
  });
});

describe("Admin authorization", () => {
  const productBody = { name: "X", sku: "X-1", categoryId: "0".repeat(24), price: 10 };

  it("rejects admin APIs without a staff session", async () => {
    const res = await createProductRoute(request("/api/admin/products", { body: productBody }), noParams);
    expect(res.status).toBe(401);
  });

  describe("Admin password reset", () => {
    it("sends a hashed OTP through Resend only for active staff accounts", async () => {
      const email = "owner@store.test";
      await makeAdmin("owner", email);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ id: "email-id" }), { status: 200, headers: { "content-type": "application/json" } }),
      );

      try {
        const response = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.11" } }),
          noParams,
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, options] = fetchMock.mock.calls[0]!;
        expect(String(url)).toBe("https://api.resend.com/emails");
        expect(options?.headers).toMatchObject({ Authorization: "Bearer test-resend-api-key" });
        const message = JSON.parse(String(options?.body));
        expect(message.to).toEqual([email]);
        const code = message.text.match(/\b\d{6}\b/)?.[0];
        expect(code).toMatch(/^\d{6}$/);
        const challenge = await AdminPasswordResetChallenge.findOne().lean();
        expect(challenge?.otpHash).toBeTruthy();
        expect(challenge?.otpHash).not.toContain(code);
        expect(JSON.stringify(challenge)).not.toContain(`"${code}"`);
        const cooldownResponse = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.17" } }),
          noParams,
        );
        expect(cooldownResponse.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        fetchMock.mockRestore();
      }
    });

    it("returns the same response without sending for unknown or disabled staff accounts", async () => {
      const disabledEmail = "disabled@store.test";
      const disabled = await makeAdmin("staff", disabledEmail);
      await AdminUser.updateOne({ _id: disabled.id }, { $set: { status: "disabled" } });
      const fetchMock = vi.spyOn(globalThis, "fetch");

      try {
        const unknown = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email: "unknown@store.test" }, headers: { "x-forwarded-for": "203.0.113.12" } }),
          noParams,
        );
        const disabledResponse = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email: disabledEmail }, headers: { "x-forwarded-for": "203.0.113.13" } }),
          noParams,
        );

        expect(unknown.status).toBe(200);
        expect(disabledResponse.status).toBe(200);
        expect(await unknown.json()).toEqual(await disabledResponse.json());
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        fetchMock.mockRestore();
      }
    });

    it("reports Resend delivery failures instead of showing a sent confirmation", async () => {
      const email = "owner@store.test";
      await makeAdmin("owner", email);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ message: "domain not verified" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
      );

      try {
        const response = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.14" } }),
          noParams,
        );

        expect(response.status).toBe(502);
        expect((await response.json()).error.code).toBe("PASSWORD_RESET_SEND_FAILED");
        expect((await AdminPasswordResetChallenge.findOne().lean())?.invalidatedAt).toBeTruthy();
      } finally {
        fetchMock.mockRestore();
      }
    });

    it("updates both password stores and revokes all admin sessions after code verification", async () => {
      const email = "owner@store.test";
      const oldPassword = "Correct-Horse-9-Battery";
      const newPassword = "Brand-New-Correct-27";
      const admin = await makeAdmin("owner", email, oldPassword);
      const firebaseAuth: FirebaseAdminAuth = {
        getUserByEmail: vi.fn(async (requestedEmail) => ({ uid: "firebase-owner", email: requestedEmail })),
        updateUser: vi.fn(async () => ({})),
        revokeRefreshTokens: vi.fn(async () => undefined),
      };
      setFirebaseAdminAuthForTests(firebaseAuth);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        const message = JSON.parse(String(init?.body));
        const code = message.text.match(/\b\d{6}\b/)?.[0];
        return new Response(JSON.stringify({ id: "email-id", code }), { status: 200 });
      });

      try {
        const requestResponse = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.18" } }),
          noParams,
        );
        expect(requestResponse.status).toBe(200);
        const emailMessage = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        const otp = emailMessage.text.match(/\b\d{6}\b/)?.[0] as string;
        await adminCookie(admin.id);

        const response = await confirmAdminPasswordResetRoute(
          request("/api/admin/auth/password-reset/confirm", {
            body: { email, code: otp, password: newPassword },
            headers: { "x-forwarded-for": "203.0.113.19" },
          }),
          noParams,
        );

        expect(response.status).toBe(200);
        expect(firebaseAuth.getUserByEmail).toHaveBeenCalledWith(email);
        expect(firebaseAuth.updateUser).toHaveBeenCalledWith("firebase-owner", { password: newPassword });
        expect(firebaseAuth.revokeRefreshTokens).toHaveBeenCalledWith("firebase-owner");
        const storedAdmin = await AdminUser.findById(admin.id).select("+passwordHash");
        expect(await verifyPassword(newPassword, storedAdmin!.passwordHash)).toBe(true);
        expect(await verifyPassword(oldPassword, storedAdmin!.passwordHash)).toBe(false);
        expect(await AdminSession.countDocuments({ adminId: admin.id })).toBe(0);
        expect((await AdminPasswordResetChallenge.findOne().lean())?.consumedAt).toBeTruthy();

        const reused = await confirmAdminPasswordResetRoute(
          request("/api/admin/auth/password-reset/confirm", {
            body: { email, code: otp, password: newPassword },
            headers: { "x-forwarded-for": "203.0.113.23" },
          }),
          noParams,
        );
        expect(reused.status).toBe(400);
        expect((await reused.json()).error.code).toBe("OTP_EXPIRED");
      } finally {
        fetchMock.mockRestore();
      }
    });

    it("counts incorrect codes and does not consume a challenge when Firebase fails", async () => {
      const email = "owner@store.test";
      const oldPassword = "Correct-Horse-9-Battery";
      const admin = await makeAdmin("owner", email, oldPassword);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        const message = JSON.parse(String(init?.body));
        const otp = message.text.match(/\b\d{6}\b/)?.[0];
        return new Response(JSON.stringify({ id: "email-id", otp }), { status: 200 });
      });
      const firebaseAuth: FirebaseAdminAuth = {
        getUserByEmail: vi.fn(async (requestedEmail) => ({ uid: "firebase-owner", email: requestedEmail })),
        updateUser: vi.fn(async () => {
          throw Object.assign(new Error("Firebase unavailable"), { code: "auth/internal-error" });
        }),
        revokeRefreshTokens: vi.fn(async () => undefined),
      };
      setFirebaseAdminAuthForTests(firebaseAuth);

      try {
        await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.20" } }),
          noParams,
        );
        const message = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        const otp = message.text.match(/\b\d{6}\b/)?.[0] as string;
        const wrongCode = otp === "000000" ? "111111" : "000000";
        const wrong = await confirmAdminPasswordResetRoute(
          request("/api/admin/auth/password-reset/confirm", {
            body: { email, code: wrongCode, password: "Brand-New-Correct-27" },
            headers: { "x-forwarded-for": "203.0.113.21" },
          }),
          noParams,
        );
        expect(wrong.status).toBe(400);
        expect((await wrong.json()).error.code).toBe("OTP_INCORRECT");
        expect((await AdminPasswordResetChallenge.findOne().lean())?.attemptCount).toBe(1);

        const failed = await confirmAdminPasswordResetRoute(
          request("/api/admin/auth/password-reset/confirm", {
            body: { email, code: otp, password: "Brand-New-Correct-27" },
            headers: { "x-forwarded-for": "203.0.113.22" },
          }),
          noParams,
        );
        expect(failed.status).toBe(502);
        const challenge = await AdminPasswordResetChallenge.findOne().lean();
        expect(challenge?.consumedAt).toBeUndefined();
        expect(challenge?.processingAt).toBeUndefined();
        const storedAdmin = await AdminUser.findById(admin.id).select("+passwordHash");
        expect(await verifyPassword(oldPassword, storedAdmin!.passwordHash)).toBe(true);
      } finally {
        fetchMock.mockRestore();
      }
    });

    it("expires reset codes and locks them after five incorrect attempts", async () => {
      const email = "owner@store.test";
      await makeAdmin("owner", email);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        const message = JSON.parse(String(init?.body));
        const otp = message.text.match(/\b\d{6}\b/)?.[0];
        return new Response(JSON.stringify({ id: "email-id", otp }), { status: 200 });
      });

      try {
        await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.24" } }),
          noParams,
        );
        const message = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        const otp = message.text.match(/\b\d{6}\b/)?.[0] as string;
        await AdminPasswordResetChallenge.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
        const expired = await confirmAdminPasswordResetRoute(
          request("/api/admin/auth/password-reset/confirm", {
            body: { email, code: otp, password: "Brand-New-Correct-27" },
            headers: { "x-forwarded-for": "203.0.113.25" },
          }),
          noParams,
        );
        expect(expired.status).toBe(400);
        expect((await expired.json()).error.code).toBe("OTP_EXPIRED");

        const resend = await adminPasswordResetRoute(
          request("/api/admin/auth/password-reset", { body: { email }, headers: { "x-forwarded-for": "203.0.113.26" } }),
          noParams,
        );
        expect(resend.status).toBe(200);
        const latestMessage = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
        const latestOtp = latestMessage.text.match(/\b\d{6}\b/)?.[0] as string;
        const wrongCode = latestOtp === "000000" ? "111111" : "000000";

        for (let attempt = 0; attempt < 5; attempt++) {
          const response = await confirmAdminPasswordResetRoute(
            request("/api/admin/auth/password-reset/confirm", {
              body: { email, code: wrongCode, password: "Brand-New-Correct-27" },
              headers: { "x-forwarded-for": `203.0.113.${30 + attempt}` },
            }),
            noParams,
          );
          expect(response.status).toBe(attempt === 4 ? 429 : 400);
        }
        const locked = await confirmAdminPasswordResetRoute(
          request("/api/admin/auth/password-reset/confirm", {
            body: { email, code: latestOtp, password: "Brand-New-Correct-27" },
            headers: { "x-forwarded-for": "203.0.113.35" },
          }),
          noParams,
        );
        expect((await locked.json()).error.code).toBe("OTP_EXPIRED");
      } finally {
        fetchMock.mockRestore();
      }
    });
  });

  it("rejects customers calling admin APIs, even with a valid customer session", async () => {
    const c = await makeCustomer();
    const res = await createProductRoute(request("/api/admin/products", { body: productBody, cookie: await customerCookie(c.id) }), noParams);
    expect(res.status).toBe(401);
  });

  it("enforces role permissions server-side", async () => {
    const staff = await makeAdmin("staff");
    const res = await createProductRoute(request("/api/admin/products", { body: productBody, cookie: await adminCookie(staff.id) }), noParams);
    expect(res.status).toBe(403);

    const manager = await makeAdmin("manager");
    const s = await settingsRoute(
      request("/api/admin/settings", { method: "PATCH", body: { section: "notifications", data: {} }, cookie: await adminCookie(manager.id) }),
      noParams,
    );
    expect([400, 403]).toContain(s.status); // validation or permission — never 200
  });

  it("rejects wrong admin passwords and locks after repeated failures", async () => {
    const a = await makeAdmin("owner", "owner@store.test", "Correct-Horse-9-Battery");
    void a;
    for (let i = 0; i < 5; i++) {
      const r = await adminLoginRoute(request("/api/admin/auth/login", { body: { email: "owner@store.test", password: "wrong-password" } }), noParams);
      expect(r.status).toBe(401);
    }
    const locked = await adminLoginRoute(request("/api/admin/auth/login", { body: { email: "owner@store.test", password: "Correct-Horse-9-Battery" } }), noParams);
    expect(locked.status).toBe(423);
  });

  it("issues an HTTP-only admin session for valid credentials", async () => {
    await makeAdmin("owner", "boss@store.test", "Correct-Horse-9-Battery");
    const r = await adminLoginRoute(request("/api/admin/auth/login", { body: { email: "boss@store.test", password: "Correct-Horse-9-Battery" } }), noParams);
    expect(r.status).toBe(200);
    expect((r.headers.get("set-cookie") ?? "").toLowerCase()).toContain("httponly");
  });

  it("lets staff sign in with their username (case-insensitive) as well as their email", async () => {
    const a = await makeAdmin("owner", "shop@store.test", "Correct-Horse-9-Battery");
    await AdminUser.updateOne({ _id: a.id }, { $set: { username: "aarudhra" } });

    const byUsername = await adminLoginRoute(request("/api/admin/auth/login", { body: { login: " Aarudhra ", password: "Correct-Horse-9-Battery" } }), noParams);
    expect(byUsername.status).toBe(200);
    const byEmail = await adminLoginRoute(request("/api/admin/auth/login", { body: { login: "shop@store.test", password: "Correct-Horse-9-Battery" } }), noParams);
    expect(byEmail.status).toBe(200);
    const wrong = await adminLoginRoute(request("/api/admin/auth/login", { body: { login: "aarudhra", password: "Wrong-Horse-9-Battery" } }), noParams);
    expect(wrong.status).toBe(401);
    const unknown = await adminLoginRoute(request("/api/admin/auth/login", { body: { login: "nobody", password: "Correct-Horse-9-Battery" } }), noParams);
    expect(unknown.status).toBe(401);
  });
});
