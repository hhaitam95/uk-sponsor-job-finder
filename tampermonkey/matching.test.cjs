// Run from the repository root: node --test tampermonkey/matching.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'linkedin-sponsor-checker.user.js'), 'utf8');
function engine() {
    const end = /\binit\(\);\s*\}\)\(\);\s*$/;
    assert.match(source, end);
    return vm.runInNewContext(source.replace(end, 'return {vacancyWording, officialCsvDate, buildIndex, installIndex, getSponsorStatus, companyProfile, applicationEvidence, cardJobId, collectEvidence, careersClaims, careersRegisterCandidates, permittedCareersUrl, parseCompanyProfile, hiringIdentityLeads, profileCorroboration, cleanIdentityCache, currentIdentityResult, disclosureKind, disclosureLinks, disclosureEvidence, disclosureNumberLead, disclosureProfileResult, detailComponentJobId, selectedJobHint, selectedProfileBinding, selectedApplyBinding, identityJobKey, careersRelatedEntityLeads, discoveryHiringName, chSearchUrl, parseCompanySearch, validDiscoveryRecord, discoveryProfileResult};\n})();'), { URL });
}
test('real register: documented brands, agency and uncertain identities', () => {
    const e = engine();
    const csv = fs.readFileSync(path.join(__dirname, '..', 'SP_-_Worker_and_Temporary_Worker_Web_Register_-_2026-12-02.csv'), 'utf8');
    e.installIndex(e.buildIndex(csv), 'test');
    for (const [name, label] of [["Iru","RELATED ENTITY"],["JAGGAER","RELATED ENTITY"],["Omnea","RELATED ENTITY"],["Bluebeam","NO REGISTER MATCH"],["EVEREC","RECRUITMENT AGENCY"],["Coinbase","RELATED ENTITY"],["PTC","RELATED ENTITY"],["Medidata Solutions","RELATED ENTITY"],["SS&C Technologies","POSSIBLE A-RATED"],["Omnea Limited","EXACT REGISTER NAME"]]) {
        assert.ok(e.getSponsorStatus(name).label.includes(label), name + ': ' + e.getSponsorStatus(name).label);
    }
});
test('route isolation, name collision and absent documented entity', () => {
    const e = engine();
    const csv = [
        'Organisation Name,Town/City,County,Type & Rating,Route',
        'Example Ltd,London,,Worker (B rating),Skilled Worker',
        'Example Ltd,London,,Worker (A rating),Global Business Mobility: Senior or Specialist Worker',
        'Example Two Limited,London,,Temporary Worker (A rating),Creative Worker',
        'Example AB Ltd,London,,Worker (A rating),Skilled Worker',
        'Example A B Ltd,London,,Worker (B rating),Skilled Worker'
    ].join('\n');
    e.installIndex(e.buildIndex(csv), 'test');
    for (const [name, label] of [
        ['Example Ltd', 'NOT A-RATED'],
        ['Example Two Limited', 'OTHER ROUTE ONLY'],
        ['Example AB Ltd', 'EXACT REGISTER NAME'],
        ['Example A B Ltd', 'NOT A-RATED'],
        ['Examp', 'UNRESOLVED'],
        ['Iru', 'NO REGISTER MATCH']
    ]) assert.ok(e.getSponsorStatus(name).label.includes(label), name + ': ' + e.getSponsorStatus(name).label);
});


test('v1.4.0 documented aliases, legal spelling, collisions and route isolation', () => {
    const e = engine();
    const csv = "Organisation Name,Town/City,County,Type & Rating,Route\nExample Ltd,London,,Worker (B rating),Skilled Worker\nExample Ltd,London,,Worker (A rating),Global Business Mobility: Senior or Specialist Worker\nExample Two Limited,London,,Temporary Worker (A rating),Creative Worker\nExample AB Ltd,London,,Worker (A rating),Skilled Worker\nExample A B Ltd,London,,Worker (B rating),Skilled Worker\nConflict Ltd,London,,Worker (A rating),Skilled Worker\nConflict Ltd,Leeds,,Worker (B rating),Skilled Worker\nMDSOL Europe Ltd,London,,Worker (A rating),Skilled Worker\nExample UK Ltd,London,,Worker (A rating),Skilled Worker\nKandji UK Limited,London,,Worker (A rating),Skilled Worker";
    e.installIndex(e.buildIndex(csv), 'test');
    for (const [name, label] of [["Example Ltd","NOT A-RATED"],["Example Two Limited","OTHER ROUTE ONLY"],["Example AB Ltd","EXACT REGISTER NAME"],["Example A B Ltd","NOT A-RATED"],["Examp","UNRESOLVED"],["Conflict Ltd","CONFLICTING"],["Medidata Solutions","RELATED ENTITY"],["Medidata Solutions Ltd","UNRESOLVED"],["Example LLP","POSSIBLE A-RATED"],["Iru UK Ltd","UNRESOLVED"],["Iru","RELATED ENTITY"]]) {
        assert.ok(e.getSponsorStatus(name).label.includes(label), name + ': ' + e.getSponsorStatus(name).label);
    }
});

