import { KV } from '../../components/ui';
import { inr } from '../../services/format';

export interface SalaryEstimate {
  readonly annualCtc: number;
  readonly state: string;
}

export function SalaryBreakdown({ estimate }: { readonly estimate: SalaryEstimate }) {
  const monthlyGross = Math.round(estimate.annualCtc / 12);
  const basic = Math.round(monthlyGross * 0.5);
  const hra = Math.round(monthlyGross * 0.25);
  const special = Math.max(0, monthlyGross - basic - hra);
  const pf = Math.round(Math.min(basic, 15000) * 0.12);
  const esi = monthlyGross <= 21000 ? Math.round(monthlyGross * 0.0075) : 0;
  const pt = estimate.state === 'Tamil Nadu' || estimate.state === 'Karnataka' ? 200 : 0;
  const monthlyNet = Math.max(0, monthlyGross - pf - esi - pt);

  return (
    <KV
      rows={[
        ['Monthly Gross (est.)', inr(monthlyGross * 100)],
        ['Basic (50%)', inr(basic * 100)],
        ['HRA (25%)', inr(hra * 100)],
        ['Special Allowance', inr(special * 100)],
        ['Employee PF (est.)', inr(pf * 100)],
        ['Employee ESI (est.)', inr(esi * 100)],
        ['Professional Tax (est.)', inr(pt * 100)],
        ['Estimated Take-Home (pre-TDS)', <b key="net">{inr(monthlyNet * 100)}</b>],
      ]}
    />
  );
}
