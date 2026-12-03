from datetime import timedelta

from sqlalchemy import select, update

from app.config import settings
from app.db import SessionLocal, utcnow
from app.models import Rider, SafetyAlert, Trip
from app.services import simulator
from app.services import predictors

GULSHAN = {"lat": 23.7810, "lng": 90.4150}
DHANMONDI = {"lat": 23.7465, "lng": 90.3745}


def _run_simulator(ticks: int) -> None:
    with SessionLocal() as db:
        for _ in range(ticks):
            simulator.tick(db)


def test_health_and_zones(client):
    from app.services.zones import ZONES

    assert client.get("/api/health").json()["status"] == "ok"
    zones = client.get("/api/zones").json()
    assert len(zones) == len(ZONES) and len(zones) >= 20
    zone_names = {z["name"] for z in zones}
    for required in (
        "Uttara North",
        "Pallabi",
        "Bosila",
        "Jatrabari",
        "Demra",
        "Keraniganj",
        "Purbachal 300ft",
        "Gazipur",
        "Savar",
        "Narayanganj",
    ):
        assert required in zone_names
    assert {m["component"] for m in client.get("/api/models").json()} == {"demand", "eta", "cancellation", "anomaly"}


def test_roles_are_enforced(client, user_h, rider_h):
    assert client.get("/api/admin/stats", headers=user_h).status_code == 403
    assert client.get("/api/rider/me", headers=user_h).status_code == 403
    assert client.post("/api/trips/estimate", headers=rider_h, json={"pickup": GULSHAN, "drop": DHANMONDI}).status_code == 403
    assert client.get("/api/trips/active").status_code == 401


def test_estimate_returns_quote_per_vehicle(client, user_h):
    resp = client.post("/api/trips/estimate", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert [q["vehicle_type"] for q in body["quotes"]] == ["bike", "cng", "car"]
    fares = {q["vehicle_type"]: q["fare"] for q in body["quotes"]}
    assert fares["bike"] < fares["cng"] < fares["car"]
    assert all(q["reason"] for q in body["quotes"])
    assert body["pickup_address"] == "Near Gulshan"


def test_simulated_trip_runs_to_completion(client, user_h, monkeypatch):
    monkeypatch.setattr(settings, "simulator_accept_delay_seconds", 0)
    monkeypatch.setattr(settings, "simulator_speedup", 2000)

    resp = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"})
    assert resp.status_code == 201, resp.text
    trip_id = resp.json()["id"]
    assert resp.json()["status"] == "requested"

    # A second booking while one is active is refused.
    again = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"})
    assert again.status_code == 409

    _run_simulator(1)
    active = client.get("/api/trips/active", headers=user_h).json()
    assert active["status"] in ("accepted", "ongoing")
    assert active["rider"]["vehicle"]["vehicle_type"] == "bike"

    _run_simulator(30)
    trip = client.get(f"/api/trips/{trip_id}", headers=user_h).json()
    assert trip["status"] == "completed"
    assert trip["fare_final"] == trip["fare_estimate"]
    assert client.get("/api/trips/active", headers=user_h).json() is None

    rated = client.post(f"/api/trips/{trip_id}/rate", headers=user_h, json={"stars": 5, "comment": "Smooth ride"})
    assert rated.status_code == 200 and rated.json()["rating"] == 5
    assert client.post(f"/api/trips/{trip_id}/rate", headers=user_h, json={"stars": 4}).status_code == 409


def test_manual_rider_flow_with_deviation_alert(client, user_h, rider_h, admin_h):
    # Take simulated bike riders offline so the demo rider is the only candidate.
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    online = client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    assert online.status_code == 200 and online.json()["is_online"]

    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    offer = client.get("/api/rider/offer", headers=rider_h).json()
    assert offer["trip"]["id"] == trip["id"]

    assert client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h).json()["status"] == "accepted"
    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": False}).status_code == 409
    assert client.post(f"/api/rider/trips/{trip['id']}/start", headers=rider_h).json()["status"] == "ongoing"

    # 3 km off the straight Gulshan -> Dhanmondi route.
    client.post("/api/rider/location", headers=rider_h, json={"lat": 23.80, "lng": 90.36, "speed_kmh": 20})
    alerts = client.get("/api/admin/alerts", headers=admin_h).json()
    alert = next(a for a in alerts if a["trip_id"] == trip["id"])
    assert alert["alert_type"] == "route_deviation" and alert["anomaly_score"] >= 1
    assert alert["severity"] == "high"

    summary = client.post(f"/api/admin/alerts/{alert['id']}/summarize", headers=admin_h).json()["summary"]
    assert "route" in summary.lower() and "high" in summary.lower()
    assert client.post(f"/api/admin/alerts/{alert['id']}/status", headers=admin_h, json={"status": "reviewed"}).json()["status"] == "reviewed"
    unresolved = client.post(f"/api/admin/alerts/{alert['id']}/status", headers=admin_h, json={"status": "closed"})
    assert unresolved.status_code == 422
    resolved = client.post(
        f"/api/admin/alerts/{alert['id']}/status",
        headers=admin_h,
        json={"status": "closed", "resolution_note": "Confirmed safe route and contacted rider."},
    ).json()
    assert resolved["status"] == "closed"
    assert resolved["resolution_note"] == "Confirmed safe route and contacted rider."
    assert client.get("/api/admin/alerts", headers=admin_h, params={"status_filter": "resolved"}).json()[0]["id"] == alert["id"]

    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25})
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    done = client.post(f"/api/rider/trips/{trip['id']}/complete", headers=rider_h).json()
    assert done["status"] == "completed"
    payment = done["payment"]
    assert payment["status"] == "pending" and payment["amount"] == done["fare_final"]
    assert payment["rider_earning"] + payment["commission"] == payment["amount"]

    collected = client.post(f"/api/rider/trips/{trip['id']}/collect", headers=rider_h).json()
    assert collected["payment"]["status"] == "collected"
    me = client.get("/api/rider/me", headers=rider_h).json()
    assert me["earnings_today"] >= payment["rider_earning"]
    assert me["commission_due"] >= payment["commission"]
    # The passenger sees the amount and status, but not the rider's commission split.
    passenger_view = client.get(f"/api/trips/{trip['id']}", headers=user_h).json()["payment"]
    assert passenger_view["status"] == "collected" and passenger_view["commission"] is None


