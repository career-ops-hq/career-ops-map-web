# A private company intake pilot

A visitor can close the browser after suggesting an employer. A second person should find the jobs through ordinary search as soon as the approved release reaches their Map server. Saving a link, verifying a job, publishing a Map edition and confirming the official MCP are four separate events.

The pilot is opt-in. The public deployment, the registry and its publication schedule require separate decisions. The new modules never install a background service, register a cron job or grant an employer publishing rights.

## Where each record lives

The [architecture guide](../../ARCHITECTURE.md) explains the distinction between a rehearsal and live confirmation. The [owner dashboard](../dashboard/README.md) shows receipts, timings and how to verify the two readers without changing their state.

| Component | Owns | Stays out |
| --- | --- | --- |
| Host form and CLI | Public link validation and acknowledgement | Studio credentials, job content and provider keys |
| Dedicated private Blob inbox | Immutable, sanitized employer link, UTC hour and intake status | Query parameters, identity, CV, progress token |
| Private Worker and D1 | Link and ticket digests, source key digest, channel, status, short lease and verified public Map reference | Submitted URL, raw token, paid assets and job descriptions |
| Private Studio | Import ledger, exact board decisions, deduplicated jobs, location and artwork, signed releases and delivery evidence | Client credentials in any public artifact |
| Dedicated release store | Immutable signed supplements and a conditional active pointer | Upload inbox, private evidence and signing key |
| Map readers | Existing base plus approved supplement, read back as one version | Direct access to the inbox or readers of external job boards |
| Canonical registry | Permission, stable source keys, exclusions and the official MCP publication | Map's temporary readiness as a proxy for official admission |

Treat the digests as sensitive. Public links have low entropy, so a digest alone does not anonymize an employer. Keep the two Blob stores separate from analytics and from each other. A private Blob write token can grant more than reads. Give the serving process only what the store supports and keep signing exclusively on the Studio. The browser never contacts D1 or a Blob account.

## Connect a private host

1. Use a fresh preview project and private storage. Follow [shared releases](../SHARED.md) to pin a closed catalog, source directory, registry policy, public verification key and the private upload origin. Never mix the production prefix with the pilot.
2. Apply [schema.sql](schema.sql) to an empty D1 database. Bind it to [worker.mjs](worker.mjs) as `DB`. Provision two different random 32-byte secrets encoded as lowercase hex. The host uses `INTAKE_GATE` and the operator uses `INTAKE_STUDIO`. Keep both out of URLs, client bundles, logs and deployment artifacts. Disable request-body logging. Use an authenticated, non-indexable preview and rate-limit writes and polls at the host.
3. In the existing host, use `bridgeClient({origin,role:'form',secret})` with the fixed HTTPS origin of that Worker. Create `createGateway({classify,store,cloud,serves,maxBoards})` once per process. Inject the host's authoritative classifier and `previewInbox(sdk,privateToken)`. The callback `serves(proof)` must compare both `proof.version` and `proof.profile.index` with the local Map server's current `/map-version.json`. Read it from a fixed trusted address. Never accept these values from a visitor.
4. Send only JSON POST requests. The browser uses `/api/v1/companies` with `{"boards":["https://example.org/careers"]}`. The server chooses channel web or cli from its trusted route. Both channels keep the original result statuses. When present, `results[0].progress.ticket` is a private capability. To resume, POST `{"ticket":"…"}` to `/map/intake/progress`. Never include tickets in search, analytics, screenshots or a query string. Strip untrusted forwarding headers and enforce origin and body limits before parsing.
5. The map replica opts into the receipt UI with `MAP_INTAKE_RECEIPTS=1` in the isolated preview. Expose both handlers at the same origin. Ordinary Map pages retain the existing form if no progress was returned. Recheck the serving version before showing a company link, even when the new base has no community directory.

The durable write precedes receipt registration. A missed Worker call still leaves an importable suggestion. A retry preserves the original hour. A known company needs no upload. A clean unfamiliar website stays in review while a reviewer establishes the exact board. A hostname, a logo, a matching name or a high search score cannot establish that association.

The browser remembers four recent receipts for up to 30 days when local storage is available. The ticket stays in a JSON POST body. An open receipt checks at 4 seconds and then every 10 seconds for up to 12 automatic reads. The browser stops on close, cancels automatic reads in hidden tabs and leaves a manual check after a failure or after the budget runs out. Each opening has its own budget. A pending reader can still be waiting for replication after the publisher has succeeded. An existing client that ignores the optional `progress` field can keep using the ordinary submission response.

## Keep a visitor moving during a large import

The Studio gives submissions from the form and CLI priority over background discovery. On the operator's full page of 30 pending references, the Worker also looks at up to 32 recent, unexpired receipts. It can bring a waiting submission to the front even when it arrived after a large batch. The private response marks these rows with `interactive: 1`. The hint means a client requested progress. It does not tell us whether the tab is still open.

