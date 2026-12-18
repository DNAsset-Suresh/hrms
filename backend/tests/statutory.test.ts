import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { calculateLine } from '../src/services/payrollEngine.js';
import {
  annualTax,
  chennaiHalfYearlyPt,
  DEFAULT_RULE_META,
  DEFAULT_RULES,
  esiFor,
  evaluateOverallVerification,
  monthlyTdsFor,
  pfFor,
  professionalTax,
  structureFor,
} from '../src/services/statutory.js';

const r = (rupees: number) => rupees * 100;

describe('Statutory rules & calculations (DNAsset Chennai)', () => {
  it('disables automatic PF and ESI deductions while keeping rate config intact', () => {
    const pf = pfFor(DEFAULT_RULES, r(15000));
    expect(pf).toEqual({ wage: 0, employee: 0, eps: 0, epf: 0 });

    const esi = esiFor(DEFAULT_RULES, r(18000), r(18000));
    expect(esi).toEqual({ applies: false, employee: 0, employer: 0 });

    const st = structureFor(DEFAULT_RULES, r(600000), { basicPct: 40, hraPctOfBasic: 50 });
    expect(st.employerPf).toBe(0);
    expect(st.gross).toBe(r(50000));
  });

  it('computes PF and ESI when explicitly enabled after registration', () => {
    const enabledRules = {
      ...DEFAULT_RULES,
      pf: { ...DEFAULT_RULES.pf, enabled: true },
      esi: { ...DEFAULT_RULES.esi, enabled: true },
    };
    const pf = pfFor(enabledRules, r(20000));
    expect(pf.employee).toBe(r(1800));
    expect(pf.eps).toBe(r(1250));
    expect(pf.epf).toBe(r(550));

    const esi = esiFor(enabledRules, r(20000), r(20000));
    expect(esi.applies).toBe(true);
    expect(esi.employee).toBe(r(150));
    expect(esi.employer).toBe(r(650));
  });

  it('applies all 6 Greater Chennai Corporation half-yearly PT slabs accurately', () => {
    expect(chennaiHalfYearlyPt(r(21000))).toBe(0);
    expect(chennaiHalfYearlyPt(r(21001))).toBe(r(180));
    expect(chennaiHalfYearlyPt(r(30000))).toBe(r(180));
    expect(chennaiHalfYearlyPt(r(30001))).toBe(r(425));
    expect(chennaiHalfYearlyPt(r(45000))).toBe(r(425));
    expect(chennaiHalfYearlyPt(r(45001))).toBe(r(930));
    expect(chennaiHalfYearlyPt(r(60000))).toBe(r(930));
    expect(chennaiHalfYearlyPt(r(60001))).toBe(r(1025));
    expect(chennaiHalfYearlyPt(r(75000))).toBe(r(1025));
    expect(chennaiHalfYearlyPt(r(75001))).toBe(r(1250));

    // Non-assessment month (June = 6) deducts 0; September (9) and March (3) deduct full half-year slab
    expect(professionalTax(DEFAULT_RULES, 'Tamil Nadu', r(15000), 6, r(90000))).toBe(0);
    expect(professionalTax(DEFAULT_RULES, 'Tamil Nadu', r(15000), 9, r(90000))).toBe(r(1250));
    expect(professionalTax(DEFAULT_RULES, 'Tamil Nadu', r(5000), 3, r(30000))).toBe(r(180));
  });

  it('calculates Income Tax Act 2025 Section 392(1) TDS for Tax Year 2026-27', () => {
    // Under New Regime, ₹12,75,000 gross - ₹75,000 std deduction = ₹12,00,000 taxable -> rebate makes tax ₹0
    expect(annualTax(DEFAULT_RULES, r(1275000))).toBe(0);
    expect(
      monthlyTdsFor({
        rules: DEFAULT_RULES,
        projectedAnnualGrossPaise: r(1275000),
        month: 4,
      }),
    ).toBe(0);

    // Old regime with ₹2,00,000 declared deductions on ₹10,00,000 gross:
    // Taxable = 10,00,000 - 50,000 - 2,00,000 = 7,50,000 -> 12,500 + 50,000 = 62,500 + 4% cess = 65,000
    const oldAnnual = annualTax(DEFAULT_RULES, r(1000000), { regime: 'Old', declaredDeductionsPaise: r(200000) });
    expect(oldAnnual).toBe(r(65000));

    // Remaining 5 months (Nov = month 11 -> 5 months left), ₹25,000 already deducted -> ₹40,000 / 5 = ₹8,000/month
    expect(
      monthlyTdsFor({
        rules: DEFAULT_RULES,
        projectedAnnualGrossPaise: r(1000000),
        month: 11,
        tdsDeductedYtdPaise: r(25000),
        taxProfile: { regime: 'Old', declaredDeductionsPaise: r(200000) },
      }),
    ).toBe(r(8000));
  });

  it('projects mid-year annual income accurately for TDS when prior HRMS lines do not exist', () => {
    const full30 = Array.from({ length: 30 }, (_, i) => ({
      date: `2026-09-${String(i + 1).padStart(2, '0')}`,
      lop: 0,
      kind: 'present' as const,
    }));
    const emp = {
      _id: new mongoose.Types.ObjectId(),
      code: 'EMP0099',
      name: 'Test Employee',
      dept: 'Engineering',
      designation: 'Lead',
      state: 'Tamil Nadu',
      doj: '2026-01-01',
      ctcPaise: r(1800000), // ₹18,00,000
    };
    const res = calculateLine({
      emp,
      period: '2026-09',
      from: '2026-09-01',
      to: '2026-09-30',
      days: full30 as any,
      revisions: [],
      rules: DEFAULT_RULES,
      payroll: { basicPct: 40, hraPctOfBasic: 50 },
      reimbursementPaise: 0,
      adjustmentPaise: 0,
      halfYearPriorGrossPaise: r(750000),
    });
    // Annual tax on ₹18L New Regime (taxable ₹17.25L after ₹75k std ded) = ₹1,50,800; / 7 months = ₹21,543
    expect(res.deductions.tds).toBe(r(21543));
  });

  it('never marks overall rules Verified while any rule is Pending Verification', () => {
    expect(evaluateOverallVerification(DEFAULT_RULE_META)).toBe(false);

    const documented = {
      ...DEFAULT_RULE_META,
      pf: { ...DEFAULT_RULE_META.pf, verificationStatus: 'Not Applicable' as const },
      esi: { ...DEFAULT_RULE_META.esi, verificationStatus: 'Not Applicable' as const },
    };
    expect(evaluateOverallVerification(documented)).toBe(true);
  });
});
