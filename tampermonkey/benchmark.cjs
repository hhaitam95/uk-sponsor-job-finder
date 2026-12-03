// Run from the repository root: node tampermonkey/benchmark.cjs
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');

// Independently derive named-entity route truth from the pinned CSV, not from
// lookupSponsor() or the matching engine's indices. Do not treat unknown entities as negatives.
const norm = name => String(name || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g,' ').replace(/\s+ltd\.?$/,' limited');
function csvRecords(input) {
    const rows=[]; let fields=[], field='', quoted=false;
    for (let i=0;i<input.length;i++) {
        const c=input[i];
        if (c==='"') {
            if (quoted && input[i+1]==='"') {field+='"'; i++;}
            else quoted=!quoted;
        } else if (!quoted && c===',') {fields.push(field);field='';}
        else if (!quoted && (c==='\r'||c==='\n')) {
            if(c==='\r'&&input[i+1]==='\n')i++;
            fields.push(field); if(fields.some(x=>x.trim()))rows.push(fields);fields=[];field='';
        } else field+=c;
    }
    if(quoted)throw Error('Unclosed quote');
    fields.push(field);if(fields.some(x=>x.trim()))rows.push(fields);
    return rows;
}
function evaluate(engine,csv,review,observations) {
    const records=csvRecords(csv.replace(/^\uFEFF/,''));
    const header=records.shift().map(x=>x.trim());
    const ix=['Organisation Name','Town/City','Type & Rating','Route'].map(k=>header.indexOf(k));
    if(ix.some(i=>i<0))throw Error('Unexpected register header');
    const exact=new Map();
    const names=new Set(review.relationships.flatMap(r=>r.entities.map(norm)));
    for(const row of records) {
        const key=norm(row[ix[0]]);
        if(!names.has(key))continue;
        if(!exact.has(key))exact.set(key,[]);
        exact.get(key).push({name:row[ix[0]].trim(),town:row[ix[1]].trim(),rating:row[ix[2]].trim(),route:row[ix[3]].trim()});
    }
    const start=Date.now(); engine.installIndex(engine.buildIndex(csv),'benchmark');
    const buildMs=Date.now()-start;
    const unique=[...new Map(observations.map(r=>[r.jobId,r])).values()];
    const byName=[...new Map(unique.map(r=>[r.company,r])).values()];
    const labelKind=l=>l.includes('RECRUITMENT AGENCY')?'agency':l.includes('EXACT REGISTER NAME')?'exact-name':l.includes('RELATED ENTITY:')?'related':l.startsWith('LIKELY A-RATED')?'likely':l.startsWith('POSSIBLE A-RATED')?'possible':l.includes('UNRESOLVED')?'unresolved':'other-review';
    const scanStart=Date.now(); const classifications={};
    for(const r of byName){const kind=labelKind(engine.getSponsorStatus(r.company).label);classifications[kind]=(classifications[kind]||0)+1;}
    const lookupMs=Date.now()-scanStart;
    const results=review.relationships.map(r=>{
        const expected=r.entities.map(name=>{
            const rows=exact.get(norm(name))||[];
            const skilled=rows.filter(x=>x.route.toLowerCase()==='skilled worker');
            const ratings=[...new Set(skilled.map(x=>x.rating))];
            const towns=[...new Set(skilled.map(x=>x.town.toLowerCase()))];
            return {name,rows,eligible:ratings.length===1&&ratings[0]==='Worker (A rating)'&&towns.length<=1};
        });
        const prediction=engine.getSponsorStatus(r.brand);
        const predicted=new Set(prediction.candidates.filter(c=>c.skilledWorkerRatings.length===1&&c.skilledWorkerRatings[0]==='Worker (A rating)').flatMap(c=>c.names.map(norm)));
        const known=expected.filter(x=>x.eligible);
        const found=known.filter(x=>predicted.has(norm(x.name)));
        return {brand:r.brand,label:prediction.label,expected,knownA:known.map(x=>x.name),found:found.map(x=>x.name),
            missed:known.filter(x=>!predicted.has(norm(x.name))).map(x=>x.name),
            unadjudicatedCandidates:[...predicted].filter(n=>!expected.some(x=>norm(x.name)===n)),
            outcome:!known.length?'no-adjudicated-positive':found.length===known.length?'all-reviewed-positive-leads-found':found.length?'some-reviewed-positive-leads-found':'missed-reviewed-positive-leads'};
    });
    const positives=results.filter(r=>r.knownA.length);
    const foundBrands=positives.filter(r=>r.found.length).length;
    const knownEntities=positives.reduce((a,r)=>a+r.knownA.length,0);
    const foundEntities=positives.reduce((a,r)=>a+r.found.length,0);
    const agencyResults=review.agencies.map(r=>({brand:r.brand,label:engine.getSponsorStatus(r.brand).label})).map(r=>({...r,warning:r.label.includes('RECRUITMENT AGENCY')}));
    return {registerRows:records.length,uniqueJobIds:unique.length,distinctDisplayNames:byName.length,buildMs,lookupMs,classifications,
        pilot:{reviewedBrands:results.length,positiveBrands:positives.length,foundBrands,knownEntities,foundEntities,
        reviewedAgencyBrands:agencyResults.length,agencyWarnings:agencyResults.filter(r=>r.warning).length,
        precision:null,vacancyEmployerRecall:null,vacancySponsorshipAccuracy:null,results,agencyResults}};
}

const review=JSON.parse(fs.readFileSync(path.join(__dirname,'benchmark-reviewed-pilot.json'),'utf8'));
const csv=fs.readFileSync(path.join(__dirname,'..',review.registerFile),'utf8');
const source=fs.readFileSync(path.join(__dirname,'linkedin-sponsor-checker.user.js'),'utf8');
const end=/\binit\(\);\s*\}\)\(\);\s*$/;
assert.match(source,end);
const engine=vm.runInNewContext(source.replace(end,'return {buildIndex,installIndex,getSponsorStatus};\n})();'),{URL});
const observations=['live-benchmark-2026-12-03.json','live-benchmark-2026-12-03-batch2.json','live-profile-validation-2026-12-03.json'].flatMap(n=>JSON.parse(fs.readFileSync(path.join(__dirname,n),'utf8')).rows);
const report=evaluate(engine,csv,review,observations);
console.log(JSON.stringify(report,null,2));
