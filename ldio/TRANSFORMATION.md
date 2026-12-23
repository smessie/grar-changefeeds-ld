# From a CloudEvent to an address version (feed B in LDIO)

This page follows one real event of the staging address feed (`fixtures/adres-events.json`, event `5920028`, a
create) through the feed B pipeline in [`pipelines/feed-b-adressen.yml`](pipelines/feed-b-adressen.yml), up to the
member in the LDES Server. The other object types go through the same steps with their own context and queries.

```mermaid
flowchart LR
  F["GRAR change feed<br/>page N (JSON)"] --> I["Ldio:CloudEventsHttpIn<br/>envelope context"]
  I -->|"one event:<br/>envelope RDF + data as @json"| P["Ldio:CloudEventsPayloadParser<br/>payload context per dataschema"]
  P -->|"envelope + payload RDF<br/>(OSLO attribute classes)"| V["Ldio:ChangeEventVersionCreator<br/>state per object (Postgres)"]
  V -->|"full version<br/>(OSLO predicates)"| S["Ldio:SparqlConstructTransformer x2<br/>sparql/adres-versions*.rq"]
  S -->|"OSLO adres:Adres version"| O["Ldio:HttpOut"] --> L["LDES Server<br/>adres-versions"]
  V <-.->|"read / write state"| DB[("Postgres")]
  I <-.->|"cursor: page + last event"| DB
```

| Step | Component | Turns | Into |
|---|---|---|---|
| 1 | `Ldio:CloudEventsHttpIn` | a feed page | one RDF model per event: the envelope, `data` as a JSON literal |
| 2 | `Ldio:CloudEventsPayloadParser` | the `data` literal | payload RDF, with the context configured for its `dataschema` |
| 3 | `Ldio:ChangeEventVersionCreator` | a change (only what changed) | a full version (everything the object has after the change) |
| 4 | `Ldio:SparqlConstructTransformer` (2 steps) | the full version | an OSLO `adres:Adres` with checked values, a position node and an identifier node |
| 5 | `Ldio:HttpOut` | the version | a member of the `adres-versions` event stream |

## 1. The event in the feed

The fields that matter (envelope extensions left out):

```json
{
  "specversion": "1.0",
  "id": "5920028",
  "time": "2026-11-26T16:39:37.7557262+01:00",
  "type": "basisregisters.address.create.v1",
  "dataschema": "https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json",
  "subject": "https://data.vlaanderen.be/id/adres/31321111",
  "data": {
    "objectId": "31321111",
    "naamruimte": "https://data.vlaanderen.be/id/adres",
    "versieId": "2026-11-26T16:39:37+01:00",
    "attributen": [
      { "naam": "heeftStraatnaam", "oudeWaarde": null, "nieuweWaarde": "https://data.vlaanderen.be/id/straatnaam/30587" },
      { "naam": "status", "oudeWaarde": null, "nieuweWaarde": "https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld" },
      { "naam": "huisnummer", "oudeWaarde": null, "nieuweWaarde": "93061" },
      { "naam": "heeftPostinfo", "oudeWaarde": null, "nieuweWaarde": "https://data.vlaanderen.be/id/postinfo/1630" },
      { "naam": "officieelToegekend", "oudeWaarde": null, "nieuweWaarde": true },
      { "naam": "positie.methode", "oudeWaarde": null, "nieuweWaarde": "https://data.vlaanderen.be/id/concept/geometriemethode/aangeduidDoorBeheerder" },
      { "naam": "positie.specificatie", "oudeWaarde": null, "nieuweWaarde": "https://data.vlaanderen.be/id/concept/geometriespecificatie/ingang" },
      { "naam": "positie.geometrie", "oudeWaarde": null, "nieuweWaarde": [
          { "@type": "Punt", "gml": "<gml:Point srsName=\"…/EPSG/0/31370\" …><gml:pos>51006.70 208639.77</gml:pos></gml:Point>" },
          { "@type": "Punt", "gml": "<gml:Point srsName=\"…/EPSG/0/3812\" …><gml:pos>551002.45 708627.91</gml:pos></gml:Point>" } ] }
    ]
  }
}
```

## 2. Envelope and payload as RDF (steps 1 and 2)

The input reads the page with the envelope context set in the pipeline (`envelope-context`,
[`contexts/envelope.jsonld`](../contexts/envelope.jsonld)): it maps the CloudEvents attributes to `ce:` and `data` to an
`@json` literal. The payload parser then expands that literal with the context configured for the event's `dataschema`
([`contexts/adres-versions.jsonld`](../contexts/adres-versions.jsonld)). There, `naam` is an alias of `@type`, so every
attribute becomes a node typed with the OSLO predicate it stands for, and the type-scoped contexts make URI values IRIs:

```turtle
[] ce:id "5920028" ;
   ce:type "basisregisters.address.create.v1" ;
   ce:time "2026-11-26T16:39:37.7557262+01:00"^^xsd:dateTime .

[] generiek:lokaleIdentificator "31321111" ;
   generiek:naamruimte "https://data.vlaanderen.be/id/adres"^^xsd:anyURI ;
   generiek:versieIdentificator "2026-11-26T16:39:37+01:00" ;
   cf:attribuut
     [ a adres:heeftStraatnaam ; cf:nieuweWaarde <https://data.vlaanderen.be/id/straatnaam/30587> ] ,
     [ a adres:Adres.status ; cf:nieuweWaarde <https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld> ] ,
     [ a adres:huisnummer ; cf:nieuweWaarde "93061" ] ,
     [ a adres:heeftPostinfo ; cf:nieuweWaarde <https://data.vlaanderen.be/id/postinfo/1630> ] ,
     [ a adres:officieelToegekend ; cf:nieuweWaarde true ] ,
     [ a generiek:methode ; cf:nieuweWaarde <https://data.vlaanderen.be/id/concept/geometriemethode/aangeduidDoorBeheerder> ] ,
     [ a generiek:specificatie ; cf:nieuweWaarde <https://data.vlaanderen.be/id/concept/geometriespecificatie/ingang> ] ,
     [ a locn:geometry ;
       cf:nieuweWaarde [ a sf:Point ; geo:asGML "<gml:Point …31370…>"^^geo:gmlLiteral ] ,
                       [ a sf:Point ; geo:asGML "<gml:Point …3812…>"^^geo:gmlLiteral ] ] .
```

