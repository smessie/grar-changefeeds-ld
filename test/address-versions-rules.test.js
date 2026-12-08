import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyEvent, kindOf, versionPuri, basePuri, REPORT, isCorrection, effectiveVersieId, CATEGORIES,
} from '../src/address-versions/rules.js';
import { eventToRdf } from '../src/event-rdf.js';
import { readEvent } from '../src/address-versions/event-fields.js';
import { PREFIXES as P } from '../src/address-versions/member.js';
import { ADRES_SCHEMA } from '../src/simulate.js';

const history = JSON.parse(
  readFileSync(new URL('../fixtures/staging-adres-200357-history.json', import.meta.url), 'utf8'),
);

let seq = 0;
// attrs: [naam, oudeWaarde, nieuweWaarde, foutieveWaarde?]. correction: extra data fields of a
// correction event (invloedOpHuidigeToestand, correctieCategorie, corrigeert, ...). A null versieId is left out.
function ev(id, kind, objectId, versieId, attrs = [], extra = {}, correction = {}) {
  return {
    id: String(id),
    type: `basisregisters.address.${kind}.v1`,
    time: `2024-01-01T00:00:0${seq++ % 10}+01:00`,
    basisregisterseventtype: `Test_${kind}`,
    subject: `https://data.vlaanderen.be/id/adres/${objectId}`,
    dataschema: ADRES_SCHEMA,
    data: {
      objectId,
      naamruimte: 'https://data.vlaanderen.be/id/adres',
      ...(versieId === null ? {} : { versieId }),
      attributen: attrs.map(([naam, oudeWaarde, nieuweWaarde, foutieveWaarde]) => ({
        naam,
        oudeWaarde,
        nieuweWaarde,
        ...(foutieveWaarde === undefined ? {} : { foutieveWaarde }),
      })),
      ...correction,
    },
    ...extra,
  };
}

const fieldsOf = async (json) => {
  const r = readEvent(await eventToRdf(json));
  assert.equal(r.ok, true, r.detail);
  return r.fields;
};
const apply = async (prev, json, opts) => applyEvent(prev, await fieldsOf(json), opts);

const XSD_STRING = P.xsd + 'string';
const XSD_BOOLEAN = P.xsd + 'boolean';
const HUISNUMMER = P.adres + 'huisnummer';
const BUSNUMMER = P.adres + 'Adresvoorstelling.busnummer';
const POSITIE = P.adres + 'positie';
const STATUS = P.adres + 'Adres.status';
const GML = (x) =>
  `<gml:Point srsName="http://www.opengis.net/def/crs/EPSG/0/31370" xmlns:gml="http://www.opengis.net/gml/3.2"><gml:pos>${x} 1</gml:pos></gml:Point>`;
const punt = (x) => ({ '@type': 'Punt', gml: GML(x) });

// Objects of (subject, predicate) in the state, as their values.
const objects = (state, subject, predicate) =>
  state.quads.filter((q) => q.subject.value === subject && q.predicate.value === predicate).map((q) => q.object);
const onAddress = (state, objectId, predicate) => objects(state, basePuri(objectId), predicate);
const onPos = (state, predicate) => objects(state, 'pos', predicate);
const gmlsOf = (state) =>
  onPos(state, P.locn + 'geometry')
    .map((g) => objects(state, g.value, P.geo + 'asGML')[0].value)
    .sort();

test('kindOf and puri helpers', () => {
  assert.equal(kindOf('basisregisters.address.update.v1'), 'update');
  assert.equal(kindOf('basisregisters.streetname.update.v1'), null);
  assert.equal(kindOf(undefined), null);
  assert.equal(basePuri('1'), 'https://data.vlaanderen.be/id/adres/1');
  assert.equal(versionPuri('1', 'v'), 'https://data.vlaanderen.be/id/adres/1/v');
  assert.equal(Object.isFrozen(REPORT), true);
  assert.equal(REPORT.noPayloadContext, 'no-payload-context');
  assert.equal(REPORT.duplicateAttribute, 'duplicate-attribute');
  assert.equal(REPORT.stateRepaired, 'state-repaired');
});

