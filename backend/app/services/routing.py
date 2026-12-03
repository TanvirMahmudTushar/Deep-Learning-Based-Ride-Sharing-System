"""Road routing through OSRM, with a straight-line fallback when OSRM is unreachable."""

import logging
from dataclasses import dataclass
from functools import lru_cache

import httpx

from app.config import settings
from app.geo import Point, distance_to_polyline_km, haversine_km, straight_line

log = logging.getLogger(__name__)

# Typical ratio of road distance to straight-line distance in Dhaka.
DETOUR_FACTOR = 1.35

# Dhaka corridors where motorbikes / two-wheelers face entry restrictions or express-lane bans.
BIKE_RESTRICTED_CORRIDORS: tuple[dict, ...] = (
    {
        "code": "elevated_expressway",
        "corridor": "Dhaka Elevated Expressway",
        "points": (
            (23.8505, 90.4090),  # Airport / Kawla toll plaza
            (23.8206, 90.4202),  # Kuril interchange
            (23.7940, 90.4050),  # Banani
            (23.7780, 90.4005),  # Mohakhali
            (23.7575, 90.3910),  # Farmgate / Tejgaon
        ),
        "message": "Avoid Dhaka Elevated Expressway ramps (bikes prohibited; use Airport/Tejgaon surface road).",
        "bn_message": "ঢাকা এলিভেটেড এক্সপ্রেসওয়ে র‍্যাম্প এড়িয়ে চলুন (বাইক নিষিদ্ধ; নিচের মূল সড়ক ব্যবহার করুন)।",
    },
    {
        "code": "hanif_flyover",
        "corridor": "Mayor Hanif Flyover",
        "points": (
            (23.7250, 90.4125),  # Gulistan approach
            (23.7165, 90.4250),  # Sayedabad
            (23.7105, 90.4352),  # Jatrabari
        ),
        "message": "Follow posted two-wheeler lanes near Mayor Hanif Flyover approaches.",
        "bn_message": "মেয়র হানিফ ফ্লাইওভার সংযোগে অনুমোদিত বাইক লেন অনুসরণ করুন।",
    },
    {
        "code": "purbachal_express_lanes",
        "corridor": "Purbachal 300ft Expressway",
        "points": (
            (23.8206, 90.4202),  # Kuril
            (23.8330, 90.4600),  # Mastul
            (23.8442, 90.4930),  # Purbachal 300ft
        ),
        "message": "Keep to Purbachal 300ft service lanes (bikes restricted from express carriageways).",
        "bn_message": "পূর্বাচল ৩০০ ফিট মূল এক্সপ্রেস লেন এড়িয়ে সার্ভিস লেন ব্যবহার করুন।",
    },
    {
        "code": "dhaka_mawa_expressway",
        "corridor": "Dhaka-Mawa / Padma Corridor",
        "points": (
            (23.6950, 90.4280),  # Postogola
            (23.6795, 90.3895),  # Keraniganj
            (23.6450, 90.3750),  # South expressway approach
        ),
        "message": "Dhaka-Mawa Expressway & Padma corridor restrict bikes; use local frontage roads.",
        "bn_message": "ঢাকা-মাওয়া এক্সপ্রেসওয়ে ও পদ্মা সংযোগে বাইক নিষিদ্ধ; স্থানীয় সড়ক ব্যবহার করুন।",
    },
)

CORRIDOR_PROXIMITY_KM = 0.55
CORRIDOR_MIN_RUN_KM = 1.2


def navigation_mode_for(vehicle_type: str) -> str:
    return "two_wheeler" if vehicle_type == "bike" else "driving"


def _sample_polyline(points: list[list[float]] | tuple[tuple[float, float], ...], step_km: float = 0.35) -> list[Point]:
    if len(points) < 2:
        return [(float(p[0]), float(p[1])) for p in points]
    sampled: list[Point] = []
    for i in range(len(points) - 1):
        a = (float(points[i][0]), float(points[i][1]))
        b = (float(points[i + 1][0]), float(points[i + 1][1]))
        dist = haversine_km(a, b)
        steps = max(1, int(dist / step_km))
        for k in range(steps):
            t = k / steps
            sampled.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    last = points[-1]
    sampled.append((float(last[0]), float(last[1])))
    return sampled


def restricted_corridors_for_route(
    points: list[list[float]] | tuple[tuple[float, float], ...],
    vehicle_type: str,
) -> list[dict[str, str]]:
    """Return bike-restricted Dhaka corridor warnings when a motorbike route runs along them."""
    if vehicle_type != "bike" or len(points) < 2:
        return []
    sampled = _sample_polyline(points)
    warnings: list[dict[str, str]] = []
    for corridor in BIKE_RESTRICTED_CORRIDORS:
        c_pts = corridor["points"]
        near = [p for p in sampled if distance_to_polyline_km(p, c_pts) <= CORRIDOR_PROXIMITY_KM]
        if len(near) >= 2 and haversine_km(near[0], near[-1]) >= CORRIDOR_MIN_RUN_KM:
            warnings.append(
                {
                    "code": corridor["code"],
                    "corridor": corridor["corridor"],
                    "message": corridor["message"],
                    "bn_message": corridor["bn_message"],
                }
            )
    return warnings


@dataclass(frozen=True)
class Route:
    points: tuple[tuple[float, float], ...]
    distance_km: float
    source: str  # "osrm" or "straight"


def get_route(a: Point, b: Point) -> Route:
    return _cached_route(round(a[0], 5), round(a[1], 5), round(b[0], 5), round(b[1], 5))


@lru_cache(maxsize=2048)
def _cached_route(alat: float, alng: float, blat: float, blng: float) -> Route:
    if settings.use_osrm:
        try:
            return _osrm_route((alat, alng), (blat, blng))
        except Exception as exc:  # network errors, bad responses, rate limiting
            log.warning("OSRM unavailable, using straight-line route: %s", exc)
    return _straight_route((alat, alng), (blat, blng))


def _osrm_route(a: Point, b: Point) -> Route:
    url = f"{settings.osrm_url}/route/v1/driving/{a[1]},{a[0]};{b[1]},{b[0]}"
    resp = httpx.get(url, params={"overview": "full", "geometries": "geojson"}, timeout=4.0)
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") != "Ok" or not data.get("routes"):
        raise ValueError(f"OSRM returned {data.get('code')}")
    route = data["routes"][0]
    points = tuple((lat, lng) for lng, lat in route["geometry"]["coordinates"])
    # Anchor the route on the exact requested points (OSRM snaps to the nearest road).
    points = ((a[0], a[1]), *points, (b[0], b[1]))
    return Route(points=points, distance_km=max(route["distance"] / 1000, 0.1), source="osrm")


def _straight_route(a: Point, b: Point) -> Route:
    return Route(
        points=tuple(straight_line(a, b)),
        distance_km=max(haversine_km(a, b) * DETOUR_FACTOR, 0.1),
        source="straight",
    )
