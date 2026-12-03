import json

from uk_sponsor_job_finder import jobs


def test_teamtailor_rss_adapter_extracts_public_jobs(monkeypatch):
    payload = """<?xml version="1.0"?>
    <rss version="2.0"><channel><item>
      <title>Technical Support Engineer</title>
      <link>https://acme.teamtailor.com/jobs/123</link>
      <description><![CDATA[Support REST APIs and troubleshoot production incidents.]]></description>
      <pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate>
      <location>London, United Kingdom</location>
    </item></channel></rss>"""
    seen = []

    def fake_fetch(url):
        seen.append(url)
        return payload

    monkeypatch.setattr(jobs, "fetch_text", fake_fetch)
    result = jobs.fetch_teamtailor({
        "company_name": "Acme",
        "board": "acme",
        "careers_url": "https://acme.teamtailor.com/jobs",
    })

    assert seen == ["https://acme.teamtailor.com/jobs.rss"]
    assert len(result) == 1
    assert result[0]["title"] == "Technical Support Engineer"
    assert result[0]["location"] == "London, United Kingdom"
    assert result[0]["ats"] == "teamtailor"


def test_recruitee_adapter_reads_public_offers(monkeypatch):
    payload = {
        "offers": [{
            "title": "Application Support Engineer",
            "careers_url": "https://acme.recruitee.com/o/app-support",
            "description": "<p>Support SaaS integrations and SQL.</p>",
            "locations": [{"city": "London", "country": "United Kingdom"}],
            "published_at": "2026-12-01",
        }]
    }
    monkeypatch.setattr(jobs, "fetch_text", lambda url: json.dumps(payload))
    result = jobs.fetch_recruitee({
        "company_name": "Acme",
        "board": "acme",
        "careers_url": "https://acme.recruitee.com",
    })

    assert len(result) == 1
    assert result[0]["title"] == "Application Support Engineer"
    assert result[0]["location"] == "London, United Kingdom"
    assert result[0]["description"] == "Support SaaS integrations and SQL."
    assert result[0]["ats"] == "recruitee"


def test_workable_public_adapter_keeps_published_roles(monkeypatch):
    payload = {
        "jobs": [
            {
                "title": "Product Support Engineer",
                "state": "published",
                "shortlink": "https://apply.workable.com/j/123",
                "location": {"location_str": "London, United Kingdom"},
                "description": "<p>REST APIs, Python and Linux.</p>",
                "created_at": "2026-12-01",
                "salary": {"salary_from": 55000, "salary_to": 65000, "salary_currency": "gbp"},
            },
            {
                "title": "Internal Draft",
                "state": "draft",
                "shortlink": "https://apply.workable.com/j/456",
            },
        ]
    }
    seen = []
    monkeypatch.setattr(jobs, "fetch_text", lambda url: seen.append(url) or json.dumps(payload))
    result = jobs.fetch_workable({
        "company_name": "Acme",
        "board": "acme",
        "careers_url": "https://apply.workable.com/acme",
    })

    assert seen == ["https://www.workable.com/api/accounts/acme?details=true"]
    assert len(result) == 1
    assert result[0]["title"] == "Product Support Engineer"
    assert result[0]["location"] == "London, United Kingdom"
    assert result[0]["salary"] == "55000-65000 gbp"
    assert result[0]["ats"] == "workable"


def test_generic_careers_crawler_follows_same_site_job_links_for_jsonld(monkeypatch):
    root_url = "https://careers.acme.example/jobs"
    root_html = """
    <html><body>
      <a href="/jobs/123">Technical Support Engineer</a>
      <a href="https://another.example/jobs/999">External job</a>
      <a href="/about">About us</a>
    </body></html>
    """
    detail_html = """
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        "title": "Technical Support Engineer",
        "description": "Troubleshoot APIs and Linux incidents.",
        "datePosted": "2026-12-01",
        "url": "/jobs/123",
        "jobLocation": {
          "@type": "Place",
          "address": {
            "@type": "PostalAddress",
            "addressLocality": "London",
            "addressCountry": "United Kingdom"
          }
        }
      }
      </script>
    </head></html>
    """
    requested = []

    def fake_fetch(url):
        requested.append(url)
        if url == root_url:
            return root_html
        if url == "https://careers.acme.example/jobs/123":
            return detail_html
        raise AssertionError(f"Unexpected URL fetched: {url}")

    monkeypatch.setattr(jobs, "fetch_public_page", lambda url: (fake_fetch(url), url))
    result = jobs.fetch_jsonld_site({
        "company_name": "Acme",
        "careers_url": root_url,
    })

    assert requested == [root_url, "https://careers.acme.example/jobs/123"]
    assert len(result) == 1
    assert result[0]["title"] == "Technical Support Engineer"
    assert result[0]["location"] == "London, United Kingdom"
    assert result[0]["url"] == "https://careers.acme.example/jobs/123"


def test_jsonld_crawler_avoids_external_hosts(monkeypatch):
    root_url = "https://careers.acme.example/careers"
    html = '<a href="https://other.example/jobs/123">Support Engineer</a>'
    requested = []
    monkeypatch.setattr(jobs, "fetch_public_page", lambda url: (requested.append(url) or html, url))

    assert jobs.fetch_jsonld_site({"company_name": "Acme", "careers_url": root_url}) == []
    assert requested == [root_url]


def test_strip_html_collapses_whitespace():
    assert jobs.strip_html("<p>  Support   REST APIs </p>") == "Support REST APIs"