test('create from the real 200357 history', async () => {
  const { state, member, reports } = await apply(null, history[0]);
  const [h] = onAddress(state, '200357', HUISNUMMER);
  assert.equal(h.value, '9');
  assert.equal(h.datatype.value, XSD_STRING);
  assert.deepEqual(
    onAddress(state, '200357', STATUS).map((o) => o.value),
    ['https://data.vlaanderen.be/id/concept/adresstatus/inGebruik'],
  );
  assert.equal(gmlsOf(state).length, 2);
  assert.deepEqual(onAddress(state, '200357', POSITIE).map((o) => o.value), ['pos']);
  for (const g of onPos(state, P.locn + 'geometry')) {
    assert.match(g.value, /^g\d+$/);
    assert.equal(objects(state, g.value, P.rdf + 'type')[0].value, P.sf + 'Point');
  }
  assert.equal(member.puri, 'https://data.vlaanderen.be/id/adres/200357/2023-11-01T16:49:45+01:00');
  assert.deepEqual(member.quads, state.quads);
  assert.deepEqual(reports, []);
});

test('replaying the whole 200357 history gives no reports', async () => {
  let state = null;
  assert.equal(history.length, 31);
  for (const e of history) {
    const r = await apply(state, e);
    assert.equal(r.reports.length, 0, `event ${e.id}: ${JSON.stringify(r.reports)}`);
    state = r.state;
  }
  assert.equal(state.versieId, '2026-12-01T09:57:13+01:00');
});

test('equal states have equal quad arrays, whatever the order of attributes', async () => {
  const a = await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['positie.geometrie', null, [punt(2), punt(1)]]]));
  const b = await apply(null, ev(2, 'create', '5', 'v1', [['positie.geometrie', null, [punt(1), punt(2)]], ['huisnummer', null, '9']]));
  assert.deepEqual(a.state.quads, b.state.quads);
});

test('null and [] both clear', async () => {
  const s0 = (
    await apply(null, ev(1, 'create', '5', 'v1', [['busnummer', null, 'A'], ['positie.geometrie', null, [punt(1)]]]))
  ).state;
  const { state, reports } = await apply(
    s0,
    ev(2, 'update', '5', 'v2', [['busnummer', 'A', null], ['positie.geometrie', [punt(1)], []]]),
  );
  assert.deepEqual(reports, []);
  assert.deepEqual(onAddress(state, '5', BUSNUMMER), []);
  assert.deepEqual(gmlsOf(state), []);
});

test('clearing busnummer removes its triple', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['busnummer', null, 'A']]))).state;
  assert.equal(onAddress(s0, '5', BUSNUMMER).length, 1);
  const { state, reports } = await apply(s0, ev(2, 'update', '5', 'v2', [['busnummer', 'A', null]]));
  assert.deepEqual(reports, []);
  assert.deepEqual(onAddress(state, '5', BUSNUMMER), []);
  assert.equal(state.quads.length, s0.quads.length - 1);
});

test('clearing all three positie attributes removes adres:positie and every pos triple', async () => {
  const methode = 'https://data.vlaanderen.be/id/concept/geometriemethode/aangeduidDoorBeheerder';
  const spec = 'https://data.vlaanderen.be/id/concept/geometriespecificatie/ingang';
  const s0 = (
    await apply(
      null,
      ev(1, 'create', '5', 'v1', [
        ['huisnummer', null, '9'],
        ['positie.methode', null, methode],
        ['positie.specificatie', null, spec],
        ['positie.geometrie', null, [punt(1), punt(2)]],
      ]),
    )
  ).state;
  assert.equal(onAddress(s0, '5', POSITIE).length, 1);
  const { state, reports } = await apply(
    s0,
    ev(2, 'update', '5', 'v2', [
      ['positie.methode', methode, null],
      ['positie.specificatie', spec, null],
      ['positie.geometrie', [punt(2), punt(1)], null],
    ]),
  );
  assert.deepEqual(reports, []);
  assert.deepEqual(onAddress(state, '5', POSITIE), []);
  assert.equal(state.quads.some((q) => q.subject.termType === 'BlankNode'), false);
  assert.equal(state.quads.length, 1);
});

