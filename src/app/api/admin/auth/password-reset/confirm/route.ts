import { json, readJson, route } from "@/lib/api";
import { getEnv } from "@/lib/env";
import { hmacHash } from "@/lib/security/crypto";
import { getClientIp } from "@/lib/security/request";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { adminPasswordResetConfirmSchema } from "@/lib/validation/schemas";
import { confirmAdminPasswordReset } from "@/services/admin-users.service";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  const input = await readJson(req, adminPasswordResetConfirmSchema, 4096);
  const ip = getClientIp(req);
  const env = getEnv();
  await enforceRateLimit(`admin-password-reset-confirm:ip:${ip}`, 20, 60 * 60, "Too many attempts. Please try again later.");
  await enforceRateLimit(
    `admin-password-reset-confirm:email:${hmacHash(input.email, env.AUTH_SECRET)}`,
    10,
    60 * 60,
    "Too many attempts. Please try again later.",
  );
  await confirmAdminPasswordReset(input);
  return json({ ok: true });
});
