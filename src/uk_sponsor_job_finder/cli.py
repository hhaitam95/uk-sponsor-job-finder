"""Command-line entry point."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path

from .jobs import fetch_source_jobs
from .discovery import iso_now, parse_date, utc_now, write_json_atomic, normalise
from .matching import load_profile, rank_jobs
from .sponsors import filter_sponsor_rows, read_register, write_sponsors_csv, write_sponsors_json


DEFAULT_REGISTER = "SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv"


def _write_queue(path: str | Path, rows: list[dict[str, str]]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = [
        "sponsor_name", "town_city", "county", "licence_type_rating", "route",
        "official_website", "careers_url", "ats", "ats_board",
        "research_status", "last_checked", "notes",
    ]
    seen = set()
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            key = (
                row.get("Organisation Name", "").casefold(),
                row.get("Town/City", "").casefold(),
                row.get("County", "").casefold(),
            )
            if key in seen:
                continue
            seen.add(key)
            writer.writerow(
                {
                    "sponsor_name": row.get("Organisation Name", ""),
                    "town_city": row.get("Town/City", ""),
                    "county": row.get("County", ""),
                    "licence_type_rating": row.get("Type & Rating", ""),
                    "route": row.get("Route", ""),
                    "official_website": "",
                    "careers_url": "",
                    "ats": "",
                    "ats_board": "",
                    "research_status": "not_researched",
                    "last_checked": "",
                    "notes": "",
                }
            )


def _write_jobs_csv(path: str | Path, rows: list[dict]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = [
        "company", "sponsor_name", "relationship_note", "sponsor_register_location",
        "sponsor_register_type_rating", "sponsor_register_route", "sponsor_register_date",
        "sponsorship_caveat", "title", "role_match_type", "location",
        "location_match", "salary", "employment_type", "date_posted",
        "match_score", "url", "careers_source", "official_domain", "ats",
        "match_evidence",
    ]
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            output = dict(row)
            output["careers_source"] = row.get("source_url", "")
            output["match_evidence"] = "; ".join(row.get("match_evidence", []))
            writer.writerow(output)


def command_filter(args: argparse.Namespace) -> int:
    headers, all_rows = read_register(args.register)
    filtered = filter_sponsor_rows(all_rows)
    if args.format == "json":
        write_sponsors_json(args.out, filtered)
    else:
        write_sponsors_csv(args.out, headers, filtered)
    print(f"Register rows read: {len(all_rows):,}")
    print(f"A-rated Skilled Worker London-area records: {len(filtered):,}")
    print(f"Saved: {args.out}")
    return 0


def command_queue(args: argparse.Namespace) -> int:
    _, all_rows = read_register(args.register)
    filtered = filter_sponsor_rows(all_rows)
    _write_queue(args.out, filtered)
    print(f"Unique sponsor/location records queued: {len(filtered):,}")
    print(f"Saved: {args.out}")
    return 0


def command_scan(args: argparse.Namespace) -> int:
    config = json.loads(Path(args.sources).read_text(encoding="utf-8"))
    sources = config.get("sources", [])
    profile = load_profile(args.profile)

    all_jobs: list[dict] = []
    errors = 0
    out = Path(args.out)
    previous = json.loads(out.read_text(encoding="utf-8")) if out.exists() else []
    prior = {}
    for job in previous:
        prior.setdefault(normalise(job.get("sponsor_name", "")), []).append(job)
    cached = []

    def fetch(source):
        try:
            jobs = fetch_source_jobs(source)
            if source.get("ats") == "jsonld" and not jobs:
                raise ValueError("No structured job postings found; coverage unknown")
            return jobs, None
        except Exception as exc:
            return [], exc

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(fetch, sources))
    for source, (jobs, error) in zip(sources, results):
        name = source.get("company_name", source.get("sponsor_name", "unknown source"))
        try:
            if error is not None:
                raise error
            print(f"[OK] {name}: {len(jobs)} public postings")
            for job in jobs:
                job["sponsor_name"] = source.get("sponsor_name", "")
                job["relationship_note"] = source.get("relationship_note", "")
                job["official_domain"] = source.get("official_domain", "")
                job["sponsor_register_location"] = source.get("register_location", "")
                job["sponsor_register_type_rating"] = source.get("register_type_rating", "")
                job["sponsor_register_route"] = source.get("register_route", "")
                job["sponsor_register_date"] = source.get("register_date", "")
                job["sponsorship_caveat"] = source.get("sponsorship_caveat", "")
                job["last_verified_at"] = iso_now()
                job["scan_status"] = "current"
            all_jobs.extend(jobs)
        except Exception as exc:  # Network/source failures should not stop other boards.
            errors += 1
            print(f"[WARN] {name}: {exc}", file=sys.stderr)
            key = normalise(source.get("sponsor_name", ""))
            for job in prior.get(key, []):
                first_failed = job.get("first_failed_at") or iso_now()
                date = parse_date(job.get("last_verified_at")) or parse_date(first_failed)
                if date and date >= utc_now() - timedelta(days=7):
                    stale = dict(job, first_failed_at=first_failed, scan_status="stale")
                    caveat = source.get("sponsorship_caveat") or "Sponsor registration does not confirm sponsorship for this vacancy."
                    stale["sponsorship_caveat"] = caveat + " Listing has not been recently revalidated."
                    cached.append(stale)

    ranked = rank_jobs(
        all_jobs,
        profile,
        include_uk_remote=args.include_uk_remote,
        min_score=args.min_score,
    )
    ranked.extend(cached)
    ranked.sort(key=lambda job: (-int(job.get("match_score", 0)), job.get("title", "")))
    write_json_atomic(out, ranked)
    if args.csv:
        _write_jobs_csv(args.csv, ranked)

    print(f"Sources checked: {len(sources)}")
    print(f"Source errors: {errors}")
    print(f"Relevant London vacancies: {len(ranked)}")
    for job in ranked[:50]:
        print(
            f"[MATCH {job['match_score']:>3}] {job.get('company', '')} — "
            f"{job.get('title', '')} | {job.get('location', '')} | {job.get('url', '')}"
        )
    print(f"Saved JSON: {args.out}")
    if args.csv:
        print(f"Saved CSV: {args.csv}")
    return 0 if not errors else 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="sponsor-jobs",
        description="Find London-based vacancies at UK Skilled Worker sponsors.",
    )
    commands = parser.add_subparsers(dest="command", required=True)

    filter_parser = commands.add_parser(
        "filter-sponsors", help="Filter A-rated Skilled Worker sponsors in Greater London."
    )
    filter_parser.add_argument("--register", default=DEFAULT_REGISTER)
    filter_parser.add_argument("--out", default="reports/london-skilled-worker-a-sponsors.csv")
    filter_parser.add_argument("--format", choices=("csv", "json"), default="csv")
    filter_parser.set_defaults(func=command_filter)

    queue_parser = commands.add_parser(
        "build-queue", help="Create a queue for researching official company careers pages."
    )
    queue_parser.add_argument("--register", default=DEFAULT_REGISTER)
    queue_parser.add_argument("--out", default="reports/london-sponsor-careers-queue.csv")
    queue_parser.set_defaults(func=command_queue)

    scan_parser = commands.add_parser(
        "scan-jobs", help="Fetch mapped public careers feeds and rank matching vacancies."
    )
    scan_parser.add_argument("--sources", default="data/career_sources.json")
    scan_parser.add_argument("--profile", default="config/job_profile.json")
    scan_parser.add_argument("--out", default="reports/matching-jobs.json")
    scan_parser.add_argument("--csv", default="reports/matching-jobs.csv")
    scan_parser.add_argument("--min-score", type=int, default=30)
    scan_parser.add_argument(
        "--include-uk-remote",
        action="store_true",
        help="Also include roles explicitly marked as remote in the UK.",
    )
    scan_parser.set_defaults(func=command_scan)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