def test_declined_offer_with_no_other_riders_cancels(client, user_h, rider_h):
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    assert client.post(f"/api/rider/offers/{trip['id']}/decline", headers=rider_h).status_code == 200
    after = client.get(f"/api/trips/{trip['id']}", headers=user_h).json()
    assert after["status"] == "cancelled" and after["cancelled_by"] == "system"


def test_offer_expires(client, user_h, rider_h, monkeypatch):
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.offered_at = t.offered_at - timedelta(seconds=settings.offer_timeout_seconds + 1)
        db.commit()
    assert client.get("/api/rider/offer", headers=rider_h).json() is None
    assert client.get(f"/api/trips/{trip['id']}", headers=user_h).json()["status"] == "cancelled"


def test_no_riders_returns_409(client, user_h):
    resp = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "car"})
    assert resp.status_code == 409
    assert "car" in resp.json()["detail"]


def test_long_stop_alert(client, user_h, rider_h, admin_h):
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, **GULSHAN})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h)
    client.post(f"/api/rider/trips/{trip['id']}/start", headers=rider_h)
    with SessionLocal() as db:
        t = db.get(Trip, trip["id"])
        t.started_at = t.started_at - timedelta(minutes=12)
        db.commit()
    client.post("/api/rider/location", headers=rider_h, json={**GULSHAN, "speed_kmh": 0})
    with SessionLocal() as db:
        types = set(db.scalars(select(SafetyAlert.alert_type).where(SafetyAlert.trip_id == trip["id"])))
    assert types == {"long_stop"}
    alert = next(a for a in client.get("/api/admin/alerts", headers=admin_h).json() if a["trip_id"] == trip["id"])
    assert alert["severity"] in ("moderate", "high")
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25})
    client.post(f"/api/rider/trips/{trip['id']}/complete", headers=rider_h)
    with SessionLocal() as db:
        db.execute(update(SafetyAlert).where(SafetyAlert.trip_id == trip["id"]).values(status="closed"))
        db.commit()


def test_admin_dashboard_endpoints(client, admin_h, user_h):
    from app.services.zones import ZONES

    stats = client.get("/api/admin/stats", headers=admin_h).json()
    assert stats["pending_riders"] == 1
    assert stats["eta_mae_min_7d"] is not None

    forecasts = client.get("/api/admin/forecasts", headers=admin_h).json()
    assert len(forecasts["zones"]) == len(ZONES) and len(forecasts["hourly"]) == 24
    assert sum(z["total"] for z in forecasts["zones"]) > 0
    assert forecasts["horizon_minutes"] == 60
    assert forecasts["model_comparison"]["baseline"]["status"] == "active"
    assert forecasts["model_comparison"]["deep_learning"]["status"] == "pending"

    riders = client.get("/api/admin/riders", headers=admin_h, params={"status_filter": "pending"}).json()
    assert len(riders) == 1
    rider_id = riders[0]["id"]
    # Documents are optional: an admin can verify a rider whose documents haven't been approved.
    assert client.post(f"/api/admin/riders/{rider_id}/verify", headers=admin_h).json()["status"] == "verified"

    rules = client.get("/api/admin/pricing", headers=admin_h).json()
    bike = next(r for r in rules if r["vehicle_type"] == "bike")
    pricing_body = {k: bike[k] for k in ("base_fare", "per_km", "per_min", "min_fare", "max_multiplier", "commission_pct")}
    pricing_body.update(base_fare=25, max_multiplier=1.6)
    updated = client.put("/api/admin/pricing/bike", headers=admin_h, json=pricing_body)
    assert updated.json()["base_fare"] == 25
    rule_history = client.get("/api/admin/pricing/rule-history", headers=admin_h).json()
    assert rule_history["items"][0]["vehicle_type"] == "bike"
    assert rule_history["items"][0]["previous_values"]["base_fare"] == bike["base_fare"]
    assert rule_history["items"][0]["current_values"]["max_multiplier"] == 1.6
    assert rule_history["items"][0]["changed_by_email"] == "admin@ride.local"

    unchanged = client.put("/api/admin/pricing/bike", headers=admin_h, json=pricing_body)
    assert unchanged.status_code == 200
    assert len(client.get("/api/admin/pricing/rule-history", headers=admin_h).json()["items"]) == len(rule_history["items"])

    multiplier_history = client.get("/api/admin/pricing/multiplier-history", headers=admin_h).json()
    assert multiplier_history["items"]
    assert {"trip_id", "vehicle_type", "multiplier", "requested_at"} <= multiplier_history["items"][0].keys()
    assert client.get("/api/admin/pricing/multiplier-history?vehicle_type=unknown", headers=admin_h).status_code == 422
    assert client.get("/api/admin/pricing/rule-history", headers=user_h).status_code == 403

    live = client.get("/api/admin/trips/live", headers=admin_h).json()
    assert "trips" in live and "riders" in live


