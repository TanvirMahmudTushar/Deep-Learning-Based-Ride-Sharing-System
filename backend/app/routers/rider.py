"""Rider portal endpoints: availability, offers and the trip lifecycle from the driver's side."""

import json
from collections import defaultdict
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Query, status
from sqlalchemy import case, func, or_, select

from app.brta import normalize_driving_license, normalize_plate
from app.config import settings
from app.db import local_day_start, utcnow
from app.geo import haversine_km
from app.models import DemandForecast, MatchScore, PassengerRating, Payment, Profile, Rider, Trip, Vehicle
from app.routers.auth import phone_taken
from app.schemas import ChainingIn, PassengerRateIn, RiderCancelIn, RiderContactIn, RiderOnboardingVehicleIn, RiderSafetyIn, AutoDriveIn, LocationIn, MessageIn, OfferOut, OnlineIn, RiderMe, TollIn, TripOut, iso_utc, live_eta_min, normalize_phone, rider_rating, trip_out, vehicle_out
from app.security import DB, CurrentRider, verify_password
from app.realtime import ADMINS, emit
from app.services import alerts, availability, demand, documents, idempotency, messages, payments, pricing, weather
from app.services import trips as trip_service
from app.services.zones import all_zones

router = APIRouter(prefix="/api/rider", tags=["rider"])


def _actual_cancel_rate(db: DB, rider_id: str) -> float:
    total_trips, cancelled_trips = db.execute(
        select(func.count(), func.sum(case((Trip.cancelled_by == "rider", 1), else_=0))).where(Trip.rider_id == rider_id)
    ).one()
    declined = db.scalar(select(func.count()).where(MatchScore.rider_id == rider_id, MatchScore.status == "declined")) or 0
    total = int(total_trips or 0) + int(declined)
    bad = int(cancelled_trips or 0) + int(declined)
    return round(bad / total, 3) if total > 0 else 0.0


def _assigned_trip(db: DB, rider: Rider, trip_id: str) -> Trip:
    trip = db.get(Trip, trip_id)
    if trip is None or trip.rider_id != rider.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Trip not found")
    return trip


def _offered_trip(db: DB, rider: Rider, trip_id: str) -> Trip:
    trip = db.get(Trip, trip_id)
    if trip is None or trip.offered_rider_id != rider.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Offer not found or expired")
    return trip


@router.get("/me", response_model=RiderMe)
def me(db: DB, rider: CurrentRider):
    is_verified = rider.status == "verified"
    rating, count = rider_rating(db, rider.id) if is_verified else (None, 0)
    completed = (
        db.scalar(select(func.count()).where(Trip.rider_id == rider.id, Trip.status == "completed")) or 0
        if is_verified
        else 0
    )
    earnings = (
        db.scalar(
            select(func.sum(Payment.rider_earning)).where(
                Payment.rider_id == rider.id, Payment.status.notin_(("disputed", "waived")), Payment.created_at >= local_day_start()
            )
        )
        if is_verified
        else 0
    )
    trips_today = (
        db.scalar(select(func.count()).where(Trip.rider_id == rider.id, Trip.status == "completed", Trip.completed_at >= local_day_start())) or 0
        if is_verified
        else 0
    )
    ready, missing = documents.verification_ready(db, rider)
    active_trip = trip_service.active_trip_for_rider(db, rider.id)
    queued_trip = trip_service.queued_trip_for_rider(db, rider.id) if is_verified else None
    return RiderMe(
        id=rider.id,
        full_name=rider.profile.full_name,
        email=rider.profile.email,
        phone=rider.profile.phone,
        license_no=rider.license_no,
        status=rider.status,
        is_online=rider.is_online,
        lat=rider.current_lat,
        lng=rider.current_lng,
        vehicle=vehicle_out(rider.vehicle, rider_verified=is_verified),
        rating=rating,
        rating_count=count,
        trips_completed=completed,
        trips_today=trips_today,
        earnings_today=float(earnings or 0),
        cancel_rate=_actual_cancel_rate(db, rider.id) if is_verified else 0.0,
        is_simulated=rider.is_simulated,
        documents_ready=ready,
        missing_documents=missing,
        commission_due=payments.rider_balance(db, rider.id)["commission_due"] if is_verified else 0.0,
        avatar_url=f"/api/documents/{rider.profile.avatar_doc_id}/file" if rider.profile.avatar_doc_id else None,
        live_eta_min=live_eta_min(active_trip, db) if active_trip else None,
        accepts_chained_offers=rider.accepts_chained_offers is not False,
        queued_trip=trip_out(db, queued_trip, for_rider=True) if queued_trip else None,
    )


