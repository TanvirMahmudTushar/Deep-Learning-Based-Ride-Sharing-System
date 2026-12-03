"""Safety checks on live GPS pings: route deviation and long stops."""

import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import utcnow
from app.geo import Point, distance_to_polyline_km, haversine_km
from app.models import SafetyAlert, Trip, TripLocation
from app.realtime import ADMINS, emit
from app.services.alert_severity import anomaly_severity
from app.services.groq_client import summarize_alert
from app.services.predictors import anomaly_detector
from app.services.weather import is_raining

# Slow gridlock creep (1.2-4 km/h between signals) counts as moving; < 1.2 km/h is stationary.
MOVING_SPEED_KMH = 1.2
GRIDLOCK_CRAWL_KM = 0.08


def _has_alert(db: Session, trip_id: str, alert_type: str) -> bool:
    return db.scalar(select(SafetyAlert.id).where(SafetyAlert.trip_id == trip_id, SafetyAlert.alert_type == alert_type)) is not None


def _progress_pct(trip: Trip, p: Point) -> int:
    total = haversine_km((trip.pickup_lat, trip.pickup_lng), (trip.drop_lat, trip.drop_lng))
    done = haversine_km((trip.pickup_lat, trip.pickup_lng), p)
    return int(min(100, 100 * done / total)) if total > 0 else 0


def check_location(db: Session, trip: Trip, p: Point, speed_kmh: float, time_scale: float) -> SafetyAlert | None:
    """Run the anomaly detector on one ping. `time_scale` converts real seconds to simulated seconds."""
    route = trip.route
    if trip.status != "ongoing" or len(route) < 2:
        return None

    deviation = distance_to_polyline_km(p, route)
    score = anomaly_detector.score(deviation)
    base = {"vehicle_type": trip.vehicle_type_requested, "progress_pct": _progress_pct(trip, p), "lat": round(p[0], 5), "lng": round(p[1], 5)}

    if score >= 1 and not _has_alert(db, trip.id, "route_deviation"):
        return _create(db, trip, "route_deviation", score, {**base, "deviation_km": round(deviation, 2)})

    if speed_kmh < MOVING_SPEED_KMH and not _has_alert(db, trip.id, "long_stop"):
        last_moving = db.scalar(
            select(TripLocation.recorded_at)
            .where(TripLocation.trip_id == trip.id, TripLocation.speed_kmh >= MOVING_SPEED_KMH)
            .order_by(TripLocation.recorded_at.desc())
        )
        since = max(filter(None, [last_moving, trip.started_at]))
        now = utcnow()
        stopped_min = (now - since).total_seconds() / 60 * time_scale

        # If locations inside the low-speed window progressed noticeably (>80m), treat as Dhaka crawl rather than halted.
        window_pts = db.execute(
            select(TripLocation.lat, TripLocation.lng)
            .where(TripLocation.trip_id == trip.id, TripLocation.recorded_at >= since)
            .order_by(TripLocation.recorded_at.asc())
        ).all()
        if window_pts:
            anchor = (float(window_pts[0][0]), float(window_pts[0][1]))
            if haversine_km(anchor, p) >= GRIDLOCK_CRAWL_KM:
                return None

        threshold_min = anomaly_detector.long_stop_threshold_min(now, raining=is_raining(db))
        if stopped_min >= threshold_min:
            stop_score = round(stopped_min / threshold_min, 3)
            return _create(
                db,
                trip,
                "long_stop",
                stop_score,
                {**base, "stop_minutes": round(stopped_min, 1), "threshold_minutes": threshold_min},
            )
    return None


def _create(db: Session, trip: Trip, alert_type: str, score: float, details: dict) -> SafetyAlert:
    alert = SafetyAlert(trip_id=trip.id, alert_type=alert_type, anomaly_score=score, details_json=json.dumps(details))
    db.add(alert)
    db.flush()
    notify = None
    if alert_type == "sos":
        notify = ("Passenger SOS", f"Emergency on a {trip.vehicle_type_requested} trip from {trip.pickup_address}.")
    elif alert_type == "rider_sos":
        notify = ("Rider SOS", f"Rider emergency on a {trip.vehicle_type_requested} trip from {trip.pickup_address}.")
    elif alert_type == "traffic_stop_checkin":
        notify = ("Traffic Stop Check-in", f"Rider checked in at a traffic stop ({trip.pickup_address}).")
    emit(db, ADMINS, "alert.new", notify=notify, alert_id=alert.id, alert_type=alert_type)
    emit(db, trip.user_id, "trip.updated", trip_id=trip.id, status=trip.status)
    if trip.rider:
        emit(db, trip.rider.profile_id, "trip.updated", trip_id=trip.id, status=trip.status)
    return alert


def raise_sos(db: Session, trip: Trip, note: str) -> SafetyAlert:
    """Passenger emergency button. One open SOS per trip; pressing again returns the same alert."""
    existing = db.scalar(select(SafetyAlert).where(SafetyAlert.trip_id == trip.id, SafetyAlert.alert_type == "sos", SafetyAlert.status == "open"))
    if existing:
        return existing
    p = (trip.rider.current_lat, trip.rider.current_lng) if trip.rider and trip.rider.current_lat is not None else (trip.pickup_lat, trip.pickup_lng)
    details = {
        "vehicle_type": trip.vehicle_type_requested,
        "progress_pct": _progress_pct(trip, p) if trip.status == "ongoing" else 0,
        "lat": round(p[0], 5),
        "lng": round(p[1], 5),
        "trip_status": trip.status,
        "note": note.strip(),
    }
    # Highest priority: score well above the detector's alert threshold.
    return _create(db, trip, "sos", 10.0, details)


def raise_rider_safety(
    db: Session,
    trip: Trip,
    kind: str,
    note: str,
    lat: float | None = None,
    lng: float | None = None,
) -> SafetyAlert:
    """Rider emergency SOS or traffic-stop check-in. One open alert per kind per trip."""
    existing = db.scalar(
        select(SafetyAlert).where(SafetyAlert.trip_id == trip.id, SafetyAlert.alert_type == kind, SafetyAlert.status == "open")
    )
    if existing:
        return existing
    if lat is not None and lng is not None:
        p = (lat, lng)
    elif trip.rider and trip.rider.current_lat is not None and trip.rider.current_lng is not None:
        p = (trip.rider.current_lat, trip.rider.current_lng)
    else:
        p = (trip.pickup_lat, trip.pickup_lng)
    details = {
        "vehicle_type": trip.vehicle_type_requested,
        "progress_pct": _progress_pct(trip, p) if trip.status == "ongoing" else 0,
        "lat": round(p[0], 5),
        "lng": round(p[1], 5),
        "trip_status": trip.status,
        "note": note.strip(),
        "reported_by": "rider",
        "reported_at": utcnow().isoformat(),
    }
    score = 10.0 if kind == "rider_sos" else 7.0
    return _create(db, trip, kind, score, details)


def file_report(db: Session, trip: Trip, category: str, note: str) -> SafetyAlert:
    details = {"vehicle_type": trip.vehicle_type_requested, "category": category, "note": note.strip(), "trip_status": trip.status}
    return _create(db, trip, "report", 0.0, details)


def ensure_summary(db: Session, alert: SafetyAlert) -> str:
    if not alert.summary:
        info = {"alert_type": alert.alert_type, "anomaly_score": alert.anomaly_score, **alert.details}
        if alert.alert_type in {"route_deviation", "long_stop"}:
            info["severity"] = anomaly_severity(alert.anomaly_score)
        alert.summary = summarize_alert(info)
        db.commit()
    return alert.summary
