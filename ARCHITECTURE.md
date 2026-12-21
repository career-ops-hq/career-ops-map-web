# How an employer reaches career-ops Map and MCP

An employer suggestion is a link. A published job is a verified record with a stable identity. The system keeps those two facts separate so a visitor can suggest a company quickly, an operator can investigate unsupported sites later, and everyone can keep searching the previous edition during a change.

Start with [the data flow](#data-flow), [what counts as published](#what-counts-as-published) or [the release checklist](#release-checklist). For a clean checkout, [run the demo](README.md#run-locally). No production data or accounts are needed to change the interface.

## Data flow

```mermaid
flowchart TD
    form["Map form and CLI"] --> inbox["Private link inbox"]
    inbox --> review["Resolve employer and verify the exact board"]
    proposals["Community proposals and discovery"] --> review
    rules["Registry pins, exclusions, withdrawals"] --> review
    review -->|Unresolved| hold["Private review or suspension"]
    review -->|Forward a link| referral["Check current core and pending proposals"]
    referral -->|One acknowledged batch| registry
    review -->|Eligible| turn["Bounded reads by provider and origin"]
    turn -->|Partial, refused or ambiguous| hold
    turn -->|Complete| cards["Stable cards and source evidence"]
    cards -->|Approved fast path| delta["Signed Map supplement"]
    delta --> web["Search on each Map replica"]
    cards -->|Proposed source| registry["Registry admission and canonical collection"]
    registry --> edition["Closed joined publication"]
    edition --> api["Official MCP and its search index"]
    edition --> merge["Reconcile supplemental sources and build Map"]
    merge --> web
    cards -->|Reviewed rehearsal| trial["Private joined candidate"]
    trial --> testmap["Isolated Map readers"]
    trial --> testmcp["Registry server with local search store"]
    testmap --> compare["Compare the same posting IDs"]
    testmcp --> compare
```

Only the registry can admit a source to the official catalog. A local rehearsal builds both readers from one candidate to test the integration before a deployment. The optional fast path can give Map users an approved employer ahead of the next closed catalog. The two paths have different evidence and can finish at different times.

### What counts as published

| Claim | Minimum evidence | What it allows |
| --- | --- | --- |
| Received | The host persisted a cleaned link or recognized a previous submission | Acknowledge receipt, even if the careers page cannot be resolved |
| Known board | The receiver matched an existing registry entry | Recognize the employer and offer a search by name. An alias or a board without current openings can return zero matches. |
| Referred | The registry owner acknowledged the exact handoff | Reconcile individual boards with the core registry and the next reader pin |
| Eligible to read | Exact board identity, current pins, allowed endpoints and no applicable veto | Read within the approved turn and provider limits |
| Read | Complete board response, listing checks and stable source and posting IDs | Private review, including an explicit empty or held outcome |
| Ready in a rehearsal | A sealed candidate, fresh Map searches on separate readers and searches plus job detail lookups in the private MCP | Show a comparison to the owner |
| Visible on Map | A verified release that the serving replicas actually return through ordinary search and the company route | Mark the Map receipt ready for that edition |
| Admitted by the registry | The responsible registry process accepted the exact source | Include it in a canonical collection subject to the source policy |
| Visible in the official MCP | Stable official status around working searches and exact posting lookups for the approved handoff | Record the MCP acknowledgement independently |
| Consolidated | The next closed edition demonstrably covers the source and compatible postings, including changes and withdrawals | Retire the corresponding supplement after confirming the new readers |

An HTTP success, an uploaded file, a nonzero result count or a pull request alone cannot establish any subsequent claim. A visitor never needs to keep the page open to make a durable link survive.

### Following an employer on the hosted map

The December 2026 release connects the public site to the [intake bridge](intake/bridge/README.md). The web form and compatible CLI clients use the same host endpoint. Running the demo from this repository uses examples and leaves the hosted inbox alone.

| Step | Where it runs | What a visitor can rely on |
| --- | --- | --- |
| Save the link | Site on Vercel and a private Blob inbox | A cleaned public address persists across tabs and deployments. An existing address keeps its first receipt. |
| Follow progress | Host, Cloudflare Worker and D1 | The browser opts in with an HTTP header. It sends its progress ticket in a POST body. A client without receipt support keeps the original response shape. A missing notification can be recovered from storage. |
| Check the employer | A private collector on the operator's machine | The collector pulls work over an outbound connection. It checks user requests before the next discovery step. A running provider request can finish first. |
| Read listings | Provider adapters on the collector | Incomplete, unavailable and ambiguous boards stay in review. Only accepted listings with stable references can appear in search. |
| Prepare the profile | Collector and local artwork cache | Reuse existing artwork first. A verified domain, remaining budget and a recorded reservation are required for an optional paid kit. A missing image must never hold up a job. |
| Serve the jobs | Signed, cumulative supplement in private object storage and Map replicas on Vercel | A separate visitor can search, open and share the new employer after readback succeeds. Most additions leave the large base files unchanged. |
| Incorporate the source | Registry review, official collection, MCP and the next Map build | The registry owner checks the original source. Opening a pull request, accepting a link and serving a posting are separate milestones. |

The hosted collector keeps an append-only record of milestones and a resumable state for each link. A retry can check an existing publication without revisiting the employer or buying the kit again. The owner dashboard uses counts, durations and stage names. It does not expose the inbox, progress tickets or deployment credentials.

The registry handoff closes at 23:00 UTC. Pending eligible links roll forward when a batch fills. The public inbox and independently discovered sources travel in separate files. The former contains a UTC hour, a public board address and its intake class. The latter must include a public citation. Neither route proves who operated a device. Deduplicate across both by normalized source key and address, including already reserved deliveries. A send without a confirmed response requires reconciliation before any resend. [Historical handoffs](intake/bridge/day-cut.mjs) can be checked against the exact earlier file digests and any independently verified keys.

The official MCP reads the admitted registry and its own closed publication. The hosted MCP has no public Map supplement reader. Keep the supplement across midnight until the next publication can account for its jobs, subject to withdrawals and expiry. Check both destinations separately. The [release checklist](#release-checklist) applies again when changing the base. The date on Map identifies the edition in use. A midnight clock tick or a successful upload cannot advance it.

For a board admitted by the registry, create a fresh [official reader](intake/bridge/official-reader.mjs) for each [receipt check](intake/bridge/registered.mjs). Pass its `readVersion` and `call` functions to `checkRegisteredMcp` with the approved board and its current reservation. The [observer](intake/observe-mcp.mjs) checks the serving catalog before and after the search, follows all result pages and compares the full posting records by ID. The reader calls only the public status and read endpoints. The verifier can acknowledge a board only after those checks pass. An incomplete page, a different catalog generation or a missing posting keeps the MCP receipt unconfirmed. Keep the receipt and operator logs private.

### A search during a release

The entry document, the employer pages and the edition probe need a single short cache lifetime across the host and the Map origin. Fingerprinted static assets keep their own cache policy. Do not cache an old entry document again at the external rewrite. A stale search can otherwise request positions from the previous edition.

On a confirmed edition change, the client can reopen the public search once, preserving its shareable filters. Result positions have meaning only within the edition that issued them. An abandoned request must never put the next query into a retry delay. Verify a warm page as well as a fresh visit. Open the employer, check a job, clear its filter and run a different search in the same tab. Check that the first query cannot overwrite the second one.

## Ownership and storage

| Boundary | Data and responsibility | Code or contract |
| --- | --- | --- |
| Browser | Search, shortlist and receipt tokens on the device. Renders actual intake phases and elapsed viewing time. | [Form](public/intake.js), [saved searches](public/personal.js) |
| Host application | Accepts a public employer link, sanitizes it and persists it in a dedicated private inbox. Owns the form and CLI endpoints. | [Gateway adapter](intake/bridge/gateway.mjs), [host setup](intake/bridge/README.md#connect-a-private-host) |
| Private Worker and D1 | Receipts, link and work digests, revision, lease, expiry, state and independent publication evidence. No ATS work in a page request. | [Worker](intake/bridge/worker.mjs), [schema](intake/bridge/schema.sql) |
| Operator machine | Private import ledger, employer resolution, bounded board reads, reviews, corrections, artwork, candidate data and release preparation. | [Intake guide](intake/README.md), [bounded turns](#one-bounded-collection) |
| Canonical registry | Platform readers, source keys, job cards, admission, stop lists, ontology, joined publications and rollout receipts. | [Registry integration](intake/registry.mjs), [policy](intake/registry-snapshot.mjs), [catalog boundary](catalog-source.mjs) |
| Official MCP | The registry server uses its published search store and catalog to answer tool calls. The operator's progress database is a different database. | [Official observation](intake/observe-mcp.mjs), [handoff confirmation](intake/bridge/registered.mjs) |
| Private release store | Immutable signed, cumulative Map supplements and an active pointer scoped to a matching base. | [Publishing and storage](intake/SHARED.md) |
| Map origin | Immutable local search and brand indexes plus an optional verified supplement. The public origin can be deployed independently of the catalog owner. | [Build](prepare-map.mjs), [origin deployment](deploy/origin/README.md), [search](catalog.mjs) |
| Static atlas | Versioned map tiles and route data, independent of job and receipt storage. An edition-specific menu links work locations to the available travel data. | [Atlas](experiments/terrain/README.md), [menu renewal](experiments/terrain/build/renew-menu.mjs) |
| Owner dashboard | Private operational aggregates, controlled trials and read-back of a candidate. | [Operator dashboard](intake/dashboard/README.md) |

Keep the intake inbox, signed releases, usage aggregates and search databases separate. In a hosted setup the application may run on Vercel, the private inbox and releases may use separate private Blob stores, and the atlas may use Cloudflare Pages. Service names describe deployment boundaries. A checkout does not provision them, enable a Worker, or bind a project to Git.

## Identity rules

- A link is a lead. A company can have multiple job boards, hostnames and regional tenants. A company name, logo or domain cannot be used to merge their feeds.
- Use the registry's board parser and key. Preserve regional coordinates and the exact canonical URL. Verify both on reimport. A normalized key alone can hide a case or spelling change. Conflicting claims remain in review.
- A posting has a stable `jc_` reference. Map stores the 12-byte suffix in `posting.ref`. Map row numbers are local to an edition. Resolve a reference again after a rebuild before opening a posting. Never persist a row number as a cross-edition identifier.
- Company identities, slugs and redirects serve navigation. For an exact search use the employer identity as well as its display name. A similar name is insufficient to validate a new board.
- One posting can have several workplaces. City counts, country counts and channels are not additive. A raw listing count can also differ from a count of distinct URLs. Never infer a precise workplace from a remote eligibility tag.
- Each consumer advances its own checkpoint after it verifies its own evidence. Acknowledgements for an old revision must never unlock its replacement.

Keep bookmark identity distinct from posting identity. The [browser shortlist](public/selection-store.js) currently stores the original public link chosen by the visitor and removes campaign parameters from its local key. A provider can change the destination while retaining a posting ID. A snapshot can outlive that URL. Count URL changes among retained IDs during a refresh and test a browser upgrade with existing saved searches. Do not silently substitute a similarly titled job or send a visitor's saved list to the registry to repair it.

### Who can trigger work

A form uses `POST /api/v1/companies` on the host. A stored link remains reviewable if the optional receipt service is unavailable. The receipt is opaque and checked via a JSON body. Avoid tokens in access logs, URLs and shares. The gateway chooses the channel. If an older inbox contains web and CLI links together, report a combined channel unless an independent receipt proves the origin.

The operator imports a finite page range and checks its checkpoint. [Import](intake/import-leads.mjs) and [resolution](intake/resolve.mjs) run on private data. Discovery may follow an employer's public careers link to a supported board. An unknown platform, ambiguous owner, absent evidence or unavailable page stays in review. A registry withdrawal or exclusion takes priority over a positive suggestion from any channel. A refusal must not be retried through another hostname or discovery channel.

An eligible target is tied to a revision and a short lease. [Studio](intake/bridge/studio.mjs) routes the work and [the operator](intake/bridge/operate.mjs) publishes an approved result. The progress UI uses the actual server state. `queued`, `finding`, `checking`, `mapping`, `branding`, `indexing` and `publishing` describe work that can still fail. `review`, `empty`, `paused` and `excluded` describe different outcomes. `ready` requires a Map proof. `mcp_edition` is separate. A partial response, timeout or failed location lookup never justifies deleting the whole employer.

## Forwarding a link without reading a provider

When the registry owns collection, use the [offline referral runbook](intake/REFERRALS.md). This path needs only a public employer link. It can cover systems outside the Map fast readers. A proposal here grants no collection or publication rights. Preserve the difference between a visitor submission, a discovery with a public source, and an existing community pull request.

The operator checks three different versions. Each answers a separate question.

| Version | What it establishes |
| --- | --- |
| Pinned reader input | Which systems the registry validated, including withdrawals and stops |
| Current core commit and reviewed open proposals | Whether another channel already handled or proposed an account after the pin |
| Published edition and any active supplement | Which boards and offers are already covered by the serving data |

A new merge can appear in the second row before it reaches either of the others. Recheck all three before delivery. A merge alone must never switch a receipt to `ready`. Match the exact account, site and region, preserving holds even if a newer tree drops a row. A public board address and a stable registry key must agree in both the individual and grouped imports.

The [day ledger](intake/registry-ledger.mjs) records at most one combined reservation per UTC day. Preparation, reservation, receipt and publication are distinct events. If interrupted after reservation, recover the same [private export](intake/referral-package.mjs) and reconcile its digest with the recipient. Rebuilding the data or deleting history cannot resolve an uncertain handoff.

## One bounded collection

Use a private working directory and a trusted registry checkout. [Prepare the source directory](intake/README.md#run-with-a-real-local-catalog) from the exact closed publication. The existing supervisor and the separate turn command serve different use cases. Keep a single owner of provider requests. Never run two independent collectors against the same queues.

1. Reconcile all known inputs before making a plan. Resolve channel receipts against the pinned registry and both the base and active supplemental sources. Preserve all vetoes. [Discovery](intake/discovery-turn.mjs) gives represented channels a turn. [Proposal planning](intake/proposal-turn.mjs) rejects incompatible URL and key claims and removes previous attempts and suspensions.
2. Run the operator's plan command on that reviewed input. It checks the source directory digest and current registry decisions. It returns counts and a digest over the input, pins, history and plan. It can initialize the private journal, but sends no provider requests.
3. Review the counts and sources. An explicit run recomputes the plan, requires the same digest, and records the attempt before transport. Changes to the registry, decisions, budget or previous attempts invalidate an old plan.
4. The [collector](intake/provider-round.mjs) limits a wave to two distinct providers. The [budget](intake/provider-budget.mjs) counts actual dispatches, including policy checks, and enforces a three-second floor per provider and origin. A stricter provider rule always wins. A refusal or applicable suspension stops further work for that provider and origin. The [journal](intake/provider-journal.mjs) retains the stop between processes.
5. The operator reviews finished readings. `review.json` means the batch reached review. It grants no publication permission. Unexpected termination can leave partial files and spent attempts. Diagnose and reconcile them before any future run. Never reset history to make an old plan appear unused.

### Operator input and commands

[The command](intake/operator-turn.mjs) reads a trusted JSON manifest created after private triage. It is not a public ingestion endpoint. Use UTC timestamps such as `2026-03-08T12:15:00.000Z`. Generate them when preparing a plan. A plan expires after two hours at most. A run is bounded to 15 minutes or the remaining lifetime, whichever is shorter.

| Input | Meaning |
| --- | --- |
| `id`, `issuedAt`, `base` | A new short local turn name, UTC issue time and the full SHA-256 of the joined index header |
| `limit`, `maxRequests` | Between 1 and 30 boards and a separate cap between 1 and 144 outbound requests |
| `present` | Additional exact source keys already covered outside the full directory. Supply an empty array only when none are active. |
| `rows` | Up to 5,000 complete triage decisions. Each carries `id`, `key`, `url`, `channel`, `receivedAt` and `decision`. Use the private planner's definitions for noneligible inputs. |

```sh
umask 077
# The owner provides the two trusted repositories and prepared directory.
# Keep TURN_STATE private and reuse it across turns.
mkdir -p "$TURN_STATE"
node intake/operator-turn.mjs plan "$INPUT" "$MAP_INTAKE_DIR/sources.sqlite" "$TURN_STATE"
# Only after review, with the exact digest printed by plan
node intake/operator-turn.mjs run "$INPUT" "$MAP_INTAKE_DIR/sources.sqlite" "$TURN_STATE" "$PLAN_DIGEST"
```

The digest binds the reviewed input to this run. It is not authentication. Restrict write access to the manifest, journal, operator directory and trusted checkouts. The process does not schedule future collections, send a PR, admit an employer, contact candidates, spend branding credits or promote a release.

### Closing a review without another ATS request

Keep `plan.json`, `review.json` and the completed reading files together under `$TURN_STATE/<id>/`. Each review pins the bytes of its plan. The `review` array records individual outcomes. `reviewCount` preserves the number of inputs deferred to human review at planning time. An interrupted turn or an older review without the plan digest cannot authorize a build. Keep those records for investigation. Never invent missing digests, erase provider holds or refetch to make a review pass.

After checking the employer, board, policy and postings, the operator writes a private UTF-8 JSON decision, mode `0600`. [The selection reader](intake/turn-readings.mjs) accepts only the explicitly reviewed pairs. In a `v1` decision every turn uses the same parent. A decision covers at most 30 distinct boards in total. Replace each placeholder in this example with evidence from the reviewed turn.

```json
{
  "kind": "map-local-decision-v1",
  "base": "<64 hex characters from the trusted joined index>",
  "map": "<24 hex characters of its closed Map projection>",
  "active": "<24 hex characters from the operator trial pointer>",
  "day": "2026-03-08",
  "turns": [{
    "id": "sample-turn",
    "signature": "<plan signature from the authorized run>",
    "reviewDigest": "<SHA-256 of the entire final review.json file>",
    "selected": [{
      "key": "board\nworkable\n\nexample",
      "sha256": "<the exact completed reading digest from the review>"
    }]
  }]
}
```

Use the real review day. It does not set a posting's age. A bare trial pointer has `id` and `base` equal to the closed Map edition. Never substitute a bare pointer for an active supplement. Pass the operator's private directory, the Map editions directory and the directory containing the pinned catalog's `index.json`. The [rehearsal command](intake/rehearse-turn.mjs) reads the same local registry and employer checkouts as collection.

```sh
node intake/rehearse-turn.mjs check "$DECISION" "$TURN_STATE" "$MAP_INTAKE_DIR" "$MAP_EDITIONS" "$JOINED_PARENT"
# Inspect both groups, counts and parent. Use the exact decision returned by check.
node intake/rehearse-turn.mjs stage "$DECISION" "$TURN_STATE" "$MAP_INTAKE_DIR" "$MAP_EDITIONS" "$JOINED_PARENT" "$NEW_DIRECTORY" "$DECISION_SHA256"
```

`check` writes no candidate. `stage` rechecks the input, eligibility, original first sightings and the registry import round trip, then uses the registry writer. Choose a new directory outside the input trees. The output is a private catalog. Neither command changes the Map pointer, accesses an ATS, submits proposals or publishes to the MCP. Keep older editions, branding and decisions separate so the next run can verify the old state.

### When a daily publication overtakes a review

The official service may still answer searches during an update. Once the parent changes, stop the old promotion. Retain the old evidence and the provider journal. Check the next closed publication against the live service, build the matching Map edition and [consolidate a copy of the active supplement](intake/SHARED.md#4-consolidate-against-a-newer-closed-edition). Record which boards the base absorbed, which are still present in the supplement and which need review. Never copy missing jobs directly from yesterday's catalog.

Use `map-local-decision-v2` only when a new set of boards is ready **and** a reviewed subset from the direct parent must accompany it. Keep the `v1` top-level fields, change `kind` and add exactly one `carry` object. Every turn has the shape shown above. The two groups share one private evidence directory.

| Field | Evidence |
| --- | --- |
| `base`, `map`, `active` | Current joined digest, its closed Map projection and the exact active supplement after consolidation |
| `turns` | At least one turn collected against the current digest |
| `carry.base`, `carry.map` | Prior joined digest and the closed Map edition identified as the direct parent in the current manifest |
| `carry.turns` | One or more earlier turns with an explicit subset of their original pairs. No repeated turn ID or board key across groups. |

Two independent records support a carried board. Its sealed turn proves when it was acquired. The verified supplement on the new base proves its employer binding and complete card set still agree after restoring the first sightings. A missing record, a changed card, a conflicting source or a stale policy stops staging. An earlier approval cannot authorize an additional request to a paused provider.

The original reading must be strictly after the prior cutoff and at or before the new cutoff. The age limit at the new cutoff comes from `max_reading_age_hours` in the new `join-summary.json`. It must be an integer from 1 to 168. There is no fallback. Only fresh boards can advance the writer clock. A carried job retains its original observation date.

Use the same `check` and `stage` commands above. For `v2` the returned `decision` binds the decision bytes, both closed manifests and the age policy. Recomputing a hash of the JSON file alone would lose those checks. Review `carriedBoards` and `carriedJobs` as subsets of `boards` and `jobs`. Never add them twice. Without a fresh turn, keep the reconciled layer separate and leave the joined publication alone.

### What each check proves

| Check | What must hold | What a failure means |
| --- | --- | --- |
| Before staging | Every fresh observation is later than the pinned parent. Each carried observation passes the prior window and the independent supplement check. Compare all supplied UTC fractional digits. | A newer board cannot make an earlier one current. Reconcile against a fresh parent and review the affected sources. |
| After preserving history | The latest prepared first observation still advances the parent's millisecond clock. An older verified date may be retained by ID. | Nothing in this selection can advance the writer. Leave the existing release in place. Never move a timestamp to force a build. |
| During staging | Source keys, posting IDs and normalized posting paths do not overlap. Every parent shard is checked, even those with no additions. | Inspect any repeated or withdrawn posting, including links found under another ID. Reject the entire attempt on ambiguity. |
| Before switching readers | The real publishers still advertise the reviewed parent, versions and source policy. | The private decision describes an older snapshot. Repeat reconciliation before proceeding. |

For comparison a posting path is the URL origin plus its path with a single trailing slash removed. Query strings and fragments cannot establish distinct identities. This conservative comparison can hold a legitimate pair of listings for review. It never substitutes the comparison key for the original application link. The [staging tests](test/intake-candidate-catalog.test.mjs) cover collisions on other shards and exact byte preservation. The [turn tests](test/intake-rehearse-turn.test.mjs) exercise stale observations and restored dates.

### Check coverage before the first reading

The [optional inbox summary](intake/dashboard/README.md#track-a-delivered-batch-before-it-is-read) reports one batch, with its own observation time. An acknowledged batch can still be awaiting registration. The most recent verified reading may belong to an earlier batch. Track both separately. Keep proposed URLs, identities, holds by source and receipt material inside the operator environment.

Use the [reader assignment check](intake/reading-lanes.mjs) on the proposed board identities before a registry change. Pull the primary systems and separate shifts from the active reader configuration. Resolve collection names to the same provider identifiers used in source keys. For each proposal, pass a digest of its complete source key and its normalized provider. A separate shift belongs to the primary reader. If a collection also claims it, the tool counts one conflict.

Check both unassigned and ambiguous counts. One board without a reader and another with two readers can leave the total unchanged. Resolve those cases with the owners before making requests. Check retirement, stop lists, registry admission and the actual schedule separately. The output contains aggregate counts. It cannot grant access, alter the registry or tell a visitor that an employer is already searchable.

A signed manifest can be internally valid and still omit an employer admitted after it was prepared. Recompute pending first readings against the active registry, stop list and last reading per source whenever the registry changes. Before the turn, load the actual manifest with the reader's parser and apply its scheduling rules at the planned instant. If inputs move, discard the check.

Use [firstReadCoverage](intake/first-read-coverage.mjs) with four sets of validated source keys. Pass the pending sources, the selected batch, the selected sources due at that time, and the pending sources explicitly deferred by an independent policy. The pending count must equal the sum of ready, missing, delayed and deferred. Recurring readings cannot make up for a missing first reading. A missing or delayed key requires review by the owner of the batch. A deferral stays visible until its own turn.

The private dashboard keeps planned, running, closed and verified states separate. A clock can establish when a reading is due. Evidence of a launch must identify the batch that started. Use per-source results to distinguish an attempted reading from a complete one. Only show a verified posting count after the private Map edition and MCP results agree. An unknown count remains blank.

## From a reading to search

### The immediate Map path

For an independently approved employer, the [private publisher](intake/bridge/operate.mjs) can prepare a cumulative supplement. The [snapshot builder](intake/snapshot.mjs) writes only the supplementary postings, facts, brands, locations and indexes. A release manifest identifies its full base, predecessor, sources and format. Build away from live readers and verify the resulting files before advertising a release.

The operator signs the release for one environment. Readers verify the signature, version, base, expected build and content before adopting it. A conditional pointer update avoids replacing a concurrent release. Each replica keeps its last good reader until the new one is ready. [Replica probes](intake/replica-proof.mjs) must agree on the serving version, ordinary employer query, counts and company route. Only then can [receipt confirmation](intake/bridge/studio.mjs) mark the Map result ready. If a reader lags, check again without fetching the board again.

This path is small because the full catalog remains in place. Enforce [supplement limits](map-edition.mjs) and consolidate before capacity runs out. A supplement is bounded independently by 12,500 listings, 160 boards and a 64 KiB public directory. [Admission](intake/publication-capacity.mjs) reserves space for one more complete board before reading it. [Publication](intake/public-boards.mjs) measures the final bytes before signing. Never assume that the receipt of a link means the job is visible. At capacity, preserve the original receipt and confirm the current policy and both destination states before retrying. The 25-link submission limit and the 64 prior versions used for link repair are independent of these limits. A replacement must account for the prior board, its existing jobs and corrections. Do not append a second copy of the same employer feed.

### The canonical path

[Registry review](intake/registry-review.mjs) sends a proposed list through the registry's import and URL reconstruction code locally. It checks regional tenant keys, duplicate claims and exact address round trips. `accepted` here means the proposed coordinates can be reconstructed. Admission still requires the source's provenance, policy decision and the owner's actual process. A link and a date cannot supply a contributor signature, permission or a publication receipt.

The registry produces job cards and a joined index. The official MCP serves a catalog and a separate search index. Check the SHA-256 of the **final joined index header** against the official status and verify every referenced shard. Build time alone cannot identify a release. Keep code revision, catalog digest, index and card contract versions, role dictionary, exclusions and search generation with the evidence.

The [shared status check](intake/mcp-status.mjs) requires an available service, a valid digest and a search store in `ready`. The failure counters `unreachable`, `rows_missing` and `query_failed` and the skip counters `card_not_json` and `id_not_the_cards` must all be present. Every counter, including a new reason, must equal numeric zero. The [importer](refresh-catalog.mjs), [local server](intake/rehearse-store.mjs) and [company comparison](intake/dashboard/compare.mjs) use this same decision. Check both ends of a multi-page read. Reject a change of edition or generation even when both responses say `ready`.

A complete store confirms what the publisher included. It cannot show that every employer was read successfully. Compare coverage separately, including changes in excluded boards. Hold an unexpected drop for review. An absent source alone cannot establish that the employer closed every job.

### Keeping company links when the catalog catches up

The public registry can admit a board before the nightly reader sees a single opening. [Reconcile the receipt](intake/REFERRALS.md#prove-the-result) against the registry first. For a reviewed company, use the [company page handoff](intake/COMPANY-ROLLOVER.md) when its active listings reach the new publication. A receipt on its own has no authority to publish a company profile.

The [source check](intake/company-rollover.mjs) matches the full regional board key and derives fresh posting IDs from the closed catalog. The [identity check](intake/company-carry.mjs) preserves the approved company ID, canonical slug and previous receipt URL. The [staging step](intake/company-stage.mjs) works in a new directory, without contacting the employer or a logo service. It runs before a Map build fingerprints its inputs. The [binding check](intake/company-bindings.mjs) then verifies every expected posting and rejects unexpected assignments using the two SQLite indexes. Also exercise the actual page, old redirect and company search in the prepared reader.

Keep the previous edition and supplement available until this comparison passes. Reconcile any remaining boards separately before replacing the supplement. A company with no live opening can remain in the identity inventory without appearing in results.

A private pilot can see a job before the independent registry reader does. [Compare the two readings](intake/independent-reading.mjs) when both sources are complete and independently verified. Provide the original `previous` and `current` board envelopes and the joined catalog’s UTC `cutoff`. The result contains only a status, a posting count and a count of shifted observations. `later-observation` requires the same identities, links, job details and employer dates. Only the time of first observation may advance, up to the cutoff. Keep both records. A rollback, a missing posting or a content difference requires review.

Use this check to explain differences after a close. It cannot authorize publication or retirement of a live supplement. The [consolidation checks](intake/reconcile.mjs) still apply. When preparing a new candidate *before* a close, [preserve the verified earlier sighting](intake/candidate-readings.mjs) for unchanged jobs. Neither path changes the date the employer published the job.

### What changes when someone adds a company

A submission stores a lead. It does not rebuild a database, trigger a deployment or grant permission to fetch arbitrary links. A separate intake process can read a reviewed board, deduplicate its postings and produce two projections from the same receipt. A Map preview may serve the existing edition plus a small replacement supplement containing **all** pending boards. The paired MCP projection still needs admission to the actual registry and search store. A preview is never a public publication receipt.

Batch the expensive work. A new complete Map edition builds the catalog and its search and geography indexes once for the batch. The registry writer can reuse its previous search database and compare changes across the catalog. Measure that comparison separately from the cost of writing a new row. Reusing an identical checked edition should require neither another ATS read nor a fresh build.

To keep an unreviewed board link after consolidation, run [the community projection](intake/compact-edition.mjs) **after** the full catalog checks and before building the web bundle. Pass the sealed manifest, the digest of all accepted posting references and the corresponding groups. This creates a separate display edition. It retains the catalog, geography and slug files, and changes only the brand index and edition metadata. Never use this display edition as the registry or as the input to the editorial identity checks in `refresh-catalog.mjs`.

- [Validate the public profile and local artwork](intake/compact-profile.mjs). No logo service call is needed. Missing artwork falls back to initials.
- [Bind each posting](intake/compact-index.mjs) by its stable reference, employer, title and original URL in one transaction. Reject ambiguous identities, missing rows and mismatches. Keep `brands.community` separate from reviewed companies.
- [Build the community pages](company-community.mjs) after editorial recommendations. Keep these profiles out of the sitemap and preserve the original company ID and link. Test the restored container with the original URL, the `org` filter and a normal search. Compare every posting with the paired MCP reader and retain the previous edition until both readers agree.

### Measuring coverage without an ATS request

Match a batch against a verified publication with [registryPresence](intake/registry-presence.mjs). Pass `{dir, ...publication(dir)}`, the exact source keys and the registry's synchronous `sourceKey`. Presence, zero listed jobs, and a missing source are distinct outcomes. Reconcile all 256 source fragments, including empty ones, against the same pinned header. A source swap can leave the grand total unchanged. Check the original provider, region and account as well as the derived key.

To check a suspected recovery, compare three validated, closed SQLite catalogs in time order. [compareReturningPostings](intake/returning-postings.mjs) partitions all active IDs. [compareObservedPostings](intake/observed-postings.mjs) probes just a fixed cohort of up to 250,000 distinct posting IDs using the reference index in each catalog. An ID in the first and third editions but absent in the middle is a return. An ID absent from both earlier editions may still be an older posting. Keep the two-edition numbers below separate from this three-edition analysis.

Check the source reader bytes and regression fixture in the checkout used by the actual launch. The shared reader pin can stay constant when an individual adapter changes. Record the journal boundary, code revision, catalog digest and status observation independently. The [private dashboard](intake/dashboard/README.md#monitor-a-recovery-and-the-next-referral) can compare the catalog behind each public version. A fresh reader probe remains necessary to confirm ordinary searches and details.

Run [catalog-change.mjs](catalog-change.mjs) on two **trusted closed directories**. It reads local files and writes aggregate JSON to standard output. Save the result with the private review. Use a new report file for each comparison. The command validates every source and card shard and compares one matching pair of prefixes at a time, keeping memory proportional to the source directory and those two fragments.

```sh
node catalog-change.mjs "$PREVIOUS_JOIN" "$CURRENT_JOIN"
node catalog-change.mjs "$CURRENT_JOIN" "$CANDIDATE_JOIN"
```

The first comparison measures upstream changes. The second isolates this batch. Verify `from` and `to` against the reviewed digests. Check the aggregate and every provider in `bySystem`.

| Question | Read these fields |
| --- | --- |
| What happened to active cards? | `previous = common + lost` and `now = common + added`. A job that lists multiple cities still counts once. |
| What left? | `lost = withdrawn + disappeared`. Only `withdrawn` has an explicit transition to `not_listed`. An absent ID falls under `disappeared`. |
| What arrived? | `added = newIds + returned`. The latter were present but previously outside the active list. |
| Did source coverage change? | `oldBoards`, `boards`, `absent` and `appeared` count portals, including empty ones. `leftWithSource` and `addedWithSource` count active cards from disappearing or newly seen portals. These are subsets of the existing totals. |

For an additions-only candidate require zero missing portals, zero exits and the exact reviewed additions per provider. Independently check the posting content and employer identity through both readers. The [comparison tests](test/catalog-change.test.mjs) include a case where totals remain constant despite turnover. A validation error aborts the command without a usable report.

An upstream coverage loss and a successful additions batch can coexist. Record them separately in the release review. For a missing portal, match the **complete source key** against the collection journal up to the exact byte offset in each join summary. Compare the last complete count, the next reading, the reason for the stop and the actual reader revision. A registry checkout may differ from the code that performed the read. Preserve the affected inputs and the two reader fingerprints.

If a page had job titles but every row failed validation, try a fixture built from previously verified posting links with each reader. Check that the source, external posting IDs and original URLs survive. A fixture can isolate a parsing regression. It cannot prove a job is still open. Keep the affected boards in review until a permitted, complete collection confirms them. Never silently treat a missing feed as a verified empty board.

A first observation also affects the order of postings in the MCP search store. The registry publisher can reject an incremental plan if the corrected order runs out of available sequence numbers. In the 0.4 publisher, exit code 3 with a `no gap` diagnostic calls for a replacement database. Keep serving the last verified store. Build a separate store using the registry's replacement procedure and validate it through the tools before switching. Never edit sequence numbers, move the observation date or discard a job to make the incremental plan fit. Record the full build time separately from the employer read and the Map supplement time.

When planning capacity, separate genuinely new observations from older ones being consolidated. The former can often append. The latter may share a small interval between the same two earlier records. Budget for replacement even for a small batch. Only a plan against the actual target store can establish whether it has space.

Use [official observation](intake/observe-mcp.mjs) and [the registry acknowledgement](intake/bridge/registered.mjs) against the sealed outgoing batch. Confirm a stable available server and the target edition, query the employer, follow the cursor and read the expected posting details by stable ID. A local status, an upload acknowledgement or a matching title is insufficient. A successful official observation can precede consolidation on Map.

Future enrichment is a separate consumer. It may read the original descriptions in the appropriate private system, subject to source rules. The public Map only needs the public card, employer identity, location data and approved assets. Do not put an applicant profile, raw description, private acquisition evidence or an inference about a candidate into these artifacts.

### Rehearsing a joint change

Use the following sequence to test a complete cut without moving the active pointer.

1. Pin a verified closed publication and its matching Map parent. Prepare a private staging tree with a copy of the application's inputs and a separate edition directory. Keep the official rollout receipt immutable.
2. Select complete readings against their original bytes and record the private review decision, source key, canonical URL and snapshot. Pin the **entire** previous supplement on this base using [activeDelivery](intake/consolidate.mjs). Pass its readings and the reviewed selection to [prepareCandidateReadings](intake/candidate-readings.mjs). This restores verified first sightings for unchanged offers without editing the original evidence. Reject conflicting identities, backdated arrivals and unexpected changes. Review real edits and withdrawals separately. A board omitted from the selection still owns its existing identities. It must not be added by accident.
3. [Build a candidate](intake/candidate-catalog.mjs) in a new sibling directory. The builder uses the registry's own index writer, merges sorted postings, retains existing sources and nonlisted records, rebuilds source summaries and verifies the staged index. It writes `map-local-candidate-v1`. This marker is deliberately different from a rollout receipt. Reverse the input order in a second staging directory and compare the resulting digests.
4. Bind the reviewed identities, slugs, artwork and location data before the build. Run [`rehearseCatalog`](refresh-catalog.mjs) **from the isolated tree** with the candidate directory and expected digest. It checks the parent, builds and verifies the map, then confirms the pointer did not move. [Check the new postings](intake/check-added-places.mjs), regenerate the matching atlas menu and build the public resources for that exact edition.
5. On the operator machine, run the matching registry search publisher with a **separate local database** and the publisher's injected local D1 implementation. Use the role edition pinned by that server. Disable network access and provide no remote credentials. Let the publisher check full-text content and reach `ready`. [The read-only binding](intake/rehearse-store.mjs) will refuse a partial store or a mismatched catalog. A local database exercises the server's SQL and tool handlers, not cloud replication, provider latency, edge access control or billing.
6. Start two isolated Map processes. Open a new MCP session, list tools, exercise `search_postings` and `get_postings`, and capture status before and after the run. Resolve stable IDs again for this edition. [Compare each company](intake/dashboard/compare.mjs) across pages with the expected title, URL, employer and locations. Keep independent checks of the ID details, dates, locations, slug redirects, country counts and company search without a pinned employer ID. Check with an empty browser session, including mobile.
7. Save the private comparison, counts, hashes, caveats, operating costs and proposed recovery point. Have the owner review the candidate. A successful rehearsal never advances an official cursor, edits the registry or deploys the site.

### Checking every posting before promotion

After step 5, verify the joined catalog, the local MCP search store and the generated Map files in two passes. Use Node 26 with trusted, read-only inputs. Take the expected SHA-256 of `index.json` from the reviewed publication receipt and pin the corresponding registry checkout. Keep the input directories immutable throughout both passes.

**1. From the joined publication to MCP.** Run the [archive verifier](intake/verify-search-archive.mjs). `MAP_REGISTRY_ROOT` must point to the trusted checkout because this check imports its source identity rules.

```sh
MAP_REGISTRY_ROOT="$REGISTRY_CHECKOUT" node intake/verify-search-archive.mjs \
  "$JOINED_DIR" "$MCP_SEARCH_SQLITE" "$JOINED_SHA256"
```

The verifier checks the index digest and join totals, verifies all 256 source files and all 256 posting shards, including empty ones, and compares each source record in order. For every posting, it verifies the exact JSON line, hash, stable ID, source and listing state against SQLite. Per-source balances cover active and withdrawn postings. Memory is bounded by the source directory and one posting shard. A failure returns no partial totals. See the [archive fixtures](test/intake-verify-search-archive.test.mjs).

**2. From MCP to Map.** Run the [projection verifier](intake/verify-search-store.mjs) with the same digest and MCP file.

```sh
node intake/verify-search-store.mjs "$MAP_CATALOG_SQLITE" "$MCP_SEARCH_SQLITE" "$JOINED_SHA256"
```

The verifier requires a complete, single-part, ready 0.4 store. It checks both headers, build times, table sizes and uniqueness, then joins records by the binary posting key. Every listed card must appear exactly once in Map. A withdrawn card must be absent. The public projection includes the title, employer, ordered locations, original URL, posting date and first observation at whole-second precision. Search sequence numbers and Map row numbers have independent meanings. Keep the result with the input digests. Any failure blocks that comparison.

The default comparison is strict. An edition can contain [reviewed geographic corrections](location-corrections.mjs) applied during [refresh](refresh-catalog.mjs). If it does, verify the original posting against its evidence, the exact correction list in the sealed manifest, the city links and search tags first. Then rerun with `--locations "$PRIVATE_REVIEW_JSON"`. This private file contains `digest`, `built` and a `corrections` array of `{id, url, company, name, region, country}`. Derive each ID from the unique matching posting. Each entry must explain one change from the original city name to that same city plus its reviewed region. Require the exact country, employer and URL. Empty, unused or newly invented exceptions cannot justify a mismatch. Require the returned `reviewedLocations` to agree with the manifest.

Require both passes to report the same digest, build time, total, listed and withdrawn counts. They compare files. Authenticating the release receipt and testing the serving processes are separate steps. Run the [search and map checks](#keeping-country-and-city-filters-consistent) against both readers. [Projection fixtures](test/intake-verify-search-store.test.mjs) exercise this boundary without production data.

## One collection, two outputs

The registry remains the admission authority for an employer. Map and the search service can use one completed reading. Waiting for the Map build before starting the search build adds latency without adding evidence.

1. The controller freezes the selected inputs, reader revision, last accepted publication and the policies that determine which sources may be included. A file that changes while being copied makes the capture incomplete. Locks can be released as soon as the private copy and its identity have been checked.
2. The join validates identities, required partitions, counts, removals and source evidence. Each output carries the digest of the joined index. A successful process exit does not prove that the correct files were written.
3. The two builders read the same sealed files independently. Map resolves places and verified company pages. The search service derives the query index. Only the coordinator writes the run record. Neither builder changes the public selection.
4. The comparison needs both results. Check the index digests, the active and archived ID sets, company links and actual responses to representative searches. For contributed boards compare each expected active posting and its original link. Record any held, missing or empty board separately. Equal totals can hide different postings.
5. The deployer still has to verify the serving endpoints. A local pass can coexist with different live versions. The private dashboard keeps the two observations, timestamps and counts separate.

### Running a private intake cycle

The deployment operator can pull the website inbox and the community inbox over outbound connections. An inbound command port on a contributor's computer is unnecessary. The optional [Worker bridge](intake/bridge/studio.mjs) can signal that work is available. The [reader](intake/board-work.mjs) still needs an eligible source, a current policy and a bounded request budget. A submitted link can nominate a company. Only a verified corporate link to the exact board and region establishes the identity for this path.

The Studio deployment keeps its operator commands, queues and verification receipts outside the web bundle. Each one-shot run follows these rules.

1. Reconcile leads by source identity. Keep a completed first read and its observed posting IDs. An unsupported page or an ambiguous company stays available for review. A failed fetch never counts as a complete empty list.
2. Check the base revision, seal and totals before looking up [the exact company key](filters.mjs). If another board already uses the name, preserve that reading separately for the registry owner. Other verified boards can proceed. A broken index blocks the whole delivery. [The snapshot writer](intake/snapshot.mjs) checks the identity again inside the write.
3. Build the fast Map supplement and the MCP increment from the same cards. Keep the approved source order as a prefix and append new sources. A fresh sort can change every intermediate edition and make [the publisher](intake/publish.mjs) reject a legitimate update. A search replica continues serving the previous edition until its replacement has passed verification.
4. Rebuild the full catalog only when the verified input set changes. Compare job IDs, original URLs and counts in both complete readers. Keep the active and historical totals separate. An incremental MCP package must never replace a complete catalog.
5. Produce the [registry suggestions and enrichment tasks](intake/handoff.mjs) plus private [first-read state](intake/first-read-state.mjs). Record both the currently registered boards and the result of a [simulated future read](intake/reading-turn.mjs) with the proposed rows added. Confirm each exact source once when due and zero times before it is due, when stopped or when its budget is exhausted. A change to the registry row can invalidate a stored HTTP validator. The canonical reader decides whether the observation is reusable. Keep the supplement until the ordinary reader can take over and the published edition contains the complete set.

Local results, approval for the registry and public visibility are separate states. A read-only replica receives a verification key. Signing material stays with the publisher. A deployment can optionally request a bounded diagnosis from an isolated CLI using predefined failure codes. It receives no job text, user links or credentials from the inbox. The diagnosis has no authority to retry a provider, amend a source, run commands or publish an edition. A specialist confirms a fix by replaying the recorded failure and checking both outputs.

### Updating Map while the registry keeps publishing

There can be several readers of a closed catalog. Exactly one process owns publication of the official catalog at a time. A Map release can use the current registry while a replacement collector runs privately. Keep the replacement away from the publisher’s credentials, mutable queues and production pointers during this comparison.

| Change | What to verify | What stays in place |
| --- | --- | --- |
| Map code only | Prepare the origin against the intended edition. Check the real domain, search, shared links and form routing. Keep the previous deployment available. | The registry, official MCP and company inbox |
| A later official close | Match the joined catalog digest, search readiness and representative tool responses. Rebuild the Map indexes and [renew the departure menu](experiments/terrain/build/renew-menu.mjs) using the original place names. Check the data edition and the separately versioned application assets. | Existing tiles and travel estimates when the [atlas checks](deploy/origin/ATLAS.md) still pass |
| Live progress for contributions | Prove durable receipt, retries and recovery with a separate inbox, then search from a fresh reader. Track [MCP confirmation](intake/bridge/registered.mjs) independently. | The existing admission policy and the last usable Map edition |
| Transfer of publication authority | Finish the outgoing run, reconcile pending items and record the last served generation. Fence the old writer before granting the new one access. Verify a whole close and rehearse a handback. | Read access and the evidence needed to restore service |

A new MCP publication does not update a packaged Map automatically. Compare the serving catalog again before promoting the Map. If a newer close arrived, repeat the comparison against that close. If only the web release fails, restore the previous web deployment and check its version. Leave a healthy newer MCP in service. Keep any unconfirmed suggestions in the inbox.

When several historical postings must fit between two existing search positions, check available positions before starting an incremental write. If the ordering contract cannot be preserved, prepare a separate index and verify active and withdrawn IDs, dates, source counts and deep-page cursors. Keep the original reading times. A successful private rebuild provides evidence for a new generation and carries no permission to switch it into production.

### Checking a page deep in search

When updating the search index, test a real page well below the top results. A correct first page can hide a broken cursor. The [page selector](intake/deep-page-probe.mjs) accepts a validated one-to-one mapping from positive sequence numbers to stable posting IDs, in strictly increasing order. Gaps are fine. Supply the exact title tokens used by full-text search for each ID. Run this only after checking the rows and their order. A change to the input during selection invalidates the run.

For each word the selector counts a posting once, even if its title repeats the word. It tracks the most frequent word, uses the same tie breaker as the writer and keeps a small buffer of recent hits. If the leader changes too late for that buffer to determine the cursor, a second pass stops at the required hit. Space for word counts grows with vocabulary. The [tests](test/intake-deep-page-probe.test.mjs) compare against the original selection, including the switch at 500 matches.

Before moving the optimization into a publisher, compare the selected word, rank, cursor, bound SQL and results on the same input. Bind row IDs as integers. Keep every row and full-text index check in place. The helper is an offline candidate and has no access to the live writer.

### How to resume a run

The [rehearsal planner](intake/rehearsal-plan.mjs) accepts fingerprints and a verdict for each piece of evidence. Its caller must recheck the files, their digests and their dependencies before passing a positive verdict. The planner has no credentials, deployment capability or timer.

| Change | Work to schedule |
|---|---|
| Inputs, with a matching verified policy replay | Rebuild the joined catalog and both projections. Compare the new results. |
| Join rules or an invalid join proof | Re-establish the join and the independent replay, rebuild the affected projections and compare them. |
| One projection | Recompute that projection and the comparison. A verified sibling can survive a failed attempt. |
| Comparison only | Recheck the comparison. |
| Same content and valid evidence | Recheck the receipts and all referenced artifacts. Report elapsed time as a revalidation. |
| Final rehearsal | Repeat all required checks. Approval and promotion remain separate decisions. |

An input digest is never a substitute for a current eligibility decision. A changed exclusion, source claim, history or reader rule must change the fingerprint used for the corresponding stage. A damaged receipt requires investigation. A well-formed receipt for an older revision is simply inapplicable. If the result of an external operation is unknown, reconcile it with its owner before any retry.

### Recovering an interrupted first read

A queue of new companies can skip a page after a single unsuccessful attempt. Track admission, attempt, complete read and published postings separately. A company can already contribute searchable jobs while its reader has never enumerated its whole board.

1. Reconcile the current registry row and stop policy with the immutable board key. Check both the last attempted read and the last complete read. Keep completed pages out of first-read recovery even if a later refresh failed.
2. Count the board's visible postings in the verified catalog. Keep a partial board under review. Do not withdraw its jobs on the strength of an incomplete read.
3. For an eligible ordinary board with no published jobs, the [recovery decision](intake/first-read-recovery.mjs) needs a verified rate-limit receipt bound to that exact board and attempt. The caller verifies the binding and any provider veto. Wait for the latest of the server's retry time, the source's next due time and any provider hold. A log message mentioning 429 alone is insufficient. Challenges, vetoes and dedicated rounds keep their own controls.
4. A proposal conveys no permission to contact a site. The operator must still recheck current ownership, limits and eligibility before dispatch. After a successful retry, reconcile the new state and compute the proposal again. A repeated delivery should cause no further requests.

The [first-read triage rules](intake/first-read-triage.mjs) compare the current count with the last two editions. Workday's union of filtered lists can produce real postings without establishing coverage of the entire board. Teamtailor can hit its feed limit before individual entries pass validation. For a known source with positive results, these specific outcomes indicate expected partial coverage. A veto, uncertain registry identity or decline in visible postings takes precedence. A missing observation stays unknown. Equal totals alone cannot establish that the listings stayed the same.

The [offline reader test](test/intake-inbox-readings.test.mjs) runs distinct accounts through Greenhouse, JazzHR, Join, Workable, Personio and Breezy. Give `MAP_TEST_REGISTRY_ROOT` the path to a trusted local registry checkout to include the reader integration case. Each board gets an isolated synthetic response. JazzHR's shared robots policy and five sitemaps are counted once per round and do not count as individual board attempts.

### Adding the first jobs from an existing board

An admitted company can already have an empty source record in both catalogs. Count these as two separate events. The board enters the registry once. Its first verified postings can appear in a later edition without adding another source. Compare identities and original links when you check whether the jobs made it into search.

| Stage | What the operator must verify |
| --- | --- |
| Before reading | Hold the exclusive reader lock. Use [checkReaderWorkspace](intake/reader-workspace.mjs) on the paired state and index. In a bound workspace, verify the expected text store and its identity. An isolated rehearsal can use a detached copy. Keep its writes out of the live workspace. |
| After a restart | Recheck every veto and retry deadline. Hold the lock through [waitForReadingGap](intake/reading-gap.mjs) and the round. The gap prevents a burst across processes. Only the provider policy can clear a hold. |
| After reading | Verify the pinned board keys, successful reads, fresh timestamps and per-board counts. A blank historical record may be replaced only if the previous source has zero cards in every state, has no reading history and keeps its identity. An empty result or a partial read goes to separate review. |
| After joining | Check the edition against the [join plan](intake/join-gate.mjs), including all expected collections. A busy journal can leave an entire provider out of a successful run. Keep the last complete edition available whenever a required collection is missing. |
| Before advancing | Check retained records and the expected additions independently in the source catalog and in the combined catalog. Verify the reader's next-round state, then compare the results returned by Map and MCP. A successful comparison grants no publication rights. |

For a strictly additive batch, [verifyFirstReadDelta](intake/first-read-delta.mjs) walks sorted records. The caller verifies the files against each index and handles proven empty placeholders separately. For every other old row, require the same bytes. Substituting a job for another can leave the headline count unchanged while breaking a saved link. Any edit or removal needs the full reconciliation path.

Run the portable checks with `node --test test/intake-reader-workspace.test.mjs test/intake-night-readings.test.mjs test/intake-first-read-delta.test.mjs`. The fixtures simulate provider responses, including interruptions. They do not measure real inventory or provider throughput.

### Retrying an already completed first read

The [private state check](intake/first-read-state.mjs) compares the registered row, the full-read timestamp and the IDs seen by the reader. A board can report ten valid IDs while only nine jobs become cards. Keep all ten IDs in its private history. They help the next reader decide whether an apparent drop needs investigation.

A duplicate request for the same first read can sometimes return the existing result. Use [firstReadReplay](intake/first-read-replay.mjs) only while holding the provider lock. Derive the request and its ordered identities from the approved manifest. Pin the applicable registry, reader, stop policy and freshness rules. Check both indexes, all their payloads and the private state including host limits against independent evidence. Read the current vetoes again. A receipt without the corresponding files cannot establish that the work is still present.

On an exact match, leave the original build time intact. The result says only that the requested work is present. If a board is due, a hold is active, recovery is pending or any input has changed, return control to the scheduler. It decides when work is safe. Regular refreshes, renewals, removals and publication always have their own checks. Avoid inferring a new publication date from an idle round.

Use `node --test test/intake-first-read-state.test.mjs test/intake-first-read-replay.test.mjs` to exercise missing IDs, changed histories, duplicate sources and expiration boundaries.

### When a source fails

For SmartRecruiters, [listingWitness](intake/board-work.mjs) checks the distinct IDs across the actual listing pages. The profile can repeat the first page. Count that page once. A declared `totalFound` must remain consistent through the last page, even an empty one. Reject a repeated or missing ID, a changed total or a collector result that loses or substitutes an ID. The [coverage tests](test/intake-smartrecruiters-coverage.test.mjs) include a complete list larger than one page.

Keep a compact observation with the provider, operation, rule revision, reason, time and the hash of the supporting evidence. Deduplicate attempts and group recurring failures by that signature. Include the number of sources and the unit of measurement. A missing board, a missing posting and an explicit withdrawal are different events. For example, [ADP coverage](intake/adp-coverage.mjs) distinguishes an unfinished walk from a complete, comparable absence. A truncated page must never become evidence of a closure. A previous listing can only be carried under the registry's current eligibility rules.

In the SuccessFactors rehearsal the reader can report an [interruption](intake/reader-interruption.mjs) after it has already chosen the `fault` outcome. Capture the step and a bounded reason, such as a transport failure or a truncated body. The helper accepts primitive flags. Keep the URL, headers, response body and any exception text out of the report. Protected responses, redirects and login pages still follow the reader's existing decisions. Earlier records containing only `fault` remain unexplained. Compare the requests, results and stop behavior with the unmodified reader before enabling a sensor for another provider.

The [shortfall check](intake/reading-shortfall.mjs) separates a decline between observations from a discrepancy within one language of a job board. Compare a declared total only with the distinct IDs measured on that same traversal. The largest advertised total and the union of IDs across languages can cover different jobs. Never add those gaps to the decline or infer that missing openings were closed. A page limit is a separate cause.

When a reader changes, [review technical exclusions](intake/exclusion-review.mjs) against the latest attempt, including failures and interruptions. A positive result after an old incompatibility can justify a review. Observing a set of listings provides weaker evidence than verifying that a board was read in full. An access hold takes precedence over both. Only the source operator may change eligibility. An investigation can explain several symptoms at once. Keep the affected checks open until the fix and a fresh verification cover the exact occurrences.

Ordinary successful rows need no model call. A provider restriction or an exhausted allowance stops that work. A reproducible parser or projection failure belongs to the maintainer of that component. Supply a minimal fixture, an expected outcome and a bounded edit scope. Record the reproduction, tested revision and fresh verification against the affected inputs separately. An unrelated successful run cannot close the incident. Logs, postings, private descriptions, credentials and raw submission links stay out of the public issue and the dashboard.

The [operations dashboard](intake/dashboard/operations-host.mjs) accepts bounded aggregates. It cannot run commands or publish an edition. The operator owns the persistent ledger, credentials, private adapters and rollback copies. A fork can exercise the contracts with synthetic evidence using `node --test test/intake-rehearsal-plan.test.mjs test/intake-operations-host.test.mjs`.

Attach a [public observation](intake/dashboard/README.md#distinguish-the-live-editions-from-a-rehearsal) only after checking both publication receipts and the edition actually served by each surface. A private trial may have a different catalog, clock and eligibility policy. Show the observation time for each comparison. A forecast about source age has its own expiration and must be replaced after a new successful reading.

### From a lead to a visible job

A directory mention enters a review queue. Store the source revision, rights to reuse the data, the original and canonical URLs and the observation date. Check the registry, prior decisions, exclusions and pending work before reserving any reading. [Directory ranking](intake/directory-priority.mjs) can distribute review slots across providers and use historical volume to order the remaining slots. That volume is never included in the live job count. Resolve the company and validate its board with the actual reader before it can contribute jobs.

The [reading order](intake/reading-turn.mjs) must respect each provider's eligibility, concurrency and backoff. A failed or partial read is insufficient evidence of withdrawal. [Compare references](intake/compare-coverage.mjs) on the same board across editions and separate confirmed withdrawals from missing evidence. Do not silently restore absent jobs as open.

A local replay needs an exclusively owned workspace. Before the reader opens a prior state, [verify the workspace](intake/reader-workspace.mjs), the index digest and the text store binding. A detached trial uses a fresh directory without a text binding. A bound trial requires its own matching store. Quarantine incomplete pairs and unfinished work for recovery. Never point a rehearsal at live state. [Recorded responses](intake/recorded-transport.mjs) can exercise conditional reads and rate limits without contacting employers. Simulated responses cannot refresh an employer's last verified date.

For the next official edition, [check the daily handoff](intake/daily-cut.mjs) against both publication receipts. Match admitted companies by source identity and compare the complete posting identities through the Map and MCP readers. Hold the handoff if one reader is stale. A successful private comparison is evidence for the operator. Switching the public writer and retiring the old one require a separate release decision.

## How Map reads an edition

[Map edition selection](map-edition.mjs) resolves closed immutable files. The [build](build.mjs) creates the listing and search projection. [Geocoding](cities.py) works offline against country and GeoNames data. [Search parts](search-parts.mjs) and the [query engine](catalog.mjs) present a single view to the browser. The Map does not call an ATS or the MCP for each search.

| Stored value | Meaning and update rule |
| --- | --- |
| `catalog.sqlite` | Listing summaries, dates, geography facts, stable posting references and FTS. Never use a Map row number outside its edition. |
| `cities.sqlite` | City IDs and many-to-many posting links. Multiple cities for one job are valid. Ambiguous and remote-only locations can have no city. |
| `brands.sqlite` and `slugs.json` | Reviewed brand assets and company routes. Preserve old links. An image never establishes ownership. |
| Manifest and file digests | The edition, parent, exact source hash, build inputs, file metadata and counts. Readers must agree on the descriptor before sharing work. |
| `meta.built` | Time of the full edition. Remains the reference for base resources and links when only the supplement changes. |
| `meta.asOf` | Optional effective cutoff including later additions. Use it for first-seen windows, recent counts and saved-search checks. Fall back to `built`. |
| `firstSeen` and employer date | Observation and original publication are different events. Never invent a publication date from an ingestion timestamp. |

For a query saved after a base build, use whole UTC seconds no later than the effective cutoff. On rollback retain a user's later visit instead of erasing it or creating false new matches. Partial reads cannot count as having seen all results. Run the [server tests](test/intake-since.test.mjs) and [device tests](test/intake-asof-view.test.mjs) together.

A location change can invalidate both base and incremental projections. Keep the full build fingerprint and the supplement's projection revision in sync with geocoder changes. Compare country, city and link deltas against the previous edition. Exercise multilingual names, homonyms, mixed lists of sites, remote labels and regional-only listings. Reuse prepared terrain and travel times only after checking their release and renewing their origin menu for the selected edition. Do not generate imaginary coordinates or driving routes for missing coverage.

Use [compareEditions](intake/compare-editions.mjs) on two closed editions. Their directories can differ. The comparison joins the 12-byte posting references before measuring city links. A row number has meaning only within its own edition. The report separates newly listed and removed postings from changes to the geography of retained postings.

```sh
node --input-type=module - "$OLD_EDITIONS" "$OLD_ID" "$NEW_EDITIONS" "$NEW_ID" <<'JS'
import {resolve, sep} from 'node:path'
import {edition} from './map-edition.mjs'
import {compareEditions} from './intake/compare-editions.mjs'
const [oldRoot, oldId, newRoot, newId] = process.argv.slice(2)
const report = compareEditions(edition(oldId, resolve(oldRoot) + sep), edition(newId, resolve(newRoot) + sep))
console.log(JSON.stringify(report, null, 2))
JS
```

Check that `before = same + removed` and `after = same + added`. When adding new boards to the same parent, require zero removals and verify every added reference. For a daily refresh, reconcile removals with the newer source. Inspect the largest city losses even when total coverage rises. A city obscured by a state abbreviation will otherwise disappear behind gains in a different country.

Run [consolidate](intake/consolidate.mjs) with `apply: false` on the actual active supplement and the candidate. A previously offered board should be fully accounted for by its stable references, original links, first sightings, fields and ownership. Unselected sources must stay on the carry list unless their withdrawal has been reviewed. A conflict blocks cutover. Never advance an existing pointer using the result of a rehearsal.

### Keeping country and city filters consistent

The [shared place reader](data/places.mjs) is versioned by the registry. Keep it aligned with the reader used to build the MCP store. A country filter in Map reflects workplace geography. The MCP's `candidate_country` can additionally match an explicit remote region. A posting with no city may still be useful under employer, remote or country filters. Avoid assigning the head office to such postings.

When testing a change, compare IDs for each exact employer across countries, cities and Remote on both replicas. Include empty results and employers with multiple pages. On the MCP, check which IDs match a stated place and which match through work eligibility. Exclude unrelated employers that share words only after validating the expected IDs and links.

If a country label is missing from the shared dictionary, measure the effect on **all** listed cards and propose the narrowest rule upstream. Preserve previous table versions and legitimate ambiguous cases. A change to this shared interpretation requires a corresponding search store and Map release. A separate change to how Map locates a city must keep the original location and country facts intact.

### Artwork and cost

[Brand selection](intake/brand.mjs) and [reviewed company kits](intake/company-kit.mjs) are separate from collecting jobs. Reuse a verified profile first. A full kit can include a mark, wordmark, colors, description and other approved assets. Verify identity before attribution. A missing or unsuitable asset falls back to initials. Keep paid requests on the operator side, within explicit [spending limits](intake/README.md#spending-controls). A search or repeat page view must never trigger a metered kit download.

Keep the large builds, geocoding, provider reads and verification off the Vercel request path. Reuse immutable assets by digest. Leave searches local to each reader. Measure actual provider dispatches, local CPU and disk, cloud storage, edge requests and observed API latency separately. A simulated D1 counter cannot be converted to a production bill. Test harness delays are not search execution time.

## Release checklist

Before any rollout, record the owner, environment, previous serving versions and rollback plan. The rehearsal is a review gate. Publishing the registry, promoting the search service, selecting the Map edition and deploying its web bundle are distinct actions.

- [ ] Verify the official source decisions, stop lists, approved domains, rights to assets and latest closed rollout. Keep rejected or uncertain records private. Recheck for withdrawals immediately before release.
- [ ] Compare the live status, joined publication, code, role edition and search health with the reviewed inputs. If upstream advanced, rebase and test again. Do not publish a stale candidate over a newer catalog.
- [ ] Rebuild and compare stable IDs. Report retained, added, removed and resulting listed counts. Explain all losses. In an additions-only candidate require zero disappeared base IDs. Check for duplicate source keys, duplicate posting IDs and unexpected URL overlap.
- [ ] Run the [whole-catalog cross-check](#checking-every-posting-before-promotion). Record any reviewed location exceptions separately. Preserve the exact input files and the check result so a later build can reproduce it.
- [ ] Inspect geographic deltas, city and country queries, employer aliases, direct links, saved searches, redirects, shortlists and at least one remote-only job. Verify the browser and two independent readers with no prior local state.
- [ ] Obtain explicit release approval. In the registry's own release process admit the approved sources, collect the canonical cards, verify the final joined publication and its search store, and observe official MCP responses. Do not replace these steps with a local rehearsal receipt.
- [ ] Prepare the Map edition from that verified catalog. Review the [consolidation plan](intake/SHARED.md#4-consolidate-against-a-newer-closed-edition) for active supplemental boards. Confirm every carried, absorbed or conflicting source before changing readers.
- [ ] Rebuild the versioned app bundle and matching atlas menu. Deploy to an isolated environment, verify the serving responses and approve the switch separately. Confirm the actual deployment and domain routing. Do not assume a Git merge or database write changed the live site.
- [ ] Capture fresh public Map version and original and new company URLs, MCP status and exact posting checks, and both replica results. Only then acknowledge the respective consumers. Follow [absorption checks](intake/bridge/cutover.mjs) before retiring the old overlay.

The catalog operator can inspect or prepare a **closed** edition with the configured receipt directory. These commands do not promote a release.

```sh
npm run catalog -- status --official
npm run catalog -- prepare --official
npm run catalog -- verify "$MAP_CANDIDATE_ID"
```

[Activation and rollback](refresh-catalog.mjs) change a local selector, not a deployed process. A process pinned to `MAP_EDITION` or a previously prepared bundle must be replaced with a verified matching build. Do not edit SQLite in place.

## Failure and recovery

For a combined publication, the primary index can have an earlier build time and a different digest. Verify both destination receipts against the **combined** index and the live service. Require the candidate and actual digests to match at each destination. Compare the served clock and counts with the combined index and keep the primary linkage as separate evidence. A launcher's exit code alone cannot establish that publication succeeded or failed. Verify the newest receipt by its contents and intended day even if the scheduled minute changed.

| Failure | Safe response |
| --- | --- |
| Form stored a link but no progress returned | Reconcile the durable inbox and the ticket service. Preserve the lead. Do not resubmit it blindly. |
| Website cannot be matched or a key conflicts | Retain it for private review. Resolve the real owner and region before any read. |
| Robots refusal, rate limit, overload or provider stop | Persist the suspension, respect the stated delay and consult the source policy before reopening. Never switch endpoints to avoid the stop. |
| Interrupted turn | Reconcile the local journal and saved attempts. Keep partial artifacts private. Never assume that an unacknowledged request did not reach the provider. |
| Official catalog advanced during review | Freeze the old candidate for comparison. Reconcile sources against both complete publications including withdrawals. Refresh pins and create a new decision. An absent Map result alone cannot justify reintroducing a source. |
| Same posting with different publication precision | Compare the full canonical source times before retirement. The Map projection retains whole seconds and cannot establish equality below one second. |
| Store still building, cursor mismatch or changed index | Keep the prior reader. Discard partial proof. Recheck status and read from a stable edition before reporting success. |
| Map replica behind | Keep the receipt pending. Recheck the existing artifact on both readers without another collection. |
| Closed edition covers only part of a board | Retain the prior data and classify the conflict. Do not count the same board twice or silently drop a listing. |
| Regression after cutover | Stop new promotions. Restore the last compatible bundle, edition, overlay and matching atlas metadata together. Recheck public search and receipts. Handle any MCP rollback through its own operator. |

## Keeping the contract current

The [rehearsal check](intake/observe-mcp.mjs) verifies each expected ID across employer search pages and then verifies its full details in batches. Employer search may match unrelated boards that share words. Never compare the total alone and never turn a local `checkRehearsalBoard` result into an official delivery receipt. Retain tests for ambiguous names, pagination and another employer returning the same job title.

Change the relevant contract, add a failing fixture, implement the change and prove the complete path. Update this document and the focused runbook in the same change if you alter identity, visibility, storage, dates, defaults, permissions or rollback.

```sh
npm run test:unit
npm run test:demo
npm run test:demo-ui
```

For targeted checks see [contributing](CONTRIBUTING.md#targeted-tests), [supplement tests](intake/SHARED.md#regression-checks) and [receipt tests](intake/bridge/README.md#checks). Set `MAP_TEST_REGISTRY_ROOT` to a trusted local registry checkout for tests that exercise its readers. Record which checks ran, which were skipped and the environment. Keep real submissions, operator evidence, provider credentials and databases out of Git.