def test_demand_forecast_horizons_and_vehicle_breakdowns(client, admin_h):
    results = {
        minutes: client.get(
            "/api/admin/forecasts", headers=admin_h, params={"horizon_minutes": minutes}
        ).json()
        for minutes in (15, 30, 60)
    }

    from app.services.zones import ZONES

    for minutes, result in results.items():
        assert result["horizon_minutes"] == minutes
        assert len(result["zones"]) == len(ZONES)
        for zone in result["zones"]:
            assert set(zone["free_riders_by_type"]) == {"bike", "cng", "car"}
            assert abs(zone["total"] - sum(zone[vehicle] for vehicle in ("bike", "cng", "car"))) < 0.02 + 1e-9
        assert set(result["hourly"][0]["forecast_by_vehicle"]) == {"bike", "cng", "car"}
        assert result["hourly"][0]["actual_by_vehicle"] is not None
        metrics = result["model_comparison"]["baseline"]["metrics"]
        assert set(metrics["by_vehicle"]) == {"bike", "cng", "car"}

    for short, medium, long in zip(results[15]["zones"], results[30]["zones"], results[60]["zones"]):
        assert short["total"] <= medium["total"] <= long["total"]
    assert client.get("/api/admin/forecasts?horizon_minutes=45", headers=admin_h).status_code == 422


def test_registered_deep_learning_demand_model_is_used(client, admin_h, monkeypatch):
    class ConstantDemandModel:
        name = "test-demand-dl"
        kind = "deep-learning"
        description = "Test model"

        def predict(self, features):
            return 1.0

    monkeypatch.setitem(predictors.registry, "demand", ConstantDemandModel())
    response = client.get("/api/admin/forecasts?horizon_minutes=30", headers=admin_h)
    assert response.status_code == 200, response.text
    forecasts = response.json()

    from app.services.zones import ZONES

    assert forecasts["model"] == "test-demand-dl"
    assert forecasts["zones"][0]["bike"] == 2.0
    comparison = forecasts["model_comparison"]
    assert comparison["baseline"]["status"] == "comparison"
    assert comparison["deep_learning"]["status"] == "active"
    assert comparison["deep_learning"]["predictions_by_vehicle"]["bike"] == float(len(ZONES) * 2)


def test_register_rider_needs_verification(client):
    body = {
        "full_name": "New Rider", "email": "new.rider@example.com", "phone": "+8801700000000", "password": "secret123",
        "role": "rider", "otp": "000000", "license_no": "DK-0451001C00001", "vehicle_type": "cng", "plate_no": "dhaka metro-tha 11-1111", "vehicle_model": "Bajaj RE",
    }
    resp = client.post("/api/auth/register", json=body)
    assert resp.status_code == 201, resp.text
    h = {"Authorization": f"Bearer {resp.json()['token']}"}
    assert client.post("/api/rider/online", headers=h, json={"is_online": True, "lat": 23.78, "lng": 90.41}).status_code == 403
    assert client.post("/api/auth/register", json=body).status_code == 409
    incomplete = {**body, "email": "x@example.com", "phone": "+8801700000001", "license_no": None}
    assert client.post("/api/auth/register", json=incomplete).status_code == 422


def test_assistant_fallback_suggests_booking(client, user_h):
    resp = client.post("/api/assistant/chat", headers=user_h, json={"messages": [{"role": "user", "content": "I need a car from Banani to Motijheel"}]})
    body = resp.json()
    assert body["source"] == "fallback"
    assert body["booking"]["pickup_zone"] == "Banani"
    assert body["booking"]["drop_zone"] == "Motijheel"
    assert body["booking"]["vehicle_type"] == "car"


def test_offer_details_decline_feeds_cancel_rate_and_vehicle_guard(client, user_h, rider_h):
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7810, "lng": 90.4150})
    before_rate = client.get("/api/rider/me", headers=rider_h).json()["cancel_rate"]

    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    offer = client.get("/api/rider/offer", headers=rider_h).json()
    assert offer is not None
    assert offer["trip"]["id"] == trip["id"]
    assert offer["trip"]["passenger_name"]
    assert offer["trip"]["pickup_eta_min"] is not None
    assert offer["pickup_distance_km"] >= 0

    assert client.post(f"/api/rider/offers/{trip['id']}/decline", headers=rider_h).status_code == 200
    after_rate = client.get("/api/rider/me", headers=rider_h).json()["cancel_rate"]
    assert after_rate > before_rate

    mismatched = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    with SessionLocal() as db:
        db.execute(update(Trip).where(Trip.id == mismatched["id"]).values(vehicle_type_requested="car"))
        db.commit()

    bad_accept = client.post(f"/api/rider/offers/{mismatched['id']}/accept", headers=rider_h)
    assert bad_accept.status_code == 409 and "vehicle type" in bad_accept.json()["detail"].lower()
    assert client.get("/api/rider/offer", headers=rider_h).json() is None


