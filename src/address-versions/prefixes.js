// Namespace IRIs used by feed B. A leaf module, so mapping.js, event-fields.js and rules.js
// can use them without an import cycle through member.js (which imports rules.js).
export const PREFIXES = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  adres: 'https://data.vlaanderen.be/ns/adres#',
  generiek: 'https://data.vlaanderen.be/ns/generiek#',
  locn: 'https://www.w3.org/ns/locn#',
  sf: 'http://www.opengis.net/ont/sf#',
  geo: 'http://www.opengis.net/ont/geosparql#',
  dcterms: 'http://purl.org/dc/terms/',
  prov: 'http://www.w3.org/ns/prov#',
  as: 'https://www.w3.org/ns/activitystreams#',
  ldes: 'https://w3id.org/ldes#',
  tree: 'https://w3id.org/tree#',
  ce: 'https://w3id.org/cloudevents#',
  cf: 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#',
};
