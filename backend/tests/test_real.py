import threading
from datetime import timedelta

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.db import SessionLocal, utcnow
from app.models import Profile, Rider, SafetyAlert, Trip
from app.realtime import hub
from app.services.documents import placeholder_png

GULSHAN = {"lat": 23.7810, "lng": 90.4150}
DHANMONDI = {"lat": 23.7465, "lng": 90.3745}


def _only_demo_rider_online():
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()


def _receive(ws, timeout: float = 5.0) -> dict:
    """ws.receive_json with a timeout, so a missing event fails the test instead of hanging it."""
    box: dict = {}
    t = threading.Thread(target=lambda: box.setdefault("msg", ws.receive_json()), daemon=True)
    t.start()
    t.join(timeout)
    assert "msg" in box, "no websocket message within timeout"
    return box["msg"]


@pytest.fixture
def captured(monkeypatch):
    """Record what would be published, without needing open sockets."""
    events: list[tuple[list, dict]] = []
    original = hub.publish

    def spy(audience, message, coalesce=None, interval=2.0):
        events.append((list(audience), message))
        original(audience, message, coalesce=coalesce, interval=interval)

    monkeypatch.setattr(hub, "publish", spy)
    return events


def _token(h: dict) -> str:
    return h["Authorization"].split(" ", 1)[1]


def test_websocket_requires_auth(client):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "token": "not-a-token"})
        with pytest.raises(Exception):
            ws.receive_json()


def test_offer_is_pushed_to_rider_socket(client, user_h, rider_h):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "token": _token(rider_h)})
        assert _receive(ws)["type"] == "ready"
        ws.send_text("ping")
        assert _receive(ws)["type"] == "pong"

        trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
        msg = _receive(ws)
        assert msg["type"] == "offer.new" and msg["trip_id"] == trip["id"]
        assert msg["notify"]["title"] == "New trip request"
    client.post(f"/api/trips/{trip['id']}/cancel", headers=user_h)


def test_events_follow_the_trip_and_wait_for_commit(client, user_h, rider_h, captured):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h)

    with SessionLocal() as db:
        passenger = db.scalar(select(Profile).where(Profile.email == "user@ride.local"))
        rider_profile = db.scalar(select(Profile).where(Profile.email == "rider@ride.local"))
    types_for = lambda pid: [m["type"] for aud, m in captured if pid in aud]  # noqa: E731
    assert "offer.new" in types_for(rider_profile.id)
    accepted = [m for aud, m in captured if passenger.id in aud and m.get("status") == "accepted"]
    assert accepted and accepted[0]["notify"]["title"] == "Rider on the way"

    # Arrival: a GPS fix within the arrival radius of the pickup notifies the passenger once.
    captured.clear()
    client.post("/api/rider/location", headers=rider_h, json={**GULSHAN, "accuracy_m": 10})
    arrived = [m for aud, m in captured if passenger.id in aud and m.get("notify", {}).get("title") == "Your rider has arrived"]
    assert len(arrived) == 1
    assert client.get(f"/api/trips/{trip['id']}", headers=user_h).json()["arrived_at"]

    # A rolled-back transaction sends nothing.
    captured.clear()
    with SessionLocal() as db:
        from app.realtime import emit

        emit(db, passenger.id, "trip.updated", trip_id="x")
        db.rollback()
    assert captured == []

    client.post(f"/api/rider/trips/{trip['id']}/cancel", headers=rider_h)


def test_inaccurate_gps_does_not_raise_alerts(client, user_h, rider_h):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h)
    client.post(f"/api/rider/trips/{trip['id']}/start", headers=rider_h)
    # 3 km off route, but the fix claims 500 m accuracy: stored, not alerted.
    client.post("/api/rider/location", headers=rider_h, json={"lat": 23.80, "lng": 90.36, "speed_kmh": 20, "accuracy_m": 500})
    with SessionLocal() as db:
        assert db.scalar(select(SafetyAlert.id).where(SafetyAlert.trip_id == trip["id"])) is None
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25})
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    done = client.post(f"/api/rider/trips/{trip['id']}/complete", headers=rider_h).json()
    assert done["payment"]["status"] == "pending"
    assert done["passenger_phone"] is None  # only shared while the trip is in progress


