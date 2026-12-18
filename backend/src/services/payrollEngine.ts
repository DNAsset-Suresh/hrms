import { esiFor, monthlyTdsFor, pfFor, professionalTax, remainingFinancialMonths, structureFor, type Rules } from './statutory.js';
import { ctcAt, type Rev } from './compensation.js';
import type { DayInfo } from './dayStatus.js';
import { daysInMonth, monthEnd, monthStart } from '../utils/dates.js';
import { roundRupee } from '../utils/money.js';

export type EmpForPay = {
  id: string;
  _id?: string;
  code: string;
  name: string;
  dept: string;
  designation: string;
  state: string;
  doj: string;
  lwd?: string | null;
  ctcPaise: number;
  pan?: string | null;
  uan?: string | null;
  esic?: string | null;
  bankAccount?: string | null;
  ifsc?: string | null;
  taxRegime?: string | null;
  taxDeclaredDeductionsPaise?: number | null;
  taxProfile?: { regime?: 'New' | 'Old'; declaredDeductionsPaise?: number };
};

/** Employment window inside a period, from joining/leaving dates (not current status). */
export function employmentWindow(e: { doj: string; lwd?: string | null }, period: string, excluded: { from: string; to: string }[] = []) {
  const a = monthStart(period);
  const b = monthEnd(period);
  const from = e.doj > a ? e.doj : a;
  const to = e.lwd && e.lwd < b ? e.lwd : b;
  if (from > to) return null;
  return { from, to, excluded };
}

export type PayInput = {
  emp: EmpForPay;
  period: string;
  from: string; // window start (inclusive)
  to: string; // window end (inclusive)
  days: DayInfo[]; // for [from, to]
  excludedDates?: Set<string>; // dates already paid elsewhere (e.g. settlement)
  revisions: Rev[];
  rules: Rules;
  payroll: { basicPct: number; hraPctOfBasic: number };
  reimbursementPaise: number;
  adjustmentPaise: number;
  halfYearPriorGrossPaise?: number;
  fyPriorGrossPaise?: number;
  fyPriorTdsPaise?: number;
};

/**
 * Pure calculation for one employee and period. Components are accrued per
 * calendar day (ctc effective that day x payable fraction / days in month), so
 * mid-month joining, leaving, revisions and LOP all prorate consistently.
 */
export function calculateLine(p: PayInput) {
  const [y, m] = p.period.split('-').map(Number);
  const D = daysInMonth(y, m);
  let basic = 0, hra = 0, special = 0, lop = 0, eligible = 0, paid = 0, missing = 0;
  for (const d of p.days) {
    if (p.excludedDates?.has(d.date)) continue;
    eligible++;
    lop += d.lop;
    if (d.kind === 'missing') missing++;
    const f = 1 - d.lop;
    paid += f;
    const st = structureFor(p.rules, ctcAt(p.emp.ctcPaise, p.revisions, d.date), p.payroll);
    basic += (st.basic * f) / D;
    hra += (st.hra * f) / D;
    special += (st.special * f) / D;
  }
  basic = roundRupee(basic);
  hra = roundRupee(hra);
  special = roundRupee(special);
  const gross = basic + hra + special;
  const fullMonth = structureFor(p.rules, ctcAt(p.emp.ctcPaise, p.revisions, p.to), p.payroll);
  const pf = pfFor(p.rules, basic);
  const esi = esiFor(p.rules, fullMonth.gross, gross);
  const halfYearGross = (p.halfYearPriorGrossPaise || 0) + gross;
  const pt = gross > 0 ? professionalTax(p.rules, p.emp.state, gross, m, halfYearGross) : 0;
  const remMonths = remainingFinancialMonths(m);
  const fyStartYear = m >= 4 ? y : y - 1;
  const fyStartPeriod = `${fyStartYear}-04`;
  const dojPeriod = p.emp.doj.slice(0, 7);
  const effectiveStartPeriod = dojPeriod > fyStartPeriod ? dojPeriod : fyStartPeriod;
  const [sy, sm] = effectiveStartPeriod.split('-').map(Number);
  const elapsedMonthsInFy = Math.max(1, (y - sy) * 12 + (m - sm) + 1);
  const priorGross =
    p.fyPriorGrossPaise && p.fyPriorGrossPaise > 0
      ? p.fyPriorGrossPaise
      : fullMonth.gross * Math.max(0, elapsedMonthsInFy - 1);
  const projectedAnnualGross = priorGross + gross + fullMonth.gross * Math.max(0, remMonths - 1);
  const tds =
    gross > 0
      ? monthlyTdsFor({
          rules: p.rules,
          projectedAnnualGrossPaise: projectedAnnualGross,
          month: m,
          tdsDeductedYtdPaise: p.fyPriorTdsPaise || 0,
          taxProfile: p.emp.taxProfile ?? {
            regime: p.emp.taxRegime === 'Old' ? 'Old' : 'New',
            declaredDeductionsPaise: p.emp.taxDeclaredDeductionsPaise ?? 0,
          },
        })
      : 0;
  const deductions = { pf: gross > 0 ? pf.employee : 0, esi: esi.employee, pt, tds };
  const totalDeductions = deductions.pf + deductions.esi + deductions.pt + deductions.tds;
  const warnings: string[] = [];
  if (missing) warnings.push(`${missing} working day(s) without attendance or leave were treated as paid.`);
  if (deductions.pf > 0 && !p.emp.uan) warnings.push('UAN missing for a PF-covered employee.');
  if (deductions.tds > 0 && !p.emp.pan) warnings.push('PAN missing while TDS is deducted (higher TDS rate may apply).');
  if (esi.applies && !p.emp.esic) warnings.push('ESI IP number missing for an ESI-covered employee.');
  if (!p.emp.bankAccount || !p.emp.ifsc) warnings.push('Bank account or IFSC missing.');
  return {
    daysInPeriod: D,
    eligibleDays: eligible,
    lopDays: lop,
    paidDays: Math.round(paid * 100) / 100,
    earnings: { basic, hra, special, adjustment: p.adjustmentPaise },
    grossPaise: gross,
    reimbursementPaise: p.reimbursementPaise,
    deductions,
    employer: { epf: gross > 0 ? pf.epf : 0, eps: gross > 0 ? pf.eps : 0, esi: esi.employer, pfWage: pf.wage },
    totalDeductionsPaise: totalDeductions,
    netPaise: gross + p.reimbursementPaise + p.adjustmentPaise - totalDeductions,
    structure: fullMonth,
    warnings,
  };
}
