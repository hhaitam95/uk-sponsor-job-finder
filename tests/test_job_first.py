from datetime import datetime, timezone
from uk_sponsor_job_finder import job_first as jf

NOW = datetime(2026, 12, 3, 10, tzinfo=timezone.utc)
JOB = {"company": "Acme", "title": "Product Support Engineer", "location": "London, GB",
       "url": "https://jobs.ashbyhq.com/acme/123", "date_posted": "2026-11-30"}


def test_expired_and_future_date():
    assert not jf.fresh(dict(JOB, valid_through="2026-12-01"), NOW)
    assert not jf.fresh(dict(JOB, date_posted="2027-01-01"), NOW)
    assert jf.fresh(JOB, NOW)


def test_current_ats_membership_requires_same_vacancy():
    assert jf.validate(JOB, [], NOW) is None
    assert jf.validate(JOB, [dict(JOB, url="https://jobs.ashbyhq.com/acme/456")], NOW) is None
    result = jf.validate(JOB, [JOB], NOW)
    assert result["availability_evidence"] == "Present in current employer ATS listings"
    assert result["posting_date_evidence"]


def test_generic_200_and_closed_page_rejected():
    assert jf.explicit_open_page(JOB, "<html>Careers at Acme</html>", JOB["url"], NOW) is None
    assert jf.explicit_open_page(JOB, "<p>This position is no longer available</p>", JOB["url"], NOW) is None


def test_structured_employer_post_with_future_deadline():
    html = '''<script type="application/ld+json">
    {"@type":"JobPosting","title":"Product Support Engineer","datePosted":"2026-12-02",
    "validThrough":"2026-12-31","hiringOrganization":{"name":"Acme"}}
    </script>'''
    result = jf.explicit_open_page(JOB, html, JOB["url"], NOW)
    assert result["date_posted"] == "2026-12-02"
    assert result["posting_date_evidence"] == "Employer JobPosting datePosted"
    assert jf.explicit_open_page(JOB, html.replace("2026-12-31", "2026-12-01"), JOB["url"], NOW) is None


def test_original_date_not_guessed_from_aggregator():
    job = dict(JOB, url="https://job-boards.greenhouse.io/acme/jobs/123")
    result = jf.validate(job, [dict(job, date_posted="2026-12-03")], NOW)
    assert result["date_posted"] == ""


def test_sponsor_match_does_not_guess_ambiguous_brand():
    index = ({"acme ltd": "Acme Ltd"}, {"acme": {"Acme Ltd", "Acme Plc"}}, {})
    assert jf.employer_match("Acme Ltd", index)[0] == "Acme Ltd"
    assert jf.employer_match("Acme", index) is None
    assert jf.employer_match("Acme Retail", index) is None


def test_jsonld_feed_and_query_identity():
    row = {"@type": "JobPosting", "title": JOB["title"], "url": JOB["url"],
           "hiringOrganization": {"name": "Acme"},
           "jobLocation": {"address": {"addressLocality": "London", "addressCountry": "GB"}}}
    assert jf.decode_row(jf.extract_rows({"jobs": [row]})[0])["location"] == "London, GB"
    assert not jf.same_job("https://acme.test/job?id=1", "https://acme.test/job?id=2")


def test_workday_requires_explicit_can_apply_and_valid_deadline(monkeypatch):
    url = "https://acme.wd1.myworkdayjobs.com/en-US/External/job/London/Product-Support_R1"
    job = dict(JOB, url=url)
    seen = []
    info = {"title": JOB["title"], "externalUrl": url, "canApply": True,
            "startDate": "2026-12-02", "endDate": "2026-12-31",
            "location": "London, United Kingdom", "jobDescription": "<p>Support SaaS</p>"}
    def fetch(endpoint):
        seen.append(endpoint)
        return {"jobPostingInfo": info}
    monkeypatch.setattr(jf, "fetch_json", fetch)
    result = jf.validate(job, None, NOW)
    assert result["date_posted"].startswith("2026-12-02")
    assert result["availability_evidence"].startswith("Workday")
    assert seen == ["https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/External/job/London/Product-Support_R1"]
    info["canApply"] = False
    assert jf.validate(job, None, NOW) is None
    info["canApply"] = True
    info["endDate"] = "2026-12-01"
    assert jf.validate(job, None, NOW) is None


def test_non_uk_london_and_invalid_expiry_are_rejected():
    assert not jf.london_job(dict(JOB, location="London, Ontario, Canada"), {})
    assert jf.london_job(JOB, {})
    assert not jf.fresh(dict(JOB, valid_through="unknown deadline"), NOW)


def test_ashby_application_url_matches_posting():
    assert jf.same_job(JOB["url"], JOB["url"] + "/application")
    assert not jf.same_job(JOB["url"], JOB["url"].replace("/123", "/456") + "/application")


def test_london_multilocation():
    assert jf.london_job(dict(JOB, location="London, United Kingdom; New York, USA"), {})
    assert not jf.london_job(dict(JOB, location="London, Ontario, Canada; New York, USA"), {})


def test_snapshot_cache_filters_old_and_unmatched_rows(tmp_path, monkeypatch):
    from io import BytesIO
    payload = (
        "company,platform,jobId,title,locations,applyUrl,postedAt,scrapedAt\n"
        "Acme,ashby,123,Product Support Engineer,London,https://jobs.ashbyhq.com/acme/123,2026-12-01,2026-12-03T08:00:00Z\n"
        "Acme,ashby,456,Product Support Engineer,London,https://jobs.ashbyhq.com/acme/456,2026-11-01,2026-11-01T08:00:00Z\n"
        "Other,ashby,123,Product Support Engineer,London,https://jobs.ashbyhq.com/other/123,2026-12-01,2026-12-03T08:00:00Z\n"
    ).encode()
    calls = []
    def fetch(*args, **kwargs):
        calls.append(True)
        return BytesIO(payload)
    monkeypatch.setattr(jf, "urlopen", fetch)
    index = ({"acme ltd": "Acme Ltd"}, {"acme": {"Acme Ltd"}}, {})
    profile = {"primary_title_keywords": ["product support engineer"]}
    cache = tmp_path / "cache.json"
    jobs, count, error = jf.snapshot_leads(cache, index, profile, NOW)
    assert count == 3 and not error and len(jobs) == 1
    assert jobs[0]["date_posted"] == ""  # never promote a snapshot date to posted date
    assert jobs[0]["source_reported_date"] == "2026-12-01"
    assert jf.snapshot_leads(cache, index, profile, NOW)[0] == jobs
    assert len(calls) == 1


def test_watchlist_prioritizes_previous_board_and_skips_ambiguous_names(tmp_path):
    import json
    candidates = [
        {"sponsor_name": "Acme Ltd", "candidate": {"confidence_score": 65, "result_title": "Acme",
            "candidate_url": "https://jobs.ashbyhq.com/acme"}},
        {"sponsor_name": "Other Ltd", "candidate": {"confidence_score": 65, "result_title": "Other",
            "candidate_url": "https://jobs.lever.co/other"}},
    ]
    file = tmp_path / "candidates.json"
    file.write_text(json.dumps(candidates))
    index = ({"acme ltd": "Acme Ltd", "other ltd": "Other Ltd"},
             {"acme": {"Acme Ltd"}, "other": {"Other Ltd", "Other Plc"}}, {})
    sources = jf.watch_sources(file, [JOB], index, [], NOW)
    assert len(sources) == 1 and sources[0]["board"] == "acme"
