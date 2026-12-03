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

- An optional manual search run can research London sponsor entities that do not already have a configured source and have not been searched in the previous 30 days. Curated high-priority employers are searched first.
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

The configured-source scanner supports public listings from Greenhouse, Lever (global and EU), Ashby, SmartRecruiters, Teamtailor RSS, Recruitee public offers, and Workable's documented public account endpoint. For ordinary careers pages, it makes a shallow same-domain crawl of a small number of job links and extracts Schema.org `JobPosting` JSON-LD when available. It does not execute JavaScript or crawl an employer's whole website. Workday has a best-effort targeted listings adapter (public site interface, not a supported API). iCIMS, dynamic JavaScript-only portals, and other systems may still need a dedicated adapter or manual review.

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

The `London Sponsor Job Finder` workflow runs every four hours and can also be started manually from the Actions tab. It:

1. Runs the Python test suite.
2. Exports all London A-rated Skilled Worker sponsors.
3. Scans the configured public careers feeds.
4. Imports public career directories if needed; optional RSS fallback is disabled by default.
5. Rebuilds the site data and commits refreshed discovery state.
6. Deploys the Bootstrap website to GitHub Pages.
7. Uploads downloadable CSV reports as a workflow artifact.

The manual workflow supports a configurable discovery batch size and a force-refresh option. If one careers feed or search fails, the workflow preserves partial results and continues to build the dashboard.

## Current limitations

- Sponsor register entries are legal entities, not necessarily public brands or the employing entity for every vacancy.
- Search discovery uses a public RSS search page rather than a paid search API. It is best-effort, may be throttled or change without notice, and requires a human to confirm a candidate before it becomes an active scan source.
- Workday is best-effort and title/location-only; some other ATS platforms and JavaScript-only custom career sites still need dedicated adapters. The generic careers crawler is intentionally shallow and only follows a few same-domain job links.
- A vacancy appearing at a company does not mean that the employer will sponsor that particular role.
- The scanner does not infer a SOC code or determine immigration eligibility. That requires reviewing the actual role and current UK immigration rules.

The goal is to automate the repetitive research without presenting guesses as verified facts.


## Bulk backfill and incremental refresh

The register contains sponsor **records**, not vacancies. Discovery de-duplicates
normalized employer names for network queries, keeps the full London directory,
and prioritises previously unresearched employers before refreshing old searches.
A missing search result is not proof that an employer has no careers page.

### First pass: free bulk matching

Use **Actions → Bulk career-page discovery → Run workflow** on the desired
branch (available for manual dispatch once merged to the default branch).
The workflow first downloads public ATS directories and matches all London
sponsor names locally. A second optional job joins unresolved sponsor names
to London-area business websites in Overture Maps Places and follows explicit
career links on those sites. It does not invent domains or bypass robots rules.
No paid search provider or API key is required. The job scan is separate.

```bash
python -m uk_sponsor_job_finder.bulk_discovery \
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv

# Optional second pass; DuckDB runs locally, not on a paid query service.
python -m pip install duckdb
python -m uk_sponsor_job_finder.bulk_websites \
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv \
  --max-minutes 60
```

The bulk importer uses exact normalized names and legal-suffix variants.
Removing a UK suffix or matching an ambiguous short name produces a review-only
lead. Neither a directory match nor a linked career page proves the legal
entity relationship. The second pass saves website mappings separately from
career pages; a homepage without a careers link is not counted as a career
page. Missing or blocked pages remain unresolved.

Input directories are pinned to specific public Git commits for reproducibility.
Sources and attribution:

