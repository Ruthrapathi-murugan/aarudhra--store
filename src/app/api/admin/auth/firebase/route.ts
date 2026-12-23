import { z } from "zod";
import { json, readJson, route } from "@/lib/api";
import { getClientIp, getUserAgent } from "@/lib/security/request";
import { createAdminSession } from "@/lib/auth/admin-session";
import { ADMIN_COOKIE, setSessionCookie } from "@/lib/auth/cookies";
import { authenticateAdminWithFirebase } from "@/services/admin-users.service";

export const runtime = "nodejs";

const schema = z.object({ idToken: z.string().min(100).max(4096) });

/** Exchanges a Firebase email/password ID token for the staff session cookie. */
export const POST = route(async (req) => {
  const { idToken } = await readJson(req, schema, 8 * 1024);
  const ip = getClientIp(req);
  const admin = await authenticateAdminWithFirebase(idToken, ip);
  const { token, maxAge } = await createAdminSession(admin._id, { ip, userAgent: getUserAgent(req) });
  const res = json({ ok: true, admin: { name: admin.name, role: admin.role } });
  setSessionCookie(res, ADMIN_COOKIE, token, maxAge);
  return res;
});
