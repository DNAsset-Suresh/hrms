/**
 * Shared PostgreSQL <-> REST API serialization and error-inspection helpers.
 * Preserves existing API contracts including dual `id` / `_id` identifiers,
 * empty-string date semantics where legacy UI/tests expect strings, and phone10 normalization.
 */

export class VersionConflictError extends Error {
  constructor(message = 'This record was modified by someone else. Please refresh and try again.') {
    super(message);
    this.name = 'VersionConflictError';
  }
}

export function toDbDate(val: string | null | undefined): string | null {
  if (!val) return null;
  const s = String(val).trim();
  if (!s) return null;
  return s.slice(0, 10);
}

export function fromDbDate(val: string | Date | null | undefined): string {
  if (!val) return '';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

export function phone10Of(phone: string | null | undefined): string {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

export function withId<T extends { id: string }>(row: T): T & { _id: string } {
  return { ...row, _id: row.id };
}

export function withIds<T extends { id: string }>(rows: T[]): Array<T & { _id: string }> {
  return rows.map((r) => withId(r));
}

export function refSummary<T extends { id: string }>(row: T | null | undefined): (T & { _id: string }) | null {
  if (!row) return null;
  return { ...row, _id: row.id };
}

export function omitUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

export function escapeLike(val: string): string {
  return val.replace(/[\\%_]/g, '\\$&');
}

export function getPgError(err: unknown): { code?: string; detail?: string; constraint?: string; message?: string; name?: string } | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as any;
  if (anyErr.cause && typeof anyErr.cause === 'object' && (anyErr.cause.code || anyErr.cause.constraint)) {
    return anyErr.cause;
  }
  return anyErr;
}

export function isPgErrorCode(err: unknown, ...codes: string[]): boolean {
  const pgErr = getPgError(err);
  return Boolean(pgErr?.code && codes.includes(String(pgErr.code)));
}