def test_stale_rider_gets_no_offers(client, user_h, rider_h):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(False)).values(last_seen=utcnow() - timedelta(minutes=10)))
        db.commit()
    resp = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"})
    assert resp.status_code == 409
    # A fresh GPS fix makes the rider available again.
    client.post("/api/rider/location", headers=rider_h, json={"lat": 23.7815, "lng": 90.4140})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"})
    assert trip.status_code == 201
    client.post(f"/api/trips/{trip.json()['id']}/cancel", headers=user_h)


def test_document_upload_review_and_access(client, admin_h, rider_h):
    reg = client.post(
        "/api/auth/register",
        json={
            "full_name": "Doc Rider", "email": "doc.rider@example.com", "phone": "+8801733333333", "password": "secret123",
            "role": "rider", "otp": "000000", "license_no": "DK-0450077C00001", "vehicle_type": "bike", "plate_no": "DHAKA METRO-HA 11-2222", "vehicle_model": "Yamaha FZ",
        },
    ).json()
    h = {"Authorization": f"Bearer {reg['token']}"}
    overview = client.get("/api/rider/documents", headers=h).json()
    # Documents are optional, so nothing is missing even before the first upload.
    assert overview["ready"] and overview["missing"] == [] and len(overview["required"]) == 4

    png = placeholder_png("licence")
    bad = client.post("/api/rider/documents", headers=h, data={"doc_type": "license"}, files={"file": ("fake.png", b"not an image", "image/png")})
    assert bad.status_code == 422
    wrong_type = client.post("/api/rider/documents", headers=h, data={"doc_type": "license"}, files={"file": ("x.txt", b"hello", "text/plain")})
    assert wrong_type.status_code == 422

    ids = {}
    for doc_type in ("license", "insurance", "registration", "photo"):
        r = client.post("/api/rider/documents", headers=h, data={"doc_type": doc_type}, files={"file": (f"{doc_type}.png", png, "image/png")})
        assert r.status_code == 201, r.text
        ids[doc_type] = r.json()["id"]

    assert client.get(f"/api/documents/{ids['license']}/file", headers=h).content == png  # owner
    assert client.get(f"/api/documents/{ids['license']}/file", headers=admin_h).status_code == 200  # admin
    assert client.get(f"/api/documents/{ids['license']}/file", headers=rider_h).status_code == 404  # another rider

    assert client.post(f"/api/admin/documents/{ids['photo']}/review", headers=admin_h, json={"status": "rejected"}).status_code == 422
    client.post(f"/api/admin/documents/{ids['photo']}/review", headers=admin_h, json={"status": "rejected", "note": "Face not visible"})
    after = client.get("/api/rider/documents", headers=h).json()
    photo = next(d for d in after["required"] if d["doc_type"] == "photo")["document"]
    assert photo["status"] == "rejected" and photo["review_note"] == "Face not visible"

    # Re-upload replaces the rejected version.
    new = client.post("/api/rider/documents", headers=h, data={"doc_type": "photo"}, files={"file": ("p2.png", png, "image/png")}).json()
    for doc_id in (ids["license"], ids["insurance"], ids["registration"], new["id"]):
        client.post(f"/api/admin/documents/{doc_id}/review", headers=admin_h, json={"status": "approved"})
    assert client.get("/api/rider/me", headers=h).json()["documents_ready"] is True

    # Renewing an already-approved document replaces it cleanly and sets avatar when requested.
    renewed = client.post(
        "/api/rider/documents",
        headers=h,
        data={"doc_type": "photo", "use_as_profile_photo": "true"},
        files={"file": ("p3.png", png, "image/png")},
    )
    assert renewed.status_code == 201, renewed.text
    renewed_id = renewed.json()["id"]
    assert renewed_id != new["id"]
    assert renewed.json()["status"] == "pending"
    assert client.get("/api/rider/me", headers=h).json()["avatar_url"] == f"/api/documents/{renewed_id}/file"
    assert client.get(f"/api/documents/{new['id']}/file", headers=h).status_code == 404


