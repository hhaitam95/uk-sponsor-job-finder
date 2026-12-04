# LinkedIn UK Skilled Worker Sponsor Checker

**Active development focus:** the LinkedIn Tampermonkey userscript. Development of the standalone job-finder dashboard and scanner is on hold for now. Existing workflows and shared register data are not changed by this setup.

## Source and installation

The canonical installable file is [`linkedin-sponsor-checker.user.js`](linkedin-sponsor-checker.user.js). Current version: **v2.0.0**.

For cross-chat continuity, read [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md) before making changes.

To install or update:
1. Open the userscript on GitHub and select Raw or Copy raw file.
2. Open the existing script in the Tampermonkey dashboard.
3. Replace its entire contents and save.
4. Reload LinkedIn Jobs and confirm the displayed version and sponsor-register status.

Commit each subsequent change to the same file on main, bump the userscript version, and document the changes. Keep the script self-contained and copy/paste-installable. No build step, paid APIs, account credentials or server required.

## Reading the badge

Start with **A-RATED · EXACT REGISTER NAME**. A **related entity** badge identifies a documented group company. **Likely** and **possible** badges show names to check. Hover over a badge to see the registered names, ratings and match reasons. For a recruitment agency, check who will employ you. **Unresolved** means the checker could not identify the employer reliably.

## Vacancy wording

Open a job to see a separate note beside its English description. The note flags direct offers and refusals of visa sponsorship. Conditional, conflicting or unfamiliar visa sponsorship wording prompts you to check the text. Hover over the note for the matching excerpt. Job cards keep their employer register badges. The note reads only the displayed description and makes no requests.

## Official register and offline fallback

The script checks the [GOV.UK worker sponsor register](https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers) on startup when its official cache is missing or at least 24 hours old. **Refresh register** checks immediately. The script downloads the dated CSV linked from that publication and displays the date of the file actually loaded. If the check fails, it keeps the loaded index, tries the saved register, or uses the bundled repository snapshot dated 2 December 2026. The panel reports the failure and the source in use.

Matching covers the full UK register and checks the Skilled Worker route and rating separately. LinkedIn handles the job location and posting date filters.

## Matching accuracy roadmap

- Preserve the existing fast local CSV indexing and LinkedIn job-card behavior.
- Exact registered-name matching, then conservative legal-name normalization.
- Verified brand-to-legal-entity aliases, rechecked against the loaded sponsor register.
- Indexed token matching for strong candidate names; ambiguous or generic matches require review.
- Distinguish recruitment agencies from direct employers, even if an agency holds a sponsor licence.
- Inspect job descriptions already visible to the user for explicit sponsorship statements; distinguish refusal, offer, conditional language and no statement. Do not equate any of these with confirmed immigration eligibility.
- Avoid per-card network requests and repeated scans of unchanged cards. Do not automate applications or crawl additional LinkedIn pages.

### Display statuses

| Status | Meaning |
| --- | --- |
| Register match · A-rated | Exact legal name or verified alias found in the current loaded register |
| Likely sponsor | Strong but unverified legal-entity name match |
| Possible sponsor | Ambiguous or weaker candidate match |
| Recruitment agency | Client/employing entity requires identification |
| Unresolved | No reliable match; not proof of inability to sponsor |

Keep vacancy-level sponsorship language separate from employer-level register matching. Never automatically hide unresolved listings.

### Shared alias data

Proposed location: `data/company-aliases.json` (not created yet). Store each brand, legal entity, supporting source URL, verification date and relationship notes. Only independently verified relationships may qualify for the register-match status; candidate aliases must remain visibly unverified. Check every mapped name against the current loaded CSV rather than persisting a stale licence rating.

Regression cases to investigate: Clay / Clay Labs UK Ltd; Iru / Kandji UK Limited; Coinbase / CB Payments Ltd; PTC / Parametric Technology (UK) Limited; ExtraHop / ExtraHop Networks UK Ltd; Thought Machine / Thought Machine Group Limited; Kobalt Music / Kobalt Music Group Limited; William Blair / William Blair International Limited. These are candidate mappings, not claims about the legal employer for any particular vacancy.

Recruitment-agency examples for regression tests: Hanson Lee, Miller Maxwell, Quant Capital, Selby Jennings, DGH Recruitment, Maze Executive, La Fosse. Agency identification should not override separately available client evidence.

## Acceptance checks

- Re-run the same 25-card development sample and log matches, unmatched cards, candidate entities, and reasons for changes.
- Measure precision and recall only against independently labelled employer relationships, not the percentage of cards receiving a badge.
- Include ambiguous and unrelated-name negative cases; ensure no unverified token match is promoted to a confirmed register match.
- Verify CSV download, cache behavior, LinkedIn pagination and dynamic card updates; measure cold and warm lookup times.
- Preserve the user's LinkedIn search filters for recent London support roles. Do not label old/closed roles active solely because the company appears in the register.

