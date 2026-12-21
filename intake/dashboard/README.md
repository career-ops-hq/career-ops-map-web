# Owner dashboard and release rehearsal

These are private operator surfaces. They are intentionally absent from the public Map bundle. The [architecture](../../ARCHITECTURE.md) defines the claims they can make. The [intake pilot](../bridge/README.md) describes the host, Worker, Studio and deployment prerequisites.

## Compare the two public catalogs

Run [the growth report](growth-host.mjs) on its own owner-only port. Use the same
owner identity as the recovery report, with a different observer. Both listeners
use [a single read-only HTTP implementation](report-host.mjs). Each serves only its
own view, assets and one aggregate response. Neither includes a general file server.

```js
import {ownerNetwork} from './access.mjs'
import {growthHost} from './growth-host.mjs'

const network = await ownerNetwork(tailscaleExecutable)
const report = growthHost({network, port, observe: readVerifiedGrowth})
await report.listen()
```

Provide a local function named `readVerifiedGrowth` that reads sealed reports.
The [synthetic example](../../test/intake-growth-host.test.mjs) shows the required
fields. Set `observed` to the time at which both public services were checked.
Reading the file again must retain that timestamp. Compare the complete catalog
digests behind the public editions to set `sameEdition`. Two equal counts can
represent different offers. Refuse an edition without its matching audit.

Use the count of listed references as the headline and the number of distinct
nonempty original URLs as a second measure. Neither resolves all duplicates.
The previous and current MCP catalogs give the positive and negative changes
in volume by source. Providers must partition the latest MCP catalog, and the
top 200 sources are a subset of that total. The optional discovery summary
counts links and possible employer accounts. Never add those to job totals.

The browser reads `GET /status` on first load and on explicit refresh. It labels
an earlier observation if refresh fails. There is no timer to start a collection,
query external services or check out a newer version.

## Monitor a recovery and the next referral

Run [the read-only listener](recovery-host.mjs) on its own private port. It has no endpoint for submitting a company, starting a collection, reserving a referral or changing the live version. The operator supplies a local observer that reads previously verified evidence. Refreshes can share a read. Each connection still goes through the owner check.

```js
import {ownerNetwork} from './access.mjs'
import {recoveryHost} from './recovery-host.mjs'

// The host supplies the binary path, port and a local aggregate reader.
const network = await ownerNetwork(tailscaleBinary)
const panel = recoveryHost({network, port, observe: readVerifiedCounts})
await panel.listen()
// On shutdown, call await panel.close().
```

Open the listener root on a device belonging to the owner. The page reads `GET /api/recovery` every 30 seconds while visible. `observed` records the UTC sample time. The upstream edition date is `official.day` and can remain unchanged as the recovery progresses. The server projects these fields explicitly and rejects inconsistent totals before serialization. A failed refresh leaves the previous observation visibly stale.

| Group | Meaning |
| --- | --- |
| `reading` | `boards` in scope, `rechecked`, `withResults`. Divide the observed stable references into `back` (present before a gap), `retained` (present at the most recent close), and `newInBothCuts` (absent in both previous cuts). This last group can include older postings. |
| `intake` | `examined = accepted + rejected` counts links processed from the private inbox. An accepted link can still require review. |
| `batch` | The first review partitions `total` into boards with an existing proposal (`pendingPR`), inbox boards (`inbox`) and public discoveries (`public`). One proposal may cover several boards. Pending boards stay out of the referral. |
| `deliveries`, optional | `days` counts acknowledged batches. `inbox` and `public` count their board links by origin. `pendingDays` and `pending` count reserved batches and all their links awaiting a receipt. The `latest` row belongs to one of these groups. |
| `queue`, optional | The screened subset partitions into `known`, `paused`, `review` and `eligible`. A draft for `day` divides eligible links into `proposed` and `deferred`. `providers` counts providers in the proposal. Remove the draft on reservation or when the underlying evidence changes. |
| `official` and `released` | `active` and `day` describe the confirmed MCP edition. `released` is a separate Boolean for the Map candidate. Only set it after checking that specific release on the serving site. |

Supply `registryTotals(ledgerFile, observed.slice(0, 10))` from the [read-only ledger reader](../registry-totals.mjs) when the operator has a verified [referral book](../REFERRALS.md). Omit `deliveries` if the book is empty or unavailable by design. A failed read should fail the observation. The page never needs the file, the links, the package digest or the receipt. Each UTC day permits one batch of up to 200 boards. A later receipt can still resolve an earlier reservation. The host drops a draft dated on or before the latest reservation, even when the previous draft file is still on disk.

