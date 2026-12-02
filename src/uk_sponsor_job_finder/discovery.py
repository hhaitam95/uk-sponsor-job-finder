"""Discover candidate employer websites and careers pages using public web search.

Results are deliberately unverified: the Home Office register lists legal entities,
while a search result may represent a parent brand, affiliate, or unrelated namesake.
Only manually approved mappings belong in data/career_sources.json.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen

from .sponsors import filter_sponsor_rows, read_register

USER_AGENT = "LondonSponsorJobFinder/0.2 (+https://github.com/hhaitam95/uk-sponsor-job-finder)"
SEARCH_ENDPOINT = "https://www.bing.com/search"
ATS_HOSTS = {
    "greenhouse": {"boards.greenhouse.io", "job-boards.greenhouse.io"},
    "lever": {"jobs.lever.co"},
    "ashby": {"jobs.ashbyhq.com"},
    "smartrecruiters": {"careers.smartrecruiters.com", "jobs.smartrecruiters.com"},
    "workable": {"apply.workable.com"},
    "workday": set(),
    "teamtailor": set(),
    "recruitee": set(),
}
GENERIC_TOKENS = {
    "uk", "united", "kingdom", "limited", "ltd", "plc", "llp", "inc", "incorporated",
    "corporation", "corp", "company", "co", "group", "holdings", "holding",
    "international", "europe", "european", "services", "service", "technology",
    "technologies", "systems", "software", "solutions", "global", "the", "of",
    "and", "for", "bv", "b.v", "gmbh", "sarl", "sa", "ag", "lp", "llc",
}
CAREER_TERMS = ("career", "careers", "job", "jobs", "vacanc", "work-with-us", "join-us", "opportunit")
AGGREGATOR_HOSTS = {
    "linkedin.com", "indeed.com", "glassdoor.com", "totaljobs.com", "reed.co.uk",
    "ziprecruiter.com", "monster.com", "talent.com", "jooble.org", "adzuna.co.uk",
    "simplyhired.com", "jobrapido.com", "bebee.com",
}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().replace(microsecond=0).isoformat()


def normalise(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (value or "").casefold()).strip()


def meaningful_tokens(company_name: str) -> list[str]:
    return [
        token for token in normalise(company_name).split()
        if len(token) >= 3 and token not in GENERIC_TOKENS
    ]


def free_search(query: str) -> list[dict[str, str]]:
    """Fetch public Bing RSS search results without an API key or paid service.

    This is a best-effort use of the public RSS-formatted search page, not a
    supported search API. It can be throttled or change without notice.
    """
    params = urlencode({
        "q": query,
        "format": "rss",
        "count": 10,
        "cc": "gb",
        "setlang": "en-GB",
    })
    request = Request(
        f"{SEARCH_ENDPOINT}?{params}",
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        },
    )
    with urlopen(request, timeout=30) as response:
        payload = response.read()
    return parse_rss_results(payload)


def parse_rss_results(payload: bytes) -> list[dict[str, str]]:
    """Parse RSS result items from a search-engine response."""
    root = ET.fromstring(payload)
    results = []
    for item in root.findall(".//item"):
        results.append({
            "title": item.findtext("title", default="").strip(),
            "url": item.findtext("link", default="").strip(),
            "snippet": item.findtext("description", default="").strip(),
        })
    return [item for item in results if item["url"]]


def detect_ats(url: str) -> tuple[str, str]:
    parsed = urlsplit(url)
    host = (parsed.hostname or "").casefold()
    path = [part for part in parsed.path.split("/") if part]
    for ats, hosts in ATS_HOSTS.items():
        if host in hosts and path:
            return ats, path[0]
    if host.endswith(".myworkdayjobs.com") and path:
        return "workday", path[0]
    if host.endswith(".teamtailor.com") and path:
        return "teamtailor", host.split(".")[0]
    if host.endswith(".recruitee.com") and path:
        return "recruitee", host.split(".")[0]
    return "", ""


def _is_aggregator(host: str) -> bool:
    return any(host == item or host.endswith("." + item) for item in AGGREGATOR_HOSTS)


def _clean_url(url: str) -> str:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return ""
    # Drop tracking parameters and fragments from candidate links.
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


def _candidate_for_result(company_name: str, result: dict[str, str]) -> dict | None:
    url = _clean_url(result.get("url", ""))
    if not url:
        return None
    parsed = urlsplit(url)
    host = (parsed.hostname or "").casefold()
    if _is_aggregator(host):
        return None

    ats, board = detect_ats(url)
    title = result.get("title", "")
    snippet = result.get("snippet", "")
    path_text = parsed.path.casefold()
    career_signal = any(term in path_text or term in title.casefold() for term in CAREER_TERMS)
    tokens = meaningful_tokens(company_name)
    haystack = " ".join((host, path_text, title.casefold(), snippet.casefold()))
    matched_tokens = [
        token for token in tokens
        if re.search(rf"\b{re.escape(token)}\b", haystack)
    ]
    host_match = [
        token for token in tokens
        if re.search(rf"\b{re.escape(token)}\b", host)
    ]

    # Relevance is intentionally conservative. A generic search result must not
    # become a company mapping merely because the sponsor name is common.
    if not matched_tokens:
        return None

    score = 20 + min(30, len(matched_tokens) * 15)
    reasons = [f"company-name match: {', '.join(matched_tokens[:4])}"]
    if host_match:
        score += 15
        reasons.append(f"company token in host: {', '.join(host_match[:3])}")
    if career_signal or ats:
        score += 20
        reasons.append("careers/jobs page or recruitment platform detected")
    if ats:
        score += 15
        reasons.append(f"recognised ATS: {ats}")
    if len(host.split(".")) >= 3 and ats:
        score += 5

    if ats:
        if ats == "greenhouse":
            candidate_url = f"https://{host}/{board}"
        elif ats == "lever":
            candidate_url = f"https://jobs.lever.co/{board}"
        elif ats == "ashby":
            candidate_url = f"https://jobs.ashbyhq.com/{board}"
        elif ats == "smartrecruiters":
            candidate_url = f"https://{host}/{board}"
        else:
            candidate_url = url
        candidate_type = "ats_board"
        official_domain = ""
    else:
        candidate_url = url
        candidate_type = "careers_page" if career_signal else "company_site"
        official_domain = host.removeprefix("www.")

    confidence = "high" if score >= 75 else "medium" if score >= 55 else "low"
    return {
        "candidate_url": candidate_url,
        "candidate_type": candidate_type,
        "ats": ats or "unknown",
        "ats_board": board,
        "official_domain": official_domain,
        "result_title": title,
        "result_url": url,
        "snippet": snippet[:500],
        "confidence": confidence,
        "confidence_score": min(100, score),
        "reasons": reasons,
    }


def discover_one(company_name: str, results: list[dict[str, str]]) -> dict:
    candidates = [
        candidate
        for result in results
        if (candidate := _candidate_for_result(company_name, result)) is not None
    ]
    # Prefer a supported job-board URL, then a clearly labelled careers page,
    # then a company home page. Never elevate this heuristic to verified status.
    candidates.sort(
        key=lambda item: (
            item["confidence_score"],
            item["candidate_type"] == "ats_board",
            item["candidate_type"] == "careers_page",
        ),
        reverse=True,
    )
    return {
        "sponsor_name": company_name,
        "status": "candidate_found" if candidates else "not_found",
        "last_checked": iso_now(),
        "candidate": candidates[0] if candidates else None,
        "alternatives": candidates[1:4],
        "search_results": results[:5],
        "verification_status": "needs_human_review",
    }


def load_json(path: Path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def discover_register(
    register_path: str | Path,
    state_path: str | Path,
    output_path: str | Path,
    *,
    limit: int = 25,
    recheck_days: int = 30,
    refresh: bool = False,
) -> tuple[int, int]:
    state_file = Path(state_path)
    output_file = Path(output_path)
    state = load_json(state_file, {"checked": {}})
    checked = state.setdefault("checked", {})

    _, all_rows = read_register(register_path)
    sponsors = filter_sponsor_rows(all_rows)
    pending = []
    priority_metadata = {}
    priority_path = Path("data/priority_sponsors.csv")
    if priority_path.exists():
        with priority_path.open("r", encoding="utf-8-sig", newline="") as handle:
            for priority_row in csv.DictReader(handle):
                priority_metadata[normalise(priority_row.get("sponsor_name", ""))] = {
                    "priority": priority_row.get("priority", "normal"),
                    "sector_hint": priority_row.get("sector_hint", ""),
                }
    mapped = {
        normalise(row.get("sponsor_name", ""))
        for row in load_json(Path("data/career_sources.json"), {}).get("sources", [])
    }
    cutoff = utc_now() - timedelta(days=recheck_days)
    for row in sponsors:
        name = row.get("Organisation Name", "").strip()
        key_name = normalise(name)
        if not name or key_name in mapped:
            continue
        old = checked.get(key_name, {})
        last_checked = old.get("last_checked", "")
        try:
            last_date = datetime.fromisoformat(last_checked.replace("Z", "+00:00"))
        except (ValueError, AttributeError):
            last_date = None
        if not refresh and last_date and last_date >= cutoff:
            continue
        metadata = priority_metadata.get(key_name, {})
        priority_label = metadata.get("priority", "normal").casefold()
        priority_rank = 0 if priority_label == "high" else 1 if priority_label == "medium" else 2
        pending.append((priority_rank, name))

    attempted = 0
    errors = 0
    for _, name in sorted(pending, key=lambda item: (item[0], item[1].casefold()))[:max(0, limit)]:
        query = f'"{name}" official company website careers jobs'
        try:
            results = free_search(query)
            record = discover_one(name, results)
            record["search_query"] = query
            record["search_provider"] = "Bing RSS (public, no API key)"
            record.update(priority_metadata.get(normalise(name), {}))
            checked[normalise(name)] = record
            attempted += 1
            print(f"[{record['status']}] {name}")
            # Be polite to the public search endpoint. If it throttles us, the
            # failed sponsor remains eligible for the next run.
            time.sleep(2)
        except (HTTPError, URLError, TimeoutError, ValueError, ET.ParseError) as exc:
            errors += 1
            print(f"[WARN] {name}: {exc}", file=sys.stderr)

    state["updated_at"] = iso_now()
    state["register_file"] = Path(register_path).name
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")

    records = sorted(
        checked.values(),
        key=lambda item: (
            item.get("status", "") != "candidate_found",
            item.get("sponsor_name", "").casefold(),
        ),
    )
    output_file.parent.mkdir(parents=True, exist_ok=True)
    output_file.write_text(json.dumps(records, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"London sponsors in register: {len(sponsors):,}")
    print(f"Searches attempted this run: {attempted:,}")
    print(f"Search errors: {errors:,}")
    print(f"Cached candidates: {sum(item.get('status') == 'candidate_found' for item in records):,}")
    print(f"Saved candidates: {output_file}")
    return attempted, errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Discover candidate company careers pages.")
    parser.add_argument("--register", required=True)
    parser.add_argument("--state", default="data/discovery_state.json")
    parser.add_argument("--out", default="docs/data/discovery-candidates.json")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--recheck-days", type=int, default=30)
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    _, errors = discover_register(
        args.register,
        args.state,
        args.out,
        limit=args.limit,
        recheck_days=args.recheck_days,
        refresh=args.refresh,
    )
    # Search throttling should not prevent the static directory from deploying.
    if errors:
        print(f"Discovery had {errors} errors; cached results were preserved.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
