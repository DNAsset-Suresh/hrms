/**
 * Date helpers. Business dates are date-only strings (YYYY-MM-DD) interpreted in
 * Asia/Kolkata. They are compared lexically and never converted through a local
 * timezone, which avoids off-by-one shifts. Timestamps are stored as UTC Dates.
 */
export const TZ = 'Asia/Kolkata';
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isDateOnly(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}
export const isMonth = (s: unknown): s is string => typeof s === 'string' && MONTH_RE.test(s);

export function daysInMonth(y: number, m: number) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function toUTC(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function fromUTC(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}
export const addDays = (s: string, n: number) => fromUTC(toUTC(s) + n * 86400000);
/** Whole days from a to b (b - a). */
export const diffDays = (a: string, b: string) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
export const weekday = (s: string) => new Date(toUTC(s)).getUTCDay(); // 0 = Sunday
export const monthStart = (m: string) => `${m}-01`;
export function monthEnd(m: string) {
  const [y, mo] = m.split('-').map(Number);
  return `${m}-${String(daysInMonth(y, mo)).padStart(2, '0')}`;
}
export function shiftMonth(m: string, k: number) {
  const [y, mo] = m.split('-').map(Number);
  const t = y * 12 + (mo - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export function* eachDay(a: string, b: string) {
  for (let d = a; d <= b; d = addDays(d, 1)) yield d;
}

/** Today's business date in Asia/Kolkata. `now` is injectable for tests. */
export function todayIST(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
/** HH:MM in Asia/Kolkata for a UTC instant. */
export function timeIST(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
}
export const currentMonthIST = (now?: Date) => todayIST(now).slice(0, 7);

/** Completed years between two date-only values using calendar arithmetic. */
export function ageOn(dob: string, on: string) {
  const [y1, m1, d1] = dob.split('-').map(Number);
  const [y2, m2, d2] = on.split('-').map(Number);
  let age = y2 - y1;
  if (m2 < m1 || (m2 === m1 && d2 < d1)) age--;
  return age;
}

/** Indian financial year label for a date, e.g. 2026-05-01 -> "FY 2026-27". */
export function fyOf(s: string) {
  const [y, m] = s.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
export function minutesBetween(a: string, b: string) {
  const [h1, m1] = a.split(':').map(Number);
  const [h2, m2] = b.split(':').map(Number);
  return h2 * 60 + m2 - (h1 * 60 + m1);
}
