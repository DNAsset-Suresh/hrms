import { desc, lte } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { statutoryRuleSets } from '../db/schema/index.js';
import { fromDbDate } from '../db/serialize.js';
import { ceilRupee, roundRupee } from '../utils/money.js';
import { diffDays } from '../utils/dates.js';

/**
 * Statutory rule configuration. All values are stored in an effective-dated
 * StatutoryRuleSet document and can be changed by HR.
 */
export const RULE_VERIFICATION_STATUSES = [
  'Verified',
  'Pending Verification',
  'Not Applicable',
  'Registration Required',
  'Registration Completed',
] as const;
export type RuleVerificationStatus = (typeof RULE_VERIFICATION_STATUSES)[number];
export type RuleKey = 'pf' | 'esi' | 'pt' | 'tds';

export type RuleMetaItem = {
  ruleName: string;
  registrationStatus: string;
  applicable: boolean;
  verificationStatus: RuleVerificationStatus;
  effectiveFrom: string;
  effectiveTo?: string;
  sourceName: string;
  sourceUrl: string;
  verifiedAt?: string;
  verifiedBy?: string;
  notes?: string;
  reason: string;
};
export type RuleMetaMap = Record<RuleKey, RuleMetaItem>;

export type PtSlab = { fromPaise: number; amountPaise: number; febAmountPaise?: number };
export type PtRangeSlab = { uptoPaise: number | null; amountPaise: number };
export type TaxRegimeConfig = {
  standardDeductionPaise: number;
  slabs: { uptoPaise: number | null; rate: number }[];
  rebateIncomeLimitPaise: number;
  cessRate: number;
};

export type Rules = {
  pf: { enabled?: boolean; employeeRate: number; employerRate: number; epsRate: number; wageCeilingPaise: number; epsMaxPaise: number };
  esi: { enabled?: boolean; employeeRate: number; employerRate: number; wageCeilingPaise: number };
  pt: Record<string, PtSlab[]>;
  ptMode?: Record<string, 'monthly' | 'half_yearly_gcc'>;
  ptChennai?: PtRangeSlab[];
  tds: TaxRegimeConfig & { taxYear?: string; oldRegime?: TaxRegimeConfig };
  gratuity: { minServiceDays: number; daysWagesPerYear: number; divisor: number; capPaise: number };
  filing: { pfDay: number; esiDay: number; tdsDay: number; tdsMarchDue: string };
};

const r = (rupees: number) => rupees * 100;

export const GCC_PT_SLABS: PtRangeSlab[] = [
  { uptoPaise: r(21000), amountPaise: 0 },
  { uptoPaise: r(30000), amountPaise: r(180) },
  { uptoPaise: r(45000), amountPaise: r(425) },
  { uptoPaise: r(60000), amountPaise: r(930) },
  { uptoPaise: r(75000), amountPaise: r(1025) },
  { uptoPaise: null, amountPaise: r(1250) },
];