test('evidence-backed sample relationships still resolve on the pinned register', () => {
    const e = engine();
    const sample = require('./accuracy-sample.json');
    const csv = fs.readFileSync(path.join(__dirname, '..', sample.registerFile), 'utf8');
    e.installIndex(e.buildIndex(csv), 'test');
    for (const row of sample.rows.filter(r => r.review)) {
        assert.ok(e.getSponsorStatus(row.company).label.includes('RELATED ENTITY'), row.company);
    }
});


test('v1.4.1 HiBob redirect, canonical profile, ATS and URL safeguards', () => {
    const e = engine();
    const target = 'https://hibob-fa0ad69d0cb34a.careers.hibob.com/jobs/4c632b4d-d0c5-4794-913a-ab898560c0bd';
    const p = e.companyProfile('https://www.linkedin.com/company/hibob/life/?trk=foo');
    assert.equal(p.slug, 'hibob');
    assert.equal(p.url, 'https://www.linkedin.com/company/hibob/');
    assert.equal(e.companyProfile('https://linkedin.com.evil.example/company/hibob/'), null);
    const a = e.applicationEvidence('https://www.linkedin.com/safety/go/?url=' + encodeURIComponent(target + '?tracking=secret') + '&mt=secret');
    assert.equal(a.host, 'hibob-fa0ad69d0cb34a.careers.hibob.com');
    assert.equal(a.url, target);
    assert.equal(a.ats, null);
    for (const [url, ats, account] of [
        ['https://boards.greenhouse.io/acme/jobs/5','greenhouse','acme'],
        ['https://jobs.lever.co/acme/abc','lever','acme'],
        ['https://jobs.ashbyhq.com/acme/abc','ashby','acme'],
        ['https://acme.wd3.myworkdayjobs.com/en-US/jobs/123','workday','acme'],
        ['https://apply.workable.com/acme/j/123','workable','acme'],
        ['https://jobs.smartrecruiters.com/acme/123','smartrecruiters','acme'],
        ['https://jobs.lever.co.evil.example/acme',null,null],
        ['https://boards.greenhouse.io/embed/job_app','greenhouse',null]
    ]) {
        const got = e.applicationEvidence(url);
        assert.equal(got.ats, ats);
        assert.equal(got.account, account);
    }
    for (const url of [null, '', 'javascript:alert(1)', 'http://acme.com', 'https://user:pass@acme.com',
        'https://www.linkedin.com/safety/go/?url=https%3A%2F%2Fexample.com&url=https%3A%2F%2Fevil.com',
        'https://www.linkedin.com/safety/go/?url=%2Fjobs%2Fview%2F123']) {
        assert.equal(e.applicationEvidence(url), null);
    }
    const card = (key, links) => ({getAttribute: () => key, querySelectorAll: () => links.map(href => ({getAttribute: () => href}))});
    assert.equal(e.cardJobId(card('job-card-component-ref-123',['/jobs/view/example-123/'])), '123');
    assert.equal(e.cardJobId(card('job-card-component-ref-123',['/jobs/view/456/'])), null);
});

test('v1.4.1 HiBob is a documented affiliate, not a confirmed vacancy employer', () => {
    const e = engine();
    const header = 'Organisation Name,Town/City,County,Type & Rating,Route\n';
    e.installIndex(e.buildIndex(header + 'Hi Bob (UK) Limited,London,,Worker (A rating),Skilled Worker'), 'test');
    const result = e.getSponsorStatus('HiBob');
    assert.equal(result.status, 'other');
    assert.match(result.label, /RELATED ENTITY/);
    assert.doesNotMatch(e.getSponsorStatus('HiBob Consulting Ltd').label, /RELATED ENTITY/);
    e.installIndex(e.buildIndex(header + 'Hi Bob (UK) Limited,London,,Worker (A rating),Global Business Mobility: Senior or Specialist Worker'), 'test');
    assert.doesNotMatch(e.getSponsorStatus('HiBob').label, /RELATED ENTITY/);
});

