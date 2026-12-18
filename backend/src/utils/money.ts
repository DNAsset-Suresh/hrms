/**
 * Money is stored as integer paise (1 rupee = 100 paise) in Number fields; the
 * largest values here (crores of rupees) stay far below 2^53. Statutory amounts
 * are rounded to whole rupees, as payroll registers and challans use whole rupees.
 */
export const rupees = (r: number) => Math.round(r * 100);
export const toRupees = (p: number) => p / 100;
/** Round paise to the nearest whole rupee (half away from zero). */
export const roundRupee = (p: number) => Math.sign(p) * Math.round(Math.abs(p) / 100) * 100;
/** Round paise up to the next whole rupee (used where rules say "next higher rupee", e.g. ESI). */
export const ceilRupee = (p: number) => Math.ceil(p / 100) * 100;
export const pct = (p: number, rate: number) => p * rate;

export function formatINR(p: number) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(p / 100);
}

export function amountInWords(paise: number) {
  let n = Math.round(Math.abs(paise) / 100);
  if (n === 0) return 'Zero';
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number) => (x < 20 ? a[x] : b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : ''));
  const three = (x: number) => (x >= 100 ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' : '') : '') + (x % 100 ? two(x % 100) : '');
  const out: string[] = [];
  const cr = Math.floor(n / 1e7); n %= 1e7;
  const l = Math.floor(n / 1e5); n %= 1e5;
  const th = Math.floor(n / 1e3); n %= 1e3;
  if (cr) out.push(three(cr) + ' Crore');
  if (l) out.push(two(l) + ' Lakh');
  if (th) out.push(two(th) + ' Thousand');
  if (n) out.push(three(n));
  return out.join(' ');
}
