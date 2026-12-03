from uk_sponsor_job_finder import bulk_websites


def test_matches_unique_local_business_website_not_substring():
    names = ["Example Labs Limited", "Acme Ltd", "Unmatched Ltd", "Social Only Ltd"]
    places = [
        ("Example Labs", ["https://examplelabs.test/"]),
        ("Example Labs Ltd", ["https://www.examplelabs.test/about"]),
        ("Acme", ["https://acme1.test", "https://acme2.test"]),
        ("Unmatched Retail", ["https://unmatched.test"]),
        ("Social Only", ["https://www.facebook.com/example"]),
    ]
    matched, ambiguous = bulk_websites.match_homepages(names, places)
    assert matched["example labs"][0] == "https://examplelabs.test/"
    assert "acme" not in matched
    assert "unmatched" not in matched
    assert "social only" not in matched
    assert ambiguous == 1


def test_homepage_is_not_counted_as_a_career_page(monkeypatch):
    monkeypatch.setattr(bulk_websites, "fetch_public_page",
                        lambda url: ('<a href="/contact">Contact</a>', url))
    assert bulk_websites.find_careers("Example Labs Ltd", "https://examplelabs.test/") == []


def test_homepage_can_link_to_supported_board(monkeypatch):
    monkeypatch.setattr(bulk_websites, "fetch_public_page", lambda url: (
        '<a href="https://jobs.ashbyhq.com/examplelabs">Careers</a>', url))
    result = bulk_websites.find_careers("Example Labs Ltd", "https://examplelabs.test/")
    assert result[0]["ats"] == "ashby"
    assert result[0]["confidence_score"] == 60
    assert result[0]["directory_sources"] == [bulk_websites.ATTRIBUTION]