export const DEFAULT_RULES: Rules = {
  pf: { enabled: false, employeeRate: 0.12, employerRate: 0.12, epsRate: 0.0833, wageCeilingPaise: r(15000), epsMaxPaise: r(1250) },
  esi: { enabled: false, employeeRate: 0.0075, employerRate: 0.0325, wageCeilingPaise: r(21000) },
  ptMode: { 'Tamil Nadu': 'half_yearly_gcc' },
  ptChennai: GCC_PT_SLABS,
  pt: {
    Karnataka: [{ fromPaise: r(25000), amountPaise: r(200) }],
    Maharashtra: [
      { fromPaise: r(7500) + 1, amountPaise: r(175) },
      { fromPaise: r(10000) + 1, amountPaise: r(200), febAmountPaise: r(300) },
    ],
    'Tamil Nadu': [
      { fromPaise: r(21000) + 1, amountPaise: r(180) },
      { fromPaise: r(30000) + 1, amountPaise: r(425) },
      { fromPaise: r(45000) + 1, amountPaise: r(930) },
      { fromPaise: r(60000) + 1, amountPaise: r(1025) },
      { fromPaise: r(75000) + 1, amountPaise: r(1250) },
    ],
    'West Bengal': [
      { fromPaise: r(10000) + 1, amountPaise: r(110) },
      { fromPaise: r(15000) + 1, amountPaise: r(130) },
      { fromPaise: r(25000) + 1, amountPaise: r(150) },
      { fromPaise: r(40000) + 1, amountPaise: r(200) },
    ],
    Telangana: [
      { fromPaise: r(15000) + 1, amountPaise: r(150) },
      { fromPaise: r(20000) + 1, amountPaise: r(200) },
    ],
    Gujarat: [{ fromPaise: r(12000), amountPaise: r(200) }],
  },
  tds: {
    taxYear: '2026-27',
    standardDeductionPaise: r(75000),
    slabs: [
      { uptoPaise: r(400000), rate: 0 },
      { uptoPaise: r(800000), rate: 0.05 },
      { uptoPaise: r(1200000), rate: 0.1 },
      { uptoPaise: r(1600000), rate: 0.15 },
      { uptoPaise: r(2000000), rate: 0.2 },
      { uptoPaise: r(2400000), rate: 0.25 },
      { uptoPaise: null, rate: 0.3 },
    ],
    rebateIncomeLimitPaise: r(1200000),
    cessRate: 0.04,
    oldRegime: {
      standardDeductionPaise: r(50000),
      slabs: [
        { uptoPaise: r(250000), rate: 0 },
        { uptoPaise: r(500000), rate: 0.05 },
        { uptoPaise: r(1000000), rate: 0.2 },
        { uptoPaise: null, rate: 0.3 },
      ],
      rebateIncomeLimitPaise: r(500000),
      cessRate: 0.04,
    },
  },
  gratuity: { minServiceDays: 4 * 365 + 240, daysWagesPerYear: 15, divisor: 26, capPaise: r(2000000) },
  filing: { pfDay: 15, esiDay: 15, tdsDay: 7, tdsMarchDue: '04-30' },
};

export const DEFAULT_RULE_META: RuleMetaMap = {
  pf: {
    ruleName: 'EPF (Employees’ Provident Fund)',
    registrationStatus: 'Not registered',
    applicable: false,
    verificationStatus: 'Pending Verification',
    effectiveFrom: '2026-04-01',
    sourceName: 'EPFO — Employees’ Provident Funds & Miscellaneous Provisions Act, 1952',
    sourceUrl: 'https://www.epfindia.gov.in',
    notes: 'Review required when active employee count reaches 20 or upon voluntary registration.',
    reason: 'Establishment has fewer than 10 employees and is not registered under EPF; automatic deductions disabled pending applicability verification.',
  },
  esi: {
    ruleName: 'ESI (Employees’ State Insurance)',
    registrationStatus: 'Not registered',
    applicable: false,
    verificationStatus: 'Pending Verification',
    effectiveFrom: '2026-04-01',
    sourceName: 'ESIC — Employees’ State Insurance Act, 1948',
    sourceUrl: 'https://www.esic.gov.in',
    notes: 'Review required when active employee count reaches 10 (or hazardous/special provisions apply).',
    reason: 'Establishment has fewer than 10 employees and is not registered under ESIC; automatic deductions disabled pending applicability verification.',
  },
  pt: {
    ruleName: 'Professional Tax — Greater Chennai Corporation',
    registrationStatus: 'Applicable (Greater Chennai Corporation limits)',
    applicable: true,
    verificationStatus: 'Verified',
    effectiveFrom: '2026-04-01',
    sourceName: 'Greater Chennai Corporation Revenue Department',
    sourceUrl: 'https://chennaicorporation.gov.in',
    notes: 'Half-yearly slabs applied on gross income for Apr–Sep (H1) and Oct–Mar (H2).',
    reason: 'Office is within Greater Chennai Corporation limits; official half-yearly PT slabs configured and verified.',
  },
  tds: {
    ruleName: 'Income Tax / TDS — Tax Year 2026–27',
    registrationStatus: 'Applicable (Income Tax Act, 2025)',
    applicable: true,
    verificationStatus: 'Verified',
    effectiveFrom: '2026-04-01',
    sourceName: 'Income Tax Department — Income Tax Act, 2025, Section 392(1)',
    sourceUrl: 'https://www.incometaxindia.gov.in',
    notes: 'Supports employee-specific regime (New/Old), declarations, and remaining-month TDS calculation.',
    reason: 'Salary TDS under Section 392(1) of Income Tax Act, 2025 configured for Tax Year 2026–27.',
  },
};

export const DEFAULT_RULES_SOURCE =
  'DNAsset Chennai configuration: Greater Chennai Corporation PT & Income Tax Act, 2025 Sec 392(1) verified; EPF & ESI pending applicability verification (not registered, <10 employees).';

