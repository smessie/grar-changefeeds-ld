import { PREFIXES } from './prefixes.js';

const CF = PREFIXES.cf;
const row = (naam, predicate, on, expect) => [CF + naam, { naam, predicate, on, expect }];

// The attribute mapping table, keyed by the class IRI that the payload context gives each attribute.
export const MAPPING = Object.fromEntries([
  row('huisnummer', PREFIXES.adres + 'huisnummer', 'address', 'string'),
  row('busnummer', PREFIXES.adres + 'Adresvoorstelling.busnummer', 'address', 'string'),
  row('status', PREFIXES.adres + 'Adres.status', 'address', 'iri'),
  row('heeftStraatnaam', PREFIXES.adres + 'heeftStraatnaam', 'address', 'iri'),
  row('heeftPostinfo', PREFIXES.adres + 'heeftPostinfo', 'address', 'iri'),
  row('officieelToegekend', PREFIXES.adres + 'officieelToegekend', 'address', 'boolean'),
  row('positie.methode', PREFIXES.generiek + 'methode', 'position', 'iri'),
  row('positie.specificatie', PREFIXES.generiek + 'specificatie', 'position', 'iri'),
  row('positie.geometrie', PREFIXES.locn + 'geometry', 'position', 'point'),
]);
