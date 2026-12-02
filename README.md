# UK Sponsor Job Finder

A small Python tool for turning the UK Home Office Worker and Temporary Worker sponsor register into a targeted job-search pipeline.

The first version focuses on:
1. Filtering **A-rated Skilled Worker** sponsors whose registered location is in London / Greater London.
2. Exporting a research queue so sponsor legal entities can be mapped to their real brands and official careers pages.
3. Checking supported public careers-board APIs and ranking live vacancies against a technical support / application support profile.

> **Important:** A sponsor-register entry is not a promise that an employer will sponsor a particular vacancy. The register does not contain job-level sponsorship decisions, salary, occupation codes, or proof that a brand and a listed legal entity are the same employer. Always verify the legal employing entity, job duties, salary, occupation code, and sponsorship willingness before relying on a vacancy.

## Data

Put the dated Home Office CSV in the repository root. The current source file is:

`SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv`

The parser expects these actual column names: `Organisation Name`, `Town/City`, `County`, `Type & Rating`, and `Route`.

The filter distinguishes `Worker (A rating)` from `Temporary Worker (A rating)`, and accepts only the `Skilled Worker` route. It excludes B-rated and provisional entries.

London matching uses explicit London / Greater London values, London boroughs, and a reviewed set of localities within Greater London. It avoids naive substring matching (for example, "Londonderry" is not London). Some register locations are inconsistent or ambiguous, so inspect the exported town/county before relying on a result.

A hand-reviewed starter shortlist of technology, SaaS, AI, gaming, fintech, and enterprise-software employers found in this register snapshot is in `data/priority_sponsors.csv`. It is a research aid, not a complete list or a statement that every listed group company is the employing entity for every job.

## Install

Python 3.10 or later. Runtime code uses only the Python standard library.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\\Scripts\\activate
pip install -e ".[test]"
```

## Commands

### 1. Filter the sponsor register

```bash
sponsor-jobs filter-sponsors \
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv \
  --out reports/london-skilled-worker-a-sponsors.csv
```

Use `--format json` to write JSON instead of CSV.

### 2. Create a careers-page research queue

```bash
sponsor-jobs build-queue \
  --register SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv \
  --out reports/london-sponsor-careers-queue.csv
```

The queue contains one row per distinct organisation/location record. Careers URLs and ATS identifiers are blank until verified. A sponsor register contains legal entity names, not necessarily the public-facing brand name.

### 3. Scan mapped careers sources

Edit `data/career_sources.json` and add a verified public job-board source for each company. Example:

```json
{
  "sources": [
    {
      "sponsor_name": "Example UK Limited",
      "company_name": "Example",
      "ats": "ashby",
      "board": "example",
      "careers_url": "https://jobs.ashbyhq.com/example",
      "official_domain": "example.com",
      "relationship_note": "Confirm the employing entity on each vacancy"
    }
  ]
}
```

Then run:

```bash
sponsor-jobs scan-jobs \
  --sources data/career_sources.json \
  --profile config/job_profile.json \
  --out reports/matching-jobs.json \
  --csv reports/matching-jobs.csv
```

The scanner currently supports public feeds for Greenhouse, Lever (global and EU), Ashby, and SmartRecruiters. It also supports a careers-page URL with publicly embedded Schema.org `JobPosting` JSON-LD. Workday, iCIMS, custom portals, and other systems may need additional adapters or manual review.

Starter mappings currently cover WRITER, OpenAI and Sony Interactive Entertainment. Each mapping includes a warning to verify the legal employing entity on the specific vacancy. The matching profile screens out roles whose descriptions clearly require electronics repair / circuit-board work, which is not the same as your enterprise-software support background.

A one-time, manually verified London vacancy shortlist from the initial research is stored in `data/manual_job_leads_2026-12-02.csv`. It includes roles discovered outside the three currently mapped feeds as well; those manual entries are not yet refreshed automatically.

### Location handling

By default, the scan keeps London / Greater London vacancies. Use `--include-uk-remote` to also include explicitly UK-remote roles; remote roles are labelled separately and should not be assumed to provide relocation.

### Matching

The score is a prioritisation aid, not a probability of getting an interview. It rewards relevant titles and evidence in the job description (support engineering, APIs, integrations, SQL, SSO, Linux, Python, logs, incidents, SaaS, cloud, and monitoring). It applies a modest penalty to roles that look substantially more senior or are clearly sales-led. Configurable exclusions can remove obvious false positives.

Tune `config/job_profile.json` as your experience and target roles evolve.

## Scheduled scan

The `Daily Sponsor Job Scan` GitHub Actions workflow runs on weekdays and can also be started manually from the Actions tab. It:
1. Builds the London A-rated Skilled Worker sponsor export.
2. Builds the employer/careers research queue.
3. Scans the mapped public career feeds.
4. Uploads the CSV and JSON reports as a downloadable workflow artifact.

If one career feed is temporarily unavailable, the workflow still uploads any partial report and marks the scan step as incomplete.

## Outputs

Vacancy reports include employer and job title, location, salary and date where exposed by the ATS, official job/application links, match score and evidence, source careers page, ATS, and the sponsor legal-entity name supplied in the source mapping.

The scanner does not infer a SOC code or determine immigration eligibility. That requires reviewing the actual role and the current UK immigration rules.

## Official API references

- [Home Office Register of Worker and Temporary Worker licensed sponsors](https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers)
- [Greenhouse Job Board API](https://docs.greenhouse.io/job-board)
- [Lever Postings API](https://github.com/Lever/postings-api)
- [Ashby Job Postings API](https://developers.ashbyhq.com/docs/public-job-posting-api)
- [SmartRecruiters Posting API](https://developers.smartrecruiters.com/docs/endpoints)

## Current limitation / next step

The Home Office register contains many legal entities but does not provide their official domains or careers URLs. Guessing those links risks matching the wrong company, particularly where a corporate group has several UK subsidiaries. The intended workflow is therefore:

1. Generate the London sponsor queue.
2. Research and verify promising employers and their official careers platform.
3. Add confirmed mappings to `data/career_sources.json`.
4. Scan those feeds and review the ranked vacancies.

This keeps results traceable and avoids treating a guessed careers URL or a sponsor licence as a guarantee.
