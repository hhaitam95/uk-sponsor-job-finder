# Project context and handover

Last updated: 2026-12-03. Active project: LinkedIn Tampermonkey sponsor checker. Canonical repository: https://github.com/hhaitam95/uk-sponsor-job-finder/tree/main/tampermonkey . Read current main and this document before changing anything. Current code and actual test results take precedence over this handover.

## Objective and constraints

Find recent, still-open London Technical Support, Product Support, Application Support and Support Engineer roles quickly. Accuracy first, near-instant local matching, zero paid APIs, minimal UI, no automatic applications or crawling. Do not hide unresolved companies. Use full UK register for London vacancies. Distinguish legal employer, related entity, licence route/rating, and actual vacancy sponsorship; none proves the others. Never infer job availability from licence status.

## Baseline and history

- v1.3.2: local indexed matching, aliases, agency detection and regression tests.
- v1.4.0 (9b688b4): six additional documented group relationships, conservative Ltd/Limited equivalence, rating conflict handling, structured candidates, 25-card development sample. Prior session reported 126,918 keys, 2.08s index build, 17ms for 25 first lookups, 2ms for 2,500 cached lookups, 4/4 test groups passing. Historical reported measurements, not independently rerun in v1.4.1. Documented related-entity count increased from 3 to 9 of 25; coverage, not accuracy.
- v1.4.1: local user-triggered JSON evidence export, canonical LinkedIn profile, job-ID capture, Apply redirect decoding and ATS detection, HiBob documented affiliate, additional synthetic tests. No automatic linking of selected panel to card, no change to default name matching beyond HiBob alias, no per-card requests, no UI redesign.

## Files and commands

- `linkedin-sponsor-checker.user.js`: self-contained installable source; copy raw contents into Tampermonkey, save, reload LinkedIn Jobs. Version in metadata/panel/log must agree.
- `matching.test.cjs`: run `node --test tampermonkey/matching.test.cjs` from repository root.
- `benchmark.cjs`: run `node tampermonkey/benchmark.cjs` for classification/timing only.
- `accuracy-sample.json`: 25 unique job cards from saved HTML. Both HTML files contain the same 25 IDs; no independent holdout. Six reviewed relationships are not independently established vacancy employers. Do not commit authenticated HTML or tracking information in new samples.
- `../SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv`: pinned full UK register. Official source https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers . Check route Skilled Worker and Worker (A rating) separately; other routes are not equivalent. Cache freshness is not register freshness. Automatic update pending.

## Identity evidence and HiBob example

LinkedIn brand HiBob, company slug hibob, actual Apply host hibob-fa0ad69d0cb34a.careers.hibob.com, UK affiliate Hi Bob (UK) Limited, Companies House 10568577. Official evidence: https://www.hibob.com/privacy/hibob-subsidiaries-and-sub-processors/ and https://www.hibob.com/privacy/customer-subscription-terms/ and https://find-and-update.company-information.service.gov.uk/company/10568577 . These establish a group relationship, not vacancy employer or current sponsor status. The engine rechecks the loaded register. Apply URL is decoded locally; external site not fetched. Host, ATS account and slug are clues, not independently verified ownership; do not infer registrable domains by splitting on dots. Do not follow arbitrary redirect URLs or transmit authenticated information. Selected detail observations remain unbound until independently checked against job ID/title/company; LinkedIn SPA can show stale details.

## Next steps (in order)

1. Install v1.4.1 and live-test LinkedIn list/detail transitions, card recycling, register load/cache, and the Tampermonkey menu **Copy loaded job evidence (JSON)**. Export a small batch, check job IDs and company profiles, confirm selected detail remains separate. Menu output is clipboard JSON, not automatically uploaded. Browser testing pending. Run full Node regression/benchmark against pinned CSV; record environment and results. The chat runtime could not clone the repository or load full CSV locally. URL helpers exercised separately in Node; HiBob alias/route assertions exercised on synthetic register in JS; full new tests remain to be run.
2. Collect 100–200 distinct employers from normal recent LinkedIn searches, deduplicate job IDs and employers (keep conflicting observations), and split development/held-out by employer before tuning. Include direct employers, agencies, genuine nonmatches, similar names, multiple affiliates, rebrands, and non-London registered offices. For every label record job ID, brand/slug, job URL or vetted careers evidence, legal hiring entity, company number when available, source URLs, date, exact register row/route/rating, and reason. Unresolved is a separate class; do not invent negatives. Keep vacancy availability and sponsorship language independent. Review exported data before committing.
3. Freeze independently adjudicated holdout; compare engine outputs without using them as truth. Report TP/FP/FN/TN for confirmed hiring-entity A-rated classification, precision TP/(TP+FP), recall TP/(TP+FN), abstentions, denominator and confidence intervals. Report related-entity discovery separately. Measure cold build, uncached lookup, warm lookup and browser latency separately. Targets 99%+ precision, 95%+ recall, warm <10ms, $0, not demonstrated. 100–200 employers alone cannot substantiate 99% precision with high confidence.
4. Improve verified identity mapping only with evidence, collision tests and held-out evaluation. A verified group affiliate is not a verified employer. Add domain/slug evidence to matching only with provenance and conflict handling; do not auto-promote ATS or name similarity. Preserve uncertain and agency cases.
5. v1.5.0 vacancy sponsorship language; v1.6.0 official register refresh; v1.7.0 evidence-backed alias expansion; v2.0.0 optional UI. Roadmap provisional; accuracy gate first.

## Handover process for every future release

Read current main, this file, README and latest tests. Check actual versions and commits; run existing tests before and after changes where possible. Record exact changes, decisions, evidence and test results or blockers here, update README/version, commit on main per existing repository workflow. Never present unexecuted tests as passing or a coverage gain as precision/recall. Keep prior measurements with version and date. Do not modify the standalone dashboard/scanner or shared register workflow without separate agreement.

New-chat prompt: “Continue the Tampermonkey sponsor checker in hhaitam95/uk-sponsor-job-finder. Read tampermonkey/PROJECT_CONTEXT.md and README.md on main, verify latest code and tests, then continue the first outstanding task. Accuracy, speed and free operation are mandatory. Update PROJECT_CONTEXT.md after each change.”
