
// ==UserScript==
// @name         UK Skilled Worker Sponsor Checker
// @namespace    https://github.com/hhaitam95/uk-sponsor-job-finder
// @version      1.4.1
// @description  Checks LinkedIn jobs against the UK Skilled Worker sponsor register.
// @author       Haitam
// @match        https://www.linkedin.com/jobs/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ==========================================
    // CONFIGURATION
    // ==========================================

    const CONFIG = {
        csvUrl: 'https://raw.githubusercontent.com/hhaitam95/uk-sponsor-job-finder/refs/heads/main/SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv',

        registerDate: '2026-12-02',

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
    let resultCache = new Map();

    let loading = false;
    let generation = 0;
    let timer = null;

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

        if (!exact.size) {
            throw new Error(
                'No usable organisations found in CSV.'
            );
        }

        return {
            exact,
            aliases,
            legal,
            prefixes
        };
    }

    // ==========================================
    // SPONSOR LOOKUP
    // ==========================================


    // Evidence is shipped with the userscript: no external lookup per card.
    // Documented brand relationships do NOT identify the vacancy's legal employer.
    const COMPANY_ALIASES = [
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
        "confidence": "candidate",
        "note": "Register-name lead only; agency.",
        "sources": [],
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

    function agencyName(name) {
        const base = alias(name);
        return AGENCIES.has(base) ||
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
                    if (registeredBase.startsWith(base + ' ') ||
                        base.startsWith(registeredBase + ' ') && registeredBase.length >= 4) {
                        add(key, 'Whole-word name overlap');
                        break;
                    }
                }
            }
        }

        const records = [...candidates].map(([key, reasons]) => ({
            key, entry: sponsorIndex.get(key), reasons: [...reasons]
        })).sort((a,b) => Number(isARated(b.entry)) - Number(isARated(a.entry)) ||
            a.key.localeCompare(b.key));
        const rated = records.filter(r => isARated(r.entry));
        const related = rated.filter(r => r.reasons.includes('Documented brand relationship') && r.entry.routes.get('skilled worker')?.size === 1);
        const details = [
            'LinkedIn company: ' + name,
            'Register snapshot: ' + CONFIG.registerDate,
            'Scope: full UK register; Skilled Worker / Worker (A rating).',
            ...records.slice(0,20).map(r => describeEntry(r.entry) + ' [' + r.reasons.join('; ') + ']'),
            records.length > 20 ? (records.length - 20) + ' additional candidates not shown' : '',
            curated ? 'Alias evidence reviewed ' + curated.reviewed + ': ' + curated.note : '',
            ...(curated?.sources || []),
            'Register name/brand relationship is not proof of legal hiring entity or sponsorship for this vacancy.'
        ].filter(Boolean);
        const result = (status,label,extra='') => ({
            status,label,detail:[...details,extra].filter(Boolean).join('\n'),
            candidates: records.map(r => ({
                names: [...r.entry.names], towns: [...r.entry.towns],
                skilledWorkerRatings: [...(r.entry.routes.get('skilled worker') || [])],
                reasons: r.reasons
            }))
        });

        if (agency) return result('other','RECRUITMENT AGENCY · CHECK CLIENT',
            'Known recruitment brand; even its own licence would not prove its client can sponsor.');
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
                rated[0].entry.routes.get('skilled worker')?.size === 1 &&
                (!/\s(?:ltd|limited|llp|plc|inc|llc|incorporated)$/.test(words(name)) ||
                    legalKey(name) === legalKey(rated[0].key));
            return result('other',(uniqueStrong ? 'LIKELY A-RATED: ' : 'POSSIBLE A-RATED: ') +
                (rated.length === 1 ? [...rated[0].entry.names].join(' / ') : rated.length + ' candidates'),
                'Name similarity only; independently verify the legal entity.');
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

    function fetchRegisterCsv(url) {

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
                                ' from GitHub'
                            )
                        );

                        return;
                    }

                    const csv =
                        response.responseText || '';

                    if (!csv.trim()) {

                        reject(
                            new Error(
                                'GitHub returned an empty file.'
                            )
                        );

                        return;
                    }

                    resolve(csv);
                },

                onerror() {

                    reject(
                        new Error(
                            'GitHub request failed. Check Tampermonkey permissions.'
                        )
                    );
                },

                ontimeout() {

                    reject(
                        new Error(
                            'GitHub request timed out after 30 seconds.'
                        )
                    );
                },

                onabort() {

                    reject(
                        new Error(
                            'GitHub request was aborted.'
                        )
                    );
                }
            });
        });
    }

    // ==========================================
    // TAMPERMONKEY CACHE
    // ==========================================

    function readCache() {

        try {

            const cached = GM_getValue(
                CONFIG.cacheKey,
                null
            );

            return cached &&
                cached.url === CONFIG.csvUrl &&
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

    function saveCache(csv) {

        try {

            GM_setValue(
                CONFIG.cacheKey,
                {
                    url: CONFIG.csvUrl,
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

        try {

            if (
                !force &&
                cached &&
                Date.now() - cached.timestamp <
                    CONFIG.cacheDuration
            ) {

                try {

                    installIndex(
                        buildIndex(cached.csv),
                        'cached'
                    );

                } catch (error) {

                    console.warn(
                        '[UK Sponsor Checker] Invalid cache:',
                        error
                    );
                }
            }

            if (force || !sponsorIndex.size) {

                setStatus(
                    'Downloading sponsor register from GitHub...'
                );

                const csv = await fetchRegisterCsv(
                    CONFIG.csvUrl
                );

                setStatus(
                    'Building company index...'
                );

                const data = buildIndex(csv);

                installIndex(
                    data,
                    'downloaded'
                );

                saveCache(csv);
            }

        } catch (error) {

            console.error(
                '[UK Sponsor Checker]',
                error
            );

            warning =
                ' · Refresh failed: ' +
                error.message;

            // Fall back to an older cached register.

            if (!sponsorIndex.size && cached) {

                try {

                    installIndex(
                        buildIndex(cached.csv),
                        'older cache'
                    );

                } catch (_) {

                    // Cache is invalid.
                }
            }

            if (!sponsorIndex.size) {

                setStatus(
                    'Error: ' + error.message
                );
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

    // User-triggered export of loaded job cards only. Selected detail evidence
    // stays separate: LinkedIn can temporarily show a previous job during navigation.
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
                profileAmbiguous: profiles.length > 1,
                observedLabel: sponsorIndex.size ? getSponsorStatus(info.name).label : null
            });
        }
        const outsideCards = a => !a.closest(CONFIG.cardSelector);
        const companyCandidates = [...new Map([...root.querySelectorAll('a[aria-label^="Company,"]')]
            .filter(outsideCards).map(a => {
                const profile = companyProfile(a.getAttribute('href'));
                const name = a.getAttribute('aria-label').replace(/^Company,\s*/, '').replace(/\.$/, '').trim();
                return profile && name ? {name, ...profile} : null;
            }).filter(Boolean).map(p => [p.slug + '|' + p.name, p])).values()];
        const applyCandidates = [...new Map([...root.querySelectorAll('a[aria-label="Apply on company website"]')]
            .filter(outsideCards).map(a => applicationEvidence(a.getAttribute('href')))
            .filter(Boolean).map(a => [a.url, a])).values()];
        const u = publicUrl(pageUrl);
        const hint = u && linkedinHost(u) ? u.searchParams.get('currentJobId') || u.pathname.match(/^\/jobs\/view\/(\d+)\/?$/)?.[1] : null;
        return {
            schemaVersion: 1,
            scriptVersion: '1.4.1',
            capturedAt: new Date().toISOString(),
            registerDate: CONFIG.registerDate,
            registerLoaded: !!sponsorIndex.size,
            rows,
            selectedDetailObservation: {
                jobIdHint: /^\d+$/.test(hint || '') ? hint : null,
                companyCandidates,
                applyCandidates,
                binding: 'unverified; do not merge with card or use as sponsor proof without review'
            }
        };
    }

    function exportEvidence() {
        GM_setClipboard(JSON.stringify(collectEvidence(), null, 2), 'text');
    }

    function extractCompany(card) {

        // Prefer visible company profile links.

        const link = [
            ...card.querySelectorAll(
                'a[href*="/company/"]'
            )
        ].find(a =>
            (a.innerText ||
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
                v1.4.1
            </div>

            <div>
                Register: ${CONFIG.registerDate}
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

        startObserver();

        loadRegister();

        log(
            'UK Sponsor Checker v1.4.1 initialized.'
        );
    }

    init();

})();
