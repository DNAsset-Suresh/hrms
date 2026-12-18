import type { Request } from 'express';
import { getDb } from '../config/db.js';
import { auditEvents } from '../db/schema/index.js';
import { scrub } from '../utils/mask.js';
import type { DbTx } from './txn.js';

/** Append-only audit trail. There is no API to edit or delete audit events. */
export async function audit(
  req: Request | null,
  action: string,
  entity: string,
  entityId: unknown,
  detail: Record<string, unknown> = {},
  tx?: DbTx,
) {
  const runner = tx ?? getDb();
  await runner.insert(auditEvents).values({
    actorUserId: req?.auth?.userId ?? null,
    actorLabel: req?.auth ? `${req.auth.displayName} (${req.auth.role})` : 'system',
    action,
    entity,
    entityId: entityId == null ? null : String(entityId),
    detail: (scrub(detail) ?? null) as Record<string, any> | null,
    requestId: req?.id ?? null,
  });
}
