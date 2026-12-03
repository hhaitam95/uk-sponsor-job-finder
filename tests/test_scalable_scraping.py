import json
from datetime import timedelta

from uk_sponsor_job_finder import discovery, jobs
from scripts import scan_discoveries


def test_detect_workday_locale_and_eu_lever():
    assert discovery.detect_ats("https://acme.wd1.myworkdayjobs.com/en-US/External/job/123") == ("workday", "External")
    assert discovery.detect_ats("https://jobs.eu.lever.co/acme/123") == ("lever", "acme")


def test_search_rss_rejects_non_rss_payload():
    import pytest
    with pytest.raises(ValueError):
        discovery.parse_rss_results(b"<html><body>Blocked</body></html>")


def test_discovery_prefers_new_names_deduplicates_and_preserves_prior_candidate(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(discovery.RequestPacer, "wait", lambda self: None)
    register = tmp_path / "register.csv"
    register.write_text(
        "Organisation Name,Town/City,County,Type & Rating,Route\n"
        "Alpha Ltd,London,London,Worker (A rating),Skilled Worker\n"
        "Alpha Ltd,Westminster,London,Worker (A rating),Skilled Worker\n"
        "Beta Ltd,London,London,Worker (A rating),Skilled Worker\n",
        encoding="utf-8",
    )
    state = tmp_path / "state.json"
    output = tmp_path / "output.json"
    old = {"sponsor_name": "Alpha Ltd", "status": "candidate_found",
           "last_checked": (discovery.utc_now() - timedelta(days=40)).isoformat(),
           "candidate": {"candidate_url": "https://alpha.example/jobs"}}
    state.write_text(json.dumps({"checked": {"alpha ltd": old}}))
    calls = []
    monkeypatch.setattr(discovery, "free_search", lambda query: calls.append(query) or [])
    assert discovery.discover_register(register, state, output, limit=1, workers=1) == (1, 0)
    assert calls == ['"Beta" careers jobs UK']
    assert discovery.discover_register(register, state, output, limit=2, workers=1) == (1, 0)
    assert calls[-1] == '"Alpha" careers jobs UK'
    assert len(calls) == 2
    assert json.loads(state.read_text())["checked"]["alpha ltd"]["candidate"] == old["candidate"]


def test_source_queue_uses_supported_alternative_and_deduplicates():
    record = {"sponsor_name": "Acme Ltd", "status": "candidate_found",
              "candidate": {"candidate_type": "company_site", "confidence_score": 80},
              "alternatives": [{"candidate_type": "ats_board", "ats": "lever", "ats_board": "acme",
                                "candidate_url": "https://jobs.eu.lever.co/acme", "confidence_score": 70}]}
    sources = scan_discoveries.source_queue([record, dict(record, sponsor_name="Acme Group")], [])
    assert len(sources) == 1
    assert next(iter(sources.values()))["region"] == "eu"


def test_incremental_scan_retains_matches_on_failure_then_removes_on_successful_empty(tmp_path, monkeypatch):
    monkeypatch.setattr(scan_discoveries.RequestPacer, "wait", lambda self: None)
    candidate = {"sponsor_name": "Acme Ltd", "status": "candidate_found",
                 "candidate": {"candidate_type": "ats_board", "ats": "ashby", "ats_board": "acme",
                               "candidate_url": "https://jobs.ashbyhq.com/acme", "confidence_score": 85}}
    paths = {name: tmp_path / (name + ".json") for name in ("candidates", "profile", "output", "state", "configured")}
    paths["candidates"].write_text(json.dumps([candidate]))
    paths["profile"].write_text(json.dumps({"primary_title_keywords": ["technical support engineer"]}))
    job = {"title": "Technical Support Engineer", "location": "London", "url": "https://jobs.ashbyhq.com/acme/123"}
    calls = []

    def fetch(source):
        calls.append(source)
        return [dict(job)]

    monkeypatch.setattr(scan_discoveries, "fetch_source_jobs", fetch)

    def scan():
        return scan_discoveries.scan(str(paths["candidates"]), str(paths["profile"]), str(paths["output"]),
                                     state_path=str(paths["state"]), configured_path=str(paths["configured"]), workers=1)

    assert len(scan()) == 1
    assert len(scan()) == 1
    assert len(calls) == 1

    def make_due():
        state = json.loads(paths["state"].read_text())
        record = next(iter(state["sources"].values()))
        record["last_success"] = (discovery.utc_now() - timedelta(days=2)).isoformat()
        record.pop("retry_after", None)
        paths["state"].write_text(json.dumps(state))

    make_due()
    def fail(source):
        raise TimeoutError("temporary network failure")

    monkeypatch.setattr(scan_discoveries, "fetch_source_jobs", fail)
    result = scan()
    assert len(result) == 1
    assert result[0]["scan_status"] == "stale"
    make_due()
    monkeypatch.setattr(scan_discoveries, "fetch_source_jobs", lambda source: [])
    assert scan() == []


def test_workday_listing_adapter(monkeypatch):
    calls = []
    def fetch(endpoint, offset, limit, search):
        calls.append((endpoint, offset, search))
        return {"total": 1, "jobPostings": [{"title": "Technical Support Engineer",
                "externalPath": "/job/London/Tech-Support_R1", "locationsText": "London"}]}
    monkeypatch.setattr(jobs, "_workday_page", fetch)
    monkeypatch.setattr(jobs.time, "sleep", lambda seconds: None)
    result = jobs.fetch_workday({"company_name": "Acme", "board": "External",
                                "careers_url": "https://acme.wd1.myworkdayjobs.com/External"})
    assert len(result) == 1
    assert result[0]["url"] == "https://acme.wd1.myworkdayjobs.com/External/job/London/Tech-Support_R1"
    assert len(calls) == 5
    assert calls[0][0] == "https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/External/jobs"


def test_bad_feed_is_not_successful_empty(monkeypatch):
    import pytest
    monkeypatch.setattr(jobs, "fetch_text", lambda url: '{"error":"temporary"}')
    with pytest.raises(ValueError):
        jobs.fetch_greenhouse({"company_name": "Acme", "board": "acme"})


def test_linked_careers_prefers_ats_and_ignores_unrelated_links():
    html = ('<a href="/careers">Careers</a>'
            '<a href="https://jobs.ashbyhq.com/acme">Open roles</a>'
            '<a href="https://unrelated.example/jobs">Jobs</a>')
    candidates = discovery.linked_career_candidates("Acme Ltd", "https://acme.example/", html)
    assert candidates[0]["ats"] == "ashby"
    assert candidates[0]["linked_from"] == "https://acme.example/"
    assert all("unrelated" not in candidate["candidate_url"] for candidate in candidates)


def test_public_web_rejects_private_destination(monkeypatch):
    import pytest
    from uk_sponsor_job_finder import public_web
    monkeypatch.setattr(public_web.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("127.0.0.1", 443))])
    with pytest.raises(ValueError):
        public_web.assert_public_url("https://example.test/")
