"""Passenger endpoints: estimate, book, track, cancel, rate, emergency alerts and problem reports."""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import func, select

from app.config import settings

from app.models import VEHICLE_TYPES, Rating, SafetyAlert, Trip
from app.schemas import CancelIn, EstimateIn, EstimateOut, MessageIn, NearbyRiderOut, QuoteOut, RateIn, ReportIn, SosIn, TripCreate, TripOut, iso_utc, trip_out
from app.security import DB, Passenger
from app.services import alerts, availability, cancel_fees, messages, pricing, rider_prefs
from app.services import trips as trip_service
from app.services.routing import get_route
from app.services.zones import describe_point

router = APIRouter(prefix="/api/trips", tags=["passenger"])


def _own_trip(db: DB, user: Passenger, trip_id: str) -> Trip:
    trip = db.get(Trip, trip_id)
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Trip not found")
    return trip


@router.post("/estimate", response_model=EstimateOut)
def estimate(body: EstimateIn, db: DB, user: Passenger):
    pickup, drop = (body.pickup.lat, body.pickup.lng), (body.drop.lat, body.drop.lng)
    trip_service.check_points(pickup, drop)
    route = get_route(pickup, drop)
    quotes = [QuoteOut(**pricing.quote(db, pickup, route, vt).__dict__) for vt in VEHICLE_TYPES]
    return EstimateOut(
        pickup_address=describe_point(db, pickup),
        drop_address=describe_point(db, drop),
        distance_km=round(route.distance_km, 2),
        route=[list(p) for p in route.points],
        route_source=route.source,
        quotes=quotes,
        outstanding_fee=cancel_fees.outstanding(db, user.id),
    )


@router.get("/nearby-riders", response_model=list[NearbyRiderOut])
def nearby_riders(
    db: DB,
    user: Passenger,
    lat: Annotated[float, Query(ge=-90, le=90)],
    lng: Annotated[float, Query(ge=-180, le=180)],
):
    """Online, verified, free riders within the supply radius of a point, for the passenger's map.

    The same rule the fare quote uses to count "riders nearby", so the map and the count agree.
    Riders the passenger blocked are left out, since they would never be offered the trip.
    """
    point = (lat, lng)
    blocked = rider_prefs.blocked_ids(db, user.id)
    out = []
    for vehicle_type in VEHICLE_TYPES:
        for r in availability.free_riders_near(db, point, vehicle_type, pricing.SUPPLY_RADIUS_KM, exclude=blocked):
            out.append(
                NearbyRiderOut(
                    vehicle_type=vehicle_type,
                    lat=round(r.current_lat, 5),
                    lng=round(r.current_lng, 5),
                    distance_km=round(availability.distance_to(r, point), 2),
                )
            )
    return sorted(out, key=lambda x: x.distance_km)


@router.post("", response_model=TripOut, status_code=status.HTTP_201_CREATED)
def create(body: TripCreate, db: DB, user: Passenger):
    trip = trip_service.create_trip(
        db,
        user,
        (body.pickup.lat, body.pickup.lng),
        (body.drop.lat, body.drop.lng),
        body.vehicle_type,
        body.pickup_address,
        body.drop_address,
        body.pickup_landmark,
    )
    db.commit()
    return trip_out(db, trip)


@router.get("/active", response_model=TripOut | None)
def active(db: DB, user: Passenger):
    trip_service.expire_stale_offers(db)
    db.commit()
    trip = trip_service.active_trip_for_user(db, user.id)
    return trip_out(db, trip) if trip else None


@router.get("", response_model=list[TripOut])
def history(
    db: DB,
    user: Passenger,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
    status_filter: str | None = None,
):
    q = select(Trip).where(Trip.user_id == user.id)
    if status_filter:
        q = q.where(Trip.status == status_filter)
    trips = db.scalars(q.order_by(Trip.requested_at.desc()).offset(offset).limit(limit))
    return [trip_out(db, t, include_route=False) for t in trips]


@router.get("/{trip_id}", response_model=TripOut)
def get_trip(trip_id: str, db: DB, user: Passenger):
    return trip_out(db, _own_trip(db, user, trip_id))