test('v1.4.2 universal structured careers claims and conservative register matching', () => {
    const e = engine();
    const html = '<script type="application/ld+json">'+JSON.stringify({"@graph":[
        {"@type":"JobPosting","title":"Support Engineer","hiringOrganization":{"@id":"#employer"},"publisher":{"name":"Do Not Match Ltd"}},
        {"@id":"#employer","@type":"Organization","name":"Example Brand","legalName":"Example UK Limited","identifier":{"propertyID":"Companies House number","value":"01234567"}},
        {"@type":"Organization","name":"ATS Publisher Ltd","identifier":{"propertyID":"VAT number","value":"12345678"}}
    ]})+'</script><footer>Registered in England and Wales. Company number: 87654321</footer>';
    const claims = e.careersClaims(html);
    assert.equal(claims.jobPostingCount,1);
    assert.ok(claims.claims.some(c=>c.name==='Example UK Limited' && c.field==='JobPosting.hiringOrganization.legalName'));
    assert.ok(!claims.claims.some(c=>c.name==='Do Not Match Ltd'));
    assert.ok(claims.claims.some(c=>c.name==='ATS Publisher Ltd' && c.field==='PageOrganization.name'));
    assert.ok(claims.companyNumbers.some(n=>n.number==='01234567' && n.company==='Example UK Limited'));
    assert.ok(claims.companyNumbers.some(n=>n.number==='87654321' && n.company===null));
    assert.ok(!claims.companyNumbers.some(n=>n.number==='12345678'));
    const csv = 'Organisation Name,Town/City,County,Type & Rating,Route\nExample UK Ltd,London,,Worker (A rating),Skilled Worker\nExample Brand Ltd,London,,Worker (A rating),Skilled Worker\nATS Publisher Ltd,London,,Worker (A rating),Global Business Mobility: Senior or Specialist Worker';
    e.installIndex(e.buildIndex(csv),'test');
    const found = e.careersRegisterCandidates(claims.claims);
    assert.equal(found.find(c=>c.name==='Example Brand').matches.length,0);
    assert.equal(found.find(c=>c.name==='Example UK Limited').matches[0].aRated,true);
    assert.equal(found.find(c=>c.name==='ATS Publisher Ltd').matches[0].aRated,false);
    assert.doesNotMatch(e.getSponsorStatus('Example Brand').label,/EXACT REGISTER NAME|RELATED ENTITY/);
});
test('v1.4.2 missing, malformed, conflicting and oversized careers evidence', () => {
    const e=engine();
    assert.equal(e.careersClaims('<script>alert(1)</script><script type="application/ld+json">{bad}</script>').claims.length,0);
    assert.equal(e.careersClaims('<script type="application/json">{"@type":"JobPosting","hiringOrganization":{"name":"Fake Ltd"}}</script>').claims.length,0);
    assert.throws(()=>e.careersClaims('x'.repeat(2_000_001)),/oversized/);
    const html = '<script type="application/ld+json">'+JSON.stringify({"@graph":[
        {"@type":"JobPosting","hiringOrganization":{"@id":"#x"}},
        {"@type":"Organization","@id":"#x","name":"One Ltd"},
        {"@type":"Organization","@id":"#x","name":"Two Ltd"}
    ]})+'</script>';
    assert.ok(!e.careersClaims(html).claims.some(c=>c.field.startsWith('JobPosting')));
    const csv='Organisation Name,Town/City,County,Type & Rating,Route\nConflict Ltd,London,,Worker (A rating),Skilled Worker\nConflict Ltd,Leeds,,Worker (B rating),Skilled Worker';
    e.installIndex(e.buildIndex(csv),'test');
    const match=e.careersRegisterCandidates([{name:'Conflict Limited',field:'test'}])[0].matches[0];
    assert.equal(match.aRated,false);
    assert.equal(match.ambiguous,true);
});
test('v1.4.2 rejects non-public or unsanitized careers destinations', () => {
    const e=engine();
    for (const url of ['https://127.0.0.1/','https://[::1]/','https://localhost/','https://foo.internal/','https://www.linkedin.com/jobs/','https://acme.com/job?token=1','https://user:pass@acme.com/','http://acme.com/']) assert.equal(e.permittedCareersUrl(url),null,url);
    assert.equal(e.permittedCareersUrl('https://jobs.acme.com/123').hostname,'jobs.acme.com');
});