@router.patch("/contact", response_model=RiderMe)
def update_contact(body: RiderContactIn, db: DB, rider: CurrentRider):
    profile = rider.profile
    email = body.email.strip().lower()
    phone = normalize_phone(body.phone)
    if phone_taken(db, phone, exclude_profile_id=profile.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this phone number already exists")
    if email != profile.email:
        if not body.current_password or not verify_password(body.current_password, profile.password_hash):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter your current password to change your email")
        if db.scalar(select(Profile.id).where(Profile.email == email, Profile.id != profile.id)):
            raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists")
        profile.email = email
    profile.phone = phone
    db.commit()
    return me(db, rider)


@router.post("/onboarding/vehicle", response_model=RiderMe)
def save_onboarding_vehicle(body: RiderOnboardingVehicleIn, db: DB, rider: CurrentRider):
    if rider.status == "verified":
        raise HTTPException(status.HTTP_409_CONFLICT, "Verified riders must submit a vehicle change request")
    plate = normalize_plate(body.plate_no, body.vehicle_type)
    taken = db.scalar(
        select(Vehicle.id).where(Vehicle.plate_no == plate, Vehicle.retired_at.is_(None), Vehicle.rider_id != rider.id)
    )
    if taken:
        raise HTTPException(status.HTTP_409_CONFLICT, "A vehicle with this plate number is already registered")
    rider.license_no = normalize_driving_license(body.license_no)
    v = rider.vehicle
    if v is None:
        v = Vehicle(
            rider_id=rider.id,
            vehicle_type=body.vehicle_type,
            plate_no=plate,
            model=body.model.strip(),
            color=body.color.strip(),
            registration_no=body.registration_no.strip().upper(),
        )
        db.add(v)
    else:
        v.vehicle_type = body.vehicle_type
        v.plate_no = plate
        v.model = body.model.strip()
        v.color = body.color.strip()
        v.registration_no = body.registration_no.strip().upper()
    emit(db, ADMINS, "riders.changed")
    db.commit()
    db.refresh(rider)
    return me(db, rider)


@router.post("/online", response_model=RiderMe)
def set_online(body: OnlineIn, db: DB, rider: CurrentRider):
    if body.is_online:
        if rider.status == "suspended":
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your account is suspended. Contact support.")
        if rider.status != "verified":
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your account is waiting for admin verification")
        if rider.vehicle is None or not (rider.license_no or "").strip():
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Complete your vehicle and driving licence details before going online",
            )
        if body.lat is not None and body.lng is not None:
            rider.current_lat, rider.current_lng = body.lat, body.lng
        if rider.current_lat is None:
            raise HTTPException(422, "Allow location access (or set your position on the map) before going online")
    elif trip_service.active_trip_for_rider(db, rider.id) or trip_service.queued_trip_for_rider(db, rider.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "Finish your current trip before going offline")
    else:
        pending = db.scalar(select(Trip).where(Trip.status == "requested", Trip.offered_rider_id == rider.id))
        if pending:
            trip_service.decline(db, pending, rider)
    rider.is_online = body.is_online
    rider.last_seen = utcnow()
    emit(db, ADMINS, "live.changed", coalesce="admin-live")
    db.commit()
    return me(db, rider)


@router.post("/chaining", response_model=RiderMe)
def set_chaining(body: ChainingIn, db: DB, rider: CurrentRider):
    rider.accepts_chained_offers = body.enabled
    db.commit()
    return me(db, rider)


