from datetime import UTC, datetime
from typing import Annotated, Literal

import re

from pydantic import AfterValidator, BaseModel, Field, PlainSerializer, StringConstraints
from pydantic_core import PydanticCustomError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.brta import parse_driving_license
from app.db import utcnow
from app.geo import haversine_km
from app.models import PassengerRating, Rating, Rider, SafetyAlert, Trip, Vehicle
from app.services import cancel_fees, routing
from app.services.predictors import eta_predictor
from app.services.routing import DETOUR_FACTOR
from app.services.weather import is_raining

def iso_utc(d: datetime | None) -> str | None:
    """Stored datetimes are naive UTC; send them with an explicit offset so browsers parse them correctly."""
    return d.replace(tzinfo=UTC).isoformat() if d else None


UTCDateTime = Annotated[datetime, PlainSerializer(iso_utc, return_type=str)]
VehicleType = Literal["bike", "cng", "car"]
DETECTOR_ALERTS = {"route_deviation", "long_stop"}


class LatLng(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


# --- auth ---------------------------------------------------------------------------------


def _fits_bcrypt(password: str) -> str:
    # bcrypt's limit is in bytes, so a 72-character password in Bangla, say, can still be too long.
    if len(password.encode()) > 72:
        raise PydanticCustomError("password_too_long", "Password is too long. Use fewer characters.")
    return password


NewPassword = Annotated[str, Field(min_length=8, max_length=72), AfterValidator(_fits_bcrypt)]

# Surrounding spaces are removed before the length check, so "  " can't pass as a name.
PersonName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)]

_BENGALI_TO_ASCII = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_BD_PHONE_RE = re.compile(r"^\+8801[3-9]\d{8}$")


def normalize_phone(phone: str) -> str:
    compact = re.sub(r"[\s()-]+", "", phone.translate(_BENGALI_TO_ASCII).strip())
    if compact.startswith("01") and len(compact) == 11 and compact.isdigit():
        return "+88" + compact
    if compact.startswith("8801") and len(compact) == 13 and compact.isdigit():
        return "+" + compact
    return compact


def _valid_phone(phone: str) -> str:
    phone = phone.strip()
    normalized = normalize_phone(phone)
    if not _BD_PHONE_RE.match(normalized):
        raise PydanticCustomError("invalid_phone", "Enter a valid Bangladesh mobile number (+88013-019, e.g. +8801712345678)")
    return phone


def _valid_driving_license(dl: str) -> str:
    normalized = parse_driving_license(dl)
    if normalized is None:
        raise PydanticCustomError(
            "invalid_driving_license",
            "Enter a valid BRTA Driving Licence number (e.g. DK-0451278C00012 or DK-0451278)",
        )
    return normalized


# Riders call passengers and passengers call riders, so a phone number has to be dialable.
PhoneNumber = Annotated[str, Field(max_length=32), AfterValidator(_valid_phone)]
DrivingLicenseNo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=4, max_length=40), AfterValidator(_valid_driving_license)]


class RegisterIn(BaseModel):
    full_name: PersonName
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=160)
    phone: PhoneNumber
    password: NewPassword
    role: Literal["user", "rider", "support"] = "user"
    otp: str | None = Field(default=None, min_length=4, max_length=10)
    license_no: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=40), AfterValidator(lambda v: _valid_driving_license(v) if v is not None else None)] = None
    vehicle_type: VehicleType | None = None
    plate_no: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)] = None
    vehicle_model: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)] = None


class OtpRequestIn(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=160)
    phone: PhoneNumber


class OtpRequestOut(BaseModel):
    ok: bool
    message: str


class OtpVerifyIn(BaseModel):
    phone: PhoneNumber
    otp: str = Field(min_length=4, max_length=10)


class LoginIn(BaseModel):
    email: str
    password: str


class ProfileOut(BaseModel):
    id: str
    full_name: str
    email: str
    phone: str
    role: str
    approval_status: str | None = None
    phone_verified: bool = False
    avatar_url: str | None = None


class AuthOut(BaseModel):
    token: str
    profile: ProfileOut


