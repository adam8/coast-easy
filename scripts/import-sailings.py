"""Build Coast Easy's offline timetable from a BC Ferries GTFS ZIP."""
import csv
import io
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
from statistics import median_low
from zipfile import ZipFile

SOURCE = "https://data.trilliumtransit.com/gtfs/bcferries-bc-ca/bcferries-bc-ca.zip"
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
# Keep BC Ferries terminal codes so current conditions can join on the same directions.
TERMINALS = {
    "ALF": ("Alliford Bay (Moresby Island)",),
    "ALR": ("Alert Bay",),
    "BKY": ("Buckley Bay (Vancouver Island)", "Buckley Bay"),
    "BOW": ("Bowen Island (Snug Cove)", "Snug Cove"),
    "BTW": ("Brentwood Bay",),
    "CAM": ("Campbell River (Vancouver Island)", "Campbell River"),
    "CFT": ("Crofton (Osborne Bay)", "Crofton"),
    "CHM": ("Chemainus",),
    "CMX": ("Comox (Little River)",),
    "COR": ("Cortes Island (Whaletown)", "Whaletown"),
    "DNE": ("Denman Island East (Gravelly Bay)", "Gravelly Bay"),
    "DNM": ("Denman Island (West)", "Denman West"),
    "DUK": ("Duke Point (Nanaimo)", "Duke Point"),
    "ERL": ("Earls Cove (Sechelt)", "Earls Cove"),
    "FUL": ("Fulford Harbour (Salt Spring Island)", "Fulford Harbour"),
    "GAB": ("Gabriola Island", "Descanso Bay"),
    "HRB": ("Quadra Island (Heriot Bay)", "Heriot Bay"),
    "HRN": ("Hornby Island (Shingle Spit)", "Shingle Spit"),
    "HSB": ("Horseshoe Bay (Vancouver)", "Horseshoe Bay"),
    "KTS": ("Keats (Keats Landing)",),
    "LNG": ("Langdale (Sunshine Coast)", "Langdale"),
    "MCN": ("Port McNeill",),
    "MIL": ("Mill Bay",),
    "NAH": ("Nanaimo Harbour",),
    "NAN": ("Departure Bay (Nanaimo)", "Departure Bay"),
    "NBN": ("Gambier (New Brighton)",),
    "PEN": ("Penelakut Island",),
    "PLH": ("Salt Spring Island (Long Harbour)", "Long Harbour"),
    "POB": ("Otter Bay (Pender Island)", "Otter Bay"),
    "PPH": ("Port Hardy (Bear Cove)", "Port Hardy"),
    "PPR": ("Prince Rupert",),
    "PSB": ("Sturdies Bay (Galiano Island)", "Sturdies Bay"),
    "PSK": ("Skidegate (Graham Island)", "Skidegate"),
    "PST": ("Lyall Harbour (Saturna Island)", "Lyall Harbour"),
    "PVB": ("Village Bay (Mayne Island)", "Village Bay"),
    "PWR": ("Powell River (Westview)",),
    "QDR": ("Quadra Island (Quathiaski Cove)", "Quathiaski Cove"),
    "SLT": ("Saltery Bay (Powell River)", "Saltery Bay"),
    "SOI": ("Sointula",),
    "SWB": ("Victoria (Swartz Bay) Berth 2", "Swartz Bay"),
    "TEX": ("Texada Island (Blubber Bay)", "Blubber Bay"),
    "THT": ("Thetis Island",),
    "TSA": ("Vancouver (Tsawwassen)", "Tsawwassen"),
    "VES": ("Vesuvius Bay (Salt Spring Island)", "Vesuvius Bay"),
}
STOP_CODES = {names[0]: code for code, names in TERMINALS.items()}
STOP_CODES.update({
    "Victoria (Swartz Bay) Berth 1": "SWB",
    "Vancouver (Tsawwassen Berth 2)": "TSA",
})
# The Inside Passage feed splits some itineraries into separate trips. Include routes
# with bookable or walk-up connections described by their individual trip records.
ROUTE_IDS = {
    "12393", "12394", "12395", "12396", "12397", "12400", "12401", "12402",
    "12405", "12422", "12425", "12426", "12427", "12428", "12429", "12430",
    "12431", "12432", "12434", "12441", "12442", "12443", "12444",
}
# Preserve approximate durations for original routes when a live report has no matching timetable entry.
KNOWN_DURATIONS = {
    ("NAN", "HSB"): 100, ("TSA", "SWB"): 95, ("TSA", "DUK"): 120, ("HSB", "LNG"): 40,
    ("CMX", "PWR"): 90, ("SLT", "ERL"): 50, ("HSB", "BOW"): 20, ("PWR", "TEX"): 40,
    ("NAH", "GAB"): 25, ("SWB", "FUL"): 35,
}


