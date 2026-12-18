import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { createApp } from './app.js';
import { describeEnv, loadEnv } from './config/env.js';
import { connectDb } from './config/db.js';
import { initSocket } from './services/socket.js';
import { log } from './utils/logger.js';

/**
 * Local and self-hosted entry point (`npm run dev:backend`, `npm run start`).
 * On Vercel, api/index.ts uses createApp() directly and the CDN serves the frontend.
 * When frontend/dist exists (after `npm run build`), this server also serves the
 * built frontend so `npm run start` runs the whole application on one port.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(here, '../../frontend/dist');

try {
  const env = loadEnv();
  const server = express();
  server.disable('x-powered-by');
  if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
    const page = (helmet as any)({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org'],
          connectSrc: ["'self'", 'https:', 'ws:', 'wss:'],
          frameAncestors: ["'none'"],
          // Allow plain http on localhost; put HTTPS in front for real deployments.
          upgradeInsecureRequests: null,
        },
      },
    });
    server.use(page, express.static(frontendDist, { index: false, maxAge: '1h' }));
    // Single-page app: every non-API GET returns index.html.
    server.get(/^\/(?!api(\/|$)).*/, page, (_req, res) => res.sendFile(path.join(frontendDist, 'index.html')));
    log('info', 'Serving the built frontend', { from: frontendDist });
  }
  server.use(createApp());
  const httpServer = http.createServer(server);
  initSocket(httpServer);
  httpServer.listen(env.port, () => log('info', `DNAsset HRMS listening on http://localhost:${env.port}`, describeEnv(env)));
  connectDb().then(
    () => log('info', 'Database connected', { database: describeEnv(env).database }),
    (e) => log('error', 'Database connection failed (the API will keep retrying per request)', { name: e?.name, message: e?.message?.replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://***@') }),
  );
} catch (e: any) {
  console.error(`Startup failed: ${e.message}`);
  process.exit(1);
}
