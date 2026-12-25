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
from app.core.logging import get_logger, redact_text
from app.db.session import get_session_maker
from app.models.outbox import HrOutboxEvent
from app.services.outbox import sanitize_event_payload

# @nist si-11 "Log publish errors server-side and redact failure details persisted to DB"

MAX_OUTBOX_RETRIES = 5
MAX_LAST_ERROR_LENGTH = 500
DEFAULT_WORKER_INTERVAL_SECONDS = 15

logger = get_logger(__name__)


@dataclass(frozen=True)
class OutboxRelaySummary:
    """Count of outbox events inspected, published, and failed in one relay pass."""

    processed: int
    published: int
    failed: int


def _topic_for_event(aggregate_type: str) -> str:
    slug = aggregate_type.strip().lower().replace("_", "-")
    return f"hrms.{slug}"


async def _publish_single_outbox_event(row: HrOutboxEvent, event_bus: EventBusPort) -> bool:
    """Attempt one EventBus publish, returning True on success or updating retry metadata safely."""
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
        return True
    except (AppError, RuntimeError, TimeoutError, ValueError, OSError) as exc:
        row.retry_count += 1
        row.last_error = redact_text(str(exc))[:MAX_LAST_ERROR_LENGTH]
        if row.retry_count >= MAX_OUTBOX_RETRIES:
            row.publish_status = "FAILED"
        logger.warning(
            "Outbox publish failed outbox_id=%s event_type=%s retry_count=%s error_type=%s",
            row.outbox_id,
            row.event_type,
            row.retry_count,
            type(exc).__name__,
        )
        return False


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
        if await _publish_single_outbox_event(row, event_bus):
            published += 1
        else:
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
    parser.add_argument(
        "--interval",
        type=int,
        default=DEFAULT_WORKER_INTERVAL_SECONDS,
        help="Polling interval seconds in loop mode.",
    )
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