CANCEL_REASON_LABEL = {
    "changed_plans": "Plans changed",
    "wait_too_long": "Waiting too long",
    "rider_not_moving": "Rider isn't moving",
    "wrong_pickup": "Wrong pickup location",
    "found_other_ride": "Found another ride",
    "price_too_high": "Price too high",
    "other": "Other reason",
}


@router.post("/{trip_id}/cancel", response_model=TripOut)
def cancel(trip_id: str, db: DB, user: Passenger, body: CancelIn | None = None):
    body = body or CancelIn()
    reason = f"Cancelled by passenger: {CANCEL_REASON_LABEL[body.reason]}"
    if body.note.strip():
        reason = f"{reason} ({body.note.strip()})"
    trip = trip_service.cancel(db, _own_trip(db, user, trip_id), "user", reason[:160])
    db.commit()
    return trip_out(db, trip)


@router.post("/{trip_id}/sos", response_model=TripOut)
def sos(trip_id: str, body: SosIn, db: DB, user: Passenger):
    trip = _own_trip(db, user, trip_id)
    if trip.status not in ("accepted", "ongoing"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Emergency alerts are for trips in progress")
    alerts.raise_sos(db, trip, body.note)
    db.commit()
    return trip_out(db, trip)


@router.post("/{trip_id}/report", status_code=status.HTTP_201_CREATED)
def report(trip_id: str, body: ReportIn, db: DB, user: Passenger):
    trip = _own_trip(db, user, trip_id)
    if trip.status not in ("completed", "cancelled"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Report a problem after the trip ends; use the emergency button during a trip")
    # Reports support has closed don't count, so a passenger can report something new later.
    open_reports = db.scalar(
        select(func.count(SafetyAlert.id)).where(
            SafetyAlert.trip_id == trip.id, SafetyAlert.alert_type == "report", SafetyAlert.status != "closed"
        )
    ) or 0
    if open_reports >= settings.max_reports_per_trip:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"You already have {open_reports} open reports on this trip. Our team will reply in the trip details.",
        )
    alerts.file_report(db, trip, body.category, body.note)
    if body.category == "fare" and trip.payment and trip.payment.status != "collected":
        trip.payment.status = "disputed"
    db.commit()
    return {"ok": True}


# How a report's status reads to the passenger who filed it.
REPORT_STATUS = {"open": "received", "reviewed": "in_review", "closed": "closed"}


@router.get("/{trip_id}/reports")
def my_reports(trip_id: str, db: DB, user: Passenger):
    """The passenger's own reports on this trip, with their status and support's replies.
    Internal notes and who wrote each reply are never included."""
    trip = _own_trip(db, user, trip_id)
    reports = db.scalars(
        select(SafetyAlert).where(SafetyAlert.trip_id == trip.id, SafetyAlert.alert_type == "report").order_by(SafetyAlert.created_at)
    ).all()
    return [
        {
            "id": a.id,
            "category": a.details.get("category"),
            "note": a.details.get("note", ""),
            "status": REPORT_STATUS.get(a.status, "received"),
            "created_at": iso_utc(a.created_at),
            "replies": [{"id": n.id, "body": n.body, "created_at": iso_utc(n.created_at)} for n in a.notes if n.for_passenger],
        }
        for a in reports
    ]


@router.get("/{trip_id}/messages")
def trip_messages(trip_id: str, db: DB, user: Passenger):
    trip = _own_trip(db, user, trip_id)
    return [messages.message_out(m, "user") for m in messages.list_for(db, trip)]


@router.post("/{trip_id}/messages", status_code=status.HTTP_201_CREATED)
def send_message(trip_id: str, body: MessageIn, db: DB, user: Passenger):
    message = messages.post(db, _own_trip(db, user, trip_id), "user", user.id, body.body)
    db.commit()
    return messages.message_out(message, "user")


@router.post("/{trip_id}/rate", response_model=TripOut)
def rate(trip_id: str, body: RateIn, db: DB, user: Passenger):
    trip = _own_trip(db, user, trip_id)
    if trip.status != "completed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only completed trips can be rated")
    if trip.rating is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This trip is already rated")
    db.add(Rating(trip_id=trip.id, stars=body.stars, comment=body.comment.strip()))
    db.commit()
    db.refresh(trip)
    return trip_out(db, trip)
