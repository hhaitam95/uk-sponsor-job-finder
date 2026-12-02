from uk_sponsor_job_finder.discovery import (
    _candidate_for_result,
    detect_ats,
    discover_one,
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
            "url": "https://another-company.example/careers",
            "snippet": "Open roles",
        }
    ]
    record = discover_one("Example Ltd", results)
    assert record["status"] == "not_found"
    assert record["candidate"] is None