def gtfs_date(value):
    return date.fromisoformat(f"{value[:4]}-{value[4:6]}-{value[6:8]}")


def minutes(clock):
    hours, mins, _ = map(int, clock.split(":"))
    return 60 * hours + mins


def trip_exceptions(short_name):
    # The BC Ferries feed uses trip_short_name for per-trip date exceptions.
    if not re.fullmatch(r"[12]-\d{8}(?:,[12]-\d{8})*", short_name):
        return {}
    return {gtfs_date(entry[2:]): entry[0] for entry in short_name.split(",")}


def build(archive):
    def rows(name):
        with archive.open(name + ".txt") as raw:
            return list(csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig")))

    available_routes = {route["route_id"] for route in rows("routes")}
    if missing_routes := ROUTE_IDS - available_routes:
        raise ValueError(f"Missing GTFS routes: {', '.join(sorted(missing_routes))}")
    trips = [trip for trip in rows("trips") if trip["route_id"] in ROUTE_IDS]
    trip_ids = {trip["trip_id"] for trip in trips}
    stops = {row["stop_id"]: row["stop_name"] for row in rows("stops")}
    stop_times = defaultdict(list)
    for row in rows("stop_times"):
        if row["trip_id"] in trip_ids:
            stop_times[row["trip_id"]].append(row)

    crossings = defaultdict(list)
    for trip in trips:
        sequence = sorted(stop_times[trip["trip_id"]], key=lambda row: int(row["stop_sequence"]))
        dates = trip_exceptions(trip.get("trip_short_name") or "")
        for index, start in enumerate(sequence[:-1]):
            origin = STOP_CODES.get(stops[start["stop_id"]])
            if not origin or start["pickup_type"] not in ("", "0"):
                continue
            for end in sequence[index + 1:]:
                destination = STOP_CODES.get(stops[end["stop_id"]])
                if not destination or origin == destination or end["drop_off_type"] not in ("", "0"):
                    continue
                depart, arrive = minutes(start["departure_time"]), minutes(end["arrival_time"])
                if arrive <= depart:
                    raise ValueError(f"Invalid crossing times for {trip['trip_id']}")
                segment = trip["shape_id"], float(start["shape_dist_traveled"]), float(end["shape_dist_traveled"])
                crossings[trip["service_id"]].append((origin + destination, depart, arrive, dates, segment))

    calendars = {row["service_id"]: row for row in rows("calendar")}
    exceptions = {
        (row["service_id"], gtfs_date(row["date"])): row["exception_type"]
        for row in rows("calendar_dates")
    }
    info = rows("feed_info")[0]
    first, last = gtfs_date(info["feed_start_date"]), gtfs_date(info["feed_end_date"])
    matched = defaultdict(lambda: defaultdict(set))
    segments = defaultdict(Counter)
    day = first
    while day <= last:
        for service, options in crossings.items():
            exception = exceptions.get((service, day))
            calendar = calendars.get(service)
            regular = calendar and not calendar.get("service_name", "").startswith("Exception Only") and (
                calendar[WEEKDAYS[day.weekday()]] == "1" and
                gtfs_date(calendar["start_date"]) <= day <= gtfs_date(calendar["end_date"])
            )
            for direction, depart, arrive, dates, segment in options:
                override = dates.get(day, exception)
                if override == "1" or (override != "2" and regular):
                    calendar_date = day + timedelta(days=depart // 1440)
                    if calendar_date <= last:
                        offset = depart // 1440 * 1440
                        matched[direction][calendar_date.isoformat()].add((depart - offset, arrive - offset))
                        segments[direction][segment] += 1
        day += timedelta(days=1)
    default_durations = {
        origin + destination: duration for (a, b), duration in KNOWN_DURATIONS.items()
        for origin, destination in ((a, b), (b, a))
    }
    if missing := default_durations.keys() - matched.keys():
        raise ValueError(f"Missing timetables for {', '.join(sorted(missing))}")

    shapes = defaultdict(list)
    for point in rows("shapes"):
        shapes[point["shape_id"]].append(point)
    paths = {}
    durations = {}
    for direction, days in sorted(matched.items()):
        durations[direction] = default_durations.get(direction) or median_low(
            arrive - depart for times in days.values() for depart, arrive in times
        )
        (shape, start, end), _ = segments[direction].most_common(1)[0]
        points = sorted(shapes[shape], key=lambda point: int(point["shape_pt_sequence"]))
        paths[direction] = [
            [round(float(point["shape_pt_lon"]), 6), round(float(point["shape_pt_lat"]), 6)]
            for point in points if start - 0.01 <= float(point["shape_dist_traveled"]) <= end + 0.01
        ]
        if len(paths[direction]) < 2:
            raise ValueError(f"Missing route geometry for {direction}")

    # The Inside Passage feed currently splits the full crossing into separate
    # trips. Keep its direct route selectable without inventing sailings.
    for direction in ("PPHPPR", "PPRPPH"):
        durations.setdefault(direction, 1320)

    schedule = {
        "source": SOURCE, "feedVersion": info["feed_version"],
        "validFrom": first.isoformat(), "validTo": last.isoformat(),
        "directions": {
            direction: {day: sorted(times) for day, times in sorted(days.items())}
            for direction, days in sorted(matched.items())
        },
    }
    return schedule, durations, paths


def compact(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as archive:
        schedule, durations, paths = build(archive)
    public = Path(__file__).resolve().parent.parent / "public"
    (public / "sailings-schedule.json").write_text(compact(schedule), encoding="utf-8")
    codes = {direction[offset:offset + 3] for direction in durations for offset in (0, 3)}
    names = {code: names[-1] for code, names in TERMINALS.items() if code in codes}
    (public / "sailing-connections.js").write_text(
        "// Generated by scripts/import-sailings.py.\n"
        + "export const terminals = " + json.dumps(names, ensure_ascii=False, indent=2) + ";\n"
        + "export const durations = " + json.dumps(durations, indent=2) + ";\n",
        encoding="utf-8",
    )
    geography_file = public / "geography.json"
    geography = json.loads(geography_file.read_text(encoding="utf-8"))
    if "PPHPPR" not in paths or "PPRPPH" not in paths:
        route = next(feature for feature in geography["routes"]["features"]
                     if feature["properties"]["id"] == "12434")
        terminals_by_name = {feature["properties"]["name"]: feature["geometry"]["coordinates"]
                             for feature in geography["terminals"]["features"]}
        hardy, rupert = terminals_by_name["Port Hardy"], terminals_by_name["Prince Rupert"]
        def distance(a, b):
            return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2
        direct = min(route["geometry"]["coordinates"], key=lambda line:
                     distance(line[0], hardy) + distance(line[-1], rupert))
        paths.setdefault("PPHPPR", direct)
        paths.setdefault("PPRPPH", list(reversed(direct)))
    geography["crossings"] = paths
    geography_file.write_text(compact(geography), encoding="utf-8")
