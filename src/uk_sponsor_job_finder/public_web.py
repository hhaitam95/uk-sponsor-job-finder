"""Bounded public-web requests for unverified employer-site discovery.

Check DNS and every redirect for public addresses; this is a defence in depth,
not a DNS-pinning or network-isolation sandbox. Never send credentials.
"""
from __future__ import annotations

import ipaddress
import socket
from functools import lru_cache
from urllib.error import HTTPError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from urllib.robotparser import RobotFileParser

USER_AGENT = "UKSponsorJobFinder/0.3 (+https://github.com/hhaitam95/uk-sponsor-job-finder)"
MAX_PAGE_BYTES = 4 * 1024 * 1024


def assert_public_url(url: str) -> None:
    parsed = urlsplit(url)
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname
            or parsed.username or parsed.password or parsed.port not in {None, 80, 443}):
        raise ValueError("Only ordinary public HTTP(S) URLs are allowed")
    host = parsed.hostname.rstrip(".")
    addresses = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80),
                                  type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(info[4][0]).is_global for info in addresses):
        raise ValueError("Non-public web destination")


class PublicRedirectHandler(HTTPRedirectHandler):
    def __init__(self, respect_robots=False):
        super().__init__()
        self.respect_robots = respect_robots

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        assert_public_url(newurl)
        if self.respect_robots:
            check_robots(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def read_public_text(url: str, *, max_bytes: int = MAX_PAGE_BYTES, timeout: int = 12, respect_robots: bool = False) -> tuple[str, str]:
    assert_public_url(url)
    if respect_robots:
        check_robots(url)
    request = Request(url, headers={"User-Agent": USER_AGENT,
                                   "Accept": "text/html,application/xml,text/plain,*/*;q=0.1"})
    with build_opener(ProxyHandler({}), PublicRedirectHandler(respect_robots)).open(request, timeout=timeout) as response:
        payload = response.read(max_bytes + 1)
        if len(payload) > max_bytes:
            raise ValueError("Public response exceeds size limit")
        charset = response.headers.get_content_charset() or "utf-8"
        try:
            text = payload.decode(charset, errors="replace")
        except LookupError:
            text = payload.decode("utf-8", errors="replace")
        return text, response.geturl()


@lru_cache(maxsize=4096)
def _robots(origin: str) -> RobotFileParser:
    parser = RobotFileParser(origin + "/robots.txt")
    try:
        text, _ = read_public_text(parser.url, max_bytes=512 * 1024)
    except HTTPError as exc:
        # A missing robots file is not a disallow; other failures are not bypassed.
        if exc.code in {404, 410}:
            parser.allow_all = True
            return parser
        raise
    parser.parse(text.splitlines())
    return parser


def check_robots(url: str) -> None:
    parsed = urlsplit(url)
    origin = urlunsplit((parsed.scheme, parsed.netloc, "", "", ""))
    if not _robots(origin).can_fetch(USER_AGENT, url):
        raise PermissionError("robots.txt disallows this page")


def fetch_public_page(url: str) -> tuple[str, str]:
    return read_public_text(url, respect_robots=True)
