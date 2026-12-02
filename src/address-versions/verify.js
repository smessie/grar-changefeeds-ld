// Pure comparison of a materialized address state with the register's address detail.
// No I/O; inputs are never mutated.
const TOLERANCE = 0.005;

const lastSegment = (value) =>
  typeof value === 'string' ? value.split('/').pop() : value;

const POS = /<gml:pos[^>]*>\s*([-+0-9.eE]+)\s+([-+0-9.eE]+)\s*<\/gml:pos>/;

function parsePos(gml) {
  if (typeof gml !== 'string') return null;
  const m = POS.exec(gml);
  if (!m) return null;
  const xy = [Number(m[1]), Number(m[2])];
  return xy.every(Number.isFinite) ? xy : null;
}

function ourPoint(geometrie) {
  const items = Array.isArray(geometrie) ? geometrie : [];
  const item = items.find((g) => /EPSG\/0\/31370/.test(g?.gml ?? ''));
  return parsePos(item?.gml);
}

function detailPoint(geometrie) {
  const gml = geometrie?.gml;
  return typeof gml === 'string' && /EPSG\/0\/31370/.test(gml) ? parsePos(gml) : null;
}

export function compareWithDetail(state, detail) {
  const attrs = state?.attrs ?? {};
  const diffs = [];
  const check = (field, ours, grar, { absentEqual = false } = {}) => {
    if (absentEqual && ours == null && grar == null) return;
    if (ours !== grar) diffs.push({ field, ours, grar });
  };

  check('versieId', state?.versieId, detail?.identificator?.versieId);
  check('heeftStraatnaam', lastSegment(attrs.heeftStraatnaam), detail?.straatnaam?.objectId);
  check('heeftPostinfo', lastSegment(attrs.heeftPostinfo), detail?.postinfo?.objectId);
  check('huisnummer', attrs.huisnummer, detail?.huisnummer);
  check('busnummer', attrs.busnummer, detail?.busnummer, { absentEqual: true });
  check('status', lastSegment(attrs.status), detail?.adresStatus);
  check('officieelToegekend', attrs.officieelToegekend, detail?.officieelToegekend);
  check('positie.methode', lastSegment(attrs['positie.methode']), detail?.adresPositie?.positieGeometrieMethode);
  check('positie.specificatie', lastSegment(attrs['positie.specificatie']), detail?.adresPositie?.positieSpecificatie);

  const ours = ourPoint(attrs['positie.geometrie']);
  const grar = detailPoint(detail?.adresPositie?.geometrie);
  const same = ours && grar && ours.every((v, i) => Math.abs(v - grar[i]) <= TOLERANCE);
  if (!same) diffs.push({ field: 'positie.geometrie', ours, grar });
  return diffs;
}

// The --verify entry for one address: the list of differences, or for a deleted address
// { deleted: true, differences } so a tombstoned state is never mistaken for a live one.
export function verifyEntry(state, detail) {
  const differences = compareWithDetail(state, detail);
  return state?.deleted ? { deleted: true, differences } : differences;
}