test('two huisnummer entries give duplicate-attribute and leave huisnummer unchanged', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, reports } = await apply(
    s0,
    ev(2, 'update', '5', 'v2', [['huisnummer', '9', '10'], ['huisnummer', '9', '11'], ['busnummer', null, 'B']]),
  );
  assert.deepEqual(reports.map((r) => [r.kind, r.detail]), [['duplicate-attribute', 'huisnummer']]);
  assert.deepEqual(onAddress(state, '5', HUISNUMMER).map((o) => o.value), ['9']);
  assert.deepEqual(onAddress(state, '5', BUSNUMMER).map((o) => o.value), ['B']);
});

test('officieelToegekend false is kept as "false"^^xsd:boolean', async () => {
  const { state, reports } = await apply(null, ev(1, 'create', '5', 'v1', [['officieelToegekend', null, false]]));
  assert.deepEqual(reports, []);
  const [o] = onAddress(state, '5', P.adres + 'officieelToegekend');
  assert.equal(o.value, 'false');
  assert.equal(o.datatype.value, XSD_BOOLEAN);
});

test('oudeWaarde null against a present value gives oudeWaarde-mismatch', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, reports } = await apply(s0, ev(2, 'update', '5', 'v2', [['huisnummer', null, '10']]));
  assert.deepEqual(reports.map((r) => [r.kind, r.detail]), [['oudeWaarde-mismatch', 'huisnummer: expected [], current ["9"]']]);
  assert.deepEqual(onAddress(state, '5', HUISNUMMER).map((o) => o.value), ['10']);
});

test('oudeWaarde mismatch is reported and applied', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, reports } = await apply(s0, ev(2, 'update', '5', 'v2', [['huisnummer', '7', '11']]));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].kind, 'oudeWaarde-mismatch');
  assert.equal(reports[0].ceId, '2');
  assert.equal(reports[0].objectId, '5');
  assert.equal(reports[0].detail, 'huisnummer: expected ["7"], current ["9"]');
  assert.deepEqual(onAddress(state, '5', HUISNUMMER).map((o) => o.value), ['11']);
});

test('a value of the wrong term type is reported and not applied', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, reports } = await apply(
    s0,
    ev(2, 'update', '5', 'v2', [['huisnummer', '9', 10], ['officieelToegekend', null, 'ja']]),
  );
  assert.deepEqual(
    reports.map((r) => [r.kind, r.detail]),
    [
      ['invalid-value', 'values not applied: huisnummer'],
      ['invalid-value', 'values not applied: officieelToegekend'],
    ],
  );
  assert.deepEqual(state.quads, s0.quads);
});

test('an IRI value that is not http(s) is reported as invalid-value and not applied', async () => {
  const inGebruik = 'https://data.vlaanderen.be/id/concept/adresstatus/inGebruik';
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['status', null, inGebruik]]))).state;
  const { state, reports } = await apply(s0, ev(2, 'update', '5', 'v2', [['status', inGebruik, 'javascript:x']]));
  assert.deepEqual(
    reports.map((r) => [r.kind, r.detail]),
    [['invalid-value', 'values not applied: status']],
  );
  assert.deepEqual(onAddress(state, '5', STATUS).map((o) => o.value), [inGebruik]);
  assert.deepEqual(state.quads, s0.quads);
});

