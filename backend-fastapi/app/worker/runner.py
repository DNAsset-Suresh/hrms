"""Background worker entrypoint (outbox relay + scheduled job hooks for BTP HRMS)."""

from __future__ import annotations

import argparse
import asyncio
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import BusMessageHandle, EventBusPort
from app.connectors.registry import get_connectors
from app.connectors.service_bus import DEFAULT_INBOUND_TOPICS, parse_inbound_bus_envelope
from app.core.errors import AppError, ValidationAppError
from app.core.logging import get_logger, redact_text
from app.db.session import get_session_maker, ping_database
from app.models.outbox import HrOutboxEvent
from app.services.organisation.seats import refresh_seat_statuses, seat_today
from app.services.outbox import sanitize_event_payload
from app.worker.r1_inbound import process_inbound_event
from app.worker.r1_jobs import R1JobName, run_scheduled_r1_job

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


@dataclass(frozen=True)
class InboundPumpSummary:
    """Count of Flow #25 inbound messages received, applied, deduplicated, or dead-lettered."""

    received: int
    processed: int
    duplicate: int
    ignored: int
    dead_lettered: int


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
    stmt = (
        select(HrOutboxEvent)
        .where(HrOutboxEvent.publish_status == "PENDING")
        .order_by(HrOutboxEvent.created_at.asc())
        .limit(batch_size)
    )
    if isinstance(session, AsyncSession):
        stmt = stmt.with_for_update(skip_locked=True)
    rows = (await session.execute(stmt)).scalars().all()

    published = 0
    failed = 0
    for row in rows:
        if await _publish_single_outbox_event(row, event_bus):
            published += 1
        else:
            failed += 1

    await session.commit()
    return OutboxRelaySummary(processed=len(rows), published=published, failed=failed)


async def _handle_inbound_bus_message(session: AsyncSession, handle: BusMessageHandle) -> str:
    try:
        envelope = parse_inbound_bus_envelope(
            handle.raw_body,
            message_id=handle.message_id,
            correlation_id=handle.correlation_id,
            default_source_system=handle.topic.upper()[:30],
        )
        res = await process_inbound_event(
            session,
            message_id=envelope.message_id,
            event_type=envelope.event_type,
            source_system=envelope.source_system,
            correlation_id=envelope.correlation_id,
            payload=envelope.payload,
        )
        await handle.complete_fn()
        return res.status
    except (AppError, ValidationAppError, ValueError, KeyError, SQLAlchemyError) as exc:
        if isinstance(session, AsyncSession):
            await session.rollback()
        reason = redact_text(str(exc))[:MAX_LAST_ERROR_LENGTH]
        logger.warning(
            "Dead-lettering invalid inbound event topic=%s reason=%s",
            handle.topic,
            reason,
        )
        try:
            await handle.dead_letter_fn(reason)
        except Exception:
            logger.warning("Dead-letter callback failed for topic=%s", handle.topic, exc_info=True)
        return "DEAD_LETTERED"


async def pump_inbound_bus_events(
    session: AsyncSession,
    event_bus: EventBusPort,
    *,
    topics: tuple[tuple[str, str], ...] = DEFAULT_INBOUND_TOPICS,
    max_messages: int = 50,
) -> InboundPumpSummary:
    """Receive Flow #25 topic messages, process idempotently, and dead-letter malformed input."""
    counts = {"PROCESSED": 0, "DUPLICATE": 0, "IGNORED": 0, "DEAD_LETTERED": 0}
    async with AsyncExitStack() as stack:
        if hasattr(event_bus, "_client_factory"):
            handles = await event_bus.receive_inbound_messages(  # type: ignore[call-arg]
                topics=topics, max_messages=max_messages, exit_stack=stack
            )
        else:
            handles = await event_bus.receive_inbound_messages(topics=topics, max_messages=max_messages)
        for handle in handles:
            outcome = await _handle_inbound_bus_message(session, handle)
            counts[outcome] = counts.get(outcome, 0) + 1
    return InboundPumpSummary(
        received=len(handles),
        processed=counts["PROCESSED"],
        duplicate=counts["DUPLICATE"],
        ignored=counts["IGNORED"],
        dead_lettered=counts["DEAD_LETTERED"],
    )


async def run_worker_once() -> OutboxRelaySummary:
    """Execute one outbox relay pass against PostgreSQL using configured mock/live EventBus."""
    bundle = get_connectors()
    session_maker = get_session_maker()
    async with session_maker() as session:
        return await relay_pending_outbox_events(session, bundle.event_bus)