# --- vehicles, riders -----------------------------------------------------------------------


class VehicleOut(BaseModel):
    id: str
    vehicle_type: str
    plate_no: str
    model: str
    color: str | None = None
    registration_no: str | None = None
    verified: bool


class AdminAccountStatsOut(BaseModel):
    trips_total: int
    trips_completed: int
    trips_cancelled: int
    account_cancellations: int
    cancellation_rate: float


class AdminAccountOut(BaseModel):
    id: str
    role: Literal["user", "rider"]
    full_name: str
    email: str
    phone: str
    status: Literal["active", "pending", "verified", "suspended"]
    account_status: Literal["active", "suspended"]
    rider_verification_status: Literal["pending", "verified"] | None
    rider_id: str | None
    license_no: str | None
    is_simulated: bool
    is_online: bool
    busy: bool
    lat: float | None
    lng: float | None
    rating: float | None
    rating_count: int
    vehicle: VehicleOut | None
    documents_ready: bool
    vehicle_change_pending: bool = False
    blocked_by: int = 0
    joined_at: str | None
    stats: AdminAccountStatsOut


class AdminAccountPageOut(BaseModel):
    items: list[AdminAccountOut]
    total: int


class AdminAccountTripOut(BaseModel):
    id: str
    status: str
    vehicle_type: VehicleType
    pickup_address: str
    drop_address: str
    distance_km: float
    fare_estimate: float
    fare_final: float | None
    requested_at: str
    completed_at: str | None
    cancelled_by: Literal["user", "rider", "system"] | None
    cancel_reason: str | None


class AdminAccountTripPageOut(BaseModel):
    items: list[AdminAccountTripOut]
    total: int
    has_more: bool


class RiderOnboardingVehicleIn(BaseModel):
    vehicle_type: VehicleType
    model: str = Field(min_length=2, max_length=60)
    plate_no: str = Field(min_length=3, max_length=32)
    color: str = Field(min_length=2, max_length=32)
    registration_no: str = Field(min_length=3, max_length=64)
    license_no: DrivingLicenseNo


class VehicleChangeIn(BaseModel):
    vehicle_type: VehicleType
    plate_no: str = Field(min_length=2, max_length=32)
    model: str = Field(min_length=2, max_length=60)
    color: str | None = Field(default=None, min_length=2, max_length=32)
    registration_no: str | None = Field(default=None, min_length=3, max_length=64)


class VehicleChangeReviewIn(BaseModel):
    status: Literal["approved", "rejected"]
    note: str = Field(default="", max_length=300)


RiderSafetyKind = Literal["rider_sos", "traffic_stop_checkin"]


class RiderSafetyIn(BaseModel):
    kind: RiderSafetyKind = "rider_sos"
    note: str = Field(default="", max_length=300)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)


class RiderPublic(BaseModel):
    id: str
    full_name: str
    phone: str
    rating: float | None
    rating_count: int
    vehicle: VehicleOut | None
    lat: float | None
    lng: float | None


# --- trips ----------------------------------------------------------------------------------


class EstimateIn(BaseModel):
    pickup: LatLng
    drop: LatLng


class QuoteOut(BaseModel):
    vehicle_type: str
    distance_km: float
    eta_min: float
    base_fare: float
    multiplier: float
    fare: float
    demand_level: str
    expected_requests: float
    available_riders: int
    nearest_pickup_eta_min: float | None
    zone_name: str
    reason: str
    breakdown: dict


class EstimateOut(BaseModel):
    # Late-cancellation fees owed (positive) or credits (negative) that the next ride will include.
    outstanding_fee: float = 0
    pickup_address: str
    drop_address: str
    distance_km: float
    route: list[list[float]]
    route_source: str
    quotes: list[QuoteOut]


class NearbyRiderOut(BaseModel):
    """A free rider close to the passenger. Position and vehicle type only: no name, plate or id."""

    vehicle_type: VehicleType
    lat: float
    lng: float
    distance_km: float