A sponsor licence is not a promise of sponsorship for a job. Verify the legal hiring entity and vacancy-specific requirements before relying on a result.

## v1.4.0 accuracy benchmark

Run from the root (Node.js, no dependencies):

```sh
node --test tampermonkey/matching.test.cjs
node tampermonkey/benchmark.cjs
```

The 25-card development sample is in `accuracy-sample.json`. Both saved HTML formats contain the same 25 job IDs, not two independent samples. This is a classification baseline and targeted regression set, not a precision/recall benchmark with independently identified legal employers. Six relationships were newly researched using official company pages, Companies House and SEC filings. The licence is checked against the pinned CSV, not assumed from the alias. Explicit legal-name differences are not promoted to likely matches; curated evidence uses the exact brand name, with conservative Ltd/Limited equivalence for register spelling; conflicting Skilled Worker ratings are flagged. No per-card requests or UI redesign. Next: collect 100–200 distinct employers including a held-out sample and verified legal hiring entities, then measure precision, recall and unresolved rate. Job-description analysis and register refresh automation remain pending.

## v1.4.1 identity evidence collection

After updating, open LinkedIn Jobs and let the register load. From the Tampermonkey extension menu, choose **Copy loaded job evidence (JSON)**, then paste into a local JSON file. Repeat across search terms/pages until 100–200 distinct employers are captured. Deduplicate job IDs and independently resolve employer identities; the observed label is not ground truth. The selected detail observation contains unbound company and application candidates plus an optional URL job-ID hint: verify the binding manually before merging into a sample. Export only reads loaded DOM, strips URL queries/fragments, and makes no requests or automatic applications. Review JSON before sharing; do not commit private data, tracking links, or raw authenticated HTML. ATS accounts and hostnames are discovery leads, not proof of identity. HiBob's independently documented UK affiliate is added to the existing alias engine; its licence depends on the loaded register and hiring entity remains unconfirmed. Live browser testing and the full real-register regression rerun are pending.

## v1.4.2 on-demand careers identity resolver (experimental)

Open a specific LinkedIn vacancy, verify its company/Apply link, and select **Investigate selected careers page (JSON)** in the Tampermonkey menu. Confirm the displayed public HTTPS destination. It issues one anonymous GET (no redirects; 12-second deadline, 2 MB response limit) and copies a report to the clipboard. The new `@connect *` permission allows different public career domains; do not grant blanket access to sites you do not recognize. The resolver is user-triggered only, does not send LinkedIn cookies, and never opens forms or submits applications. DNS cannot be independently verified by the userscript. Requires current Tampermonkey redirect support: https://www.tampermonkey.net/documentation.php?locale=en&q=GM_xmlhttpRequest .

Parses JSON-LD JobPosting.hiringOrganization (including @graph references) and separately labelled page Organization data, explicit UK registration number identifiers, and legal text snippets. Checks exact names and conservative Ltd/Limited spelling against the current local UK register. Other routes, conflicting ratings and ambiguous names remain separate. Companies House record links are provided when a UK number is found; independent verification is not automated. The report never changes existing badges, adds aliases, or confirms a vacancy employer. ATS publishers and page operators are not necessarily employers. JavaScript-rendered, redirected, query-dependent, blocked, non-HTML or Easy Apply listings may return no evidence or be unavailable. Query parameters are deliberately excluded; do not interpret no evidence as no sponsor. No automatic multi-page crawling or cache persistence in this release.

Two new pure-logic test groups passed in the chat JavaScript runtime; URL-destination, network, browser and full real-register regression tests remain unexecuted here. Run Node tests and test live before relying on this experimental resolver.

## v1.4.3 independent company-record corroboration and local caching (experimental)

The existing **Investigate selected careers page (JSON)** menu now checks the official free public Companies House profile when exactly one structured JobPosting includes an explicit hiring legal name and linked UK company number. Page footer, publisher, multiple postings or conflicting numbers/names do not qualify. The profile parser requires a unique heading, matching company number and explicit status; unfamiliar markup or blocked requests fail closed. No API key, account or paid service is required. Official source: https://www.gov.uk/guidance/searching-the-companies-house-register . The authenticated API is not used. Companies House does not verify all filed information, and a valid profile does not independently establish the careers site's ownership or the vacancy's legal employer.