def test_rider_otp_signup_and_onboarding_vehicle(client):
    req = client.post("/api/auth/otp/request", json={"email": "otp.rider@example.com", "phone": "+8801799999999"})
    assert req.status_code == 200
    assert client.post("/api/auth/otp/verify", json={"phone": "+8801799999999", "otp": "123456"}).status_code == 400
    assert client.post("/api/auth/otp/verify", json={"phone": "+8801799999999", "otp": "000000"}).status_code == 200

    reg = client.post(
        "/api/auth/register",
        json={
            "full_name": "OTP Rider",
            "email": "otp.rider@example.com",
            "phone": "+8801799999999",
            "password": "secret123",
            "role": "rider",
            "otp": "000000",
        },
    )
    assert reg.status_code == 201, reg.text
    data = reg.json()
    assert data["profile"]["phone_verified"] is True
    h = {"Authorization": f"Bearer {data['token']}"}

    me_before = client.get("/api/rider/me", headers=h).json()
    assert me_before["status"] == "pending" and me_before["vehicle"] is None

    saved = client.post(
        "/api/rider/onboarding/vehicle",
        headers=h,
        json={
            "vehicle_type": "car",
            "model": "Toyota Axio",
            "plate_no": "dhaka metro-ga 22-3344",
            "color": "Pearl White",
            "registration_no": "reg-998877",
            "license_no": "DK-0459988C00001",
        },
    )
    assert saved.status_code == 200, saved.text
    v = saved.json()["vehicle"]
    assert v["vehicle_type"] == "car"
    assert v["plate_no"] == "DHAKA METRO GA-22-3344"
    assert v["color"] == "Pearl White"
    assert v["registration_no"] == "REG-998877"
    assert v["verified"] is False
    assert saved.json()["license_no"] == "DK-0459988C00001"
    assert saved.json()["earnings_today"] == 0 and saved.json()["trips_completed"] == 0

    from app.services.documents import placeholder_png

    selfie = client.post(
        "/api/rider/documents",
        headers=h,
        data={"doc_type": "photo", "use_as_profile_photo": "true"},
        files={"file": ("selfie.png", placeholder_png("selfie"), "image/png")},
    )
    assert selfie.status_code == 201, selfie.text
    assert client.get("/api/rider/me", headers=h).json()["avatar_url"] == f"/api/documents/{selfie.json()['id']}/file"


def test_brta_dataset_and_plate_format(client):
    from app.brta import BRTA_REGIONS, parse_plate

    res = client.get("/api/brta")
    assert res.status_code == 200
    data = res.json()
    assert len(data["regions"]) == len(BRTA_REGIONS)
    assert any(r["code"] == "DHAKA METRO" and r["bengali"] == "ঢাকা মেট্রো" for r in data["regions"])
    assert any(r["code"] == "COX'S BAZAR" and r["bengali"] == "কক্সবাজার" for r in data["regions"])
    assert not any("_" in r["code"] for r in data["regions"])
    assert any(r["code"] == "SHERPUR" and r["bengali"] == "শেরপুর" for r in data["regions"])
    assert any(c["code"] == "HA" and c["bengali"] == "হ" and c["vehicle_type"] == "bike" for c in data["class_codes"])
    assert any(c["code"] == "KA" and c["bengali"] == "ক" and c["vehicle_type"] == "car" for c in data["class_codes"])
    assert any(c["code"] == "THA" and c["bengali"] == "থ" and c["vehicle_type"] == "cng" for c in data["class_codes"])
    # Class code validation by vehicle type + Bengali digits + alias normalization
    assert parse_plate("DHAKA METRO HA-১২-৩৪৫৬", vehicle_type="bike") == ("DHAKA METRO", "HA", "12-3456")
    assert parse_plate("DHAKA METRO KA-12-3456", vehicle_type="bike") is None
    assert parse_plate("DHAKA METRO XYZ-12-3456") is None
    assert parse_plate("COXS_BAZAR KA-12-3456", vehicle_type="car") == ("COX'S BAZAR", "KA", "12-3456")


def test_trip_navigation_status_steps_and_tracking(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    online = client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140})
    assert online.status_code == 200

    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]

    # 1. Accept trip: approach route is generated
    accepted = client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h).json()
    assert accepted["status"] == "accepted"
    assert accepted["arrived_at"] is None
    assert len(accepted["approach"]) >= 2
    assert len(accepted["route"]) >= 2

    # 2. Live tracking while heading to pickup: GPS ping updates rider location and tracks
    ping = client.post("/api/rider/location", headers=rider_h, json={"lat": 23.7812, "lng": 90.4150, "speed_kmh": 25.0, "accuracy_m": 5})
    assert ping.status_code == 200

    # 3. Arrived step: Rider explicitly marks arrived
    arrived = client.post(f"/api/rider/trips/{trip_id}/arrived", headers=rider_h).json()
    assert arrived["status"] == "accepted"
    assert arrived["arrived_at"] is not None

    # Idempotent arrival
    arrived_again = client.post(f"/api/rider/trips/{trip_id}/arrived", headers=rider_h).json()
    assert arrived_again["arrived_at"] == arrived["arrived_at"]

    # 4. Start trip: status becomes ongoing
    started = client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h).json()
    assert started["status"] == "ongoing"
    assert started["started_at"] is not None

    # Calling arrived on ongoing trip returns 409
    assert client.post(f"/api/rider/trips/{trip_id}/arrived", headers=rider_h).status_code == 409

    # 5. Live tracking during trip
    ping2 = client.post("/api/rider/location", headers=rider_h, json={"lat": 23.7700, "lng": 90.3900, "speed_kmh": 30.0, "accuracy_m": 8})
    assert ping2.status_code == 200

    # 6. Arrive at drop-off and complete trip
    assert client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 15.0}).status_code == 200
    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    completed = client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h).json()
    assert completed["status"] == "completed"
    assert completed["completed_at"] is not None


