import { z } from "zod";
import { json, readJson, route } from "@/lib/api";
import { getClientIp } from "@/lib/security/request";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { sendAdminPasswordReset } from "@/services/admin-users.service";

export const runtime = "nodejs";

const schema = z.object({ email: z.string().trim().toLowerCase().email().max(200) });

export const POST = route(async (req) => {
  const { email } = await readJson(req, schema, 2048);
  const ip = getClientIp(req);
  await enforceRateLimit(`admin-password-reset:ip:${ip}`, 10, 60 * 60, "Too many reset requests. Please try again later.");
  await sendAdminPasswordReset(email);
  return json({ ok: true });
});
