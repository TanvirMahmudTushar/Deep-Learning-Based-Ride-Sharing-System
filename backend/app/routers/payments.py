"""Cash collection (rider), earnings (rider), revenue and settlements (admin)."""

from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app.db import local_day_start, local_month_start, local_time, utcnow
from app.models import Payment, Rider, SafetyAlert, Settlement, Trip
from app.realtime import ADMINS, emit
from app.schemas import OpenPaymentOut, PaymentResolveIn, TollIn, TripOut, iso_utc, trip_out
from app.security import DB, Admin, CurrentRider
from app.services import idempotency, payments

router = APIRouter(prefix="/api", tags=["payments"])


class SettlementIn(BaseModel):
    amount: float = Field(gt=0, le=1_000_000)
    note: str = Field(default="", max_length=200)


def _payment_row(p: Payment) -> dict:
    t = p.trip
    return {
        "id": p.id,
        "trip_id": p.trip_id,
        "amount": p.amount,
        "commission": p.commission,
        "commission_pct": p.commission_pct,
        "rider_earning": p.rider_earning,
        "toll_fee": round(float(p.toll_fee if p.toll_fee is not None else (t.toll_fee or 0)), 2),
        "toll_note": (t.toll_note or "").strip() or None,
        "status": p.status,
        "method": p.method,
        "created_at": iso_utc(p.created_at),
        "collected_at": iso_utc(p.collected_at),
        "pickup_address": t.pickup_address,
        "drop_address": t.drop_address,
        "vehicle_type": t.vehicle_type_requested,
        "distance_km": t.distance_km,
    }


def _open_payment_row(p: Payment, alert: SafetyAlert | None = None) -> dict:
    t = p.trip
    passenger = t.user
    rider = t.rider
    rider_profile = rider.profile if rider else None
    details = alert.details if alert else {}
    return OpenPaymentOut(
        id=p.id,
        trip_id=p.trip_id,
        amount=p.amount,
        commission=p.commission,
        commission_pct=p.commission_pct,
        rider_earning=p.rider_earning,
        status=p.status,
        method=p.method,
        created_at=p.created_at,
        collected_at=p.collected_at,
        toll_fee=round(float(p.toll_fee if p.toll_fee is not None else (t.toll_fee or 0)), 2),
        toll_note=(t.toll_note or "").strip() or None,
        pickup_address=t.pickup_address,
        drop_address=t.drop_address,
        vehicle_type=t.vehicle_type_requested,
        distance_km=t.distance_km,
        rider_id=p.rider_id,
        rider_name=rider_profile.full_name if rider_profile else "Unknown rider",
        rider_phone=rider_profile.phone if rider_profile else "",
        rider_is_simulated=bool(rider.is_simulated) if rider else False,
        passenger_id=t.user_id,
        passenger_name=passenger.full_name if passenger else "Unknown passenger",
        passenger_phone=passenger.phone if passenger else "",
        trip_status=t.status,
        fare_estimate=t.fare_estimate,
        fare_final=t.fare_final,
        dispute_reason=details.get("category"),
        dispute_note=details.get("note") or None,
        dispute_created_at=alert.created_at if alert else None,
        original_amount=p.original_amount,
        resolution_action=p.resolution_action,
        resolution_note=p.resolution_note,
        resolved_at=p.resolved_at,
    ).model_dump()


def _fare_dispute_alerts(db: DB, trip_ids: list[str]) -> dict[str, SafetyAlert]:
    if not trip_ids:
        return {}
    alerts = db.scalars(
        select(SafetyAlert)
        .where(SafetyAlert.trip_id.in_(trip_ids), SafetyAlert.alert_type == "report")
        .order_by(SafetyAlert.created_at.desc())
    ).all()
    by_trip: dict[str, SafetyAlert] = {}
    for alert in alerts:
        existing = by_trip.get(alert.trip_id)
        if existing is None or (alert.details.get("category") == "fare" and existing.details.get("category") != "fare"):
            by_trip[alert.trip_id] = alert
    return by_trip


def _period(db: DB, rider_id: str, since) -> dict:
    gross, earning, trips = db.execute(
        select(func.coalesce(func.sum(Payment.amount), 0), func.coalesce(func.sum(Payment.rider_earning), 0), func.count(Payment.id)).where(
            Payment.rider_id == rider_id, Payment.status.notin_(("disputed", "waived")), Payment.created_at >= since
        )
    ).one()
    return {"gross": round(float(gross)), "earnings": round(float(earning)), "trips": int(trips)}