@router.post("/location", response_model=RiderMe)
def update_location(body: LocationIn, db: DB, rider: CurrentRider):
    """A GPS fix from the rider's device, sent every few seconds while the portal is open."""
    trip = trip_service.active_trip_for_rider(db, rider.id)
    if trip and trip.auto_drive:
        raise HTTPException(status.HTTP_409_CONFLICT, "Turn off auto-drive to send your own location")
    trip_service.record_location(db, trip, rider, (body.lat, body.lng), body.speed_kmh, body.accuracy_m)
    db.commit()
    return me(db, rider)


@router.get("/offer", response_model=OfferOut | None)
def current_offer(db: DB, rider: CurrentRider):
    trip_service.expire_stale_offers(db)
    db.commit()
    trip = db.scalar(select(Trip).where(Trip.status == "requested", Trip.offered_rider_id == rider.id))
    if trip is None:
        return None
    if not rider.vehicle or rider.vehicle.vehicle_type != trip.vehicle_type_requested:
        trip_service.decline(db, trip, rider)
        db.commit()
        return None
    active = trip_service.active_trip_for_rider(db, rider.id)
    is_chained = bool(active and active.status == "ongoing")
    origin = (
        (active.drop_lat, active.drop_lng)
        if is_chained and active is not None
        else (
            (rider.current_lat, rider.current_lng)
            if rider.current_lat is not None and rider.current_lng is not None
            else None
        )
    )
    pickup_dist = round(haversine_km(origin, (trip.pickup_lat, trip.pickup_lng)), 2) if origin else 0.0
    now = utcnow()
    expires_at = trip.offered_at + timedelta(seconds=settings.offer_timeout_seconds)
    remaining = max(0.0, (expires_at - now).total_seconds())
    fare = float(trip.fare_estimate)
    pct = payments.commission_pct_for(db, trip.vehicle_type_requested)
    estimated_earning = round(fare - round(fare * pct / 100), 2)
    return OfferOut(
        trip=trip_out(db, trip, for_rider=True),
        expires_at=expires_at,
        remaining_seconds=round(remaining, 2),
        pickup_distance_km=pickup_dist,
        pickup_landmark=(trip.pickup_landmark or "").strip() or None,
        estimated_earning=estimated_earning,
        commission_pct=pct,
        is_chained=is_chained,
    )


@router.post("/offers/{trip_id}/accept", response_model=TripOut)
def accept(
    trip_id: str,
    db: DB,
    rider: CurrentRider,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=120)] = None,
):
    return idempotency.run_idempotent_trip_action(
        db,
        rider_id=rider.id,
        action="accept",
        trip_id=trip_id,
        idempotency_key=idempotency_key,
        execute=lambda: trip_out(db, trip_service.accept(db, _offered_trip(db, rider, trip_id), rider), for_rider=True),
    )


@router.post("/offers/{trip_id}/decline")
def decline(trip_id: str, db: DB, rider: CurrentRider):
    trip_service.decline(db, _offered_trip(db, rider, trip_id), rider)
    db.commit()
    return {"ok": True}


@router.get("/active", response_model=TripOut | None)
def active(db: DB, rider: CurrentRider):
    trip = trip_service.active_trip_for_rider(db, rider.id)
    return trip_out(db, trip, for_rider=True) if trip else None


@router.post("/trips/{trip_id}/arrived", response_model=TripOut)
def arrived(
    trip_id: str,
    db: DB,
    rider: CurrentRider,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=120)] = None,
):
    return idempotency.run_idempotent_trip_action(
        db,
        rider_id=rider.id,
        action="arrived",
        trip_id=trip_id,
        idempotency_key=idempotency_key,
        execute=lambda: trip_out(db, trip_service.arrived(db, _assigned_trip(db, rider, trip_id), rider), for_rider=True),
    )


@router.post("/trips/{trip_id}/start", response_model=TripOut)
def start(
    trip_id: str,
    db: DB,
    rider: CurrentRider,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=120)] = None,
):
    return idempotency.run_idempotent_trip_action(
        db,
        rider_id=rider.id,
        action="start",
        trip_id=trip_id,
        idempotency_key=idempotency_key,
        execute=lambda: trip_out(db, trip_service.start(db, _assigned_trip(db, rider, trip_id)), for_rider=True),
    )


