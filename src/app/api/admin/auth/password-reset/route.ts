import { json, readJson, route } from "@/lib/api";
import { getClientIp } from "@/lib/security/request";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { adminPasswordResetRequestSchema } from "@/lib/validation/schemas";
import { requestAdminPasswordReset } from "@/services/admin-users.service";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  const { email } = await readJson(req, adminPasswordResetRequestSchema, 2048);
  const ip = getClientIp(req);
  await enforceRateLimit(`admin-password-reset:ip:${ip}`, 10, 60 * 60, "Too many reset requests. Please try again later.");
  await requestAdminPasswordReset(email, ip);
  return json({ ok: true });
});
