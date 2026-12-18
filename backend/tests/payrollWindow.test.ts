import { afterEach, describe, expect, it } from 'vitest';
import { assertPayrollProcessingWindowOpen, isPayrollProcessingWindowOpen } from '../src/controllers/payroll.controller.js';

afterEach(() => {
  delete process.env.ENFORCE_PAYROLL_WINDOW_IN_TEST;
});

describe('Payroll processing date window (30th to 02nd)', () => {
  it('allows only dates 30, 31, 01, and 02', () => {
    expect(isPayrollProcessingWindowOpen('2026-12-29')).toBe(false);
    expect(isPayrollProcessingWindowOpen('2026-12-30')).toBe(true);
    expect(isPayrollProcessingWindowOpen('2026-12-31')).toBe(true);
    expect(isPayrollProcessingWindowOpen('2026-12-01')).toBe(true);
    expect(isPayrollProcessingWindowOpen('2026-12-02')).toBe(true);
    expect(isPayrollProcessingWindowOpen('2026-12-03')).toBe(false);
    expect(isPayrollProcessingWindowOpen('2026-12-16')).toBe(false);
  });

  it('throws 422 RULE_VIOLATION outside 30th–02nd when enforced', () => {
    process.env.ENFORCE_PAYROLL_WINDOW_IN_TEST = '1';
    expect(() => assertPayrollProcessingWindowOpen('2026-12-16')).toThrow(/30th to 2nd/i);
    expect(() => assertPayrollProcessingWindowOpen('2026-12-30')).not.toThrow();
    expect(() => assertPayrollProcessingWindowOpen('2026-12-02')).not.toThrow();
  });
});
