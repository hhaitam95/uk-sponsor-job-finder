from uk_sponsor_job_finder.discovery import (
    _candidate_for_result,
    detect_ats,
    discover_one,
    parse_rss_results,
)


def test_detects_supported_greenhouse_board_and_slug():
    ats, board = detect_ats("https://job-boards.greenhouse.io/example/jobs/123")
    assert ats == "greenhouse"
    assert board == "example"


def test_detects_ashby_board():
    ats, board = detect_ats("https://jobs.ashbyhq.com/example/123")
    assert ats == "ashby"
    assert board == "example"


def test_discards_job_aggregator_results():
    result = {
        "title": "Example jobs - Indeed",
        "url": "https://uk.indeed.com/jobs?q=Example",
        "snippet": "Example careers and vacancies",
    }
    assert _candidate_for_result("Example Ltd", result) is None


def test_career_page_candidate_requires_company_name_match_and_is_unverified():
    results = [
        {
            "title": "Careers at Example",
            "url": "https://careers.example.com/jobs",
            "snippet": "Join Example and build software",
        }
    ]
    record = discover_one("Example Ltd", results)
    assert record["status"] == "candidate_found"
    assert record["candidate"]["candidate_type"] == "careers_page"
    assert record["verification_status"] == "needs_human_review"


def test_unrelated_company_results_do_not_become_candidates():
    results = [
        {
            "title": "Careers at Another Company",
            "url": "https://another-company.test/careers",
            "snippet": "Open roles",
        }
    ]
    record = discover_one("Example Ltd", results)
    assert record["status"] == "not_found"
    assert record["candidate"] is None



def test_parses_public_rss_search_results_without_api_key():
    payload = b"""<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Example Careers</title>
        <link>https://careers.example.com/jobs</link>
        <description>Jobs at Example</description>
      </item>
    </channel></rss>"""
    results = parse_rss_results(payload)
    assert results == [{
        "title": "Example Careers",
        "url": "https://careers.example.com/jobs",
        "snippet": "Jobs at Example",
    }]


def test_empty_rss_feed_returns_no_results():
    payload = b"""<?xml version="1.0"?><rss version="2.0"><channel /></rss>"""
    assert parse_rss_results(payload) == []



def test_detects_workable_public_career_board():
    ats, board = detect_ats("https://apply.workable.com/example/jobs/123")
    assert ats == "workable"
    assert board == "example"


def test_detects_teamtailor_career_board():
    ats, board = detect_ats("https://example.teamtailor.com/jobs")
    assert ats == "teamtailor"
    assert board == "example"


def test_detects_recruitee_career_board():
    ats, board = detect_ats("https://example.recruitee.com/o/technical-support")
    assert ats == "recruitee"
    assert board == "example"