test('v1.4.3 Companies House profile identity and status fail closed', () => {
    const e=engine();
    const html='<h1>EXAMPLE UK LIMITED</h1><p>Company number <strong>01234567</strong></p><dl><dt>Company status</dt><dd>Active</dd><dt>Company type</dt><dd>Private limited Company</dd></dl>';
    const p=e.parseCompanyProfile(html,'01234567');
    assert.equal(p.legalName,'EXAMPLE UK LIMITED');
    assert.equal(p.companyStatus,'Active');
    assert.equal(e.profileCorroboration({number:'01234567',claimedLegalName:'Example UK Ltd'},p),'active-name-and-number-corroborated');
    assert.equal(e.profileCorroboration({number:'01234567',claimedLegalName:'Different Ltd'},p),'name-conflict');
    assert.equal(e.profileCorroboration({number:'01234567',claimedLegalName:'Example UK Ltd'},{...p,companyStatus:'Dissolved'}),'not-active');
    assert.throws(()=>e.parseCompanyProfile(html,'87654321'),/could not be verified/);
    assert.throws(()=>e.parseCompanyProfile('<h1>Access denied</h1>','01234567'),/could not be verified/);
    assert.throws(()=>e.parseCompanyProfile(html+'<h1>Another name</h1>','01234567'),/could not be verified/);
});
test('v1.4.3 explicit structured hiring identity only, conflicts abstain', () => {
    const e=engine();
    const data={jobPostingCount:1,claims:[{name:'Example UK Limited',field:'JobPosting.hiringOrganization.legalName'}],
        companyNumbers:[{number:'01234567',field:'JobPosting.hiringOrganization.identifier',company:'Example UK Limited'},
            {number:'87654321',field:'PageLegalText',company:null}]};
    assert.equal(e.hiringIdentityLeads(data)[0].number,'01234567');
    assert.equal(e.hiringIdentityLeads({...data,jobPostingCount:2}).length,0);
    assert.equal(e.hiringIdentityLeads({...data,claims:[]}).length,0);
    assert.equal(e.hiringIdentityLeads({...data,companyNumbers:[data.companyNumbers[1]]}).length,0);
    assert.equal(e.hiringIdentityLeads({...data,companyNumbers:[...data.companyNumbers,{...data.companyNumbers[0],number:'87654321'}]}).length,0);
    assert.equal(e.hiringIdentityLeads({...data,claims:[...data.claims,{name:'Other Ltd',field:data.claims[0].field}]}).length,0);
});
test('v1.4.3 cache expiry, provenance, conflicts and live register recheck', () => {
    const e=engine(), now=Date.now();
    const p={number:'01234567',legalName:'Example UK Limited',companyStatus:'Active',sourceUrl:'https://find-and-update.company-information.service.gov.uk/company/01234567',checkedAt:now};
    assert.equal(e.cleanIdentityCache({profiles:[p]},now).size,1);
    assert.equal(e.cleanIdentityCache({profiles:[{...p,checkedAt:now-8*86400000}]},now).size,0);
    assert.equal(e.cleanIdentityCache({profiles:[{...p,checkedAt:now+1}]},now).size,0);
    assert.equal(e.cleanIdentityCache({profiles:[{...p,sourceUrl:'https://evil.example/'}]},now).size,0);
    assert.equal(e.cleanIdentityCache({profiles:[p,{...p,legalName:'Other Ltd'}]},now).size,0);
    const lead={number:p.number,claimedLegalName:'Example UK Ltd'};
    const header='Organisation Name,Town/City,County,Type & Rating,Route\n';
    e.installIndex(e.buildIndex(header+'Example UK Ltd,London,,Worker (A rating),Skilled Worker'),'test');
    assert.equal(e.currentIdentityResult(lead,p,'cache',false).result,'corroborated-entity-a-rated-candidate');
    assert.equal(e.currentIdentityResult(lead,p,'cache',true).result,'agency-client-unconfirmed');
    e.installIndex(e.buildIndex(header+'Example UK Ltd,London,,Worker (B rating),Skilled Worker'),'test');
    assert.equal(e.currentIdentityResult(lead,p,'cache',false).result,'corroborated-entity-register-review');
    e.installIndex(e.buildIndex(header+'Other Ltd,London,,Worker (A rating),Skilled Worker'),'test');
    assert.equal(e.currentIdentityResult(lead,p,'cache',false).matches.length,0);
});

test('v1.4.4 same-origin legal discovery, ATS exclusion and bounded link count', () => {
    const e=engine();
    const html='<a href="/terms">Terms of use</a><a href="/privacy">Privacy policy</a><a href="/legal">Legal notice</a><a href="/candidate-privacy">Candidate privacy notice</a><a href="https://evil.example/legal">Legal notice</a><a href="/logout">Privacy</a><a href="/legal?secret=x">Legal notice</a><a href="/legal.pdf">Legal notice</a><!-- <a href="/hidden-privacy">Candidate privacy</a> --><script>var a="<a href=/script-privacy>Candidate privacy</a>"</script>';
    const links=e.disclosureLinks(html,'https://careers.acme.com/jobs/123',{ats:null});
    assert.equal(links.length,2);
    assert.equal(links[0].url,'https://careers.acme.com/candidate-privacy');
    assert.equal(links[1].url,'https://careers.acme.com/legal');
    assert.equal(e.disclosureLinks(html,'https://jobs.lever.co/acme/123',{ats:'lever'}).length,0);
    assert.equal(e.disclosureLinks('<a href="https://acme.com/privacy">Privacy</a>','https://careers.acme.com/job',{ats:null}).length,0);
});
test('v1.4.4 disclosure provenance and multiple numbers remain unresolved', () => {
    const e=engine();
    const data=e.careersClaims('<footer>Company number: 01234567</footer>');
    const p=e.disclosureEvidence(data,'https://acme.com/legal','legal');
    assert.equal(p.companyNumbers[0].field,'Disclosure.PageLegalText');
    assert.equal(e.disclosureNumberLead([p]).number,'01234567');
    assert.equal(e.disclosureNumberLead([p,p]).state,'single-disclosed-number');
    const q={...p,companyNumbers:[{number:'87654321',field:'Disclosure.PageLegalText',company:null}]};
    assert.equal(e.disclosureNumberLead([p,q]).state,'multiple-disclosed-numbers');
    assert.equal(e.disclosureNumberLead([]).state,'no-disclosed-number');
    const r={...p,companyNumbers:[{number:'01234567',field:'Disclosure.PageOrganization.identifier',company:'One Ltd'},{number:'01234567',field:'Disclosure.PageOrganization.identifier',company:'Two Ltd'}]};
    assert.equal(e.disclosureNumberLead([r]).state,'conflicting-disclosed-names');
});
test('v1.4.4 disclosed company register match never upgrades employer', () => {
    const e=engine();
    const header='Organisation Name,Town/City,County,Type & Rating,Route\n';
    e.installIndex(e.buildIndex(header+'Example UK Ltd,London,,Worker (A rating),Skilled Worker'),'test');
    const before=e.getSponsorStatus('Example Brand').label;
    const profile={number:'01234567',legalName:'Example UK Limited',companyStatus:'Active'};
    const lead={number:'01234567',evidence:[{sourceUrl:'https://example.com/privacy',claimedName:null}]};
    const result=e.disclosureProfileResult(lead,profile,'fresh',false);
    assert.equal(result.matches[0].aRated,true);
    assert.equal(result.result,'related-entity-lead-only');
    assert.equal(e.disclosureProfileResult({...lead,evidence:[{claimedName:'Other Ltd'}]},profile,'fresh',false).matches.length,0);
    assert.equal(e.disclosureProfileResult(lead,{...profile,number:'87654321'},'fresh',false).matches.length,0);
    assert.equal(e.disclosureProfileResult(lead,{...profile,companyStatus:'Dissolved'},'fresh',false).matches.length,0);
    assert.equal(e.disclosureProfileResult(lead,profile,'fresh',true).agency,true);
    assert.equal(e.getSponsorStatus('Example Brand').label,before);
});


