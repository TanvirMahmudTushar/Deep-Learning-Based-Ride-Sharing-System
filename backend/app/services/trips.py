"""Trip lifecycle: requested -> accepted -> ongoing -> completed, or cancelled at any active step.

Used by the passenger and rider routers and by the simulator, so every path applies the same
rules and sends the same real-time events. Functions flush but do not commit; callers own the
transaction (events go out after the commit).
"""

import json
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import utcnow
from app.geo import Point, haversine_km
from app.models import ACTIVE_TRIP_STATUSES, Profile, Rider, Trip, TripLocation
from app.realtime import ADMINS, emit
from app.services import alerts, cancel_fees, matching, payments, pricing
from app.services.predictors import eta_predictor
from app.services.routing import DETOUR_FACTOR, get_route
from app.services.weather import is_raining
from app.services.zones import describe_point, nearest_zone


class TripError(Exception):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def is_simulated(trip: Trip) -> bool:
    return trip.auto_drive or bool(trip.rider and trip.rider.is_simulated)


def time_scale(trip: Trip) -> float:
    return settings.simulator_speedup if is_simulated(trip) else 1.0


def _rider_profile(trip: Trip) -> str | None:
    return trip.rider.profile_id if trip.rider else None


def _trip_event(db: Session, trip: Trip, notify_passenger: tuple[str, str] | None = None, notify_rider: tuple[str, str] | None = None) -> None:
    emit(db, trip.user_id, "trip.updated", notify=notify_passenger, trip_id=trip.id, status=trip.status)
    if trip.rider:
        emit(db, _rider_profile(trip), "trip.updated", notify=notify_rider, trip_id=trip.id, status=trip.status)
    emit(db, ADMINS, "live.changed", coalesce="admin-live")


def active_trip_for_user(db: Session, user_id: str) -> Trip | None:
    return db.scalar(
        select(Trip).where(Trip.user_id == user_id, Trip.status.in_(ACTIVE_TRIP_STATUSES)).order_by(Trip.requested_at.desc())
    )


def active_trip_for_rider(db: Session, rider_id: str) -> Trip | None:
    return db.scalar(
        select(Trip)
        .where(
            Trip.rider_id == rider_id,
            Trip.status.in_(("accepted", "ongoing")),
            Trip.queued_after_trip_id.is_(None),
        )
        .order_by(Trip.requested_at.desc())
    )


def queued_trip_for_rider(db: Session, rider_id: str) -> Trip | None:
    return db.scalar(
        select(Trip)
        .where(
            Trip.rider_id == rider_id,
            Trip.status == "accepted",
            Trip.queued_after_trip_id.is_not(None),
        )
        .order_by(Trip.accepted_at.desc())
    )


def check_points(pickup: Point, drop: Point) -> None:
    """Refuse rides outside the service area, and pickup and drop-off at (almost) the same spot."""
    city = (settings.city_lat, settings.city_lng)
    for point, name in ((pickup, "pickup"), (drop, "drop-off")):
        if haversine_km(city, point) > settings.service_radius_km:
            raise TripError(422, f"Cholo only operates in and around Dhaka. Choose a {name} inside the city.")
    if haversine_km(pickup, drop) < settings.min_trip_km:
        raise TripError(422, f"Pickup and drop-off are too close together. Choose a drop-off at least {settings.min_trip_km * 1000:.0f} m away.")


def create_trip(
    db: Session,
    user: Profile,
    pickup: Point,
    drop: Point,
    vehicle_type: str,
    pickup_address: str | None = None,
    drop_address: str | None = None,
    pickup_landmark: str | None = None,
) -> Trip:
    if active_trip_for_user(db, user.id):
        raise TripError(409, "You already have an active trip")
    check_points(pickup, drop)

    route = get_route(pickup, drop)
    q = pricing.quote(db, pickup, route, vehicle_type)
    zone = nearest_zone(db, pickup)
    landmark = (pickup_landmark or "").strip() or None
    trip = Trip(
        user_id=user.id,
        pickup_zone_id=zone.id if zone else None,
        vehicle_type_requested=vehicle_type,
        pickup_lat=pickup[0],
        pickup_lng=pickup[1],
        pickup_address=pickup_address or describe_point(db, pickup),
        pickup_landmark=landmark,
        drop_lat=drop[0],
        drop_lng=drop[1],
        drop_address=drop_address or describe_point(db, drop),
        distance_km=q.distance_km,
        fare_estimate=q.fare,
        price_multiplier=q.multiplier,
        price_reason=q.reason,
        fare_breakdown_json=json.dumps(q.breakdown),
        predicted_eta_min=q.eta_min,
    )
    trip.route = route.points
    db.add(trip)
    db.flush()

    matching.rank_candidates(db, trip)
    if not matching.offer_next(db, trip):
        db.rollback()
        raise TripError(409, f"No {vehicle_type} riders are available nearby right now. Try another vehicle type.")
    cancel_fees.reserve_for(db, trip)
    emit(db, ADMINS, "live.changed", coalesce="admin-live")
    return trip


