
// ==UserScript==
// @name         UK Skilled Worker Sponsor Checker
// @namespace    https://github.com/hhaitam95/uk-sponsor-job-finder
// @version      2.0.0
// @description  Checks LinkedIn jobs against the UK Skilled Worker sponsor register.
// @author       Haitam
// @match        https://www.linkedin.com/jobs/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      www.gov.uk
// @connect      assets.publishing.service.gov.uk
// @connect      raw.githubusercontent.com
// @connect      find-and-update.company-information.service.gov.uk
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ==========================================
    // CONFIGURATION
    // ==========================================

    const CONFIG = {
        publicationUrl: 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers',
        csvUrl: 'https://raw.githubusercontent.com/hhaitam95/uk-sponsor-job-finder/refs/heads/main/SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv',

        pinnedDate: '2026-12-02',

        cacheKey: 'uk_sponsor_register_v2',
        cacheDuration: 24 * 60 * 60 * 1000,

        cardSelector: 'div[componentkey^="job-card-component-ref-"]',

        scanDelay: 120,
        debug: false
    };

    const BADGE = 'uk-sponsor-badge';
    const PANEL = 'uk-sponsor-panel';

    let sponsorIndex = new Map();
    let aliasIndex = new Map();
    let legalIndex = new Map();
    let prefixIndex = new Map();
    let discoveryIndex = new Map();
    let resultCache = new Map();

    let loading = false;
    let generation = 0;
    let timer = null;

    let registerDate = null;
    let source = '';
    let warning = '';

    // ==========================================
    // CSV PARSER
    // ==========================================

    function parseCSV(text) {
        const rows = [];

        let row = [];
        let field = '';
        let quoted = false;

        text = text.replace(/^\uFEFF/, '');

        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            const next = text[i + 1];

            if (c === '"') {

                if (quoted && next === '"') {
                    field += '"';
                    i++;
                } else {
                    quoted = !quoted;
                }

            } else if (c === ',' && !quoted) {

                row.push(field.trim());
                field = '';

            } else if (
                (c === '\r' || c === '\n') && !quoted
            ) {

                if (c === '\r' && next === '\n') {
                    i++;
                }

                row.push(field.trim());

                if (row.some(Boolean)) {
                    rows.push(row);
                }

                row = [];
                field = '';

            } else {

                field += c;

            }
        }

        if (quoted) {
            throw new Error(
                'Malformed CSV: unclosed quoted field.'
            );
        }

        row.push(field.trim());

        if (row.some(Boolean)) {
            rows.push(row);
        }

        return rows;
    }

    // ==========================================
    // COMPANY NAME NORMALIZATION
    // ==========================================

    function words(name) {
        return String(name || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/&/g, ' and ')
            .replace(/[’']/g, '')
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
            .replace(/\s+/g, ' ');
    }

    function normalizeCompany(name) {
        return String(name || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    // ==========================================
    // IMPROVED COMPANY ALIAS MATCHING
    //
    // Retool UK Limited -> retool
    // Retool (UK) Ltd -> retool
    // Retool United Kingdom Limited -> retool
    // ==========================================

    // Only expand equivalent terminal legal abbreviations. Preserve geography,
    // punctuation and other tokens: broad aliases are discovery leads only.
    function legalKey(name) {
        return normalizeCompany(name).replace(/\s+ltd\.?$/, ' limited');
    }

    function alias(name) {
        let value = words(name);
        let previous;

        do {
            previous = value;

            // Remove legal company suffixes.

            value = value.replace(
                /\s+(?:limited|ltd|llp|plc|incorporated|inc|llc|l l p|p l c|l t d)$/,
                ''
            ).trim();

            // Remove geographical suffixes.

            value = value.replace(
                /\s+(?:uk|u k|united kingdom|great britain|gb)$/,
                ''
            ).trim();

        } while (value !== previous);

        return value;
    }

    // Discovery only; never used for exact or legal identity.
    function discoveryTokens(name) {
        let value = String(name || '').trim();
        const acronym = value.match(/\s*\(([A-Za-z]{2,8})\)$/);
        if (acronym) {
            const expanded = value.slice(0, acronym.index).trim();
            const initials = words(expanded).replace(/^the /, '').split(' ').map(w => w[0]).join('');
            if (initials === acronym[1].toLowerCase()) value = expanded;
        }
        const base = alias(value).replace(/^the /, '');
        if (!base) return [];
        const digits = {zero:'0', one:'1', two:'2', three:'3', four:'4', five:'5', six:'6', seven:'7', eight:'8', nine:'9'};
        return base.split(' ').map(w => Object.prototype.hasOwnProperty.call(digits,w) ? digits[w] : w);
    }

    // Only prefix matches ending at a registered token boundary.
    // No reverse prefix, substring or edit-distance matching.
    function discoveryPrefix(tokens, compact) {
        let joined = '';
        for (const token of tokens) {
            joined += token;
            if (joined === compact) return true;
            if (!compact.startsWith(joined)) return false;
        }
        return false;
    }

    // ==========================================
    // REGISTER INDEX
    // ==========================================

    function buildIndex(csv) {
        const rows = parseCSV(csv);

        if (rows.length < 2) {
            throw new Error(
                'CSV contains no sponsor records.'
            );
        }

        const headers = rows[0].map(
            x => x.trim().toLowerCase()
        );

        const nameIndex = headers.indexOf(
            'organisation name'
        );

        const townIndex = headers.indexOf(
            'town/city'
        );

        const ratingIndex = headers.indexOf(
            'type & rating'
        );

        const routeIndex = headers.indexOf(
            'route'
        );

        if (
            [nameIndex, ratingIndex, routeIndex]
                .some(i => i < 0)
        ) {
            throw new Error(
                'Unexpected CSV headers: ' +
                rows[0].join(', ').slice(0, 180)
            );
        }

        const exact = new Map();
        const aliases = new Map();
        const legal = new Map();
        const prefixes = new Map();
        const discovery = new Map();

        for (let i = 1; i < rows.length; i++) {

            const row = rows[i];

            const name = row[nameIndex] || '';
            const key = normalizeCompany(name);

            if (!key || !row[routeIndex]) {
                continue;
            }

            if (!exact.has(key)) {
                exact.set(key, {
                    names: new Set(),
                    routes: new Map(),
                    towns: new Set()
                });
            }

            const entry = exact.get(key);

            entry.names.add(name.trim());

            const route = row[routeIndex]
                .toLowerCase()
                .trim();

            if (!entry.routes.has(route)) {
                entry.routes.set(route, new Set());
            }

            if (row[ratingIndex]) {
                entry.routes
                    .get(route)
                    .add(row[ratingIndex].trim());
            }

            if (townIndex >= 0 && row[townIndex]) {
                entry.towns.add(
                    row[townIndex].trim()
                );
            }

            const lk = legalKey(name);
            if (!legal.has(lk)) legal.set(lk, new Set());
            legal.get(lk).add(key);

            // Build secondary alias index.

            const aliasKey = alias(name);

            if (aliasKey) {

                if (!aliases.has(aliasKey)) {
                    aliases.set(
                        aliasKey,
                        new Set()
                    );
                }

                aliases.get(aliasKey).add(key);
                const first = aliasKey.split(' ')[0];
                if (!prefixes.has(first)) prefixes.set(first, new Set());
                prefixes.get(first).add(key);
            }
        }

        // Index once per distinct register name, not per route row.
        for (const [key, entry] of exact) {
            for (const name of entry.names) {
                const compact = discoveryTokens(name).join('');
                if (compact.length < 8) continue;
                const bucket = compact.slice(0, 8);
                if (!discovery.has(bucket)) discovery.set(bucket, new Set());
                discovery.get(bucket).add(key);
            }
        }

        if (!exact.size) {
            throw new Error(
                'No usable organisations found in CSV.'
            );
        }

        return {
            exact,
            aliases,
            legal,
            prefixes,
            discovery
        };
    }

    // ==========================================
    // SPONSOR LOOKUP
    // ==========================================


    // Evidence is shipped with the userscript: no external lookup per card.
    // Documented brand relationships do NOT identify the vacancy's legal employer.
    const COMPANY_ALIASES = [
    {
    "brand": "Lloyds Banking Group",
    "entities": [
        "Lloyds Bank plc",
        "Bank of Scotland plc"
    ],
    "confidence": "documented",
    "note": "Official group subsidiary list; not an exhaustive list or proof of vacancy employer.",
    "sources": [
        "https://www.lloydsbankinggroup.com/who-we-are/group-overview/directors-and-governance.html"
    ],
    "reviewed": "2026-12-03"
},
    {
    "brand": "LSEG",
    "entities": [
        "London Stock Exchange Group plc",
        "London Stock Exchange plc"
    ],
    "confidence": "documented",
    "note": "Official LSEG announcement identifies London Stock Exchange plc as a regulated subsidiary of London Stock Exchange Group plc. Separate company numbers 02075721 and 05369106. A group licence does not establish a subsidiary's entitlement or this vacancy's employer.",
    "sources": [
        "https://www.lseg.com/en/media-centre/press-releases/2020/lseg-announces-new-ceo-london-stock-exchange-plc",
        "https://www.lseg.com/en/policies/website-terms-of-use",
        "https://find-and-update.company-information.service.gov.uk/company/02075721",
        "https://find-and-update.company-information.service.gov.uk/company/05369106"
    ],
    "reviewed": "2026-12-03"
},
    {
        "brand": "HiBob",
        "entities": [
            "Hi Bob (UK) Limited"
        ],
        "confidence": "documented",
        "note": "Official HiBob group affiliate and UK contracting entity; not proof of vacancy employer. LinkedIn profile slug hibob and careers host are discovery evidence only.",
        "sources": [
            "https://www.hibob.com/privacy/hibob-subsidiaries-and-sub-processors/",
            "https://www.hibob.com/privacy/customer-subscription-terms/",
            "https://find-and-update.company-information.service.gov.uk/company/10568577"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Iru",
        "entities": [
            "Kandji UK Limited"
        ],
        "confidence": "documented",
        "note": "Official rebrand; UK company name independently registered.",
        "sources": [
            "https://www.iru.com/kandji-mdm",
            "https://find-and-update.company-information.service.gov.uk/company/13936828"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Coinbase",
        "entities": [
            "CB Payments Ltd"
        ],
        "confidence": "documented",
        "note": "UK trading-name relationship; hiring entity may differ.",
        "sources": [
            "https://www.coinbase.com/de/legal/user_agreement/uk",
            "https://www.coinbase.com/en-gb/legal/licenses/europe"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "PTC",
        "entities": [
            "Parametric Technology (UK) Limited"
        ],
        "confidence": "documented",
        "note": "Official UK licensing entity; hiring entity may differ.",
        "sources": [
            "https://support.ptc.com/products/tandc/software-eu.htm"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Kobalt Music",
        "entities": [
            "Kobalt Music Group Limited"
        ],
        "confidence": "documented",
        "note": "Official website operator.",
        "sources": [
            "https://www.kobaltmusic.com/privacy-policy/"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "William Blair",
        "entities": [
            "William Blair International Limited"
        ],
        "confidence": "documented",
        "note": "Official UK subsidiary disclosure.",
        "sources": [
            "https://www.williamblair.com/Disclosures"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Clay",
        "entities": [
            "Clay Labs UK Ltd"
        ],
        "confidence": "candidate",
        "note": "Register and Companies House name; brand relationship not independently established.",
        "sources": [
            "https://find-and-update.company-information.service.gov.uk/company/16581375"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "ExtraHop",
        "entities": [
            "ExtraHop Networks UK Ltd"
        ],
        "confidence": "candidate",
        "note": "Register and Companies House name; brand relationship not independently established.",
        "sources": [
            "https://find-and-update.company-information.service.gov.uk/company/07662477"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Thought Machine",
        "entities": [
            "Thought Machine Group Limited"
        ],
        "confidence": "candidate",
        "note": "Register-name lead only.",
        "sources": [],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Brightsmith",
        "entities": [
            "Brightsmith Group Ltd"
        ],
        "confidence": "candidate",
        "note": "Register-name lead only.",
        "sources": [],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "La Fosse",
        "entities": [
            "La Fosse Associates Ltd"
        ],
        "confidence": "documented",
        "note": "Official website terms identify La Fosse Associates Limited as operator; Companies House 06729790 confirms active recruitment company. Does not identify this vacancy's employer.",
        "sources": [
            "https://www.lafosse.com/terms_and_conditions/",
            "https://www.lafosse.com/privacy/",
            "https://find-and-update.company-information.service.gov.uk/company/06729790"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Talan",
        "entities": [
            "Talan UK & Ireland Limited"
        ],
        "confidence": "candidate",
        "note": "Register-name lead only.",
        "sources": [],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Universal Music Group",
        "entities": [
            "Universal Music Operations Ltd"
        ],
        "confidence": "candidate",
        "note": "Register-name lead only.",
        "sources": [],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Sword Group",
        "entities": [
            "Sword Technology Solutions Limited"
        ],
        "confidence": "candidate",
        "note": "Register-name lead only.",
        "sources": [],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "SS&C Technologies",
        "entities": [
            "SS&C Solutions Limited",
            "SS&C Financial Services International Limited"
        ],
        "confidence": "candidate",
        "note": "Multiple register-name leads; employer unresolved.",
        "sources": [],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Omnea",
        "entities": [
            "Omnea Limited"
        ],
        "confidence": "documented",
        "note": "Official privacy policy identifies Omnea Limited as Omnea and covers job applicants.",
        "sources": [
            "https://www.omnea.co/documents/privacy-policy"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "JAGGAER",
        "entities": [
            "BravoSolution UK Limited",
            "BravoSolution UK Ltd"
        ],
        "confidence": "documented",
        "note": "Official affiliate list names the UK entity; the vacancy employer must still be checked.",
        "sources": [
            "https://www.jaggaer.com/trustcenter/subprocessors"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Bluebeam",
        "entities": [
            "Bluebeam Limited UK Ltd",
            "Bluebeam Ltd. UK"
        ],
        "confidence": "documented",
        "note": "Official legal terms identify UK affiliate/contracting entity; exact registered spelling may differ.",
        "sources": [
            "https://www.bluebeam.com/legal/data-processing-addendum/",
            "https://www.bluebeam.com/legal/terms-of-use/"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Intapp",
        "entities": [
            "Intapp Limited"
        ],
        "confidence": "documented",
        "note": "Intapp SEC subsidiary exhibit identifies the UK company.",
        "sources": [
            "https://www.sec.gov/Archives/edgar/data/1565687/000156568726000073/inta-20260630x211.htm",
            "https://find-and-update.company-information.service.gov.uk/company/06680562"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Medidata Solutions",
        "entities": [
            "MDSOL Europe Limited",
            "Medidata Solutions International Ltd",
            "Medidata Technology LLP"
        ],
        "confidence": "documented",
        "note": "Medidata SEC subsidiary list names these UK entities; MDSOL Europe is listed as MDSOL Europe Ltd in the register. Historical group evidence does not establish current hiring entity.",
        "sources": [
            "https://www.sec.gov/Archives/edgar/data/1453814/000145381419000061/subsidiariesoftheregistran.htm",
            "https://find-and-update.company-information.service.gov.uk/company/05003229/filing-history"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Dassault Systèmes",
        "entities": [
            "Dassault Systemes UK Limited"
        ],
        "confidence": "documented",
        "note": "Official UK office page and Companies House identify the UK company; register uses Ltd.",
        "sources": [
            "https://www.3ds.com/about/company/office-locations/united-kingdom",
            "https://find-and-update.company-information.service.gov.uk/company/03482081"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Magnite",
        "entities": [
            "Magnite Limited"
        ],
        "confidence": "documented",
        "note": "SEC subsidiary list and current UK company filing history document the relationship.",
        "sources": [
            "https://www.sec.gov/Archives/edgar/data/1595974/000159597420000151/listofsubsidiaries1.htm",
            "https://find-and-update.company-information.service.gov.uk/company/06922381/filing-history"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "UK National Audit Office",
        "entities": [
            "National Audit Office"
        ],
        "confidence": "documented",
        "note": "Official website identifies the National Audit Office as the UK's public spending watchdog and legal entity.",
        "sources": [
            "https://www.nao.org.uk/about-us/",
            "https://www.nao.org.uk/about-us/governance/"
        ],
        "reviewed": "2026-12-03"
    },
    {
        "brand": "Global Payments Inc.",
        "entities": [
            "Global Payments UK Ltd"
        ],
        "confidence": "documented",
        "note": "Official UK company information identifies Global Payments U.K. Limited as a member of its UK trading entity GPUK LLP; not proof of vacancy employer.",
        "sources": [
            "https://www.globalpayments.com/en-gb/our-company",
            "https://find-and-update.company-information.service.gov.uk/company/06588689"
        ],
        "reviewed": "2026-12-03"
    }
];
    const curatedIndex = new Map(COMPANY_ALIASES.map(a => [normalizeCompany(a.brand), a]));
    const AGENCIES = new Set([
        'Hanson Lee','Miller Maxwell','Quant Capital','Selby Jennings',
        'DGH Recruitment','Maze Executive','La Fosse','Investigo',
        'EVEREC' // https://www.everec.co.uk/
    ].map(alias));

    // Independently reviewed recruitment brands. Exact normalized display names only:
    // no substring expansion and no inference about the employer of any individual job.
    const REVIEWED_AGENCIES = [
    {
        "brand": "La Fosse",
        "names": ["La Fosse", "La Fosse Associates Ltd", "La Fosse Associates Limited"],
        "source": "https://find-and-update.company-information.service.gov.uk/company/06729790",
        "note": "Temporary employment agency activities; internal or client hire must be checked."
    },
    {
    "brand": "Opto Talent",
    "names": [
        "Opto Talent"
    ],
    "source": "https://optotalent.co.uk/terms-and-conditions",
    "note": "Reviewed recruitment business; check whether the vacancy is an internal hire or a client placement."
},
    {
        "brand": "Oho Group",
        "names": [
            "Oho Group",
            "Oho Group Ltd",
            "Oho Group Limited"
        ],
        "source": "https://www.oho.co.uk/about-us/",
        "note": "Specialist technology and engineering recruitment agency."
    },
    {
        "brand": "Intec Select",
        "names": [
            "Intec Select"
        ],
        "source": "https://select.group/intec-select/",
        "note": "Technology recruitment arm of Select Group."
    },
    {
        "brand": "Mondrian Alpha",
        "names": [
            "Mondrian Alpha",
            "Mondrian Alpha Recruitment Solutions Limited",
            "Mondrian Alpha Recruitment Solutions Ltd"
        ],
        "source": "https://www.mondrian-alpha.com/privacy",
        "note": "Executive search for client businesses; legal entity differs from some name candidates."
    },
    {
        "brand": "Next Ventures",
        "names": [
            "Next Ventures",
            "Next Ventures Ltd",
            "Next Ventures Limited"
        ],
        "source": "https://next-ventures.com/about-us/",
        "note": "Technology recruitment agency; also offers professional services."
    },
    {
        "brand": "Arcus Search",
        "names": [
            "Arcus Search"
        ],
        "source": "https://arcussearch.com/about/",
        "note": "Talent placement for permanent, contract and executive roles."
    },
    {
        "brand": "Tempest Vane Partners",
        "names": [
            "Tempest Vane Partners",
            "Tempest Vane Partners Ltd",
            "Tempest Vane Partners Limited"
        ],
        "source": "https://www.tempestvanepartners.com/home",
        "note": "Specialist recruitment for financial markets."
    }
];
    const reviewedAgencyIndex = new Map(REVIEWED_AGENCIES.flatMap(r =>
        r.names.map(name => [normalizeCompany(name), r])));

    function agencyName(name) {
        const base = alias(name);
        return reviewedAgencyIndex.has(normalizeCompany(name)) || AGENCIES.has(base) ||
            /^maze executive\s*[-–—]/i.test(String(name));
    }

    function isARated(entry) {
        return !!entry?.routes.get('skilled worker')?.has('Worker (A rating)');
    }

    function describeEntry(entry) {
        return [...entry.names].join(' / ') +
            ' | Skilled Worker: ' +
            ([...(entry.routes.get('skilled worker') || [])].join(', ') || 'not listed') +
            ' | Town(s): ' + ([...entry.towns].join(', ') || 'unknown');
    }

    function getSponsorStatus(name) {
        const cacheKey = normalizeCompany(name);
        if (resultCache.has(cacheKey)) return resultCache.get(cacheKey);
        const result = lookupSponsor(name);
        resultCache.set(cacheKey, result);
        return result;
    }

    function lookupSponsor(name) {
        const exactKey = normalizeCompany(name);
        const base = alias(name);
        const exact = sponsorIndex.get(exactKey);
        const curated = curatedIndex.get(exactKey);
        const agency = agencyName(name);
        const agencyEvidence = reviewedAgencyIndex.get(exactKey);
        const candidates = new Map();
        function add(key, reason) {
            if (sponsorIndex.has(key)) {
                if (!candidates.has(key)) candidates.set(key, new Set());
                candidates.get(key).add(reason);
            }
        }
        if (exact) add(exactKey, 'Exact register name');
        for (const key of aliasIndex.get(base) || []) {
            add(key, 'Legal/geographical name variant');
        }
        if (curated) {
            for (const entity of curated.entities) {
                const ek = normalizeCompany(entity);
                const equivalent = legalIndex.get(legalKey(entity));
                const reason = curated.confidence === 'documented'
                    ? 'Documented brand relationship' : 'Curated candidate';
                if (sponsorIndex.has(ek)) add(ek, reason);
                else if (equivalent?.size === 1) {
                    add([...equivalent][0], reason);
                } else {
                    for (const key of equivalent || []) add(key, 'Ambiguous legal spelling');
                }
            }
        }

        // Whole-word prefix only; never substring/fuzzy matching.
        // Prefix matches are leads, never proof of employer identity.
        if (base.length >= 4 && !exact) {
            for (const key of prefixIndex.get(base.split(' ')[0]) || []) {
                const entry = sponsorIndex.get(key);
                for (const registeredName of entry.names) {
                    const registeredBase = alias(registeredName);
                    if (registeredBase.startsWith(base + ' ')) {
                        add(key, 'Whole-word name overlap');
                        break;
                    }
                }
            }
        }

        // Additional normalized prefixes remain possible leads only.
        // Do not widen a supplied legal name using spacing/number heuristics.
        if (!exact && !/\s(?:ltd|limited|llp|plc|inc|llc|incorporated|l l p|p l c|l t d)$/.test(words(name))) {
            const compact = discoveryTokens(name).join('');
            if (compact.length >= 8) {
                for (const key of discoveryIndex.get(compact.slice(0,8)) || []) {
                    if (candidates.has(key)) continue;
                    const entry = sponsorIndex.get(key);
                    if ([...entry.names].some(n => discoveryPrefix(discoveryTokens(n), compact))) {
                        add(key, 'Normalized name prefix (spacing, number, article or validated acronym; review only)');
                    }
                }
            }
        }

        const records = [...candidates].map(([key, reasons]) => ({
            key, entry: sponsorIndex.get(key), reasons: [...reasons]
        })).sort((a,b) => Number(isARated(b.entry)) - Number(isARated(a.entry)) ||
            a.key.localeCompare(b.key));
        const rated = records.filter(r => isARated(r.entry) && r.entry.routes.get('skilled worker').size === 1);
        const related = rated.filter(r => r.reasons.includes('Documented brand relationship'));
        const details = [
            'LinkedIn company: ' + name,
            'Register snapshot: ' + registerDate,
            'Scope: full UK register; Skilled Worker / Worker (A rating).',
            ...records.slice(0,20).map(r => describeEntry(r.entry) + ' [' + r.reasons.join('; ') + ']'),
            records.length > 20 ? (records.length - 20) + ' additional candidates not shown' : '',
            curated ? 'Alias evidence reviewed ' + curated.reviewed + ': ' + curated.note : '',
            ...(curated?.sources || []),
            agencyEvidence ? 'Recruitment brand evidence (reviewed 2026-12-03): ' + agencyEvidence.note : '',
            agencyEvidence?.source || '',
            'Register name/brand relationship is not proof of legal hiring entity or sponsorship for this vacancy.'
        ].filter(Boolean);
        // A recruitment warning is supplementary, never a substitute for
        // the register result. The existing sponsor status and badge style stay.
        const result = (status,label,extra='') => ({
            status,
            label: agency ? label + ' · RECRUITMENT AGENCY · CHECK CLIENT' : label,
            detail:[...details,extra,agency ? 'Known recruitment brand; check whether this vacancy is an internal hire or a client placement. Its own licence does not prove a client can sponsor.' : ''].filter(Boolean).join('\n'),
            candidates: records.map(r => ({
                names: [...r.entry.names], towns: [...r.entry.towns],
                skilledWorkerRatings: [...(r.entry.routes.get('skilled worker') || [])],
                reasons: r.reasons
            }))
        });

        if (exact && isARated(exact) && exact.routes.get('skilled worker').size > 1) {
            return result('other','? EXACT NAME · CONFLICTING SKILLED WORKER RATINGS',
                'The register contains conflicting ratings for this name; verify the precise employer.');
        }
        if (exact && isARated(exact)) {
            return result('verified','✓ A-RATED · EXACT REGISTER NAME',
                'Exact name recorded; verify that this is the same legal employer.');
        }
        if (exact) {
            return result('other',exact.routes.has('skilled worker')
                ? '! EXACT NAME · NOT A-RATED' : '! EXACT NAME · OTHER ROUTE ONLY',
                rated.length ? 'Other possible A-rated entities are listed above; do not assume they are the employer.' : '');
        }
        if (related.length) {
            return result('other','✓ A-RATED RELATED ENTITY: ' +
                related.map(r => [...r.entry.names].join(' / ')).join('; '),
                'Documented relationship, but vacancy employer not confirmed.');
        }
        if (rated.length) {
            const uniqueStrong = rated.length === 1 && records.length === 1 &&
                rated[0].reasons.includes('Legal/geographical name variant') && base.length >= 4 &&
                (!/\s(?:ltd|limited|llp|plc|inc|llc|incorporated)$/.test(words(name)) ||
                    legalKey(name) === legalKey(rated[0].key));
            return result('other',(uniqueStrong ? 'LIKELY A-RATED: ' : 'POSSIBLE A-RATED: ') +
                (rated.length === 1 ? [...rated[0].entry.names].join(' / ') : rated.length + ' candidates'),
                'Name similarity only; independently verify the legal entity.');
        }
        if (records.some(r => isARated(r.entry))) {
            return result('other','? MATCH CANDIDATES · CONFLICTING SKILLED WORKER RATINGS',
                'Check the employer and its rating before relying on this match.');
        }
        if (records.length) return result('other','? MATCH CANDIDATES · NO A-RATED SKILLED WORKER',
            'No A-rated Skilled Worker entry among these candidate names; other identities may exist.');
        if (curated?.confidence === 'documented') return result('other','? DOCUMENTED ENTITY · NO REGISTER MATCH',
            'Searched documented name(s): ' + curated.entities.join('; ') + '. No exact entry in this snapshot; other legal names or entities may exist.');
        return result('missing','? UNRESOLVED · NOT A NEGATIVE RESULT',
            'No reliable name found. The employer may use another legal or trading name.');
    }

    // ==========================================
    // CROSS-ORIGIN CSV REQUEST
    // ==========================================

    function fetchRegisterText(url) {

        return new Promise((resolve, reject) => {

            GM_xmlhttpRequest({

                method: 'GET',

                url,

                timeout: 30000,

                anonymous: true,

                headers: {
                    'Cache-Control': 'no-cache'
                },

                onload(response) {

                    if (
                        response.status < 200 ||
                        response.status >= 300
                    ) {

                        reject(
                            new Error(
                                'HTTP ' +
                                response.status +
                                ' from ' + new URL(url).hostname
                            )
                        );

                        return;
                    }

                    const csv =
                        response.responseText || '';

                    if (!csv.trim()) {

                        reject(
                            new Error(
                                'Register source returned an empty file.'
                            )
                        );

                        return;
                    }

                    resolve(csv);
                },

                onerror() {

                    reject(
                        new Error(
                            'Register request failed. Check Tampermonkey permissions.'
                        )
                    );
                },

                ontimeout() {

                    reject(
                        new Error(
                            'Register request timed out after 30 seconds.'
                        )
                    );
                },

                onabort() {

                    reject(
                        new Error(
                            'Register request was aborted.'
                        )
                    );
                }
            });
        });
    }

    // ==========================================
    // TAMPERMONKEY CACHE
    // ==========================================

    function officialCsvDate(value) {
        try {
            const url = new URL(value);
            if (url.origin !== 'https://assets.publishing.service.gov.uk' ||
                url.username || url.password || url.search || url.hash) return null;
            return url.pathname.match(/^\/media\/[^/]+\/[^/]*?(\d{4}-\d{2}-\d{2})\.csv$/i)?.[1] || null;
        } catch { return null; }
    }

    function officialAttachment(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const urls = new Set([...doc.querySelectorAll('a[href]')]
            .map(a => a.getAttribute('href')).filter(officialCsvDate));
        if (urls.size !== 1) throw new Error('Could not identify one dated official register CSV.');
        return [...urls][0];
    }

    function readCache() {

        try {

            const cached = GM_getValue(
                CONFIG.cacheKey,
                null
            );

            return cached &&
                (cached.url === CONFIG.csvUrl || officialCsvDate(cached.url)) &&
                typeof cached.csv === 'string'
                ? cached
                : null;

        } catch (error) {

            console.warn(
                '[UK Sponsor Checker] Cache read failed:',
                error
            );

            return null;
        }
    }

    function saveCache(url, csv) {

        try {

            GM_setValue(
                CONFIG.cacheKey,
                {
                    url,
                    timestamp: Date.now(),
                    csv
                }
            );

        } catch (error) {

            warning = ' · Cache unavailable';

            console.warn(
                '[UK Sponsor Checker] Cache write failed:',
                error
            );
        }
    }

    function installIndex(data, label) {

        sponsorIndex = data.exact;
        aliasIndex = data.aliases;
        legalIndex = data.legal;
        prefixIndex = data.prefixes;
        discoveryIndex = data.discovery;
        resultCache.clear();

        generation++;

        source = label;

        log(
            'Loaded organisations:',
            sponsorIndex.size
        );

        log(
            'Loaded aliases:',
            aliasIndex.size
        );
    }

    // ==========================================
    // LOAD REGISTER
    // ==========================================

    async function loadRegister(force = false) {

        if (loading) return;

        loading = true;
        warning = '';

        updateButton();

        setStatus(
            'Loading sponsor register...'
        );

        const cached = readCache();

        function useSnapshot(url, csv, label) {
            const data = buildIndex(csv);
            registerDate = officialCsvDate(url) || CONFIG.pinnedDate;
            installIndex(data, label);
            document.getElementById('uk-sponsor-date').textContent = registerDate;
        }

        function useCache() {
            if (!cached) return false;
            try {
                useSnapshot(cached.url, cached.csv, cached.url === CONFIG.csvUrl ? 'pinned fallback' : 'official cache');
                return true;
            } catch { return false; }
        }

        try {
            const age = cached ? Date.now() - cached.timestamp : Infinity;
            if (!force && cached && officialCsvDate(cached.url) &&
                age >= 0 && age < CONFIG.cacheDuration && useCache()) return;

            setStatus('Checking the official GOV.UK register...');
            const url = officialAttachment(await fetchRegisterText(CONFIG.publicationUrl));
            setStatus('Downloading the official register...');
            const csv = await fetchRegisterText(url);
            useSnapshot(url, csv, 'GOV.UK');
            saveCache(url, csv);
        } catch (error) {
            warning = ' · Official refresh failed: ' + error.message;
            if (!sponsorIndex.size && !useCache()) {
                try {
                    const csv = await fetchRegisterText(CONFIG.csvUrl);
                    useSnapshot(CONFIG.csvUrl, csv, 'pinned fallback');
                    saveCache(CONFIG.csvUrl, csv);
                } catch {
                    document.getElementById('uk-sponsor-date').textContent = 'unavailable';
                    setStatus('Register unavailable. ' + warning.trim());
                }
            }
        } finally {

            loading = false;

            updateButton();

            if (sponsorIndex.size) {
                processCards();
            }
        }
    }

    // ==========================================
    // LINKEDIN COMPANY EXTRACTION
    // ==========================================

    function publicUrl(value, base = 'https://www.linkedin.com/') {
        try {
            if (typeof value !== 'string' || !value.trim()) return null;
            const u = new URL(value, base);
            if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
            return u;
        } catch { return null; }
    }
    function linkedinHost(u) {
        return u.hostname === 'www.linkedin.com' || u.hostname === 'linkedin.com';
    }
    function companyProfile(value) {
        const u = publicUrl(value);
        if (!u || !linkedinHost(u)) return null;
        const m = u.pathname.match(/^\/company\/([a-z0-9][a-z0-9_-]*)(?:\/|$)/i);
        return m ? {slug: m[1].toLowerCase(), url: 'https://www.linkedin.com/company/' + m[1].toLowerCase() + '/'} : null;
    }
    function applicationEvidence(value) {
        let u = publicUrl(value);
        if (!u) return null;
        if (linkedinHost(u) && /^\/safety\/go\/?$/.test(u.pathname)) {
            const targets = u.searchParams.getAll('url');
            if (targets.length !== 1 || !/^https:\/\//i.test(targets[0])) return null;
            u = publicUrl(targets[0]);
        }
        if (!u || linkedinHost(u) || u.hostname.endsWith('.linkedin.com')) return null;
        const host = u.hostname;
        const first = u.pathname.split('/')[1] || '';
        let ats = null, account = null;
        const pathPlatforms = {
            'boards.greenhouse.io':'greenhouse', 'job-boards.greenhouse.io':'greenhouse',
            'jobs.lever.co':'lever', 'jobs.eu.lever.co':'lever',
            'jobs.ashbyhq.com':'ashby', 'apply.workable.com':'workable',
            'jobs.smartrecruiters.com':'smartrecruiters'
        };
        if (Object.hasOwn(pathPlatforms, host)) {
            ats = pathPlatforms[host];
            if (/^[a-z0-9][a-z0-9_-]*$/i.test(first)) account = first;
            if (ats === 'greenhouse' && first === 'embed') account = null;
        } else {
            const workday = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i);
            if (workday) { ats = 'workday'; account = workday[1]; }
        }
        return {host, ats, account, url: u.origin + u.pathname};
    }
    function cardJobId(card) {
        const ids = new Set();
        for (const link of card.querySelectorAll('a[href]')) {
            const u = publicUrl(link.getAttribute('href'));
            if (!u || !linkedinHost(u)) continue;
            const match = u.pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/);
            if (match) ids.add(match[1]);
        }
        const key = (card.getAttribute('componentkey') || '').match(/^job-card-component-ref-(\d+)$/);
        if (key) ids.add(key[1]);
        return ids.size === 1 ? [...ids][0] : null;
    }

    // Only the explicit auto-binding UUID + job ID form observed in the saved DOM.
    // Unknown component keys are not inferred from arbitrary trailing digits.
    function detailComponentJobId(key) {
        return typeof key === 'string'
            ? key.match(/^auto-binding-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(\d+)$/i)?.[1] || null
            : null;
    }
    function selectedJobHint(value) {
        const u = publicUrl(value);
        if (!u || !linkedinHost(u)) return null;
        const hints = u.searchParams.getAll('currentJobId');
        const pathId = u.pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/)?.[1];
        if (hints.length > 1 || (hints.length && !/^\d+$/.test(hints[0]))) return null;
        if (pathId && hints.length && pathId !== hints[0]) return null;
        return hints[0] || pathId || null;
    }
    function displayIdentity(value) {
        return typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase() : '';
    }
    // This binds a visible LinkedIn profile observation to one listing, not a legal employer.
    // No weak name normalization, alias, URL hint alone, or positional heuristic can bind it.
    function selectedProfileBinding(rows, hint, candidates) {
        if (!hint) return {state:'unbound',reason:'missing-or-conflicting-url-job-id'};
        if (candidates.length !== 1) return {state:'unbound',reason:'missing-or-ambiguous-company-link'};
        const c = candidates[0];
        if (!c.domJobId) return {state:'unbound',reason:'missing-company-dom-job-id'};
        if (c.domJobId !== hint) return {state:'conflict',reason:'company-dom-job-id-mismatch'};
        const matches = rows.filter(r=>r.jobId===hint);
        if (matches.length !== 1) return {state:'unbound',reason:'missing-or-duplicate-card'};
        const r = matches[0];
        if (!displayIdentity(r.company) || displayIdentity(r.company)!==displayIdentity(c.name))
            return {state:'conflict',reason:'card-company-name-mismatch'};
        if (r.profileAmbiguous || (r.linkedinProfile && r.linkedinProfile.slug!==c.slug))
            return {state:'conflict',reason:'card-profile-conflict'};
        return {state:'dom-corroborated-profile',jobId:hint,reason:'url-company-component-id-and-card-name-agree'};
    }
    function selectedApplyBinding(profileBinding, candidates) {
        if (profileBinding.state!=='dom-corroborated-profile' || candidates.length!==1)
            return {state:'unbound',reason:'profile-or-apply-ambiguity'};
        const id=candidates[0].domJobId;
        if (!id) return {state:'unbound',reason:'missing-apply-dom-job-id'};
        if (id!==profileBinding.jobId) return {state:'conflict',reason:'apply-dom-job-id-mismatch'};
        return {state:'dom-corroborated-apply',jobId:id};
    }

    // User-triggered export: a selected profile may enrich only its independently DOM-corroborated card.
    function collectEvidence(root = document, pageUrl = location.href) {
        const cards = [...root.querySelectorAll(CONFIG.cardSelector)].filter(card =>
            !card.parentElement?.closest(CONFIG.cardSelector));
        const rows = [];
        for (const card of cards) {
            const info = extractCompany(card);
            if (!info) continue;
            const profiles = [...new Map([...card.querySelectorAll('a[href]')]
                .map(a => companyProfile(a.getAttribute('href'))).filter(Boolean)
                .map(p => [p.slug, p])).values()];
            const profile = profiles.length === 1 ? profiles[0] : null;
            rows.push({
                jobId: cardJobId(card),
                company: info.name,
                linkedinProfile: profile,
                profileSource: profile ? 'card-link' : null,
                profileAmbiguous: profiles.length > 1,
                observedLabel: sponsorIndex.size ? getSponsorStatus(info.name).label : null
            });
        }
        const outsideCards = a => !a.closest(CONFIG.cardSelector);
        const companyCandidates = [...new Map([...root.querySelectorAll('a[aria-label^="Company,"]')]
            .filter(outsideCards).map(a => {
                const profile = companyProfile(a.getAttribute('href'));
                const name = a.getAttribute('aria-label').replace(/^Company,\s*/, '').replace(/\.$/, '').trim();
                return profile && name ? {name, ...profile, domJobId:detailComponentJobId(a.getAttribute('componentkey'))} : null;
            }).filter(Boolean).map(p => [JSON.stringify([p.slug,p.name,p.domJobId]), p])).values()];
        const applyCandidates = [...new Map([...root.querySelectorAll('a[aria-label="Apply on company website"]')]
            .filter(outsideCards).map(a => {
                const evidence=applicationEvidence(a.getAttribute('href'));
                return evidence ? {...evidence,domJobId:detailComponentJobId(a.getAttribute('componentkey'))} : null;
            }).filter(Boolean).map(a => [JSON.stringify([a.url,a.domJobId]), a])).values()];
        const hint=selectedJobHint(pageUrl);
        const profileBinding=selectedProfileBinding(rows,hint,companyCandidates);
        const applyBinding=selectedApplyBinding(profileBinding,applyCandidates);
        if (profileBinding.state==='dom-corroborated-profile') {
            const row=rows.find(r=>r.jobId===profileBinding.jobId);
            const c=companyCandidates[0];
            if (!row.linkedinProfile) {
                row.linkedinProfile={slug:c.slug,url:c.url};
                row.profileSource='selected-detail-dom-corroborated';
            }
        }
        return {
            schemaVersion: 2,
            scriptVersion: '2.0.0',
            capturedAt: new Date().toISOString(),
            registerDate,
            registerLoaded: !!sponsorIndex.size,
            rows,
            selectedDetailObservation: {
                jobIdHint: hint,
                companyCandidates,
                applyCandidates,
                profileBinding,
                applyBinding,
                binding: 'LinkedIn DOM observations only; legal hiring entity and vacancy sponsorship remain unverified'
            }
        };
    }

    function exportEvidence() {
        GM_setClipboard(JSON.stringify(collectEvidence(), null, 2), 'text');
    }


    // Careers-page evidence is self-asserted, never confirmed legal identity.
    // Parse only inert text/JSON; do not execute or insert remote HTML.
    function careersClaims(html) {
        const limit = 2_000_000;
        if (typeof html !== 'string' || html.length > limit) throw Error('Unsupported or oversized careers page');
        const claims = [];
        const numbers = [];
        const seen = new Set();
        const clean = v => typeof v === 'string' && v.trim().length <= 250 ? v.trim() : '';
        const types = v => (Array.isArray(v) ? v : [v]).map(x => typeof x === 'string' ? x.replace(/^https?:\/\/schema\.org\//, '') : '');
        function add(name, field, jobTitle) {
            name = clean(name);
            if (!name) return;
            const key = JSON.stringify([name, field, jobTitle]);
            if (seen.has(key) || claims.length >= 100) return;
            seen.add(key);
            claims.push({name, field, jobTitle});
        }
        function addNumber(value, field, company) {
            const n = clean(value).toUpperCase().replace(/\s/g, '');
            if (!/^(?:\d{8}|[A-Z]{2}\d{6})$/.test(n)) return;
            const item = {number:n, field, company:clean(company) || null};
            if (numbers.length < 50 && !numbers.some(x => JSON.stringify(x) === JSON.stringify(item))) numbers.push(item);
        }
        function org(o, field, title) {
            if (typeof o === 'string') { add(o,field+'.name',title); return; }
            if (!o || typeof o !== 'object') return;
            add(o.name,field+'.name',title);
            add(o.legalName,field+'.legalName',title);
            const ids = Array.isArray(o.identifier) ? o.identifier : [o.identifier];
            for (const id of ids) {
                if (!id || typeof id !== 'object') continue;
                if (/^(?:uk company (?:registration )?(?:number|no\.?)|companies house (?:registration )?(?:number|no\.?)|companies house)$/i.test(clean(id.propertyID || id.name))) {
                    addNumber(id.value,field+'.identifier',o.legalName || o.name);
                }
            }
        }
        // Only JSON-LD scripts; tolerate @graph and reference-only organizations.
        const nodes = [];
        for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
            if (!/(?:^|\s)type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json(?=\s|$))/i.test(m[1])) continue;
            try {
                const obj = JSON.parse(m[2].trim());
                const stack = [obj];
                let count = 0;
                while (stack.length && count++ < 5000 && nodes.length < 5000) {
                    const x = stack.pop();
                    if (!x || typeof x !== 'object') continue;
                    if (Array.isArray(x)) { for (const y of x) stack.push(y); continue; }
                    nodes.push(x);
                    // Traverse graph only, not arbitrary fields such as description, publisher or sponsor.
                    if (x['@graph']) stack.push(x['@graph']);
                }
            } catch (_) { /* malformed block is not evidence */ }
        }
        const byId = new Map();
        for (const n of nodes) {
            if (typeof n['@id'] !== 'string') continue;
            if (byId.has(n['@id'])) byId.set(n['@id'], null); // ambiguous reference
            else byId.set(n['@id'],n);
        }
        const jobs = nodes.filter(n => types(n['@type']).includes('JobPosting'));
        for (const j of jobs) {
            const title = clean(j.title) || null;
            for (let o of Array.isArray(j.hiringOrganization) ? j.hiringOrganization : [j.hiringOrganization]) {
                if (o && typeof o === 'object' && o['@id'] && !o.name && !o.legalName) o = byId.get(o['@id']);
                org(o,'JobPosting.hiringOrganization',title);
            }
        }
        // Standalone Organization metadata can describe the ATS/publisher, not the employer.
        for (const n of nodes) if (types(n['@type']).includes('Organization') || types(n['@type']).includes('Corporation')) org(n,'PageOrganization',null);
        // Visible legal text is a page-level lead only, not assigned to a hiring entity.
        const text = html.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
            .replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/gi,' ').replace(/\s+/g,' ');
        const legalClues = [];
        for (const m of text.matchAll(/\b(?:registered in (?:England and Wales|England|Scotland|Northern Ireland|the UK|United Kingdom)|(?:UK )?company (?:registration )?(?:number|no\.?)|Companies House (?:registration )?(?:number|no\.?))\b/gi)) {
            if (legalClues.length >= 20) break;
            const snippet = text.slice(Math.max(0,m.index-70),m.index+170).trim();
            if (!legalClues.includes(snippet)) legalClues.push(snippet);
            const tail = text.slice(m.index+m[0].length,m.index+m[0].length+45);
            const num = tail.match(/^\s*(?:[:#.,-]\s*)?(?:under (?:company )?number\s*)?((?:[A-Z]{2}\s?\d{6}|\d{8}))\b/i);
            if (num) addNumber(num[1],'PageLegalText',null);
        }
        return {jobPostingCount:jobs.length, claims, companyNumbers:numbers, legalClues};
    }

    function careersRegisterCandidates(claims) {
        return claims.map(c => {
            const exact = normalizeCompany(c.name);
            // Do not widen to geography-stripped aliases, even for an exact name.
            const keys = new Set(legalIndex.get(legalKey(c.name)) || []);
            if (sponsorIndex.has(exact)) keys.add(exact);
            return {...c, matches:[...keys].map(key => {
                const e = sponsorIndex.get(key);
                const ratings = [...(e.routes.get('skilled worker') || [])];
                return {names:[...e.names], towns:[...e.towns], skilledWorkerRatings:ratings,
                    aRated:ratings.length === 1 && ratings[0] === 'Worker (A rating)',
                    ambiguous:keys.size > 1 || ratings.length > 1 || e.towns.size > 1};
            })};
        });
    }

    // A documented group relationship is a separate discovery lead, never an
    // exact hiring-entity match. Require a single structured hiring name to
    // agree with a reviewed brand/entity; do not infer relationships from ATS host,
    // publisher, loose aliases, a missing name, or conflicting postings.
    function careersRelatedEntityLeads(brand, data) {
        const entry = curatedIndex.get(normalizeCompany(brand));
        if (entry?.confidence !== 'documented' || data?.jobPostingCount !== 1) return [];
        const hiring = (data.claims || []).filter(c =>
            c.field === 'JobPosting.hiringOrganization.name' ||
            c.field === 'JobPosting.hiringOrganization.legalName');
        const keys = new Set(hiring.map(c => legalKey(c.name)).filter(Boolean));
        if (keys.size !== 1) return [];
        const named = [...keys][0];
        const allowed = new Set([entry.brand,...entry.entities].map(legalKey));
        if (!allowed.has(named)) return [];
        return careersRegisterCandidates(entry.entities.filter(n => legalKey(n) !== named)
            .map(name => ({name,field:'DocumentedBrandRelationship',jobTitle:null})))
            .map(c => ({...c,brand:entry.brand,claimedHiringOrganization:hiring[0].name,
                sources:[...entry.sources],reviewed:entry.reviewed,
                note:'Related entity only; not a match for the named hiring organization or proof of vacancy sponsorship.'}));
    }

    function permittedCareersUrl(value) {
        const u = publicUrl(value);
        if (!u || u.search || u.hash || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(u.hostname)) return null;
        const h = u.hostname;
        // Reject literal IPs, local/reserved names and LinkedIn. DNS rebinding
        // cannot be ruled out client-side; user must recognize the public host.
        if (!/[a-z]{2,}$/.test(h) || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example|onion|arpa)$/.test(h) ||
            /(?:^|\.)linkedin\.com$/.test(h)) return null;
        return u;
    }

    function fetchCareersPage(url) {
        return new Promise((resolve,reject) => {
            let req, finished = false, timer;
            const done = (error, body) => {
                if (finished) return;
                finished = true; clearTimeout(timer);
                error ? reject(Error(error)) : resolve(body);
            };
            timer = setTimeout(() => { done('Careers request timed out'); req?.abort(); }, 12000);
            try {
                req = GM_xmlhttpRequest({
                    method:'GET', url:url.href, anonymous:true, redirect:'error', timeout:12000,
                    headers:{Accept:'text/html, application/xhtml+xml'},
                    onprogress(r) {
                        if (r.loaded > 2_000_000) { done('Careers page exceeds size limit'); req?.abort(); }
                    },
                    onload(r) {
                        const final = publicUrl(r.finalUrl);
                        if (!final || final.href !== url.href) return done('Redirected or unverifiable final URL');
                        if (r.status !== 200) return done('Careers HTTP '+r.status);
                        if (!/^content-type:\s*(?:text\/html|application\/xhtml\+xml)\b/im.test(r.responseHeaders || '')) return done('Non-HTML response');
                        if (typeof r.responseText !== 'string' || r.responseText.length > 2_000_000) return done('Unsupported or oversized careers page');
                        done(null,r.responseText);
                    },
                    onerror:()=>done('Careers request blocked, redirected or unavailable'),
                    ontimeout:()=>done('Careers request timed out'),
                    onabort:()=>done('Careers request aborted')
                });
            } catch (e) { done(String(e.message || e)); }
        });
    }


    const IDENTITY_CACHE_KEY = 'uk_sponsor_identity_v1';
    const IDENTITY_TTL = 7 * 24 * 60 * 60 * 1000;
    const CH_ORIGIN = 'https://find-and-update.company-information.service.gov.uk';
    const companyNumber = n => typeof n === 'string' && /^(?:\d{8}|[A-Z]{2}\d{6})$/.test(n);
    function chUrl(number) {
        if (!companyNumber(number)) throw Error('Invalid UK company number');
        return CH_ORIGIN + '/company/' + number;
    }
    function chText(html) {
        return html.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
            .replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/gi,' ')
            .replace(/&amp;/gi,'&').replace(/&(?:apos|#39);/gi,"'").replace(/&quot;/gi,'"')
            .replace(/\s+/g,' ').trim();
    }
    // Require a single page heading, explicit company number, and the status
    // field. Unknown markup, blocks, and wrong numbers fail closed.
    function parseCompanyProfile(html, expectedNumber) {
        if (!companyNumber(expectedNumber) || typeof html !== 'string' || html.length > 2_000_000) throw Error('Invalid Companies House response');
        html = html.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
        const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map(m=>chText(m[1])).filter(Boolean);
        const text = chText(html);
        const numbers = [...new Set([...text.matchAll(/\bCompany number\s+([A-Z]{2}\d{6}|\d{8})\b/gi)].map(m=>m[1].toUpperCase()))];
        const states = [...new Set([...text.matchAll(/\bCompany status\s+(.{1,100}?)\s+Company type\b/gi)].map(m=>m[1].trim()))];
        if (headings.length !== 1 || headings[0].length > 250 || numbers.length !== 1 || numbers[0] !== expectedNumber || states.length !== 1) throw Error('Companies House page identity or markup could not be verified');
        return {number:expectedNumber, legalName:headings[0], companyStatus:states[0], sourceUrl:chUrl(expectedNumber)};
    }

    // Only explicit structured hiring-organization legal names with a linked
    // UK identifier qualify. Page publisher/footer numbers never qualify.
    function hiringIdentityLeads(data) {
        if (data.jobPostingCount !== 1) return [];
        const names = new Set(data.claims.filter(c=>c.field==='JobPosting.hiringOrganization.legalName').map(c=>legalKey(c.name)));
        if (names.size !== 1) return [];
        const leads = new Map();
        for (const n of data.companyNumbers) {
            if (n.field!=='JobPosting.hiringOrganization.identifier' || !companyNumber(n.number) || !names.has(legalKey(n.company))) continue;
            leads.set(n.number,{number:n.number,claimedLegalName:n.company});
        }
        // Conflicting numbers require review; do not pick a convenient one.
        return leads.size === 1 ? [...leads.values()] : [];
    }
    function profileCorroboration(lead, profile) {
        if (!profile || profile.number!==lead.number) return 'number-conflict';
        if (legalKey(profile.legalName)!==legalKey(lead.claimedLegalName)) return 'name-conflict';
        if (normalizeCompany(profile.companyStatus)!=='active') return 'not-active';
        return 'active-name-and-number-corroborated';
    }

    function validIdentityRecord(r, now=Date.now()) {
        return !!r && companyNumber(r.number) && typeof r.legalName==='string' && r.legalName.trim().length>0 && r.legalName.length<=250 &&
            typeof r.companyStatus==='string' && r.companyStatus.length<=100 && r.sourceUrl===chUrl(r.number) &&
            Number.isFinite(r.checkedAt) && r.checkedAt<=now && now-r.checkedAt<IDENTITY_TTL;
    }
    function cleanIdentityCache(raw, now=Date.now()) {
        const rows = Array.isArray(raw?.profiles) ? raw.profiles : [];
        const out = new Map(), conflicts = new Set();
        for (const r of rows.slice(0,2000)) {
            if (!validIdentityRecord(r,now) || conflicts.has(r.number)) continue;
            const prev = out.get(r.number);
            if (prev && (legalKey(prev.legalName)!==legalKey(r.legalName) || normalizeCompany(prev.companyStatus)!==normalizeCompany(r.companyStatus))) {
                out.delete(r.number); conflicts.add(r.number); continue;
            }
            if (!prev || r.checkedAt>prev.checkedAt) out.set(r.number,{number:r.number,legalName:r.legalName,companyStatus:r.companyStatus,sourceUrl:r.sourceUrl,checkedAt:r.checkedAt});
        }
        return out;
    }
    function readIdentityProfiles() {
        try { return cleanIdentityCache(GM_getValue(IDENTITY_CACHE_KEY,null)); }
        catch (_) { return new Map(); }
    }
    function saveIdentityProfile(record) {
        // Merge with latest persisted data; storage errors do not imply identity failure.
        try {
            const rows=readIdentityProfiles();
            if (!validIdentityRecord(record)) return false;
            rows.set(record.number,record);
            GM_setValue(IDENTITY_CACHE_KEY,{schemaVersion:1,profiles:[...rows.values()].sort((a,b)=>b.checkedAt-a.checkedAt).slice(0,1000)});
            return true;
        } catch (_) { return false; }
    }

    // Vacancy evidence is scoped to the exact job, LinkedIn slug and Apply URL.
    // Never use a group-wide brand mapping to assert a hiring entity.
    const JOB_IDENTITY_KEY='uk_sponsor_job_identity_v1';
    function identityJobKey(obs) {
        if (!/^\d+$/.test(obs?.jobIdHint||'') || obs.companyCandidates?.length!==1 || obs.applyCandidates?.length!==1) return null;
        if (obs.profileBinding?.state!=='dom-corroborated-profile' || obs.profileBinding.jobId!==obs.jobIdHint ||
            obs.applyBinding?.state!=='dom-corroborated-apply' || obs.applyBinding.jobId!==obs.jobIdHint ||
            obs.companyCandidates[0].domJobId!==obs.jobIdHint || obs.applyCandidates[0].domJobId!==obs.jobIdHint) return null;
        const c=obs.companyCandidates[0], a=obs.applyCandidates[0];
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(c.slug||'') || !normalizeCompany(c.name) || !permittedCareersUrl(a.url)) return null;
        return JSON.stringify(['dom-bound-v2',obs.jobIdHint,c.slug,displayIdentity(c.name),a.url]);
    }
    function readJobEvidence(key, now=Date.now()) {
        try {
            const rows=GM_getValue(JOB_IDENTITY_KEY,[]);
            if (!Array.isArray(rows) || !key) return null;
            const same=rows.filter(r=>r?.key===key && Number.isFinite(r.checkedAt) && r.checkedAt<=now && now-r.checkedAt<IDENTITY_TTL);
            if (same.length!==1) return null;
            const r=same[0];
            if (!companyNumber(r.number) || typeof r.claimedLegalName!=='string' || !r.claimedLegalName.trim() || r.claimedLegalName.length>250) return null;
            return r;
        } catch (_) { return null; }
    }
    function saveJobEvidence(key,lead,checkedAt) {
        if (!key) return false;
        try {
            let rows=GM_getValue(JOB_IDENTITY_KEY,[]);
            if (!Array.isArray(rows)) rows=[];
            const now=Date.now();
            rows=rows.filter(r=>r?.key!==key && Number.isFinite(r?.checkedAt) && r.checkedAt<=now && now-r.checkedAt<IDENTITY_TTL);
            rows.unshift({key,number:lead.number,claimedLegalName:lead.claimedLegalName,checkedAt});
            GM_setValue(JOB_IDENTITY_KEY,rows.slice(0,1000));
            return true;
        } catch (_) { return false; }
    }
    function removeJobEvidence(key) {
        try { const rows=GM_getValue(JOB_IDENTITY_KEY,[]); if (Array.isArray(rows)) GM_setValue(JOB_IDENTITY_KEY,rows.filter(r=>r?.key!==key)); } catch (_) {}
    }
    function currentIdentityResult(lead,profile,source,agency) {
        const state=profileCorroboration(lead,profile);
        const matches=state==='active-name-and-number-corroborated' ? careersRegisterCandidates([{name:profile.legalName,field:'CompaniesHouse.legalName'}])[0].matches : [];
        const uniqueA=matches.length===1 && matches[0].aRated && !matches[0].ambiguous;
        return {lead,profile,source,state,agency,registerLoaded:!!sponsorIndex.size,registerDate,matches,
            result: state!=='active-name-and-number-corroborated'?'identity-unresolved':agency?'agency-client-unconfirmed':!sponsorIndex.size?'register-unavailable':uniqueA?'corroborated-entity-a-rated-candidate':'corroborated-entity-register-review',
            note:'Companies House corroborates the registered entity, not ownership of the careers site, authenticity of the vacancy or the actual hiring entity. Register lacks company numbers; an exact name is still a candidate.'};
    }
    async function verifyHiringIdentity(data,obs,key) {
        const leads=hiringIdentityLeads(data);
        if (leads.length!==1) return {state:'insufficient-or-conflicting-structured-identity',note:'Requires one job posting with one explicit hiring legal name and linked UK company number. Footer numbers and brand names are leads only.'};
        const lead=leads[0];
        let profile=readIdentityProfiles().get(lead.number);
        let source='cached Companies House record', cacheSaved=null;
        if (!profile) {
            source='fresh Companies House record';
            try {
                const url=new URL(chUrl(lead.number));
                const html=await fetchCareersPage(url);
                profile={...parseCompanyProfile(html,lead.number),checkedAt:Date.now()};
                cacheSaved=saveIdentityProfile(profile);
            } catch(e) { return {state:'companies-house-unavailable',lead,error:String(e.message||e),sourceUrl:chUrl(lead.number)}; }
        }
        const result=currentIdentityResult(lead,profile,source,agencyName(obs.companyCandidates[0].name));
        result.profileCacheSaved=cacheSaved;
        if (result.state==='active-name-and-number-corroborated' && !result.agency) result.jobCacheSaved=saveJobEvidence(key,lead,Date.now());
        return result;
    }
    function cachedHiringIdentity(obs,key) {
        const r=readJobEvidence(key);
        if (!r) return null;
        const profile=readIdentityProfiles().get(r.number);
        if (!profile || profileCorroboration(r,profile)!=='active-name-and-number-corroborated' || agencyName(obs.companyCandidates[0].name)) return null;
        return currentIdentityResult({number:r.number,claimedLegalName:r.claimedLegalName},profile,'cached vacancy and Companies House evidence',false);
    }

    // Single structured UK legal-looking hiring name, without number evidence.
    // Name discovery is never vacancy identity.
    function discoveryHiringName(data) {
        if (data?.jobPostingCount!==1 || !Array.isArray(data.claims) ||
            !Array.isArray(data.companyNumbers) || data.companyNumbers.length) return null;
        const names=data.claims.filter(c=>c.field==='JobPosting.hiringOrganization.name' ||
            c.field==='JobPosting.hiringOrganization.legalName').map(c=>c.name);
        if (!names.length || names.some(n=>typeof n!=='string' || n.length>250 || !n.trim())) return null;
        const keys=new Set(names.map(legalKey));
        if (keys.size!==1 || !/\s(?:limited|llp|plc)$/.test([...keys][0])) return null;
        return names[0].trim();
    }
    function chSearchUrl(name) {
        if (typeof name!=='string' || name.length>250 || !name.trim()) throw Error('Invalid company search name');
        const url=new URL(CH_ORIGIN+'/search/companies');
        url.searchParams.set('q',name);
        return url;
    }
    // Parse inert anchors, exact legal-name text only. Search is not exhaustive.
    function parseCompanySearch(html,name) {
        if (typeof html!=='string' || html.length>2_000_000) throw Error('Invalid Companies House search response');
        const inert=html.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
        const matches=new Map();
        for (const m of inert.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
            const href=m[1].match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
            if (!href) continue;
            const target=(href[1]??href[2]).match(/^\/company\/(\d{8}|[A-Z]{2}\d{6})\/?$/);
            if (!target) continue;
            const legalName=chText(m[2]);
            if (!legalName || legalKey(legalName)!==legalKey(name)) continue;
            matches.set(target[1],{number:target[1],legalName,sourceUrl:chUrl(target[1])});
            if (matches.size>20) throw Error('Too many exact-name leads');
        }
        return [...matches.values()];
    }
    const DISCOVERY_CACHE_KEY='uk_sponsor_name_discovery_v1';
    const DISCOVERY_TTL=24*60*60*1000;
    function validDiscoveryRecord(r,name,now=Date.now()) {
        return !!r && typeof r.name==='string' && r.name.trim().length>0 && r.name.length<=250 &&
            legalKey(r.name)===legalKey(name) && companyNumber(r.number) && Number.isFinite(r.checkedAt) &&
            r.checkedAt<=now && now-r.checkedAt<DISCOVERY_TTL;
    }
    function readDiscovery(name,now=Date.now()) {
        try {
            const raw=GM_getValue(DISCOVERY_CACHE_KEY,[]);
            if (!Array.isArray(raw)) return null;
            const rows=raw.slice(0,1000).filter(r=>validDiscoveryRecord(r,name,now));
            if (rows.length!==1) return null;
            const r=rows[0], profile=readIdentityProfiles().get(r.number);
            if (profileCorroboration({number:r.number,claimedLegalName:name},profile)!=='active-name-and-number-corroborated') return null;
            return {record:r,profile};
        } catch (_) { return null; }
    }
    function saveDiscovery(name,number) {
        try {
            const now=Date.now(), raw=GM_getValue(DISCOVERY_CACHE_KEY,[]);
            const rows=(Array.isArray(raw)?raw:[]).slice(0,1000).filter(r=>
                validDiscoveryRecord(r,r?.name,now) && legalKey(r.name)!==legalKey(name));
            GM_setValue(DISCOVERY_CACHE_KEY,[{name,number,checkedAt:now},...rows].slice(0,1000));
            return true;
        } catch (_) { return false; }
    }
    function discoveryProfileResult(name,profile,source,searchUrl) {
        const nameAgrees=legalKey(profile.legalName)===legalKey(name);
        const active=normalizeCompany(profile.companyStatus)==='active';
        return {state:!nameAgrees?'name-conflict':!active?'not-active':'active-exact-name-record-found',
            searchUrl,claimedHiringName:name,profile,source,
            matches:nameAgrees&&active?careersRegisterCandidates([{name:profile.legalName,field:'NameDiscovery.CompaniesHouse.legalName'}])[0].matches:[],
            note:'Name-only candidate; search is not exhaustive. Does not verify site ownership, vacancy employer, or sponsorship. Never cached as vacancy identity or used to change badges.'};
    }
    async function discoverHiringCompany(name) {
        const url=chSearchUrl(name);
        const cached=readDiscovery(name);
        if (cached) return discoveryProfileResult(name,cached.profile,'cached name search and company record',url.href);
        const base={searchUrl:url.href,claimedHiringName:name,
            note:'Search is not exhaustive; missing or ambiguous leads are not negative sponsor results.'};
        try {
            const candidates=parseCompanySearch(await fetchCareersPage(url),name);
            if (candidates.length!==1) return {...base,state:candidates.length?'multiple-exact-name-leads':'no-exact-name-lead-or-unrecognized-markup',candidates};
            const lead=candidates[0];
            let profile=readIdentityProfiles().get(lead.number);
            let source='fresh search; cached Companies House record';
            if (!profile) {
                source='fresh search and Companies House record';
                profile={...parseCompanyProfile(await fetchCareersPage(new URL(chUrl(lead.number))),lead.number),checkedAt:Date.now()};
                saveIdentityProfile(profile);
            }
            const result=discoveryProfileResult(name,profile,source,url.href);
            result.searchCandidates=candidates;
            if (result.state==='active-exact-name-record-found') result.discoveryCacheSaved=saveDiscovery(name,lead.number);
            return result;
        } catch(e) { return {...base,state:'search-or-profile-unavailable',error:String(e.message||e)}; }
    }

    function clearIdentityCache() {
        if (!confirm('Clear locally stored Companies House and vacancy identity evidence? Sponsor register cache is unchanged.')) return;
        try {
            GM_setValue(IDENTITY_CACHE_KEY,{schemaVersion:1,profiles:[]});
            GM_setValue(JOB_IDENTITY_KEY,[]);
            GM_setValue(DISCOVERY_CACHE_KEY,[]);
            alert('Identity cache cleared.');
        } catch(e) { alert('Could not clear identity cache: '+String(e.message||e)); }
    }


    // Legal disclosures are leads about site operators, not hiring employers.
    function disclosureKind(label) {
        const s=normalizeCompany(label).replace(/[-_]+/g,' ');
        if (/\b(?:candidate|applicant|recruitment)\b.*\bprivacy\b|\bprivacy\b.*\b(?:candidate|applicant|recruitment)\b/.test(s)) return 'candidate-privacy';
        if (/\b(?:legal notice|legal information|company information|imprint|impressum|corporate information)\b/.test(s)) return 'legal';
        if (/\bprivacy\b/.test(s)) return 'privacy';
        if (/\b(?:terms of use|terms and conditions|terms of service)\b/.test(s)) return 'terms';
        return null;
    }
    function disclosureLinks(html, baseHref, application) {
        const base=permittedCareersUrl(baseHref);
        if (!base || application?.ats || typeof html!=='string' || html.length>2_000_000) return [];
        const priority={'candidate-privacy':0,legal:1,privacy:2,terms:3};
        const out=new Map();
        const inert=html.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
        for (const m of inert.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
            const href=m[1].match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/i);
            if (!href) continue;
            const raw=(href[1]??href[2]??href[3]).replace(/&amp;/gi,'&');
            const kind=disclosureKind(chText(m[2]));
            if (!kind || !raw || raw.startsWith('#')) continue;
            try {
                const u=new URL(raw,base.href);
                if (u.origin!==base.origin || u.search || u.hash || !permittedCareersUrl(u.href) || u.href===base.href ||
                    /\.(?:pdf|zip|docx?|png|jpg|svg)$/i.test(u.pathname) ||
                    /(?:^|\/)(?:apply|login|sign-in|logout|delete|unsubscribe|register|account|submit)(?:\/|$)/i.test(u.pathname)) continue;
                // Require a recognizable legal/disclosure path as well as a label.
                if (!/(?:privacy|legal|imprint|impressum|terms|corporate-information|company-information)/i.test(u.pathname)) continue;
                const prev=out.get(u.href);
                if (!prev || priority[kind]<priority[prev.kind]) out.set(u.href,{url:u.href,kind});
            } catch (_) {}
            if (out.size>=100) break;
        }
        return [...out.values()].sort((a,b)=>priority[a.kind]-priority[b.kind] || a.url.localeCompare(b.url)).slice(0,2);
    }
    function disclosureEvidence(data, sourceUrl, kind) {
        return {sourceUrl,kind,claims:data.claims.map(c=>({...c,field:'Disclosure.'+c.field})),
            companyNumbers:data.companyNumbers.map(n=>({...n,field:'Disclosure.'+n.field})),legalClues:data.legalClues};
    }
    function disclosureNumberLead(pages) {
        const numbers=new Map();
        for (const p of pages) for (const n of p.companyNumbers||[]) {
            if (!companyNumber(n.number)) continue;
            const records=numbers.get(n.number)||[];
            records.push({sourceUrl:p.sourceUrl,field:n.field,claimedName:n.company||null});
            numbers.set(n.number,records);
        }
        if (numbers.size!==1) return {state:numbers.size?'multiple-disclosed-numbers':'no-disclosed-number',numbers:[...numbers.keys()]};
        const [number,evidence]=[...numbers][0];
        const names=new Set(evidence.map(x=>x.claimedName).filter(Boolean).map(legalKey));
        if (names.size>1) return {state:'conflicting-disclosed-names',numbers:[number]};
        return {state:'single-disclosed-number',number,evidence};
    }
    function disclosureProfileResult(lead,profile,source,agency) {
        const claimed=lead.evidence.map(e=>e.claimedName).filter(Boolean);
        const conflict=lead.number!==profile.number || claimed.some(n=>legalKey(n)!==legalKey(profile.legalName));
        const active=normalizeCompany(profile.companyStatus)==='active';
        const matches=!conflict&&active?careersRegisterCandidates([{name:profile.legalName,field:'Disclosure.CompaniesHouse.legalName'}])[0].matches:[];
        return {state:conflict?'disclosure-identity-conflict':!active?'disclosed-company-not-active':'disclosed-company-record-found',
            source,lead,profile,matches,agency,registerDate,registerLoaded:!!sponsorIndex.size,
            result:'related-entity-lead-only',note:'A public company record does not verify control of this domain or identify the vacancy employer. No automatic brand mapping, sponsor confirmation or job cache.'};
    }
    async function investigateDisclosures(body,data,url,obs) {
        const links=disclosureLinks(body,url.href,obs.applyCandidates[0]);
        const pages=[disclosureEvidence(data,url.href,'careers')], errors=[];
        for (const link of links) {
            try {
                const html=await fetchCareersPage(new URL(link.url));
                pages.push(disclosureEvidence(careersClaims(html),link.url,link.kind));
            } catch(e) { errors.push({url:link.url,error:String(e.message||e)}); break; }
        }
        const lead=disclosureNumberLead(pages);
        const result={links,pages,errors,numberLead:lead,
            registerCandidates:careersRegisterCandidates(pages.flatMap(p=>p.claims.map(c=>({...c,sourceUrl:p.sourceUrl}))))};
        if (lead.state!=='single-disclosed-number' || errors.length) return result;
        let profile=readIdentityProfiles().get(lead.number);
        let source='cached Companies House record';
        if (!profile) {
            try {
                source='fresh Companies House record';
                const html=await fetchCareersPage(new URL(chUrl(lead.number)));
                profile={...parseCompanyProfile(html,lead.number),checkedAt:Date.now()};
                saveIdentityProfile(profile);
            } catch(e) { result.profileError=String(e.message||e); return result; }
        }
        result.identity=disclosureProfileResult(lead,profile,source,agencyName(obs.companyCandidates[0].name));
        return result;
    }

    let resolvingCareers = false;
    async function investigateSelectedCareers() {
        if (resolvingCareers) return;
        const obs = collectEvidence().selectedDetailObservation;
        if (obs.companyCandidates.length !== 1 || obs.applyCandidates.length !== 1 || !obs.jobIdHint) {
            alert('Cannot isolate one selected job, company and Apply URL. Open the vacancy and wait for its details; Easy Apply is not supported.');
            return;
        }
        if (obs.profileBinding.state==='conflict' || obs.applyBinding.state==='conflict') {
            alert('Selected job details conflict with the current listing. No request sent. Wait for LinkedIn to finish switching jobs.');
            return;
        }
        const company = obs.companyCandidates[0];
        const url = permittedCareersUrl(obs.applyCandidates[0].url);
        if (!url) { alert('Unsupported careers URL. No request sent.'); return; }
        const key=identityJobKey(obs);
        const cached=cachedHiringIdentity(obs,key);
        if (cached) {
            GM_setClipboard(JSON.stringify({scriptVersion:'2.0.0',selectedDetailObservation:obs,identity:cached},null,2),'text');
            alert('Cached identity evidence copied. No requests sent; sponsor register rechecked locally. Existing badges unchanged. Clear identity cache to force fresh evidence.');
            return;
        }
        if (!confirm('Inspect public careers page for '+company.name+' (job '+obs.jobIdHint+')?\n\n'+url.href+'\n\nConfirm this is the expected public careers site and job. Unbound observations are not cached by vacancy. Up to four anonymous GETs: careers, then either a Companies House name search and profile, or up to two explicitly linked same-origin legal disclosures and one Companies House profile. The public search sends only the structured company name to Companies House. No redirects, login or applications. Results are candidates, not confirmed employers.')) return;
        removeJobEvidence(key);
        resolvingCareers = true;
        const report = {scriptVersion:'2.0.0', observedAt:new Date().toISOString(), registerDate,
            registerLoaded:!!sponsorIndex.size, selectedDetailObservation:obs, sourceUrl:url.href,
            status:'unverified', note:'User-selected page; company/job binding and legal hiring entity are not independently confirmed. No badge changes.'};
        try {
            const body = await fetchCareersPage(url);
            const data = careersClaims(body);
            Object.assign(report,data,{registerCandidates:careersRegisterCandidates(data.claims),
                relatedEntityLeads:careersRelatedEntityLeads(company.name,data)});
            report.companiesHouseLinks = data.companyNumbers.map(n => ({...n,url:'https://find-and-update.company-information.service.gov.uk/company/'+n.number}));
            report.status = data.claims.length || data.legalClues.length ? 'evidence-found' : 'no-evidence';
            report.identity = await verifyHiringIdentity(data,obs,key);
            if (report.identity.state==='insufficient-or-conflicting-structured-identity') {
                const name=discoveryHiringName(data);
                if (name) report.nameDiscovery=await discoverHiringCompany(name);
                else {
                    report.disclosures=await investigateDisclosures(body,data,url,obs);
                    if (report.disclosures.pages.some(p=>p.claims.length || p.companyNumbers.length || p.legalClues.length)) report.status='evidence-found';
                }
            }
        } catch (e) { report.status='unavailable'; report.error=String(e.message || e); }
        finally { resolvingCareers = false; }
        GM_setClipboard(JSON.stringify(report,null,2),'text');
        const count = new Set([...(report.registerCandidates||[]),...(report.disclosures?.registerCandidates||[])]
            .flatMap(c=>c.matches.filter(m=>m.aRated).flatMap(m=>m.names))
            .concat((report.disclosures?.identity?.matches||[]).filter(m=>m.aRated).flatMap(m=>m.names))).size;
        const relatedCount = new Set((report.relatedEntityLeads||[])
            .flatMap(c=>c.matches.filter(m=>m.aRated && !m.ambiguous).flatMap(m=>m.names))).size;
        alert('Careers investigation: '+report.status+'\nA-rated name leads: '+count+' (not confirmed employers)\nDocumented A-rated related entities: '+relatedCount+' (not the named employer)\nIdentity check: '+(report.identity?.result || report.identity?.state || 'unavailable')+'\nName discovery: '+(report.nameDiscovery?.state || 'not needed')+'\nDisclosure check: '+(report.disclosures?.identity?.state || report.disclosures?.numberLead?.state || 'not needed')+'\n'+(report.error ? report.error+'\n' : '')+'Evidence JSON copied to clipboard. Existing badges unchanged.');
    }

    function extractCompany(card) {

        // Prefer visible company profile links.

        const link = [
            ...card.querySelectorAll(
                'a[href*="/company/"]'
            )
        ].find(a =>
            companyProfile(a.getAttribute('href')) && (a.innerText ||
                a.textContent ||
                '').trim()
        );

        if (link) {

            return {
                name: (
                    link.innerText ||
                    link.textContent
                ).trim(),

                anchor: link
            };
        }

        // LinkedIn's current card structure:
        // p[0] = Job title
        // p[1] = Company name
        // p[2] = Location

        const paragraphs =
            card.querySelectorAll('p');

        const companyParagraph = paragraphs[1];

        if (!companyParagraph) {
            return null;
        }

        const name = (
            companyParagraph.innerText ||
            companyParagraph.textContent ||
            ''
        ).trim();

        return name
            ? {
                name,
                anchor: companyParagraph
            }
            : null;
    }

    // ==========================================
    // PROCESS INDIVIDUAL JOB CARD
    // ==========================================

    const vacancySelector = '#job-details, .jobs-description__content .jobs-box__html-content, [data-testid="expandable-text-box"]';
    const vacancyNoteId = 'uk-sponsor-vacancy';

    function vacancyWording(text) {
        const mentions = [];
        const lines = text.replace(/\?/g, '?\n').split(/[\n.!;]+/).map(s => s.trim()).filter(Boolean);
        for (const [index, raw] of lines.entries()) {
            const line = raw.trim().replace(/\s+/g, ' ');
            const normalized = line.toLowerCase().replace(/[’‘]/g, "'");
            const workPermission = /\bright to work in (?:the )?(?:uk|united kingdom) without (?:the need for )?(?:visa )?sponsorship\b/.test(normalized);
            if (!workPermission && !/\b(?:(?:visa|immigration|skilled worker|work (?:permit|visa)) sponsorship|sponsor (?:a |your |work |skilled worker )?visas?)\b/.test(normalized)) continue;
            const adjacentCaveat = /^(?:but|however|unless|except|only|subject to|this (?:offer|benefit) (?:only|does not))\b/i.test(lines[index + 1] || '');
            const qualification = adjacentCaveat || /\b(if|except|unless|only|may|might|subject to|depending|case.by.case|other (?:roles|positions)|previously|formerly)\b/.test(normalized);
            let state = 'review';
            if (!qualification) {
                if (/^this (?:role|position) (?:does not (?:offer|provide)|is not eligible for) (?:uk )?visa sponsorship$/.test(normalized) ||
                    /^(?:applicants|candidates|you) must (?:already )?have (?:the )?right to work in (?:the )?(?:uk|united kingdom) without (?:the need for )?(?:visa )?sponsorship$/.test(normalized) ||
                    /^(?:(?:unfortunately|please note)[,:]? )?(?:we (?:cannot|can't|do not|don't|will not|won't|are (?:unable|not able) to) (?:offer|provide) (?:uk )?(?:visa|immigration|skilled worker) sponsorship|(?:uk )?(?:visa|immigration|skilled worker) sponsorship is (?:not available|unavailable|not (?:offered|provided))|no (?:uk )?visa sponsorship(?: available)?)(?: (?:for (?:this|the) (?:role|position)|at (?:this time|present)))?$/.test(normalized) ||
                    /^we (?:cannot|can't|do not|don't) sponsor (?:work |skilled worker )?visas?(?: for this (?:role|position))?$/.test(normalized)) state = 'refused';
                else if (/^(?:we (?:offer|provide|can (?:offer|provide)) (?:uk )?(?:visa|immigration|skilled worker) sponsorship|(?:uk )?(?:visa|immigration|skilled worker) sponsorship (?:is )?(?:available|provided|offered))(?: for this (?:role|position))?$/.test(normalized)) state = 'offered';
            }
            const evidence = adjacentCaveat ? line + '. ' + lines[index + 1] : line;
            mentions.push({state, line: evidence.slice(0, 300)});
        }
        if (!mentions.length) return {state:'none', quote:''};
        const states = new Set(mentions.map(m => m.state));
        return {state:states.size === 1 ? mentions[0].state : 'review',
            quote:mentions.map(m => m.line).slice(0, 3).join('\n')};
    }

    function visibleDescription() {
        const nodes = [...document.querySelectorAll(vacancySelector)].filter(node => {
            if (!node.getClientRects().length || node.closest(CONFIG.cardSelector)) return false;
            if (node.matches('#job-details, .jobs-description__content .jobs-box__html-content')) return true;
            const heading = node.parentElement?.previousElementSibling?.querySelector('h2');
            return heading?.textContent.trim().toLowerCase() === 'about the job';
        });
        const leaves = nodes.filter(node => !nodes.some(other => other !== node && node.contains(other)));
        return leaves.length === 1 ? leaves[0] : null;
    }

    function updateVacancyNote() {
        const description = visibleDescription();
        let note = document.getElementById(vacancyNoteId);
        if (!description) {
            note?.remove();
            return;
        }
        const {state, quote} = vacancyWording(description.innerText);
        const labels = {
            offered:'Vacancy says visa sponsorship is available',
            refused:'Vacancy says visa sponsorship is unavailable',
            review:'Visa sponsorship mentioned · check wording',
            none:'No explicit visa sponsorship wording detected'
        };
        if (!note) {
            note = document.createElement('div');
            note.id = vacancyNoteId;
            note.style.cssText = 'font-size:13px;font-weight:600;margin:6px 0';
        }
        if (note.textContent !== labels[state]) note.textContent = labels[state];
        if (note.title !== quote) note.title = quote;
        if (description.previousElementSibling !== note) description.before(note);
    }

    function observeVacancy() {
        let pending = false;
        const selector = vacancySelector + ', h2';
        function schedule() {
            if (pending) return;
            pending = true;
            setTimeout(() => { pending = false; updateVacancyNote(); }, CONFIG.scanDelay);
        }
        new MutationObserver(mutations => {
            if (pending) return;
            for (const m of mutations) {
                const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
                const changedContainer = m.type === 'attributes' && (m.oldValue === 'job-details' ||
                    m.oldValue === 'expandable-text-box' || target?.querySelector('#' + vacancyNoteId));
                if (changedContainer || target?.closest(selector) || [...m.addedNodes, ...m.removedNodes].some(n =>
                    n.nodeType === 1 && (n.matches(selector) || n.querySelector(selector)))) {
                    schedule();
                    break;
                }
            }
        }).observe(document.body, {subtree:true, childList:true, characterData:true, attributes:true, attributeOldValue:true,
            attributeFilter:['hidden','aria-hidden','class','style','id','data-testid']});
        window.addEventListener('popstate', schedule);
        updateVacancyNote();
    }

    function processCard(card) {

        const info = extractCompany(card);

        const existing = card.querySelector(
            '.' + BADGE
        );

        if (!info) {

            if (existing) {
                existing.remove();
            }

            return 'unknown';
        }

        // Avoid duplicate badges.
        // Recheck if LinkedIn recycles the card.

        if (
            existing &&
            existing.dataset.company === info.name &&
            existing.dataset.generation ===
                String(generation)
        ) {

            return existing.dataset.status;
        }

        if (existing) {
            existing.remove();
        }

        const result = getSponsorStatus(info.name);

        const badge = document.createElement('span');

        badge.className =
            BADGE +
            ' uk-sponsor-' +
            result.status;

        badge.textContent = result.label;

        badge.title = result.detail;

        badge.dataset.company = info.name;
        badge.dataset.status = result.status;
        badge.dataset.generation =
            String(generation);

        info.anchor.insertAdjacentElement(
            'afterend',
            badge
        );

        log(
            info.name,
            result
        );

        return result.status;
    }

    // ==========================================
    // PROCESS ALL LOADED JOB CARDS
    // ==========================================

    function processCards() {

        if (!sponsorIndex.size || loading) {
            return;
        }

        // LinkedIn sometimes uses nested elements
        // with the same componentkey.
        // Keep only the outermost job card.

        const cards = [
            ...document.querySelectorAll(
                CONFIG.cardSelector
            )
        ].filter(card =>
            !card.parentElement?.closest(
                CONFIG.cardSelector
            )
        );

        let verified = 0;
        let other = 0;
        let missing = 0;
        let unknown = 0;

        for (const card of cards) {

            const status = processCard(card);

            if (status === 'verified') {
                verified++;

            } else if (status === 'other') {
                other++;

            } else if (status === 'missing') {
                missing++;

            } else {
                unknown++;
            }
        }

        const statusText = [

            sponsorIndex.size.toLocaleString() +
                ' registered organisations',

            aliasIndex.size.toLocaleString() +
                ' searchable aliases',

            'Source: ' + source,

            '',

            cards.length + ' loaded job cards',

            '✓ ' + verified + ' exact A-rated names',

            '? ' + other + ' require review',

            '– ' + missing + ' unresolved names',

            unknown
                ? unknown + ' unreadable cards'
                : '',

            cards.length === 0
                ? 'No compatible job cards found.'
                : '',

            warning

        ].filter(
            line => line !== ''
        ).join('\n');

        setStatus(statusText);
    }

    // ==========================================
    // STATUS PANEL
    // ==========================================

    function setStatus(message) {

        const element = document.getElementById(
            'uk-sponsor-status'
        );

        if (
            element &&
            element.textContent !== message
        ) {

            element.textContent = message;
        }
    }

    function updateButton() {

        const button = document.getElementById(
            'uk-sponsor-refresh'
        );

        if (!button) return;

        button.disabled = loading;

        button.textContent = loading
            ? 'Loading...'
            : 'Refresh register';
    }

    function createPanel() {

        if (document.getElementById(PANEL)) {
            return;
        }

        const style = document.createElement('style');

        style.textContent = `

            .${BADGE} {
                display: table;
                max-width: 100%;
                box-sizing: border-box;
                padding: 3px 7px;
                margin: 4px 0;
                border-radius: 4px;
                font-size: 11px;
                font-weight: 700;
                line-height: 1.35;
                font-family: -apple-system,
                    BlinkMacSystemFont, sans-serif;
                cursor: help;
                white-space: normal;
                overflow-wrap: anywhere;
            }

            .uk-sponsor-verified {
                background: #d1fae5;
                color: #065f46;
                border: 1px solid #6ee7b7;
            }

            .uk-sponsor-other {
                background: #fef3c7;
                color: #92400e;
                border: 1px solid #fcd34d;
            }

            .uk-sponsor-missing {
                background: #f3f4f6;
                color: #4b5563;
                border: 1px solid #d1d5db;
            }

            #${PANEL} {
                position: fixed;
                bottom: 20px;
                right: 20px;
                z-index: 999999;
                background: white;
                color: #111827;
                border: 1px solid #d1d5db;
                border-radius: 10px;
                padding: 12px 15px;
                box-shadow: 0 4px 18px #0003;
                font-family: -apple-system,
                    BlinkMacSystemFont, sans-serif;
                font-size: 12px;
                line-height: 1.5;
                min-width: 210px;
                max-width: 320px;
            }

            #${PANEL} button {
                background: #0a66c2;
                color: white;
                border: 0;
                border-radius: 5px;
                padding: 6px 10px;
                cursor: pointer;
                font-weight: 600;
                margin-top: 8px;
            }

            #${PANEL} button:disabled {
                opacity: .5;
                cursor: wait;
            }

            #uk-sponsor-status {
                white-space: pre-line;
                overflow-wrap: anywhere;
                margin-top: 6px;
                color: #374151;
            }

            #uk-sponsor-version {
                font-size: 10px;
                color: #6b7280;
            }

        `;

        document.head.appendChild(style);

        const panel = document.createElement('div');

        panel.id = PANEL;

        panel.innerHTML = `

            <strong style="font-size:13px;">
                🇬🇧 UK Sponsor Checker
            </strong>

            <div id="uk-sponsor-version">
                v2.0.0
            </div>

            <div>
                Register: <span id="uk-sponsor-date">loading</span>
            </div>

            <div id="uk-sponsor-status" role="status">
                Initializing...
            </div>

            <button
                id="uk-sponsor-refresh"
                type="button"
            >
                Refresh register
            </button>

        `;

        document.body.appendChild(panel);

        panel.querySelector('button')
            .addEventListener(
                'click',
                () => loadRegister(true)
            );
    }

    // ==========================================
    // DYNAMIC LINKEDIN CONTENT
    // ==========================================

    function owned(node) {

        const element = node.nodeType === 1
            ? node
            : node.parentElement;

        return !!element?.closest(
            '#' + PANEL + ', .' + BADGE
        );
    }

    function relevant(mutation) {

        // Ignore modifications to our own UI.

        if (owned(mutation.target)) {
            return false;
        }

        if (
            mutation.type === 'characterData' ||
            mutation.type === 'attributes'
        ) {

            return (
                !!mutation.target.parentElement
                    ?.closest(CONFIG.cardSelector) ||

                !!mutation.target.closest
                    ?.(CONFIG.cardSelector)
            );
        }

        const nodes = [

            ...mutation.addedNodes,
            ...mutation.removedNodes

        ];

        // Ignore our own badge insertions.

        if (
            mutation.addedNodes.length &&
            !mutation.removedNodes.length &&
            [...mutation.addedNodes].every(owned)
        ) {

            return false;
        }

        // Detect updates inside existing cards.

        if (
            mutation.target.closest
                ?.(CONFIG.cardSelector)
        ) {

            return true;
        }

        // Detect newly loaded job cards.

        return nodes.some(node =>

            node.nodeType === 1 &&

            (
                node.matches(CONFIG.cardSelector) ||

                node.querySelector(CONFIG.cardSelector)
            )
        );
    }

    function startObserver() {

        const observer = new MutationObserver(
            mutations => {

                if (
                    !sponsorIndex.size ||
                    loading ||
                    timer !== null ||
                    !mutations.some(relevant)
                ) {

                    return;
                }

                timer = setTimeout(() => {

                    timer = null;

                    processCards();

                }, CONFIG.scanDelay);
            }
        );

        observer.observe(document.body, {

            childList: true,

            subtree: true,

            characterData: true,

            attributes: true,

            attributeFilter: [
                'componentkey',
                'role',
                'href'
            ]
        });

        log(
            'LinkedIn observer started.'
        );
    }

    // ==========================================
    // DEBUG UTILITIES
    // ==========================================

    function log(...args) {

        if (CONFIG.debug) {

            console.log(
                '[UK Sponsor Checker]',
                ...args
            );
        }
    }

    // ==========================================
    // INITIALIZATION
    // ==========================================

    function init() {

        createPanel();

        GM_registerMenuCommand('Copy loaded job evidence (JSON)', exportEvidence);
        GM_registerMenuCommand('Investigate selected careers page (JSON)', investigateSelectedCareers);
        GM_registerMenuCommand('Clear verified identity evidence cache', clearIdentityCache);

        startObserver();
        observeVacancy();

        loadRegister();

        log(
            'UK Sponsor Checker v2.0.0 initialized.'
        );
    }

    init();

})();