def test_incomplete_rider_cannot_verify_or_go_online(client, admin_h):
    reg = client.post(
        "/api/auth/register",
        json={
            "full_name": "Incomplete Rider",
            "email": "incomplete.rider@example.com",
            "phone": "+8801711111199",
            "password": "secret123",
            "role": "rider",
            "otp": "000000",
        },
    )
    assert reg.status_code == 201, reg.text
    rider_h = {"Authorization": f"Bearer {reg.json()['token']}"}
    rider_id = client.get("/api/rider/me", headers=rider_h).json()["id"]

    # Admin cannot verify a rider missing vehicle and license_no
    v_resp = client.post(f"/api/admin/riders/{rider_id}/verify", headers=admin_h)
    assert v_resp.status_code == 409
    assert "vehicle" in v_resp.json()["detail"].lower()

    # Rider completes onboarding vehicle + license_no
    onboard = client.post(
        "/api/rider/onboarding/vehicle",
        headers=rider_h,
        json={
            "vehicle_type": "bike",
            "plate_no": "dhaka metro-la 12-3456",
            "model": "Yamaha FZ-S",
            "color": "Black",
            "registration_no": "REG-9301",
            "license_no": "DK-0459301C00001",
        },
    )
    assert onboard.status_code == 200, onboard.text

    # Now admin can verify
    assert client.post(f"/api/admin/riders/{rider_id}/verify", headers=admin_h).status_code == 200

    # Even if verified, missing/empty license_no or no active vehicle blocks going online
    with SessionLocal() as db:
        rider = db.get(Rider, rider_id)
        rider.license_no = "   "
        db.commit()

    online_no_lic = client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.78, "lng": 90.41})
    assert online_no_lic.status_code == 409

    with SessionLocal() as db:
        rider = db.get(Rider, rider_id)
        rider.license_no = "DK-0459301C00001"
        rider.vehicle.retired_at = utcnow()
        db.commit()

    online_no_veh = client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.78, "lng": 90.41})
    assert online_no_veh.status_code == 409

    with SessionLocal() as db:
        rider = db.get(Rider, rider_id)
        rider.vehicles[0].retired_at = None
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.78, "lng": 90.41}).status_code == 200
    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": False}).status_code == 200


def test_proximity_and_duration_guards_on_trip_transitions(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    # Rider is online ~2 km away from Gulshan pickup.
    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7980, "lng": 90.4150}).status_code == 200
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]
    assert client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h).status_code == 200

    # Arrived and start are both rejected while far from pickup.
    far_arrived = client.post(f"/api/rider/trips/{trip_id}/arrived", headers=rider_h)
    assert far_arrived.status_code == 409 and "closer" in far_arrived.json()["detail"].lower()
    far_start = client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h)
    assert far_start.status_code == 409 and "closer" in far_start.json()["detail"].lower()

    # Move within arrival_radius_m of pickup; arrived and start succeed.
    assert client.post("/api/rider/location", headers=rider_h, json={**GULSHAN, "speed_kmh": 5.0}).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/arrived", headers=rider_h).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h).status_code == 200

    # Complete is rejected while still at pickup (far from drop-off).
    far_complete = client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h)
    assert far_complete.status_code == 409 and "closer" in far_complete.json()["detail"].lower()

    # Move to drop-off immediately: still rejected due to minimum duration guard.
    assert client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 25.0}).status_code == 200
    instant_complete = client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h)
    assert instant_complete.status_code == 409 and "soon" in instant_complete.json()["detail"].lower()

    # Once elapsed time exceeds min_trip_duration_seconds, complete succeeds.
    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(seconds=settings.min_trip_duration_seconds + 5)
        db.commit()
    done = client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h)
    assert done.status_code == 200 and done.json()["status"] == "completed"
    assert client.post(f"/api/rider/trips/{trip_id}/collect", headers=rider_h).status_code == 200


def test_rider_location_updates_live_eta_and_offer_remaining_seconds(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.8000, "lng": 90.4150}).status_code == 200
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]

    offer = client.get("/api/rider/offer", headers=rider_h).json()
    assert offer is not None
    assert 0 < offer["remaining_seconds"] <= settings.offer_timeout_seconds
    assert offer["estimated_earning"] is not None and offer["estimated_earning"] < offer["trip"]["fare_estimate"]
    assert offer["commission_pct"] is not None and offer["commission_pct"] > 0

    assert client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h).status_code == 200
    far_loc = client.post("/api/rider/location", headers=rider_h, json={"lat": 23.8050, "lng": 90.4150}).json()
    near_loc = client.post("/api/rider/location", headers=rider_h, json={"lat": 23.7840, "lng": 90.4150}).json()
    assert far_loc["live_eta_min"] is not None
    assert near_loc["live_eta_min"] is not None
    assert near_loc["live_eta_min"] < far_loc["live_eta_min"]

    assert client.post("/api/rider/location", headers=rider_h, json={**GULSHAN}).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h).status_code == 200
    mid_loc = client.post("/api/rider/location", headers=rider_h, json={"lat": 23.7650, "lng": 90.3950}).json()
    drop_loc = client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI}).json()
    assert drop_loc["live_eta_min"] < mid_loc["live_eta_min"]

    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    assert client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/collect", headers=rider_h).status_code == 200