test('a wrong-typed nieuwe with a stale oude reports the mismatch, then invalid-value, and is not applied', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, reports } = await apply(s0, ev(2, 'update', '5', 'v2', [['huisnummer', '7', 10]]));
  assert.deepEqual(
    reports.map((r) => [r.kind, r.detail]),
    [
      ['oudeWaarde-mismatch', 'huisnummer: expected ["7"], current ["9"]'],
      ['invalid-value', 'values not applied: huisnummer'],
    ],
  );
  assert.deepEqual(state.quads, s0.quads);
});

test('skip leaves the named classes untouched', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, reports } = await apply(
    s0,
    ev(2, 'update', '5', 'v2', [['huisnummer', '7', '11'], ['busnummer', null, 'B']]),
    { skip: new Set([P.cf + 'huisnummer']) },
  );
  assert.deepEqual(reports, []);
  assert.deepEqual(onAddress(state, '5', HUISNUMMER).map((o) => o.value), ['9']);
  assert.deepEqual(onAddress(state, '5', BUSNUMMER).map((o) => o.value), ['B']);
});

test('unmapped attributes are ignored', async () => {
  const { state, reports } = await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['x', null, [1]]]));
  assert.deepEqual(reports, []);
  assert.equal(state.quads.length, 1);
});

test('version update without attributes emits a member', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const { state, member, reports } = await apply(s0, ev(2, 'update', '5', 'v2'));
  assert.deepEqual(member.quads, s0.quads);
  assert.equal(member.versieId, 'v2');
  assert.equal(member.ceId, '2');
  assert.equal(member.eventType, null);
  assert.equal(state.versieId, 'v2');
  assert.deepEqual(reports, []);
});

test('delete emits a tombstone; later update is skipped; create re-opens with replaced state', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['busnummer', null, 'A']]))).state;
  const d = await apply(s0, ev(2, 'delete', '5', 'v2'));
  assert.equal(d.member.tombstone, true);
  assert.deepEqual(d.member.quads, []);
  assert.deepEqual(d.state, { quads: [], deleted: true, versieId: 'v2' });
  const dd = await apply(d.state, ev(3, 'delete', '5', 'v3'));
  assert.equal(dd.skipped, true);
  assert.equal(dd.reports[0].kind, 'delete-after-delete');
  const u = await apply(d.state, ev(4, 'update', '5', 'v4', [['huisnummer', '9', '10']]));
  assert.equal(u.skipped, true);
  assert.equal(u.member, null);
  assert.deepEqual(u.reports.map((r) => r.kind), ['update-after-delete']);
  assert.equal(u.state, d.state);
  const c = await apply(d.state, ev(5, 'create', '5', 'v5', [['huisnummer', null, '3']]));
  assert.equal(c.skipped, false);
  assert.deepEqual(c.reports, []);
  assert.equal(c.state.deleted, false);
  assert.equal(c.state.quads.length, 1);
  assert.deepEqual(onAddress(c.state, '5', HUISNUMMER).map((o) => o.value), ['3']);
  assert.equal(c.member.tombstone, false);
});

test('create on live address replaces and warns', async () => {
  const s0 = (await apply(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['busnummer', null, 'A']]))).state;
  const { state, reports } = await apply(s0, ev(2, 'create', '5', 'v2', [['huisnummer', null, '3']]));
  assert.deepEqual(reports.map((r) => r.kind), ['create-on-existing']);
  assert.equal(state.quads.length, 1);
  assert.deepEqual(onAddress(state, '5', HUISNUMMER).map((o) => o.value), ['3']);
});

test('unknown object, transform, other register', async () => {
  const u = await apply(null, ev(1, 'update', '5', 'v1', [['huisnummer', null, '9']]));
  assert.equal(u.skipped, true);
  assert.equal(u.state, null);
  assert.equal(u.reports[0].kind, 'unknown-object');
  const d = await apply(null, ev(2, 'delete', '5', 'v1'));
  assert.equal(d.reports[0].kind, 'unknown-object');
  const s0 = (await apply(null, ev(3, 'create', '5', 'v1', [['huisnummer', null, '9']]))).state;
  const t = await apply(s0, ev(4, 'transform', '5', 'v2'));
  assert.equal(t.skipped, true);
  assert.equal(t.reports[0].kind, 'transform-skipped');
  assert.equal(t.state, s0);
  const o = await apply(s0, { ...ev(5, 'update', '5', 'v3'), type: 'basisregisters.streetname.update.v1' });
  assert.equal(o.skipped, true);
  assert.equal(o.member, null);
  assert.equal(o.reports[0].kind, 'unsupported-object');
});