def test_riders_need_no_documents_to_be_verified_or_go_online(client, admin_h):
    body = {
        "full_name": "No Docs",
        "email": "nodocs.rider@example.com",
        "phone": "+8801788888888",
        "password": "a-good-password",
        "role": "rider",
        "otp": "000000",
        "license_no": "DK-0451003C00001",
        "vehicle_type": "bike",
        "plate_no": "dhaka metro-la 77-8899",
        "vehicle_model": "Hero Splendor",
    }
    token = client.post("/api/auth/register", json=body).json()["token"]
    h = {"Authorization": f"Bearer {token}"}
    me = client.get("/api/rider/me", headers=h).json()
    assert me["documents_ready"] is True and me["missing_documents"] == []
    assert client.get("/api/rider/documents", headers=h).json()["ready"] is True
    assert client.post(f"/api/admin/riders/{me['id']}/verify", headers=admin_h).json()["status"] == "verified"


def test_settlement_reduces_commission_due(client, admin_h, rider_h):
    before = client.get("/api/rider/earnings", headers=rider_h).json()["balance"]
    assert before["commission_due"] > 0
    rider_id = client.get("/api/rider/me", headers=rider_h).json()["id"]
    resp = client.post(f"/api/admin/riders/{rider_id}/settlements", headers=admin_h, json={"amount": before["commission_due"], "note": "bKash"})
    assert resp.status_code == 201
    after = client.get("/api/rider/earnings", headers=rider_h).json()
    assert after["balance"]["commission_due"] == 0 and after["settlements"][0]["note"] == "bKash"
    overview = client.get("/api/admin/payments", headers=admin_h).json()
    assert overview["month"]["gross"] > 0 and any(b["rider_id"] == rider_id for b in overview["balances"])


def test_fare_report_disputes_pending_payment(client, user_h, rider_h):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h)
    client.post(f"/api/rider/trips/{trip['id']}/start", headers=rider_h)
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25})
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    client.post(f"/api/rider/trips/{trip['id']}/complete", headers=rider_h)
    client.post(f"/api/trips/{trip['id']}/report", headers=user_h, json={"category": "fare", "note": "Rider asked for more than the fare"})
    assert client.get(f"/api/trips/{trip['id']}", headers=user_h).json()["payment"]["status"] == "disputed"


def test_geocoding_falls_back_to_zones_when_disabled(client, user_h):
    assert client.get("/api/geo/search", headers=user_h, params={"q": "Gulshan 2"}).json() == []
    assert client.get("/api/geo/reverse", headers=user_h, params=GULSHAN).json()["label"] == "Near Gulshan"
    assert client.get("/api/geo/reverse", headers=user_h, params={"lat": 23.8545, "lng": 90.2640}).json()["label"] == "Near Savar"
    assert client.get("/api/geo/reverse", headers=user_h, params={"lat": 23.8442, "lng": 90.4930}).json()["label"] == "Near Purbachal 300ft"
    assert client.get("/api/geo/reverse", headers=user_h, params={"lat": 23.7445, "lng": 90.3360}).json()["label"] == "Near Bosila"
    assert client.get("/api/geo/search", params={"q": "Gulshan"}).status_code == 401


def test_real_mode_bootstrap(tmp_path, monkeypatch):
    from sqlalchemy import create_engine

    from app import db as dbmod
    from app import seed
    from app.config import settings
    from app.models import PricingRule, Zone
    from app.services.zones import ZONES

    engine = create_engine(f"sqlite:///{(tmp_path / 'real.db').as_posix()}")
    monkeypatch.setattr(dbmod, "engine", engine)
    dbmod.create_schema()
    with Session(engine) as db:
        monkeypatch.setattr(settings, "admin_email", None)
        assert seed.ensure_admin(db) is None  # nothing to create from
        # Simulate pre-existing DB with only the original 12 zones
        db.add_all(Zone(id=i, name=n, center_lat=lat, center_lng=lng) for i, n, lat, lng in ZONES[:12])
        db.commit()
        seed.seed_reference(db)
        monkeypatch.setattr(settings, "admin_email", "Boss@Example.com")
        monkeypatch.setattr(settings, "admin_password", "a-strong-password")
        assert seed.ensure_admin(db) == "boss@example.com"
        assert seed.ensure_admin(db) is None  # only the first time
        assert len(db.scalars(select(Zone)).all()) == len(ZONES)
        assert {r.vehicle_type: r.commission_pct for r in db.scalars(select(PricingRule))} == {"bike": 15, "cng": 12, "car": 18}
        assert db.scalar(select(Profile).where(Profile.email == "user@ride.local")) is None  # no demo accounts
        assert db.scalar(select(Trip.id)) is None