def advance_offer(
    db: Session,
    trip: Trip,
    *,
    notify_passenger: tuple[str, str] | None = None,
    cancel_reason: str | None = None,
) -> None:
    if matching.offer_next(db, trip):
        extra = {"cancel_reason": cancel_reason} if cancel_reason else {}
        emit(db, trip.user_id, "trip.updated", notify=notify_passenger, trip_id=trip.id, status=trip.status, **extra)
        emit(db, ADMINS, "live.changed", coalesce="admin-live")
    else:
        cancel(db, trip, "system", cancel_reason or "No rider accepted the request")


def expire_stale_offers(db: Session) -> int:
    cutoff = utcnow() - timedelta(seconds=settings.offer_timeout_seconds)
    stale = db.scalars(select(Trip).where(Trip.status == "requested", Trip.offered_at < cutoff)).all()
    for trip in stale:
        expired = db.get(Rider, trip.offered_rider_id)
        matching.set_offer_status(db, trip, trip.offered_rider_id, "expired")
        emit(db, expired.profile_id if expired else None, "offer.closed", trip_id=trip.id)
        advance_offer(db, trip)
    return len(stale)


def accept(db: Session, trip: Trip, rider: Rider) -> Trip:
    if trip.status != "requested" or trip.offered_rider_id != rider.id:
        raise TripError(409, "This trip is no longer offered to you")
    if not rider.vehicle or rider.vehicle.vehicle_type != trip.vehicle_type_requested:
        raise TripError(409, "This trip does not match your vehicle type")
    current = active_trip_for_rider(db, rider.id)
    if current is not None:
        if current.status != "ongoing":
            raise TripError(409, "Finish your current trip before accepting another")
        if queued_trip_for_rider(db, rider.id) is not None:
            raise TripError(409, "You already have a queued next trip")
    now = utcnow()
    raining = is_raining(db)
    trip.status = "accepted"
    trip.rider_id = rider.id
    trip.vehicle_id = rider.vehicle.id if rider.vehicle else None
    trip.accepted_at = now
    trip.offered_rider_id = None
    trip.sim_progress_km = 0.0
    trip.queued_after_trip_id = current.id if current is not None else None
    matching.set_offer_status(db, trip, rider.id, "accepted")

    rider_point = (
        (rider.current_lat, rider.current_lng)
        if rider.current_lat is not None and rider.current_lng is not None
        else (trip.pickup_lat, trip.pickup_lng)
    )
    if current is not None:
        approach_origin = (current.drop_lat, current.drop_lng)
        rem_km = haversine_km(rider_point, approach_origin) * DETOUR_FACTOR
        rem_eta = eta_predictor.predict_eta(rem_km, current.vehicle_type_requested, now, raining=raining)
    else:
        approach_origin = rider_point
        rem_eta = 0.0
    approach = get_route(approach_origin, (trip.pickup_lat, trip.pickup_lng))
    trip.approach = approach.points
    trip.pickup_eta_min = round(
        rem_eta + eta_predictor.predict_eta(approach.distance_km, trip.vehicle_type_requested, now, raining=raining),
        1,
    )
    db.flush()
    db.refresh(trip, ["rider"])
    vehicle = f"{rider.vehicle.model} · {rider.vehicle.plate_no}" if rider.vehicle else "your rider"
    notify_msg = (
        ("Rider finishing nearby drop-off", f"{rider.profile.full_name}, {vehicle}. Dropping off a nearby passenger first (~{round(trip.pickup_eta_min)} min total).")
        if current is not None
        else ("Rider on the way", f"{rider.profile.full_name}, {vehicle}. Pickup in about {round(trip.pickup_eta_min)} min.")
    )
    _trip_event(db, trip, notify_passenger=notify_msg)
    return trip


def decline(db: Session, trip: Trip, rider: Rider) -> None:
    if trip.status != "requested" or trip.offered_rider_id != rider.id:
        raise TripError(409, "This trip is no longer offered to you")
    matching.set_offer_status(db, trip, rider.id, "declined")
    advance_offer(db, trip)