test('v1.4.5 selected company profile must agree with URL, explicit DOM ID and exact card name', () => {
    const e=engine(), id='4497682108';
    const row={jobId:id,company:'Hanson Lee',linkedinProfile:null,profileAmbiguous:false};
    const c={name:'Hanson Lee',slug:'hanson-lee-ltd',domJobId:id};
    const bind=(rows=[row],hint=id,cs=[c])=>e.selectedProfileBinding(rows,hint,cs);
    assert.equal(e.detailComponentJobId('auto-binding-ba6a4432-59ad-424d-8c9d-c98b8bceef12-'+id),id);
    assert.equal(e.detailComponentJobId('unknown-'+id),null);
    assert.equal(bind().state,'dom-corroborated-profile');
    assert.equal(bind([row],'999').state,'conflict');
    assert.equal(bind([row],id,[{...c,domJobId:null}]).state,'unbound');
    assert.equal(bind([{...row,company:'Hanson Lee Ltd'}]).state,'conflict');
    assert.equal(bind([row,row]).state,'unbound');
    assert.equal(bind([row],id,[c,c]).state,'unbound');
    assert.equal(bind([{...row,profileAmbiguous:true}]).state,'conflict');
    assert.equal(bind([{...row,linkedinProfile:{slug:'other'}}]).state,'conflict');
    assert.equal(bind([{...row,company:' hanson  lee '}]).state,'dom-corroborated-profile');
    assert.equal(bind([row],null).state,'unbound');
    assert.equal(e.selectedJobHint('https://www.linkedin.com/jobs/search/?currentJobId='+id),id);
    assert.equal(e.selectedJobHint('https://www.linkedin.com/jobs/view/job-'+id+'/'),id);
    assert.equal(e.selectedJobHint('https://www.linkedin.com/jobs/view/999/?currentJobId='+id),null);
    assert.equal(e.selectedJobHint('https://www.linkedin.com/jobs/search/?currentJobId='+id+'&currentJobId=999'),null);
    assert.equal(e.selectedJobHint('https://linkedin.com.evil.example/jobs/view/'+id),null);
});
test('v1.4.5 unbound Apply observations cannot read or write vacancy cache', () => {
    const e=engine(), id='123';
    const profile={state:'dom-corroborated-profile',jobId:id};
    const c={name:'Example',slug:'example',domJobId:id};
    const a={url:'https://careers.example.com/jobs/123',domJobId:id};
    const obs={jobIdHint:id,companyCandidates:[c],applyCandidates:[a],profileBinding:profile,applyBinding:e.selectedApplyBinding(profile,[a])};
    assert.equal(obs.applyBinding.state,'dom-corroborated-apply');
    assert.match(e.identityJobKey(obs),/dom-bound-v2/);
    assert.equal(e.selectedApplyBinding(profile,[{...a,domJobId:null}]).state,'unbound');
    assert.equal(e.selectedApplyBinding(profile,[{...a,domJobId:'456'}]).state,'conflict');
    assert.equal(e.selectedApplyBinding(profile,[a,a]).state,'unbound');
    assert.equal(e.identityJobKey({...obs,applyBinding:{state:'unbound'}}),null);
    assert.equal(e.identityJobKey({...obs,applyCandidates:[{...a,domJobId:null}]}),null);
    assert.equal(e.identityJobKey({...obs,profileBinding:undefined}),null);
});