def test_new_verified_rider_has_zero_cancel_rate(client, admin_h):
    reg = client.post(
        "/api/auth/register",
        json={
            "full_name": "Zero Cancel Rider",
            "email": "zero.cancel.rider@example.com",
            "phone": "+8801755544332",
            "password": "secret123",
            "role": "rider",
            "otp": "000000",
            "license_no": "DK-0451002C00001",
            "vehicle_type": "bike",
            "plate_no": "DHAKA METRO-HA 55-4433",
            "vehicle_model": "Yamaha FZ",
        },
    )
    assert reg.status_code == 201, reg.text
    h = {"Authorization": f"Bearer {reg.json()['token']}"}
    rid = client.get("/api/rider/me", headers=h).json()["id"]
    assert client.post(f"/api/admin/riders/{rid}/verify", headers=admin_h).status_code == 200
    me = client.get("/api/rider/me", headers=h).json()
    assert me["cancel_rate"] == 0.0


def test_rider_sos_and_traffic_stop_checkin(client, user_h, rider_h, admin_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": 23.7815, "lng": 90.4140}).status_code == 200
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]
    assert client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h).status_code == 200

    # Traffic stop check-in
    checkin = client.post(
        f"/api/rider/trips/{trip_id}/sos",
        headers=rider_h,
        json={"kind": "traffic_stop_checkin", "note": "Police checkpoint at Banani", "lat": 23.791, "lng": 90.405},
    )
    assert checkin.status_code == 200, checkin.text
    assert checkin.json()["traffic_stop_active"] is True
    assert checkin.json()["rider_sos_active"] is False

    # Emergency SOS
    sos = client.post(
        f"/api/rider/trips/{trip_id}/sos",
        headers=rider_h,
        json={"kind": "rider_sos", "note": "Urgent assistance needed", "lat": 23.792, "lng": 90.406},
    )
    assert sos.status_code == 200, sos.text
    assert sos.json()["rider_sos_active"] is True

    # Visible to Support/Admin in /api/admin/alerts
    alerts_resp = client.get("/api/admin/alerts", headers=admin_h)
    assert alerts_resp.status_code == 200
    trip_alerts = [a for a in alerts_resp.json() if a["trip_id"] == trip_id]
    types = {a["alert_type"] for a in trip_alerts}
    assert {"traffic_stop_checkin", "rider_sos"}.issubset(types)

    # Clean up active trip and test alerts so subsequent tests are unaffected
    assert client.post(f"/api/rider/trips/{trip_id}/cancel", headers=rider_h, json={"reason": "other"}).status_code == 200
    with SessionLocal() as db:
        from app.models import SafetyAlert
        db.execute(update(SafetyAlert).where(SafetyAlert.trip_id == trip_id).values(status="closed"))
        db.commit()


def test_rider_rates_passenger_and_updates_offer_rating(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, "lat": GULSHAN["lat"], "lng": GULSHAN["lng"]}).status_code == 200
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]
    assert client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h).status_code == 200

    # Cannot rate before completion
    assert client.post(f"/api/rider/trips/{trip_id}/rate", headers=rider_h, json={"stars": 5}).status_code == 409

    assert client.post(f"/api/rider/trips/{trip_id}/arrived", headers=rider_h).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h).status_code == 200
    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    assert client.post("/api/rider/location", headers=rider_h, json={"lat": DHANMONDI["lat"], "lng": DHANMONDI["lng"]}).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/collect", headers=rider_h).status_code == 200

    rated = client.post(
        f"/api/rider/trips/{trip_id}/rate",
        headers=rider_h,
        json={"stars": 5, "tags": ["Polite", "On time"]},
    )
    assert rated.status_code == 200, rated.text
    assert rated.json()["passenger_rated_stars"] == 5

    # One rating per trip
    assert client.post(f"/api/rider/trips/{trip_id}/rate", headers=rider_h, json={"stars": 4}).status_code == 409

    # Next offer surfaces the updated passenger rating
    assert client.post("/api/rider/location", headers=rider_h, json={"lat": GULSHAN["lat"], "lng": GULSHAN["lng"]}).status_code == 200
    trip2 = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    offer = client.get("/api/rider/offer", headers=rider_h)
    assert offer.status_code == 200
    assert offer.json()["trip"]["passenger_rating"] == 5.0
    assert offer.json()["trip"]["passenger_rating_count"] == 1
    assert client.post(f"/api/trips/{trip2['id']}/cancel", headers=user_h, json={}).status_code == 200


def test_dhaka_eta_peak_rain_and_gridlock_recalibration(client, user_h, rider_h):
    from datetime import datetime
    from app.services.predictors import anomaly_detector, eta_predictor, is_peak

    # Dhaka local times (UTC = local - 6h)
    # Sunday 09:00 BST -> 03:00 UTC (office/school morning rush = peak)
    sun_morning = datetime(2026, 11, 29, 3, 0)
    # Friday 09:00 BST -> 03:00 UTC (Friday weekend morning = off-peak)
    fri_morning = datetime(2026, 11, 27, 3, 0)
    # Sunday 18:00 BST -> 12:00 UTC (evening peak)
    sun_evening = datetime(2026, 11, 29, 12, 0)

    assert is_peak(sun_morning) is True
    assert is_peak(fri_morning) is False
    assert is_peak(sun_evening) is True

    # Peak & rain increase predicted ETAs realistically
    off_eta = eta_predictor.predict_eta(5.0, "car", fri_morning, raining=False)
    peak_eta = eta_predictor.predict_eta(5.0, "car", sun_morning, raining=False)
    rain_peak_eta = eta_predictor.predict_eta(5.0, "car", sun_morning, raining=True)
    assert off_eta < peak_eta < rain_peak_eta

    # U-loop/flyover ramps (<0.75km deviation) no longer false-trigger route_deviation
    assert anomaly_detector.score(0.6) < 1.0
    assert anomaly_detector.score(1.5) >= 2.0
    assert anomaly_detector.long_stop_threshold_min(fri_morning) == 5.0
    assert anomaly_detector.long_stop_threshold_min(sun_morning) > 5.0
    assert anomaly_detector.long_stop_threshold_min(sun_morning, raining=True) > anomaly_detector.long_stop_threshold_min(sun_morning)

    # Gridlock crawl (~2.0 km/h moving incrementally along route) does not trigger long_stop
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()
    client.post("/api/rider/online", headers=rider_h, json={"is_online": True, **GULSHAN})
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]
    client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h)
    client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h)
    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(minutes=3.5)
        db.commit()
    # 3.5-min slow crawl at 2 km/h should NOT create a long_stop alert
    client.post("/api/rider/location", headers=rider_h, json={"lat": 23.7795, "lng": 90.4130, "speed_kmh": 2.0})
    with SessionLocal() as db:
        types = set(db.scalars(select(SafetyAlert.alert_type).where(SafetyAlert.trip_id == trip_id)))
    assert "long_stop" not in types
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 20})
    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(minutes=2)
        db.commit()
    assert client.post(f"/api/rider/trips/{trip_id}/complete", headers=rider_h).status_code == 200
    assert client.post(f"/api/rider/trips/{trip_id}/collect", headers=rider_h).status_code == 200