@router.post("/trips/{trip_id}/toll", response_model=TripOut)
def update_toll(trip_id: str, body: TollIn, db: DB, rider: CurrentRider):
    trip = _assigned_trip(db, rider, trip_id)
    if trip.status not in ("ongoing", "completed"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Tolls can only be logged during or right after an ongoing trip")
    try:
        payments.apply_toll(trip, body.toll_fee, body.toll_note)
    except ValueError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    emit(db, trip.user_id, "trip.updated", trip_id=trip.id, status=trip.status)
    emit(db, ADMINS, "payments.changed")
    db.commit()
    return trip_out(db, trip, for_rider=True)


@router.post("/trips/{trip_id}/complete", response_model=TripOut)
def complete(
    trip_id: str,
    db: DB,
    rider: CurrentRider,
    body: TollIn | None = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=120)] = None,
):
    def _do_complete() -> TripOut:
        trip = _assigned_trip(db, rider, trip_id)
        if body is not None:
            try:
                payments.apply_toll(trip, body.toll_fee, body.toll_note)
            except ValueError as exc:
                raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
        completed = trip_service.complete(db, trip)
        return trip_out(db, completed, for_rider=True)

    return idempotency.run_idempotent_trip_action(
        db,
        rider_id=rider.id,
        action="complete",
        trip_id=trip_id,
        idempotency_key=idempotency_key,
        execute=_do_complete,
    )


@router.post("/trips/{trip_id}/sos", response_model=TripOut)
def safety_alert(trip_id: str, body: RiderSafetyIn, db: DB, rider: CurrentRider):
    trip = _assigned_trip(db, rider, trip_id)
    if trip.status not in ("accepted", "ongoing"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Safety alerts are for active trips")
    alerts.raise_rider_safety(db, trip, body.kind, body.note, body.lat, body.lng)
    db.commit()
    return trip_out(db, trip, for_rider=True)


@router.post("/trips/{trip_id}/rate", response_model=TripOut)
def rate_passenger(trip_id: str, body: PassengerRateIn, db: DB, rider: CurrentRider):
    trip = _assigned_trip(db, rider, trip_id)
    if trip.status != "completed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Rate the passenger after the trip is completed")
    if trip.passenger_rating:
        raise HTTPException(status.HTTP_409_CONFLICT, "You already rated this passenger")
    tags = [t.strip()[:40] for t in body.tags if t.strip()][:6]
    db.add(
        PassengerRating(
            trip_id=trip.id,
            rider_id=rider.id,
            user_id=trip.user_id,
            stars=body.stars,
            tags_json=json.dumps(tags),
            comment=body.comment.strip(),
        )
    )
    db.commit()
    db.refresh(trip)
    return trip_out(db, trip, for_rider=True)


@router.get("/trips/{trip_id}/messages")
def trip_messages(trip_id: str, db: DB, rider: CurrentRider):
    trip = _assigned_trip(db, rider, trip_id)
    return [messages.message_out(m, "rider") for m in messages.list_for(db, trip)]


@router.post("/trips/{trip_id}/messages", status_code=status.HTTP_201_CREATED)
def send_message(trip_id: str, body: MessageIn, db: DB, rider: CurrentRider):
    message = messages.post(db, _assigned_trip(db, rider, trip_id), "rider", rider.profile_id, body.body)
    db.commit()
    return messages.message_out(message, "rider")


RIDER_CANCEL_REASON_LABEL = {
    "passenger_no_show": "Passenger didn't show up",
    "unreachable_pickup": "Pickup location unreachable",
    "vehicle_issue": "Vehicle issue",
    "safety_concern": "Safety concern",
    "too_many_passengers": "Too many passengers / luggage",
    "other": "Other reason",
}


@router.post("/trips/{trip_id}/cancel", response_model=TripOut)
def cancel(trip_id: str, db: DB, rider: CurrentRider, body: RiderCancelIn | None = None):
    body = body or RiderCancelIn()
    reason = f"Cancelled by rider: {RIDER_CANCEL_REASON_LABEL[body.reason]}"
    if body.note.strip():
        reason = f"{reason} ({body.note.strip()})"
    trip = trip_service.cancel(
        db,
        _assigned_trip(db, rider, trip_id),
        "rider",
        reason[:160],
        reason_code=body.reason,
    )
    db.commit()
    return trip_out(db, trip, for_rider=True)