class TripCreate(BaseModel):
    pickup: LatLng
    drop: LatLng
    vehicle_type: VehicleType
    pickup_address: str | None = Field(default=None, max_length=160)
    pickup_landmark: Annotated[str | None, StringConstraints(strip_whitespace=True, max_length=160)] = None
    drop_address: str | None = Field(default=None, max_length=160)


class RateIn(BaseModel):
    stars: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=500)


class PassengerRateIn(BaseModel):
    stars: int = Field(ge=1, le=5)
    tags: list[str] = Field(default_factory=list, max_length=6)
    comment: str = Field(default="", max_length=300)


class TollIn(BaseModel):
    toll_fee: float = Field(default=0.0, ge=0, le=500)
    toll_note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""


class PaymentOut(BaseModel):
    method: str
    amount: float
    status: str
    commission: float | None
    rider_earning: float | None
    toll_fee: float = 0.0
    collected_at: UTCDateTime | None


class RouteWarningOut(BaseModel):
    code: str
    corridor: str
    message: str
    bn_message: str


class TripOut(BaseModel):
    id: str
    status: str
    vehicle_type: str
    pickup: LatLng
    drop: LatLng
    pickup_address: str
    pickup_landmark: str | None = None
    drop_address: str
    distance_km: float
    fare_estimate: float
    fare_final: float | None
    price_multiplier: float
    price_reason: str
    fare_breakdown: dict | None
    predicted_eta_min: float
    pickup_eta_min: float | None
    actual_duration_min: float | None
    cancelled_by: str | None
    cancel_reason: str | None
    auto_drive: bool
    route: list[list[float]]
    approach: list[list[float]]
    rider: RiderPublic | None
    passenger_name: str
    passenger_phone: str | None
    passenger_photo: str | None = None
    passenger_rating: float | None = None
    passenger_rating_count: int = 0
    payment: PaymentOut | None
    rating: int | None
    rating_comment: str | None
    passenger_rated_stars: int | None = None
    has_alert: bool
    sos_active: bool
    rider_sos_active: bool = False
    traffic_stop_active: bool = False
    requested_at: UTCDateTime
    accepted_at: UTCDateTime | None
    arrived_at: UTCDateTime | None
    started_at: UTCDateTime | None
    completed_at: UTCDateTime | None
    # Earlier late-cancellation fees (positive) or credits (negative) on this ride.
    fee_adjustment: float | None = None
    # Itemized bridge/flyover toll paid by rider and reimbursed in cash.
    toll_fee: float = 0.0
    toll_note: str | None = None
    # This trip's own late-cancellation fee, if the passenger cancelled late. Hidden from riders.
    cancel_fee: float | None = None
    cancel_fee_status: str | None = None
    # For an accepted trip: when free cancellation ends, and the fee after that. Hidden from riders.
    free_cancel_until: UTCDateTime | None = None
    late_cancel_fee: float | None = None
    # The rider is well past their pickup time, so the passenger can cancel for free.
    rider_late: bool = False
    # Minutes to the next stop (pickup, then drop-off) from the rider's latest position.
    live_eta_min: float | None = None
    # Vehicle-aware external navigation mode and Dhaka bike-restricted corridor warnings.
    navigation_mode: Literal["two_wheeler", "driving"] = "driving"
    route_warnings: list[RouteWarningOut] = Field(default_factory=list)
    queued_after_trip_id: str | None = None


def vehicle_out(v: Vehicle | None, *, rider_verified: bool = True) -> VehicleOut | None:
    if v is None:
        return None
    return VehicleOut(
        id=v.id,
        vehicle_type=v.vehicle_type,
        plate_no=v.plate_no,
        model=v.model,
        color=v.color,
        registration_no=v.registration_no,
        verified=bool(v.verified and rider_verified),
    )


def rider_rating(db: Session, rider_id: str) -> tuple[float | None, int]:
    avg, count = db.execute(
        select(func.avg(Rating.stars), func.count(Rating.id)).join(Trip, Trip.id == Rating.trip_id).where(Trip.rider_id == rider_id)
    ).one()
    return (round(float(avg), 2) if avg is not None else None), int(count)


