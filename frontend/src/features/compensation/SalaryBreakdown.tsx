import { KV } from '../../components/ui';
import { inr } from '../../services/format';

export function Breakdown({ b }: { b: any }) {
  const s = b.structure;
  return (
    <>
      <KV rows={[
        ['Annual CTC', inr(s.annualCtcPaise)],
        ['Monthly CTC', inr(s.monthlyPaise)],
        ['Basic', inr(s.basic)],
        ['HRA', inr(s.hra)],
        ['Special allowance', inr(s.special)],
        ['Gross monthly', <b key="g">{inr(s.gross)}</b>],
        ['Employer PF (part of CTC)', inr(s.employerPf)],
        ['Employee PF', `− ${inr(b.monthly.pf)}`],
        ['Employee ESI', `− ${inr(b.monthly.esi)}`],
        ['Professional tax', `− ${inr(b.monthly.pt)}`],
        ['Estimated TDS (new regime)', `− ${inr(b.monthly.tds)}`],
        ['Estimated take-home', <b key="n">{inr(b.monthly.net)}</b>],
      ]} />
      {!b.rules.verified && <p className="sm warn-text">Estimate only. Statutory rates are not verified against current law ({b.rules.source || 'source not recorded'}).</p>}
    </>
  );
}