test('does not mutate inputs', async () => {
  const prev = (
    await apply(null, ev(1, 'create', '5', 'v1', [['positie.geometrie', null, [punt(1)]], ['huisnummer', null, '9']]))
  ).state;
  const fields = await fieldsOf(ev(2, 'update', '5', 'v2', [['positie.geometrie', [punt(1)], [punt(2)]], ['huisnummer', '8', null]]));
  // n3 terms are class instances, so snapshot them as JSON (their id holds the whole term).
  const pc = JSON.stringify(prev);
  const fc = JSON.stringify(fields);
  const r = applyEvent(prev, fields);
  r.state.quads.push('x');
  r.member.quads.push('y');
  assert.equal(JSON.stringify(prev), pc);
  assert.equal(JSON.stringify(fields), fc);
});

const ST = 'https://data.vlaanderen.be/id/concept/adresstatus/';
const corr = (categorie, corrigeertTime, invloed = true) => ({
  invloedOpHuidigeToestand: invloed,
  correctieCategorie: categorie,
  corrigeert: { id: '77', time: corrigeertTime },
});
const statusOf = (state, id) => onAddress(state, id, STATUS).map((v) => v.value);
const live = async (status = 'gehistoreerd') =>
  (await apply(null, ev(1, 'create', '5', 'v1', [['status', null, ST + status]]))).state;

test('kindOf and isCorrection on correction types', () => {
  for (const k of ['create', 'update', 'delete', 'transform']) {
    assert.equal(kindOf(`basisregisters.address.correction.${k}.v1`), k);
    assert.equal(isCorrection(`basisregisters.address.correction.${k}.v1`), true);
    assert.equal(isCorrection(`basisregisters.address.${k}.v1`), false);
  }
  assert.equal(kindOf('basisregisters.address.correction.v1'), null);
  assert.equal(isCorrection('basisregisters.address.correction.v1'), false);
  assert.equal(kindOf('basisregisters.address.correction.foo.v1'), null);
  assert.equal(isCorrection('basisregisters.address.correction.foo.v1'), false);
  assert.equal(isCorrection(undefined), false);
  assert.deepEqual(CATEGORIES, ['gemistEvent', 'inhoudCorrectie']);
  assert.equal(REPORT.eventAnnulled, 'event-annulled');
  assert.equal(REPORT.correctionHistoryOnly, 'correction-history-only');
});

test('effectiveVersieId falls back to ce:time', () => {
  const type = 'basisregisters.address.correction.update.v1';
  assert.equal(effectiveVersieId({ type, versieId: null, time: 'T' }), 'T');
  assert.equal(effectiveVersieId({ type, versieId: 'A', corrigeertVersieId: 'A', categorie: 'inhoudCorrectie', time: 'T' }), 'T');
  assert.equal(effectiveVersieId({ type, versieId: 'B', corrigeertVersieId: 'A', categorie: 'inhoudCorrectie', time: 'T' }), 'B');
  assert.equal(effectiveVersieId({ type, versieId: 'A', corrigeertVersieId: 'A', categorie: 'gemistEvent', time: 'T' }), 'A');
  assert.equal(effectiveVersieId({ type: 'basisregisters.address.update.v1', versieId: 'A', time: 'T' }), 'A');
  assert.equal(effectiveVersieId({ type: 'basisregisters.address.update.v1', versieId: null, time: 'T' }), null);
});