Up to two anonymous requests per uncached investigation, with the existing 12-second/2 MB per-request limits and redirects disabled. Profiles are cached locally by exact company number for seven days, up to 1,000 records. Corroborated non-agency vacancy evidence is separately cached for seven days by exact job ID, LinkedIn slug, brand and sanitized Apply URL, not brand alone. Repeated investigation of the same matching vacancy uses no network; a new vacancy can reuse the official profile if its own structured identity supplies the same number. The profile and job caches expire independently and are not shared across browsers. Licence ratings are never persisted: each report rechecks the currently loaded sponsor register. Conflicting or stale records fail closed. **Clear verified identity evidence cache** removes both caches without touching the CSV cache. There is no automatic card-badge promotion or background investigation in this release. The user must still verify the selected job and source; name/number corroboration does not establish actual sponsorship. Browser/network, cache storage integration and actual register regressions remain pending; three new synthetic test groups passed in the chat JavaScript runtime. No measured precision/recall.

## v1.4.4 expanded disclosure discovery (experimental)

The existing investigation menu now looks for explicitly linked candidate privacy notices, legal/imprint pages, privacy policies and terms when structured hiring identity is insufficient or conflicting. Only the exact careers origin is eligible; recognized shared ATS platforms are excluded from link discovery, and cross-origin links, query strings, login/application paths and redirects are not followed. Both link label and legal-looking path must match. At most two disclosure pages, one careers page and one Companies House profile are requested, sequentially, after user confirmation; ordinary local classification still makes no additional requests. Failed disclosure requests stop visiting that origin and prevent automatic profile follow-up. Existing 12-second/2 MB per-request limits apply. The selected vacancy may remain unbound; reports remain evidence only.

Each disclosure retains source URL, type and field provenance. A unique disclosed company number can lead to a free public Companies House profile and local sponsor-register lookup even without a structured hiring name. Multiple numbers or conflicting claimed names abstain. A disclosed entity is **not** a verified domain owner, hiring entity or sponsor for the vacancy. Its public profile may be reused by number but no brand/domain mapping or job identity is cached from disclosure-only data. No badge changes, no automatic background requests. Recognized ATS pages can still supply direct structured job evidence; their publisher disclosures are not automatically visited. Cross-origin corporate sites, JS-rendered pages, missing registration numbers and redirects may remain unresolved.

Two new pure-logic test groups passed in the chat JavaScript runtime. Same-origin link tests requiring URL, network/browser integration and full real-register regression were not run in this environment. Next: live test the complete pipeline and build independently labelled benchmark before enabling wider automation or badge promotion.

## v1.4.5 selected-profile capture and stale-detail protection

The saved LinkedIn HTML contains no direct company link on the selected Hanson Lee search card, but the selected company anchor has an explicit `auto-binding-<UUID>-<job ID>` component key; the two saved HTML files represent the same listing. Evidence export schema 2 now includes profile provenance, company/Apply DOM job IDs and separate binding states. Only one matching URL job ID, one card, one company link with an exact recognized job-ID marker, and matching visible display names may enrich that card. Ambiguous or conflicting direct card profiles block enrichment. A profile observation is not a legal employer or sponsor determination. Unknown markup abstains. Existing matching/badges and register are unchanged. Only the currently selected card can be enriched; no auto-clicks, crawling, or network calls are added.

The investigation refuses explicit stale/conflicting bindings. Unbound but manually confirmed public careers pages can still be investigated, but vacancy evidence caching requires independently keyed company and Apply observations agreeing on the same job. The vacancy cache key is version-scoped, so older unbound records cannot be reused; company-number profile caching is unchanged. The saved example is Easy Apply and does not establish that external Apply anchors have this key; cache reuse may be unavailable on current LinkedIn markup. No new permissions or requests. Script syntax and 17 pure assertions executed successfully in the JS runtime; URL-dependent Node tests, full pinned-register test rerun, DOM integration and live SPA transitions remain pending. No new accuracy/latency claim.

## v1.4.6 — live profile validation and reviewed recruitment warnings

User supplied two schema-2 v1.4.5 live exports: DNS Info Ltd (4491596156) and Oho Group (4494380978). Both selected profile observations independently agree on URL job ID, company component job ID and exact card display name. 48 other cards had null profile; no Apply links in either selected observation. This is two positive extraction examples, not a stale-transition, external Apply or legal identity test. Condensed evidence saved to `live-profile-validation-2026-12-03.json`. Combined live data: 286 unique job IDs, 240 display names (not legal employers).

Six source-reviewed recruitment brands now use the existing RECRUITMENT AGENCY · CHECK CLIENT warning: Oho Group, Intec Select, Mondrian Alpha, Next Ventures, Arcus Search and Tempest Vane Partners. Matching uses a narrow set of exact normalized display names; no new fuzzy matching, network requests or permissions. Register candidates, including A ratings, remain in tooltip and structured data, and the warning explicitly allows internal hires. Source URLs in code, data and tooltips. DNS Info Ltd offers consultancy, managed services and staffing; deliberately left unchanged. These are company-business-type reviews, not vacancy employer confirmations. No change to the register or profile extraction. Syntax and 20 synthetic JS assertions passed; full Node/real CSV and live v1.4.6 browser tests pending. No measured precision/recall. Keep these cases in development, not holdout. Next: test external Apply and rapid transitions in v1.4.6, then independent holdout; don't collect another large unlabeled batch.