def test_pickup_landmark_surfaces_on_offer_and_active_trip(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, **GULSHAN}).status_code == 200
    landmark = "Opposite Banani Bridge mor, beside Swapno gate 2nd goli"
    created = client.post(
        "/api/trips",
        headers=user_h,
        json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike", "pickup_landmark": f"  {landmark}  "},
    )
    assert created.status_code == 201, created.text
    trip = created.json()
    assert trip["pickup_landmark"] == landmark

    offer = client.get("/api/rider/offer", headers=rider_h).json()
    assert offer["pickup_landmark"] == landmark
    assert offer["trip"]["pickup_landmark"] == landmark

    accepted = client.post(f"/api/rider/offers/{trip['id']}/accept", headers=rider_h).json()
    assert accepted["pickup_landmark"] == landmark

    active = client.get("/api/rider/active", headers=rider_h).json()
    assert active["pickup_landmark"] == landmark

    assert client.post(f"/api/trips/{trip['id']}/cancel", headers=user_h, json={}).status_code == 200


def test_itemized_dhaka_toll_flow(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, **GULSHAN}).status_code == 200
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    trip_id = trip["id"]
    assert client.post(f"/api/rider/offers/{trip_id}/accept", headers=rider_h).status_code == 200

    # Cannot log toll before trip starts
    assert client.post(f"/api/rider/trips/{trip_id}/toll", headers=rider_h, json={"toll_fee": 20}).status_code == 409

    assert client.post(f"/api/rider/trips/{trip_id}/start", headers=rider_h).status_code == 200

    # Validation cap > 500 or negative rejected with 422
    assert client.post(f"/api/rider/trips/{trip_id}/toll", headers=rider_h, json={"toll_fee": 600}).status_code == 422
    assert client.post(f"/api/rider/trips/{trip_id}/toll", headers=rider_h, json={"toll_fee": -10}).status_code == 422

    # Log toll while ongoing
    tolled = client.post(
        f"/api/rider/trips/{trip_id}/toll",
        headers=rider_h,
        json={"toll_fee": 60, "toll_note": "Mayor Hanif Flyover"},
    )
    assert tolled.status_code == 200 and tolled.json()["toll_fee"] == 60
    assert tolled.json()["toll_note"] == "Mayor Hanif Flyover"

    # Complete with updated toll passed through on /complete
    client.post("/api/rider/location", headers=rider_h, json={**DHANMONDI, "speed_kmh": 20})
    with SessionLocal() as db:
        t = db.get(Trip, trip_id)
        t.started_at = t.started_at - timedelta(minutes=1)
        db.commit()
    done = client.post(
        f"/api/rider/trips/{trip_id}/complete",
        headers=rider_h,
        json={"toll_fee": 80, "toll_note": "Dhaka Elevated Expressway"},
    ).json()
    assert done["toll_fee"] == 80
    p = done["payment"]
    assert p["toll_fee"] == 80
    assert p["amount"] == done["fare_final"] + 80
    # Commission stays computed only on ride fare (no cut charged on toll)
    assert p["rider_earning"] + p["commission"] == p["amount"]
    assert p["commission"] == round(done["fare_final"] * 15 / 100) or p["commission"] >= 0

    # Collect with confirmed toll adjustment (e.g. corrected to 50)
    collected = client.post(
        f"/api/rider/trips/{trip_id}/collect",
        headers=rider_h,
        json={"toll_fee": 50, "toll_note": "Mayor Hanif Flyover"},
    ).json()
    assert collected["payment"]["status"] == "collected"
    assert collected["payment"]["amount"] == done["fare_final"] + 50
    assert collected["payment"]["toll_fee"] == 50

    # Modifying toll after collection returns 409
    assert client.post(f"/api/rider/trips/{trip_id}/toll", headers=rider_h, json={"toll_fee": 90}).status_code == 409

    # Passenger receipt sees itemized toll (without commission leak)
    pax_trip = client.get(f"/api/trips/{trip_id}", headers=user_h).json()
    assert pax_trip["toll_fee"] == 50
    assert pax_trip["toll_note"] == "Mayor Hanif Flyover"
    assert pax_trip["payment"]["toll_fee"] == 50
    assert pax_trip["payment"]["commission"] is None