The Worker deduplicates references and preserves their original arrival order within each group. It skips this extra read on idle polls and smaller pages. An older Worker simply omits the hint. The Studio can use a page of 29 after three priority starts to give the regular queue a turn. Proofs already due, retries, provider limits and eligibility checks still apply. The hint never authorizes publication or a logo purchase.

## Run one bounded pass

Use Node 26 and an operator-owned directory on private local disk. Import with [import-leads.mjs](../import-leads.mjs) in dry-run mode, then apply one bounded scan against the same source. The import ledger and queue survive a restart. Keep all paid budgets at zero unless approved separately. Never pass a browser value to a paid provider.

- Build the form and operator clients in separate processes. The Studio uses `bridgeClient({origin,role:'studio',secret})`. A digest from `pending` must resolve to a trusted local record. For a missed notification, `recover` resubmits that digest after the local import.
- Feed `routeBatch` a complete current decision set of at most 30 items. Each item contains `id=digest(cleanLink)`, `channel`, `receivedAt` in UTC, the exact regional registry `key` or null and `decision` of eligible, review or excluded. Human submissions have priority. Multiple accounts at an ATS stay separate. One current veto blocks the whole key and all aliases. Keep raw addresses in the operator process.
- Pass only reviewed work to `publishNext` from [operate.mjs](operate.mjs). Its `approved` map binds each key to a local `{url,board}`. It also needs the sealed primary, directory, registryRoot, eligibility guard, search function with its current version, a scoped complete reader, geocoder, reviewed artwork inventory, trusted release callback, cloud client and cancellation signal. No user request starts this function. One call works on at most one eligible board.
- The release callback receives `{id,signal,renew}`. Use a separate signing process. Validate a dry run, compare the edition ID, then call [publish](../publish.mjs) with an explicit apply and `beforeActivate` that verifies the ID and awaits `renew()`. A lost reservation must stop the signer before the pointer compare-and-swap. Confirm read-back. Return the actual publisher result. A new search worker must open the resulting edition before processing more work.
- Call `checkRelease` after publication with all current approvals and two independently addressed Map readers. Each reader accepts a constrained relative path and Fetch options. Disable redirects and request fresh metadata. The verifier checks the version before and after the group, hashes the company index, validates every profile and compares each profile's first page with ordinary search. An older receipt can need a new company index when an unrelated employer joins. Keep the job in publishing until its own evidence is verified. For a single delayed acknowledgement use `checkDelivery` with the job from `inspect`, the approved board URL and the current decision.
- Reconcile the local inbox under the successor edition and use `worker.processLead(url,{signal,advance})` only for the selected lead. Supply an advance callback that verifies the current authorization at each step. The ordinary queue drain is a separate mode. Follow the [shared handoff](../SHARED.md) for registry evidence and any separately approved proposal. A locally valid MCP index only proves compatibility.

### Operator integration

This example shows the boundary between reviewed inputs and publication. The host owns authentication, admission records and the reader addresses. Supply these dependencies from private operator configuration. The public form cannot construct this context.

```js
import {routeBatch} from './studio.mjs'
import {publishNext,checkRelease} from './operate.mjs'

// rows contains the complete reviewed set for this pass, including vetoes.
const plan = await routeBatch({cloud,rows,signal})
const context = {directory,registryRoot,primary,eligibility,cloud,signal}
const job = await publishNext({...context,plan,approved,search,read,geocode,reviewed,release})

// Run independently after the replicas have had time to update. This also
// works after a restart without another claim or a paid logo lookup.
const result = await checkRelease({...context,approved:allActiveApprovals,readers})
```

Only run the last step with an active supplement and matching approvals. Both approval maps use the full source key, including region and tenant. The value holds the reviewed lead `url` and canonical `board` URL. The active set must cover the whole supplement exactly. A missing approval or stale claim stops verification. A reader still catching up returns `{state:'publishing'}`. A successful group returns `{state:'ready',deliveries}`, with one proof and confirmation per board. A competing withdrawal may interrupt the individual conditional writes. Repeat the check with current decisions. An identical proof leaves its revision intact.

The supplement is a signed cumulative file for the exact build and base. The [publication limits](../publication-capacity.mjs) apply to the whole supplement. Stop at 160 boards, 12,500 verified postings or 64 KiB of public directory data, whichever comes first. Each board contributes at most 500 postings. The publisher reserves room for the next board before reading its ATS and checks the exact directory size before signing. An operator can stop earlier. The limit on a single submission stays at 25 links. A new UI bundle may require a new signature for the same catalog. Prepare and verify the supplement for that build before shifting traffic. Blob reads request identity encoding so the object size can be verified even when a CDN would otherwise return a compressed stream with no length. The importer and the publisher still validate the bytes they read.

### Optional brand approval

The Studio can buy one product for a reviewed employer. Omit `artwork` to disable spending, including on machines with provider credentials and allowances already configured. Existing verified artwork remains usable. A form, a user-supplied domain, a CLI receipt and a catalog suggestion cannot authorize a purchase.