async def run_inbound_worker_once() -> InboundPumpSummary:
    """Execute one Flow #25 Service Bus inbound polling pass against PostgreSQL."""
    bundle = get_connectors()
    session_maker = get_session_maker()
    async with session_maker() as session:
        return await pump_inbound_bus_events(session, bundle.event_bus)


async def run_scheduled_r1_pass(
    job_name: R1JobName = "all", *, target_date: date | None = None
) -> dict[str, object]:
    """Execute one scheduled R1 worker pass against PostgreSQL."""
    session_maker = get_session_maker()
    async with session_maker() as session:
        return await run_scheduled_r1_job(session, job_name, target_date=target_date)


async def run_seat_refresh_once() -> int:
    """Apply position starts and last days that have arrived (HR-FR-004)."""
    session_maker = get_session_maker()
    async with session_maker() as session:
        return await refresh_seat_statuses(session, seat_today())


async def _refresh_seats_daily(refreshed_on: date | None) -> date | None:
    """Run the seat refresh once per business day; a failure is logged and retried next tick."""
    today = seat_today()
    if refreshed_on == today:
        return refreshed_on
    try:
        await run_seat_refresh_once()
    except Exception:
        logger.exception("Position status refresh failed; retrying on the next tick.")
        return refreshed_on
    return today


async def check_worker_health() -> None:
    """Verify PostgreSQL readiness for non-HTTP worker container healthchecks."""
    session_maker = get_session_maker()
    async with session_maker() as session:
        await ping_database(session)


async def _run_cli_once(job_name: str, target_date: date | None, *, pump_inbound: bool = False) -> None:
    if job_name == "inbound":
        in_sum = await run_inbound_worker_once()
        print(f"Inbound pump complete: {in_sum}")
        return
    if job_name in ("seat-status", "all"):
        print(f"Position statuses updated: {await run_seat_refresh_once()}")
        if job_name == "seat-status":
            return
    if job_name != "outbox":
        result = await run_scheduled_r1_pass(job_name, target_date=target_date)  # type: ignore[arg-type]
        print(f"Scheduled R1 job '{job_name}' complete: {result}")
        if job_name != "all":
            return
    summary = await run_worker_once()
    print(f"Outbox relay complete: processed={summary.processed} published={summary.published} failed={summary.failed}")
    if pump_inbound or job_name == "all":
        in_sum = await run_inbound_worker_once()
        print(f"Inbound pump complete: {in_sum}")


def main() -> None:
    parser = argparse.ArgumentParser(description="BTP HRMS background worker")
    parser.add_argument("--once", action="store_true", help="Run a single outbox/scheduled pass and exit.")
    parser.add_argument("--healthcheck", action="store_true", help="Verify DB readiness and exit.")
    parser.add_argument(
        "--job",
        choices=["outbox", "inbound", "attendance-exceptions", "leave-accruals", "alerts", "housekeeping", "seat-status", "all"],
        default="outbox",
        help="Worker job mode to execute.",
    )
    parser.add_argument("--pump-inbound", action="store_true", help="Also pump Flow #25 inbound topics alongside outbox.")
    parser.add_argument("--date", default=None, help="Optional YYYY-MM-DD reference date for scheduled R1 jobs.")
    parser.add_argument(
        "--interval",
        type=int,
        default=DEFAULT_WORKER_INTERVAL_SECONDS,
        help="Polling interval seconds in loop mode.",
    )
    args = parser.parse_args()

    if args.healthcheck:
        asyncio.run(check_worker_health())
        return

    ref_date: date | None = None
    if args.date is not None:
        try:
            ref_date = date.fromisoformat(args.date)
        except ValueError:
            parser.error(f"Invalid --date '{args.date}'; expected YYYY-MM-DD.")
    if args.job != "outbox" or args.once:
        asyncio.run(_run_cli_once(args.job, ref_date, pump_inbound=args.pump_inbound))
        return

    async def _loop() -> None:
        refreshed_on: date | None = None
        while True:
            refreshed_on = await _refresh_seats_daily(refreshed_on)
            await run_worker_once()
            if args.pump_inbound:
                await run_inbound_worker_once()
            await asyncio.sleep(args.interval)

    asyncio.run(_loop())


if __name__ == "__main__":
    main()