def passenger_rating(db: Session, user_id: str) -> tuple[float | None, int]:
    avg, count = db.execute(
        select(func.avg(PassengerRating.stars), func.count(PassengerRating.id)).where(PassengerRating.user_id == user_id)
    ).one()
    return (round(float(avg), 2) if avg is not None else None), int(count)


def rider_public(db: Session, rider: Rider, vehicle: Vehicle | None = None) -> RiderPublic:
    rating, count = rider_rating(db, rider.id)
    return RiderPublic(
        id=rider.id,
        full_name=rider.profile.full_name,
        phone=rider.profile.phone,
        rating=rating,
        rating_count=count,
        vehicle=vehicle_out(vehicle or rider.vehicle),
        lat=rider.current_lat,
        lng=rider.current_lng,
    )


def live_eta_min(trip: Trip, db: Session | None = None) -> float | None:
    """Minutes from the rider's latest position to the next stop. Worked out on each request, so it
    updates as the rider moves; the stored ETAs stay as they were for measuring model accuracy."""
    rider = trip.rider
    if rider is None or rider.current_lat is None:
        return None
    if trip.status == "accepted" and trip.arrived_at is None:
        target = (trip.pickup_lat, trip.pickup_lng)
    elif trip.status == "ongoing":
        target = (trip.drop_lat, trip.drop_lng)
    else:
        return None
    km = haversine_km((rider.current_lat, rider.current_lng), target) * DETOUR_FACTOR
    raining = is_raining(db) if db is not None else False
    return round(eta_predictor.predict_eta(km, trip.vehicle_type_requested, utcnow(), raining=raining), 1)


def trip_out(db: Session, trip: Trip, include_route: bool = True, for_rider: bool = False) -> TripOut:
    """`for_rider` hides passenger-only safety state (an SOS is never shown to the rider)."""
    alert_types = set(db.scalars(select(SafetyAlert.alert_type).where(SafetyAlert.trip_id == trip.id, SafetyAlert.status != "closed")))
    p_rating, p_rating_count = passenger_rating(db, trip.user_id) if for_rider else (None, 0)
    raw_warnings: list[RouteWarningOut] = []
    if for_rider:
        seen_codes: set[str] = set()
        legs = [trip.route]
        if trip.status == "accepted" and not trip.arrived_at and trip.approach:
            legs.insert(0, trip.approach)
        for leg in legs:
            for item in routing.restricted_corridors_for_route(leg, trip.vehicle_type_requested):
                if item["code"] not in seen_codes:
                    seen_codes.add(item["code"])
                    raw_warnings.append(RouteWarningOut(**item))
    return TripOut(
        id=trip.id,
        status=trip.status,
        vehicle_type=trip.vehicle_type_requested,
        pickup=LatLng(lat=trip.pickup_lat, lng=trip.pickup_lng),
        drop=LatLng(lat=trip.drop_lat, lng=trip.drop_lng),
        pickup_address=trip.pickup_address,
        pickup_landmark=(trip.pickup_landmark or "").strip() or None,
        drop_address=trip.drop_address,
        distance_km=trip.distance_km,
        fare_estimate=float(trip.fare_estimate),
        fare_final=float(trip.fare_final) if trip.fare_final is not None else None,
        price_multiplier=trip.price_multiplier,
        price_reason=trip.price_reason,
        fare_breakdown=trip.fare_breakdown,
        predicted_eta_min=trip.predicted_eta_min,
        pickup_eta_min=trip.pickup_eta_min,
        actual_duration_min=trip.actual_duration_min,
        cancelled_by=trip.cancelled_by,
        cancel_reason=trip.cancel_reason,
        auto_drive=trip.auto_drive,
        route=trip.route if include_route else [],
        approach=trip.approach if include_route else [],
        rider=rider_public(db, trip.rider, trip.vehicle) if trip.rider else None,
        passenger_name=trip.user.full_name,
        # The rider can call the passenger only while the trip is in progress.
        passenger_phone=trip.user.phone if for_rider and trip.status in ("accepted", "ongoing") else None,
        passenger_photo=f"/api/documents/{trip.user.avatar_doc_id}/file" if for_rider and trip.user.avatar_doc_id else None,
        passenger_rating=p_rating,
        passenger_rating_count=p_rating_count,
        payment=(
            PaymentOut(
                method=trip.payment.method,
                amount=trip.payment.amount,
                status=trip.payment.status,
                commission=trip.payment.commission if for_rider else None,
                rider_earning=trip.payment.rider_earning if for_rider else None,
                toll_fee=float(trip.payment.toll_fee if trip.payment.toll_fee is not None else (trip.toll_fee or 0)),
                collected_at=trip.payment.collected_at,
            )
            if trip.payment
            else None
        ),
        rating=trip.rating.stars if trip.rating else None,
        rating_comment=(trip.rating.comment or None) if trip.rating else None,
        passenger_rated_stars=trip.passenger_rating.stars if (for_rider and trip.passenger_rating) else None,
        has_alert=bool(alert_types & DETECTOR_ALERTS),
        sos_active="sos" in alert_types and not for_rider,
        rider_sos_active="rider_sos" in alert_types and for_rider,
        traffic_stop_active="traffic_stop_checkin" in alert_types and for_rider,
        requested_at=trip.requested_at,
        accepted_at=trip.accepted_at,
        arrived_at=trip.arrived_at,
        started_at=trip.started_at,
        completed_at=trip.completed_at,
        fee_adjustment=trip.fee_adjustment,
        toll_fee=round(float(trip.toll_fee or 0), 2),
        toll_note=(trip.toll_note or "").strip() or None,
        cancel_fee=None if for_rider else trip.cancel_fee,
        cancel_fee_status=None if for_rider else trip.cancel_fee_status,
        free_cancel_until=None if for_rider else cancel_fees.free_cancel_until(trip),
        late_cancel_fee=None if for_rider or trip.status != "accepted" else cancel_fees.fee_for(db, trip.vehicle_type_requested),
        live_eta_min=live_eta_min(trip, db),
        rider_late=not for_rider and cancel_fees.rider_is_late(trip),
        navigation_mode=routing.navigation_mode_for(trip.vehicle_type_requested),
        route_warnings=raw_warnings,
        queued_after_trip_id=trip.queued_after_trip_id,
    )


