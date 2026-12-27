const inrFmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inrFmt2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Paise to "₹1,23,456". */
export const inr = (paise?: number | null, decimals = false) => (paise == null ? '—' : (decimals ? inrFmt2 : inrFmt).format(paise / 100));
export const num = (n?: number | null) => (n == null ? '—' : new Intl.NumberFormat('en-IN').format(n));
/** Date-only "2026-11-27" -> "27 Nov 2026" without timezone shifts. */
export function fdate(d?: string | null) {
  if (!d) return '—';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number);
  if (!y || !m || !day) return d;
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
/** Timestamp -> IST date & time. */
export const fdt = (t?: string | Date | null) => (t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const fmonth = (m?: string) => (m ? new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '—');
export function todayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}
export const thisMonth = () => todayIST().slice(0, 7);
export function shiftMonth(m: string, k: number) {
  const t = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export const ROLE_LABEL: Record<string, string> = { hr: 'HR admin', manager: 'Manager', employee: 'Employee' };

const ROLE_FALLBACK_NAME: Record<string, string> = {
  hr: 'HR Admin',
  manager: 'Manager',
  employee: 'Employee',
};

/** Cleans display names (guards against stray backslashes or punctuation-only values). */
export function safeDisplayName(raw?: string | null, role?: string) {
  const cleaned = String(raw || '')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || !/[a-zA-Z0-9]/.test(cleaned)) return ROLE_FALLBACK_NAME[role || ''] || 'User';
  return cleaned;
}

export function greetingName(raw?: string | null, role?: string) {
  const name = safeDisplayName(raw, role);
  if (/^HR\s+Admin/i.test(name)) return 'HR Admin';
  return name.split(' ')[0];
}

export function initials(raw?: string | null, role?: string) {
  const name = safeDisplayName(raw, role);
  const parts = name.split(' ').filter((w) => /[a-zA-Z0-9]/.test(w));
  const out = parts
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, '')[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return out || 'HR';
}

export function todayFormattedIST() {
  return new Date().toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function addDaysIso(d: string, n: number) {
  const t = new Date(d + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Neutralizes leading spreadsheet formula characters before CSV serialization. */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  return CSV_FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
}
