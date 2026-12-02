"""Parsing and filtering for the Home Office sponsor register."""

from __future__ import annotations

import csv
import json
import re
from pathlib import Path
from typing import Iterable, Mapping

REQUIRED_COLUMNS = {
    "Organisation Name",
    "Town/City",
    "County",
    "Type & Rating",
    "Route",
}

# Borough names and recognisable Greater London localities. This is intentionally
# explicit: substring matching would incorrectly include places such as Londonderry.
LONDON_PLACES = {
    "barking", "barking and dagenham", "barkingside", "barnet", "beckenham",
    "bexley", "bexleyheath", "brent", "brentford", "bromley", "camden",
    "chiswick", "coulsdon", "croydon", "dagenham", "ealing", "edgware",
    "enfield", "erith", "feltham", "finchley", "greenford", "greenwich",
    "hackney", "hammersmith", "hammersmith and fulham", "haringey", "harrow",
    "harrow weald", "havering", "hayes", "hillingdon", "hounslow", "ilford",
    "islington", "kensington", "kensington and chelsea", "kingston",
    "kingston upon thames", "lambeth", "lewisham", "merton", "mitcham",
    "new malden", "newham", "north harrow", "northolt", "northwood",
    "orpington", "pinner", "purley", "redbridge", "richmond",
    "richmond upon thames", "romford", "ruislip", "sidcup", "south croydon",
    "south harrow", "southall", "streatham", "stratford", "surbiton", "sutton",
    "teddington", "tooting", "tottenham", "tower hamlets", "twickenham",
    "uxbridge", "waltham forest", "walthamstow", "wandsworth", "wembley",
    "west drayton", "westminster", "city of westminster", "wimbledon", "woolwich",
    "bayswater", "blackheath", "canning town", "catford", "cricklewood",
    "eltham", "forest gate", "hampstead", "hampton", "harlington", "hoxton",
    "maida vale", "mill hill", "palmers green", "park royal", "raynes park",
    "roehampton", "southgate",
}

# These names also occur outside Greater London. Require a compatible county
# when the register supplies one, rather than accepting every same-named place.
AMBIGUOUS_LONDON_PLACES = {
    "kingston", "richmond", "sutton", "stratford", "barnet", "bromley",
    "sidcup", "orpington", "beckenham",
}
LONDON_COMPATIBLE_COUNTIES = {
    "", "london", "greater london", "city of london", "westminster",
    "middlesex", "surrey", "kent", "essex", "england", "united kingdom",
}

LONDON_TOWN_VALUES = {
    "london", "greater london", "city of london", "london england",
    "london united kingdom", "london uk",
}
LONDON_COUNTY_VALUES = {
    "london", "greater london", "city of london", "london city of",
    "city of westminster", "westminster",
}


def normalise_place(value: str | None) -> str:
    """Normalise register location text without matching misleading substrings."""
    value = (value or "").casefold().replace("&", " and ")
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return " ".join(value.split())


def is_a_rated_skilled_worker(row: Mapping[str, str]) -> bool:
    """Return True only for A-rated Worker entries on the Skilled Worker route."""
    route = (row.get("Route") or "").strip().casefold()
    licence_type = (row.get("Type & Rating") or "").strip().casefold()
    # The anchored prefix excludes "Temporary Worker (A rating)".
    return route == "skilled worker" and bool(
        re.match(r"^worker\s*\(\s*a(?:\s|\()", licence_type)
    )


def is_london_area(row: Mapping[str, str]) -> bool:
    """Check town/city and county against a conservative London-area allowlist."""
    town = normalise_place(row.get("Town/City"))
    county = normalise_place(row.get("County"))

    if town in LONDON_TOWN_VALUES:
        return True

    if county in LONDON_COUNTY_VALUES:
        return True

    # Handles values such as "London Borough of Hackney" without matching
    # "Londonderry".
    if re.search(r"\b(?:greater london|city of london|london borough)\b", county):
        return True

    if town in LONDON_PLACES:
        if town in AMBIGUOUS_LONDON_PLACES and county not in LONDON_COMPATIBLE_COUNTIES:
            return False
        return True

    return False


def read_register(path: str | Path) -> tuple[list[str], list[dict[str, str]]]:
    """Read the register while preserving the original columns."""
    path = Path(path)
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        headers = reader.fieldnames or []
        missing = REQUIRED_COLUMNS.difference(headers)
        if missing:
            raise ValueError(
                "Unexpected Home Office CSV schema. Missing columns: "
                + ", ".join(sorted(missing))
            )
        rows = [
            {key: (value or "").strip() for key, value in row.items() if key}
            for row in reader
        ]
    return headers, rows


def filter_sponsor_rows(
    rows: Iterable[Mapping[str, str]],
) -> list[dict[str, str]]:
    """Return unique A-rated Skilled Worker sponsor records in Greater London."""
    found: dict[tuple[str, str, str], dict[str, str]] = {}
    for source_row in rows:
        row = dict(source_row)
        if not is_a_rated_skilled_worker(row) or not is_london_area(row):
            continue

        key = (
            normalise_place(row.get("Organisation Name")),
            normalise_place(row.get("Town/City")),
            normalise_place(row.get("County")),
        )
        found.setdefault(key, row)

    return sorted(
        found.values(),
        key=lambda item: (
            normalise_place(item.get("Organisation Name")),
            normalise_place(item.get("Town/City")),
        ),
    )


def write_sponsors_csv(
    path: str | Path, headers: list[str], rows: Iterable[Mapping[str, str]]
) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=headers, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def write_sponsors_json(path: str | Path, rows: list[dict[str, str]]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
