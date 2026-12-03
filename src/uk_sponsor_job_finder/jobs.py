"""Public careers-board adapters and lightweight careers-page crawling."""

from __future__ import annotations

import json
import time
import re
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import Request, urlopen

from .public_web import fetch_public_page

USER_AGENT = "UKSponsorJobFinder/0.2 (+https://github.com/hhaitam95/uk-sponsor-job-finder)"
JOB_PATH_TERMS = ("job", "career", "vacanc", "position", "opening", "opportunit")


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self._hidden = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "noscript"}:
            self._hidden += 1
        elif tag in {"br", "p", "div", "li"}:
            self.parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "noscript"} and self._hidden:
            self._hidden -= 1
        elif tag in {"p", "div", "li"}:
            self.parts.append(" ")

    def handle_data(self, data: str) -> None:
        if not self._hidden:
            self.parts.append(data)


class _JsonLdExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.blocks: list[str] = []
        self._capture = False
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.casefold() != "script":
            return
        attrs_map = {key.casefold(): (value or "") for key, value in attrs}
        if attrs_map.get("type", "").casefold() == "application/ld+json":
            self._capture = True
            self._parts = []

    def handle_data(self, data: str) -> None:
        if self._capture:
            self._parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.casefold() == "script" and self._capture:
            self.blocks.append("".join(self._parts))
            self._capture = False
            self._parts = []


class _LinkExtractor(HTMLParser):
    """Collect ordinary anchor links without executing page JavaScript."""

    def __init__(self) -> None:
        super().__init__()
        self.links: list[tuple[str, str]] = []
        self._href: str | None = None
        self._text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.casefold() == "a":
            values = {key.casefold(): value or "" for key, value in attrs}
            self._href = values.get("href") or None
            self._text = []

    def handle_data(self, data: str) -> None:
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.casefold() == "a" and self._href:
            self.links.append((self._href, " ".join(self._text).strip()))
            self._href = None
            self._text = []


def strip_html(value: str | None) -> str:
    if not value:
        return ""
    parser = _TextExtractor()
    try:
        parser.feed(value)
        return re.sub(r"\s+", " ", " ".join(parser.parts)).strip()
    except Exception:
        return re.sub(r"<[^>]+>", " ", value).strip()