def test_pending_payment_survives_reload(client, user_h, rider_h):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h)
    client.post(f"/api/rider/trips/{trip['id']}/start", headers=rider_h)
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25})
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    client.post(f"/api/rider/trips/{trip['id']}/complete", headers=rider_h)
    assert client.get("/api/rider/active", headers=rider_h).json() is None
    pending = client.get("/api/rider/pending-payment", headers=rider_h).json()
    assert pending["id"] == trip["id"] and pending["payment"]["status"] == "pending"
    client.post(f"/api/rider/trips/{trip['id']}/collect", headers=rider_h)
    following = client.get("/api/rider/pending-payment", headers=rider_h).json()
    assert following is None or following["id"] != trip["id"]  # older uncollected trips may remain


def test_rider_earnings_daily_and_demand_hints(client, rider_h):
    earnings = client.get("/api/rider/earnings", headers=rider_h).json()
    assert len(earnings["daily"]) == 7
    assert earnings["daily"][0]["label"] == "Today"
    assert sum(d["trips"] for d in earnings["daily"]) >= earnings["today"]["trips"]

    from app.services.zones import ZONES

    hints = client.get("/api/rider/demand-hints", headers=rider_h, params=GULSHAN).json()
    assert hints["vehicle_type"] == "bike"
    assert len(hints["zones"]) == len(ZONES)
    assert hints["zones"][0]["expected_requests"] >= hints["zones"][-1]["expected_requests"]
    assert all(z["distance_km"] is not None for z in hints["zones"])
    assert all(z["demand_level"] in ("low", "normal", "high", "very high") for z in hints["zones"])


def _create_completed_trip(client, user_h, rider_h):
    _only_demo_rider_online()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h)
    client.post(f"/api/rider/trips/{trip['id']}/start", headers=rider_h)
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25})
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    done = client.post(f"/api/rider/trips/{trip['id']}/complete", headers=rider_h)
    assert done.status_code == 200, done.text
    return trip


def test_open_payments_includes_parties_and_dispute_resolution(client, admin_h, user_h, rider_h):
    trip = _create_completed_trip(client, user_h, rider_h)
    client.post(f"/api/trips/{trip['id']}/report", headers=user_h, json={"category": "fare", "note": "Overcharged at drop-off"})

    overview = client.get("/api/admin/payments", headers=admin_h).json()
    row = next(p for p in overview["open_payments"] if p["trip_id"] == trip["id"])
    assert row["status"] == "disputed"
    assert row["rider_name"] and row["rider_phone"]
    assert row["passenger_name"] and row["passenger_phone"]
    assert row["dispute_reason"] == "fare"
    assert row["dispute_note"] == "Overcharged at drop-off"

    # Missing note is rejected for resolve_dispute.
    assert client.post(f"/api/admin/payments/{row['id']}/resolve", headers=admin_h, json={"action": "resolve_dispute", "note": "  "}).status_code == 422

    resolved = client.post(
        f"/api/admin/payments/{row['id']}/resolve",
        headers=admin_h,
        json={"action": "resolve_dispute", "note": "Verified fare with both parties"},
    )
    assert resolved.status_code == 200
    body = resolved.json()
    assert body["status"] == "collected"
    assert body["resolution_action"] == "resolve_dispute"
    assert body["resolution_note"] == "Verified fare with both parties"
    assert body["resolved_at"] is not None

    # Already resolved payment cannot be resolved again.
    assert client.post(f"/api/admin/payments/{row['id']}/resolve", headers=admin_h).status_code == 409
    after = client.get("/api/admin/payments", headers=admin_h).json()
    assert all(p["id"] != row["id"] for p in after["open_payments"])


