"""Which riders are online, verified, free and close enough to take a trip."""

from datetime import datetime, timedelta

from sqlalchemy import or_, select
from sqlalchemy.orm import Session, selectinload

from app.config import settings
from app.db import utcnow
from app.geo import Point, haversine_km
from app.models import Profile, Rider, Trip, Vehicle
from app.security import account_is_suspended
from app.services.predictors import eta_predictor
from app.services.routing import DETOUR_FACTOR


def online_rider_clauses(now: datetime | None = None):
    """SQLAlchemy WHERE clauses for verified, active riders with a fresh heartbeat."""
    cutoff = (now or utcnow()) - timedelta(seconds=settings.rider_stale_seconds)
    return (
        Rider.is_online.is_(True),
        Rider.status == "verified",
        or_(Profile.account_status.is_(None), Profile.account_status == "active"),
        # A rider whose app stopped reporting (closed tab, lost signal) is not counted as online.
        or_(Rider.is_simulated.is_(True), Rider.last_seen >= cutoff),
    )


def online_riders(db: Session, require_location: bool = False) -> list[Rider]:
    """All verified, active riders currently online with a fresh heartbeat."""
    stmt = (
        select(Rider)
        .join(Profile, Profile.id == Rider.profile_id)
        .where(*online_rider_clauses())
        .options(selectinload(Rider.vehicles), selectinload(Rider.profile))
    )
    if require_location:
        stmt = stmt.where(Rider.current_lat.is_not(None), Rider.current_lng.is_not(None))
    return list(db.scalars(stmt).all())


def is_rider_truly_online(rider: Rider, now: datetime | None = None) -> bool:
    """Whether a rider is verified, active, online, and has a fresh heartbeat."""
    if not rider.is_online or rider.status != "verified":
        return False
    if rider.profile is not None and account_is_suspended(rider.profile):
        return False
    if rider.is_simulated:
        return True
    if rider.last_seen is None:
        return False
    cutoff = (now or utcnow()) - timedelta(seconds=settings.rider_stale_seconds)
    return rider.last_seen >= cutoff


def busy_rider_ids(db: Session) -> set[str]:
    on_trip = db.scalars(select(Trip.rider_id).where(Trip.status.in_(("accepted", "ongoing")), Trip.rider_id.is_not(None)))
    offered = db.scalars(select(Trip.offered_rider_id).where(Trip.status == "requested", Trip.offered_rider_id.is_not(None)))
    return set(on_trip) | set(offered)


def distance_to(rider: Rider, p: Point) -> float:
    return haversine_km((rider.current_lat, rider.current_lng), p)


def free_riders_near(db: Session, p: Point, vehicle_type: str, radius_km: float, exclude: set[str] | None = None) -> list[Rider]:
    riders = db.scalars(
        select(Rider)
        .join(Profile, Profile.id == Rider.profile_id)
        .join(Vehicle, Vehicle.rider_id == Rider.id)
        .where(
            *online_rider_clauses(),
            Rider.current_lat.is_not(None),
            Rider.current_lng.is_not(None),
            Vehicle.vehicle_type == vehicle_type,
            Vehicle.verified.is_(True),
            Vehicle.retired_at.is_(None),
        )
        .options(selectinload(Rider.vehicles), selectinload(Rider.profile))
    ).unique()
    blocked = busy_rider_ids(db) | (exclude or set())
    return [
        r
        for r in riders
        if r.id not in blocked
        and r.profile is not None
        and r.profile.account_status in (None, "active")
        and distance_to(r, p) <= radius_km
    ]


def is_rider_eligible(
    rider: Rider | None,
    pickup: Point,
    vehicle_type: str,
    radius_km: float,
    now: datetime | None = None,
) -> bool:
    """Return True if *rider* currently meets all requirements to receive an offer."""
    if rider is None or rider.profile is None:
        return False
    if rider.status != "verified" or rider.profile.account_status not in (None, "active"):
        return False
    if not rider.is_online:
        return False
    if rider.current_lat is None or rider.current_lng is None:
        return False
    now = now or utcnow()
    if not rider.is_simulated and (
        rider.last_seen is None or rider.last_seen < now - timedelta(seconds=settings.rider_stale_seconds)
    ):
        return False
    if not any(v.retired_at is None and v.verified and v.vehicle_type == vehicle_type for v in rider.vehicles):
        return False
    return distance_to(rider, pickup) <= radius_km


def _has_matching_verified_vehicle(rider: Rider, vehicle_type: str) -> bool:
    return any(v.retired_at is None and v.verified and v.vehicle_type == vehicle_type for v in rider.vehicles)


