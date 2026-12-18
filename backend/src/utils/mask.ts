/** Masks identifiers for ordinary responses: keeps the last 4 characters. */
export function mask(v?: string | null, keep = 4) {
  if (!v) return v ?? '';
  const s = String(v);
  if (s.length <= keep) return '•'.repeat(s.length);
  return '•'.repeat(Math.max(4, s.length - keep)) + s.slice(-keep);
}

const SENSITIVE_KEYS = /pass(word)?|secret|token|uri|authorization|cookie|pan|uan|esic|bank|ifsc|account|details|notes?|body/i;
/** Removes sensitive values before anything is logged or stored in audit detail. */
export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 4 || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '[redacted]' : scrub(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 200) return value.slice(0, 200) + '…';
  return value;
}
