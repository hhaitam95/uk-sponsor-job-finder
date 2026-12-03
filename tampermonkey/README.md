# LinkedIn UK Skilled Worker Sponsor Checker

**Active development focus:** the LinkedIn Tampermonkey userscript. Development of the standalone job-finder dashboard and scanner is on hold for now. Existing workflows and shared register data are not changed by this setup.

## Source and installation

The canonical installable file will be `tampermonkey/linkedin-sponsor-checker.user.js`. The current working v1.2.0 must be imported verbatim before making changes; the full source has not yet been recovered. Do not treat this README as an installable script.

Once the source is committed:
1. Open the userscript on GitHub and select Raw or Copy raw file.
2. Open the existing script in the Tampermonkey dashboard.
3. Replace its entire contents and save.
4. Reload LinkedIn Jobs and confirm the displayed version and sponsor-register status.

Commit each subsequent change to the same file on main, bump the userscript version, and document the changes. Keep the script self-contained and copy/paste-installable. No build step, paid APIs, account credentials or server required.

## Shared register

Reuse the existing Home Office CSV at the repository root:
`SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv`.

Match Worker (A rating) and Skilled Worker entries, not Temporary Worker routes. A London vacancy can belong to an employer registered elsewhere in the UK. Preserve the existing userscript's actual filtering behavior during baseline import; review geographic scope separately. Display the register snapshot date and do not claim the snapshot is live.

## Next milestone: v1.3.0 — matching accuracy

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

- Re-run the same 50-card sample and log matches, unmatched cards, candidate entities, and reasons for changes.
- Measure precision and recall only against independently labelled employer relationships, not the percentage of cards receiving a badge.
- Include ambiguous and unrelated-name negative cases; ensure no unverified token match is promoted to a confirmed register match.
- Verify CSV download, cache behavior, LinkedIn pagination and dynamic card updates; measure cold and warm lookup times.
- Preserve the user's LinkedIn search filters for recent London support roles. Do not label old/closed roles active solely because the company appears in the register.

A sponsor licence is not a promise of sponsorship for a job. Verify the legal hiring entity and vacancy-specific requirements before relying on a result.
