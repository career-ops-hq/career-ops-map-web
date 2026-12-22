# Sharing approved job listings between Map replicas

A visitor submits a public employer link. The host can acknowledge **saved for review** immediately. A private operator can then verify the posting source and prepare a signed supplement. Once an origin has loaded it, another visitor can find those jobs through ordinary search, the map and employer profiles. Neither visitor needs access to a receipt.

This is an opt-in, operator-run workflow. A normal deployment stays on its pinned catalog. Deploying the web code alone does not start imports, create storage, monitor the queue, buy artwork, send a registry proposal or update the official MCP.

| Stage | What changes | How to tell |
| --- | --- | --- |
| Suggestion | The host saves a minimized public link in a private inbox | The host confirms storage. A saved website can have zero published jobs. |
| Admission | A private worker checks the source, complete list and brand identity | The local map has a verified employer, postings and a complete delivery. Unsupported or ambiguous suggestions stay available for review. |
| Publication | A private signer prepares the cumulative changes for one exact build | The artifact was read back, verified on a clean origin and activated with a conditional write. |
| Visibility | Each active replica verifies and warms its own reader | A fresh browser finds the correct company by name and can open a job. Another replica returns the same counts. |
| Refresh | One approved board changes against the same closed catalog | The operator reviews a diff, confirms a second reading and publishes a replacement. Prior job links still refer to the same posting or expire. |
| Consolidation | A new closed catalog absorbs whole sources and carries outstanding ones | The reconciliation report explains every source. Origin rollout is a separate operation. |

The closed SQLite files, precomputed routes and reviewed profiles stay in the app image. Each release contains all pending approved sources for that base, the search and geographic changes, and presentation assets or differences against the closed bundle. It omits the private handoff table. The reader reconstructs the changed public assets against the exact build. A browser never downloads the release archive.

See the [private receipt pilot](bridge/README.md) to connect a protected host and a bounded Studio worker, then check visibility in two independent readers.

## Separate credentials and storage

| Process | Inputs | Keep away from this process |
| --- | --- | --- |
| Main site's contribution handler | The existing private company inbox | Catalog signing keys and release store |
| Import command | Explicit `MAP_INTAKE_SOURCE_TOKEN` for that inbox and a durable private `MAP_INTAKE_DIR` | Release key, analytics credentials |
| Private worker | Prepared directory, reviewed registry code, inbox, optional artwork allowance | Public listener and storage credentials |
| Private release command | Verified worker directory, registry, exact public build, private key file and dedicated release store | Browser traffic, analytics and company inbox tokens |
| Public replica supervisor | Matching public build, pinned verification key, dedicated release store | Signing key, inbox, worker directory and private receipt history |
| Map request workers | Verified search and public presentation data | The supervisor removes the release credential before forking. |

Use separate stores for incoming suggestions, private metrics and supplements. Keep preview separate from production. Store environment secrets in the operator's secret manager. The [Vercel Blob SDK](https://vercel.com/docs/vercel-blob/using-blob-sdk) transport uses explicit tokens and [private objects](https://vercel.com/docs/vercel-blob/private-storage). The supervisor calls read operations only. A read-write token still grants write capability to anyone who obtains it. Limit access and use a separate credential boundary. Environment checks reject several accidental token reuses, but cannot prove that two different tokens refer to different stores.

## 1. Import a bounded batch privately