## 3. The full version (step 3)

The version creator keeps the current attributes of every object in Postgres. The event type gives the kind
(`create`, `update`, `delete`, `transform`, or a `correction.*`). A create sets the attributes, an update first checks
every `oudeWaarde` against the stored state (a mismatch is logged) and then replaces those attributes, and a delete
becomes a tombstone. The result is the whole object after the event, on a version IRI
`{naamruimte}/{objectId}/{versieId}/{eventId}`, where `{eventId}` is the `id` of the CloudEvent. It is there (`event-id-in-version-iri: true`) because several events
of one object can have the same `versieId`:

```turtle
<https://data.vlaanderen.be/id/adres/31321111/2026-11-26T16:39:37+01:00/5920028>
    dcterms:isVersionOf <https://data.vlaanderen.be/id/adres/31321111> ;
    prov:generatedAtTime "2026-11-26T16:39:37.7557262+01:00"^^xsd:dateTime ;
    generiek:versieIdentificator "2026-11-26T16:39:37+01:00" ;
    generiek:lokaleIdentificator "31321111" ;
    ce:id "5920028" ;
    adres:heeftStraatnaam <https://data.vlaanderen.be/id/straatnaam/30587> ;
    adres:Adres.status <https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld> ;
    adres:huisnummer "93061" ;
    adres:heeftPostinfo <https://data.vlaanderen.be/id/postinfo/1630> ;
    adres:officieelToegekend true ;
    generiek:methode <https://data.vlaanderen.be/id/concept/geometriemethode/aangeduidDoorBeheerder> ;
    generiek:specificatie <https://data.vlaanderen.be/id/concept/geometriespecificatie/ingang> ;
    locn:geometry [ a sf:Point ; geo:asGML "<gml:Point …31370…>"^^geo:gmlLiteral ] ,
                         [ a sf:Point ; geo:asGML "<gml:Point …3812…>"^^geo:gmlLiteral ] .
```

A later update on this address, say only `status` → `inGebruik`, gives a new version with **all** of the attributes
above and the new status, on the IRI with the new `versieId`. A content correction also gets `prov:wasRevisionOf` the
version it corrects; the queries of step 4 copy that link.

## 4. The OSLO address version (step 4, the member)

The attributes already have their OSLO predicates. Two SPARQL CONSTRUCT steps make the member from the version: it is typed
`adres:Adres`, method, specification and geometries go on one `adres:positie` node (the first query adds that node), and the
identifier parts go on an `adms:identifier` node. Every value is checked against its value kind first. The member IRI is the
version IRI. This is the member the
LDES Server receives:

```turtle
<https://data.vlaanderen.be/id/adres/31321111/2026-11-26T16:39:37+01:00/5920028> a adres:Adres ;
    dcterms:isVersionOf <https://data.vlaanderen.be/id/adres/31321111> ;
    dcterms:created "2026-11-26T16:39:37.7557262+01:00"^^xsd:dateTime ;
    adms:identifier [ a adms:Identifier ;
        generiek:gestructureerdeIdentificator [ a generiek:GestructureerdeIdentificator ;
            generiek:naamruimte "https://data.vlaanderen.be/id/adres" ;
            generiek:lokaleIdentificator "31321111" ;
            generiek:versieIdentificator "2026-11-26T16:39:37+01:00" ] ] ;
    ce:id "5920028" ;
    adres:heeftStraatnaam <https://data.vlaanderen.be/id/straatnaam/30587> ;
    adres:Adres.status <https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld> ;
    adres:huisnummer "93061" ;
    adres:heeftPostinfo <https://data.vlaanderen.be/id/postinfo/1630> ;
    adres:officieelToegekend true ;
    adres:positie [ a generiek:GeografischePositie ;
        generiek:methode <https://data.vlaanderen.be/id/concept/geometriemethode/aangeduidDoorBeheerder> ;
        generiek:specificatie <https://data.vlaanderen.be/id/concept/geometriespecificatie/ingang> ;
        locn:geometry [ a sf:Point ; geo:asGML "<gml:Point …31370…>"^^geo:gmlLiteral ] ,
                      [ a sf:Point ; geo:asGML "<gml:Point …3812…>"^^geo:gmlLiteral ] ] .
```

A delete becomes a member of the same shape typed `as:Tombstone`, with `as:deleted` and `as:formerType adres:Adres`.

## 5. In the LDES

The event stream `adres-versions` (LDES 1.0) uses version ingestion: `ldes:versionOfPath dcterms:isVersionOf` and
`ldes:timestampPath dcterms:created`. Each member is the member IRI with the blank nodes it reaches (CBD), so a
consumer gets exactly one full address version per member. There are no named graphs.

The other two events in the fixture are a delete and an update on addresses that the pipeline has not seen (it started
in the middle of the feed): they are logged as `unknown object` and give no member.
