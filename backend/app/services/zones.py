from sqlalchemy import select
from sqlalchemy.orm import Session

from app.geo import Point, haversine_km
from app.models import Zone
from app.services import geocoding

# Canonical Greater Dhaka demand/matching zones: (id, name, center_lat, center_lng, weight).
# IDs 1..12 preserve the original inner-city hubs; 13..24 expand coverage to Greater Dhaka corridors.
DHAKA_ZONES: list[tuple[int, str, float, float, float]] = [
    (1, "Gulshan", 23.7808, 90.4167, 1.6),
    (2, "Banani", 23.7937, 90.4043, 1.3),
    (3, "Dhanmondi", 23.7461, 90.3742, 1.4),
    (4, "Mirpur", 23.8223, 90.3654, 1.2),
    (5, "Uttara", 23.8759, 90.3795, 1.1),
    (6, "Motijheel", 23.7330, 90.4172, 1.5),
    (7, "Mohakhali", 23.7781, 90.4007, 1.1),
    (8, "Bashundhara", 23.8193, 90.4526, 0.9),
    (9, "Farmgate", 23.7577, 90.3897, 1.3),
    (10, "Old Dhaka", 23.7086, 90.4060, 0.8),
    (11, "Rampura", 23.7612, 90.4224, 0.8),
    (12, "Mohammadpur", 23.7662, 90.3589, 0.9),
    (13, "Uttara North", 23.8898, 90.3910, 0.9),
    (14, "Airport & Khilkhet", 23.8458, 90.4086, 1.0),
    (15, "Pallabi", 23.8404, 90.3612, 0.85),
    (16, "Bosila", 23.7445, 90.3360, 0.65),
    (17, "Badda", 23.7885, 90.4430, 0.95),
    (18, "Purbachal 300ft", 23.8442, 90.4930, 0.7),
    (19, "Jatrabari", 23.7105, 90.4352, 1.0),
    (20, "Demra", 23.7265, 90.4955, 0.6),
    (21, "Keraniganj", 23.6795, 90.3895, 0.6),
    (22, "Gazipur", 23.9890, 90.3810, 0.85),
    (23, "Savar", 23.8545, 90.2640, 0.75),
    (24, "Narayanganj", 23.6238, 90.5000, 0.8),
]

ZONES: list[tuple[int, str, float, float]] = [
    (zid, name, lat, lng) for zid, name, lat, lng, _ in DHAKA_ZONES
]
ZONE_WEIGHT: dict[int, float] = {zid: weight for zid, _, _, _, weight in DHAKA_ZONES}


def all_zones(db: Session) -> list[Zone]:
    return list(db.scalars(select(Zone).order_by(Zone.id)))


def nearest_zone(db: Session, p: Point) -> Zone | None:
    """Zones are Voronoi cells around their centres: a point belongs to the closest centre."""
    zones = all_zones(db)
    return min(zones, key=lambda z: haversine_km(p, (z.center_lat, z.center_lng)), default=None)


def describe_point(db: Session, p: Point) -> str:
    """Street-level name from reverse geocoding, falling back to the nearest zone."""
    name = geocoding.reverse(p[0], p[1])
    if name:
        return name
    zone = nearest_zone(db, p)
    return f"Near {zone.name}" if zone else f"{p[0]:.4f}, {p[1]:.4f}"
