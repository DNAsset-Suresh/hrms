"""Background worker entrypoint (outbox relay + scheduled job hooks for BTP HRMS)."""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import EventBusPort
from app.connectors.registry import get_connectors
from app.core.errors import AppError
from app.db.session import get_session_maker
from app.models.outbox import HrOutboxEvent
from app.services.outbox import sanitize_event_payload


@dataclass(frozen=True)
class OutboxRelaySummary:
    """Count of outbox events inspected, published, and failed in one relay pass."""

    processed: int
    published: int
    failed: int


def _topic_for_event(aggregate_type: str) -> str:
    slug = aggregate_type.strip().lower().replace("_", "-")
    return f"hrms.{slug}"


async def relay_pending_outbox_events(
    session: AsyncSession,
    event_bus: EventBusPort,
    *,
    batch_size: int = 50,
) -> OutboxRelaySummary:
    """Publish PENDING outbox events through EventBusPort, sanitizing payloads defensively."""
    rows = (
        await session.execute(
            select(HrOutboxEvent)
            .where(HrOutboxEvent.publish_status == "PENDING")
            .order_by(HrOutboxEvent.created_at.asc())
            .limit(batch_size)
        )
    ).scalars().all()

    published = 0
    failed = 0
    for row in rows:
        safe_payload = sanitize_event_payload(row.payload if isinstance(row.payload, dict) else {})
        try:
            await event_bus.publish_event(
                topic=_topic_for_event(row.aggregate_type),
                event_type=row.event_type,
                payload=safe_payload,
                correlation_id=row.correlation_id,
            )
            row.publish_status = "PUBLISHED"
            row.published_at = datetime.now(UTC)
            row.last_error = None
            published += 1
        except (AppError, RuntimeError, TimeoutError, ValueError, OSError) as exc:
            row.retry_count += 1
            row.last_error = str(exc)[:500]
            if row.retry_count >= 5:
                row.publish_status = "FAILED"
            failed += 1

    await session.commit()
    return OutboxRelaySummary(processed=len(rows), published=published, failed=failed)


async def run_worker_once() -> OutboxRelaySummary:
    """Execute one outbox relay pass against PostgreSQL using configured mock/live EventBus."""
    bundle = get_connectors()
    session_maker = get_session_maker()
    async with session_maker() as session:
        return await relay_pending_outbox_events(session, bundle.event_bus)


def main() -> None:
    parser = argparse.ArgumentParser(description="BTP HRMS background worker")
    parser.add_argument("--once", action="store_true", help="Run a single outbox relay pass and exit.")
    parser.add_argument("--interval", type=int, default=15, help="Polling interval seconds in loop mode.")
    args = parser.parse_args()

    if args.once:
        summary = asyncio.run(run_worker_once())
        print(f"Outbox relay once complete: processed={summary.processed} published={summary.published} failed={summary.failed}")
        return

    async def _loop() -> None:
        while True:
            await run_worker_once()
            await asyncio.sleep(args.interval)

    asyncio.run(_loop())


if __name__ == "__main__":
    main()