class SosIn(BaseModel):
    note: str = Field(default="", max_length=300)


CancelReason = Literal["changed_plans", "wait_too_long", "rider_not_moving", "wrong_pickup", "found_other_ride", "price_too_high", "other"]


class CancelIn(BaseModel):
    reason: CancelReason = "other"
    note: str = Field(default="", max_length=120)


RiderCancelReason = Literal[
    "passenger_no_show",
    "unreachable_pickup",
    "vehicle_issue",
    "safety_concern",
    "too_many_passengers",
    "other",
]


class RiderCancelIn(BaseModel):
    reason: RiderCancelReason = "other"
    note: str = Field(default="", max_length=120)


class MessageIn(BaseModel):
    body: str = Field(min_length=1, max_length=500)


class ReportIn(BaseModel):
    category: Literal["safety", "driving", "fare", "rider_behaviour", "lost_item", "other"]
    note: str = Field(min_length=3, max_length=1000)


class SavedPlaceIn(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    address: str | None = Field(default=None, max_length=160)


class SavedPlaceOut(BaseModel):
    id: str
    label: str
    lat: float
    lng: float
    address: str


class ProfileUpdateIn(BaseModel):
    full_name: PersonName
    phone: PhoneNumber


class RiderContactIn(BaseModel):
    """What a rider may change themselves. Name and licence are tied to verified documents, so they can't."""

    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=160)
    phone: PhoneNumber
    # Required only when the email (the login) changes.
    current_password: str | None = None


class PasswordChangeIn(BaseModel):
    current_password: str
    new_password: NewPassword


# --- rider portal ---------------------------------------------------------------------------


class OnlineIn(BaseModel):
    is_online: bool
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)