export function evaluateOverallVerification(meta?: Partial<RuleMetaMap> | null): boolean {
  if (!meta) return false;
  const keys: RuleKey[] = ['pf', 'esi', 'pt', 'tds'];
  for (const k of keys) {
    const m = meta[k];
    if (!m || !m.sourceName?.trim() || !m.reason?.trim()) return false;
    if (m.applicable) {
      if (m.verificationStatus !== 'Verified' && m.verificationStatus !== 'Registration Completed') return false;
      if (!m.sourceUrl?.trim()) return false;
    } else {
      if (m.verificationStatus !== 'Not Applicable') return false;
    }
  }
  return true;
}

export async function rulesFor(date: string) {
  const db = getDb();
  const [rs] = await db
    .select()
    .from(statutoryRuleSets)
    .where(lte(statutoryRuleSets.effectiveFrom, date))
    .orderBy(desc(statutoryRuleSets.effectiveFrom))
    .limit(1);
  if (rs) {
    const ruleMeta = rs.ruleMeta ? ({ ...DEFAULT_RULE_META, ...rs.ruleMeta } as RuleMetaMap) : DEFAULT_RULE_META;
    const verified = rs.ruleMeta ? evaluateOverallVerification(ruleMeta) && !!rs.verified : !!rs.verified;
    return {
      id: rs.id,
      effectiveFrom: fromDbDate(rs.effectiveFrom),
      effectiveTo: fromDbDate(rs.effectiveTo),
      verified,
      source: rs.source,
      rules: rs.rules as Rules,
      ruleMeta,
    };
  }
  return {
    id: null,
    effectiveFrom: '2026-04-01',
    effectiveTo: '',
    verified: evaluateOverallVerification(DEFAULT_RULE_META),
    source: DEFAULT_RULES_SOURCE,
    rules: DEFAULT_RULES,
    ruleMeta: DEFAULT_RULE_META,
  };
}

export function chennaiHalfYearlyPt(halfYearGrossPaise: number, slabs: PtRangeSlab[] = GCC_PT_SLABS): number {
  if (halfYearGrossPaise <= 0) return 0;
  for (const s of slabs) {
    if (s.uptoPaise == null || halfYearGrossPaise <= s.uptoPaise) return s.amountPaise;
  }
  return slabs[slabs.length - 1]?.amountPaise ?? 0;
}

export function professionalTax(
  rules: Rules,
  state: string,
  monthlyGrossPaise: number,
  month: number,
  halfYearGrossPaise?: number,
) {
  if (monthlyGrossPaise <= 0 && (!halfYearGrossPaise || halfYearGrossPaise <= 0)) return 0;
  if (rules.ptMode?.[state] === 'half_yearly_gcc') {
    const slabs = rules.ptChennai?.length ? rules.ptChennai : GCC_PT_SLABS;
    if (halfYearGrossPaise !== undefined) {
      // Half-year 1: Apr (4) – Sep (9); Half-year 2: Oct (10) – Mar (3).
      // Deduct in the half-yearly assessment month (Sep or Mar).
      if (month !== 9 && month !== 3) return 0;
      return chennaiHalfYearlyPt(halfYearGrossPaise, slabs);
    }
    // Monthly estimate for compensation preview
    return roundRupee(chennaiHalfYearlyPt(monthlyGrossPaise * 6, slabs) / 6);
  }
  const slabs = [...(rules.pt[state] || [])].sort((a, b) => a.fromPaise - b.fromPaise);
  let hit: PtSlab | undefined;
  for (const s of slabs) if (monthlyGrossPaise >= s.fromPaise) hit = s;
  if (!hit || monthlyGrossPaise <= 0) return 0;
  return month === 2 && hit.febAmountPaise != null ? hit.febAmountPaise : hit.amountPaise;
}

