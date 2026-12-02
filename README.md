# London Sponsor Job Finder

A small, static dashboard and automated research pipeline for finding London-based employers on the UK Home Office Skilled Worker sponsor register, then identifying relevant Product Support / Technical Support / Application Support vacancies.

## What it does

1. Filters the Home Office register to **A-rated Worker sponsors on the Skilled Worker route** with a London / Greater London registered location.
2. Displays every matching register entry in a searchable Bootstrap website.
3. Searches for candidate official company websites, careers pages and ATS boards, storing results with confidence signals for human review.
4. Scans configured public careers feeds and ranks vacancies against a technical support / application support profile.
5. Builds and deploys the website to GitHub Pages through GitHub Actions.

> **Immigration caveat:** A sponsor-register entry is not a promise that an employer will sponsor a particular vacancy. The register does not contain job-level sponsorship decisions, salary, occupation codes, or proof that a brand and a listed legal entity are the same employer. Always verify the legal employing entity, job duties, salary, occupation code, and sponsorship willingness before relying on a vacancy.

## Website

The static Bootstrap site lives in `docs/`. It includes:

- Searchable and filterable directory of London A-rated Skilled Worker sponsor records.
- Careers-source status: configured, candidate found, manual lead, or needs research.
- Matching-vacancy and manually researched lead tables.
- A review queue for career-page discoveries that have not yet been confirmed.

The site reads generated data from `docs/data/dashboard.json`. GitHub Actions rebuilds that file and deploys the `docs/` folder to GitHub Pages. The workflow enables Pages if it has not already been enabled. After the first successful deployment, the site is available at:

`https://hhaitam95.github.io/uk-sponsor-job-finder/`

## Data

The current Home Office CSV in the repository root is:

`SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv`

The parser expects these actual column names: `Organisation Name`, `Town/City`, `County`, `Type & Rating`, and `Route`.

The filter distinguishes `Worker (A rating)` from `Temporary Worker (A rating)`, accepts only the `Skilled Worker` route, and excludes B-rated and provisional entries.

London matching uses an explicit allowlist of Greater London boroughs and localities. It avoids naive substring matching (for example, "Londonderry" is not London). Some register locations are inconsistent or ambiguous, so inspect the exported town/county before relying on a result.

A hand-reviewed starter shortlist of technology, SaaS, AI, gaming, fintech, and enterprise-software employers is in `data/priority_sponsors.csv`. It is a research aid, not a complete list or a statement that every listed group company is the employing entity for every job.

## Careers-page discovery

The Home Office register contains legal entity names, not reliable brand names or careers URLs. The discovery system uses the public RSS-formatted Bing search page to find likely official websites, careers pages and recruitment-board URLs. It requires no API key, account, subscription or paid service.

This is a best-effort use of a public search page, **not a supported search API**. Search engines may throttle automated traffic or change the feed format without notice. If that happens, the workflow keeps cached discoveries, reports the search errors and still builds the website.

### How discovery works

- Each weekday run searches up to 35 London sponsor entities that do not already have a configured source and have not been searched in the previous 30 days. Curated high-priority employers are searched first.
- The curated high-priority technology, SaaS, AI, fintech and gaming employers in `data/priority_sponsors.csv` are researched before the rest of the register.
- Use the manual workflow input to change the batch size or force a recheck.
- Search results are ranked using company-name matches, careers-page signals, and known ATS domains.
- Results are stored in `data/discovery_state.json` and published to `docs/data/discovery-candidates.json`.
- Candidate sources are **never promoted automatically** into `data/career_sources.json`. Check the official domain, brand and UK employing entity first.
- High/medium-confidence discoveries on supported ATS platforms are scanned in a separate lane. Their vacancies are labelled **Discovered feed · unverified** and carry an explicit employer-mapping caveat. This surfaces possible leads before manual approval without presenting them as confirmed sponsor vacancies.

The confidence score is a triage signal, not proof of ownership. Search can miss employers or return false matches, especially for generic legal names and corporate groups.

### Approve a career source

After checking a discovery candidate, add a mapping to `data/career_sources.json`. Example:

```json
{
  "sponsor_name": "Example UK Limited",
  "company_name": "Example",
  "ats": "ashby",
  "board": "example",
  "careers_url": "https://jobs.ashbyhq.com/example",
  "official_domain": "example.com",
  "relationship_note": "Confirm the employing entity on each vacancy"
}
```

