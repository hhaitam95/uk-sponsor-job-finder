"""Build the JSON payload consumed by the static Bootstrap dashboard."""
from __future__ import annotations

import argparse
import csv
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from uk_sponsor_job_finder.sponsors import filter_sponsor_rows, read_register


def norm(value: str) -> str:
    return " ".join((value or "").casefold().replace("&", "and").split())


def load_json(path: str | Path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def load_csv(path: str | Path) -> list[dict[str, str]]:
    file = Path(path)
    if not file.exists():
        return []
    with file.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def build(args) -> dict:
    _, all_rows = read_register(args.register)
    register_rows = filter_sponsor_rows(all_rows)

    source_config = load_json(args.sources, {"sources": []})
    sources = source_config.get("sources", [])
    source_by_sponsor = {norm(item.get("sponsor_name", "")): item for item in sources}

    discovery_records = load_json(args.discoveries, [])
    discovery_by_sponsor = {
        norm(item.get("sponsor_name", "")): item
        for item in discovery_records
        if item.get("sponsor_name")
    }

    auto_jobs = load_json(args.jobs, [])
    discovery_jobs = load_json(args.discovery_jobs, [])
    manual_rows = load_csv(args.manual_leads)
    all_scanned_jobs = auto_jobs + discovery_jobs

    auto_by_sponsor = Counter(norm(item.get("sponsor_name", "")) for item in all_scanned_jobs)
    manual_by_sponsor = Counter(norm(item.get("sponsor_legal_entity", "")) for item in manual_rows)

    sponsors = []
    for row in register_rows:
        name = row.get("Organisation Name", "")
        key = norm(name)
        configured = source_by_sponsor.get(key, {})
        discovery = discovery_by_sponsor.get(key, {})
        candidate = discovery.get("candidate") or {}

        if configured:
            careers_status = "source_configured"
            careers_url = configured.get("careers_url", "")
            company_name = configured.get("company_name", name)
            ats = configured.get("ats", "")
            confidence = "configured"
            last_checked = configured.get("register_date", "")
        elif candidate:
            careers_status = "candidate_found"
            careers_url = candidate.get("candidate_url", "")
            company_name = ""
            ats = candidate.get("ats", "")
            confidence = candidate.get("confidence", "low")
            last_checked = discovery.get("last_checked", "")
        elif manual_by_sponsor[key]:
            careers_status = "manual_lead"
            careers_url = ""
            company_name = ""
            ats = ""
            confidence = ""
            last_checked = ""
        else:
            careers_status = "needs_research"
            careers_url = ""
            company_name = ""
            ats = ""
            confidence = ""
            last_checked = discovery.get("last_checked", "")

        sponsors.append({
            "sponsor_name": name,
            "town_city": row.get("Town/City", ""),
            "county": row.get("County", ""),
            "licence_type_rating": row.get("Type & Rating", ""),
            "route": row.get("Route", ""),
            "company_name": company_name,
            "careers_status": careers_status,
            "careers_url": careers_url,
            "ats": ats,
            "discovery_confidence": confidence,
            "last_checked": last_checked,
            "matching_job_count": auto_by_sponsor[key] + manual_by_sponsor[key],
            "discovery_snippet": candidate.get("snippet", ""),
            "discovery_reason": "; ".join(candidate.get("reasons", [])),
            "relationship_note": configured.get("relationship_note", ""),
        })

    jobs = []
    for job in all_scanned_jobs:
        source_type = job.get("source_type", "automated")
        jobs.append({
            "company": job.get("company", ""),
            "sponsor_name": job.get("sponsor_name", ""),
            "title": job.get("title", ""),
            "location": job.get("location", ""),
            "salary": job.get("salary", ""),
            "date_posted": job.get("date_posted", ""),
            "url": job.get("url", ""),
            "careers_source": job.get("source_url", ""),
            "ats": job.get("ats", ""),
            "match_score": job.get("match_score", 0),
            "role_match_type": job.get("role_match_type", ""),
            "match_evidence": job.get("match_evidence", []),
            "fit_note": "",
            "priority": "Discovered feed · unverified" if source_type == "discovery" else "Automated match",
            "source_type": source_type,
            "sponsorship_caveat": job.get(
                "sponsorship_caveat",
                "Sponsor-register listing does not confirm sponsorship for this vacancy.",
            ),
            "relationship_note": job.get("relationship_note", ""),
            "last_verified_at": job.get("last_verified_at", ""),
            "scan_status": job.get("scan_status", ""),
        })

    for job in manual_rows:
        jobs.append({
            "company": job.get("company", ""),
            "sponsor_name": job.get("sponsor_legal_entity", ""),
            "title": job.get("job_title", ""),
            "location": job.get("location", ""),
            "salary": job.get("salary", ""),
            "date_posted": "",
            "url": job.get("job_url", ""),
            "careers_source": job.get("official_careers_source", ""),
            "ats": "manual research",
            "match_score": None,
            "role_match_type": "",
            "match_evidence": [],
            "fit_note": job.get("fit_note", ""),
            "priority": job.get("priority", "Manually researched"),
            "source_type": "manual",
            "sponsorship_caveat": job.get(
                "sponsorship_caveat",
                "Sponsor-register listing does not confirm sponsorship for this vacancy.",
            ),
            "relationship_note": "Manually researched lead; confirm the employing legal entity and vacancy-specific sponsorship.",
        })

    # Avoid showing the same vacancy twice if it appears in more than one source.
    unique_jobs = {}
    for job in jobs:
        key = job.get("url") or (
            norm(job.get("sponsor_name", "")),
            norm(job.get("title", "")),
            norm(job.get("location", "")),
        )
        unique_jobs.setdefault(key, job)
    jobs = list(unique_jobs.values())
    jobs.sort(
        key=lambda item: (
            item.get("source_type") == "manual",
            -int(item.get("match_score") or 0),
            item.get("company", "").casefold(),
            item.get("title", "").casefold(),
        )
    )

    statuses = Counter(item["careers_status"] for item in sponsors)
    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    return {
        "generated_at": generated_at,
        "register_file": Path(args.register).name,
        "summary": {
            "total_sponsors": len(sponsors),
            "configured_sources": statuses["source_configured"],
            "candidate_pages": statuses["candidate_found"],
            "manual_lead_sponsors": statuses["manual_lead"],
            "needs_research": statuses["needs_research"],
            "matching_jobs": len(jobs),
            "automated_matches": sum(1 for job in jobs if job["source_type"] == "automated"),
            "discovery_matches": sum(1 for job in jobs if job["source_type"] == "discovery"),
            "manual_leads": sum(1 for job in jobs if job["source_type"] == "manual"),
        },
        "sponsors": sponsors,
        "jobs": jobs,
        "discovery_candidates": [
            item for item in discovery_records if item.get("candidate")
        ],
        "discovery_note": (
            "Discovered pages and jobs are suggestions, not verified company mappings. "
            "Confirm the public brand and UK employing entity before relying on them."
        ),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Build static site dashboard JSON.")
    parser.add_argument("--register", required=True)
    parser.add_argument("--sources", default="data/career_sources.json")
    parser.add_argument("--jobs", default="docs/data/matching-jobs.json")
    parser.add_argument("--discovery-jobs", default="docs/data/discovery-jobs.json")
    parser.add_argument("--manual-leads", default="data/manual_job_leads_2026-12-02.csv")
    parser.add_argument("--discoveries", default="docs/data/discovery-candidates.json")
    parser.add_argument("--out", default="docs/data/dashboard.json")
    args = parser.parse_args()
    payload = build(args)
    output = Path(args.out)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Dashboard sponsors: {payload['summary']['total_sponsors']:,}")
    print(f"Career sources configured: {payload['summary']['configured_sources']:,}")
    print(f"Discovered candidates: {payload['summary']['candidate_pages']:,}")
    print(f"Relevant vacancies/leads: {payload['summary']['matching_jobs']:,}")
    print(f"Saved dashboard data: {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