Follow the [worker setup](README.md#run-with-a-real-local-catalog) first. Use a persistent host with a trusted registry checkout and local disk. Keep the supervisor on loopback. Start with paid logo and profile budgets at zero. Use a **fresh private directory per environment**. The importer will bind it to a prefix and a source identity. Reusing an earlier trial as a production queue will fail the publication checks.

The host owns `POST /api/v1/companies` for browser and compatible CLI submissions. The Map container has no handler for that endpoint. The importer accepts the host's immutable records at `<prefix>/<sha256>.json`, with exactly a sanitized public URL, a UTC hour in `first_added` and status `saved` or `unreadable`. The latter preserves a lead for discovery or review. A receipt is internal evidence of admission. Never put a ticket in a search, URL, log or public asset.

Run from the repository root in an importer shell with the same `MAP_EDITION` and `MAP_INTAKE_DIR` as the worker, with site, API and bundle variables unset. The importer derives the queue version from the prepared source directory and active trial. For a local copy of the input objects use a directory containing the prefix folder.

```sh
umask 077
export MAP_IMPORT_PREFIX=company-intake-preview
export MAP_IMPORT_LOCAL_DIR=/absolute/path/to/local-inbox-copy
export MAP_IMPORT_LIMIT=25 MAP_IMPORT_PAGES=1
npm run intake:import -- --local --dry-run
npm run intake:import -- --local --apply
```

For a private Blob inbox unset `MAP_IMPORT_LOCAL_DIR`, supply `MAP_INTAKE_SOURCE_TOKEN` in the importer only, and omit `--local`. Production uses `MAP_IMPORT_PREFIX=company-intake` and requires `--production` even for a dry run. Verify the environment and review the counts before applying. Production publication requires evidence from this Blob adapter for every promoted source. A production-looking prefix on a local directory, a manual lead and a preview receipt are insufficient. This check prevents operator mistakes. The publisher and its environment are trusted.

- A pass reads 1–25 items per page and 1–10 pages. Repeat while `hasMore` is true. A dry run downloads candidate records but neither advances the private cursor nor changes the source. It reserves no work. The end of a scan permits the next pass to revisit newly arrived names anywhere in the prefix.
- An applied pass commits evidence per object and checkpoints successful pages. Repeated records keep their original receipts. A notification wakes the private queue. Startup also picks up durable pending work. A partially read page can be retried. Use `--restart` to scan from the beginning with the same ledger. A changed source credential needs a reviewed migration, since its fingerprint participates in the source identity.
- Monitor the private queue and [audit the delivery](README.md). `accepted` is a link count. Only the ready sources in the verified supplement contribute jobs. Use `npm run intake:review -- --count` for unresolved leads. The current bounded pilot allows up to 25 new employers per private edition and 500 listings per supported board. Consolidate before hitting those limits. Do not silently drop a partial list.

### Check the current registry before release

In the private worker shell with site and bundle variables unset, run `npm run intake:triage` on the active trial after handoff. [Prepare both local checkouts](README.md#which-registry-decides-whether-a-board-can-proceed) for this step, signing, employer refreshes and consolidation. Only exit 0 permits moving on to the ordinary publication checks. The publisher independently verifies current source eligibility before activating a release.

The private `suggestions.ndjson` is a review artifact. Its rows cannot be posted to the registry's board intake endpoint. The latter expects a bounded `{"boards":["https://…"]}` request and requires separate operational approval. A receipt only records submission. Keep one path per contribution, the approved provenance sheet and separate records of review, inclusion in the pinned registry, reading and delivery. A job handoff or a staged batch gives no authority to open a PR or to advertise an MCP result.

## 2. Sign one cumulative release

Use the [public origin build instructions](../deploy/origin/README.md) with the same code, closed edition, site and API origins, reviewed assets, atlas and public bundle the reader will use. A client or geography change can change the build fingerprint without changing the catalog. Republish for that build before moving traffic. Keep release directories and credentials outside the checkout.

Generate one Ed25519 key pair per environment in a private operator directory. Use new paths. Refusing to overwrite an existing file protects recoverability.

```sh
umask 077
export KEYS=/absolute/private/new-key-directory
mkdir -m 700 "$KEYS"
node --input-type=module <<'JS'
import {generateKeyPairSync} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const write=(name,body)=>writeFileSync(join(process.env.KEYS,name),body,{mode:0o600,flag:'wx'})
write('private.pem',privateKey.export({format:'pem',type:'pkcs8'}))
write('verify.b64',publicKey.export({format:'der',type:'spki'}).toString('base64'))
JS
```

In a separate publisher shell set the closed `MAP_EDITION`, `MAP_BUNDLE_FILE`, `MAP_SITE_ORIGIN`, `MAP_API_ORIGIN`, matching atlas settings, `MAP_REGISTRY_ROOT`, `MAP_EMPLOYER_REPO` and `MAP_LOGO_LIMIT=0`. Keep `MAP_INTAKE_DIR`, `MAP_PRIVATE_EDITION_ROOT` and public container flags unset. The following example writes to a local rehearsal depot only.

```sh
export MAP_COMMUNITY_CHANNEL=local
export MAP_COMMUNITY_DIR=/absolute/private/rehearsal-depot
export MAP_COMMUNITY_PUBLISHER=/absolute/private/worker-directory
export MAP_COMMUNITY_SIGNING_FILE="$KEYS/private.pem"
npm run intake:publish
npm run intake:publish -- --apply
```

The first command validates the candidate and warms a separate process without saving a release. The second saves an immutable object, reads it back and switches the signed pointer conditionally. Repeating the same bytes returns `current`. An interrupted write may leave an unreferenced object. Inspect the active release before retrying. An older or unrelated lineage must never displace a newer one. For reviewed artwork changes, use `--refresh-assets`. This mode applies the normal checks and requires an active release with the same supplement ID, listing count and source count, even for a dry run.

For remote rehearsal select `MAP_COMMUNITY_CHANNEL=preview` and use an explicit `MAP_COMMUNITY_TOKEN` for the separate private release store instead of `MAP_COMMUNITY_DIR`. A live channel uses `production` and its own key, store and approved inbox. Live writes require both `--apply` and `--production`. A live dry run takes neither flag. The release guard rechecks provenance and admission policy before promotion. Remote activation requires independent authorization.

Each store uses `map-supplements/v1/<namespace>/objects/<digest>` and `current`. The namespace binds channel, exact base and build. The pointer carries sequence, size, digest, listing and source counts, and a signature. The reader caps the pointer at 8 KiB, compressed body at 32 MiB and decoded JSON at 96 MiB. Budget additional RAM for the decoded resources and both workers during handover. The publisher checks that metadata and body can be read within the warm-reader deadline. This measures the publisher's network path. Test each serving region separately.

## 3. Prove what a second visitor sees

Use a fresh shell with the public build, the same channel and the verification key. Omit the registry, publisher, inbox, signing key, submission token, optional counters and metrics tokens. For local checks supply the same `MAP_COMMUNITY_DIR` as the local signer. For a remote channel the public supervisor reads from the designated private release store. Never expose a development HTTP handler or mount the publisher's filesystem on a public replica.

```sh
export MAP_COMMUNITY_CHANNEL=local
export MAP_COMMUNITY_DIR=/absolute/private/rehearsal-depot
export MAP_COMMUNITY_PUBLIC_KEY="$(cat /absolute/reader/verify.b64)"
export MAP_PUBLIC_CONTAINER=1 MAP_LOGO_LIMIT=0 MAP_SEARCH_WORKERS=1
npm run intake:check-replica
PORT=3391 node community-origin.mjs --public-container --loopback
```

The check requires a signed local release. It creates a disposable store and boots real origin workers on loopback. It tests a missing object, cold fallback, an unavailable extraction directory, recovery, an invalid pointer and a restart. Supply `MAP_COMMUNITY_PREVIOUS` as a separate local depot with the previous signed edition to test stale publication rejection. The regular reader command keeps the test process in the foreground. Stop it after the check. Set the HTTP Host to the configured site for loopback requests. For example, with the production hostname as the configured origin, these requests stay on the test machine.

```sh
curl -fsS -H 'Host: career-ops.org' http://127.0.0.1:3391/map-version.json
curl -fsS -G -H 'Host: career-ops.org' --data-urlencode "employer=$EMPLOYER" \
  --data-urlencode exact=1 http://127.0.0.1:3391/api/map
```

Check a fresh browser, a previously opened tab and a different replica. Search an admitted employer by name and keyword, narrow by country and city, open the employer profile and a posting, and follow a shared job from an earlier supplement. Confirm that missing artwork falls back gracefully. Verify both the actual host's rewrites and the origin. A local SDK substitute exercises code paths only. A real staging pass still needs separate storage, real permissions, correct request routing and tested rollback.

**Propagation is eventual.** A cold reader attempts a verified transfer for up to 4.5 seconds before falling back to the pinned base on a failed transfer. An existing worker keeps serving its verified edition while a replacement starts. At most one background metadata check is triggered per 120 seconds of relevant origin traffic per active reader. The response that initiates the check may still use the previous edition. On local loopback the interval is 1.2 seconds to make rehearsals fast. There is no polling while the origin is idle. The warm transfer deadline is 15 seconds, followed by a distinct worker startup budget. The body is downloaded only for a changed digest.

After the host confirms storage, **Check for jobs** reads the latest public version and, when available, the small published employer directory. These same-origin requests omit credentials and referrers. The browser matches an exact board or a unique verified company domain in memory. It never sends the submitted link again to check progress. Only confirmed employers get the job count, profile artwork, search action and a shareable employer link. A missing match or a directory that is not available yet leaves the saved receipt in place. There is no public receipt endpoint. The original host POST and any later search or navigation are separate requests.

The optional public version endpoint advertises the edition, the content-addressed dictionary paths and, when shared editions are enabled, `community`. That field is null before the first publication. The directory contains public board identities and profile references, with no private leads, ticket numbers or contributor data. It has a 30-second shared cache. The client checks on a search gesture, can briefly reuse a check and preserves the draft. There is no per-keystroke release lookup. HTML, company pages and CDN responses have their own cache lifetimes. Before enabling the channel, measure propagation and expire stale manifests at every cache boundary. Keep previously referenced immutable assets available during transitions. A reader can temporarily be behind another replica.

**Failure and withdrawal.** Keep the approved baseline and last valid signed release. A running supervisor refuses an older sequence than the one it has seen. A new process relies on the durable store's current pointer. Protect that pointer and audit it independently. Do not edit the depot or rewind it by hand. For an emergency withdrawal return traffic to the reviewed closed build with the channel disabled and expire affected pages, dictionaries, search examples, images and CDN entries. Publish a corrected base and reconciled layer before re-enabling it. Removing an inbox item alone does not remove a published job. Set retention and withdrawal rules, recovery ownership and a storage budget before launch.

## Refresh one admitted employer

Use this for jobs that changed while the closed catalog is still current. Each refresh reads one existing board with the registry reader and the configured ATS allowlist. It never follows an operator-supplied job URL. It can update titles and locations, withdraw individual listings and add new ones. It keeps first-seen dates for continuing jobs. A partial response, policy change, conflicting identity or unavailable source leaves the last good edition in place. A complete **empty** board also pauses for human review. For a required immediate withdrawal, follow the withdrawal procedure above.

### Check the changes privately

Use the private worker shell from [step 1](#1-import-a-bounded-batch-privately), with the original closed `MAP_EDITION`, registry and private work directory. Pause the supervisor and other imports before applying the plan. Keep the prior editions and a backup of the private directory. The list prints the employer names, organization IDs and counts of the supplement only.

```sh
npm run --silent intake:refresh -- --list
npm run --silent intake:refresh -- "$ORG"
```

Review `from.id`, `added`, `updated` and `removed`. The identifiers are private posting references. Check the original source for unexpected changes. A dry run may record a provider cooldown. It leaves the catalog pointer unchanged. `blocked` and `empty` return exit code 2. `unchanged` needs no further work.

With a reviewed `changed` response, copy the returned `plan` and run the second command with explicit approval.

```sh
npm run --silent intake:refresh -- "$ORG" --apply "$PLAN"
npm run intake:check
```

The second read must match the reviewed change and original edition. The publisher builds immutable files for the small supplement, reusing sealed prefixes and sharing a bounded batch of offline city lookups. It verifies the local handoff and checks the active pointer again before writing the private receipt in `refreshes/` and switching `trial.json`. If another change won the race, start with a fresh preview. The closed catalog and road data remain untouched.

Restart the [private supervisor](README.md#run-with-a-real-local-catalog) with the same inbox. Let the original receipts reach `ready` after exact search verification on this edition. Live signing checks that each receipt still belongs to the employer admitted from the production inbox, including the verified source, name and domain. Older receipts without that binding require fresh admission evidence. Reusing an ATS address is insufficient to approve a different employer.

### Publish a replacement

In the separate signer shell from step 2, obtain the **currently public** supplement ID for the same base and build. Verify the signed pointer of the intended depot. The last 24 hexadecimal characters of the visible version after `-r` let you cross-check the replica. A browser cache may still show an older value. Keep the plan ID, new private edition ID and public predecessor ID distinct.

```sh
npm run intake:publish -- --replace "$PUBLIC_ID"
npm run intake:publish -- --replace "$PUBLIC_ID" --apply
```

These examples use the local rehearsal channel. Live publication also requires the production switch and separate environment described above. A changed or shrinking listing set needs this explicit replacement. The expected predecessor must be a verified ancestor and still be current when the conditional write occurs. A subsequent append uses the regular publication path. Use `--refresh-assets` separately to change artwork on identical listings.

A compact, signed table translates saved job positions for up to 64 earlier supplement editions within this base. The publisher follows the versions visitors could have seen, skipping staging prefixes. A posting has to keep its reference, URL and employer across every intervening edition. If it disappears, the old link expires with HTTP 410 even if the provider later reuses the identifier. A title correction alone preserves the link. Retain the immutable historical files on the publisher. A new closed base starts a separate history.

Verify with two readers. Open one corrected link, one withdrawn link and a different employer whose rows may have moved. Confirm the search results, employer page and job counts from a second browser and from an already open tab. Use the same failure and withdrawal procedure as in step 3.

### Hand off changes to another consumer

`intake:pending` remains the append-only path for new boards. The worker checks the changes between the last accepted edition and the current one. An intervening replacement requires reconciliation even if both endpoints have identical postings. Once the consumer has processed and acknowledged that correction, it can resume ordinary additions. To reconcile a consumer that previously accepted a supplement on this same base, run the following in the private worker shell.

```sh
npm run --silent intake:corrections -- "$LAST_ACCEPTED_SUPPLEMENT"
```

This checks both deliveries, intermediate readings and current source policy. It emits net `added`, `updated` and `removed` references and the target edition. Read the cards from the verified handoff for that edition. A missing checkpoint, changed owner, discontinuous reference, concurrent edition switch or mismatched base requires a new comparison or manual reconciliation. Each consumer acknowledges its own checkpoint after it processes the changes. This read-only command neither advances a cursor nor sends data to the registry or MCP.

### When a published board joins the registry

A board can reach the employer registry before its first official posting index is available. The private operator can keep the previously published Map cards visible during that gap. This requires an explicit `verifyRetained` callback passed to [the projection policy](retained.mjs) and the [publisher](publish.mjs). The default command still stops on a registered board.

The operator must verify the pinned registry owner, domain, exact source and cards including their original dates, a sealed prior Map delivery and its independent publication receipt. It must recheck the evidence before signing. An ambiguous identity, altered posting, missing proof, stop request or ownership change stops the handoff. New collection, replacement and proposal processing keep their own admission checks. Only the official MCP reader can confirm that a posting has reached the public MCP.

## 4. Consolidate against a newer closed edition

Consolidation takes an **already prepared, trusted, newer closed Map catalog**. It does not write into the canonical MCP database or rewrite the public base on each submission. The operator should run it with each new closed catalog and before approaching the pilot cap. Schedule and cadence are deployment decisions. No scheduler is installed here.

1. Pause the private worker and imports. Back up the entire private directory, including SQLite state, admission evidence, current pointer, historical editions, checkpoints and spending ledgers. Rehearse on an isolated copy. Keep both closed editions installed. In a private shell set `MAP_INTAKE_DIR`, `MAP_REGISTRY_ROOT` and `MAP_EDITION` to the **old** base. Unset the site and API origins, deployment indicators and public bundle variables. Ensure geocoding inputs are available.
2. Run `npm run intake:consolidate -- "$NEW_BASE"`. Record `from.id`, `carry`, `absorbed` and any `conflicts`. The dry run leaves the pointer intact. A source must match completely by its verified posting references and URLs to be absorbed. Partial matches, reused IDs and ambiguous sources block the entire move. Resolve them against the approved catalog before retrying.
3. For an approved plan run `npm run intake:consolidate -- "$NEW_BASE" --apply "$FROM_ID"` with the exact `from.id` reviewed. The operator lock, current-edition check, verified delivery, reconciliation receipt and final atomic switch protect the private pointer. Old directories remain available for recovery.
4. Set `MAP_EDITION` to the new base. Refresh the trusted publication inputs and run `npm run intake:prepare` and `npm run intake:sites` for the new base. Restart and audit the private worker. Preserve its ledger. Rebuild the public bundle once. Sign for its new namespace if any outstanding sources remain. If the new base absorbed all sources, serve that base with no supplement. Verify exact searches and links before routing traffic. Keep the prior origin available for rollback.
5. The [delivery and consumer protocol](README.md) provides separate checkpoints for the official registry, MCP and later processing. Only advance a consumer after its own successful verification. Publication on Map does not acknowledge those consumers. Keep proposal review and any subsequent GitHub contributions separate.

## Regression checks

```sh
node --test test/intake*.test.mjs test/release-edition.test.mjs
npm run test:catalog
```

Set `MAP_TEST_REGISTRY_ROOT` to a trusted local registry checkout for integration cases. The catalog suite requires the pinned input files. The [manual replica rehearsal](check-replica.mjs) additionally requires the prepared public bundle and a local signed publication. No test requires a paid Logo.dev request.
