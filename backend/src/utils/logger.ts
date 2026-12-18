import { scrub } from './mask.js';

type Level = 'info' | 'warn' | 'error';
/** Structured JSON logs. Only scrubbed metadata is ever written. */
export function log(level: Level, msg: string, meta: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === 'test' && level === 'info') return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...(scrub(meta) as object) });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
}