test('history-only correction is skipped', async () => {
  const s0 = await live();
  for (const invloed of [false, null]) {
    const c = corr('inhoudCorrectie', 'v1', invloed);
    if (invloed === null) delete c.invloedOpHuidigeToestand;
    const r = await apply(s0, ev(2, 'correction.update', '5', 'v2', [['status', ST + 'x', ST + 'inGebruik', ST + 'gehistoreerd']], {}, c));
    assert.equal(r.state, s0);
    assert.equal(r.member, null);
    assert.equal(r.skipped, true);
    assert.deepEqual(r.reports.map((x) => x.kind), [REPORT.correctionHistoryOnly]);
  }
});

test('inhoudCorrectie compares with foutieveWaarde', async () => {
  const s0 = await live('gehistoreerd');
  const r = await apply(
    s0,
    ev(2, 'correction.update', '5', 'v2', [['status', ST + 'voorgesteld', ST + 'inGebruik', ST + 'gehistoreerd']], {}, corr('inhoudCorrectie', 'v1')),
  );
  assert.deepEqual(r.reports, []);
  assert.deepEqual(statusOf(r.state, '5'), [ST + 'inGebruik']);
  assert.equal(r.member.revisionOf, versionPuri('5', 'v1'));
  assert.equal(r.member.puri, versionPuri('5', 'v2'));
});

test('absent foutieveWaarde means expected empty', async () => {
  const s0 = await live('gehistoreerd');
  const r = await apply(
    s0,
    ev(2, 'correction.update', '5', 'v2', [['status', ST + 'voorgesteld', ST + 'inGebruik']], {}, corr('inhoudCorrectie', 'v1')),
  );
  assert.deepEqual(r.reports.map((x) => x.kind), [REPORT.oudeWaardeMismatch]);
  const empty = await apply(
    s0,
    ev(3, 'correction.update', '5', 'v3', [['status', ST + 'voorgesteld', ST + 'inGebruik', []]], {}, corr('inhoudCorrectie', 'v1')),
  );
  assert.deepEqual(empty.reports.map((x) => x.kind), [REPORT.oudeWaardeMismatch]);
});

test('gemistEvent update compares with oudeWaarde', async () => {
  const s0 = await live('voorgesteld');
  const r = await apply(
    s0,
    ev(2, 'correction.update', '5', 'v2', [['status', ST + 'voorgesteld', ST + 'inGebruik']], {}, corr('gemistEvent', 'v1')),
  );
  assert.deepEqual(r.reports, []);
  assert.deepEqual(statusOf(r.state, '5'), [ST + 'inGebruik']);
  assert.equal(r.member.revisionOf, null);
});

test('correction.create on a live address replaces without create-on-existing', async () => {
  const s0 = await live('voorgesteld');
  const r = await apply(
    s0,
    ev(2, 'correction.create', '5', 'v2', [['status', null, ST + 'inGebruik']], {}, corr('inhoudCorrectie', 'v1')),
  );
  assert.deepEqual(r.reports, []);
  assert.deepEqual(statusOf(r.state, '5'), [ST + 'inGebruik']);
  assert.equal(r.member.revisionOf, versionPuri('5', 'v1'));
});

test('correction.delete deletes', async () => {
  const s0 = await live();
  const r = await apply(s0, ev(2, 'correction.delete', '5', 'v2', [], {}, corr('gemistEvent', 'v1')));
  assert.equal(r.state.deleted, true);
  assert.equal(r.member.tombstone, true);
  assert.equal(r.member.revisionOf, null);
});

test('correction.transform is skipped, also for history-only', async () => {
  const f = { type: 'basisregisters.address.correction.transform.v1', ceId: '9', invloed: true, objectId: null };
  const r = applyEvent(null, f);
  assert.deepEqual(r.reports.map((x) => x.kind), [REPORT.transformSkipped]);
  const h = applyEvent(null, { ...f, invloed: false });
  assert.deepEqual(h.reports.map((x) => x.kind), [REPORT.correctionHistoryOnly]);
});
