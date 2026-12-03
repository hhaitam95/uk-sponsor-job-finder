"""Fast, free job-first discovery with fail-closed employer-page verification.

YubHub is a discovery source (CC BY 4.0); only evidence on the original
employer/ATS listing can make a job visible. No search-engine scraping.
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
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode, urlsplit, unquote, parse_qsl
from urllib.request import Request, urlopen

from .bulk_discovery import legal_key, valid_key
from .discovery import detect_ats, normalise, parse_date, write_json_atomic, RequestPacer
from .jobs import fetch_source_jobs, _JsonLdExtractor, _walk_jsonld, strip_html
from .matching import load_profile, rank_jobs, is_london_vacancy
from .public_web import fetch_public_page
from .sponsors import read_register, filter_sponsor_rows

SEARCH = "https://api.yubhub.co/search"
FEED = "https://feeds.yubhub.co/facet/city/london.json"
SNAPSHOT = "https://raw.githubusercontent.com/ConorsCode/open-jobs-data/main/data/jobs.csv"
QUERIES = ("support engineer", "product support", "technical support", "application support",
           "software support", "support analyst", "technical account manager",
           "integration engineer", "technical operations", "customer success engineer")
CLOSED = re.compile(r"(?:this (?:job|position|vacancy|posting) (?:is )?(?:no longer (?:available|open)|closed|filled|expired)|"
                    r"(?:we are|we're) no longer accepting applications|applications (?:are|have) (?:now )?closed|"
                    r"job (?:not found|no longer available)|this job has (?:expired|been filled))", re.I)
ATS = {"greenhouse", "lever", "ashby", "smartrecruiters", "teamtailor", "recruitee", "workable", "workday"}


def utcnow():
    return datetime.now(timezone.utc)


def timestamp(value):
    if not value:
        return None
    if isinstance(value, (int, float)) or str(value).isdigit():
        try:
            v = float(value)
            return datetime.fromtimestamp(v / 1000 if v > 1e11 else v, timezone.utc)
        except (ValueError, OverflowError, OSError):
            return None
    return parse_date(str(value))


def text(value):
    if isinstance(value, dict):
        return str(value.get("name") or value.get("display_name") or value.get("primary") or "")
    return str(value or "")


def first(row, *keys):
    for key in keys:
        if row.get(key) not in (None, "", [], {}):
            return row[key]
    return ""


def location_text(value):
    if isinstance(value, list):
        return "; ".join(location_text(item) for item in value)
    if isinstance(value, dict):
        address = value.get("address", value)
        if isinstance(address, dict):
            return ", ".join(str(address[k]) for k in ("addressLocality", "addressRegion", "addressCountry",
                             "city", "region", "country", "country_code") if address.get(k))
        return text(address)
    return text(value)


def extract_rows(payload):
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        if payload.get("@type") == "JobPosting":
            return [payload]
        for key in ("jobs", "results", "data", "items", "@graph", "jobPostings"):
            if key in payload and isinstance(payload[key], (list, dict)):
                return extract_rows(payload[key])
    raise ValueError("Unrecognized public job feed schema")


def decode_row(row):
    if not isinstance(row, dict):
        return None
    company = text(first(row, "hiringOrganization", "company", "companyName", "company_name", "employer", "employer_name", "organization"))
    url = text(first(row, "applyUrl", "apply_url", "applicationUrl", "application_url",
                     "sourceUrl", "source_url", "originalUrl", "original_url", "jobUrl", "job_url", "url"))
    title = text(first(row, "title", "jobTitle", "job_title", "name"))
    location = location_text(first(row, "jobLocation", "location", "locations", "locationText", "location_text"))
    if not location:
        location = ", ".join(filter(None, (text(row.get("city")), text(row.get("country")))))
    if not company or not title or not location or not public_job_url(url):
        return None
    if str(row.get("status", "")).casefold() in {"closed", "expired", "inactive", "filled", "archived"}:
        return None
    if row.get("active") is False or row.get("is_active") is False or row.get("isListed") is False:
        return None
    return {"company": company, "title": title, "location": location, "url": url,
            "description": strip_html(text(first(row, "description", "jobDescription", "job_description", "summary"))),
            "date_posted": text(first(row, "datePosted", "date_posted", "posted_at", "postedAt")),
            "valid_through": text(first(row, "validThrough", "valid_through", "expires_at", "closing_date")),
            "source_first_seen": text(first(row, "firstSeen", "first_seen", "first_seen_at", "firstSeenAt")),
            "discovery_provider": "YubHub"}


def public_job_url(url):
    try:
        p = urlsplit(url)
        return bool(p.scheme == "https" and p.hostname and not p.username and not p.password
                    and p.port in (None, 443) and p.path.strip("/")
                    and not any(p.hostname == x or p.hostname.endswith("." + x) for x in
                                ("yubhub.co", "indeed.com", "linkedin.com", "glassdoor.com", "reed.co.uk", "adzuna.co.uk")))
    except (ValueError, TypeError):
        return False


def source_for(job):
    url = job["url"]
    ats, board = detect_ats(url)
    if ats not in ATS or not board:
        return None
    p = urlsplit(url)
    # Workable's /j/<id> is a job link, not an account identifier.
    if ats == "workable" and board in {"j", "job", "jobs", "apply"}:
        return None
    root = f"https://{p.hostname}/{board}"
    if ats == "teamtailor":
        root = f"https://{p.hostname}/jobs"
    if ats == "recruitee":
        root = f"https://{p.hostname}"
    return {"ats": ats, "board": board, "careers_url": root, "company_name": job["company"],
            "region": "eu" if p.hostname == "jobs.eu.lever.co" else "global"}


def canonical(url):
    p = urlsplit(url)
    host = (p.hostname or "").casefold()
    path = unquote(p.path).rstrip("/")
    if host == "jobs.ashbyhq.com" and path.endswith("/application"):
        path = path.removesuffix("/application")
    # Workday locale prefixes and Greenhouse legacy host names are equivalent.
    if host.endswith(".myworkdayjobs.com"):
        path = re.sub(r"^/[a-z]{2}-[a-z]{2}/", "/", path, flags=re.I)
    if host == "boards.greenhouse.io":
        host = "job-boards.greenhouse.io"
    # A query-only job identifier must not be collapsed into another vacancy.
    identity = tuple(sorted((k.casefold(), v) for k, v in parse_qsl(p.query) if k.casefold() in {"jobid", "job_id", "gh_jid", "id", "job", "reqid", "requisitionid", "postingid"}))
    return host, path, identity


def same_job(url, other):
    if not public_job_url(url) or not public_job_url(other):
        return False
    return canonical(url) == canonical(other)


def sponsor_index(register, configured):
    _, rows = read_register(register)
    sponsors = {normalise(r["Organisation Name"]): r["Organisation Name"] for r in filter_sponsor_rows(rows)}
    idx = defaultdict(set)
    for name in sponsors.values():
        key = legal_key(name)
        if valid_key(key) and len(key.replace(" ", "")) >= 4:
            idx[key].add(name)
    aliases = defaultdict(set)
    for row in configured:
        name = sponsors.get(normalise(row.get("sponsor_name", "")))
        if name and row.get("company_name"):
            aliases[normalise(row["company_name"])].add(name)
    return sponsors, idx, aliases


def employer_match(company, index):
    sponsors, idx, aliases = index
    key = normalise(company)
    if key in sponsors:
        return sponsors[key], "Exact register name"
    names = aliases.get(key, set())
    if len(names) == 1:
        return next(iter(names)), "Configured brand mapping"
    names = idx.get(legal_key(company), set())
    if len(names) == 1:
        return next(iter(names)), "Unique legal-suffix name match; confirm employing entity"
    return None


def london_job(job, profile):
    location = job.get("location", "")
    # Explicit non-UK London locations must not pass the London name check.
    for part in re.split(r"[;|\n]", location):
        if re.search(r"\b(?:ontario|canada|kentucky|ohio|united states|usa|australia)\b", part, re.I):
            continue
        if is_london_vacancy(part, location_keywords=profile.get("location_keywords"))[0]:
            return True
    return False


def fresh(job, now):
    end = timestamp(job.get("valid_through"))
    posted = timestamp(job.get("date_posted"))
    return not ((job.get("valid_through") and not end) or (end and end <= now) or (posted and posted > now + timedelta(days=1)))


def explicit_open_page(job, html, url, now):
    """Require a matching JobPosting plus positive deadline or application evidence.

    A plain 200, login screen or generic careers landing page is insufficient.
    """
    visible = strip_html(html)
    if CLOSED.search(visible):
        return None
    parser = _JsonLdExtractor()
    parser.feed(html)
    for block in parser.blocks:
        try:
            payload = json.loads(block)
        except (ValueError, TypeError):
            continue
        for item in _walk_jsonld(payload):
            if normalise(text(item.get("title"))) != normalise(job["title"]):
                continue
            declared_url = item.get("url")
            if declared_url and not same_job(str(declared_url), url):
                continue
            end = timestamp(item.get("validThrough"))
            if end and end <= now:
                continue
            # Explicit future deadline or a live application control is required.
            # Do not infer open status merely because JSON-LD is present.
            if not end and not re.search(r"<(?:a|button)\b[^>]*>[\s\S]{0,100}?\b(?:apply now|apply for (?:this|the) (?:job|role|position)|apply online)\b", html, re.I):
                continue
            original_company = text(item.get("hiringOrganization"))
            if original_company and legal_key(original_company) != legal_key(job["company"]):
                continue
            result = dict(job, url=url, date_posted="", posting_date_evidence="",
                          availability_evidence="Matching employer job page and application evidence")
            if item.get("datePosted"):
                result["date_posted"] = str(item["datePosted"])
                result["posting_date_evidence"] = "Employer JobPosting datePosted"
            if item.get("validThrough"):
                result["valid_through"] = str(item["validThrough"])
            location = location_text(item.get("jobLocation"))
            if location:
                result["location"] = location
            return result
    return None


def workday_detail(job, now):
    """Check a single Workday posting's public site detail interface.

    Require canApply=true, the same vacancy URL/title, and an unexpired end date
    when one is supplied. This is a best-effort, unofficial public interface.
    """
    source = source_for(job)
    if not source or source["ats"] != "workday":
        return None
    host = urlsplit(job["url"]).hostname or ""
    if not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.myworkdayjobs\.com", host):
        return None
    site = source["board"]
    path = urlsplit(job["url"]).path
    path = re.sub(r"^/[a-z]{2}-[a-z]{2}/", "/", path, flags=re.I)
    prefix = f"/{site}"
    if not path.startswith(prefix + "/job/") or not re.fullmatch(r"[A-Za-z0-9_-]+", site):
        return None
    endpoint = f"https://{host}/wday/cxs/{host.split('.')[0]}/{site}{path[len(prefix):]}"
    payload = fetch_json(endpoint)
    info = payload.get("jobPostingInfo") if isinstance(payload, dict) else None
    if not isinstance(info, dict) or info.get("canApply") is not True:
        return None
    if normalise(text(info.get("title"))) != normalise(job["title"]):
        return None
    if not same_job(job["url"], text(info.get("externalUrl"))):
        return None
    description = strip_html(text(info.get("jobDescription")))
    if CLOSED.search(description):
        return None
    location = location_text(info.get("location")) or job["location"]
    additional = info.get("additionalLocations")
    if additional:
        location += "; " + location_text(additional)
    result = dict(job, location=location, date_posted="", posting_date_evidence="",
                  valid_through=text(info.get("endDate")) or job.get("valid_through", ""),
                  description=description or job.get("description", ""),
                  ats="workday", source_url=source["careers_url"],
                  availability_evidence="Workday posting detail explicitly permits applications")
    if timestamp(info.get("startDate")):
        result["date_posted"] = timestamp(info["startDate"]).isoformat()
        result["posting_date_evidence"] = "Employer Workday startDate"
    return result if fresh(result, now) else None


def validate(job, board_jobs, now):
    source = source_for(job)
    if source and source["ats"] == "workday":
        # A failed or negative application check is not a confirmed vacancy.
        return workday_detail(job, now)
    if source and board_jobs is not None:
        for item in board_jobs:
            if same_job(job["url"], item.get("url", "")):
                if not fresh(item, now) or CLOSED.search(item.get("description", "")):
                    continue
                if normalise(item.get("title")) != normalise(job["title"]):
                    continue
                result = dict(job, location=item.get("location") or job["location"],
                              availability_evidence="Present in current employer ATS listings",
                              source_url=source["careers_url"], ats=source["ats"],
                              date_posted="", posting_date_evidence="",
                              valid_through=item.get("valid_through") or job.get("valid_through", ""))
                # Only use known creation dates. Greenhouse updated_at is NOT posted_at.
                if source["ats"] in {"ashby", "lever", "recruitee", "workable", "smartrecruiters", "teamtailor"} and item.get("date_posted"):
                    posted = timestamp(item["date_posted"])
                    if posted:
                        result["date_posted"] = posted.isoformat()
                        result["posting_date_evidence"] = "Employer ATS publication/creation date"
                if item.get("description"):
                    result["description"] = item["description"]
                return result
        # A complete structured board without this job is not an active listing.
        # Workday is a targeted/partial search, so absence is inconclusive.
        if source["ats"] not in {"workday"}:
            return None
    try:
        html, final_url = fetch_public_page(job["url"])
    except (OSError, ValueError, TimeoutError):
        return None
    if not same_job(job["url"], final_url):
        return None
    return explicit_open_page(job, html, final_url, now)


def fetch_json(url):
    req = Request(url, headers={"Accept": "application/json", "User-Agent": "UKSponsorJobFinder/0.5"})
    with urlopen(req, timeout=15) as response:
        payload = response.read(8 * 1024 * 1024 + 1)
    if len(payload) > 8 * 1024 * 1024:
        raise ValueError("Job feed too large")
    return json.loads(payload)


def snapshot_leads(cache_path, index, profile, now):
    """Daily open-job snapshot, refreshed at most every six hours.

    This is a lead source only. Never publish snapshot dates or active status
    without independently verifying the current employer listing.
    """
    cache = Path(cache_path)
    prior = json.loads(cache.read_text()) if cache.exists() else {}
    checked = timestamp(prior.get("checked_at"))
    if checked and checked > now - timedelta(hours=6):
        return prior.get("jobs", []), prior.get("rows", 0), None
    try:
        req = Request(SNAPSHOT, headers={"User-Agent": "UKSponsorJobFinder/0.6"})
        with urlopen(req, timeout=30) as response:
            payload = response.read(24 * 1024 * 1024 + 1)
        if len(payload) > 24 * 1024 * 1024:
            raise ValueError("Snapshot exceeds size cap")
        reader = csv.DictReader(io.StringIO(payload.decode("utf-8-sig"), newline=""))
        if not {"company", "title", "locations", "applyUrl", "scrapedAt"}.issubset(reader.fieldnames or []):
            raise ValueError("Invalid snapshot columns")
        jobs, count = [], 0
        for row in reader:
            count += 1
            scraped = timestamp(row.get("scrapedAt"))
            if not scraped or scraped < now - timedelta(days=2) or scraped > now + timedelta(hours=1):
                continue
            job = decode_row(row)
            if not job or not employer_match(job["company"], index):
                continue
            if not london_job(job, profile) or not rank_jobs([job], profile):
                continue
            job["discovery_provider"] = "Open Jobs Data"
            job["source_reported_date"] = job.get("date_posted", "")
            # Snapshot dates can be ATS update timestamps, not publication.
            job["date_posted"] = ""
            jobs.append(job)
        write_json_atomic(cache, {"checked_at": now.isoformat(), "rows": count, "jobs": jobs})
        return jobs, count, None
    except Exception as exc:
        # Cached leads still need live validation, and expire after two days.
        usable = checked and checked > now - timedelta(days=2)
        return prior.get("jobs", []) if usable else [], prior.get("rows", 0) if usable else 0, str(exc)[:180]


def discover():
    # 10 targeted requests + 1 feed. Below the documented 30/minute limit.
    urls = [FEED] + [SEARCH + "?" + urlencode({"q": q, "country": "GB", "city": "London",
                                             "page": 1, "perPage": 100}) for q in QUERIES]
    def get(url):
        try:
            rows = extract_rows(fetch_json(url))
            return rows, None
        except Exception as exc:
            return [], str(exc)[:180]
    rows, failures = [], []
    with ThreadPoolExecutor(max_workers=5) as pool:
        for result, error in pool.map(get, urls):
            rows.extend(result)
            if error:
                failures.append(error)
    return rows, failures


def direct_source_key(source):
    return (source.get("ats", ""), source.get("board", ""), source.get("region", "global"))


def watch_sources(candidate_path, previous, index, configured, now, limit=12):
    """Reuse boards with live matches, and rotate a bounded sample of name-matched boards.

    Directory mappings remain unverified. Only a unique register name match
    qualifies for the automatic rotation; no fuzzy brand guesses.
    """
    used = {direct_source_key(s) for s in configured}
    hot = []
    for job in previous:
        source = source_for(job) if public_job_url(job.get("url", "")) else None
        match = employer_match(job.get("company", ""), index)
        if not source or not match or source["ats"] == "workday":
            continue
        key = direct_source_key(source)
        if key in used:
            continue
        used.add(key)
        hot.append(dict(source, sponsor_name=match[0]))
    rows = json.loads(Path(candidate_path).read_text()) if Path(candidate_path).exists() else []
    rotating = []
    for row in rows:
        name = row.get("sponsor_name", "")
        for candidate in [row.get("candidate") or {}, *row.get("alternatives", [])]:
            if candidate.get("confidence_score", 0) < 65:
                continue
            company = candidate.get("result_title", "")
            match = employer_match(company, index)
            if not match or normalise(match[0]) != normalise(name):
                continue
            url = candidate.get("candidate_url", "")
            source = source_for({"url": url, "company": company}) if public_job_url(url) else None
            if not source or source["ats"] not in {"greenhouse", "ashby", "lever", "recruitee", "teamtailor", "workable"}:
                continue
            key = direct_source_key(source)
            if key in used:
                continue
            used.add(key)
            rotating.append(dict(source, sponsor_name=match[0]))
            break
    rotating.sort(key=direct_source_key)
    if rotating:
        slot = int(now.timestamp() // 900)
        offset = (slot * limit) % len(rotating)
        rotating = (rotating[offset:] + rotating[:offset])[:limit]
    return hot[:20] + rotating


def run(register, profile_path, configured_path, output_path, summary_path, *, max_checks=150,
        snapshot_cache="data/job_snapshot_cache.json",
        candidate_path="docs/data/discovery-candidates.json"):
    if not 1 <= max_checks <= 200:
        raise ValueError("max_checks must be 1..200")
    started = time.monotonic()
    now = utcnow()
    configured = json.loads(Path(configured_path).read_text()).get("sources", [])
    index = sponsor_index(register, configured)
    profile = load_profile(profile_path)
    output = Path(output_path)
    previous = json.loads(output.read_text()) if output.exists() else []
    # Search public job feeds and check the small, curated set of official
    # employer ATS boards in parallel. Never wait for the full sponsor crawl.
    direct_sources = [s for s in configured if s.get("ats") in ATS - {"workday"}
                      and s.get("board") and normalise(s.get("sponsor_name")) in index[0]]
    direct_sources = direct_sources[:25]
    configured_count = len(direct_sources)
    direct_sources += watch_sources(candidate_path, previous, index, direct_sources, now)
    pacer = RequestPacer(4)

    def read_board(source):
        pacer.wait()
        try:
            return source, fetch_source_jobs(source), None
        except Exception as exc:
            return source, [], str(exc)[:180]

    with ThreadPoolExecutor(max_workers=12) as pool:
        search_task = pool.submit(discover)
        snapshot_task = pool.submit(snapshot_leads, snapshot_cache, index, profile, now)
        direct = list(pool.map(read_board, direct_sources))
        raw, errors = search_task.result()
        snapshot, snapshot_count, snapshot_error = snapshot_task.result()

    direct_jobs = []
    direct_by_url = {}
    fetched_boards = {}
    direct_errors = []
    direct_count = 0
    for source, rows, error in direct:
        if error:
            direct_errors.append(source.get("company_name", "") + ": " + error)
            continue
        direct_count += len(rows)
        fetched_boards[direct_source_key(source)] = rows
        for row in rows:
            if not public_job_url(row.get("url", "")):
                continue
            if not london_job(row, profile) or not rank_jobs([row], profile):
                continue
            job = dict(row, company=source["company_name"], discovery_provider="Employer ATS")
            direct_jobs.append(job)
            direct_by_url[canonical(job["url"])] = (source, rows)
    leads = {}
    prior_by_url = {canonical(j["url"]): j for j in previous if public_job_url(j.get("url", ""))}
    for item in [*direct_jobs, *(decode_row(row) for row in raw), *snapshot, *previous]:
        if not item or not fresh(item, now):
            continue
        match = employer_match(item["company"], index)
        if not match:
            continue
        if not public_job_url(item.get("url", "")) or not london_job(item, profile) or not rank_jobs([item], profile):
            continue
        key = canonical(item["url"])
        if key in leads:
            continue
        prior = prior_by_url.get(key, {})
        item = dict(item, sponsor_name=match[0], sponsor_match_method=match[1],
                    first_seen_at=prior.get("first_seen_at") or now.isoformat(),
                    source_reported_date=item.get("source_reported_date") or item.get("date_posted", ""))
        leads[key] = item
    # Prefer newest known posting dates, never use discovery dates as posting dates.
    ordered = sorted(leads.values(), key=lambda j: timestamp(j.get("date_posted")) or datetime.min.replace(tzinfo=timezone.utc), reverse=True)[:max_checks]
    sources = {}
    for job in ordered:
        source = source_for(job)
        if source:
            sources[source["careers_url"]] = source
    def board_fetch(source):
        try:
            key = direct_source_key(source)
            if key in fetched_boards:
                return source["careers_url"], fetched_boards[key]
            pacer.wait()
            return source["careers_url"], fetch_source_jobs(source)
        except Exception:
            return source["careers_url"], None
    # Avoid an expensive whole-board Workday query in the fast lane. Verify its
    # individual posting page instead; if inconclusive, hide it.
    with ThreadPoolExecutor(max_workers=12) as pool:
        boards = dict(pool.map(board_fetch, [s for s in sources.values() if s["ats"] != "workday"]))
    def verify(job):
        source = source_for(job)
        try:
            known = direct_by_url.get(canonical(job["url"]))
            if known and not source:
                # Configured sources may expose a custom application URL. The
                # vacancy itself was returned by the configured public ATS.
                configured_source, _ = known
                result = dict(job, availability_evidence="Present in current configured employer ATS listings",
                              source_url=configured_source.get("careers_url", ""), ats=configured_source["ats"],
                              posting_date_evidence="")
                if not fresh(job, now) or CLOSED.search(job.get("description", "")):
                    return None
                if configured_source["ats"] == "greenhouse":
                    result["date_posted"] = ""
                elif timestamp(job.get("date_posted")):
                    result["date_posted"] = timestamp(job["date_posted"]).isoformat()
                    result["posting_date_evidence"] = "Employer ATS publication/creation date"
                return result
            return validate(job, boards.get(source["careers_url"]) if source else None, now)
        except Exception:
            return None
    verified = []
    with ThreadPoolExecutor(max_workers=12) as pool:
        for result in pool.map(verify, ordered):
            if not result or not fresh(result, now) or not london_job(result, profile):
                continue
            result.update(last_verified_at=utcnow().isoformat(), scan_status="current",
                          source_type="job_first", first_seen_at=result.get("first_seen_at") or now.isoformat(),
                          verified_until=(utcnow() + timedelta(minutes=45)).isoformat(),
                          sponsorship_caveat="Employer name matched to London sponsor register; vacancy-specific sponsorship not confirmed.")
            ranked = rank_jobs([result], profile)
            if ranked:
                verified.append(ranked[0])
    # Drop raw descriptions: this is a link-out job finder, not a copied job board.
    for job in verified:
        job.pop("description", None)
    verified.sort(key=lambda j: (timestamp(j.get("date_posted")) or datetime.min.replace(tzinfo=timezone.utc), j["match_score"]), reverse=True)
    write_json_atomic(output, verified)
    summary = {"source_rows": len(raw), "source_errors": errors,
               "configured_board_rows": direct_count, "configured_board_errors": direct_errors,
               "snapshot_rows": snapshot_count, "snapshot_matched_leads": len(snapshot),
               "snapshot_error": snapshot_error, "direct_boards": len(direct_sources),
               "configured_boards": configured_count, "additional_boards": len(direct_sources) - configured_count,
               "matched_leads": len(leads),
               "checked": len(ordered), "verified_open": len(verified), "finished_at": utcnow().isoformat(),
               "elapsed_seconds": round(time.monotonic() - started, 2)}
    write_json_atomic(Path(summary_path), summary)
    print(json.dumps(summary, indent=2))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--register", required=True)
    parser.add_argument("--profile", default="config/job_profile.json")
    parser.add_argument("--configured", default="data/career_sources.json")
    parser.add_argument("--out", default="docs/data/fresh-jobs.json")
    parser.add_argument("--summary", default="data/fresh_jobs_summary.json")
    parser.add_argument("--max-checks", type=int, default=150)
    parser.add_argument("--snapshot-cache", default="data/job_snapshot_cache.json")
    parser.add_argument("--candidates", default="docs/data/discovery-candidates.json")
    args = parser.parse_args()
    run(args.register, args.profile, args.configured, args.out, args.summary, max_checks=args.max_checks, snapshot_cache=args.snapshot_cache, candidate_path=args.candidates)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
