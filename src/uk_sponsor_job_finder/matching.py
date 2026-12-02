"""Transparent, rule-based vacancy matching."""

from __future__ import annotations

import json
import re
from pathlib import Path


DEFAULT_LONDON_TERMS = [
    "london", "greater london", "city of london", "westminster", "croydon",
    "hounslow", "hillingdon", "bromley", "barnet", "brent", "camden", "ealing",
    "enfield", "greenwich", "hackney", "hammersmith", "harrow", "havering",
    "islington", "kensington", "kingston upon thames", "lambeth", "lewisham",
    "merton", "newham", "redbridge", "richmond", "southwark", "sutton",
    "tower hamlets", "waltham forest", "wandsworth", "bexley", "barking",
    "dagenham", "romford", "ilford", "uxbridge", "hayes", "wembley",
    "twickenham", "wimbledon",
]


def load_profile(path: str | Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _normalise(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").casefold()).strip()


def is_london_vacancy(
    location: str,
    include_uk_remote: bool = False,
    location_keywords: list[str] | None = None,
) -> tuple[bool, str]:
    text = _normalise(location)
    if not text:
        return False, "location not provided by careers feed"

    london_terms = location_keywords or DEFAULT_LONDON_TERMS
    if any(re.search(rf"\b{re.escape(_normalise(term))}\b", text) for term in london_terms):
        return True, "London / Greater London"

    remote = any(term in text for term in ("remote", "work from home", "distributed"))
    uk = bool(re.search(r"\b(?:uk|u\.k\.|united kingdom|great britain|england)\b", text))
    if include_uk_remote and remote and uk:
        return True, "UK remote (not necessarily London-based)"

    return False, "not a London location"


def score_job(job: dict, profile: dict) -> tuple[int, list[str]]:
    title = _normalise(job.get("title", ""))
    description = _normalise(job.get("description", ""))
    full_text = f"{title} {description}"

    exclude_terms = [_normalise(term) for term in profile.get("exclude_job_keywords", [])]
    exclude_hits = [term for term in exclude_terms if term and term in full_text]
    if exclude_hits:
        return 0, [f"excluded: {term}" for term in exclude_hits[:5]]

    primary = [_normalise(term) for term in profile.get("primary_title_keywords", [])]
    adjacent = [_normalise(term) for term in profile.get("adjacent_title_keywords", [])]
    skill_terms = [_normalise(term) for term in profile.get("skill_keywords", [])]
    strong_terms = [_normalise(term) for term in profile.get("strong_signal_keywords", [])]
    seniority_terms = [_normalise(term) for term in profile.get("seniority_penalty_keywords", [])]
    sales_terms = [_normalise(term) for term in profile.get("sales_penalty_keywords", [])]

    primary_hits = [term for term in primary if term and term in title]
    adjacent_hits = [term for term in adjacent if term and term in title]
    # Require title-level evidence of a role the candidate is actually targeting.
    # Otherwise generic skill mentions in unrelated engineering descriptions can
    # produce false positives (for example, data engineering or security roles).
    if not primary_hits and not adjacent_hits:
        return 0, ["no relevant support / technical-customer title signal"]

    skill_hits = [term for term in skill_terms if term and term in full_text]
    strong_hits = [term for term in strong_terms if term and term in full_text]
    seniority_hits = [term for term in seniority_terms if term and term in title]
    sales_hits = [term for term in sales_terms if term and term in title]

    score = 0
    evidence: list[str] = []

    if primary_hits:
        score += 42
        evidence.extend(f"title: {term}" for term in primary_hits[:3])
    elif adjacent_hits:
        score += 27
        evidence.extend(f"adjacent title: {term}" for term in adjacent_hits[:3])

    score += min(30, len(skill_hits) * 4)
    evidence.extend(f"skill: {term}" for term in skill_hits[:10])

    score += min(18, len(strong_hits) * 3)
    if strong_hits:
        evidence.extend(f"role signal: {term}" for term in strong_hits[:5])

    if "support" in title or "support" in description:
        score += 8
    if seniority_hits:
        score -= min(18, len(seniority_hits) * 6)
        evidence.extend(f"seniority caution: {term}" for term in seniority_hits[:3])
    if sales_hits:
        score -= 20
        evidence.extend(f"sales caution: {term}" for term in sales_hits[:2])

    return max(0, min(100, score)), evidence


def rank_jobs(
    jobs: list[dict], profile: dict, include_uk_remote: bool = False, min_score: int = 30
) -> list[dict]:
    ranked = []
    for job in jobs:
        location_ok, location_label = is_london_vacancy(
            job.get("location", ""),
            include_uk_remote=include_uk_remote,
            location_keywords=profile.get("location_keywords"),
        )
        if not location_ok:
            continue
        score, evidence = score_job(job, profile)
        if score < min_score:
            continue
        result = dict(job)
        result["location_match"] = location_label
        title = _normalise(job.get("title", ""))
        primary_hits = [term for term in profile.get("primary_title_keywords", []) if _normalise(term) in title]
        adjacent_hits = [term for term in profile.get("adjacent_title_keywords", []) if _normalise(term) in title]
        result["role_match_type"] = "primary" if primary_hits else "adjacent"
        result["match_score"] = score
        result["match_evidence"] = evidence
        ranked.append(result)

    return sorted(
        ranked,
        key=lambda item: (
            -int(item["match_score"]),
            item.get("company", "").casefold(),
            item.get("title", "").casefold(),
        ),
    )