def fetch_text(url: str, timeout: int = 20) -> str:
    request = Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json,application/rss+xml,application/xml,text/html,*/*",
        },
    )
    with urlopen(request, timeout=timeout) as response:
        payload = response.read()
        charset = response.headers.get_content_charset() or "utf-8"
        return payload.decode(charset, errors="replace")


def _make_job(
    *,
    company: str,
    title: str,
    location: str = "",
    url: str = "",
    description: str = "",
    date_posted: str = "",
    salary: str = "",
    employment_type: str = "",
    source_url: str = "",
    ats: str = "",
) -> dict[str, str]:
    return {
        "company": company,
        "title": title,
        "location": location,
        "url": url,
        "description": strip_html(description),
        "date_posted": date_posted or "",
        "salary": salary or "",
        "employment_type": employment_type or "",
        "source_url": source_url,
        "ats": ats,
    }


def fetch_greenhouse(source: dict) -> list[dict[str, str]]:
    board = quote(source["board"], safe="")
    endpoint = f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true"
    payload = json.loads(fetch_text(endpoint))
    jobs = []
    if not isinstance(payload, dict) or not isinstance(payload.get("jobs"), list):
        raise ValueError("Invalid Greenhouse listing response")
    for item in payload["jobs"]:
        jobs.append(_make_job(
            company=source["company_name"],
            title=item.get("title", ""),
            location=(item.get("location") or {}).get("name", ""),
            url=item.get("absolute_url", ""),
            description=item.get("content", ""),
            date_posted=item.get("updated_at", ""),
            source_url=source.get("careers_url", endpoint),
            ats="greenhouse",
        ))
    return jobs


def fetch_lever(source: dict) -> list[dict[str, str]]:
    site = quote(source["board"], safe="")
    host = "api.eu.lever.co" if source.get("region", "global").casefold() == "eu" else "api.lever.co"
    endpoint = f"https://{host}/v0/postings/{site}?mode=json"
    payload = json.loads(fetch_text(endpoint))
    jobs = []
    if not isinstance(payload, list):
        raise ValueError("Invalid Lever listing response")
    for item in payload:
        categories = item.get("categories") or {}
        jobs.append(_make_job(
            company=source["company_name"],
            title=item.get("text", ""),
            location=categories.get("location", ""),
            url=item.get("hostedUrl") or item.get("applyUrl", ""),
            description=item.get("descriptionPlain") or item.get("description", ""),
            date_posted=str(item.get("createdAt", "")),
            employment_type=categories.get("commitment", ""),
            source_url=source.get("careers_url", endpoint),
            ats="lever",
        ))
    return jobs


def fetch_ashby(source: dict) -> list[dict[str, str]]:
    board = quote(source["board"], safe="")
    endpoint = f"https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true"
    payload = json.loads(fetch_text(endpoint))
    jobs = []
    if not isinstance(payload, dict) or not isinstance(payload.get("jobs"), list):
        raise ValueError("Invalid Ashby listing response")
    for item in payload["jobs"]:
        if item.get("isListed") is False:
            continue
        locations = [item.get("location", "")]
        locations.extend(
            entry.get("location", "")
            for entry in item.get("secondaryLocations", [])
            if isinstance(entry, dict)
        )
        compensation = item.get("compensation") or {}
        salary = (
            compensation.get("scrapeableCompensationSalarySummary")
            or compensation.get("compensationTierSummary")
            or compensation.get("summary")
            or ""
        )
        jobs.append(_make_job(
            company=source["company_name"],
            title=item.get("title", ""),
            location="; ".join(value for value in locations if value),
            url=item.get("jobUrl") or item.get("applyUrl", ""),
            description=item.get("descriptionHtml") or item.get("description", ""),
            date_posted=item.get("publishedAt", ""),
            salary=salary,
            employment_type=item.get("employmentType", ""),
            source_url=source.get("careers_url", endpoint),
            ats="ashby",
        ))
    return jobs


def fetch_smartrecruiters(source: dict) -> list[dict[str, str]]:
    company_id = quote(source["board"], safe="")
    jobs: list[dict[str, str]] = []
    offset = 0
    limit = 100
    while True:
        endpoint = (
            f"https://api.smartrecruiters.com/v1/companies/{company_id}/postings"
            f"?limit={limit}&offset={offset}&destination=PUBLIC"
        )
        payload = json.loads(fetch_text(endpoint))
        if not isinstance(payload, dict) or not isinstance(payload.get("content"), list):
            raise ValueError("Invalid SmartRecruiters listing response")
        page = payload["content"]
        for item in page:
            location = item.get("location") or {}
            location_text = ", ".join(
                str(location.get(key, "")).strip()
                for key in ("city", "region", "country")
                if location.get(key)
            )
            job_ad = item.get("jobAd") or {}
            sections = job_ad.get("sections") or {}
            description = " ".join(
                str(section.get("text", ""))
                for section in sections.values()
                if isinstance(section, dict)
            )
            jobs.append(_make_job(
                company=source["company_name"],
                title=item.get("name", ""),
                location=location_text,
                url=item.get("ref", ""),
                description=description,
                date_posted=item.get("releasedDate", ""),
                source_url=source.get("careers_url", endpoint),
                ats="smartrecruiters",
            ))
        if len(page) < limit:
            break
        offset += limit
    return jobs


def _teamtailor_feed_url(source: dict) -> str:
    careers_url = source.get("careers_url", "")
    if careers_url:
        parsed = urlsplit(careers_url)
        if parsed.scheme and parsed.netloc:
            path = parsed.path.rstrip("/")
            if not path:
                path = "/jobs"
            if not path.endswith(".rss"):
                path = path + ".rss" if path.endswith("/jobs") else path + "/jobs.rss"
            return f"{parsed.scheme}://{parsed.netloc}{path}"
    board = quote(source["board"], safe="")
    return f"https://{board}.teamtailor.com/jobs.rss"


def fetch_teamtailor(source: dict) -> list[dict[str, str]]:
    """Read Teamtailor's public RSS feed from the careers site's jobs page."""
    endpoint = _teamtailor_feed_url(source)
    root = ET.fromstring(fetch_text(endpoint).encode("utf-8"))
    if root.tag != "rss" or root.find("channel") is None:
        raise ValueError("Invalid Teamtailor RSS response")
    jobs = []
    for item in root.findall(".//item"):
        title = item.findtext("title", default="").strip()
        url = item.findtext("link", default="").strip()
        description = item.findtext("description", default="")
        content = item.find("{http://purl.org/rss/1.0/modules/content/}encoded")
        if content is not None and content.text:
            description = content.text
        location = item.findtext("location", default="").strip()
        if not location:
            location = "; ".join(
                node.text.strip()
                for node in item.findall("category")
                if node.text and re.search(r"london|united kingdom|\buk\b|remote", node.text, re.I)
            )
        jobs.append(_make_job(
            company=source["company_name"],
            title=title,
            location=location,
            url=url,
            description=description,
            date_posted=item.findtext("pubDate", default="").strip(),
            source_url=endpoint,
            ats="teamtailor",
        ))
    return [job for job in jobs if job["title"] and job["url"]]


def fetch_recruitee(source: dict) -> list[dict[str, str]]:
    """Fetch published offers from Recruitee's public careers-site endpoint."""
    board = quote(source["board"], safe="")
    endpoint = f"https://{board}.recruitee.com/api/offers/"
    payload = json.loads(fetch_text(endpoint))
    offers = payload if isinstance(payload, list) else next((payload[key] for key in ("offers", "jobs", "data") if isinstance(payload, dict) and isinstance(payload.get(key), list)), None)
    if not isinstance(offers, list):
        raise ValueError("Invalid Recruitee listing response")
    jobs = []
    for item in offers:
        if not isinstance(item, dict):
            continue
        locations = item.get("locations") or item.get("location") or []
        if isinstance(locations, dict):
            locations = [locations]
        location_parts = []
        for value in locations if isinstance(locations, list) else [locations]:
            if isinstance(value, str):
                location_parts.append(value)
            elif isinstance(value, dict):
                text = ", ".join(str(value.get(key, "")).strip() for key in ("city", "region", "country") if value.get(key))
                text = text or value.get("name", "")
                if text:
                    location_parts.append(text)
        job_url = item.get("careers_url") or item.get("careers_apply_url") or item.get("url") or ""
        if job_url:
            job_url = urljoin(endpoint, job_url)
        jobs.append(_make_job(
            company=source["company_name"],
            title=item.get("title") or item.get("name") or "",
            location="; ".join(location_parts),
            url=job_url,
            description=item.get("description") or item.get("description_html") or item.get("description_plain") or "",
            date_posted=item.get("published_at") or item.get("created_at") or "",
            employment_type=item.get("employment_type") or "",
            source_url=source.get("careers_url", endpoint),
            ats="recruitee",
        ))
    return [job for job in jobs if job["title"] and job["url"]]


def fetch_workable(source: dict) -> list[dict[str, str]]:
    """Use Workable's documented public account endpoint (no API token required)."""
    board = quote(source["board"], safe="")
    endpoint = f"https://www.workable.com/api/accounts/{board}?details=true"
    payload = json.loads(fetch_text(endpoint))
    postings = payload if isinstance(payload, list) else next((payload[key] for key in ("jobs", "results", "data") if isinstance(payload, dict) and isinstance(payload.get(key), list)), None)
    if not isinstance(postings, list):
        raise ValueError("Invalid Workable listing response")
    jobs = []
    for item in postings:
        if not isinstance(item, dict):
            continue
        if item.get("state") and item.get("state") != "published":
            continue
        location = item.get("location") or {}
        if isinstance(location, dict):
            location = location.get("location_str") or ", ".join(
                str(location.get(key, "")).strip()
                for key in ("city", "region", "country")
                if location.get(key)
            )
        salary_data = item.get("salary") or {}
        salary = ""
        if isinstance(salary_data, dict):
            low, high = salary_data.get("salary_from"), salary_data.get("salary_to")
            currency = salary_data.get("salary_currency", "")
            if low is not None or high is not None:
                salary = f"{low or ''}-{high or ''} {currency}".strip(" -")
        job_url = item.get("shortlink") or item.get("url") or item.get("application_url") or ""
        jobs.append(_make_job(
            company=source["company_name"],
            title=item.get("title") or item.get("full_title") or "",
            location=str(location or ""),
            url=job_url,
            description=item.get("description") or item.get("description_html") or "",
            date_posted=item.get("created_at") or "",
            salary=salary,
            employment_type=item.get("employment_type") or "",
            source_url=source.get("careers_url", endpoint),
            ats="workable",
        ))
    return [job for job in jobs if job["title"] and job["url"]]


def _walk_jsonld(value):
    if isinstance(value, list):
        for item in value:
            yield from _walk_jsonld(item)
    elif isinstance(value, dict):
        types = value.get("@type", [])
        if isinstance(types, str):
            types = [types]
        if any(str(item).casefold() == "jobposting" for item in types):
            yield value
        for key in ("@graph", "mainEntity", "itemListElement"):
            if key in value:
                yield from _walk_jsonld(value[key])


def _jsonld_location(job: dict) -> str:
    location = job.get("jobLocation") or job.get("jobLocationType") or ""
    items = location if isinstance(location, list) else [location]
    values = []
    for item in items:
        if isinstance(item, dict):
            address = item.get("address") or {}
            if isinstance(address, str):
                values.append(address)
            elif isinstance(address, dict):
                values.extend(
                    str(address.get(key, ""))
                    for key in ("addressLocality", "addressRegion", "addressCountry")
                    if address.get(key)
                )
        elif item:
            values.append(str(item))
    return ", ".join(values)


def _jsonld_jobs(html: str, source: dict, page_url: str) -> list[dict[str, str]]:
    parser = _JsonLdExtractor()
    parser.feed(html)
    jobs = []
    for block in parser.blocks:
        try:
            data = json.loads(block)
        except json.JSONDecodeError:
            continue
        for item in _walk_jsonld(data):
            organisation = item.get("hiringOrganization") or {}
            salary = item.get("baseSalary") or {}
            salary_text = ""
            if isinstance(salary, dict):
                value = salary.get("value") or {}
                salary_text = str(value.get("value", "")) if isinstance(value, dict) else str(value)
                if salary.get("currency"):
                    salary_text = f"{salary.get('currency')} {salary_text}".strip()
            job_url = urljoin(page_url, item.get("url") or page_url)
            jobs.append(_make_job(
                company=source.get("company_name") or organisation.get("name", ""),
                title=item.get("title", ""),
                location=_jsonld_location(item),
                url=job_url,
                description=item.get("description", ""),
                date_posted=item.get("datePosted", ""),
                salary=salary_text,
                employment_type=str(item.get("employmentType", "")),
                source_url=page_url,
                ats="jsonld",
            ))
    return jobs


def fetch_jsonld_site(source: dict, max_pages: int = 6) -> list[dict[str, str]]:
    """Check a careers landing page and a few same-site job links for JobPosting JSON-LD.

    This is deliberately shallow: it avoids site-wide crawling and only follows
    links whose URL or anchor text looks like a job/vacancy detail page.
    """
    page_url = source.get("page_url") or source.get("careers_url")
    if not page_url:
        raise ValueError("JSON-LD source requires page_url or careers_url")

    root_html, page_url = fetch_public_page(page_url)
    root = urlsplit(page_url)
    allowed_host = (root.hostname or "").casefold()
    collected = _jsonld_jobs(root_html, source, page_url)

    parser = _LinkExtractor()
    parser.feed(root_html)
    visited = {page_url}
    page_candidates = []
    for href, label in parser.links:
        absolute = urljoin(page_url, href)
        parsed = urlsplit(absolute)
        if parsed.scheme not in {"http", "https"} or (parsed.hostname or "").casefold() != allowed_host:
            continue
        path_and_label = f"{parsed.path} {label}".casefold()
        if not any(term in path_and_label for term in JOB_PATH_TERMS):
            continue
        if absolute not in visited:
            visited.add(absolute)
            page_candidates.append(absolute)

    for job_page in page_candidates[: max(0, max_pages - 1)]:
        try:
            html, final_url = fetch_public_page(job_page)
            if (urlsplit(final_url).hostname or "").casefold() == allowed_host:
                collected.extend(_jsonld_jobs(html, source, final_url))
        except Exception:
            # One dead or blocked detail page must not hide other public vacancies.
            continue

    unique = {}
    for job in collected:
        unique.setdefault(job.get("url") or (job.get("title"), job.get("location")), job)
    return list(unique.values())


def fetch_jsonld_page(source: dict) -> list[dict[str, str]]:
    """Backward-compatible name for the shallow careers-page crawler."""
    return fetch_jsonld_site(source)


def _workday_page(endpoint: str, offset: int, limit: int, search: str) -> dict:
    request = Request(endpoint, method="POST",
        data=json.dumps({"appliedFacets": {}, "limit": limit, "offset": offset,
                         "searchText": search}).encode("utf-8"),
        headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                 "Content-Type": "application/json"})
    with urlopen(request, timeout=20) as response:
        return json.load(response)


def fetch_workday(source: dict) -> list[dict[str, str]]:
    """Best-effort adapter for the public Workday career site's listing interface.

    Uses targeted search terms rather than downloading huge worldwide job boards.
    Results have listing metadata, not full descriptions. This is not a supported
    public API and may change or reject requests.
    """
    parsed = urlsplit(source.get("careers_url", ""))
    host = parsed.hostname or ""
    if parsed.scheme != "https" or not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.myworkdayjobs\.com", host):
        raise ValueError("Expected a public Workday career-board URL")
    tenant = host.split(".")[0]
    site = source["board"]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", site):
        raise ValueError("Invalid Workday site identifier")
    endpoint = f"https://{host}/wday/cxs/{tenant}/{site}/jobs"
    public = f"https://{host}/{site}"
    jobs = {}
    limit = 20
    # Cap each search so a broken paginator cannot run forever. Fail rather than
    # claim completeness when the board returns more results than we can scan.
    for term in ("support", "technical account", "integration", "technical operations", "platform operations"):
        for offset in range(0, 1000, limit):
            payload = _workday_page(endpoint, offset, limit, term)
            time.sleep(0.25)
            page = payload.get("jobPostings") if isinstance(payload, dict) else None
            if not isinstance(page, list) or not isinstance(payload.get("total"), int):
                raise ValueError("Invalid Workday listing response")
            for item in page:
                path = item.get("externalPath", "")
                if not path.startswith("/job/") or not item.get("title"):
                    continue
                jobs[path] = _make_job(
                    company=source["company_name"], title=item["title"],
                    location=item.get("locationsText", ""), url=public + path,
                    date_posted="", source_url=public, ats="workday")
            if offset + len(page) >= payload["total"]:
                break
            if len(page) != limit:
                raise ValueError("Incomplete Workday page")
        else:
            raise ValueError("Workday search exceeds bounded pagination")
    return list(jobs.values())


ADAPTERS = {
    "greenhouse": fetch_greenhouse,
    "lever": fetch_lever,
    "ashby": fetch_ashby,
    "smartrecruiters": fetch_smartrecruiters,
    "teamtailor": fetch_teamtailor,
    "recruitee": fetch_recruitee,
    "workable": fetch_workable,
    "jsonld": fetch_jsonld_page,
    "workday": fetch_workday,
}


def fetch_source_jobs(source: dict) -> list[dict[str, str]]:
    """Fetch publicly listed jobs from one configured careers source."""
    ats = (source.get("ats") or "").casefold()
    if ats not in ADAPTERS:
        raise ValueError(f"Unsupported ATS '{ats}'. Supported: {', '.join(ADAPTERS)}")
    required = ["company_name"]
    if ats != "jsonld":
        required.append("board")
    missing = [key for key in required if not source.get(key)]
    if missing:
        raise ValueError(f"Source is missing required fields: {', '.join(missing)}")
    return ADAPTERS[ats](source)