def _require_proximity(rider: Rider | None, target: Point, max_m: float, action_label: str) -> None:
    if rider is None or rider.current_lat is None or rider.current_lng is None:
        raise TripError(409, f"Current location is required before {action_label}")
    dist_m = haversine_km((rider.current_lat, rider.current_lng), target) * 1000
    if dist_m > max_m:
        raise TripError(
            409,
            f"Move closer before {action_label} ({dist_m:.0f} m away, must be within {max_m:.0f} m)",
        )


def arrived(db: Session, trip: Trip, rider: Rider | None = None) -> Trip:
    if trip.status != "accepted":
        raise TripError(409, "Only an accepted trip can be marked as arrived")
    if trip.queued_after_trip_id is not None:
        raise TripError(409, "Finish your current trip before starting this queued trip")
    if rider and trip.rider_id != rider.id:
        raise TripError(403, "You are not assigned to this trip")
    if trip.arrived_at is None:
        if not is_simulated(trip):
            _require_proximity(rider or trip.rider, (trip.pickup_lat, trip.pickup_lng), settings.arrival_radius_m, "marking arrived")
        trip.arrived_at = utcnow()
        db.flush()
        plate = trip.vehicle.plate_no if trip.vehicle else "your rider"
        _trip_event(db, trip, notify_passenger=("Your rider has arrived", f"Look for {plate} at the pickup point."))
    return trip


def start(db: Session, trip: Trip) -> Trip:
    if trip.status != "accepted":
        raise TripError(409, "Only an accepted trip can be started")
    if trip.queued_after_trip_id is not None:
        raise TripError(409, "Finish your current trip before starting this queued trip")
    if not is_simulated(trip):
        _require_proximity(trip.rider, (trip.pickup_lat, trip.pickup_lng), settings.arrival_radius_m, "starting the trip")
    trip.status = "ongoing"
    trip.started_at = utcnow()
    trip.arrived_at = trip.arrived_at or trip.started_at
    trip.sim_progress_km = 0.0
    db.flush()
    _trip_event(db, trip, notify_passenger=("Trip started", f"Heading to {trip.drop_address}."))
    return trip


def complete(db: Session, trip: Trip) -> Trip:
    if trip.status != "ongoing":
        raise TripError(409, "Only an ongoing trip can be completed")
    now = utcnow()
    if not is_simulated(trip):
        _require_proximity(trip.rider, (trip.drop_lat, trip.drop_lng), settings.dropoff_radius_m, "completing the trip")
        elapsed_s = (now - trip.started_at).total_seconds() if trip.started_at else 0.0
        if elapsed_s < settings.min_trip_duration_seconds:
            raise TripError(
                409,
                f"Trip cannot be completed so soon after starting (wait at least {int(settings.min_trip_duration_seconds)}s)",
            )
    trip.status = "completed"
    trip.completed_at = now
    trip.fare_final = trip.fare_estimate  # fares are fixed up front
    trip.actual_duration_min = round((now - trip.started_at).total_seconds() / 60 * time_scale(trip), 1)
    if trip.rider and is_simulated(trip):
        trip.rider.current_lat, trip.rider.current_lng = trip.drop_lat, trip.drop_lng
    db.flush()
    payment = payments.create_for_trip(db, trip)
    cancel_fees.settle(db, trip)
    if trip.rider and trip.rider.is_simulated:
        payments.mark_collected(payment)  # simulated riders "collect" instantly
    _trip_event(db, trip, notify_passenger=("You have arrived", f"Please pay ৳{payment.amount:.0f} in cash to your rider."))

    queued = (
        db.scalar(
            select(Trip).where(
                Trip.rider_id == trip.rider_id,
                Trip.status == "accepted",
                Trip.queued_after_trip_id == trip.id,
            )
        )
        if trip.rider_id
        else None
    )
    if queued is not None:
        queued.queued_after_trip_id = None
        origin = (
            (trip.rider.current_lat, trip.rider.current_lng)
            if trip.rider and trip.rider.current_lat is not None and trip.rider.current_lng is not None
            else (trip.drop_lat, trip.drop_lng)
        )
        approach = get_route(origin, (queued.pickup_lat, queued.pickup_lng))
        queued.approach = approach.points
        queued.pickup_eta_min = eta_predictor.predict_eta(
            approach.distance_km,
            queued.vehicle_type_requested,
            now,
            raining=is_raining(db),
        )
        db.flush()
        emit(
            db,
            queued.user_id,
            "trip.updated",
            notify=("Rider on the way", f"Drop-off complete. Pickup in about {round(queued.pickup_eta_min)} min."),
            trip_id=queued.id,
            status=queued.status,
        )
        if queued.rider:
            emit(
                db,
                queued.rider.profile_id,
                "trip.updated",
                notify=("Next trip active", f"Pick up {queued.pickup_address}."),
                trip_id=queued.id,
                status=queued.status,
            )
    return trip


