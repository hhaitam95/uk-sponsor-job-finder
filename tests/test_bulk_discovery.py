from uk_sponsor_job_finder.bulk_discovery import (
    build_index, candidate_rows, directory_rows, merge_candidates,
)


def entry(name, url="https://jobs.ashbyhq.com/acme", ats="ashby", board="acme", source="ATS Scrapers"):
    return {"name": name, "url": url, "ats": ats, "board": board, "source": source}


def test_directory_rejects_mismatched_adapter_and_non_https_urls():
    records = [
        {"name": "Acme", "url": "https://jobs.ashbyhq.com/acme"},
        {"name": "Wrong board", "url": "https://jobs.lever.co/other"},
        {"name": "Unsafe", "url": "http://jobs.ashbyhq.com/unsafe"},
        {"name": "Credentials", "url": "https://user:pass@jobs.ashbyhq.com/x"},
    ]
    assert list(directory_rows(records, "ashby", "ATS Scrapers")) == [entry("Acme")]


def test_last_round_rows_use_published_slug():
    rows = [{"company_name": "Acme", "ats_vendor": "greenhouse", "board_slug": "acme"}]
    records = list(directory_rows(rows, "last-round", "LastRound AI"))
    assert records == [entry("Acme", "https://job-boards.greenhouse.io/acme", "greenhouse", "acme", "LastRound AI")]


def test_exact_and_legal_matches_and_no_substring_match():
    index = build_index([entry("Acme")])
    assert candidate_rows("Acme", index)[0]["confidence_score"] == 72
    assert candidate_rows("Acme Ltd", index)[0]["confidence_score"] == 65
    assert candidate_rows("Acme UK Limited", index)[0]["confidence_score"] == 50
    assert candidate_rows("Acme Retail Ltd", index) == []


def test_duplicate_url_provenance_and_ambiguous_names():
    index = build_index([
        entry("Acme"), entry("Acme", source="LastRound AI"),
        entry("Acme UK", "https://jobs.lever.co/acmeuk", "lever", "acmeuk"),
    ])
    candidates = candidate_rows("Acme", index)
    assert len(candidates) == 1
    assert candidates[0]["directory_sources"] == ["ATS Scrapers", "LastRound AI"]
    assert candidates[0]["confidence"] == "medium"
    ambiguous = candidate_rows("Acme United Kingdom Ltd", index)
    assert ambiguous and all(c["confidence_score"] == 50 for c in ambiguous)


def test_merge_keeps_existing_strong_mapping_and_manual_sources():
    checked = {
        "acme ltd": {"sponsor_name": "Acme Ltd", "candidate": {
            "candidate_url": "https://acme.example/careers", "confidence_score": 90
        }, "alternatives": []}
    }
    summary = merge_candidates(["Acme Ltd", "Acme Ltd", "Other Ltd", "Missing Ltd"],
                               [entry("Acme"), entry("Other", "https://jobs.ashbyhq.com/other")],
                               checked, ["Other Ltd"])
    assert summary["unique_sponsor_names"] == 3
    assert summary["directory_matches"] == 1
    assert summary["directory_unmatched"] == 1
    assert checked["acme ltd"]["candidate"]["confidence_score"] == 90
    assert checked["acme ltd"]["alternatives"][0]["ats"] == "ashby"
    assert "other ltd" not in checked
    assert "missing ltd" not in checked
