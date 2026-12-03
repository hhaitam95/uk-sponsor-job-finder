"""Incrementally scan discovered public careers feeds, with durable per-source state."""
from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from uk_sponsor_job_finder.jobs import fetch_source_jobs
from uk_sponsor_job_finder.matching import load_profile, rank_jobs
from uk_sponsor_job_finder.discovery import (
    RequestPacer, iso_now, normalise, parse_date, utc_now, write_json_atomic,
)

SUPPORTED_DISCOVERY_ATS = {
    "greenhouse", "lever", "ashby", "smartrecruiters",
    "teamtailor", "recruitee", "workable", "workday",
}

CAVEAT = (
    "Unverified discovery: this careers board may belong to a related brand or "
    "group company. Confirm the UK employing entity and vacancy-specific sponsorship "
    "before relying on this lead."
)


def source_queue(candidates, configured):
    """Select one supported source per sponsor and avoid repeatedly fetching shared boards."""
    mapped = {normalise(row.get("sponsor_name", "")) for row in configured}
    sources = {}
    for record in candidates:
        name = record.get("sponsor_name", "")
        if not name or normalise(name) in mapped or record.get("status") != "candidate_found":
            continue
        options = [record.get("candidate") or {}, *record.get("alternatives", [])]
        for candidate in options:
            if candidate.get("confidence_score", 0) < 55:
                continue
            ats = candidate.get("ats", "")
            if ats not in SUPPORTED_DISCOVERY_ATS:
                if candidate.get("candidate_type") != "careers_page":
                    continue
                ats = "jsonld"
            url = candidate.get("candidate_url", "")
            parsed = urlsplit(url)
            if parsed.scheme not in {"http", "https"} or not parsed.hostname:
                continue
            board = candidate.get("ats_board", "")
            if ats != "jsonld" and not board:
                continue
            key = (f"{ats}:{parsed.hostname}:{board.casefold()}" if ats != "jsonld" else
                   urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), parsed.query, "")))
            score = candidate.get("confidence_score", 0)
            source = {
                "company_name": name, "sponsor_name": name, "board": board,
                "ats": ats, "careers_url": url,
                "discovery_confidence": candidate.get("confidence", "medium"),
                "confidence_score": score,
                "region": "eu" if parsed.hostname == "jobs.eu.lever.co" else "global",
            }
            previous = sources.get(key)
            if previous is None or previous["confidence_score"] < score:
                sources[key] = source
            break
    return sources


