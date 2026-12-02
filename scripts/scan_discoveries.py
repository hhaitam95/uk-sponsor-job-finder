"""Scan ATS boards discovered by search without treating the employer mapping as verified."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from uk_sponsor_job_finder.jobs import fetch_source_jobs
from uk_sponsor_job_finder.matching import load_profile, rank_jobs
from uk_sponsor_job_finder.discovery import load_json

SUPPORTED_DISCOVERY_ATS = {
    "greenhouse", "lever", "ashby", "smartrecruiters",
    "teamtailor", "recruitee", "workable",
}


def scan(candidates_path: str, profile_path: str, output_path: str, min_score: int = 30) -> list[dict]:
    candidates = load_json(Path(candidates_path), [])
    profile = load_profile(profile_path)
    collected: list[dict] = []
    errors = 0
    checked = 0

    for record in candidates:
        candidate = record.get("candidate") or {}
        confidence = candidate.get("confidence_score", 0)
        ats = candidate.get("ats", "")
        candidate_type = candidate.get("candidate_type", "")
        if record.get("status") != "candidate_found" or confidence < 55:
            continue
        if ats not in SUPPORTED_DISCOVERY_ATS and candidate_type != "careers_page":
            continue

        source_ats = ats if ats in SUPPORTED_DISCOVERY_ATS else "jsonld"
        source = {
            "company_name": record.get("sponsor_name", ""),
            "board": candidate.get("ats_board", ""),
            "ats": source_ats,
            "careers_url": candidate.get("candidate_url", ""),
        }
        try:
            jobs = fetch_source_jobs(source)
            checked += 1
            for job in jobs:
                job["sponsor_name"] = record.get("sponsor_name", "")
                job["relationship_note"] = (
                    "Discovered by automated search; public brand and UK employing entity "
                    "have not yet been human-verified."
                )
                job["sponsorship_caveat"] = (
                    "Unverified discovery: this careers board may belong to a related brand "
                    "or group company. Confirm the UK employing entity and vacancy-specific "
                    "sponsorship before relying on this lead."
                )
                job["discovery_confidence"] = candidate.get("confidence", "medium")
                job["source_type"] = "discovery"
            collected.extend(jobs)
            print(f"[OK] {record.get('sponsor_name')}: {len(jobs)} discovered-board postings")
        except Exception as exc:
            errors += 1
            print(f"[WARN] {record.get('sponsor_name')}: {exc}", file=sys.stderr)

    ranked = rank_jobs(collected, profile, min_score=min_score)
    for job in ranked:
        job["source_type"] = "discovery"
        job["sponsorship_caveat"] = (
            "Unverified discovery: this careers board may belong to a related brand or group "
            "company. Confirm the UK employing entity and vacancy-specific sponsorship before "
            "relying on this lead."
        )

    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(ranked, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Candidate feeds checked: {checked:,}")
    print(f"Feed errors: {errors:,}")
    print(f"Relevant London vacancies from unverified discoveries: {len(ranked):,}")
    print(f"Saved: {output}")
    return ranked


def main() -> int:
    parser = argparse.ArgumentParser(description="Scan supported careers boards found by discovery.")
    parser.add_argument("--candidates", default="docs/data/discovery-candidates.json")
    parser.add_argument("--profile", default="config/job_profile.json")
    parser.add_argument("--out", default="docs/data/discovery-jobs.json")
    parser.add_argument("--min-score", type=int, default=30)
    args = parser.parse_args()
    scan(args.candidates, args.profile, args.out, args.min_score)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