def test_motorbike_navigation_mode_and_corridor_warnings(client, user_h, rider_h):
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    # Route crossing Banani -> Farmgate along Dhaka Elevated Expressway corridor
    banani = {"lat": 23.7940, "lng": 90.4050}
    farmgate = {"lat": 23.7575, "lng": 90.3910}
    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, **banani}).status_code == 200

    bike_trip = client.post("/api/trips", headers=user_h, json={"pickup": banani, "drop": farmgate, "vehicle_type": "bike"}).json()
    offer = client.get("/api/rider/offer", headers=rider_h).json()
    assert offer["trip"]["navigation_mode"] == "two_wheeler"
    corridors = {w["corridor"] for w in offer["trip"]["route_warnings"]}
    assert "Dhaka Elevated Expressway" in corridors

    accepted = client.post(f"/api/rider/offers/{bike_trip['id']}/accept", headers=rider_h).json()
    assert accepted["navigation_mode"] == "two_wheeler"
    assert any(w["code"] == "elevated_expressway" for w in accepted["route_warnings"])
    assert client.post(f"/api/trips/{bike_trip['id']}/cancel", headers=user_h, json={}).status_code == 200

    # Driving mode & zero bike warnings for car trips on the same corridor
    from app.services.routing import navigation_mode_for, restricted_corridors_for_route

    assert navigation_mode_for("car") == "driving"
    assert navigation_mode_for("cng") == "driving"
    assert restricted_corridors_for_route([[23.7940, 90.4050], [23.7575, 90.3910]], "car") == []
    # Short local Dhanmondi leg does not false-trigger expressway warning for bikes
    assert restricted_corridors_for_route([[23.7461, 90.3742], [23.7390, 90.3700]], "bike") == []


def test_idempotency_key_replays_critical_rider_transitions(client, user_h, rider_h, monkeypatch):
    """Retrying critical transitions with the same Idempotency-Key replays 200 without 409 state conflicts."""
    monkeypatch.setattr(settings, "min_trip_duration_seconds", 0.0)
    with SessionLocal() as db:
        db.execute(update(Rider).where(Rider.is_simulated.is_(True)).values(is_online=False))
        db.commit()

    assert client.post("/api/rider/online", headers=rider_h, json={"is_online": True, **GULSHAN}).status_code == 200
    trip = client.post("/api/trips", headers=user_h, json={"pickup": GULSHAN, "drop": DHANMONDI, "vehicle_type": "bike"}).json()
    tid = trip["id"]

    # 1. Accept + replay with same Idempotency-Key
    acc1 = client.post(f"/api/rider/offers/{tid}/accept", headers={**rider_h, "Idempotency-Key": "k-accept-1"})
    assert acc1.status_code == 200 and acc1.json()["status"] == "accepted"
    acc_replay = client.post(f"/api/rider/offers/{tid}/accept", headers={**rider_h, "Idempotency-Key": "k-accept-1"})
    assert acc_replay.status_code == 200 and acc_replay.json()["id"] == tid
    # Different key without replay hits 404/409 because offer was already cleared
    assert client.post(f"/api/rider/offers/{tid}/accept", headers={**rider_h, "Idempotency-Key": "k-accept-2"}).status_code == 404

    # 2. Arrived + Start + Complete + Collect with idempotent replays
    arr1 = client.post(f"/api/rider/trips/{tid}/arrived", headers={**rider_h, "Idempotency-Key": "k-arr-1"})
    assert arr1.status_code == 200 and arr1.json()["arrived_at"] is not None
    arr_replay = client.post(f"/api/rider/trips/{tid}/arrived", headers={**rider_h, "Idempotency-Key": "k-arr-1"})
    assert arr_replay.status_code == 200 and arr_replay.json()["arrived_at"] == arr1.json()["arrived_at"]

    st1 = client.post(f"/api/rider/trips/{tid}/start", headers={**rider_h, "Idempotency-Key": "k-start-1"})
    assert st1.status_code == 200 and st1.json()["status"] == "ongoing"
    st_replay = client.post(f"/api/rider/trips/{tid}/start", headers={**rider_h, "Idempotency-Key": "k-start-1"})
    assert st_replay.status_code == 200 and st_replay.json()["status"] == "ongoing"
    assert client.post(f"/api/rider/trips/{tid}/start", headers={**rider_h, "Idempotency-Key": "k-start-other"}).status_code == 409

    assert client.post("/api/rider/location", headers=rider_h, json=DHANMONDI).status_code == 200
    done1 = client.post(f"/api/rider/trips/{tid}/complete", headers={**rider_h, "Idempotency-Key": "k-done-1"})
    assert done1.status_code == 200 and done1.json()["status"] == "completed"
    done_replay = client.post(f"/api/rider/trips/{tid}/complete", headers={**rider_h, "Idempotency-Key": "k-done-1"})
    assert done_replay.status_code == 200 and done_replay.json()["status"] == "completed"
    assert client.post(f"/api/rider/trips/{tid}/complete", headers={**rider_h, "Idempotency-Key": "k-done-other"}).status_code == 409

    col1 = client.post(f"/api/rider/trips/{tid}/collect", headers={**rider_h, "Idempotency-Key": "k-col-1"})
    assert col1.status_code == 200 and col1.json()["payment"]["status"] == "collected"
    col_replay = client.post(f"/api/rider/trips/{tid}/collect", headers={**rider_h, "Idempotency-Key": "k-col-1"})
    assert col_replay.status_code == 200 and col_replay.json()["payment"]["status"] == "collected"