def _daily_breakdown(db: DB, rider_id: str, days: int = 7) -> list[dict]:
    """Per-day totals for the last `days` local days, newest first."""
    today_local = local_time(utcnow()).date()
    since = local_day_start() - timedelta(days=days - 1)
    rows = db.execute(
        select(Payment.amount, Payment.rider_earning, Payment.created_at).where(
            Payment.rider_id == rider_id, Payment.status.notin_(("disputed", "waived")), Payment.created_at >= since
        )
    ).all()

    by_day: dict = {}
    for amount, earning, created_at in rows:
        d = local_time(created_at).date()
        bucket = by_day.setdefault(d, [0.0, 0.0, 0])
        bucket[0] += float(amount or 0)
        bucket[1] += float(earning or 0)
        bucket[2] += 1

    out = []
    for offset in range(days):
        d = today_local - timedelta(days=offset)
        gross, earning, trips = by_day.get(d, (0.0, 0.0, 0))
        if offset == 0:
            label = "Today"
        elif offset == 1:
            label = "Yesterday"
        else:
            label = f"{d:%a, %b} {d.day}"  # "%-d" only works on Linux; this also runs on Windows
        out.append(
            {
                "date": d.isoformat(),
                "label": label,
                "short_label": d.strftime("%a"),
                "gross": round(gross),
                "earnings": round(earning),
                "trips": trips,
            }
        )
    return out


@router.post("/rider/trips/{trip_id}/collect", response_model=TripOut)
def collect_cash(
    trip_id: str,
    db: DB,
    rider: CurrentRider,
    body: TollIn | None = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=120)] = None,
):
    def _do_collect() -> TripOut:
        trip = db.get(Trip, trip_id)
        if trip is None or trip.rider_id != rider.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Trip not found")
        if trip.payment is None:
            raise HTTPException(status.HTTP_409_CONFLICT, "Complete the trip before collecting payment")
        if body is not None:
            try:
                payments.apply_toll(trip, body.toll_fee, body.toll_note)
            except ValueError as exc:
                raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
        payments.mark_collected(trip.payment)
        emit(db, trip.user_id, "trip.updated", trip_id=trip.id, status=trip.status, notify=("Payment received", f"Thanks! ৳{trip.payment.amount:.0f} paid in cash."))
        emit(db, ADMINS, "payments.changed")
        db.flush()
        return trip_out(db, trip, for_rider=True)

    return idempotency.run_idempotent_trip_action(
        db,
        rider_id=rider.id,
        action="collect",
        trip_id=trip_id,
        idempotency_key=idempotency_key,
        execute=_do_collect,
    )


@router.get("/rider/pending-payment", response_model=TripOut | None)
def pending_payment(db: DB, rider: CurrentRider):
    """The latest completed trip whose cash the rider has not confirmed yet (survives page reloads)."""
    trip = db.scalar(
        select(Trip)
        .join(Payment, Payment.trip_id == Trip.id)
        .where(Trip.rider_id == rider.id, Payment.status == "pending", Trip.completed_at >= utcnow() - timedelta(hours=12))
        .order_by(Trip.completed_at.desc())
    )
    return trip_out(db, trip, for_rider=True) if trip else None


@router.get("/rider/earnings")
def rider_earnings(db: DB, rider: CurrentRider):
    now = utcnow()
    recent = db.scalars(
        select(Payment).where(Payment.rider_id == rider.id).options(selectinload(Payment.trip)).order_by(Payment.created_at.desc()).limit(50)
    ).all()
    settlements = db.scalars(select(Settlement).where(Settlement.rider_id == rider.id).order_by(Settlement.created_at.desc()).limit(20)).all()
    return {
        "balance": payments.rider_balance(db, rider.id),
        "today": _period(db, rider.id, local_day_start()),
        "week": _period(db, rider.id, now - timedelta(days=7)),
        "month": _period(db, rider.id, local_month_start()),
        "daily": _daily_breakdown(db, rider.id),
        "payments": [_payment_row(p) for p in recent],
        "settlements": [{"id": s.id, "amount": s.amount, "note": s.note, "created_at": iso_utc(s.created_at)} for s in settlements],
    }


