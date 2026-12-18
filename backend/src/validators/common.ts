import { z } from 'zod';
import { badRequest } from '../utils/errors.js';
import { isDateOnly } from '../utils/dates.js';

export { z };

/** Parses untrusted input; unknown keys are stripped (allowlist), errors are field-level. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const fields = r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw badRequest(fields[0] ? `${fields[0].field ? fields[0].field + ': ' : ''}${fields[0].message}` : 'Invalid input.', { fields });
  }
  return r.data;
}

const noOperators = (s: string) => !s.startsWith('$');
export const str = (max = 200) => z.string().trim().max(max).refine(noOperators, 'Invalid value.');
export const reqStr = (max = 200) => str(max).min(1, 'Required.');
export const dateStr = z.string().refine(isDateOnly, 'Enter a real calendar date (YYYY-MM-DD).');
export const monthStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour).');
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id.');
/** Rupee amount from the UI converted to integer paise. */
export const rupeesToPaise = z.coerce.number().finite().min(0, 'Must not be negative.').max(1e10).transform((r) => Math.round(r * 100));
export const email = z.string().trim().toLowerCase().max(254).email('Enter a valid email address.');

export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const UAN_RE = /^\d{12}$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const MOBILE_RE = /^[6-9]\d{9}$/;
export const BANK_RE = /^\d{9,18}$/;
export const ESIC_RE = /^\d{10}$/;
export const mobilePhone = z
  .string()
  .trim()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .transform((s) => (s.startsWith('+91') ? s.slice(3) : s))
  .refine((s) => s === '' || MOBILE_RE.test(s), 'Mobile must be a 10-digit Indian number starting with 6-9.')
  .optional();

export const optionalPattern = (re: RegExp, msg: string, upper = false) =>
  z
    .string()
    .trim()
    .transform((s) => (upper ? s.toUpperCase() : s))
    .refine((s) => s === '' || re.test(s), msg)
    .optional();

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});
