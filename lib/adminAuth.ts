// Server-only helpers for the admin dashboard (/app/admin). NEVER import this
// from client code: it reads ADMIN_PASSCODE_HASH and uses node:crypto.
//
// Two layers:
//   1. Account — the signed-in user must be in public.app_admins
//      (rpc is_app_admin(), evaluated with the user's own session).
//   2. Passcode — checked against ADMIN_PASSCODE_HASH (scrypt, see
//      scripts/admin-passcode-hash.mjs). Only the hash is stored. On success
//      the server sets an 8-hour httpOnly + Secure cookie bound to the admin's
//      user id and signed with a key derived from the hash (so changing the
//      passcode signs everyone out).
import { createHmac, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { cookies } from "next/headers";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

export const ADMIN_COOKIE = "wp_admin";
export const ADMIN_SESSION_SECONDS = 8 * 60 * 60;
export const MAX_FAILURES = 5;
export const LOCKOUT_SECONDS = 10 * 60;

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));

// "scrypt$N$r$p$<salt b64>$<hash b64>"
type ParsedHash = { N: number; r: number; p: number; salt: Buffer; hash: Buffer };
function parseHash(stored: string | undefined): ParsedHash | null {
  if (!stored) return null;
  const parts = stored.trim().split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [N, r, p] = parts.slice(1, 4).map((n) => Number(n));
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0)) return null;
  const salt = Buffer.from(parts[4], "base64");
  const hash = Buffer.from(parts[5], "base64");
  if (salt.length < 16 || hash.length < 32) return null;
  return { N, r, p, salt, hash };
}

export const passcodeConfigured = () => parseHash(process.env.ADMIN_PASSCODE_HASH) !== null;

/** Constant-time check of a passcode against ADMIN_PASSCODE_HASH. */
export async function verifyPasscode(passcode: string): Promise<boolean> {
  const h = parseHash(process.env.ADMIN_PASSCODE_HASH);
  if (!h || typeof passcode !== "string" || passcode.length === 0 || passcode.length > 200) return false;
  try {
    const key = await scrypt(passcode, h.salt, h.hash.length, { N: h.N, r: h.r, p: h.p, maxmem: 256 * 1024 * 1024 });
    return key.length === h.hash.length && timingSafeEqual(key, h.hash);
  } catch {
    return false;
  }
}

function signingKey(): Buffer | null {
  const stored = process.env.ADMIN_PASSCODE_HASH;
  if (!parseHash(stored)) return null;
  return createHmac("sha256", "wp-admin-session-v1").update(stored!.trim()).digest();
}
const sign = (key: Buffer, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

/** Cookie value for this admin: "<userId>.<expiresEpochSeconds>.<hmac>". */
export function makeSessionToken(userId: string): string | null {
  const key = signingKey();
  if (!key) return null;
  const exp = Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECONDS;
  const payload = `${userId}.${exp}`;
  return `${payload}.${sign(key, payload)}`;
}

export function sessionTokenValid(token: string | undefined, userId: string): boolean {
  const key = signingKey();
  if (!key || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [uid, expStr, mac] = parts;
  if (uid !== userId) return false;
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  const want = Buffer.from(sign(key, `${uid}.${expStr}`));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

export const sessionCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
  maxAge: ADMIN_SESSION_SECONDS,
});

/** Layer 1: the signed-in user, only if they are an app admin. */
export async function getAdminUser(): Promise<{ supabase: SupabaseClient; user: User } | null> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return null;
    const { data, error } = await supabase.rpc("is_app_admin");
    if (error || data !== true) return null;
    return { supabase, user };
  } catch {
    return null;
  }
}

/** Layers 1 + 2: an admin with a valid passcode session cookie. */
export async function getUnlockedAdmin(): Promise<{ supabase: SupabaseClient; user: User } | null> {
  const admin = await getAdminUser();
  if (!admin) return null;
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  return sessionTokenValid(token, admin.user.id) ? admin : null;
}
