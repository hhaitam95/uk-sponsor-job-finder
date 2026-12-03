"""Discover candidate employer websites and careers pages using public web search.

Results are deliberately unverified: the Home Office register lists legal entities,
while a search result may represent a parent brand, affiliate, or unrelated namesake.
Only manually approved mappings belong in data/career_sources.json.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin, urlsplit, urlunsplit
from urllib.request import Request, urlopen

from .sponsors import filter_sponsor_rows, read_register
from .public_web import fetch_public_page

USER_AGENT = "LondonSponsorJobFinder/0.2 (+https://github.com/hhaitam95/uk-sponsor-job-finder)"
SEARCH_ENDPOINT = "https://www.bing.com/search"
ATS_HOSTS = {
    "greenhouse": {"boards.greenhouse.io", "job-boards.greenhouse.io"},
    "lever": {"jobs.lever.co", "jobs.eu.lever.co"},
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
    "wikipedia.org", "fandom.com", "companieshouse.gov.uk", "gov.uk",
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


def brave_search(query: str) -> list[dict[str, str]]:
    key = os.environ.get("BRAVE_SEARCH_API_KEY")
    if not key:
        raise ValueError("BRAVE_SEARCH_API_KEY is required for Brave discovery")
    params = urlencode({"q": query, "country": "GB", "search_lang": "en", "count": 10})
    request = Request(
        f"https://api.search.brave.com/res/v1/web/search?{params}",
        headers={"X-Subscription-Token": key, "Accept": "application/json", "User-Agent": USER_AGENT},
    )
    with urlopen(request, timeout=30) as response:
        payload = json.load(response)
    if not isinstance(payload.get("web"), dict):
        return []
    return [
        {"title": item.get("title", ""), "url": item["url"], "snippet": item.get("description", "")}
        for item in payload["web"].get("results", []) if item.get("url")
    ]


def write_json_atomic(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary.replace(path)


def parse_date(value):
    try:
        date = datetime.fromisoformat((value or "").replace("Z", "+00:00"))
        return date if date.tzinfo else date.replace(tzinfo=timezone.utc)
    except (ValueError, AttributeError, TypeError):
        return None


def search_name(name: str) -> str:
    # Remove legal suffixes, not meaningful words in the employer's name.
    clean = re.sub(r"(?:[\s,]+(?:limited|ltd\.?|plc|llp|inc\.?))+$", "", name, flags=re.I).strip()
    return clean or name


class RequestPacer:
    def __init__(self, requests_per_second: float):
        if not 0 < requests_per_second <= 50:
            raise ValueError("requests_per_second must be between 0 and 50")
        self.interval = 1 / requests_per_second
        self.lock = threading.Lock()
        self.next_request = 0.0

    def wait(self):
        with self.lock:
            delay = max(0, self.next_request - time.monotonic())
            if delay:
                time.sleep(delay)
            self.next_request = time.monotonic() + self.interval


def parse_rss_results(payload: bytes) -> list[dict[str, str]]:
    """Parse RSS result items from a search-engine response."""
    root = ET.fromstring(payload)
    if root.tag != "rss" or root.find("channel") is None:
        raise ValueError("Unexpected search response; expected RSS channel")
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
        if re.fullmatch(r"[a-z]{2}-[a-z]{2}", path[0], re.I):
            path = path[1:]
        if path:
            return "workday", path[0]
    if host.endswith(".teamtailor.com"):
        return "teamtailor", host.split(".")[0]
    if host.endswith(".recruitee.com"):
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
    # Snippet-only matches on unrelated domains frequently refer to namesakes.
    title_match = any(re.search(rf"\b{re.escape(token)}\b", title.casefold()) for token in tokens)
    if not host_match and not title_match:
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
            candidate_url = f"https://{host}/{board}"
        elif ats == "ashby":
            candidate_url = f"https://jobs.ashbyhq.com/{board}"
        elif ats == "smartrecruiters":
            candidate_url = f"https://{host}/{board}"
        elif ats in {"teamtailor", "recruitee"}:
            candidate_url = f"https://{host}/jobs" if ats == "teamtailor" else f"https://{host}"
        elif ats in {"workable", "workday"}:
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
    unique = {}
    for candidate in candidates:
        key = candidate["candidate_url"]
        if key not in unique or unique[key]["confidence_score"] < candidate["confidence_score"]:
            unique[key] = candidate
    candidates = list(unique.values())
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


class CareerLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.href = ""
        self.label = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "a":
            self.href = values.get("href") or ""
            self.label = []
        elif tag == "iframe" and values.get("src"):
            self.links.append((values["src"], ""))

    def handle_data(self, data):
        if self.href:
            self.label.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            self.links.append((self.href, " ".join(self.label)))
            self.href = ""
            self.label = []


def linked_career_candidates(name: str, homepage: str, html: str) -> list[dict]:
    parser = CareerLinks()
    parser.feed(html)
    host = (urlsplit(homepage).hostname or "").removeprefix("www.")
    candidates = {}
    for href, label in parser.links:
        url = _clean_url(urljoin(homepage, href))
        if not url:
            continue
        parsed = urlsplit(url)
        target = (parsed.hostname or "").removeprefix("www.")
        ats, board = detect_ats(url)
        if _is_aggregator(target):
            continue
        if not ats and target != host and not target.endswith("." + host):
            continue
        if not ats and not any(term in (parsed.path + " " + label).casefold() for term in CAREER_TERMS):
            continue
        if ats == "workable" and board.casefold() in {"job", "jobs", "j", "apply"}:
            continue
        result = _candidate_for_result(name, {"url": url, "title": f"{name} {label}", "snippet": ""})
        if result is None:
            continue
        result["confidence_score"] = max(65, result["confidence_score"])
        result["confidence"] = "high" if result["confidence_score"] >= 75 else "medium"
        result["reasons"].append("career link on candidate company website")
        result["linked_from"] = homepage
        candidates[result["candidate_url"]] = result
    return sorted(candidates.values(), key=lambda row: (row["candidate_type"] == "ats_board", row["confidence_score"]), reverse=True)


def enrich_homepage(record: dict) -> dict:
    """Follow at most one plausible homepage to find a direct careers link."""
    candidate = record.get("candidate") or {}
    options = [candidate, *record.get("alternatives", [])]
    if any(item.get("candidate_type") in {"ats_board", "careers_page"} and
           item.get("confidence_score", 0) >= 55 for item in options):
        return record
    homes = []
    for item in options:
        if item.get("candidate_type") != "company_site" or item.get("confidence_score", 0) < 50:
            continue
        url = item.get("candidate_url", "")
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        if not any(reason.startswith("company token in host:") for reason in item.get("reasons", [])):
            continue
        if host.split(".")[0] in {"login", "accounts", "account", "dashboard", "support", "store", "investor", "owners"}:
            continue
        homes.append((item.get("confidence_score", 0), not parsed.path.strip("/"),
                      urlunsplit((parsed.scheme, parsed.netloc, "/", "", ""))))
    if not homes:
        return record
    homepage = max(homes)[2]
    try:
        html, final_url = fetch_public_page(homepage)
        # Do not infer a mapping from a redirect to an unrelated domain.
        original_host = (urlsplit(homepage).hostname or "").removeprefix("www.")
        final_host = (urlsplit(final_url).hostname or "").removeprefix("www.")
        if original_host != final_host:
            return record
        links = linked_career_candidates(record["sponsor_name"], final_url, html)
    except (OSError, ValueError, TimeoutError):
        return record
    if links:
        record["candidate"] = links[0]
        record["alternatives"] = (links[1:] + options)[:3]
    return record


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
    provider: str = "rss",
    workers: int = 4,
    requests_per_second: float = 0.5,
) -> tuple[int, int]:
    state_file = Path(state_path)
    output_file = Path(output_path)
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {"checked": {}}
    checked = state.setdefault("checked", {})
    # Keep durable mappings, not duplicate raw search payloads.
    for old in checked.values():
        old.pop("search_results", None)

    _, all_rows = read_register(register_path)
    sponsors = filter_sponsor_rows(all_rows)
    pending = []
    seen = set()
    if provider not in {"rss", "brave"} or not 1 <= workers <= 32:
        raise ValueError("Invalid provider or worker count")
    if provider == "brave" and not os.environ.get("BRAVE_SEARCH_API_KEY"):
        raise ValueError("BRAVE_SEARCH_API_KEY is required for Brave discovery")
    # Never increase concurrency against the unsupported public RSS endpoint.
    pacer = RequestPacer(min(requests_per_second, 0.5) if provider == "rss" else requests_per_second)
    search = free_search if provider == "rss" else brave_search
    halted = threading.Event()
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
        if not name or key_name in mapped or key_name in seen:
            continue
        seen.add(key_name)
        old = checked.get(key_name, {})
        last_date = parse_date(old.get("last_checked"))
        retry_after = parse_date(old.get("retry_after"))
        if retry_after and retry_after > utc_now():
            continue
        if not refresh and last_date and last_date >= cutoff:
            continue
        metadata = priority_metadata.get(key_name, {})
        priority_label = metadata.get("priority", "normal").casefold()
        priority_rank = 0 if priority_label == "high" else 1 if priority_label == "medium" else 2
        # Initial coverage wins over refreshing previously researched employers.
        pending.append((bool(last_date), priority_rank, last_date or datetime.min.replace(tzinfo=timezone.utc), name))

    attempted = 0
    errors = 0
    selected = sorted(pending, key=lambda item: (item[0], item[1], item[2], item[3].casefold()))[:max(0, limit)]

    def run_one(name):
        query = f'"{search_name(name)}" careers jobs UK'
        pacer.wait()
        if halted.is_set():
            return name, query, None, None
        try:
            return name, query, enrich_homepage(discover_one(name, search(query))), None
        except (HTTPError, URLError, TimeoutError, ValueError, ET.ParseError, OSError) as exc:
            if isinstance(exc, HTTPError) and exc.code in {401, 403, 429}:
                halted.set()
            return name, query, None, exc

    def checkpoint():
        state["updated_at"] = iso_now()
        state["register_file"] = Path(register_path).name
        write_json_atomic(state_file, state)

    # Bound in-flight work and checkpoint after every chunk. A throttled provider
    # stops the batch instead of burning the rest of the quota on failures.
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for offset in range(0, len(selected), workers * 4):
            chunk = selected[offset:offset + workers * 4]
            for name, query, record, error in pool.map(run_one, [item[3] for item in chunk]):
                key = normalise(name)
                if error is not None:
                    errors += 1
                    old = checked.setdefault(key, {"sponsor_name": name, "status": "search_error"})
                    old["last_attempted"] = iso_now()
                    old["retry_after"] = (utc_now() + timedelta(hours=6)).isoformat()
                    old["search_error"] = str(error)[:200]
                    print(f"[WARN] {name}: {error}", file=sys.stderr)
                elif record is not None:
                    attempted += 1
                    old = checked.get(key, {})
                    if old.get("candidate") and not record.get("candidate"):
                        # A search miss does not invalidate a previously found board.
                        record = dict(old, last_checked=record["last_checked"], last_search_status="not_found")
                    record.pop("search_results", None)
                    record.pop("retry_after", None)
                    record.pop("search_error", None)
                    record["search_query"] = query
                    record["search_provider"] = "Brave Search API" if provider == "brave" else "Bing RSS"
                    record.update(priority_metadata.get(key, {}))
                    checked[key] = record
                    print(f"[{record['status']}] {name}")
            if offset % (workers * 4 * 8) == 0 or halted.is_set():
                checkpoint()
            if halted.is_set():
                print("Search provider refused or throttled requests; stopping this batch.", file=sys.stderr)
                break
    checkpoint()

    records = sorted(
        (record for key, record in checked.items() if key in seen),
        key=lambda item: (
            item.get("status", "") != "candidate_found",
            item.get("sponsor_name", "").casefold(),
        ),
    )
    output_file.parent.mkdir(parents=True, exist_ok=True)
    write_json_atomic(output_file, records)
    print(f"London sponsors in register: {len(sponsors):,}")
    print(f"Unique unmapped sponsor names: {len(seen):,}")
    print(f"Eligible for discovery this run: {len(pending):,}")
    print(f"Successful searches this run: {attempted:,}")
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
    parser.add_argument("--provider", choices=("rss", "brave"), default="rss")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--requests-per-second", type=float, default=0.5)
    args = parser.parse_args()
    _, errors = discover_register(
        args.register,
        args.state,
        args.out,
        limit=args.limit,
        recheck_days=args.recheck_days,
        refresh=args.refresh,
        provider=args.provider,
        workers=args.workers,
        requests_per_second=args.requests_per_second,
    )
    # Search throttling should not prevent the static directory from deploying.
    if errors:
        print(f"Discovery had {errors} errors; cached results were preserved.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