test('v1.4.6 reviewed recruitment brands preserve register candidates and avoid substring expansion', () => {
    const e=engine();
    const csv=['Organisation Name,Town/City,County,Type & Rating,Route','Oho Group Limited,London,,Worker (A rating),Skilled Worker','Oho Group Consulting Limited,London,,Worker (A rating),Skilled Worker'].join('\n');
    e.installIndex(e.buildIndex(csv),'test');
    for (const [name,source] of [["Oho Group","https://www.oho.co.uk/about-us/"],["Intec Select","https://select.group/intec-select/"],["Mondrian Alpha","https://www.mondrian-alpha.com/privacy"],["Next Ventures","https://next-ventures.com/about-us/"],["Arcus Search","https://arcussearch.com/about/"],["Tempest Vane Partners","https://www.tempestvanepartners.com/home"]]) {
        const result=e.getSponsorStatus(name);
        assert.match(result.label,/ · RECRUITMENT AGENCY · CHECK CLIENT$/);
        assert.ok(result.detail.includes(source));
    }
    assert.ok(e.getSponsorStatus('Oho Group').candidates.some(c=>c.skilledWorkerRatings.includes('Worker (A rating)')));
    assert.match(e.getSponsorStatus('Oho Group Consulting Limited').label,/EXACT REGISTER NAME/);
    for(const name of ['Arcus','Tempest Vane','DNS Info Ltd','Next Ventures Software','Intec Selective']) assert.doesNotMatch(e.getSponsorStatus(name).label,/RECRUITMENT AGENCY/);
});


test('v1.4.7 LSEG related license does not become an exact hiring entity match', () => {
    const e=engine();
    const header='Organisation Name,Town/City,County,Type & Rating,Route\n';
    const parent='London Stock Exchange Group plc,London,London,Worker (A rating),Skilled Worker';
    const data={jobPostingCount:1,claims:[{name:'London Stock Exchange Plc',field:'JobPosting.hiringOrganization.name',jobTitle:'Technical Account Manager (Analyst)'}]};
    e.installIndex(e.buildIndex(header+parent),'test');
    assert.equal(e.careersRegisterCandidates(data.claims)[0].matches.length,0);
    const leads=e.careersRelatedEntityLeads('LSEG',data);
    assert.equal(leads.length,1);
    assert.equal(leads[0].name,'London Stock Exchange Group plc');
    assert.equal(leads[0].matches[0].aRated,true);
    assert.equal(leads[0].claimedHiringOrganization,'London Stock Exchange Plc');
    assert.match(e.getSponsorStatus('LSEG').label,/RELATED ENTITY/);
    assert.equal(e.careersRelatedEntityLeads('LSEG',{...data,jobPostingCount:2}).length,0);
    assert.equal(e.careersRelatedEntityLeads('LSEG',{...data,claims:[...data.claims,{name:'Other Ltd',field:'JobPosting.hiringOrganization.legalName'}]}).length,0);
    assert.equal(e.careersRelatedEntityLeads('LSEG',{...data,claims:[{name:'Other Ltd',field:'JobPosting.hiringOrganization.name'}]}).length,0);
    assert.equal(e.careersRelatedEntityLeads('LSEG',{...data,claims:[{name:'London Stock Exchange Plc',field:'PageOrganization.name'}]}).length,0);
    assert.equal(e.careersRelatedEntityLeads('Other',data).length,0);
    assert.equal(e.careersRelatedEntityLeads('Clay',{...data,claims:[{name:'Clay',field:'JobPosting.hiringOrganization.name'}]}).length,0);
    e.installIndex(e.buildIndex(header+parent.replace('A rating','B rating')),'test');
    assert.equal(e.careersRelatedEntityLeads('LSEG',data)[0].matches[0].aRated,false);
    e.installIndex(e.buildIndex(header+parent+'\nLondon Stock Exchange Group plc,London,London,Worker (B rating),Skilled Worker'),'test');
    assert.equal(e.careersRelatedEntityLeads('LSEG',data)[0].matches[0].aRated,false);
});


