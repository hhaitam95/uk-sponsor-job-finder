"""Public careers-board adapters and lightweight JSON-LD extraction."""

from __future__ import annotations

import json
import re
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlparse
from urllib.request import Request, urlopen


USER_AGENT = "UKSponsorJobFinder/0.1 (+https://github.com/hhaitam95/uk-sponsor-job-finder)"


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


def strip_html(value: str | None) -> str:
    if not value:
        return ""
    parser = _TextExtractor()
    try:
        parser.feed(value)
        return re.sub(r"\s+", " ", " ".join(parser.parts)).strip()
    except Exception:
        return re.sub(r"<[^>]+>", " ", value).strip()


def fetch_text(url: str, timeout: int = 25) -> str:
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json,text/html,*/*"})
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
    for item in payload.get("jobs", []):
        jobs.append(
            _make_job(
                company=source["company_name"],
                title=item.get("title", ""),
                location=(item.get("location") or {}).get("name", ""),
                url=item.get("absolute_url", ""),
                description=item.get("content", ""),
                date_posted=item.get("updated_at", ""),
                source_url=source.get("careers_url", endpoint),
                ats="greenhouse",
            )
        )
    return jobs


def fetch_lever(source: dict) -> list[dict[str, str]]:
    site = quote(source["board"], safe="")
    host = "api.eu.lever.co" if source.get("region", "global").casefold() == "eu" else "api.lever.co"
    endpoint = f"https://{host}/v0/postings/{site}?mode=json"
    payload = json.loads(fetch_text(endpoint))
    jobs = []
    for item in payload if isinstance(payload, list) else []:
        categories = item.get("categories") or {}
        jobs.append(
            _make_job(
                company=source["company_name"],
                title=item.get("text", ""),
                location=categories.get("location", ""),
                url=item.get("hostedUrl") or item.get("applyUrl", ""),
                description=item.get("descriptionPlain") or item.get("description", ""),
                date_posted=str(item.get("createdAt", "")),
                employment_type=categories.get("commitment", ""),
                source_url=source.get("careers_url", endpoint),
                ats="lever",
            )
        )
    return jobs


def fetch_ashby(source: dict) -> list[dict[str, str]]:
    board = quote(source["board"], safe="")
    endpoint = f"https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true"
    payload = json.loads(fetch_text(endpoint))
    jobs = []
    for item in payload.get("jobs", []):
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
        jobs.append(
            _make_job(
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
            )
        )
    return jobs


def fetch_smartrecruiters(source: dict) -> list[dict[str, str]]:
    company_id = quote(source["board"], safe="")
    jobs: list[dict[str, str]] = []
    offset = 0
    limit = 100
    while True:
        endpoint = (
            f"https://api.smartrecruiters.com/v1/companies/{company_id}/postings"
            f"?limit={limit}&offset={offset}"
        )
        payload = json.loads(fetch_text(endpoint))
        page = payload.get("content", [])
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
            jobs.append(
                _make_job(
                    company=source["company_name"],
                    title=item.get("name", ""),
                    location=location_text,
                    url=item.get("ref", ""),
                    description=description,
                    date_posted=item.get("releasedDate", ""),
                    source_url=source.get("careers_url", endpoint),
                    ats="smartrecruiters",
                )
            )
        if len(page) < limit:
            break
        offset += limit
    return jobs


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
    if isinstance(location, list):
        items = location
    else:
        items = [location]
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


def fetch_jsonld_page(source: dict) -> list[dict[str, str]]:
    page_url = source.get("page_url") or source.get("careers_url")
    if not page_url:
        raise ValueError("JSON-LD source requires page_url or careers_url")
    html = fetch_text(page_url)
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
            jobs.append(
                _make_job(
                    company=source.get("company_name") or organisation.get("name", ""),
                    title=item.get("title", ""),
                    location=_jsonld_location(item),
                    url=item.get("url") or page_url,
                    description=item.get("description", ""),
                    date_posted=item.get("datePosted", ""),
                    salary=salary_text,
                    employment_type=str(item.get("employmentType", "")),
                    source_url=page_url,
                    ats="jsonld",
                )
            )
    return jobs


ADAPTERS = {
    "greenhouse": fetch_greenhouse,
    "lever": fetch_lever,
    "ashby": fetch_ashby,
    "smartrecruiters": fetch_smartrecruiters,
    "jsonld": fetch_jsonld_page,
}


def fetch_source_jobs(source: dict) -> list[dict[str, str]]:
    """Fetch published jobs from one configured public careers source."""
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