For a complete employer profile, pass this option **on the first approved publication call**. Choose the exact canonical board, the independently reviewed corporate domain and the appropriate cumulative allowance. The operator supplies `token` from private runtime storage. Never put this object in a ticket, job record, URL, log or browser bundle.

```js
const artwork = {mode:'kit', board, domain, credits:5, token}
const job = await publishNext({
  ...context, plan, approved, search, read, geocode, reviewed, release, artwork
})
```

For just the icon, use `mode:'logo'` with `credits:2`. Credits are **cumulative per product and inbox**. Five credits permit one full kit over the lifetime of that inbox. Increasing this allowance to ten permits a second full kit. Existing reservations count, including requests whose outcome was uncertain. A lost race may reserve local capacity without reaching the provider. Reconcile with the provider before increasing a cap. Keep the ledger when restoring the operator.

The board URL must be the approved work item. For a corporate URL, keep that receipt and link it to the same target as the independently approved canonical board. Use the canonical board as the operator's lead for paid artwork. The live `reviewed(source)` check must agree with the domain and employer identity. The operator checks the local handoff and renews the lease before reserving credits. A prior purchase, rejected board, missing approval, ambiguous identity, interrupted retry or empty result cannot trigger a new lookup. A provider failure or pending response does not trigger a fallback charge. The release can still show the verified jobs. See [the adapter](artwork.mjs) and [the offline test cases](../../test/intake-bridge-artwork.test.mjs).

### Map promotion and official MCP acknowledgement

1. Reconcile against a verified closed catalog with [consolidate.mjs](../consolidate.mjs). Preserve the previous immutable supplement, its outbox and the consolidation record. A matching ID alone is insufficient. Outdated visible fields, a still-indexed withdrawal or a partially overlapping source block that cut. Use the separate refresh and corrections path for updates and removals. The group observer covers additions only.
2. Once a board is registered and the new catalog is served, call [checkAbsorbed](cutover.mjs) with the old `primary`, previous supplement ID, new closed `target`, exact board, current policy, explicit approval, ready D1 job and both readers. The record must lead to the active edition. Compare the geography and current profile before replacing the old receipt in one conditional update. A closed edition can have no community supplement at all.
3. Use [checkRegisteredMcp](registered.mjs) separately with the original sealed handoff, the current job and two read-only adapters to the official service. In `readVersion(signal)`, check the HTTP response and return [`confirmedCatalog(await response.json())`](../mcp-status.mjs). This returns the original `catalog` containing `built_at`, `contracts` and `digest`. The adapter rejects partial reads or a store that is still updating. Keep a single generation throughout the check. `call(tool,args,signal)` returns the tool's validated structured content. The verifier checks all employer search pages and all expected cards by ID between two equal catalog reads. It compares identity, posting revisions, projected dates when present and complete details. Missing, truncated or contradictory evidence remains unconfirmed. A search exceeding 20 pages of 50 also requires review.
4. An official MCP check can finish before the new closed Map base arrives. It accepts the current handoff or the immediate predecessor of a verified consolidation. A new owner or retired source stops the check. It cannot register an employer, submit a pull request or publish an index. Keep the private operator's local MCP verification separate from the official receipt.

## Failures and recovery

| Observation | Operator action |
| --- | --- |
| Studio offline | The host still saves recognized public links. Resume the bounded import and match digests after restart. |
| No matching policy or incomplete board | Keep the link for review. Avoid reading or billing that company. |
| Worker cannot renew | Stop processing, preserve the last valid release and check the revision. An active lease lasts 120 seconds. Working calls renew every 35 seconds. Three expired attempts pause the job. |
| Crash after sealing the batch | Reopen the current local edition. A matching board reuses its sealed handoff. Recheck policy and retry the signed publication. |
| Different serving versions | Leave the receipt in publishing. Verify both readers after refresh. A stale browser cannot establish publication. |
| Withdrawal or changed owner | Exclude the source, publish a verified correction and check absence in each destination. Blocking receipts alone cannot remove a job from a served index. |
| Revert the pilot | Stop claiming work. Remove the receipt flag, switch back to the existing host handler and restore a verified release via the documented publication path. Preserve private audit records. Revoke isolated access separately. |

Receipt lookup expires after 30 days. An explicit `expire` call prunes expired tickets. This does not erase the inbox, the local ledger or verified publications. Configure retention with the data owner before opening a public route.

## Checks

Run `node --test test/intake*.test.mjs` from the repository root. Tests use synthetic data, local SQLite and injected readers. A release still needs a protected host check and a fresh browser without a receipt. Test duplicate submission, known employer, unknown website, restart, stale metadata, geographic continuity, absorption into a closed base and refusal of a stale or withdrawn job. Check that the ordinary map and profile agree, then inspect the MCP independently.