class LocationIn(LatLng):
    # From the device when available; otherwise computed from the previous fix.
    speed_kmh: float | None = Field(default=None, ge=0, le=250)
    accuracy_m: float | None = Field(default=None, ge=0, le=100_000)


class AutoDriveIn(BaseModel):
    enabled: bool


class ChainingIn(BaseModel):
    enabled: bool


class OfferOut(BaseModel):
    trip: TripOut
    expires_at: UTCDateTime
    remaining_seconds: float
    pickup_distance_km: float
    pickup_landmark: str | None = None
    estimated_earning: float | None = None
    commission_pct: float | None = None
    is_chained: bool = False


class RiderMe(BaseModel):
    id: str
    full_name: str
    email: str
    phone: str
    license_no: str
    status: str
    is_online: bool
    lat: float | None
    lng: float | None
    vehicle: VehicleOut | None
    rating: float | None
    rating_count: int
    trips_completed: int
    trips_today: int
    earnings_today: float
    cancel_rate: float
    is_simulated: bool
    documents_ready: bool
    missing_documents: list[str]
    commission_due: float
    avatar_url: str | None = None
    live_eta_min: float | None = None
    accepts_chained_offers: bool = True
    queued_trip: TripOut | None = None


# --- admin ----------------------------------------------------------------------------------


class AlertStatusIn(BaseModel):
    status: Literal["open", "reviewed", "closed"]
    resolution_note: str | None = Field(default=None, max_length=1000)


class AlertNoteIn(BaseModel):
    body: str = Field(min_length=1, max_length=2000)
    # True sends it to the passenger as a reply (reports only); false keeps it internal.
    for_passenger: bool = False


class AlertEscalateIn(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)


class AlertEscalationResolveIn(BaseModel):
    note: str = Field(min_length=1, max_length=500)


class PricingRuleIn(BaseModel):
    base_fare: float = Field(ge=0)
    per_km: float = Field(ge=0)
    per_min: float = Field(ge=0)
    min_fare: float = Field(ge=0)
    max_multiplier: float = Field(ge=1, le=3)
    commission_pct: float = Field(default=15, ge=0, le=50)
    cancel_fee: float | None = Field(default=None, ge=0, le=1000)


PaymentResolutionAction = Literal["mark_settled", "waive_balance", "resolve_dispute", "apply_adjustment"]


class PaymentResolveIn(BaseModel):
    action: PaymentResolutionAction = "mark_settled"
    note: str = Field(default="", max_length=500)
    adjusted_amount: float | None = Field(default=None, ge=0, le=1_000_000)


class OpenPaymentOut(BaseModel):
    id: str
    trip_id: str
    amount: float
    commission: float
    commission_pct: float
    rider_earning: float
    status: str
    method: str
    created_at: UTCDateTime | None
    collected_at: UTCDateTime | None
    toll_fee: float = 0.0
    toll_note: str | None = None
    pickup_address: str
    drop_address: str
    vehicle_type: str
    distance_km: float
    rider_id: str
    rider_name: str
    rider_phone: str
    rider_is_simulated: bool
    passenger_id: str
    passenger_name: str
    passenger_phone: str
    trip_status: str
    fare_estimate: float
    fare_final: float | None
    dispute_reason: str | None = None
    dispute_note: str | None = None
    dispute_created_at: UTCDateTime | None = None
    original_amount: float | None = None
    resolution_action: str | None = None
    resolution_note: str | None = None
    resolved_at: UTCDateTime | None = None


# --- assistant ------------------------------------------------------------------------------


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


class ChatIn(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=30)


class BookingSuggestion(BaseModel):
    pickup_zone: str
    drop_zone: str
    vehicle_type: VehicleType
    pickup: LatLng
    drop: LatLng


class ChatOut(BaseModel):
    reply: str
    booking: BookingSuggestion | None
    source: Literal["groq", "fallback"]


class RiderPreferenceIn(BaseModel):
    kind: Literal["favourite", "blocked"]
    reason: str = Field(default="", max_length=120)


class RiderBlockOut(BaseModel):
    date: UTCDateTime
    passenger_first_name: str
    reason: str | None