test('v1.4.8 name-only discovery stays separate from vacancy identity', () => {
    const e=engine(); const eq=assert.equal;

    const data={jobPostingCount:1,claims:[{field:'JobPosting.hiringOrganization.name',name:'London Stock Exchange Plc'}],companyNumbers:[]};
    eq(e.discoveryHiringName(data),'London Stock Exchange Plc');
    eq(e.discoveryHiringName({...data,jobPostingCount:2}),null);
    eq(e.discoveryHiringName({...data,companyNumbers:[{number:'02075721'}]}),null);
    eq(e.discoveryHiringName({...data,claims:[...data.claims,{field:'JobPosting.hiringOrganization.legalName',name:'London Stock Exchange Group Plc'}]}),null);
    eq(e.discoveryHiringName({...data,claims:[{field:'PageOrganization.name',name:'London Stock Exchange Plc'}]}),null);
    eq(e.discoveryHiringName({...data,claims:[{field:'JobPosting.hiringOrganization.name',name:'LSEG'}]}),null);
    const fixture='<ul id="results"><li><a href="/company/02075721">LONDON STOCK EXCHANGE PLC</a></li><li><a href="/company/05369106">LONDON STOCK EXCHANGE GROUP PLC</a></li></ul>';
    eq(e.parseCompanySearch(fixture,'London Stock Exchange Plc').length,1);
    eq(e.parseCompanySearch(fixture,'London Stock Exchange Plc')[0].number,'02075721');
    eq(e.parseCompanySearch(fixture+'<a href="/company/12345678">London Stock Exchange Plc</a>','London Stock Exchange Plc').length,2);
    eq(e.parseCompanySearch('<a href="https://evil.example/company/02075721">London Stock Exchange Plc</a>','London Stock Exchange Plc').length,0);
    eq(e.parseCompanySearch('<script>'+fixture+'</script>','London Stock Exchange Plc').length,0);
    eq(e.parseCompanySearch(fixture+fixture,'London Stock Exchange Plc').length,1);
    eq(e.validDiscoveryRecord({name:'London Stock Exchange Plc',number:'02075721',checkedAt:100},'London Stock Exchange Plc',100),true);
    eq(e.validDiscoveryRecord({name:'London Stock Exchange Plc',number:'02075721',checkedAt:100},'London Stock Exchange Plc',86400100),false);
    eq(e.validDiscoveryRecord({name:'London Stock Exchange Plc',number:'02075721',checkedAt:101},'London Stock Exchange Plc',100),false);
    const profile=e.parseCompanyProfile('<h1>LONDON STOCK EXCHANGE PLC</h1><p>Company number 02075721</p><p>Company status Active</p><p>Company type Public limited company</p>','02075721');
    e.installIndex(e.buildIndex('Organisation Name,Town/City,County,Type & Rating,Route\nLondon Stock Exchange Group plc,London,London,Worker (A rating),Skilled Worker'),'test');
    const res=e.discoveryProfileResult('London Stock Exchange Plc',profile,'fixture','fixture');
    eq(res.state,'active-exact-name-record-found');
    eq(res.matches.length,0);
    eq(e.discoveryProfileResult('London Stock Exchange Group Plc',profile,'fixture','fixture').state,'name-conflict');
    eq(e.discoveryProfileResult('London Stock Exchange Plc',{...profile,companyStatus:'Dissolved'},'fixture','fixture').state,'not-active');

    const url=e.chSearchUrl('Example & Sons Limited');
    eq(url.origin,'https://find-and-update.company-information.service.gov.uk');
    eq(url.pathname,'/search/companies');
    eq(url.searchParams.get('q'),'Example & Sons Limited');
});


test('v1.4.9 normalized discovery is one-way, bounded and never legal identity', () => {
    const e=engine();
    const header='Organisation Name,Town/City,County,Type & Rating,Route\n';
    const row=(name,rating='Worker (A rating)',route='Skilled Worker')=>[name,'London','',rating,route].join(',');
    const csv=header+[
        row('Clear Score Technology Limited'), row('Clear Score Services Limited','Worker (B rating)'),
        row('Formula One Management Limited'),row('Formula 1 Events Ltd','Worker (B rating)'),
        row('The Boston Consulting Group UK LLP'),row('Boston Limited'),
        row('Northern Light Technologies Ltd'),row('Northern Lights Ltd'),
        row('Atlas Limited'),row('Atlas Research UK Ltd'),
        row('Lloyds Bank plc'),row('Bank of Scotland plc','Worker (B rating)'),
        row('Opto Talent Ltd'),row('Nova Space Technologies Ltd','Worker (A rating)','Global Business Mobility: Senior or Specialist Worker')
    ].join('\n');
    e.installIndex(e.buildIndex(csv),'test');
    const names=n=>e.getSponsorStatus(n).candidates.flatMap(c=>c.names);
    for(const [brand,expected] of [
        ['ClearScore','Clear Score Technology Limited'],
        ['Formula 1','Formula One Management Limited'],
        ['Boston Consulting Group (BCG)','The Boston Consulting Group UK LLP'],
        ['NorthernLight','Northern Light Technologies Ltd']
    ]) {
        const r=e.getSponsorStatus(brand);
        assert.ok(names(brand).includes(expected),brand);
        assert.match(r.label,/POSSIBLE A-RATED/,brand);
        assert.equal(r.status,'other');
        assert.ok(r.candidates.find(c=>c.names.includes(expected)).reasons.some(x=>x.includes('Normalized name prefix')));
    }
    assert.ok(!names('Boston Consulting Group (BCG)').includes('Boston Limited'));
    assert.ok(!names('Boston Consulting Group (XYZ)').includes('The Boston Consulting Group UK LLP'));
    assert.ok(!names('NorthernLight').includes('Northern Lights Ltd'));
    assert.ok(!names('Atlas Research').includes('Atlas Limited'));
    assert.ok(!names('ClearScore Limited').includes('Clear Score Technology Limited'));
    assert.ok(names('ClearScore').includes('Clear Score Services Limited'));
    assert.ok(names('Formula 1').includes('Formula 1 Events Ltd'));
    assert.match(e.getSponsorStatus('Lloyds Banking Group').label,/RELATED ENTITY/);
    assert.match(e.getSponsorStatus('Opto Talent').label,/RECRUITMENT AGENCY/);
    assert.doesNotMatch(e.getSponsorStatus('Opto Talent Solutions').label,/RECRUITMENT AGENCY/);
    assert.doesNotMatch(e.getSponsorStatus('NovaSpace').label,/POSSIBLE A-RATED|LIKELY A-RATED|EXACT REGISTER NAME/);
    assert.match(e.getSponsorStatus('Clear Score Technology Limited').label,/EXACT REGISTER NAME/);
    e.installIndex(e.buildIndex(header+row('Clear Score Technology Limited','Worker (B rating)')),'test');
    assert.doesNotMatch(e.getSponsorStatus('ClearScore').label,/POSSIBLE A-RATED|LIKELY A-RATED|EXACT REGISTER NAME/);
});