- [ATS Scrapers](https://github.com/kalil0321/ats-scrapers), public ATS tenant
  CSVs, [upstream seed-source licences](https://github.com/kalil0321/ats-scrapers/blob/main/ats-companies/SOURCES.md)
  including [Latmay](https://huggingface.co/datasets/latmay/ats-career-page-urls)
  (CC BY 4.0) and [Common Crawl](https://commoncrawl.org/).
- [LastRound AI ATS directory](https://github.com/fyrosofttech/lastroundai-hiring-data/tree/main/ats-directory)
  (CC BY 4.0), attribution: LastRound AI,
  [Job Posting Pay Transparency Study](https://lastroundai.com/blog/salary-transparency-study-2026).
- [Overture Maps Foundation Places](https://docs.overturemaps.org/guides/places/),
  [data licensing and attribution](https://docs.overturemaps.org/attribution/).
  The release can be changed when the pinned snapshot is retired.

Results persist in `data/discovery_state.json` and
`docs/data/discovery-candidates.json`. The two summaries in `data/`
report matched, unmatched, failed and ambiguous records. The website lookup
cache saves repeated homepage work. The initial pilot is recorded separately
in `data/bulk_discovery_pilot.json`.

A small, conservative RSS fallback still exists for unresolved names, but
is disabled by default. It is not a guaranteed bulk-search API. The main
job-scan workflow imports public directories on its first run or when
`bulk_refresh` is selected; it does not search tens of thousands of companies
individually by default.

### Incremental job checks

`scripts/scan_discoveries.py` selects supported discovered sources, including
alternatives, and de-duplicates shared boards. It scans up to 1,000 due
sources per workflow using eight workers, with an overall paced source-start
rate. A successful feed is due again after 24 hours; failures retry with
exponential backoff. The state lives in `data/discovery_scan_state.json`.
Matching jobs survive a temporary feed failure, are marked stale when
necessary and are hidden after seven days without successful retrieval.
A confirmed empty structured feed removes its previous jobs. Empty shallow
HTML results are treated as unknown, not as confirmation of no jobs.

```bash
python scripts/scan_discoveries.py --limit 1000 --workers 8 --interval-hours 24
```

Workday uses bounded searches for support and related technical job terms.
The public listing interface is unofficial and incomplete; it may be
unavailable, and it does not fetch full job descriptions. Generic HTML
crawls are shallow and respect robots rules; blocked/dynamic pages are not
bypassed. Discovered employer mappings are not verified sponsorship offers.

### Capacity planning

The measured pilot checked all 44,606 unique London sponsor names against
53,363 external directory rows in 6.83 seconds, finding 1,398 candidate
mappings (842 meeting the supported-adapter confidence threshold). This
was a directory join, not a live check of every career page. The full import
and business-directory pass may find more; coverage is limited by the open
datasets, ambiguous names, employers without published websites and blocked
or dynamic sites. No free data source guarantees a valid career URL for every
sponsor.

The 1,000-source refresh cap is a throughput limit: up to 6,000 sources/day
at the current schedule. As the source registry grows, increase scan
capacity or move scheduling and durable state to a dedicated worker/database.
Do not equate scanning an employer with finding a live matching vacancy.


## Fresh jobs first (default)

The fast workflow searches targeted London support roles using the public
[YubHub search API](https://yubhub.co/developers/api-reference/) and London
feed, and simultaneously checks the small configured set of employer ATS
boards. Data by [YubHub](https://yubhub.co) (CC BY 4.0). No API key, account,
paid search API or cloud query service is required. The search interface
permits 30 requests/minute per IP; a scan uses 10 targeted search requests
and one London feed request. Free feeds can be cached for an hour.

The fast workflow is separate from the bulk sponsor-directory import and
does not wait for it. It runs on a 15-minute GitHub Actions schedule on
main after merge. Schedules are best effort; GitHub queueing, upstream
refresh delays and outages can delay discovery or publication.

Only jobs with positive employer-listing evidence are visible:
- Current structured employer ATS membership, or matching original
  JobPosting with a future closing date or application control.
- Workday detail must explicitly return canApply=true, matching vacancy
  URL/title, and an unexpired closing date when supplied.
- Current London sponsor name/unique legal-suffix or configured brand
  mapping and relevant London location. Licence is not proof of sponsorship.
- Closed, expired, missing, or inconclusive listings are omitted.
- No legacy manual leads or stale cached jobs are displayed.
- Original posting date, first-seen date and most recent check are separate.
  Greenhouse updated_at is not a posting date. Unknown dates remain unknown.
- The website loads the small fresh-jobs.json file first, sorts confirmed
  posting dates newest first, and hides jobs 45 minutes after verification
  if no new successful scan has refreshed them.

Run locally:

```bash
python -m uk_sponsor_job_finder.job_first \
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv
```

The feature-branch smoke tests processed 136 job-search rows and 2,791
configured-board rows in a 4.71-second scan, yielding six currently listed
matches. Timing is measured for the scan itself, excluding CI queue, setup,
tests, commit and Pages deployment. These were not six newly posted roles.
Coverage is limited to the available free sources; additional job boards
can be integrated where automated access and republication are permitted.
The optional slow directory workflow is now manual-only.


### Expanded free source coverage

The fast scanner also uses the daily [Open Jobs Data](https://github.com/ConorsCode/open-jobs-data) snapshot as discovery input. It filters the CSV locally, caches only relevant leads for six hours and independently verifies them against current employer listings. Snapshot age is never treated as proof of availability or a confirmed original posting date. The scanner rechecks productive employer boards and rotates 12 additional unique, conservative directory matches each 15-minute run. It does not poll all 842 candidates every 15 minutes. All source errors are recorded in the scan summary. The website supports 24-hour and 7-day posting filters, plus undated or all recently verified roles.

## LinkedIn Tampermonkey sponsor checker

Install the [userscript](tampermonkey/linkedin-sponsor-checker.user.js) in Tampermonkey. See [project handover](tampermonkey/PROJECT_CONTEXT.md) for the separate LinkedIn workflow. v1.4.10 uses the full pinned UK register locally, conservative indexed name discovery (possible leads only), documented group links and sponsor-first labels. Recruitment warnings supplement rather than replace the register result. A replay of 240 display names revealed five previously hidden A-rated leads, with no non-agency label changes. Exact register names and group relationships do not prove the vacancy employer or sponsorship. No additional per-card network calls or paid APIs.

Run `node --test tampermonkey/matching.test.cjs` and `node tampermonkey/benchmark.cjs` from the repository root. [v1.4.9 development benchmark](tampermonkey/benchmark-v1.4.9-2026-12-03.json) recovered 10/10 reviewed leads and 5/5 recruitment warnings; this is not an independent accuracy estimate. 8 unadjudicated leads became unresolved after removal of reverse-prefix matching; see the report and handover for follow-up. Browser integration and independent holdout validation remain pending.