@router.get("/admin/payments")
def payments_overview(db: DB, admin: Admin):
    now = utcnow()

    def totals(since) -> dict:
        gross, commission, n = db.execute(
            select(func.coalesce(func.sum(Payment.amount), 0), func.coalesce(func.sum(Payment.commission), 0), func.count(Payment.id)).where(
                Payment.status == "collected", Payment.created_at >= since
            )
        ).one()
        return {"gross": round(float(gross)), "commission": round(float(commission)), "trips": int(n)}

    riders = db.scalars(select(Rider).where(Rider.id.in_(select(Payment.rider_id).distinct())).options(selectinload(Rider.profile), selectinload(Rider.vehicles))).all()
    balances = []
    for r in riders:
        b = payments.rider_balance(db, r.id)
        balances.append(
            {
                "rider_id": r.id,
                "full_name": r.profile.full_name,
                "phone": r.profile.phone,
                "is_simulated": r.is_simulated,
                "vehicle_type": r.vehicle.vehicle_type if r.vehicle else None,
                **b,
            }
        )
    balances.sort(key=lambda b: (b["is_simulated"], -b["commission_due"]))

    pending = db.scalars(
        select(Payment)
        .where(Payment.status.in_(("pending", "disputed")))
        .options(
            selectinload(Payment.trip).selectinload(Trip.user),
            selectinload(Payment.trip).selectinload(Trip.rider).selectinload(Rider.profile),
        )
        .order_by(Payment.created_at.desc())
        .limit(50)
    ).all()
    dispute_alerts = _fare_dispute_alerts(db, [p.trip_id for p in pending])
    settlements = db.execute(
        select(Settlement, Rider).join(Rider, Rider.id == Settlement.rider_id).options(selectinload(Rider.profile)).order_by(Settlement.created_at.desc()).limit(20)
    ).all()
    return {
        "today": totals(local_day_start()),
        "week": totals(now - timedelta(days=7)),
        "month": totals(local_month_start()),
        "commission_outstanding": sum(max(0, b["commission_due"]) for b in balances),
        "balances": balances,
        "open_payments": [_open_payment_row(p, dispute_alerts.get(p.trip_id)) for p in pending],
        "settlements": [
            {"id": s.id, "rider_name": r.profile.full_name, "amount": s.amount, "note": s.note, "created_at": iso_utc(s.created_at)} for s, r in settlements
        ],
    }


@router.post("/admin/riders/{rider_id}/settlements", status_code=status.HTTP_201_CREATED)
def record_settlement(rider_id: str, body: SettlementIn, db: DB, admin: Admin):
    rider = db.get(Rider, rider_id)
    if rider is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Rider not found")
    s = Settlement(rider_id=rider.id, amount=round(body.amount, 2), note=body.note.strip(), recorded_by=admin.id)
    db.add(s)
    emit(db, rider.profile_id, "earnings.updated", notify=("Settlement recorded", f"৳{s.amount:.0f} commission payment received. Thank you!"))
    emit(db, ADMINS, "payments.changed")
    db.commit()
    return {"ok": True, "balance": payments.rider_balance(db, rider.id)}


@router.post("/admin/payments/{payment_id}/resolve")
def resolve_payment(payment_id: str, db: DB, admin: Admin, body: PaymentResolveIn | None = None):
    """Resolve a pending or disputed payment (settle, waive, resolve dispute, or adjust amount)."""
    p = db.scalar(
        select(Payment)
        .where(Payment.id == payment_id)
        .options(
            selectinload(Payment.trip).selectinload(Trip.user),
            selectinload(Payment.trip).selectinload(Trip.rider).selectinload(Rider.profile),
        )
    )
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    payload = body or PaymentResolveIn()
    try:
        payments.resolve_payment(
            db,
            p,
            admin_id=admin.id,
            action=payload.action,
            note=payload.note,
            adjusted_amount=payload.adjusted_amount,
        )
    except ValueError as exc:
        code = status.HTTP_409_CONFLICT if "already" in str(exc) else status.HTTP_422_UNPROCESSABLE_CONTENT
        raise HTTPException(code, str(exc)) from exc

    if p.trip:
        emit(db, p.trip.user_id, "trip.updated", trip_id=p.trip_id, status=p.trip.status)
        if p.trip.rider:
            emit(db, p.trip.rider.profile_id, "earnings.updated")
    emit(db, ADMINS, "payments.changed")
    db.commit()
    dispute_alerts = _fare_dispute_alerts(db, [p.trip_id])
    return _open_payment_row(p, dispute_alerts.get(p.trip_id))