def scan(candidates_path: str, profile_path: str, output_path: str, min_score: int = 30,
         *, state_path: str = "data/discovery_scan_state.json",
         configured_path: str = "data/career_sources.json", workers: int = 8,
         limit: int = 1000, interval_hours: int = 24, stale_days: int = 7) -> list[dict]:
    if not 1 <= workers <= 32 or limit < 0 or interval_hours <= 0 or stale_days <= 0:
        raise ValueError("Invalid scan settings")
    candidates = json.loads(Path(candidates_path).read_text(encoding="utf-8"))
    configured_file = Path(configured_path)
    configured = json.loads(configured_file.read_text(encoding="utf-8")).get("sources", []) if configured_file.exists() else []
    profile = load_profile(profile_path)
    state_file = Path(state_path)
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {"sources": {}}
    cache = state["sources"]
    sources = source_queue(candidates, configured)
    # Retire sources that are no longer in the candidate registry.
    cache = {key: value for key, value in cache.items() if key in sources}
    state["sources"] = cache
    now = utc_now()
    due = []
    for key, source in sources.items():
        old = cache.get(key, {})
        checked = parse_date(old.get("last_success"))
        retry = parse_date(old.get("retry_after"))
        if retry and retry > now:
            continue
        if not checked or checked <= now - timedelta(hours=interval_hours) or old.get("source") != source:
            due.append(key)
    due.sort(key=lambda key: (cache.get(key, {}).get("last_attempted", ""), key))
    pacer = RequestPacer(4)

    def fetch(key):
        source = sources[key]
        pacer.wait()
        try:
            jobs = fetch_source_jobs(source)
            if not isinstance(jobs, list):
                raise ValueError("Invalid source response")
            # An empty shallow HTML crawl is not proof that the board has no jobs.
            if source["ats"] == "jsonld" and not jobs:
                raise ValueError("No structured job postings found; coverage unknown")
            return key, jobs, None
        except Exception as exc:
            return key, None, str(exc)[:300]

    def checkpoint():
        state["updated_at"] = iso_now()
        write_json_atomic(state_file, state)

    checked_count = errors = 0
    selected = due[:limit]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for offset in range(0, len(selected), workers * 4):
            for key, jobs, error in pool.map(fetch, selected[offset:offset + workers * 4]):
                source = sources[key]
                old = cache.setdefault(key, {})
                old["last_attempted"] = iso_now()
                if error is not None:
                    errors += 1
                    failures = old.get("failures", 0) + 1
                    old.update(failures=failures, error=error,
                               retry_after=(utc_now() + timedelta(hours=min(48, 2 ** min(failures, 5)))).isoformat())
                    print(f"[WARN] {source['company_name']}: {error}", file=sys.stderr)
                    continue
                checked_count += 1
                for job in jobs:
                    job.update(sponsor_name=source["sponsor_name"], source_type="discovery",
                               discovery_confidence=source["discovery_confidence"],
                               relationship_note="Automatically discovered employer mapping; not human-verified.",
                               sponsorship_caveat=CAVEAT)
                ranked = rank_jobs(jobs, profile, min_score=min_score)
                # Store only relevant jobs, not entire descriptions or raw worldwide feeds.
                for job in ranked:
                    job.pop("description", None)
                old.update(source=source, jobs=ranked, last_success=iso_now(), failures=0)
                old.pop("error", None)
                old.pop("retry_after", None)
                print(f"[OK] {source['company_name']}: {len(jobs)} postings, {len(ranked)} matches")
            checkpoint()
    checkpoint()

    # Publish cached matches during transient failures, with explicit freshness
    # metadata; hide very stale records until the source can be checked again.
    collected = {}
    for key, old in cache.items():
        success = parse_date(old.get("last_success"))
        if not success or success < now - timedelta(days=stale_days):
            continue
        for job in old.get("jobs", []):
            result = dict(job, last_verified_at=old["last_success"],
                          scan_status="stale" if old.get("error") or success < now - timedelta(hours=interval_hours) else "current")
            if result["scan_status"] == "stale":
                result["sponsorship_caveat"] = CAVEAT + " Listing has not been recently revalidated."
            key_url = result.get("url") or (result.get("sponsor_name"), result.get("title"), result.get("location"))
            collected.setdefault(key_url, result)
    ranked = sorted(collected.values(), key=lambda job: (-job["match_score"], job.get("title", "")))
    write_json_atomic(Path(output_path), ranked)
    print(f"Eligible sources: {len(sources):,}; due: {len(due):,}; checked: {checked_count:,}; errors: {errors:,}; published: {len(ranked):,}")
    return ranked


def main() -> int:
    parser = argparse.ArgumentParser(description="Incremental scan of discovered career sources.")
    parser.add_argument("--candidates", default="docs/data/discovery-candidates.json")
    parser.add_argument("--profile", default="config/job_profile.json")
    parser.add_argument("--out", default="docs/data/discovery-jobs.json")
    parser.add_argument("--state", default="data/discovery_scan_state.json")
    parser.add_argument("--configured", default="data/career_sources.json")
    parser.add_argument("--min-score", type=int, default=30)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--limit", type=int, default=1000)
    parser.add_argument("--interval-hours", type=int, default=24)
    args = parser.parse_args()
    scan(args.candidates, args.profile, args.out, args.min_score, state_path=args.state,
         configured_path=args.configured, workers=args.workers, limit=args.limit,
         interval_hours=args.interval_hours)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
