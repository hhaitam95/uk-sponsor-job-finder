from uk_sponsor_job_finder.matching import is_london_vacancy, rank_jobs, score_job


PROFILE = {
    "primary_title_keywords": ["technical support engineer", "application support engineer"],
    "adjacent_title_keywords": ["technical operations engineer"],
    "skill_keywords": ["api", "sql", "python", "linux", "saml"],
    "strong_signal_keywords": ["troubleshooting", "incident"],
    "seniority_penalty_keywords": ["principal", "director"],
    "sales_penalty_keywords": ["account executive"],
    "exclude_job_keywords": ["circuit board level", "electronic manufacturing environment"],
}


def test_london_location_and_uk_remote_are_distinguished():
    assert is_london_vacancy("London, United Kingdom")[0]
    assert is_london_vacancy("Croydon, Greater London")[0]
    assert not is_london_vacancy("Manchester, United Kingdom")[0]
    assert not is_london_vacancy("Remote")[0]
    assert is_london_vacancy("Remote - UK", include_uk_remote=True)[0]


def test_relevant_support_role_scores_well():
    job = {
        "title": "Technical Support Engineer",
        "description": "Troubleshoot REST API integrations, SQL, Python and Linux incidents.",
        "location": "London",
    }
    score, evidence = score_job(job, PROFILE)
    assert score >= 65
    assert any("api" in item for item in evidence)


def test_hardware_repair_role_is_not_mistaken_for_software_support():
    job = {
        "title": "Technical Product Support Engineer",
        "description": (
            "Support repair centre operations. Experience in electronic manufacturing "
            "and diagnosing hardware faults at circuit board level."
        ),
        "location": "London",
    }
    score, evidence = score_job(job, PROFILE)
    assert score == 0
    assert any("excluded:" in item for item in evidence)


def test_rank_jobs_excludes_non_london_and_low_relevance_roles():
    jobs = [
        {"title": "Technical Support Engineer", "description": "API SQL Python troubleshooting", "location": "London"},
        {"title": "Account Executive", "description": "Sales quota", "location": "London"},
        {"title": "Technical Support Engineer", "description": "API SQL Python troubleshooting", "location": "Manchester"},
    ]
    ranked = rank_jobs(jobs, PROFILE, min_score=30)
    assert len(ranked) == 1
    assert ranked[0]["location"] == "London"


def test_skill_overlap_alone_does_not_promote_unrelated_engineering_roles():
    job = {
        "title": "Software Engineer, Cloud Infrastructure",
        "description": "Python, SQL, Linux, REST APIs, incidents, troubleshooting and AWS.",
        "location": "London",
    }
    score, evidence = score_job(job, PROFILE)
    assert score == 0
    assert evidence == ["no relevant support / technical-customer title signal"]
