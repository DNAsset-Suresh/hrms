import mongoose from 'mongoose';
import { User, Settings, StatutoryRuleSet } from '../src/models/index.js';
import { checkPasswordPolicy, createInvite, hashPassword } from '../src/services/auth.js';
import { DEFAULT_RULES, DEFAULT_RULES_SOURCE } from '../src/services/statutory.js';
import { arg, connect, done, safe } from './_common.js';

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
  const email = String(arg('email') || env.adminBootstrap?.email || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const name = String(arg('name') || 'HR Administrator').trim();
  const password = String(arg('password') || env.adminBootstrap?.password || process.env.ADMIN_BOOTSTRAP_PASSWORD || '').trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('Usage: npm run bootstrap:admin -- --email you@company.in [--password "YourPassword123"] [--name "Your Name"]');
    console.error('Or set ADMIN_EMAIL (and optional ADMIN_BOOTSTRAP_PASSWORD) in backend/.env');
    await done(2);
  }

  for (const m of [User, Settings, StatutoryRuleSet]) await m.createIndexes();

  await Settings.updateOne({ _id: 'company' }, { $setOnInsert: { _id: 'company' } }, { upsert: true });
  if (!(await StatutoryRuleSet.exists({}))) {
    await StatutoryRuleSet.create({ effectiveFrom: '2025-04-01', rules: DEFAULT_RULES, source: DEFAULT_RULES_SOURCE, notes: 'Seeded by bootstrap. Verify before use.', verified: false });
  }

  // Idempotency check: does this administrator already exist?
  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role === 'hr') {
      const explicitCliPassword = String(arg('password') || '').trim();
      if (explicitCliPassword) {
        checkPasswordPolicy(explicitCliPassword, email);
        existing.passwordHash = await hashPassword(explicitCliPassword);
        existing.status = 'active';
        existing.passwordChangedAt = new Date();
        await existing.save();
        console.info(`Updated password for HR administrator ${email} in database "${env.mongoDb}". You can now sign in.`);
        await mongoose.disconnect();
        await done(0);
      }
      console.info(`Administrator ${email} already exists in database "${env.mongoDb}". Idempotent check passed; no changes made.`);
      await mongoose.disconnect();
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

  const u = await User.create({
    email,
    role: 'hr',
    displayName: name,
    passwordHash,
    status,
    permissions: ['cases'],
    passwordChangedAt: password ? new Date() : undefined,
  });

  if (password) {
    console.info(`Created active HR administrator ${email} in database "${env.mongoDb}". Password is set.`);
  } else {
    const inv = await createInvite(u._id);
    console.info(`Created HR administrator ${email} in database "${env.mongoDb}".`);
    console.info('Open this one-time link within 7 days to set the password (do not share it):');
    console.info(inv.url);
  }

  await mongoose.disconnect();
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