def chaining_context_for(
    db: Session,
    rider: Rider,
    now: datetime | None = None,
    raining: bool = False,
    exclude_offer_trip_id: str | None = None,
) -> tuple[Trip, Point, float] | None:
    """Return (ongoing_trip, drop_origin, remaining_eta_min) if *rider* can take a chained offer."""
    if not is_rider_truly_online(rider, now) or rider.is_simulated:
        return None
    if rider.accepts_chained_offers is False:
        return None
    if rider.current_lat is None or rider.current_lng is None:
        return None
    if db.scalar(select(Trip.id).where(Trip.rider_id == rider.id, Trip.status == "accepted")) is not None:
        return None
    offer_q = select(Trip.id).where(Trip.status == "requested", Trip.offered_rider_id == rider.id)
    if exclude_offer_trip_id is not None:
        offer_q = offer_q.where(Trip.id != exclude_offer_trip_id)
    if db.scalar(offer_q) is not None:
        return None
    ongoing = db.scalar(
        select(Trip).where(
            Trip.rider_id == rider.id,
            Trip.status == "ongoing",
            Trip.queued_after_trip_id.is_(None),
        )
    )
    if ongoing is None or ongoing.auto_drive:
        return None
    rem_km = haversine_km((rider.current_lat, rider.current_lng), (ongoing.drop_lat, ongoing.drop_lng))
    rem_m = rem_km * 1000.0
    rem_eta = eta_predictor.predict_eta(rem_km * DETOUR_FACTOR, ongoing.vehicle_type_requested, now or utcnow(), raining=raining)
    if rem_m > settings.chained_offer_distance_m and rem_eta > settings.chained_offer_eta_min:
        return None
    return ongoing, (ongoing.drop_lat, ongoing.drop_lng), rem_eta


def chainable_riders_near(
    db: Session,
    p: Point,
    vehicle_type: str,
    radius_km: float,
    exclude: set[str] | None = None,
    now: datetime | None = None,
    raining: bool = False,
) -> list[tuple[Rider, Point, float]]:
    """Ongoing riders near drop-off with chaining enabled whose drop-off sits within *radius_km* of *p*."""
    now = now or utcnow()
    riders = db.scalars(
        select(Rider)
        .join(Profile, Profile.id == Rider.profile_id)
        .join(Vehicle, Vehicle.rider_id == Rider.id)
        .where(
            *online_rider_clauses(now),
            Rider.is_simulated.is_(False),
            or_(Rider.accepts_chained_offers.is_(None), Rider.accepts_chained_offers.is_(True)),
            Rider.current_lat.is_not(None),
            Rider.current_lng.is_not(None),
            Vehicle.vehicle_type == vehicle_type,
            Vehicle.verified.is_(True),
            Vehicle.retired_at.is_(None),
        )
        .options(selectinload(Rider.vehicles), selectinload(Rider.profile))
    ).unique()
    excluded = exclude or set()
    out: list[tuple[Rider, Point, float]] = []
    for r in riders:
        if r.id in excluded:
            continue
        ctx = chaining_context_for(db, r, now=now, raining=raining)
        if ctx is None:
            continue
        _, drop_origin, rem_eta = ctx
        if haversine_km(drop_origin, p) <= radius_km:
            out.append((r, drop_origin, rem_eta))
    return out


def matchable_rider_eligibility(
    db: Session,
    rider: Rider | None,
    pickup: Point,
    vehicle_type: str,
    radius_km: float,
    current_trip_id: str | None = None,
    now: datetime | None = None,
    raining: bool = False,
) -> tuple[bool, Point | None, float]:
    """Return (eligible, proximity_origin, extra_eta_min) for idle or near-dropoff chaining riders."""
    if rider is None:
        return False, None, 0.0
    now = now or utcnow()
    has_other_offer = (
        db.scalar(
            select(Trip.id).where(
                Trip.status == "requested",
                Trip.offered_rider_id == rider.id,
                *([Trip.id != current_trip_id] if current_trip_id else []),
            )
        )
        is not None
    )
    if has_other_offer:
        return False, None, 0.0
    has_active = (
        db.scalar(
            select(Trip.id).where(Trip.rider_id == rider.id, Trip.status.in_(("accepted", "ongoing")))
        )
        is not None
    )
    if has_active:
        ctx = chaining_context_for(db, rider, now=now, raining=raining, exclude_offer_trip_id=current_trip_id)
        if ctx is None or not _has_matching_verified_vehicle(rider, vehicle_type):
            return False, None, 0.0
        _, drop_origin, rem_eta = ctx
        if haversine_km(drop_origin, pickup) > radius_km:
            return False, None, 0.0
        return True, drop_origin, rem_eta
    if is_rider_eligible(rider, pickup, vehicle_type, radius_km, now=now):
        return True, (rider.current_lat, rider.current_lng), 0.0
    return False, None, 0.0
