import { describe, expect, it } from 'vitest';
import { amountInWords, ceilRupee, formatINR, roundRupee } from '../src/utils/money.js';
import { addDays, diffDays, todayIST } from '../src/utils/dates.js';
import { DEFAULT_RULES, esiFor, gratuityFor, pfFor, structureFor } from '../src/services/statutory.js';
import { ConfigError, loadEnv } from '../src/config/env.js';
import { mask, scrub } from '../src/utils/mask.js';
import { mobilePhone } from '../src/validators/common.js';
import { createSchema, updateSchema } from '../src/validators/employees.validators.js';

describe('money in paise', () => {
  it('rounds to whole rupees and formats in Indian grouping', () => {
    expect(roundRupee(12349)).toBe(12300);
    expect(roundRupee(12350)).toBe(12400);
    expect(ceilRupee(12301)).toBe(12400);
    expect(formatINR(1234567800)).toBe('₹1,23,45,678');
    expect(amountInWords(150000)).toMatch(/One Thousand Five Hundred/i);
  });
});

describe('dates in IST', () => {
  it('handles month and leap-year boundaries as date-only strings', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(diffDays('2026-01-01', '2026-12-31')).toBe(364);
    expect(todayIST()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('statutory defaults', () => {
  const ACTIVE_RULES = {
    ...DEFAULT_RULES,
    pf: { ...DEFAULT_RULES.pf, enabled: true },
    esi: { ...DEFAULT_RULES.esi, enabled: true },
  };
  const st = structureFor(ACTIVE_RULES, 120000000, { basicPct: 40, hraPctOfBasic: 50 });
  it('builds a ₹12 L structure with employer PF inside CTC', () => {
    expect(st.monthlyPaise).toBe(10000000);
    expect(st.basic).toBe(4000000);
    expect(st.employerPf).toBe(180000); // 12% of the ₹15,000 ceiling
    expect(st.gross).toBe(st.monthlyPaise - st.employerPf);
    expect(st.basic + st.hra + st.special).toBe(st.gross);
  });
  it('caps PF wages at the ceiling and applies ESI only under the wage ceiling', () => {
    expect(pfFor(ACTIVE_RULES, 4000000).employee).toBe(180000);
    expect(esiFor(ACTIVE_RULES, 2000000, 2000000).applies).toBe(true);
    expect(esiFor(ACTIVE_RULES, 2200000, 2200000).applies).toBe(false);
  });
  it('requires five years for gratuity and counts six months or more as a year', () => {
    expect(gratuityFor(DEFAULT_RULES, '2022-01-01', '2026-06-30', 3000000).eligible).toBe(false);
    const g = gratuityFor(DEFAULT_RULES, '2020-01-01', '2026-08-01', 2600000);
    expect(g.eligible).toBe(true);
    expect(g.years).toBe(7);
    expect(g.amountPaise).toBe(roundRupee((15 / 26) * 2600000 * 7));
  });
});

describe('configuration and secrets', () => {
  it('names missing variables without printing any values', () => {
    try {
      loadEnv({ DATABASE_URL: 'postgresql://user:SuperSecret123@db.example.net:5432/hrms' } as any);
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect(String((e as Error).message)).toMatch(/SESSION_SECRET/);
      expect(String((e as Error).message)).not.toMatch(/SuperSecret123/);
    }
  });
  it('rejects a short session secret', () => {
    expect(() => loadEnv({ DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/x_test', SESSION_SECRET: 'short' } as any)).toThrow(/32/);
  });
  it('masks identifiers and scrubs secrets from audit details', () => {
    expect(mask('ABCDE1234F')).not.toContain('ABCDE1');
    expect(JSON.stringify(scrub({ password: 'x1', token: 'y', ok: 1 }))).not.toMatch(/x1|"y"/);
  });
  it('normalizes mobile numbers with spaces, hyphens and +91 prefix', () => {
    expect(mobilePhone.parse('84898 01520')).toBe('8489801520');
    expect(mobilePhone.parse('+91 84898-01520')).toBe('8489801520');
    expect(mobilePhone.parse('')).toBe('');
    expect(() => mobilePhone.parse('12345')).toThrow(/10-digit Indian number/);
  });

  it('validates probationMonths as number or numeric string without coercing empty string to 0', () => {
    const baseCreate = {
      name: 'Test User',
      email: 'test@example.com',
      phone: '9876543210',
      dept: 'Engineering',
      designation: 'Developer',
      role: 'employee',
      state: 'Tamil Nadu',
      doj: '2026-10-01',
      ctc: 600000,
    };
    expect(createSchema.parse({ ...baseCreate, probationMonths: '6' }).probationMonths).toBe(6);
    expect(createSchema.parse({ ...baseCreate, probationMonths: '0' }).probationMonths).toBe(0);
    expect(createSchema.parse({ ...baseCreate, probationMonths: '' }).probationMonths).toBeUndefined();
    expect(updateSchema.parse({ probationMonths: '12' }).probationMonths).toBe(12);
    expect(updateSchema.parse({ probationMonths: '' }).probationMonths).toBeUndefined();
    expect(() => updateSchema.parse({ probationMonths: 'abc' })).toThrow();
    expect(() => updateSchema.parse({ probationMonths: '40' })).toThrow();
  });
});
