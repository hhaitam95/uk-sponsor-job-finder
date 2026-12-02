from uk_sponsor_job_finder.sponsors import (
    filter_sponsor_rows,
    is_a_rated_skilled_worker,
    is_london_area,
)


def row(**overrides):
    base = {
        "Organisation Name": "Example Ltd",
        "Town/City": "London",
        "County": "",
        "Type & Rating": "Worker (A rating)",
        "Route": "Skilled Worker",
    }
    return {**base, **overrides}


def test_only_a_rated_skilled_worker_is_accepted():
    assert is_a_rated_skilled_worker(row())
    assert is_a_rated_skilled_worker(row(**{"Type & Rating": "Worker (A (Premium))"}))
    assert not is_a_rated_skilled_worker(row(**{"Type & Rating": "Worker (B rating)"}))
    assert not is_a_rated_skilled_worker(row(**{"Type & Rating": "Temporary Worker (A rating)"}))
    assert not is_a_rated_skilled_worker(row(**{"Route": "Global Business Mobility: Senior or Specialist Worker"}))


def test_london_matcher_covers_boroughs_and_common_register_variants():
    assert is_london_area(row(**{"Town/City": "Hounslow"}))
    assert is_london_area(row(**{"Town/City": "Kingston upon Thames"}))
    assert is_london_area(row(**{"Town/City": "Greenford", "County": "Middlesex"}))
    assert is_london_area(row(**{"Town/City": "Tower Hamlets"}))
    assert is_london_area(row(**{"Town/City": "Hammersmith & Fulham"}))
    assert is_london_area(row(**{"Town/City": "Kensington and Chelsea"}))
    assert is_london_area(row(**{"Town/City": "London, England"}))
    assert is_london_area(row(**{"Town/City": "Westminster"}))


def test_london_matcher_avoids_misleading_and_ambiguous_locations():
    assert not is_london_area(row(**{"Town/City": "Londonderry", "County": "County Londonderry"}))
    assert not is_london_area(row(**{"Town/City": "Sutton Coldfield", "County": "West Midlands"}))
    assert not is_london_area(row(**{"Town/City": "Brentwood", "County": "Essex"}))
    assert not is_london_area(row(**{"Town/City": "Richmond", "County": "North Yorkshire"}))


def test_filter_deduplicates_same_entity_and_location():
    rows = [row(), row(), row(**{"Organisation Name": "Another Ltd", "Town/City": "Hayes"})]
    result = filter_sponsor_rows(rows)
    assert len(result) == 2
    assert {item["Organisation Name"] for item in result} == {"Example Ltd", "Another Ltd"}