@router.post("/trips/{trip_id}/auto-drive", response_model=TripOut)
def auto_drive(trip_id: str, body: AutoDriveIn, db: DB, rider: CurrentRider):
    trip = _assigned_trip(db, rider, trip_id)
    if trip.status not in ("accepted", "ongoing"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Auto-drive only works on an active trip")
    if not settings.simulator_enabled:
        raise HTTPException(status.HTTP_409_CONFLICT, "The trip simulator is disabled on this server")
    trip.auto_drive = body.enabled
    db.commit()
    return trip_out(db, trip, for_rider=True)


@router.get("/trips", response_model=list[TripOut])
def history(db: DB, rider: CurrentRider, limit: Annotated[int, Query(ge=1, le=100)] = 20):
    trips = db.scalars(select(Trip).where(Trip.rider_id == rider.id).order_by(Trip.requested_at.desc()).limit(limit))
    return [trip_out(db, t, include_route=False, for_rider=True) for t in trips]


@router.get("/demand-hints")
def demand_hints(
    db: DB,
    rider: CurrentRider,
    lat: Annotated[float | None, Query(ge=-90, le=90)] = None,
    lng: Annotated[float | None, Query(ge=-180, le=180)] = None,
):
    """Next-hour expected request density and supply per zone for this rider's vehicle type."""
    demand.ensure_fresh(db)
    vt = rider.vehicle.vehicle_type if rider.vehicle else "bike"
    zones = all_zones(db)
    rows = db.scalars(select(DemandForecast).where(DemandForecast.vehicle_type == vt)).all()

    expected_by_zone: dict[int, float] = defaultdict(float)
    for f in rows:
        expected_by_zone[f.zone_id] += f.predicted_requests

    busy = availability.busy_rider_ids(db)
    supply: dict[int, int] = defaultdict(int)
    zone_points = [(z.id, (z.center_lat, z.center_lng)) for z in zones]
    if zone_points:
        free_riders = db.scalars(
            select(Rider)
            .join(Profile, Profile.id == Rider.profile_id)
            .join(Vehicle, Vehicle.rider_id == Rider.id)
            .where(
                *availability.online_rider_clauses(),
                Rider.current_lat.is_not(None),
                Rider.current_lng.is_not(None),
                Vehicle.vehicle_type == vt,
                Vehicle.verified.is_(True),
                Vehicle.retired_at.is_(None),
            )
        ).unique()
        for r in free_riders:
            if r.id in busy:
                continue
            zid = min(zone_points, key=lambda zp: haversine_km(zp[1], (r.current_lat, r.current_lng)))[0]
            supply[zid] += 1

    rule = pricing.rule_for(db, vt)
    origin = (lat, lng) if lat is not None and lng is not None else (
        (rider.current_lat, rider.current_lng) if rider.current_lat is not None and rider.current_lng is not None else None
    )

    out = []
    for z in zones:
        expected = round(expected_by_zone[z.id], 1)
        free = supply.get(z.id, 0)
        ratio = expected / max(1, free)
        dist = round(haversine_km(origin, (z.center_lat, z.center_lng)), 1) if origin else None
        out.append(
            {
                "zone_id": z.id,
                "zone": z.name,
                "lat": z.center_lat,
                "lng": z.center_lng,
                "expected_requests": expected,
                "free_riders": free,
                "demand_level": pricing.demand_level(ratio),
                "estimated_multiplier": pricing.smooth_multiplier(ratio, rule.max_multiplier),
                "distance_km": dist,
            }
        )

    out.sort(key=lambda z: (-z["expected_requests"], z["distance_km"] if z["distance_km"] is not None else 9999.0))
    return {
        "vehicle_type": vt,
        "generated_at": iso_utc(demand.last_refresh()),
        "raining": weather.is_raining(db),
        "zones": out,
    }
