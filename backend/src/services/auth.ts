import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { LoginThrottle, Session, User } from '../models/index.js';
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
  const now = new Date();
  const t = await LoginThrottle.findOneAndUpdate(
    { key },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + 60 * 60 * 1000) } },
    { upsert: true, returnDocument: 'after' },
  );
  if (t!.count >= max && !t!.lockedUntil) {
    await LoginThrottle.updateOne({ key }, { lockedUntil: new Date(now.getTime() + LOCK_MIN * 60 * 1000), expiresAt: new Date(now.getTime() + 2 * LOCK_MIN * 60 * 1000) });
  }
}
async function assertNotLocked(keys: string[]) {
  const ts = await LoginThrottle.find({ key: { $in: keys }, lockedUntil: { $gt: new Date() } }).lean();
  if (ts.length) throw tooMany(`Too many sign-in attempts. Try again in ${LOCK_MIN} minutes.`);
}

export async function createSession(userId: Types.ObjectId, meta: { ip?: string; userAgent?: string }) {
  const env = loadEnv();
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + env.sessionTtlHours * 3600 * 1000);
  await Session.create({ tokenHash: hashToken(token), userId, csrfToken, expiresAt, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 200) });
  return { token, csrfToken, expiresAt };
}

export async function login(emailRaw: string, password: string, meta: { ip?: string; userAgent?: string }) {
  const email = String(emailRaw || '').trim().toLowerCase();
  const keys = [`email:${email}`, `ip:${meta.ip || 'unknown'}`];
  await assertNotLocked(keys);
  const user = await User.findOne({ email });
  // Verify against a dummy hash when the user does not exist to keep timing similar.
  const ok = user?.passwordHash ? await verifyPassword(user.passwordHash, String(password || '')) : (await verifyPassword(await dummyHash(), 'x'), false);
  if (!user || !ok || user.status !== 'active') {
    await bump(keys[0], MAX_FAILS);
    await bump(keys[1], IP_MAX);
    throw unauthorized('Email or password is incorrect, or the account is not active.');
  }
  await LoginThrottle.deleteOne({ key: keys[0] });
  user.lastLoginAt = new Date();
  if (user.passwordHash?.startsWith('$argon2')) {
    user.passwordHash = await hashPassword(String(password || ''));
  }
  await user.save();
  return { user, ...(await createSession(user._id, meta)) };
}
let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= hashPassword(crypto.randomBytes(16).toString('hex')));

export async function revokeAllSessions(userId: Types.ObjectId | string, exceptSessionId?: Types.ObjectId) {
  await Session.deleteMany({ userId, ...(exceptSessionId ? { _id: { $ne: exceptSessionId } } : {}) });
}

export async function createInvite(userId: Types.ObjectId | string) {
  const token = crypto.randomBytes(32).toString('base64url');
  await User.updateOne({ _id: userId }, { invite: { tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 7 * 86400 * 1000) } });
  return { token, url: `${loadEnv().appOrigin.replace(/\/$/, '')}/setup-password?token=${token}`, expiresInDays: 7 };
}

export async function completeSetup(token: string, password: string) {
  if (typeof token !== 'string' || token.length < 20) throw badRequest('This setup link is invalid.');
  const hashed = hashToken(token);
  const now = new Date();
  // Atomically claim the invite token so concurrent attempts fail
  const user = await User.findOneAndUpdate(
    { 'invite.tokenHash': hashed, 'invite.expiresAt': { $gt: now }, status: { $ne: 'disabled' } },
    { $unset: { invite: 1 } },
    { returnDocument: 'after' }
  );
  if (!user) throw badRequest('This setup link is invalid, already used, or has expired. Ask HR for a new one.');
  checkPasswordPolicy(password, user.email);
  user.passwordHash = await hashPassword(password);
  user.passwordChangedAt = new Date();
  user.status = 'active';
  await user.save();
  await revokeAllSessions(user._id);
  return user;
}
