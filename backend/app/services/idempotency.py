"""Idempotency helpers for flaky mobile 3G/4G retries on critical rider trip transitions."""

from collections.abc import Callable

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import IdempotencyRecord
from app.schemas import TripOut


def run_idempotent_trip_action(
    db: Session,
    *,
    rider_id: str,
    action: str,
    trip_id: str,
    idempotency_key: str | None,
    execute: Callable[[], TripOut],
) -> TripOut:
    """Execute a state transition and persist its serialized TripOut atomically for safe retries."""
    cleaned = (idempotency_key or "").strip()[:120]
    if not cleaned:
        result = execute()
        db.commit()
        return result

    scope_key = f"{rider_id}:{action}:{trip_id}:{cleaned}"
    existing = db.get(IdempotencyRecord, scope_key)
    if existing is not None:
        return TripOut.model_validate_json(existing.response_json)

    result = execute()
    db.add(IdempotencyRecord(scope_key=scope_key, response_json=result.model_dump_json()))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = db.get(IdempotencyRecord, scope_key)
        if existing is not None:
            return TripOut.model_validate_json(existing.response_json)
        raise
    return result