test('v1.4.10 sponsor result survives recruitment warnings for every register outcome', () => {
    const e=engine();
    const header='Organisation Name,Town/City,County,Type & Rating,Route\n';
    const row=(name,rating='Worker (A rating)',route='Skilled Worker')=>[name,'London','',rating,route].join(',');
    const csv=header+[
        row('La Fosse Associates Ltd'),row('Oho Group Limited'),
        row('Intec Select'),row('Next Ventures','Worker (B rating)'),
        row('Arcus Search','Worker (A rating)','Global Business Mobility: Senior or Specialist Worker'),
        row('Tempest Vane Partners'),row('Tempest Vane Partners','Worker (B rating)'),
        row('Hanson Lee Consulting Ltd'),row('Hanson Lee Services Ltd'),
        row('Ordinary Company Ltd')
    ].join('\n');
    e.installIndex(e.buildIndex(csv),'test');
    for(const [name,expected] of [
        ['La Fosse','A-RATED RELATED ENTITY: La Fosse Associates Ltd'],
        ['La Fosse Associates Ltd','EXACT REGISTER NAME'],
        ['Oho Group','LIKELY A-RATED'],
        ['Intec Select','EXACT REGISTER NAME'],
        ['Next Ventures','NOT A-RATED'],
        ['Arcus Search','OTHER ROUTE ONLY'],
        ['Tempest Vane Partners','CONFLICTING SKILLED WORKER RATINGS'],
        ['Hanson Lee','POSSIBLE A-RATED'],
        ['Opto Talent','UNRESOLVED']
    ]) {
        const r=e.getSponsorStatus(name);
        assert.ok(r.label.includes(expected),name+': '+r.label);
        assert.match(r.label,/ · RECRUITMENT AGENCY · CHECK CLIENT$/);
        assert.match(r.detail,/internal hire or a client placement/);
    }
    assert.equal(e.getSponsorStatus('Ordinary Company Ltd').label,'✓ A-RATED · EXACT REGISTER NAME');
    assert.doesNotMatch(e.getSponsorStatus('La Fosse Consulting').label,/RECRUITMENT AGENCY/);
    e.installIndex(e.buildIndex(header+row('La Fosse Associates Ltd','Worker (B rating)')),'test');
    const changed=e.getSponsorStatus('La Fosse');
    assert.match(changed.label,/NO A-RATED SKILLED WORKER/);
    assert.match(changed.label,/RECRUITMENT AGENCY/);
});

test('candidate badges count only entities with an unambiguous A rating', () => {
    const e = engine();
    const rows = [
        'Organisation Name,Town/City,County,Type & Rating,Route',
        'Kandji UK Limited,London,,Worker (A rating),Skilled Worker',
        'Kandji UK Limited,Leeds,,Worker (B rating),Skilled Worker'
    ];
    e.installIndex(e.buildIndex(rows.join('\n')), 'test');
    for (const brand of ['Iru', 'Kandji']) {
        assert.match(e.getSponsorStatus(brand).label, /CONFLICTING SKILLED WORKER RATINGS/);
    }
    rows.push('Kandji Services Ltd,London,,Worker (A rating),Skilled Worker');
    e.installIndex(e.buildIndex(rows.join('\n')), 'test');
    const mixed = e.getSponsorStatus('Kandji');
    assert.equal(mixed.label, 'POSSIBLE A-RATED: Kandji Services Ltd');
    assert.equal(mixed.candidates.length, 2);
});

test('vacancy statements distinguish direct, qualified, mixed and unrelated wording', () => {
    const e = engine();
    for (const [text, state] of [
        ['We offer visa sponsorship for this role.', 'offered'],
        ['Unfortunately, we cannot provide visa sponsorship.', 'refused'],
        ['You must have the right to work in the UK without sponsorship.', 'refused'],
        ['Visa sponsorship may be available.', 'review'],
        ['Visa sponsorship available?', 'review'],
        ['Visa sponsorship is available. Only for exceptional candidates.', 'review'],
        ['This role does not offer visa sponsorship.', 'refused'],
        ['Visa sponsorship is available only for transfers.', 'review'],
        ['We offer visa sponsorship. Visa sponsorship is not available for this position.', 'review'],
        ['We cannot guarantee visa sponsorship.', 'review'],
        ['We sell event sponsorship packages. UK right to work required.', 'none']
    ]) assert.equal(e.vacancyWording(text).state, state, text);
});

test('official register attachment dates require the government asset origin and a dated CSV', () => {
    const e = engine();
    const url = 'https://assets.publishing.service.gov.uk/media/abc/Worker_Register_2026-12-04.csv';
    assert.equal(e.officialCsvDate(url), '2026-12-04');
    for (const other of [url.replace('gov.uk', 'gov.uk.example.com'), url.replace('https:', 'http:'),
        url.replace('.csv', '.pdf'), url.replace('2026-12-04', 'latest')]) assert.equal(e.officialCsvDate(other), null);
});
