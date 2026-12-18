import { fmonth, inr } from '../../services/format';
import logoDark from '../../assets/dnasset-logo.png';
import logoWhite from '../../assets/dnasset-logo-white.png';

export function PayslipView({ line, company }: { line: any; company?: string }) {
  const s = line.snapshot;
  const isSpecial = line.kind === 'Off-cycle' || line.kind === 'Supplemental';
  const earn: [string, number][] =
    line.kind === 'Supplemental'
      ? [[line.paymentType || 'Supplemental earning', line.earnings.bonus ?? line.grossPaise]]
      : [
          ['Basic', line.earnings.basic || 0],
          ['House rent allowance', line.earnings.hra || 0],
          ['Special allowance', line.earnings.special || 0],
        ];
  const ded: [string, number][] = [
    ['Provident fund', line.deductions.pf || 0],
    ['ESI', line.deductions.esi || 0],
    ['Professional tax', line.deductions.pt || 0],
    ['Income tax (TDS)', line.deductions.tds || 0],
    ...(line.deductions.extra ? ([['Additional deductions', line.deductions.extra]] as [string, number][]) : []),
  ];
  return (
    <div className="slip" id="payslip">
      <div className="slip-h">
        <div>
          <span className="login-logo" style={{ maxWidth: 165, marginBottom: 4 }}>
            <img className="logo-for-light" src={logoDark} alt={company || 'DNAsset'} style={{ maxHeight: 44 }} />
            <img className="logo-for-dark" src={logoWhite} alt={company || 'DNAsset'} style={{ maxHeight: 44 }} />
          </span>
          <div className="sm muted">
            {isSpecial ? `${line.kind} Payslip` : 'Payslip'} for {fmonth(line.period)}
            {line.runCode ? ` · ${line.runCode}` : ''}
            {line.paymentType ? ` · ${line.paymentType}` : ''}
          </div>
          {line.paymentRef && <div className="sm muted">Payment ref: {line.paymentRef}{line.paymentDate ? ` · Paid on ${line.paymentDate}` : ''}</div>}
        </div>
        <div className="sm slip-emp">{s.name} · <span className="mono">{s.code}</span><br />{s.designation}, {s.dept}</div>
      </div>
      <div className="slip-cols">
        <div className="tbl-wrap"><table><tbody>
          <tr><td>Days in month</td><td className="num">{line.daysInPeriod}</td></tr>
          <tr><td>Employed days</td><td className="num">{line.eligibleDays}</td></tr>
          <tr><td>LOP days</td><td className="num">{line.lopDays}</td></tr>
          <tr><td>Paid days</td><td className="num">{line.paidDays}</td></tr>
        </tbody></table></div>
        <div className="tbl-wrap"><table><tbody>
          <tr><td>PAN</td><td className="num mono">{s.pan || '—'}</td></tr>
          <tr><td>UAN</td><td className="num mono">{s.uan || '—'}</td></tr>
          <tr><td>Bank account</td><td className="num mono">{s.bankAccount || '—'}</td></tr>
          <tr><td>Work state</td><td className="num">{s.state}</td></tr>
        </tbody></table></div>
      </div>
      <div className="slip-cols">
        <div className="tbl-wrap"><table><thead><tr><th>Earnings</th><th className="num">₹</th></tr></thead><tbody>
          {earn.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{inr(v)}</td></tr>)}
          {line.reimbursementPaise > 0 && <tr><td>Reimbursements</td><td className="num">{inr(line.reimbursementPaise)}</td></tr>}
          {line.earnings.adjustment ? <tr><td>Adjustment (arrears / recovery)</td><td className="num">{inr(line.earnings.adjustment)}</td></tr> : null}
          <tr className="tot"><td>Gross earnings</td><td className="num">{inr(line.grossPaise + line.reimbursementPaise + (line.earnings.adjustment || 0))}</td></tr>
        </tbody></table></div>
        <div className="tbl-wrap"><table><thead><tr><th>Deductions</th><th className="num">₹</th></tr></thead><tbody>
          {ded.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{inr(v)}</td></tr>)}
          <tr className="tot"><td>Total deductions</td><td className="num">{inr(line.totalDeductionsPaise)}</td></tr>
        </tbody></table></div>
      </div>
      <div className="net"><span>Net pay</span><b>{inr(line.netPaise)}</b><span className="sm">Rupees {words(line.netPaise)} only</span></div>
      <p className="sm muted">Employer contributions (not deducted): EPF {inr(line.employer.epf)}, EPS {inr(line.employer.eps)}, ESI {inr(line.employer.esi)}. Computer-generated from locked payroll; identifiers masked.</p>
    </div>
  );
}
function words(paise: number) {
  let n = Math.round(Math.abs(paise) / 100);
  if (!n) return 'Zero';
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number) => (x < 20 ? a[x] : b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : ''));
  const three = (x: number) => (x >= 100 ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' : '') : '') + (x % 100 ? two(x % 100) : '');
  const o: string[] = [];
  const cr = Math.floor(n / 1e7); n %= 1e7; const l = Math.floor(n / 1e5); n %= 1e5; const th = Math.floor(n / 1e3); n %= 1e3;
  if (cr) o.push(three(cr) + ' Crore'); if (l) o.push(two(l) + ' Lakh'); if (th) o.push(two(th) + ' Thousand'); if (n) o.push(three(n));
  return o.join(' ');
}
