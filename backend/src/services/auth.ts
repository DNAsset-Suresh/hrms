import crypto from 'node:crypto';
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { loginThrottles, sessions, users } from '../db/schema/index.js';
import { withId } from '../db/serialize.js';
import { hashToken } from '../middleware/auth.js';
import { loadEnv } from '../config/env.js';
import { badRequest, tooMany, unauthorized } from '../utils/errors.js';

// scrypt-based password hashing (pure Node.js, no native binaries needed).
// Hash format: "scrypt$<N>$<salt_hex>$<hash_hex>"  (N = cost factor)
const SCRYPT_N = 65536; // 2^16 — OWASP-recommended cost

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(pw, salt, 64, { N: SCRYPT_N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
  return `scrypt$${SCRYPT_N}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(stored: string, pw: string): Promise<boolean> {
  try {
    if (stored.startsWith('$argon2')) {
      try {
        const { verify } = await import('@node-rs/argon2');
        return await verify(stored, pw);
      } catch {
        return false;
      }
    }
    const parts = stored.split('$');
    if (parts[0] !== 'scrypt' || parts.length !== 4) return false;
    const [, nStr, salt, hash] = parts;
    const N = parseInt(nStr, 10);
    const derived = await new Promise<Buffer>((resolve, reject) =>
      crypto.scrypt(pw, salt, 64, { N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
    );
    const target = Buffer.from(hash, 'hex');
    if (derived.length !== target.length) return false;
    return crypto.timingSafeEqual(derived, target);
  } catch {
    return false;
  }
}

export function checkPasswordPolicy(pw: string, email?: string) {
  if (typeof pw !== 'string' || pw.length < 10) throw badRequest('Password must be at least 10 characters.');
  if (pw.length > 128) throw badRequest('Password must be at most 128 characters.');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw badRequest('Password must include letters and numbers.');
  if (email && pw.toLowerCase().includes(email.split('@')[0].toLowerCase())) throw badRequest('Password must not contain your email name.');
  if (/^(password|welcome|admin|dnasset)/i.test(pw)) throw badRequest('Choose a less guessable password.');
}

const MAX_FAILS = 5;
const LOCK_MIN = 15;
const IP_MAX = 50;

async function bump(key: string, max: number) {
  const db = getDb();
  const now = new Date();
  const [t] = await db
    .insert(loginThrottles)
    .values({ key, count: 1, expiresAt: new Date(now.getTime() + 60 * 60 * 1000) })
    .onConflictDoUpdate({
      target: loginThrottles.key,
      set: { count: sql`${loginThrottles.count} + 1` },
    })
    .returning();
  if (t && t.count >= max && !t.lockedUntil) {
    await db
      .update(loginThrottles)
      .set({
        lockedUntil: new Date(now.getTime() + LOCK_MIN * 60 * 1000),
        expiresAt: new Date(now.getTime() + 2 * LOCK_MIN * 60 * 1000),
      })
      .where(eq(loginThrottles.key, key));
  }
}

async function assertNotLocked(keys: string[]) {
  const db = getDb();
  const ts = await db
    .select({ key: loginThrottles.key })
    .from(loginThrottles)
    .where(and(inArray(loginThrottles.key, keys), gt(loginThrottles.lockedUntil, new Date())));
  if (ts.length) throw tooMany(`Too many sign-in attempts. Try again in ${LOCK_MIN} minutes.`);
}

export async function createSession(userId: string, meta: { ip?: string; userAgent?: string }) {
  const env = loadEnv();
  const db = getDb();
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + env.sessionTtlHours * 3600 * 1000);
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    csrfToken,
    expiresAt,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 200) ?? null,
  });
  return { token, csrfToken, expiresAt };
}

export async function login(emailRaw: string, password: string, meta: { ip?: string; userAgent?: string }) {
  const db = getDb();
  const email = String(emailRaw || '').trim().toLowerCase();
  const keys = [`email:${email}`, `ip:${meta.ip || 'unknown'}`];
  await assertNotLocked(keys);
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  // Verify against a dummy hash when the user does not exist to keep timing similar.
  const ok = user?.passwordHash ? await verifyPassword(user.passwordHash, String(password || '')) : (await verifyPassword(await dummyHash(), 'x'), false);
  if (!user || !ok || user.status !== 'active') {
    await bump(keys[0], MAX_FAILS);
    await bump(keys[1], IP_MAX);
    throw unauthorized('Email or password is incorrect, or the account is not active.');
  }
  await db.delete(loginThrottles).where(eq(loginThrottles.key, keys[0]));
  const now = new Date();
  const newHash = user.passwordHash?.startsWith('$argon2') ? await hashPassword(String(password || '')) : user.passwordHash;
  const [updated] = await db
    .update(users)
    .set({ lastLoginAt: now, passwordHash: newHash, updatedAt: now })
    .where(eq(users.id, user.id))
    .returning();
  const finalUser = updated ?? user;
  return { user: withId(finalUser), ...(await createSession(finalUser.id, meta)) };
}

let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= hashPassword(crypto.randomBytes(16).toString('hex')));

export async function revokeAllSessions(userId: string, exceptSessionId?: string) {
  const db = getDb();
  if (exceptSessionId) {
    await db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId)));
  } else {
    await db.delete(sessions).where(eq(sessions.userId, userId));
  }
}

export async function createInvite(userId: string) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  await db
    .update(users)
    .set({
      inviteTokenHash: hashToken(token),
      inviteExpiresAt: new Date(now.getTime() + 7 * 86400 * 1000),
      updatedAt: now,
    })
    .where(eq(users.id, userId));
  return { token, url: `${loadEnv().appOrigin.replace(/\/$/, '')}/setup-password?token=${token}`, expiresInDays: 7 };
}

export async function completeSetup(token: string, password: string) {
  if (typeof token !== 'string' || token.length < 20) throw badRequest('This setup link is invalid.');
  const db = getDb();
  const hashed = hashToken(token);
  const now = new Date();
  // Atomically claim the invite token so concurrent attempts fail
  const [user] = await db
    .update(users)
    .set({ inviteTokenHash: null, inviteExpiresAt: null, updatedAt: now })
    .where(and(eq(users.inviteTokenHash, hashed), gt(users.inviteExpiresAt, now), ne(users.status, 'disabled')))
    .returning();
  if (!user) throw badRequest('This setup link is invalid, already used, or has expired. Ask HR for a new one.');
  checkPasswordPolicy(password, user.email);
  const passwordHash = await hashPassword(password);
  const [saved] = await db
    .update(users)
    .set({ passwordHash, passwordChangedAt: new Date(), status: 'active', updatedAt: new Date() })
    .where(eq(users.id, user.id))
    .returning();
  await revokeAllSessions(user.id);
  return withId(saved ?? user);
}
