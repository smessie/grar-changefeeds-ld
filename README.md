# grar-changefeeds-ld

JSON-LD contexts that make the GRAR (Gebouwen- en Adressenregister) CloudEvents changefeed readable as RDF,
**without changing GRAR's JSON**, plus a small Node harness that tests them on real feed pages.

This is a proof of concept, part of a task for the [OSLO](https://data.vlaanderen.be) initiative in Flanders.

## The idea

A GRAR changefeed page is a JSON array of CloudEvents. Each event has an *envelope*
(`id`, `type`, `time`, `source`, `subject`, `dataschema`; GRAR adds the extensions
`basisregisterseventtype` and `basisregisterscausationid`) and a *payload* in `data`.
The default envelope context holds only CloudEvents terms. The two extensions are mapped by an optional extra context,
enabled with `--contexts contexts/config-with-extensions.json`. Nothing depends on them.

GRAR may only add a JSON-LD context through an HTTP `Link` header. We therefore split the mapping in two:

| Context | Applied by | What it does |
|---|---|---|
| [`contexts/envelope.jsonld`](contexts/envelope.jsonld) | GRAR, via the `Link` header | Maps the CloudEvents terms to RDF; the GRAR extension fields come from [`contexts/basisregisters-extensions.jsonld`](contexts/basisregisters-extensions.jsonld), enabled via [`contexts/config-with-extensions.json`](contexts/config-with-extensions.json). `data` is mapped with `@json`, so the payload becomes one `rdf:JSON` literal and the envelope context can never leak into it. |
| [`contexts/wijzigingen-payload.jsonld`](contexts/wijzigingen-payload.jsonld) | The consumer (e.g. an LDIO pipeline), on the content of `data` | Maps the payload of the seven change-feed schemas (`…/wijzigingen/<object>/2026-01-21/<object>.json` for adres, gebouw, gebouweenheid, gemeente, perceel, postinfo and straatnaam) to RDF. They share one payload shape, so one context covers them all (see "Other change feeds"). The consumer picks the context based on `dataschema`. |

Following the CloudEvents model, `data` is treated as a separate payload. It is parsed according to its
`dataschema`, and the JSON Schema published by GRAR is authoritative.

### Relation to the published OSLO context

`envelope.jsonld` starts from the
[v0.1.0 changefeeds context](https://implementatie.data.test-vlaanderen.be/doc/implementatiemodel/basisregisters/changefeeds/v0.1.0/context/basisregisters-changefeeds.jsonld)
and reuses its IRIs (`https://w3id.org/cloudevents#`,
`https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#`, `https://data.vlaanderen.be/ns/generiek#`).
It differs in five ways:

- `data` is `@json` instead of a nested node.
- The payload terms moved to `wijzigingen-payload.jsonld`, and `objectid` is spelled `objectId`, as in the feed.
- It declares `@version: 1.1` and `@protected: true`.
- `oudeWaarde`/`nieuweWaarde` are not coerced to `xsd:string`. This keeps booleans and `Punt` geometries
  (`sf:Point` with a `geo:asGML` literal) intact.
- `naam` is aliased to `@type`, so each attribute gets its own value types (see below).

### Value types per attribute: `naam` as `@type`

The payload is a list of key-value pairs: `naam`, `oudeWaarde`, `nieuweWaarde`. Which type a value has
(an IRI, a string) depends on `naam`, and a plain context gives a key one type everywhere.
JSON-LD 1.1 type-scoped contexts work around this:

- Inside `attributen`, `naam` is an alias for `@type`. `{"naam": "status", …}` becomes a node of type `cf:status`.
- Each attribute whose value is a URI (`status`, `heeftStraatnaam`, `heeftPostinfo`, `positie.methode`,
  `positie.specificatie`) has a context scoped to that type, in which `oudeWaarde` and `nieuweWaarde` are `@type: @id`.
  Their values become IRIs.
- The other attributes keep their JSON type. `huisnummer` and `busnummer` stay strings (`"001"` is not a number),
  `officieelToegekend` is an `xsd:boolean`, and `positie.geometrie` is a list of `sf:Point` nodes.

```json
{ "naam": "status", "oudeWaarde": null, "nieuweWaarde": "https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld" }
```

```turtle
[] a cf:status ; cf:nieuweWaarde <https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld> .
```

Both `oudeWaarde` and `nieuweWaarde` are kept, so a consumer can check the old value against its own state.

### Other change feeds

GRAR publishes the same payload shape for seven objects: adres, gebouw, gebouweenheid, gemeente, perceel, postinfo and
straatnaam. Only the attribute names differ, and none of them clash (`status` is a concept IRI everywhere), so
`wijzigingen-payload.jsonld` covers all seven and the default config maps every schema to it. Per object:

| Object | IRI-valued attributes | Other attributes |
|---|---|---|
| adres | `status`, `heeftStraatnaam`, `heeftPostinfo`, `positie.methode`, `positie.specificatie` | `huisnummer`, `busnummer` (strings), `officieelToegekend` (boolean), `positie.geometrie` (`sf:Point`) |
| gebouw | `status`, `geometrie.methode` | `geometrie.geometrie` (`Polygoon`, mapped to `sf:Polygon`) |
| gebouweenheid | `status`, `functie`, `isDeelVan`, `toegekendAdres`, `positie.methode` | `afwijkingVastgesteld` (boolean), `positie.geometrie` (`sf:Point`) |
| gemeente | `status` | `officieleTaal`, `faciliteitenTaal` (language codes), `gemeentenaam` |
| perceel | `status`, `toegekendAdres` | |
| postinfo | `status`, `isToegekendAan` | `postnaam` |
| straatnaam | `status`, `isToegekendDoor` | `straatnaam`, `homoniemToevoeging` |

The names (`gemeentenaam`, `postnaam`, `straatnaam`, `homoniemToevoeging`) are already JSON-LD value objects
(`{"@value": "Gent", "@language": "nl"}`), so they become language-tagged literals without extra terms. A list value,
such as `toegekendAdres`, gives one triple per item. Feed B (address versions) still handles addresses only in the
JavaScript prototype; the LDIO pipelines cover all seven (see [Feeds in LDIO](#feeds-in-ldio)).

Transform events (a readdressing, a street rename, a municipal merger) have their own schemas,
`gemeente-transform.json`, `straatnaam-transform.json` and `adres-transform.json`, and a different `data` shape without
`objectId` or `attributen`. The same context maps them:

| Schema | `data` | RDF |
|---|---|---|
| `gemeente-transform.json` | `vanId`, `naarId` | `cf:vanId`, `cf:naarId` (IRIs) |
| `straatnaam-transform.json` | `vanId`, `naarIds` (list), `nisCodes` | `cf:vanId`, one `cf:naarId` per item |
| `adres-transform.json` | `transformaties` (list of `{vanId, naarId}`), `nisCodes` | one `cf:transformatie` node per pair, with `cf:vanId` and `cf:naarId` |

An event's `dataschema` names the environment it came from, so the default config maps every schema twice: under
`docs.basisregisters.staging-vlaanderen.be` and under `docs.basisregisters.vlaanderen.be` (production).

The trade-offs:

- **Not semantically clean.** The attribute name becomes a class (`cf:status`) instead of a `cf:naam` literal.
  These class IRIs are placeholders in the changefeeds namespace, to be decided for the implementation model.
- **The context lists every attribute.** An attribute that GRAR adds later has no term until the context is updated.
  Its node stays untyped, its values stay literals, and the harness reports it as `naam:<value>` under `dropped`.
- **Only the root is protected.** Type-scoped contexts must redefine `oudeWaarde`/`nieuweWaarde`, so the terms inside
  `attributen` cannot be `@protected`. The harness therefore refuses an `@context` anywhere inside `data` below its root.

## Finding the payload context

GRAR chose neither of the discovery options below, so the payload context comes from a configuration file. The two
options stay in [`src/discover.js`](src/discover.js) as opt-in references.

### Configuration file

`--contexts <file>` names a JSON file; the default is [`contexts/config.json`](contexts/config.json):

```json
{
  "envelope": [],
  "payload": {
    "https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json": "./wijzigingen-payload.jsonld",
    "https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/gebouw/2026-01-21/gebouw.json": "./wijzigingen-payload.jsonld",
    "…": "the other schemas, mapped to the same file"
  }
}
```

A context value is one of:
- a path (a string without a scheme), resolved relative to the config file;
- an `https://` URL, fetched once per run with no redirects and no credentials;
- an object, which is an inline context, with or without a `@context` key;
- an array of the above.

`payload` maps a `dataschema` to a context value. `envelope` lists extra envelope contexts, empty by default. They are
applied as `"@context": [envelope.jsonld, ...extra]`. The CloudEvents terms are `@protected`, so an extra context can only
add terms; redefining one makes the conversion fail. [`contexts/config-with-extensions.json`](contexts/config-with-extensions.json)
enables [`contexts/basisregisters-extensions.jsonld`](contexts/basisregisters-extensions.jsonld), which holds
`basisregisterseventtype` and `basisregisterscausationid`. Without it, the summary lists both under `envelopeDropped`.
A bad config file stops the run with exit code 1 before anything is processed.

### Resolution order

Per `dataschema`:
1. The configured payload context (`discovery` counts it as `config`).
2. Each route named by `--discover <x-jsonld-context|anchor>...`, in the order given. The flag can be repeated.
3. Otherwise no context.

Without `--discover`, nothing is fetched from the schema or the feed's `Link` header.

### Discovery options (opt-in)

1. **`x-jsonld-context` in the JSON Schema.** The schema that `dataschema` points to carries a root-level
   `x-jsonld-context` keyword (inline context or URL), following
   [draft-polli-restapi-ld-keywords](https://datatracker.ietf.org/doc/draft-polli-restapi-ld-keywords/), also used by the
   [OpenAPI extension registry](https://spec.openapis.org/registry/extension/x-jsonld-context) and OGC Building Blocks.
2. **An anchored `Link` header on the feed.** `Link: <payload context>; rel="<relation>"; anchor="<dataschema>"`
   ([RFC 8288 §3.2](https://www.rfc-editor.org/rfc/rfc8288#section-3.2)). No registered link relation exists for this,
   so `PAYLOAD_CONTEXT_REL` is a placeholder.

Schemas discovered this way are fetched only over https from the basisregisters docs hosts, and context URLs only from
`implementatie.data(.test).vlaanderen.be`. An anchored link is used only when its `anchor` equals the event's `dataschema`.

## What a context cannot express

A JSON-LD context only maps names to IRIs. The following needs logic and is left to the feed of
materialized address versions and its business rules. The tests pin each of these limits.

- **Value types depend on `naam`.** Worked around with `naam` as `@type` (see above), which only covers the attributes
  the context lists.
- **`naam` is not mapped to OSLO properties.** An attribute becomes a node of type `cf:heeftStraatnaam`, not a triple
  `<adres> adres:heeftStraatnaam <straatnaam>`.
- **Cleared values disappear.** `null` and `[]` are dropped, so "cleared" looks the same as "not mentioned".
- **No computed IRIs.** The payload root is a blank node, with no link to the event or to the versioned PURI.
- **Nothing ordered or grouped.** List order is lost, and the two CRS variants of one position become two points.

## Usage

Requirements: Node.js 24.

```bash
npm install
```

```bash
npm test
```

Convert a local JSON array of events, for example the fixtures. This writes `out/<name>.ttl` and prints a summary:

```bash
node src/cli.js --file fixtures/adres-events.json sample
```

Fetch and convert pages of a staging change feed: `adressen`, `gebouwen`, `gebouweenheden`, `gemeenten`,
`percelen`, `postinfo` or `straatnamen`. This needs an API key for the basisregisters staging API, passed only
through the environment and sent as the `x-api-key` header. Put it in a `.env` file (gitignored; see
[`.env.example`](.env.example)); `npm run feed` and `npm run address-versions` load it:

```bash
npm run feed -- adressen 1 59190
```

```bash
GRAR_API_KEY=<your key> node src/cli.js gemeenten 1
```

Options for both commands: `--contexts <file>` (see "Configuration file") and
`--discover <x-jsonld-context|anchor>...`, which adds discovery routes after the configured contexts:

```bash
node src/cli.js --file fixtures/adres-events.json --contexts contexts/config-with-extensions.json
```

Demonstrate either discovery option offline, as if GRAR had adopted it. This uses a real copy of GRAR's
address schema in `fixtures/discovery/` and ignores the configured payload contexts (the extra envelope contexts still apply):

```bash
node src/cli.js --file fixtures/adres-events.json --simulate x-jsonld-context
```

```bash
node src/cli.js --file fixtures/adres-events.json --simulate anchor
```

Both produce the same Turtle as the configured context. `--simulate` also works with `adressen <pagina…>`.

The summary lists:
- event counts per type
- how each payload context was found (`discovery`: `config`, `x-jsonld-context`, `link-anchor` or `none`)
- events whose `dataschema` has no payload context (`noContext`)
- payload keys or `@type` values without a term (`dropped`)
- unknown envelope attributes (`envelopeDropped`)
- discovery problems, such as a schema that could not be fetched (`warnings`)
- per-event errors

Each event in the Turtle output starts with a comment line that shows its `ce:id` and its kind (for a correction event the kind reads `correction.update` and so on).

### Consumer-side safeguards

The harness behaves the way we recommend for any consumer of the feed:
- It refuses to load remote `@context` URLs found in the data.
- It refuses HTTP redirects, so the API key is never forwarded to another host.
- It reports fields that would otherwise disappear silently.

## Address versions

The change events say what changed, not what the address looked like afterwards.
`src/address-versions.js` replays the events (the project calls this "feed B") and writes one full version of the address
per change, as an [LDES](https://semiceu.github.io/LinkedDataEventStreams/) member in Turtle.

Feed B reads the RDF that feed A's contexts produce, not GRAR's raw JSON:
- An adapter ([`src/event-rdf.js`](src/event-rdf.js)) converts each event to quads with the envelope context and the
  payload context that is found for its `dataschema`, the same way feed A does.
- An accessor ([`src/address-versions/event-fields.js`](src/address-versions/event-fields.js)) reads the event fields
  (`ce:id`, `objectId`, `versieId`, `time`, the optional event type and the attributes) from those quads.
- A mapping table ([`src/address-versions/mapping.js`](src/address-versions/mapping.js)), keyed by the class IRI that the
  payload context gives each attribute (`cf:status`, `cf:huisnummer`, …), says which OSLO predicate it becomes, on which
  node (address or position) and which value type is expected.
- The state of an address is kept as N-Triples in the SQLite file. The members are built from that state.

- Each member is one versioned PURI: `https://data.vlaanderen.be/id/adres/{objectId}/{versieId}`.
- It links to the base PURI `https://data.vlaanderen.be/id/adres/{objectId}` with `dcterms:isVersionOf`.
- It carries the full address state after that event, mapped to the OSLO address vocabulary.
- A delete event produces a tombstone: a member of type `as:Tombstone`.
- The stream description says `ldes:versionDeleteObject as:Tombstone`.

The stream IRI `https://data.vlaanderen.be/id/ldes/adresversies` and the versioned-PURI format are proposals,
to be confirmed with Digitaal Vlaanderen.

Events are applied in ascending `ce:id`. State and processed ids are kept in a SQLite file (`--db`),
so a run resumes where the previous one stopped and an already processed event is skipped.
A run first reads all its inputs (`--file`, `--pages`, `--address`) and then applies their events in one ordered pass.
An update or delete on an address without state stays unprocessed, so a later run with its history can still apply it.
An event that is older than the last event applied to its address is not applied either (see `out-of-order` below).

Pick one or more input modes:

```bash
npm run address-versions -- --file fixtures/staging-adres-200357-history.json
```

```bash
npm run address-versions -- --pages 59190
```

```bash
npm run address-versions -- --address 200357
```

`--file` reads local JSON arrays of events, `--pages` fetches pages of the address feed, and `--address`
fetches the full history of one address (it is reported when that history does not start with a create).
`--pages`, `--address`, `--bootstrap`, `--repair` and `--verify` fetch from the GRAR API and need `GRAR_API_KEY`.

Options:
- `--db <path>`: the SQLite state file, default `out/address-versions.sqlite`.
- `--out <dir>`: the output directory, default `out`. Both are created when missing.
- `--bootstrap`: when an event concerns an address without stored state, fetch its history first (needs `GRAR_API_KEY`).
- `--repair`: when an update's `oudeWaarde` differs from the stored state, fetch the history of that address and rebuild
  the state from it (needs `GRAR_API_KEY`). See below.
- `--contexts <file>`: the payload and envelope contexts, default `contexts/config.json`. A bad file exits with code 1.
- `--discover <x-jsonld-context|anchor>...`: also look for payload contexts these ways, after the configured ones.
  Without it, no schema is fetched.
- `--simulate <x-jsonld-context|anchor>`: find the payload contexts as if GRAR had adopted that option,
  ignoring the configured payload contexts. See below.
- `--all`: write all stored members to `address-versions-all.ttl`, instead of only this run's members to `address-versions-<run>.ttl`.
- `--verify <objectId>...`: after processing, compare the stored state with the register's address detail
  (needs `GRAR_API_KEY`). Per address the summary holds the list of differences (empty when equal),
  `{ "deleted": true, "differences": [...] }` for a deleted address, `"no state"` when the address is unknown,
  or `{ "error": "<message>" }` when the detail cannot be fetched (the exit code is then 1).

The command prints a JSON summary: the run number, event counts, the number of members written,
how each payload context was found per route (`discovery`, as in feed A), the reports per kind,
the first 20 report details and the output path. A page or address that cannot be fetched is printed to stderr,
the run continues and the exit code is 1.

A create for an address that already has state is an upsert: the state is replaced without a report. GRAR re-creates an
address under the same `objectId` after a corrected removal, and a page may be processed again.

Reports are kept per run. The kinds are:
- `oudeWaarde-mismatch`: the old value in an update differs from the stored state.
- `update-after-delete`, `delete-after-delete`: an event on a deleted address.
- `unknown-object`: an update or delete on an address without state; the event stays unprocessed.
- `out-of-order`: an event older than the last event applied to that address; it is skipped and stays unprocessed.
- `transform-skipped`: transform events (`address.transform` and `address.correction.transform`) are not applied. They carry
  no `objectId`, so they are recognised by `type` before the address fields are read, and marked processed.
- `correction-history-only`: a correction whose `invloedOpHuidigeToestand` is not `true`; it is not applied and the state stays as it was.
- `event-annulled`: an event whose `data` is `null`; it is skipped and marked processed.
- `unsupported-object`: an event type that is not an address event.
- `versieId-collision`: two events produce the same versioned PURI.
- `invalid-id`: an event with a missing or malformed id, `objectId`, `versieId` or `time`.
- `history-not-starting-with-create`: the first event of a history is not a create.
- `backfill-failed`: the history for `--bootstrap` could not be loaded.
- `unmapped-attribute`: an attribute without an OSLO mapping.
- `invalid-value`: a mapped attribute whose value has an unexpected type or is not a safe http(s) IRI; it is not written.
- `no-payload-context`: the `dataschema` of the event has no payload context, or the lookup of that context failed (the detail then names the warning); the event is not applied.
  An event with a `dataschema` and an address event type stays unprocessed, so a rerun with an updated config picks it up. An event without a `dataschema`, or of another type, is marked processed when its id is numeric.
- `duplicate-attribute`: one event holds two entries for the same `naam`; neither is applied.
- `state-repaired`: with `--repair`, the state of an address was rebuilt from its history (names the address and
  the number of missed events written).

Only `http(s)` IRIs without unsafe characters are written. Any other value of an IRI attribute is reported as `invalid-value`.

### Correction events

Besides the plain create, update and delete events, GRAR publishes corrections:
`basisregisters.address.correction.create.v1`, `.update.v1`, `.delete.v1` and `.transform.v1`.
A correction repairs an earlier event, so each one says which event it concerns and why.
Its payload has `correctieCategorie` (`gemistEvent`: a change that was never published, or `inhoudCorrectie`:
a published event had wrong content), `corrigeert` (the feed position `id` and the `time`, the `versieId`, of the corrected event),
`invloedOpHuidigeToestand` (does it change the current state?), an optional `reden`, and per attribute a `foutieveWaarde`.
A correction without a valid `correctieCategorie` or `corrigeert.time` is reported as `invalid-id`.

What feed B does:

| Event | Result |
|---|---|
| correction with `invloedOpHuidigeToestand` not `true` | `correction-history-only`; not applied |
| `correction.transform` | `transform-skipped`; it has no `objectId` |
| `correction.create` | applied as a create; on a live address it replaces the state |
| `correction.update`, `gemistEvent` | applied as an update, the stored state is compared with `oudeWaarde` |
| `correction.update`, `inhoudCorrectie` | applied as an update, the stored state is compared with `foutieveWaarde` (a difference is an `oudeWaarde-mismatch`; `--repair` works as usual) |
| `correction.delete` | applied as a delete, giving a tombstone |
| `data: null` (annulled event) | `event-annulled`; skipped, marked processed |

A member that corrects the content of an earlier version (`inhoudCorrectie`) carries `prov:wasRevisionOf` pointing at the
versioned PURI of the corrected version (`corrigeert.time`). A `gemistEvent` has no such link, as there was no earlier version to revise.

**The version URI of a correction is provisional.** The `versieId` of the member is the one in `data` when there is one,
and otherwise the `time` of the correction event. An `inhoudCorrectie` whose `versieId` equals `corrigeert.time` also gets the
event `time`: otherwise it would replace the member of the faulty version, which was published and must stay. This may change
once it is confirmed which `versieId` a correction gets.

The schemas of the correction events are not known yet, so the shipped `contexts/config.json` has no entry for them. Such an
event is reported as `no-payload-context` and, because it has a `dataschema`, stays unprocessed: a later run with an updated
config picks it up. An event without a `dataschema` is also reported as `no-payload-context`, but marked processed.
[`fixtures/adres-corrections.json`](fixtures/adres-corrections.json) holds invented correction events;
`test/fixtures/config-corrections.json` maps their invented schema to the payload context.

### `--bootstrap` and `--repair`

Both fetch the history of an address from the GRAR API (so both need `GRAR_API_KEY`), and they are independent:
- `--bootstrap` fetches the history of an address that has no stored state.
- `--repair` fetches it only when an update's `oudeWaarde` does not match the stored state. `--repair` does not imply `--bootstrap`.
- The history that `--bootstrap` and `--repair` need is fetched at most once per address per run and shared by both. The history that `--address` fetches is separate and is not shared with that cache.

With `--repair`, the state is rebuilt in memory from the history events before the current one.
Members are written for history events that were never processed (the missed versions), the stored state is replaced
by the rebuilt one, and the current event is applied again. The first mismatch is still reported as `oudeWaarde-mismatch`,
and `state-repaired` reports the repair. If the mismatch remains, the history itself disagrees: it is reported again and
the event is applied without a second fetch. A history that cannot be fetched is reported as `backfill-failed`.

```bash
npm run address-versions -- --pages 59190 --repair
```

### `--simulate`

GRAR does not publish `x-jsonld-context` yet. `--simulate` shows how feed B finds the payload context if it did,
as `src/cli.js --simulate` does for feed A. Without it, the configured contexts are used. With it, they are ignored:

```bash
npm run -s address-versions -- --file fixtures/adres-edge.json --simulate x-jsonld-context --db /tmp/sim.sqlite --out /tmp/sim
```

`edge-2` has an unknown schema and is reported as `no-payload-context`. The summary shows
`"discovery": { "x-jsonld-context": 1, "none": 1 }`: one event found its context via the schema, one found none.

### Differences from the JSON version

Feed B used to read GRAR's JSON. Its output is the same on the fixtures, except for:
- An event whose `dataschema` has no payload context is not applied (`no-payload-context`). Feed B cannot see its
  `objectId` or attributes without the payload RDF.
- An IRI attribute with an invalid value is not applied at all, and is reported as `invalid-value`. Before, the valid items
  of a list were written. JSON-LD drops an invalid item silently, so the rest of the list would be incomplete.
- Two entries for the same `naam` in one event are reported as `duplicate-attribute` and neither is applied, because RDF loses their order.
- A missing `oudeWaarde`, `null` and `[]` are indistinguishable. An empty list counts as a clear.
- Members carry `cf:basisregisterseventtype` only with the extensions config.
- Some report details read differently: `oudeWaarde-mismatch` shows N-Triples terms, and `invalid-id` names the missing RDF field.

This changes the report counts in three cases:
- A geometry list in a different order is no longer an `oudeWaarde-mismatch`.
- An invalid value is reported once, at its event, and the old value stays in the state.
- An IRI attribute with an invalid value is not applied (see above).

A `--db` file made by the JSON version is refused, with the message to start a fresh one.

## Feed simulator

`src/simulate-feed.js` serves a simulated change feed with the headers GRAR is expected to add, so a pipeline (for example LDIO) can be tested against it before GRAR has them: `Link` (to the envelope JSON-LD context, served at `/contexts/envelope.jsonld`), `X-Page-Complete` and a strong `ETag` (with `304` on a matching `If-None-Match`).

```
npm run simulate-feed -- --fixtures fixtures/adres-events.json [--port 8090] [--page-size 100] [--host 127.0.0.1]
npm run simulate-feed -- --proxy adressen [--port 8090] [--host 127.0.0.1]
npm run simulate-feed -- --fixtures fixtures/adres-events.json --no-link   # no Link header, as the feed is today
```

The first serves pages from local event files (sorted by `id`); the second forwards to the staging feed with `GRAR_API_KEY` and adds the `Link` header. Pages are at `/<feed>?pagina=N`. The `Link` URL uses the `Host` of the request, so a container can reach it as `host.docker.internal:8090`. The simulator listens on `127.0.0.1` by default. Where
Docker containers cannot reach the host's loopback (for example Docker in WSL), use `--host 0.0.0.0`; in proxy mode
anyone who can reach that address then fetches the feed with your `GRAR_API_KEY`, so only do this on a trusted network.

## Feeds in LDIO

`ldio/` runs both feeds for all seven object types (adres, gebouw, gebouweenheid, gemeente, perceel, postinfo, straatnaam)
with the generic LDIO components, and publishes them to a local OpenLDES LDES Server. Every event stream has a paginated
view `paged`; [`RUN.md`](RUN.md) lists them.

| Feed | Pipeline | Event stream | Member |
|---|---|---|---|
| A: changes | `feed-a-<object>-events.yml`: `Ldio:CloudEventsHttpIn` → SPARQL → `Ldio:HttpOut` | `<object>-events` | one CloudEvent, `urn:basisregisters:grar:wijziging:<object>:<event id>`; its payload stays one `rdf:JSON` literal in `ce:data` |
| B: versions | `feed-b-<objects>.yml`: `Ldio:CloudEventsHttpIn` → `Ldio:CloudEventsPayloadParser` → `Ldio:ChangeEventVersionCreator` → SPARQL → `Ldio:HttpOut` | `<object>-versions` | one full OSLO version of the object |

The streams use version ingestion: `ldes:versionOfPath dcterms:isVersionOf` and `ldes:timestampPath dcterms:created`.

[`ldio/TRANSFORMATION.md`](ldio/TRANSFORMATION.md) follows one real address event through every step of feed B, from the feed to the member.
The envelope context is the `envelope-context` of the input ([`contexts/envelope.jsonld`](contexts/envelope.jsonld)), not a
`Link` header: the CloudEvents context PURI on w3id.org is not available yet.

**The pipelines read the real staging feeds, from page 1.** They need a GRAR API key, and a full replay takes hours and a
lot of disk space (see the replay rate below). Put the key in `ldio/.env`, next to `docker-compose.yml`, as
`GRAR_API_KEY=<your key>` (gitignored). To run fewer feeds, move the pipelines you do not need out of `ldio/pipelines`.
The payload contexts are configured for the staging schemas only: for production, change the feed `url` and the
`payload-contexts.*.dataschema` values, otherwise feed B gives no versions.

```
# Clone LDIO changes
cd ..
git clone https://github.com/smessie/Linked-Data-Interactions
cd Linked-Data-Interactions
git checkout feat/cloudevents-change-feeds

# Build the image and start the stack
cd ../grar-changefeeds-ld
bash ldio/build-ldio-image.sh                       # ldio-local:dev from ../Linked-Data-Interactions (never pushed)
docker compose -f ldio/docker-compose.yml up -d     # Postgres, LDES Server, ldes-init (event streams + views), LDIO
docker compose -f ldio/docker-compose.yml logs -f ldio
npx ldes-client --follow http://localhost:8080/adres-versions   # localhost, not 127.0.0.1: the IRIs in the stream use that host name
docker compose -f ldio/docker-compose.yml down -v
```

Rebuild the image after every change of the LDIO branch: with an older component the versions can miss their attributes
without an error.

To test with the [feed simulator](#feed-simulator) instead of the real feed, keep only `feed-b-adressen.yml` in
`ldio/pipelines`, set its `url` to `http://host.docker.internal:8090/adressen` (do not commit this), and start the
simulator before the stack. `docker-compose.yml` still wants a `GRAR_API_KEY`; any value will do then.

```
npm run simulate-feed -- --fixtures fixtures/adres-events.json   # add --host 0.0.0.0 on WSL
node ldio/compare.js                                # members vs test/golden/adres-events.nt
```

The LDES Server puts new members in the view after about ten seconds; before that, `compare.js` reports them as missing.

- `build-ldio-image.sh` copies the monorepo's working tree (without `.git` and `target/`) to `~/.cache/ldio-local-build`
  and packages it there with Maven in Docker: in a cloud-synced folder (iCloud "Documents") the jar plugin fails on the
  bind mount with "Resource deadlock avoided".
- The LDES Server image is `openldes/ldes-server:4.2.3`: no 3.5.x release tag of it exists on Docker Hub (only 4.x, and
  3.5.x snapshots under the old `ldes/` organisation), and 4.2.3 is the current release. Fetch, ingest and admin
  share port 8080 (`http://localhost:8080`); LDIO is on `localhost:8081`. LDIO's state (cursor and object states) is in
  its own database `ldio` in the same Postgres, with `keep-state: true`.
- The LDES Server writes absolute IRIs on its host name `http://localhost:8080` (`ldes-server.host-name` in
  `ldio/ldes-server.config.yml`; relative IRIs broke N-Quads and the ldes-client). Read the stream on that host name:
  `npx ldes-client http://localhost:8080/adres-versions` gives every version (LDES 1.0, members by CBD). With
  `http://127.0.0.1:8080` the client finds no `tree:view`, because the IRIs in the stream name `localhost`. On
  10/12/2026 (when the stream was still called `adresversies`) ldes-client 0.6.2 read the 31 versions of `staging-adres-200357-history.json`, equal to the golden members.
  On 15/12/2026, with `--follow`, it also emitted a version that LDIO published while the client was running. With
  `http://127.0.0.1:8080/...` (stream or view) it stops with "No applicable tree:view found".
- The simulator listens on `127.0.0.1` by default; Docker Desktop for Mac reaches it as `host.docker.internal:8090`.
  On WSL, start it with `--host 0.0.0.0` (see [Feed simulator](#feed-simulator)).
- `ldes-init` (the same `ldio/init-ldes-server.sh`, also usable by hand) creates the event streams before LDIO starts,
  so the first versions are not refused with a 404. (`Ldio:ChangeEventVersionCreator` saves an object's state only
  after the output accepted the version, so a refused version is retried when the page is read again.)
- The pipeline values are written out: `${VAR:default}` placeholders reached the components unresolved in this setup.
- The SPARQL component is registered as `Ldio:SparqlConstructTransformer` (its docs page is titled SparqlConstruct).

**Mapping.** The context of each object ([`contexts/<object>-versions.jsonld`](contexts/)) already maps every attribute to its
final predicate, for example `huisnummer` to `adres:huisnummer`. `sparql/<object>-versions.rq` then checks every value
against its value kind (string, boolean, http(s) IRI, or a geometry with one `geo:gmlLiteral`; a value of the wrong kind is
left out, where the prototype keeps the previous value and reports `invalid-value`), types the version (a tombstone stays
`as:Tombstone` with `as:deleted` and gets `as:formerType`), and puts the identifier parts on an `adms:identifier` node. For
adres, gebouw, gebouweenheid and gemeente a first query, `sparql/<object>-versions-anker.rq` (with `infer: true`), adds one
blank node for the position, geometry or name. It is needed because a CONSTRUCT template blank node (and `BNODE(...)`) is
new for every solution: one query gave one position node per attribute.

The member IRI is `{naamruimte}/{objectId}/{versieId}/{eventId}`, where `{eventId}` is the `id` of the CloudEvent.
`Ldio:ChangeEventVersionCreator` makes it (`event-id-in-version-iri: true`). The event id is there because several events of one object can have the same `versieId`, and the LDES Server ignores a member
whose IRI it already has. In the first five pages of the staging `postinfo` feed (500 events, 107 objects, read on 23/12/2026)
all events of an object share both the `versieId` and the event time.

**Check.** `ldio/compare.js` reads every page of the `adres-versions` view and compares each member with the golden member of
the prototype up to blank node labels (RDF canonicalisation). The golden members are first rewritten to the member shape of
the pipeline (`toPipelineShape`): the event id in the IRI, `dcterms:created` instead of `prov:generatedAtTime`, the identifier
parts on `adms:identifier`, `adres:busnummer` instead of `adres:Adresvoorstelling.busnummer`, and `http:` instead of `https:` in
the `locn:` namespace. The script also checks that the blank nodes of a member are referenced once and that it has an
`xsd:dateTime` timestamp, and exits 1 on anything else than these intended differences:

- `cf:basisregisterseventtype` is not produced: it is a GRAR envelope extension, and the generic components carry
  nothing from it;
- the golden file's event stream description and `tree:member` triples are not member content (the LDES Server
  publishes its own).

A content correction links to the member it corrects with `prov:wasRevisionOf`, from `corrigeert.time` (the `versieId`) and
`corrigeert.id` (the event id).

Result on 23/12/2026 (LDI `feat/cloudevents-change-feeds` @ 07992347), with the member comparison of `compare.js` on the
output of the pipeline (no LDES Server in between): `adres-events` (1 member), `staging-adres-200357-history` (31),
`staging-adressen-pagina-59190` (50), `adres-tombstone` (3) and `adres-corrections` (7) equal the golden members, with only
the intended differences above and one more: event 8006 corrects a version and reuses its `versieId`. The prototype then uses
the event time as `versieId`; the pipeline keeps the `versieId`, as the event id already makes the IRI unique. The 31 members of `staging-adres-200357-history` were also loaded into an LDES Server
4.2.3, where `node ldio/compare.js` exits 0. For `adres-corrections` the pipeline also mapped the fixture's test schema
`https://example.test/schemas/adres-correctie.json` to `contexts/adres-versions.jsonld` (a copy of the pipeline, not
committed). The other six feed B pipelines and all feed A pipelines were run with synthetic events that follow the published
schemas (a create, an update and a delete each); an LDES Server set up with `init-ldes-server.sh` accepted their members.
They were not run on the real feeds, except `postinfo`: its first 500 staging events gave 500 members.

**Replay rate (measured on 9/12/2026 with the address feed B pipeline only, not tuned).** Proxy simulator on the staging `adressen` feed from page 1, the stack above on
Docker Desktop for Mac, state in Postgres, rate read from LDIO's cursor every 30 s. The 10-minute limit came before
2000 pages: in 607 s (first to last sample) the cursor went from page 14 to page 371, **357 pages = 35,700 events:
about 59 events/s, 35 pages/minute**. The rate falls as the state grows: about 62 pages/min (≈100 events/s) in the
first 30 s, 22 pages/min (≈37 events/s) in the last, with about 37,000 objects in the state. At the end (page 419,
≈41,800 events) the LDES Server held 41,814 members; LDIO logged no warning or error. On sampled pages (1, 50, 200,
400) every member had one IRI subject, single-use blank nodes, an `xsd:dateTime` timestamp and one `adres:positie`.
The slowdown came from the state store, which kept every object it had seen in Hibernate's persistence context.
After that fix (LDI `feat/cloudevents-change-feeds` @ 47396be5) an 8-minute run on the same feed stayed flat at **about
84 pages/min (≈140 events/s) from 13,000 to 65,000 objects**: 647 pages and 64,680 objects in 8 minutes, with no error.
At that rate a full replay of the feed (~59,000 pages) takes about 12 hours.

## Layout

```
contexts/   envelope.jsonld, wijzigingen-payload.jsonld (all seven change-feed schemas), basisregisters-extensions.jsonld,
            config.json, config-with-extensions.json; <object>-versions.jsonld (payload contexts of the LDIO feed B pipelines)
src/        config.js (context configuration), rdf.js (JSON-LD → quads), discover.js (finding the payload context), simulate.js (discovery demos),
            fetch-page.js, summarize.js (Turtle + summary), cli.js,
            event-rdf.js (events → RDF for feed B), address-versions.js (address versions CLI)
src/address-versions/   state store (SQLite, N-Triples), event fields (RDF accessor), mapping table, event rules,
                        members, Turtle export, verification
test/       node:test suites for envelope, payload, discovery, fetching and CLI, and for address versions
            (rules, members, store, processing, export, verification and CLI)
fixtures/   real staging events (address feed), synthetic edge cases, and a copy of GRAR's address schema
ldio/       feed A and B in LDIO: docker-compose.yml, pipelines/, sparql/, eventstream/, image build, init and compare scripts
```

## Status

This is a proof of concept. The contexts are hand-made. The final publication is meant to go through
the OSLO Toolchain, and a JSON-LD context for the `Link` header must come from there.
GRAR does not yet publish a way to discover the payload contexts.

## License and copyright

The code and contexts are licensed under the [EUPL-1.2](LICENSE). EUPL © Vlaamse Regio.

The files in `fixtures/` contain data from the staging environment of the Gebouwen- en Adressenregister
(GRAR) API: events and the published JSON Schema. GRAR's address data is published under the
[Modellicentie Gratis Hergebruik](https://www.vlaanderen.be/digitaal-vlaanderen/onze-diensten-en-platformen/open-data/voorwaarden-voor-het-hergebruik-van-overheidsinformatie/modellicentie-gratis-hergebruik).
Bron: Digitaal Vlaanderen.
