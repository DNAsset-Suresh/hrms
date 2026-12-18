import type { Request } from 'express';
import type { ClientSession } from 'mongoose';
import { AuditEvent } from '../models/index.js';
import { scrub } from '../utils/mask.js';

/** Append-only audit trail. There is no API to edit or delete audit events. */
export async function audit(req: Request | null, action: string, entity: string, entityId: unknown, detail: Record<string, unknown> = {}, session?: ClientSession) {
  await AuditEvent.create(
    [
      {
        actorUserId: req?.auth?.userId,
        actorLabel: req?.auth ? `${req.auth.displayName} (${req.auth.role})` : 'system',
        action,
        entity,
        entityId: entityId == null ? undefined : String(entityId),
        detail: scrub(detail),
        requestId: req?.id,
      },
    ],
    { session },
  );
}