The configured-source scanner supports public listings from Greenhouse, Lever (global and EU), Ashby, SmartRecruiters, Teamtailor RSS, Recruitee public offers, and Workable's documented public account endpoint. For ordinary careers pages, it makes a shallow same-domain crawl of a small number of job links and extracts Schema.org `JobPosting` JSON-LD when available. It does not execute JavaScript or crawl an employer's whole website. Workday, iCIMS, dynamic JavaScript-only portals, and other systems may still need a dedicated adapter or manual review.

## Job matching

The profile in `config/job_profile.json` targets:

- Product Support Engineer, Technical Support Engineer, Application Support Engineer, Software Support Engineer and related roles.
- Adjacent roles such as Technical Operations Engineer, Integration Engineer, Platform Operations Engineer and Technical Account Manager.
- Evidence including REST APIs, integrations, SQL, SSO/SAML/OAuth, Linux, Python, logs, monitoring, incidents, SaaS and cloud tooling.

The score is a prioritisation aid, not a probability of getting an interview. It rewards relevant titles and evidence in the job description, and applies penalties to some senior or sales-led roles. Explicit exclusions can remove obvious false positives, such as electronics repair / circuit-board work.

By default, the scan keeps London / Greater London vacancies. Use `--include-uk-remote` to also include explicitly UK-remote roles; remote roles are labelled separately and should not be assumed to provide relocation.

Manually researched leads from `data/manual_job_leads_2026-12-02.csv` are displayed alongside automated matches but are labelled separately.

## Run locally

Python 3.10 or later. Runtime code uses only the Python standard library.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\\Scripts\\activate
pip install -e ".[test]"
pytest -q
```

Filter sponsors:

```bash
sponsor-jobs filter-sponsors \\
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv \\
  --out reports/london-skilled-worker-a-sponsors.csv
```

Scan configured careers feeds:

```bash
sponsor-jobs scan-jobs \\
  --sources data/career_sources.json \\
  --profile config/job_profile.json \\
  --out reports/matching-jobs.json \\
  --csv reports/matching-jobs.csv
```

Run free public-search discovery (no API key required):

```bash
python -m uk_sponsor_job_finder.discovery \\
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv \\
  --state data/discovery_state.json \\
  --out docs/data/discovery-candidates.json \\
  --limit 50
```

Build dashboard JSON:

```bash
python scripts/build_dashboard.py \\
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv \\
  --sources data/career_sources.json \\
  --jobs docs/data/matching-jobs.json \\
  --manual-leads data/manual_job_leads_2026-12-02.csv \\
  --discoveries docs/data/discovery-candidates.json \\
  --out docs/data/dashboard.json
```

## GitHub Actions

The `London Sponsor Job Finder` workflow runs on weekdays and can also be started manually from the Actions tab. It:

1. Runs the Python test suite.
2. Exports all London A-rated Skilled Worker sponsors.
3. Scans the configured public careers feeds.
4. Searches up to 35 not-yet-researched sponsor entities, prioritising the curated employer list (using a free public RSS search page, no secret required).
5. Rebuilds the site data and commits refreshed discovery state.
6. Deploys the Bootstrap website to GitHub Pages.
7. Uploads downloadable CSV reports as a workflow artifact.

The manual workflow supports a configurable discovery batch size and a force-refresh option. If one careers feed or search fails, the workflow preserves partial results and continues to build the dashboard.

## Current limitations

- Sponsor register entries are legal entities, not necessarily public brands or the employing entity for every vacancy.
- Search discovery uses a public RSS search page rather than a paid search API. It is best-effort, may be throttled or change without notice, and requires a human to confirm a candidate before it becomes an active scan source.
- Some ATS platforms (notably Workday) and JavaScript-only custom career sites still need dedicated adapters. The generic careers crawler is intentionally shallow and only follows a few same-domain job links.
- A vacancy appearing at a company does not mean that the employer will sponsor that particular role.
- The scanner does not infer a SOC code or determine immigration eligibility. That requires reviewing the actual role and current UK immigration rules.

The goal is to automate the repetitive research without presenting guesses as verified facts.
