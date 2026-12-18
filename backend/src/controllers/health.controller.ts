import type { RequestHandler } from 'express';
import { pingDb } from '../config/db.js';
import { loadEnv } from '../config/env.js';

/** GET /api/health */
export const getHealth: RequestHandler = (_req, res) => {
  res.json({ status: 'ok', service: 'dnasset-hrms', time: new Date().toISOString() });
};

/** GET /api/ready */
export const getReady: RequestHandler = async (_req, res) => {
  try {
    const env = loadEnv();
    const ok = await pingDb();
    void env; // configuration details are shown to HR only (Settings → Environment)
    res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'not-ready', database: ok ? 'connected' : 'unreachable' });
  } catch (e: any) {
    res.status(503).json({ status: 'not-ready', database: 'unreachable', reason: e?.name === 'ConfigError' ? 'Server configuration is incomplete. See the deployment logs.' : 'Database ping failed.' });
  }
};
