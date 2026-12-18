import { eq } from 'drizzle-orm';
import { getDb } from '../src/config/db.js';
import { settings, statutoryRuleSets, users } from '../src/db/schema/index.js';
import { checkPasswordPolicy, createInvite, hashPassword } from '../src/services/auth.js';
import { DEFAULT_RULES, DEFAULT_RULES_SOURCE } from '../src/services/statutory.js';
import { arg, connect, dbNameOf, done, safe } from './_common.js';

/**
 * Creates or verifies the initial HR administrator.
 * Idempotent: if the administrator already exists, it verifies without duplicating or resetting.
 *
 * Usage:
 *   npm run bootstrap:admin -- --email hr@yourcompany.in [--password "StrongPass123"] [--name "HR Admin"]
 *   Or configure ADMIN_EMAIL and ADMIN_BOOTSTRAP_PASSWORD in backend/.env
 */
try {
  const env = await connect();
  const db = getDb();
  const dbName = dbNameOf(env.databaseUrl);
  const email = String(arg('email') || env.adminBootstrap?.email || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const name = String(arg('name') || 'HR Administrator').trim();
  const password = String(arg('password') || env.adminBootstrap?.password || process.env.ADMIN_BOOTSTRAP_PASSWORD || '').trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('Usage: npm run bootstrap:admin -- --email you@company.in [--password "YourPassword123"] [--name "Your Name"]');
    console.error('Or set ADMIN_EMAIL (and optional ADMIN_BOOTSTRAP_PASSWORD) in backend/.env');
    await done(2);
  }

  await db.insert(settings).values({ id: 'company' }).onConflictDoNothing();
  const [anyRule] = await db.select({ id: statutoryRuleSets.id }).from(statutoryRuleSets).limit(1);
  if (!anyRule) {
    await db
      .insert(statutoryRuleSets)
      .values({
        effectiveFrom: '2025-04-01',
        rules: DEFAULT_RULES,
        source: DEFAULT_RULES_SOURCE,
        notes: 'Seeded by bootstrap. Verify before use.',
        verified: false,
      })
      .onConflictDoNothing();
  }

  // Idempotency check: does this administrator already exist?
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing) {
    if (existing.role === 'hr') {
      const explicitCliPassword = String(arg('password') || '').trim();
      if (explicitCliPassword) {
        checkPasswordPolicy(explicitCliPassword, email);
        const now = new Date();
        await db
          .update(users)
          .set({
            passwordHash: await hashPassword(explicitCliPassword),
            status: 'active',
            passwordChangedAt: now,
            updatedAt: now,
          })
          .where(eq(users.id, existing.id));
        console.info(`Updated password for HR administrator ${email} in database "${dbName}". You can now sign in.`);
        await done(0);
      }
      console.info(`Administrator ${email} already exists in database "${dbName}". Idempotent check passed; no changes made.`);
      await done(0);
    } else {
      console.error(`Refused: user with email ${email} already exists with role "${existing.role}". Cannot promote automatically.`);
      await done(3);
    }
  }

  let passwordHash: string | null = null;
  let status: 'active' | 'invited' = 'invited';
  if (password) {
    checkPasswordPolicy(password, email);
    passwordHash = await hashPassword(password);
    status = 'active';
  }

  const [u] = await db
    .insert(users)
    .values({
      email,
      role: 'hr',
      displayName: name,
      passwordHash,
      status,
      permissions: ['cases'],
      passwordChangedAt: password ? new Date() : null,
    })
    .returning();

  if (password) {
    console.info(`Created active HR administrator ${email} in database "${dbName}". Password is set.`);
  } else {
    const inv = await createInvite(u.id);
    console.info(`Created HR administrator ${email} in database "${dbName}".`);
    console.info('Open this one-time link within 7 days to set the password (do not share it):');
    console.info(inv.url);
  }

  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
