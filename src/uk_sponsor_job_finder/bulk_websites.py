"""Free second-pass discovery: London business websites from Overture Places.

Only names and websites are read. A matched company homepage is NOT counted as
a careers page unless its public links point to a careers page or known ATS.
"""
from __future__ import annotations

import argparse
import json
import re
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from .bulk_discovery import legal_key, valid_key
from .discovery import (
    RequestPacer, detect_ats, iso_now, linked_career_candidates, normalise,
    write_json_atomic, CAREER_TERMS,
)
from .public_web import fetch_public_page
from .sponsors import filter_sponsor_rows, read_register

RELEASE = "2026-11-18.0"
ATTRIBUTION = "Overture Maps Foundation, Places, https://docs.overturemaps.org/attribution/"
EXCLUDED = {
    "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com",
    "youtube.com", "google.com", "google.co.uk", "goo.gl", "linktr.ee",
    "tripadvisor.com", "tripadvisor.co.uk", "yell.com", "booking.com",
    "indeed.com", "companieshouse.gov.uk", "gov.uk", "wikipedia.org",
}


def domain(url):
    try:
        p = urlsplit(url)
        if (p.scheme not in {"http", "https"} or not p.hostname or p.username
                or p.password or p.port not in {None, 80, 443}):
            return ""
        host = p.hostname.casefold().removeprefix("www.")
        if "." not in host or any(host == h or host.endswith("." + h) for h in EXCLUDED):
            return ""
        return host
    except ValueError:
        return ""


def get_places(release):
    # This is public cloud-hosted data; no cloud credentials or paid query
    # service. DuckDB performs the query locally and reads only needed columns.
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", release):
        raise ValueError("Invalid Overture release")
    import duckdb
    con = duckdb.connect()
    try:
        con.execute("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';")
        con.execute("SET threads=4; SET memory_limit='3GB';")
        cursor = con.execute(f"""
            SELECT names.primary, websites
            FROM read_parquet('s3://overturemaps-us-west-2/release/{release}/theme=places/type=place/*')
            WHERE bbox.xmin BETWEEN -0.55 AND 0.35
              AND bbox.ymin BETWEEN 51.25 AND 51.75
              AND names.primary IS NOT NULL AND websites IS NOT NULL
              AND confidence >= 0.65
        """)
        while batch := cursor.fetchmany(10000):
            yield from batch
    finally:
        con.close()


def match_homepages(names, places):
    """Match exact normalized names or legal suffix variants, not substrings."""
    sponsor_keys = {legal_key(name) for name in names if valid_key(legal_key(name))
                    and len(legal_key(name).replace(" ", "")) >= 4}
    matches = defaultdict(dict)
    for name, websites in places:
        key = legal_key(name)
        if key not in sponsor_keys or not isinstance(websites, (list, tuple)):
            continue
        for url in websites:
            if not isinstance(url, str):
                continue
            host = domain(url)
            if not host:
                continue
            old = matches[key].get(host)
            # Prefer an explicit career URL over a generic homepage; otherwise
            # prefer HTTPS. This never invents a domain.
            parsed = urlsplit(url)
            ats, _ = detect_ats(url)
            careers = bool(ats or any(t in parsed.path.casefold() for t in CAREER_TERMS))
            rank = (careers, parsed.scheme == "https", -len(parsed.path))
            if not old or rank > old[0]:
                matches[key][host] = (rank, url, name)
    # Conflicting websites from namesakes are not automatically crawled.
    return {key: next(iter(hosts.values()))[1:] for key, hosts in matches.items()
            if len(hosts) == 1}, sum(len(hosts) > 1 for hosts in matches.values())


def find_careers(name, url):
    ats, board = detect_ats(url)
    parsed = urlsplit(url)
    if ats or any(t in parsed.path.casefold() for t in CAREER_TERMS):
        return [{
            "candidate_url": url, "candidate_type": "ats_board" if ats else "careers_page",
            "ats": ats or "unknown", "ats_board": board, "official_domain": domain(url),
            "result_title": name, "result_url": url, "snippet": "",
            "confidence": "medium", "confidence_score": 60,
            "reasons": ["London business-directory name match; published careers URL"],
            "directory_sources": [ATTRIBUTION],
        }]
    # Query the recorded public website, then at most its origin if it is a
    # non-root landing page. Follow no guessed URLs.
    pages = [url]
    origin = urlunsplit((parsed.scheme, parsed.netloc, "/", "", ""))
    if origin.rstrip("/") != url.rstrip("/"):
        pages.append(origin)
    for page in pages:
        html, final_url = fetch_public_page(page)
        if domain(final_url) != domain(url):
            continue
        candidates = linked_career_candidates(name, final_url, html)
        if candidates:
            for c in candidates:
                c["confidence_score"] = min(60, c["confidence_score"])
                c["confidence"] = "medium"
                c["directory_sources"] = [ATTRIBUTION]
                c["reasons"].append("London business-directory website; legal entity unverified")
            return candidates
    return []