For example, after a confirmed batch of four inbox links and one public discovery, reserving 200 more links keeps the confirmed total at five. The 200 show as pending until their receipt arrives. Once confirmed, the total is 205. The first review and the latest batch are details of this history and must not be added again.

Use `batch.admittedInbox` only after matching the receipt of the original inbox file to the reviewed merge by immutable board key and canonical address. Check the name too when supplied. Exclude unrelated changes in the same merge. A zero is a confirmed observation. Omit the field for an unverified handoff. This count can never exceed `batch.inbox` and says nothing about the number of active postings.

`comparison` is optional. Its `checked` timestamp records the last real check of both serving versions. Refreshing the view changes the sample time without changing that timestamp. `tested` counts distinct posting IDs in the private trial. For each of `map` and `mcp`, `pilot` counts how many trial IDs are active in that catalog, and `back` counts how many of `reading.back` appear there. These groups may overlap. The web edition carries its own `day` and `active`. Its date can precede the MCP date. An older edition can still list offers that disappeared from a later one.

Pin the observed versions to verified catalog digests before counting. Omit the comparison until it has been recomputed if a version changes. Only the operator's separate checks of ordinary searches and job details can prove visibility on the serving readers. The [referral runbook](../REFERRALS.md) explains how to distinguish a proposal, a receipt, admission and a release.

Keep the source journal, links, provider hostnames, file paths, receipts and approval digests in private operator storage. The listener serves only the view, its assets and the scalar observation. Run `node --test test/intake-recovery-host.test.mjs test/intake-recovery-view.test.mjs` from the repository root to exercise the listener and browser refresh behavior with fixtures.

### Interpreting a first attempt

A reserved link can be pending admission, admitted but unread, attempted, partially visible, or fully read. Verify the posting count in the same edition shown by the panel. A first attempt can fail after the reader records its timestamp. A later pass over unread boards can then skip that account.

