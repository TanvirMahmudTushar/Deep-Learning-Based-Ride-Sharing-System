"""Cancellation-aware matching.

score = pickup ETA (min) + CANCEL_PENALTY_MIN * P(cancel). Lower is better, so a rider who is
two minutes further away but much less likely to cancel can outrank the nearest rider. The
proposal's system-level baseline (nearest available driver) is CANCEL_PENALTY_MIN = 0.

Passenger preferences (#47) sit on top: riders the passenger blocked are never candidates, and the
passenger's favourites among the candidates are ranked first (each group still ordered by score).
The stored score is left as computed, so model evaluation is not affected.
"""

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, selectinload

from app.config import settings
from app.db import utcnow
from app.geo import haversine_km
from app.models import MatchScore, Rider, Trip
from app.realtime import emit
from app.services import availability, rider_prefs
from app.services.predictors import cancellation_predictor, eta_predictor, is_peak
from app.services.routing import DETOUR_FACTOR
from app.services.weather import is_raining

CANCEL_PENALTY_MIN = 20.0


def rider_cancel_rates(db: Session, rider_ids: list[str]) -> dict[str, float]:
    if not rider_ids:
        return {}
    trip_rows = db.execute(
        select(
            Trip.rider_id,
            func.count(),
            func.sum(case((Trip.cancelled_by == "rider", 1), else_=0)),
        )
        .where(Trip.rider_id.in_(rider_ids))
        .group_by(Trip.rider_id)
    ).all()
    decline_rows = db.execute(
        select(MatchScore.rider_id, func.count())
        .where(MatchScore.rider_id.in_(rider_ids), MatchScore.status == "declined")
        .group_by(MatchScore.rider_id)
    ).all()
    totals: dict[str, list[int]] = {rid: [int(total), int(cancelled or 0)] for rid, total, cancelled in trip_rows}
    for rid, declined in decline_rows:
        bucket = totals.setdefault(rid, [0, 0])
        bucket[0] += int(declined)
        bucket[1] += int(declined)
    # Laplace smoothing so a rider with no history gets a modest prior instead of 0.
    return {rid: (bad + 0.5) / (total + 10) for rid, (total, bad) in totals.items()}


def rank_candidates(db: Session, trip: Trip) -> list[MatchScore]:
    tried = set(db.scalars(select(MatchScore.rider_id).where(MatchScore.trip_id == trip.id)))
    pickup = (trip.pickup_lat, trip.pickup_lng)
    blocked = rider_prefs.blocked_ids(db, trip.user_id)
    favourites = rider_prefs.favourite_ids(db, trip.user_id)
    now = utcnow()
    raining = is_raining(db)
    free_riders = availability.free_riders_near(db, pickup, trip.vehicle_type_requested, settings.match_radius_km, exclude=tried | blocked)
    free_ids = {r.id for r in free_riders}
    chained = availability.chainable_riders_near(
        db,
        pickup,
        trip.vehicle_type_requested,
        settings.match_radius_km,
        exclude=tried | blocked | free_ids,
        now=now,
        raining=raining,
    )
    candidates = [(r, (r.current_lat, r.current_lng), 0.0) for r in free_riders] + chained
    rates = rider_cancel_rates(db, [r.id for r, _, _ in candidates])

    scored = []
    for r, origin, extra_eta in candidates:
        pickup_km = haversine_km(origin, pickup) * DETOUR_FACTOR
        eta = round(extra_eta + eta_predictor.predict_eta(pickup_km, trip.vehicle_type_requested, now, raining=raining), 1)
        p_cancel = cancellation_predictor.cancel_probability(
            pickup_km=pickup_km, trip_km=trip.distance_km, rider_cancel_rate=rates.get(r.id, 0.05), peak=is_peak(now)
        )
        scored.append((eta + CANCEL_PENALTY_MIN * p_cancel, eta, p_cancel, r))
    scored.sort(key=lambda s: (s[3].id not in favourites, s[0]))

    start_rank = len(tried) + 1
    rows = [
        MatchScore(trip_id=trip.id, rider_id=r.id, pickup_eta_min=eta, cancel_probability=p, score=round(score, 3), rank=start_rank + i)
        for i, (score, eta, p, r) in enumerate(scored)
    ]
    db.add_all(rows)
    db.flush()
    return rows


def offer_next(db: Session, trip: Trip) -> bool:
    """Offer the trip to the best remaining candidate (idle or near-dropoff chainable). Returns False when nobody is left."""
    blocked_prefs = rider_prefs.blocked_ids(db, trip.user_id)
    pickup = (trip.pickup_lat, trip.pickup_lng)
    now = utcnow()
    raining = is_raining(db)
    for attempt in range(2):
        candidates = db.scalars(
            select(MatchScore).where(MatchScore.trip_id == trip.id, MatchScore.status == "candidate").order_by(MatchScore.rank)
        ).all()
        candidate_ids = [ms.rider_id for ms in candidates if ms.rider_id not in blocked_prefs]
        riders_by_id = (
            {
                r.id: r
                for r in db.scalars(
                    select(Rider)
                    .where(Rider.id.in_(candidate_ids))
                    .options(selectinload(Rider.vehicles), selectinload(Rider.profile))
                    .execution_options(populate_existing=True)
                ).unique()
            }
            if candidate_ids
            else {}
        )
        for ms in candidates:
            rider = riders_by_id.get(ms.rider_id)
            eligible, origin, extra_eta = (
                (False, None, 0.0)
                if ms.rider_id in blocked_prefs
                else availability.matchable_rider_eligibility(
                    db,
                    rider,
                    pickup,
                    trip.vehicle_type_requested,
                    settings.match_radius_km,
                    current_trip_id=trip.id,
                    now=now,
                    raining=raining,
                )
            )
            if not eligible or origin is None:
                ms.status = "expired"
                continue
            ms.status = "offered"
            trip.offered_rider_id = ms.rider_id
            trip.offered_at = utcnow()
            pickup_km = haversine_km(origin, pickup) * DETOUR_FACTOR
            trip.pickup_eta_min = round(
                extra_eta + eta_predictor.predict_eta(pickup_km, trip.vehicle_type_requested, now, raining=raining),
                1,
            )
            db.flush()
            title = "Next trip near drop-off" if extra_eta > 0 else "New trip request"
            emit(
                db,
                rider.profile_id,
                "offer.new",
                notify=(title, f"৳{float(trip.fare_estimate):.0f} · pickup {trip.pickup_address}"),
                trip_id=trip.id,
            )
            return True
        if attempt == 0:
            rank_candidates(db, trip)  # new riders (or newly near-dropoff ongoing riders) may qualify now
    trip.offered_rider_id = None
    trip.offered_at = None
    return False


def set_offer_status(db: Session, trip: Trip, rider_id: str, status: str) -> None:
    ms = db.scalar(select(MatchScore).where(MatchScore.trip_id == trip.id, MatchScore.rider_id == rider_id))
    if ms is not None:
        ms.status = status