def discover(register, state_path, output_path, cache_path, summary_path,
             configured_path, release=RELEASE, workers=16, max_minutes=60, limit=12000):
    if not 1 <= workers <= 32 or not 1 <= max_minutes <= 90 or limit < 1:
        raise ValueError("Invalid website discovery limits")
    started = time.monotonic()
    _, raw = read_register(register)
    names = {normalise(r["Organisation Name"]): r["Organisation Name"]
             for r in filter_sponsor_rows(raw)}
    state_file, cache_file = Path(state_path), Path(cache_path)
    state = json.loads(state_file.read_text()) if state_file.exists() else {"checked": {}}
    checked = state["checked"]
    configured = json.loads(Path(configured_path).read_text()).get("sources", [])
    mapped = {normalise(r.get("sponsor_name", "")) for r in configured}
    pending = {key: name for key, name in names.items() if key not in mapped
               and not ((checked.get(key, {}).get("candidate") or {}).get("candidate_type")
                        in {"careers_page", "ats_board"})}
    homepages, ambiguous = match_homepages(pending.values(), get_places(release))
    cache = json.loads(cache_file.read_text()) if cache_file.exists() else {}
    groups = defaultdict(list)
    for key, name in pending.items():
        match = homepages.get(legal_key(name))
        if match:
            url, place_name = match
            groups[domain(url)].append((key, name, url, place_name))
    pacer = RequestPacer(6)
    attempted = errors = found = 0

    def scan(item):
        host, group = item
        # A domain shared by several matched legal entities is read once;
        # every mapping stays explicitly unverified.
        _, name, url, _ = group[0]
        prior = cache.get(host, {})
        if prior.get("url") == url and prior.get("release") == release and "candidates" in prior:
            return host, group, prior["candidates"], None, False
        pacer.wait()
        try:
            return host, group, find_careers(name, url), None, True
        except Exception as exc:
            return host, group, [], str(exc)[:200], True

    def save():
        write_json_atomic(cache_file, cache)
        write_json_atomic(state_file, state)

    items = sorted(groups.items())[:limit]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for i in range(0, len(items), workers * 2):
            if time.monotonic() - started > max_minutes * 60:
                break
            for host, group, candidates, error, did_fetch in pool.map(scan, items[i:i + workers * 2]):
                attempted += int(did_fetch)
                errors += int(error is not None)
                if error is None:
                    cache[host] = {"url": group[0][2], "release": release,
                                   "candidates": candidates, "checked_at": iso_now()}
                for key, name, url, place_name in group:
                    old = checked.get(key, {})
                    old.update(sponsor_name=name, website_url=url, website_source=ATTRIBUTION,
                               website_match_name=place_name, website_checked_at=iso_now())
                    if candidates:
                        rows = [dict(c, result_title=place_name) for c in candidates]
                        old.update(status="candidate_found", candidate=rows[0],
                                   alternatives=rows[1:4], verification_status="needs_human_review")
                        old.setdefault("last_checked", iso_now())
                        found += 1
                    else:
                        old.setdefault("status", "website_found")
                    checked[key] = old
            save()
    state["updated_at"] = iso_now()
    save()
    output = sorted((r for k, r in checked.items() if k in names and k not in mapped),
                    key=lambda r: (r.get("status") != "candidate_found", r.get("sponsor_name", "").casefold()))
    write_json_atomic(Path(output_path), output)
    summary = {"release": release, "unresolved_before_pass": len(pending),
               "name_keys_with_unique_website": len(homepages), "ambiguous_name_keys": ambiguous,
               "matched_website_domains": len(groups), "network_attempts": attempted,
               "network_errors": errors, "new_career_candidates": found,
               "elapsed_seconds": round(time.monotonic() - started, 2), "finished_at": iso_now()}
    write_json_atomic(Path(summary_path), summary)
    print(json.dumps(summary, indent=2))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--register", required=True)
    parser.add_argument("--release", default=RELEASE)
    parser.add_argument("--state", default="data/discovery_state.json")
    parser.add_argument("--out", default="docs/data/discovery-candidates.json")
    parser.add_argument("--cache", default="data/website_discovery_cache.json")
    parser.add_argument("--summary", default="data/website_discovery_summary.json")
    parser.add_argument("--configured", default="data/career_sources.json")
    parser.add_argument("--workers", type=int, default=16)
    parser.add_argument("--max-minutes", type=int, default=60)
    parser.add_argument("--limit", type=int, default=12000)
    args = parser.parse_args()
    discover(args.register, args.state, args.out, args.cache, args.summary, args.configured,
             args.release, args.workers, args.max_minutes, args.limit)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