def test_admin_payment_adjustment_waive_and_default_settle(client, admin_h, user_h, rider_h):
    # 1. Default empty POST marks pending payment as settled.
    t1 = _create_completed_trip(client, user_h, rider_h)
    p1 = next(p for p in client.get("/api/admin/payments", headers=admin_h).json()["open_payments"] if p["trip_id"] == t1["id"])
    r1 = client.post(f"/api/admin/payments/{p1['id']}/resolve", headers=admin_h)
    assert r1.status_code == 200 and r1.json()["status"] == "collected" and r1.json()["resolution_action"] == "mark_settled"

    # 2. Apply adjustment recalculates commission and preserves original_amount.
    t2 = _create_completed_trip(client, user_h, rider_h)
    p2 = next(p for p in client.get("/api/admin/payments", headers=admin_h).json()["open_payments"] if p["trip_id"] == t2["id"])
    assert client.post(f"/api/admin/payments/{p2['id']}/resolve", headers=admin_h, json={"action": "apply_adjustment", "note": "No amount"}).status_code == 422
    r2 = client.post(
        f"/api/admin/payments/{p2['id']}/resolve",
        headers=admin_h,
        json={"action": "apply_adjustment", "adjusted_amount": 100, "note": "Agreed on 100 BDT"},
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["status"] == "collected"
    assert d2["original_amount"] == p2["amount"]
    assert d2["amount"] == 100.0
    assert d2["commission"] == round(100 * d2["commission_pct"] / 100)
    assert d2["rider_earning"] == 100.0 - d2["commission"]

    # 3. Waive balance sets status=waived and zeroes commission/rider_earning.
    t3 = _create_completed_trip(client, user_h, rider_h)
    p3 = next(p for p in client.get("/api/admin/payments", headers=admin_h).json()["open_payments"] if p["trip_id"] == t3["id"])
    r3 = client.post(
        f"/api/admin/payments/{p3['id']}/resolve",
        headers=admin_h,
        json={"action": "waive_balance", "note": "Passenger could not pay"},
    )
    assert r3.status_code == 200
    d3 = r3.json()
    assert d3["status"] == "waived"
    assert d3["commission"] == 0.0
    assert d3["rider_earning"] == 0.0
    assert d3["resolution_note"] == "Passenger could not pay"


def test_bd_compliance_documents_expiry_and_fitness_applicability(client, rider_h, user_h):
    """BRTA compliance documents track expiry states and motorcycle fitness exemption."""
    # Bike rider: fitness certificate is marked not required for motorcycles
    init = client.get("/api/rider/documents", headers=rider_h)
    assert init.status_code == 200
    comp = {slot["doc_type"]: slot for slot in init.json()["compliance"]}
    assert set(comp.keys()) == {"nid", "tax_token", "fitness_certificate", "enlistment_certificate"}
    assert comp["fitness_certificate"]["applicable"] is False
    assert comp["fitness_certificate"]["applicable_note"] == "Not required for motorcycles"
    assert comp["tax_token"]["supports_expiry"] is True
    assert comp["nid"]["supports_expiry"] is False

    png = placeholder_png("compliance")
    today = utcnow().date()
    expired_date = (today - timedelta(days=5)).isoformat()
    soon_date = (today + timedelta(days=12)).isoformat()
    valid_date = (today + timedelta(days=120)).isoformat()

    # Invalid date rejected with 422
    bad_date = client.post(
        "/api/rider/documents",
        headers=rider_h,
        data={"doc_type": "tax_token", "expires_at": "not-a-date"},
        files={"file": ("tax.png", png, "image/png")},
    )
    assert bad_date.status_code == 422

    # Expired, expiring_soon, valid uploads + non-expiring NID
    r_exp = client.post(
        "/api/rider/documents",
        headers=rider_h,
        data={"doc_type": "tax_token", "expires_at": expired_date},
        files={"file": ("tax.png", png, "image/png")},
    )
    assert r_exp.status_code == 201 and r_exp.json()["expiry_status"] == "expired"

    r_soon = client.post(
        "/api/rider/documents",
        headers=rider_h,
        data={"doc_type": "enlistment_certificate", "expires_at": soon_date},
        files={"file": ("enl.png", png, "image/png")},
    )
    assert r_soon.status_code == 201 and r_soon.json()["expiry_status"] == "expiring_soon"

    r_valid = client.post(
        "/api/rider/documents",
        headers=rider_h,
        data={"doc_type": "license", "expires_at": valid_date},
        files={"file": ("dl.png", png, "image/png")},
    )
    assert r_valid.status_code == 201 and r_valid.json()["expiry_status"] == "valid"

    r_nid = client.post(
        "/api/rider/documents",
        headers=rider_h,
        data={"doc_type": "nid"},
        files={"file": ("nid.png", png, "image/png")},
    )
    assert r_nid.status_code == 201 and r_nid.json()["expiry_status"] is None

    after = client.get("/api/rider/documents", headers=rider_h).json()
    assert after["expired_count"] >= 1
    assert after["expiring_soon_count"] >= 1

    # Passenger cannot access rider compliance upload/listing endpoints
    assert client.get("/api/rider/documents", headers=user_h).status_code == 403

    # Car onboarding rider: fitness_certificate is applicable
    car_reg = client.post(
        "/api/auth/register",
        json={
            "full_name": "Car Compliance Rider",
            "email": "car-compliance@example.com",
            "phone": "01798765432",
            "password": "password123",
            "role": "rider",
            "otp": "000000",
        },
    )
    assert car_reg.status_code == 201
    car_h = {"Authorization": f"Bearer {car_reg.json()['token']}"}
    v_res = client.post(
        "/api/rider/onboarding/vehicle",
        headers=car_h,
        json={
            "vehicle_type": "car",
            "model": "Toyota Premio",
            "plate_no": "DHAKA METRO-GA 15-4321",
            "color": "Silver",
            "registration_no": "REG-CAR-99",
            "license_no": " dk 0451278 c00012 ",
        },
    )
    assert v_res.status_code == 200 and v_res.json()["license_no"] == "DK-0451278C00012"
    car_docs = client.get("/api/rider/documents", headers=car_h).json()
    car_comp = {slot["doc_type"]: slot for slot in car_docs["compliance"]}
    assert car_comp["fitness_certificate"]["applicable"] is True
    assert car_comp["fitness_certificate"]["applicable_note"] is None


def test_bd_phone_and_smart_card_dl_validation(client):
    """Reject non-BD mobile prefixes and malformed BRTA Driving Licence formats."""
    bad_phones = ["+8801112345678", "+14155551234", "1234567"]
    for idx, phone in enumerate(bad_phones):
        res = client.post(
            "/api/auth/register",
            json={
                "full_name": f"Bad Phone {idx}",
                "email": f"badphone-{idx}@example.com",
                "phone": phone,
                "password": "password123",
                "role": "user",
                "otp": "000000",
            },
        )
        assert res.status_code == 422

    # Invalid DL rejected
    bad_dl = client.post(
        "/api/auth/register",
        json={
            "full_name": "Bad DL Rider",
            "email": "baddl@example.com",
            "phone": "01898765432",
            "password": "password123",
            "role": "rider",
            "otp": "000000",
            "license_no": "BAD-1",
            "vehicle_type": "bike",
            "plate_no": "DHAKA METRO-HA 14-1234",
            "vehicle_model": "Yamaha FZ",
        },
    )
    assert bad_dl.status_code == 422

    # Valid Bangla digits in phone + BRTA Smart Card DL normalize cleanly
    ok = client.post(
        "/api/auth/register",
        json={
            "full_name": "Bangla Digit Rider",
            "email": "bd-digits@example.com",
            "phone": "০১৯৯৮৭৬৫৪৩২",
            "password": "password123",
            "role": "rider",
            "otp": "000000",
            "license_no": "DK-০৪৫১২৭৮C০০০১২",
            "vehicle_type": "bike",
            "plate_no": "DHAKA METRO-HA 14-5678",
            "vehicle_model": "Suzuki Gixxer",
        },
    )
    assert ok.status_code == 201
    me = client.get("/api/rider/me", headers={"Authorization": f"Bearer {ok.json()['token']}"})
    assert me.status_code == 200
    assert me.json()["phone"] == "+8801998765432"
    assert me.json()["license_no"] == "DK-0451278C00012"
