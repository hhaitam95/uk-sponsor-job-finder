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
