"""Free bulk career-page discovery by joining sponsor names with public ATS directories.

Directory matches are leads, not verified legal-entity mappings. No paid
search, accounts, per-employer queries or guessed URLs are used here.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

from .discovery import detect_ats, iso_now, normalise, write_json_atomic
from .sponsors import filter_sponsor_rows, read_register

ATS_REV = "9672b1ca5a7efd38067076f268aa2554f98dafb9"
LASTROUND_REV = "2816bfadd65b7bbec23701dd036bcc7496c729db"
ATS_ROOT = f"https://raw.githubusercontent.com/kalil0321/ats-scrapers/{ATS_REV}/ats-companies"
LASTROUND_URL = (
    "https://raw.githubusercontent.com/fyrosofttech/lastroundai-hiring-data/"
    f"{LASTROUND_REV}/ats-directory/lastroundai-ats-company-directory-2026-08.csv"
)
ATS_FILES = (
    "adp applicantpro applitrack ashby avature bamboohr beisen beisen_legacy breezy "
    "bytedance careerplug catsone clearcompany cornerstone darwinbox dayforce eightfold "
    "feishu_hire gem greenhouse greeting gupy herp hireology hiringthing hrmos icims "
    "isolved_hire jazzhr jibe jobvite join_com keka lever manatal moka ninehire onlyfy "
    "oracle pageup pandape paycom paylocity peopleadmin personio phenom pinpoint "
    "recruitee recruiterbox rippling smartrecruiters softgarden successfactors talentbrew "
    "talentio talentsoft taleo taleo_enterprise teamtailor ukg varbi wantedly wintalent "
    "workable workday zoho_recruit"
).split()
SUPPORTED = {"greenhouse", "lever", "ashby", "smartrecruiters",
             "teamtailor", "recruitee", "workable", "workday"}
LEGAL_SUFFIX = re.compile(r"(?:\s+(?:limited|ltd|plc|llp|inc|incorporated|llc|corp|corporation|gmbh|bv|ag|sa|pty|l l c))+$")
GENERIC = {"group", "company", "services", "solutions", "technology", "technologies",
           "software", "consulting", "care", "healthcare", "management", "international",
           "global", "jobs", "careers", "recruitment", "uk", "london", "support"}


def legal_key(name):
    key = normalise(name)
    return LEGAL_SUFFIX.sub("", key).strip()


def brand_key(name):
    return re.sub(r"\s+(?:uk|u k|united kingdom)$", "", legal_key(name)).strip()


def valid_key(key):
    return key not in GENERIC and len(key.replace(" ", "")) >= 3


def read_csv_url(url):
    request = Request(url, headers={"User-Agent": "UKSponsorJobFinder/0.4", "Accept": "text/plain"})
    with urlopen(request, timeout=40) as response:
        payload = response.read(8 * 1024 * 1024 + 1)
    if len(payload) > 8 * 1024 * 1024:
        raise ValueError("Directory exceeds input size cap")
    return list(csv.DictReader(io.StringIO(payload.decode("utf-8-sig"), newline="")))


def directory_rows(rows, platform, source):
    for row in rows:
        name = (row.get("name") or row.get("company_name") or "").strip()
        url = (row.get("url") or "").strip()
        ats = platform
        if platform == "last-round":
            ats = (row.get("ats_vendor") or "").strip()
            slug = (row.get("board_slug") or "").strip()
            prefixes = {"greenhouse": "https://job-boards.greenhouse.io/",
                        "lever": "https://jobs.lever.co/", "ashby": "https://jobs.ashbyhq.com/"}
            if ats not in prefixes or not slug or "/" in slug:
                continue
            url = prefixes[ats] + quote(slug, safe="")
        try:
            parsed = urlsplit(url)
            if (parsed.scheme != "https" or not parsed.hostname or parsed.username
                    or parsed.password or parsed.port not in {None, 443}):
                continue
            detected, board = detect_ats(url)
        except ValueError:
            continue
        if not name or not valid_key(legal_key(name)):
            continue
        if ats in SUPPORTED:
            # Never send supported adapter requests to a guessed or mismatched board.
            if detected != ats or not board:
                continue
        else:
            board = ""
        yield {"name": name, "url": url, "ats": ats, "board": board, "source": source}


def load_directories():
    specs = [(ats, f"{ATS_ROOT}/{ats}.csv", "ATS Scrapers") for ats in ATS_FILES]
    specs.append(("last-round", LASTROUND_URL, "LastRound AI"))

    def fetch(spec):
        platform, url, source = spec
        try:
            return list(directory_rows(read_csv_url(url), platform, source)), None
        except (OSError, ValueError, UnicodeError) as exc:
            return [], f"{platform}: {exc}"

    rows, failures = [], []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for records, failure in pool.map(fetch, specs):
            rows.extend(records)
            if failure:
                failures.append(failure)
                print(f"[WARN] {failure}", file=sys.stderr)
    if not rows:
        raise RuntimeError("No directory records downloaded; previous discovery state unchanged")
    return rows, failures


def build_index(rows):
    exact, legal, brand = defaultdict(list), defaultdict(list), defaultdict(list)
    for row in rows:
        for index, key in ((exact, normalise(row["name"])), (legal, legal_key(row["name"])),
                           (brand, brand_key(row["name"]))):
            if valid_key(key):
                index[key].append(row)
    return exact, legal, brand


def candidate_rows(name, indexes):
    exact, legal, brand = indexes
    rows = exact.get(normalise(name), [])
    score, method = 72, "exact normalized employer name"
    if not rows:
        rows = legal.get(legal_key(name), [])
        score, method = 65, "name match after removing legal suffix"
    if not rows:
        rows = brand.get(brand_key(name), [])
        score, method = 50, "name match after removing UK and legal suffix; review required"
    if not rows:
        return []
    # Short/generic names and multiple distinct legal names are especially
    # ambiguous. Preserve leads, but do not auto-scan on name evidence alone.
    if len(brand_key(name).replace(" ", "")) < 4 or len({legal_key(r["name"]) for r in rows}) > 1:
        score = min(score, 50)
    by_url = {}
    for row in rows:
        url = row["url"]
        if url in by_url:
            sources = by_url[url]["directory_sources"]
            if row["source"] not in sources:
                sources.append(row["source"])
            continue
        by_url[url] = {
            "candidate_url": url, "candidate_type": "ats_board",
            "ats": row["ats"], "ats_board": row["board"], "official_domain": "",
            "result_title": row["name"], "result_url": url,
            "snippet": "", "confidence": "medium" if score >= 55 else "low",
            "confidence_score": score, "reasons": [method, "unverified public ATS directory match"],
            "directory_sources": [row["source"]],
        }
    return sorted(by_url.values(), key=lambda c: (
        c["confidence_score"], c["ats"] in SUPPORTED,
        bool(re.search(r"(?:/|[-_])(?:uk|united[-_]kingdom)(?:/|[-_]|$)", c["candidate_url"], re.I)),
        len(c["directory_sources"]), c["candidate_url"]
    ), reverse=True)


def merge_candidates(sponsor_names, rows, checked, configured_names=()):
    indexes = build_index(rows)
    mapped = {normalise(n) for n in configured_names}
    names = {normalise(n): n for n in sponsor_names if normalise(n)}
    matched, new, improved, supported, review_only = 0, 0, 0, 0, 0
    now = iso_now()
    for key, name in sorted(names.items()):
        if key in mapped:
            continue
        candidates = candidate_rows(name, indexes)
        if not candidates:
            continue
        matched += 1
        if any(c["ats"] in SUPPORTED and c["confidence_score"] >= 55 for c in candidates):
            supported += 1
        else:
            review_only += 1
        old = checked.get(key, {})
        old_candidate = old.get("candidate") or {}
        # Prefer existing strong search mappings; never overwrite manually mapped sources.
        combined = [*candidates, old_candidate, *old.get("alternatives", [])]
        unique = {}
        for candidate in combined:
            url = candidate.get("candidate_url")
            if url and (url not in unique or candidate.get("confidence_score", 0) > unique[url].get("confidence_score", 0)):
                unique[url] = candidate
        ranked = sorted(unique.values(), key=lambda c: (
            c.get("confidence_score", 0), c.get("ats") in SUPPORTED
        ), reverse=True)
        if not old_candidate:
            new += 1
        elif ranked[0]["candidate_url"] != old_candidate.get("candidate_url"):
            improved += 1
        record = dict(old, sponsor_name=name, status="candidate_found",
                      candidate=ranked[0], alternatives=ranked[1:4],
                      verification_status="needs_human_review", bulk_imported_at=now)
        record.setdefault("last_checked", now)
        record.pop("search_results", None)
        checked[key] = record
    return {"unique_sponsor_names": len(names), "configured_sponsors": len(mapped.intersection(names)),
            "directory_rows": len(rows), "directory_matches": matched, "new_candidates": new,
            "improved_candidates": improved, "supported_feed_matches": supported,
            "review_only_matches": review_only,
            "directory_unmatched": len(names) - len(mapped.intersection(names)) - matched}


def bulk_discover(register, state_path, output_path, summary_path, configured_path):
    started = time.monotonic()
    _, register_rows = read_register(register)
    sponsors = filter_sponsor_rows(register_rows)
    names = [r["Organisation Name"] for r in sponsors]
    state_file, configured_file = Path(state_path), Path(configured_path)
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {"checked": {}}
    configured = json.loads(configured_file.read_text(encoding="utf-8")).get("sources", []) if configured_file.exists() else []
    rows, failures = load_directories()
    summary = merge_candidates(names, rows, state["checked"], [r.get("sponsor_name", "") for r in configured])
    summary.update(sponsor_register_records=len(sponsors), directory_failures=failures,
                   finished_at=iso_now(), elapsed_seconds=round(time.monotonic() - started, 2),
                   source_revisions={"ats_scrapers": ATS_REV, "last_round": LASTROUND_REV})
    state["updated_at"] = summary["finished_at"]
    state["register_file"] = Path(register).name
    valid_names = {normalise(n) for n in names}
    mapped = {normalise(r.get("sponsor_name", "")) for r in configured}
    records = sorted((r for k, r in state["checked"].items() if k in valid_names and k not in mapped),
                     key=lambda r: (r.get("status") != "candidate_found", r.get("sponsor_name", "").casefold()))
    write_json_atomic(state_file, state)
    write_json_atomic(Path(output_path), records)
    write_json_atomic(Path(summary_path), summary)
    print(json.dumps(summary, indent=2))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--register", required=True)
    parser.add_argument("--state", default="data/discovery_state.json")
    parser.add_argument("--out", default="docs/data/discovery-candidates.json")
    parser.add_argument("--summary", default="data/bulk_discovery_summary.json")
    parser.add_argument("--configured", default="data/career_sources.json")
    args = parser.parse_args()
    bulk_discover(args.register, args.state, args.out, args.summary, args.configured)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