def cancel(
    db: Session,
    trip: Trip,
    by: str,
    reason: str | None = None,
    *,
    reason_code: str | None = None,
) -> Trip:
    if trip.status not in ("requested", "accepted"):
        raise TripError(409, "This trip can no longer be cancelled")
    if by == "rider" and trip.status == "accepted":
        cancelling_rider = trip.rider
        no_show_exempt = (
            reason_code == "passenger_no_show"
            and trip.arrived_at is not None
            and (utcnow() - trip.arrived_at).total_seconds() >= settings.no_show_wait_seconds
        )
        if trip.rider_id:
            matching.set_offer_status(db, trip, trip.rider_id, "no_show" if no_show_exempt else "declined")
        trip.status = "requested"
        trip.rider_id = None
        trip.vehicle_id = None
        trip.accepted_at = None
        trip.arrived_at = None
        trip.offered_rider_id = None
        trip.offered_at = None
        trip.pickup_eta_min = None
        trip.queued_after_trip_id = None
        trip.sim_progress_km = 0.0
        trip.auto_drive = False
        trip.approach = []
        trip.cancel_reason = reason
        db.flush()
        if cancelling_rider:
            emit(db, cancelling_rider.profile_id, "trip.updated", trip_id=trip.id, status="cancelled", cancel_reason=reason)
        advance_offer(
            db,
            trip,
            notify_passenger=("Rider cancelled", "Finding another rider..."),
            cancel_reason=reason,
        )
        return trip
    offered = trip.offered_rider_id if trip.status == "requested" else None
    # Work out a late fee before the status changes; earlier fees this ride carried wait for the next one.
    if by == "user":
        cancel_fees.charge(db, trip)
    cancel_fees.release(db, trip)
    if offered:
        matching.set_offer_status(db, trip, offered, "expired")
    trip.status = "cancelled"
    trip.cancelled_by = by
    trip.cancel_reason = reason
    trip.offered_rider_id = None
    trip.offered_at = None
    trip.queued_after_trip_id = None
    trip.completed_at = utcnow()
    db.flush()

    if by == "rider":
        _trip_event(db, trip, notify_passenger=("Rider cancelled", "Sorry about that. Please book again; we'll find another rider."))
    elif by == "system":
        _trip_event(db, trip, notify_passenger=("No rider found", reason or "No rider accepted the request."))
    else:
        _trip_event(db, trip, notify_rider=("Trip cancelled", "The passenger cancelled this trip."))
    if offered:
        rider = db.get(Rider, offered)
        emit(db, rider.profile_id if rider else None, "offer.closed", trip_id=trip.id)
    return trip


def _speed_from_last_fix(rider: Rider, p: Point, now) -> float:
    if rider.current_lat is None or rider.last_seen is None:
        return 0.0
    seconds = (now - rider.last_seen).total_seconds()
    if seconds <= 0 or seconds > 120:
        return 0.0
    return haversine_km((rider.current_lat, rider.current_lng), p) / (seconds / 3600)


def record_location(
    db: Session, trip: Trip | None, rider: Rider, p: Point, speed_kmh: float | None = None, accuracy_m: float | None = None
) -> None:
    """One GPS fix from the rider's device (or the simulator). `trip` is the rider's active trip, if any."""
    now = utcnow()
    if speed_kmh is None:
        speed_kmh = _speed_from_last_fix(rider, p, now)
    rider.current_lat, rider.current_lng = p[0], p[1]
    rider.last_seen = now
    emit(db, ADMINS, "live.changed", coalesce="admin-live")
    if trip is None or trip.status not in ("accepted", "ongoing"):
        return

    db.add(TripLocation(trip_id=trip.id, lat=p[0], lng=p[1], speed_kmh=round(speed_kmh, 1), accuracy_m=accuracy_m, recorded_at=now))
    db.flush()
    emit(db, trip.user_id, "trip.location", trip_id=trip.id, lat=round(p[0], 6), lng=round(p[1], 6))

    if trip.status == "accepted" and trip.arrived_at is None:
        if haversine_km(p, (trip.pickup_lat, trip.pickup_lng)) * 1000 <= settings.arrival_radius_m:
            trip.arrived_at = now
            _trip_event(db, trip, notify_passenger=("Your rider has arrived", f"Look for {trip.vehicle.plate_no if trip.vehicle else 'your rider'} at the pickup point."))

    # Poor GPS fixes (large accuracy radius) would cause false route-deviation alerts.
    if accuracy_m is None or accuracy_m <= settings.gps_max_accuracy_m:
        alerts.check_location(db, trip, p, speed_kmh, time_scale(trip))