## v1.4.7 — separate documented group leads from named hiring organization

Live v1.4.6 Workday investigation of LSEG job 4469030548, requisition R0122748, returned one structured JobPosting, hiringOrganization.name London Stock Exchange Plc, no company number, no direct register matches, no disclosure links. The profile was DOM-corroborated in the card export; investigation had missing-or-duplicate-card and unbound Apply. No vacancy cache key or legal identity confirmation. No change to those safeguards. Earlier v1.4.6 live card export confirmed Oho Group, Tempest Vane Partners and Next Ventures warnings. Official LSEG sources and Companies House identify separate subsidiary 02075721 and parent 05369106. Pinned CSV line range 73000–76000 (alphabetical L–M section) contains parent London Stock Exchange Group plc, London, Worker (A rating), Skilled Worker plus two other routes; no exact London Stock Exchange plc in that range. Documented LSEG relationship now produces a related-entity card lead, never exact employer proof. Full register not rerun.

New generic careersRelatedEntityLeads uses reviewed documented relationships only when a single posting has one consistent structured hiring name matching a documented brand/entity. Related names are looked up separately with the live local register; exact hiring candidates remain unchanged. No publisher, ATS host, missing name, conflicting claims, or speculative mapping can activate it. Report JSON includes sources, reviewed date, claimed hiring name and separate relatedEntityLeads; alert counts unambiguous A-rated related entities separately. No additional requests, no automated badge promotion from careers-page data, no identity cache relaxation. One reviewed LSEG brand alias is the only classification change. Evidence retained in handover. Syntax and 14 synthetic JS assertions passed; full Node suite and live v1.4.7 test pending. This does not resolve actual legal employer or sponsorship. Next: test independent hiring entity evidence without explicit number, explore safe source-backed name-to-number corroboration and Apply binding; do not infer a licence from a parent company. No measured precision/recall.

## v1.4.8 — bounded Companies House name discovery

User-approved careers investigation now automatically searches the free public Companies House company-search page (no API key) if one JobPosting has one consistent UK legal-suffix hiring name (Limited/Ltd/LLP/plc) and no company-number evidence. Exact legal-name anchors only; deduplicate numbers; refuse multiple exact candidates; a single exact search-page lead is not exhaustive or proof of employer. Fetch at most one official company profile and corroborate exact name/status/number; separate `nameDiscovery` report with register candidates. No vacancy cache writes, automatic badge promotion or brand mapping from name-only evidence. Positive name discoveries cached for 24 hours, only reused with a valid active matching 7-day Companies House profile; current register rechecked; clear identity cache clears both. No negative cache. This branch replaces the disclosures branch to retain the previous four-request ceiling (careers + search + profile = max 3; other branch max 4). No new permissions, no background crawling, no new sponsor aliases. Free public search service documented at https://www.gov.uk/guidance/searching-the-companies-house-register. Live search HTML could not be fetched in development environment; parser and request path not live-validated; markup/redirect failures remain explicitly unresolved. Syntax and 19 synthetic synchronous assertions passed; full Node suite, URL tests, live network and storage integration not run. No measured precision or recall. Next validate with LSEG R0122748 and inspect `nameDiscovery`, repeat for cache reuse, then independent holdout. Existing unresolved Apply binding is unchanged.

## Accuracy benchmark pilot (v1.4.9 development phase; installed script remains v1.4.8)

Added `benchmark.cjs` and `benchmark-reviewed-pilot.json`, with baseline output `benchmark-baseline-2026-12-03.json`. Run `node tampermonkey/benchmark.cjs` locally. Full pinned register (142569 parsed records) evaluated, including 286 unique persisted job IDs and 240 display names. Independently parse register rows for source-reviewed related entities; separate reviewed-positive candidate discovery from hiring employer confirmation. Nonrandom, partially previously reviewed development sample, not a held-out evaluation. 6/10 brands with a reviewed A-rated entity had at least one such candidate; 6/10 reviewed A-rated entity leads recovered; 4/5 reviewed recruitment businesses flagged. Unreviewed predictions are unknown, not false positives. No measured precision, vacancy employer recall or vacancy sponsorship accuracy. Full CSV core executed in JS runtime; runner syntax checked, Node CLI and full matching.test.cjs suite not executed. No userscript changes. Cognizant v1.4.8 returned no structured evidence; LSEG R0124257 timed out, name discovery still untested live. Stop asking for manual exports; next fix systematic missed leads using development data and independently sample real vacancies for held-out employer adjudication.
