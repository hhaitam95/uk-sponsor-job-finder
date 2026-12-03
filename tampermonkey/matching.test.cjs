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
    return vm.runInNewContext(source.replace(end, 'return {buildIndex, installIndex, getSponsorStatus};\n})();'));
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