/** Annual income tax under Income Tax Act, 2025 Section 392(1), supporting New and Old regimes. */
export function annualTax(
  rules: Rules,
  annualGrossPaise: number,
  taxProfile?: { regime?: 'New' | 'Old'; declaredDeductionsPaise?: number } | null,
) {
  const regime = taxProfile?.regime === 'Old' && rules.tds.oldRegime ? 'Old' : 'New';
  const t: TaxRegimeConfig = regime === 'Old' && rules.tds.oldRegime ? rules.tds.oldRegime : rules.tds;
  const extraDeductions = regime === 'Old' ? Math.max(0, taxProfile?.declaredDeductionsPaise || 0) : 0;
  const taxable = Math.max(0, annualGrossPaise - t.standardDeductionPaise - extraDeductions);
  let tax = 0;
  let prev = 0;
  for (const s of t.slabs) {
    const lim = s.uptoPaise ?? Infinity;
    if (taxable > prev) tax += (Math.min(taxable, lim) - prev) * s.rate;
    prev = lim;
  }
  if (taxable <= t.rebateIncomeLimitPaise) tax = 0;
  else if (regime === 'New') tax = Math.min(tax, taxable - t.rebateIncomeLimitPaise); // marginal relief
  return roundRupee(tax * (1 + t.cessRate));
}

export function remainingFinancialMonths(month: number): number {
  return month >= 4 ? 16 - month : 4 - month;
}

export function monthlyTdsFor(params: {
  rules: Rules;
  projectedAnnualGrossPaise: number;
  month: number;
  tdsDeductedYtdPaise?: number;
  taxProfile?: { regime?: 'New' | 'Old'; declaredDeductionsPaise?: number } | null;
}) {
  const annual = annualTax(params.rules, params.projectedAnnualGrossPaise, params.taxProfile);
  if (annual <= 0) return 0;
  const rem = Math.max(1, remainingFinancialMonths(params.month));
  const remainingTax = Math.max(0, annual - (params.tdsDeductedYtdPaise || 0));
  return roundRupee(remainingTax / rem);
}

export function pfFor(rules: Rules, basicEarnedPaise: number) {
  if (rules.pf?.enabled === false || basicEarnedPaise <= 0) {
    return { wage: 0, employee: 0, eps: 0, epf: 0 };
  }
  const wage = Math.min(basicEarnedPaise, rules.pf.wageCeilingPaise);
  const employee = roundRupee(wage * rules.pf.employeeRate);
  const employerTotal = roundRupee(wage * rules.pf.employerRate);
  const eps = Math.min(rules.pf.epsMaxPaise, roundRupee(wage * rules.pf.epsRate));
  return { wage, employee, eps, epf: employerTotal - eps };
}

export function esiFor(rules: Rules, fullMonthGrossPaise: number, earnedGrossPaise: number) {
  if (rules.esi?.enabled === false) {
    return { applies: false, employee: 0, employer: 0 };
  }
  const applies = fullMonthGrossPaise <= rules.esi.wageCeilingPaise && earnedGrossPaise > 0;
  return {
    applies,
    employee: applies ? ceilRupee(earnedGrossPaise * rules.esi.employeeRate) : 0,
    employer: applies ? ceilRupee(earnedGrossPaise * rules.esi.employerRate) : 0,
  };
}

export type Structure = { annualCtcPaise: number; monthlyPaise: number; basic: number; hra: number; special: number; gross: number; employerPf: number };
/** Monthly structure from annual CTC. Employer PF is included only when PF is enabled. */
export function structureFor(rules: Rules, annualCtcPaise: number, payroll: { basicPct: number; hraPctOfBasic: number }): Structure {
  const m = Math.round(annualCtcPaise / 12);
  const basic = roundRupee((m * payroll.basicPct) / 100);
  const employerPf = rules.pf?.enabled === false ? 0 : roundRupee(Math.min(basic, rules.pf.wageCeilingPaise) * rules.pf.employerRate);
  const gross = Math.max(basic, m - employerPf);
  const hra = Math.min(roundRupee((basic * payroll.hraPctOfBasic) / 100), gross - basic);
  const special = gross - basic - hra;
  return { annualCtcPaise, monthlyPaise: m, basic, hra, special, gross, employerPf };
}

export function gratuityFor(rules: Rules, doj: string, asOf: string, monthlyBasicPaise: number) {
  const days = Math.max(0, diffDays(doj, asOf) + 1);
  const exactYears = days / 365.25;
  let years = Math.floor(exactYears);
  if (exactYears - years >= 0.5) years++; // service over six months counts as a year
  const eligible = days >= rules.gratuity.minServiceDays;
  const amount = Math.min(rules.gratuity.capPaise, roundRupee((rules.gratuity.daysWagesPerYear / rules.gratuity.divisor) * monthlyBasicPaise * years));
  return { serviceDays: days, exactYears: Math.round(exactYears * 100) / 100, years, eligible, amountPaise: eligible ? amount : 0 };
}