Use the [recovery rules](../../ARCHITECTURE.md#recovering-an-interrupted-first-read) to review these cases. Report a candidate retry only after checking both the current source schedule and the provider's pause. The panel cannot retry, lift an exclusion or infer an empty board from a partial response. Synthetic results belong in separate rehearsal evidence.

## Follow one submission

1. Use [`ownerNetwork`](access.mjs) to resolve the private interface and its eligible devices. The reference adapter checks device ownership, expiry and tags. Authentication belongs at the private boundary. A secret URL, an unpublished port and `noindex` do not authenticate anyone.
2. Run [`dashboardHost`](server.mjs) in one private process with the network policy, port, a persistent private directory and server-side adapters. Its dependencies include a limited set of samples, the submission and execution functions, independent Map readers, the pilot observation inputs and optional artwork and budget information. Do not mount this listener on the public host.
3. [Manual runs](run.mjs) keep a request key so a repeated tap can reuse an existing receipt. `test` is restricted to the configured examples. [The isolated exercise](exercise.mjs) tests ingestion against temporary state. It may read a real provider. `pilot` submits to the connected private integration and can change the pilot edition. Configure its approvals and budgets accordingly. Neither action promotes the official catalog.
4. `GET /api/live` streams the operator view to an authorized open page. `POST /api/run` requires the expected origin and explicit trial header. Requests and streams are bounded. The host chooses destinations. An operator-provided company URL is input to triage, never a choice of credentials, a script or a deployment target.
5. [The local journal](journal.mjs) keeps outcomes and stage marks. The [live feed](feed.mjs) combines these with a [read-only Studio view](studio.mjs), the receipt state and [public-shaped reader observations](readers.mjs). Counts can outlive a tab or a process. Do not sum several observations of one board as several companies.

### How to read the timing

- A browser timer measures how long the visitor has been viewing a pending request. It cannot predict completion or prove that a board was admitted.
- A private run measures the steps that the operator actually observed. Do not add a cumulative time to a stage duration. A quick test does not include production review, external publication or remote cache propagation.
- A checked Map result must refer to the current edition. A progress ticket, local MCP index and official MCP acknowledgement are different facts. A stale or unreachable reader means the verification is pending.
- After an interrupted trial inspect [the journal](journal.mjs), the current worker lease, the received link and the active release before deciding whether another read is needed. If the release already exists, recheck both readers.

## Compare one candidate

[`candidateView`](candidate.mjs) is a read-only HTTP adapter. The caller authenticates the owner, validates the host and method, and chooses the reader and evidence files. It supplies `report.slugs`, `report.summary()` and `report.check(slug)`. An optional `dossier` is preselected Markdown safe to show to the owner. Never pass an arbitrary file path from a request.

| URL | Contract |
| --- | --- |
| `/candidata` | Comparison for one closed candidate, separate from the live receipt dashboard |
| `/candidata/resumen` | Reviewed aggregate projection, validated against the current versions and both proof sets |
| `/candidata/empresa/<slug>` | Fresh read of a company drawn from the frozen review list. Empty, partial, duplicated, moved or mismatched evidence cannot yield success. |
| `/candidata/recorrido` | How the candidate was built, with the corresponding observed counts |
| `/candidata/architecture.md` and `/candidata/dossier.md` | Downloadable architecture and optional owner-approved report |
| `/candidata/panel` | Host-supplied link to the separate receipt dashboard |
| `/map`, `/map/company/<slug>`, `/status` and `/mcp` | Private Map and registry readers provided by the host. A rehearsal must never fall back to a live writer. |

[`inspectCompany`](compare.mjs) takes a private board with `name`, `org`, `slug` and `rows`. Each row has a Map row `number` resolved from the stable ID in this version and the reviewed public `card`. Inject a same-edition `map(path, options)` reader, a registry `app.fetch(Request)`, the expected version and catalog digest, and a cancellation signal. The extra company check is intentionally strict and limited to a single board with a unique, unambiguous employer filter. Use a separate full batch audit for multi-board employers or homonyms. A failed check means the view cannot prove the result.

The reader checks Map version and MCP health before and after independent pagination. It uses [the rehearsal verifier](../observe-mcp.mjs) to find every reviewed ID even when employer terms match other companies, then requests full MCP details. It returns matching IDs, titles, places and original links. Check the second replica, profile redirect, geography and earlier edition differences independently before considering a release.

### Reading a measured company timeline

The private host can attach an optional `rehearsal` object to the verified company response. Match the company, posting set, base and candidate digest to the evidence before attaching it. The comparison uses the current readers. The timeline describes a past test with saved provider responses and two Map readers. It excludes external board and artwork downloads and has no bearing on the official MCP release time.

| Field | Meaning |
| --- | --- |
| `receipts`, `readers` | Exactly two receipts for one company, one each from web and CLI, and two independent Map readers |
| `ms` | Total integer milliseconds from receipt to the end of the Map verification |
| `stages` | Seven ordered `{name, ms}` entries with offsets from receipt, starting with `finding`, then `checking`, `branding`, `mapping`, `indexing`, `publishing` and `verifying` |

Use the next start or the final elapsed time to derive each duration. Equal starts are valid at millisecond resolution. Keep the time before the first stage in the overall total. Send only these numbers and predefined stage names. The [screen](screen.mjs) hides the details if they are missing or inconsistent and clears them whenever the operator switches companies. [Screen tests](../../test/intake-dashboard-screen.test.mjs) cover old and new hosts, interrupted requests and rapid selection changes.

### Read the private Studio counters

The operations page can poll a private `/flow` route. It reads a local projection every five seconds while the page is visible. A stale heartbeat means the collector needs checking. The page never opens a provider connection or submits a board.

| Signal | What the operator can infer |
| --- | --- |
| Reader heartbeat | When the Studio last reported its state. A recent heartbeat says nothing about the age of the job catalog. |
| Public edition | `built` dates the base. `observed` dates the last successful public check. The total already includes the additional jobs and boards. |
| Studio activity | These counters cover work since the collector started tracking submissions. Several submissions can refer to one board. The local number follows one submission through its most recent steps. |
| Registry handoff | The cut reports notices sent for web and CLI links and for separately sourced discoveries, plus the number deferred. `check` requires reconciling an uncertain delivery before retrying. Admission, merge and service by the MCP require independent evidence. |

The [host](operations-host.mjs) accepts legacy v1 counters and v2 numbered events. A current dashboard requests version 4 with `X-Studio-Flow: 4`. Tabs that request v3 retain the release and handoff fields. Older tabs get the v2 projection of the same numbered events. The host checks the entire observation before sending any projection. Version 3 requires two additional fields. Set `release` or `handoff` to `null` until the corresponding observation exists. Each date is an ISO UTC timestamp with second precision. The UI presents times in Madrid. Keep all URLs, free text, receipt capabilities, deployment IDs and filenames out of the projection. A rejected projection produces an empty 503 response. Never combine this route with the public job API.

Version 4 adds a `recovery` summary of earlier submissions held when the live layer filled up. These receipts already count toward `counts.received`. The four nonnegative counts `waiting`, `running`, `mapped` and `held` sum to `total`. Only `mapped` counts receipts verified on the public map. The mode is `waiting`, `active` or `paused` while work remains, and `done` once waiting and running are both zero. If there is no recovery plan, serve a v3 observation. A finished plan can include submissions that still need review.

## Distinguish the live editions from a rehearsal

The optional `closing` object in [the operations report](operations-host.mjs) has its own clock. Validate the public website manifest and server status against their respective source receipts first. Set `sameEdition` only after comparing their catalog digests. Equal totals or timestamps alone cannot establish identity.

| Field | Observation |
| --- | --- |
| `observedAt` | Instant the operator checked the public pair |
| `webAt`, `mcpAt` | Build time of each catalog, at or before that observation |
| `web`, `mcp` | Active postings on each surface |
| `deadline` | Next evaluated cutoff, later than the observation |
| `risk` | Groups with `cause`, number of `sources` and active `jobs` at risk |

Use UTC seconds for the four instants. Group each source once. The allowed causes are a reader rule to review (`reader`), a previous turn that ended before reaching the source (`interrupted`) and a separate collection process (`separate`). A missing observation and an observed empty list are different. Omit the entire object if the editions or forecast are unverified. Invalidate the summary when its inputs change. The display retires the earlier forecast while this one is present and marks its time limit even when the page stays open. Age alone cannot prove that a posting has closed.

```sh
node --test test/intake-operations-host.test.mjs test/intake-operations-view.test.mjs
```

### Compare the two implementations

Open `#migration` in the private report to compare a pair of recorded updates on one machine. Supply `migration` only when both full comparisons succeeded. The host checks that `editionAt` and `active` match `closing.mcpAt` and `closing.mcp`. Omit this object when the edition changes or the evidence is unavailable. The browser clears its previous labels, bars and expanded details when the object disappears.

* `cycles` must be 2. `compared` counts records examined across the two runs. A posting present on both days counts twice.
* `referenceMs` and `mapsMs` are elapsed totals for updating the search store from the same inputs. Bars use milliseconds. The labels round long runs to seconds. A local comparison says nothing about a cloud bill.
* `firstBoards` counts sources given one simulated offer each. `kept` counts the preserved records, including withdrawn ones. `blockedJobs` counts active postings that an injected missing collection would have excluded. These two isolated tests never add to or subtract from the published total.

Only send the nine aggregate fields above. Leave source names, individual jobs, private state and the evidence files on the operator's machine. The report cannot change the active publisher.

## Track a delivered batch before it is read

A host can attach an optional `inboxPlan` to the [owner report](operations-host.mjs). Build it from one delivery and one consistent registry observation. Use the private delivery receipt for `acknowledged`. That field changes independently of registration. Keep the delivery day in UTC and the observation instant to the second. The report displays the observation in Madrid time.

```json
{
  "day": "2026-04-08",
  "checkedAt": "2026-04-09T08:30:00Z",
  "acknowledged": true,
  "total": 9,
  "registered": 2,
  "retired": 1,
  "conflict": 1,
  "awaiting": { "ordinary": 2, "separate": 1, "collection": 1, "unassigned": 1, "ambiguous": 0 },
  "stopped": 1
}
```

The example has five proposals awaiting registration. Four have a single possible reader. One of those four is on hold. Each proposal must contribute exactly once to the total of 1–200. Match both board identity and canonical address against the registry before assigning the remainder to [reader groups](../reading-lanes.mjs). Count holds within the three unambiguous groups. A hold never increases the batch size. Only a separate reading receipt can establish that a job was fetched.

Omit the field when the host has no validated delivery. Discard invalid updates as a unit and retain the last valid report with a warning. A dashboard refresh reads a fresh projection from the owner host. It cannot acknowledge, enqueue, fetch, publish or retry a proposal.

## Privacy and tests

Do not serve SQLite files, logs, signed receipts, credentials, raw links awaiting review, upstream response bodies, operator paths or browser tokens. Keep usage analytics separate. Test with an empty browser profile and confirm that a private rehearsal cannot trigger public submissions, downloads of paid kits or analytics events.

```sh
node --test test/intake-dashboard-*.test.mjs test/intake-rehearse-store.test.mjs
```

Include the [joint acceptance checks](../../ARCHITECTURE.md#release-checklist) after an edition change.
