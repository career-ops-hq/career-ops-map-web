# Add a company in a private Map

The public site accepts suggestions for review. This optional publisher lets a group test the next step on a private map. Paste a public website, job or careers link. The publisher finds the employer, checks open postings and makes verified jobs searchable by everyone on that instance. Closing the tab leaves the work in the queue. The [standard demo](../CONTRIBUTING.md) and production service keep their existing behavior.

The publisher also prepares an index that the registry’s own MCP application can open, a set of employer proposals and a list of IDs for later text processing. A successful private search says nothing about publication on the official MCP or approval by the employer registry. No action in this guide writes to either service.

To work on the UI, receipt protocol, logo budget or failure handling, run `node --test test/intake*.test.mjs test/selection.test.mjs` from the repository root. Those tests use synthetic responses and work without a catalog, network access or credentials. Set `MAP_TEST_REGISTRY_ROOT` to a trusted checkout to include offline tests of the real importer, regional readers, stop list, MCP pagination and delivery integrity.

For a hosted Map, see [sharing approved listings between replicas](SHARED.md). The guide covers the private inbox import, publication checks, reader rollout, recovery and consolidation. The public supervisor needs the matching catalog, the pinned verification key and access to a dedicated store for the signed additions. Keep signing keys and receipt handling on the private side.

## Run with a real local catalog

Use Node 26 or newer, Python 3, the [catalog inputs](../CONTRIBUTING.md) and a trusted, pinned checkout of the employer registry. The registry code runs in the publisher process. Its `catalog` and `server` directories must expose the modules used by [registry.mjs](registry.mjs), [reader.mjs](reader.mjs) and [mcp.mjs](mcp.mjs). Registry publishing credentials are unnecessary.

Choose a private directory on persistent storage, outside the served tree. Run one supervisor per inbox. Start with a new directory when upgrading from a trial that copied entire editions. Keep the old directory and its spending ledger for recovery. A new spending ledger starts with a separate allowance.

```sh
umask 077
export MAP_REGISTRY_ROOT=/path/to/trusted/registry
export MAP_EMPLOYER_REPO=/path/to/local/career-ops
export MAP_CATALOG_RECEIPT=/path/to/closed/rollout.json
export MAP_CATALOG_PUBLICATIONS=/path/to/joined/publications
export MAP_INTAKE_DIR="$HOME/.local/share/map-intake"
export MAP_EDITION=0123456789abcdef01234567
export MAP_INTAKE_TRIAL_MAX=8
export MAP_INTAKE_DISCOVERY=1
export MAP_INTAKE_COUNTS=0
export MAP_LOGO_LIMIT=0
export MAP_INTAKE_LOGO_CREDITS=0
export MAP_INTAKE_BRAND_CREDITS=0
unset MAP_SITE_ORIGIN MAP_API_ORIGIN MAP_BUNDLE_FILE MAP_PRIVATE_EDITION_ROOT
unset LOGO_DEV_SECRET_KEY MAP_INTAKE_LOGO_LIMIT MAP_INTAKE_RECHECK_LOGOS
npm run intake:prepare
npm run intake:sites
npm run intake:preview -- 3325 --story-trial
```

Replace the example edition ID with the 24-character ID of an installed, closed Map built from the same publication. Maintainers with a configured catalog can prepare it with `npm run catalog -- prepare`. The private supervisor checks the digest and refuses unrelated editions. It never switches the public edition pointer. Keep reviewed geographic inputs including the GeoNames archives available for new rows. If running with `MAP_COMMUTE_MENU`, provide the matching terrain and drive inputs. `MAP_INTAKE_MENU_NAMES` can supply the same place names used in the original menu build.

Open [Add a company](http://127.0.0.1:3325/map#add-company). The default listener accepts loopback connections. The optional `--tailscale` argument belongs between the port and `--story-trial` and uses the existing Mac private preview configuration. Keep access restricted to trusted testers. The preview has no public authentication service.

* `intake:prepare` validates the joined publication and builds a reverse index in `sources.sqlite`. An optional `MAP_INTAKE_VERIFIED` JSON file can supply reviewed website overrides keyed by `ats:board`. Rebuild the index when the base changes.
* `intake:sites` optionally [builds a second local index](posting-sites.mjs) of employer-owned posting domains for this publication. It checks every posting for the employer and rejects conflicting hosts and names. The publisher ignores an index with a stale digest. These matches identify existing listings only. They never authorize a purchase or a new brand identity.
* `MAP_INTAKE_DISCOVERY=1` permits [limited public website discovery](discover.mjs). Each HTTPS hop must pass the host and public-address checks. The worker observes robots rules per origin. It spends up to eight seconds and ten requests including policy files and redirects. The three HTML pages share a 1.5 MiB transfer budget, with at most 1 MiB per page and 2 MiB after gzip decoding. The separate limit for each policy file is 512 KiB both on the wire and after decoding. Partial pages cannot prove board ownership. It follows observed careers links, recognizes supported embeds and reads structured job links without running scripts. Conflicting tenants, blocked pages or missing evidence leave a reviewable lead. Disabling discovery still permits known domains and explicit supported board URLs.
* `MAP_INTAKE_TRIAL_MAX` limits the number of new employers in a private edition to a value from 1 to 25. Existing sources use the registry's board parser or an unambiguous website match. A new board must supply a verified name and a complete set of at most 500 public cards. The [metadata checks](boards.mjs) and [collector adapter](reader.mjs) have separate responsibilities. Unknown boards, ambiguous identities and unsupported formats remain available for review.
* `MAP_INTAKE_ATS` selects which new boards the worker may read. Leave it unset or use `all` for the supported set. Use `ashby,greenhouse,lever` for the original three, a comma-separated subset to roll out other systems, or `none` to retain new leads for review. Unknown identifiers fail startup. Restart the private supervisor after changes. Known companies remain searchable. Previously saved leads retain their receipts and can be rechecked individually.
* To test receipts against an existing catalog without adding boards, omit `MAP_INTAKE_TRIAL_MAX` and run `node server.mjs 3325 --story-trial` with the prepared directory and edition. Unset `MAP_INTAKE_DIR` to leave the private flow entirely.

### Which registry decides whether a board can proceed?

Use two trusted local checkouts on the private host. `MAP_REGISTRY_ROOT` supplies the round code, reader and validator pins, stop rules, intake parser and MCP application. `MAP_EMPLOYER_REPO` is the absolute path to the Git repository containing `employers/` at the commit in `catalog/registry-pin.json`. These settings belong to the private worker and publisher. The public Map only needs its verified search bundle and any approved release.

[The snapshot reader](registry-snapshot.mjs) uses local Git objects from that exact commit with lazy fetching disabled. Install a Git version supporting `--no-lazy-fetch` and make the required objects available before starting. The working tree, index and remote branches have no say in admission. The worker checks the supported rows with the round validator, indexes active and retired identities once per start, then checks the stop rules. A board absent from current job results can still be retired. A registry outage, incomplete snapshot or changed pin stops the decision. Reconcile the current layer and restart the private worker on a complete, verified snapshot after any change.

[Board proposals](board-proposals.mjs) must resolve to one identical canonical address and identity in the Map, the registry intake parser and the catalog importer. Preserve unresolved websites for review. A candidate still needs the ordinary checks on the employer, source ownership, live readings and publication permission. An empty board can be suggested separately. It supplies no job card or text task.

### Screen proposals before there are postings

When the registry owner will collect the postings, use the [offline referral runbook](REFERRALS.md). It covers links from the form and CLI, pending community proposals, public discovery, daily limits and safe recovery. The registry review path does not run provider requests or publish a catalog.

On the private machine with both checkout paths set, use `npm run --silent intake:triage -- --boards < proposals.json`. This offline command also works without a Map edition or inbox. Supply just the registry request envelope `{"boards":["https://jobs.lever.co/your-board"]}`, with 1–200 already public board addresses, up to 300 characters each and 64 KiB total. Keep the input outside the project. Exclude original forms, usernames, histories, query strings and private job links.

The report includes counts by state, repeated addresses and the pinned policy version. Exit 0 means the batch contains only candidates and any exact repeats. Exit 2 flags sources for review. Exit 1 indicates an invalid input or verification failure. A source on a system outside the checked set stays in review unless a known registry decision already excludes it. The catalog owner still checks existing batches, the ledger, owner requests and approved systems for the current round before contacting a source. The tool has no transport and never registers a company.

## Check a link in search

The opening search box, the second scene and the explorer use the same [search controller](../experiments/entities/search.js). Paste a link, or type the complete address and press Enter. Pressing Enter during a pending check reuses the request. Editing the input or closing the dialog cancels it. **Refine** keeps the visible filters. The map can suggest removing one constraint when it would restore results. Applying that change requires a click or Enter.

| Input | Result |
| --- | --- |
| Company website | Check the domain against the active catalog, including verified aliases. Keep a careers path in the browser until explicit review. |
| Recognized job board | Check the exact tenant and region. A different capitalization requires a unique candidate and an actual listing with that spelling. |
| Supported individual posting | Look up the public URL in the indexed base and supplement. A unique job can open on its own if the employer identity is ambiguous. For a Greenhouse embed, a public numeric `gh_jid` can form the path after checking for conflicting IDs. Query strings are never sent. A missing or ambiguous job can still lead to a verified company. |
| Known board with ambiguous employer identity | For a board link, show one clearly labeled example only when its stable reference resolves to a unique listing from that source. A missing or ambiguous individual link never returns a substitute job ID. Offer a separate action to check the board. |
| Known employer with no listings | Explain the empty catalog entry. |
| Unmatched address or failed check | Offer review of the cleaned link. Only the form submits it. |
| Unmatched name | Offer a secondary **Add a company** action for likely company names after normal search recovery. |

[Address preparation](../public/intake.js) removes query parameters and fragments and rejects credentials and common account paths. Certain ATS formats use a public query field to identify a tenant. The parser converts that field to a board path. Free-text searches for terms such as `Node.js`, `.NET` and `C++` still use the ordinary search flow. The [lookup handler](lookup.mjs) accepts a same-origin `POST /map/intake/lookup` with a canonical `board` and optionally a clean `job` URL for the same board. It reads the local catalog without crawling a site, creating a receipt or reserving credits. Keep request bodies out of access logs.

The sharing scene requests `GET /map/intake/highlight` as it approaches the viewport. The publisher checks the newest eligible addition with a logo and more than one market. The displayed count must match an exact search on the same edition. A missing or stale example leaves the original invitation in place. A fresh worker recomputes the example after publication or a brand refresh.

## What qualifies for an automatic addition

The registry checkout supplies the board parser, board naming policy, exclusions, posting readers, stable job IDs, listing checks and index writer. The Map limits destinations and checks that every returned card belongs to the submitted board. It never uses the board slug as a guessed employer name. The configured website and user agent identify the private reader. Fixed ATS hosts use [robots groups](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.2.1) for the Map reader. Employer website discovery applies the stricter policy in `discover.mjs`.

| Board | Evidence | Restrictions |
| --- | --- | --- |
| Ashby (`ashby`) | Public tenant data embedded in its hiring page, including its indexing flag | Reject demos, hidden boards and mismatched tenants. Use only the tenant’s verified square and horizontal images. |
| [Greenhouse](https://developers.greenhouse.io/job-board.html) (`greenhouse`) | The board API names the organization. Each posting URL must match its ID, board and region. | Both regions share the API. An empty European response or a custom careers URL cannot prove regional ownership. |
| [Lever](https://github.com/lever/postings-api) (`lever`) | The registry reads the title at the start of the regional public board page. The corresponding API supplies the listings. | Each hosted link must match its posting ID and the same tenant and region. A title alone grants no website or logo rights. |
| Workable (`workable`) | The account widget names the employer. Both reads must agree on the employer, shortcodes and titles. | Count distinct jobs across repeated locations. A global `/j/…` link alone can identify an existing posting, never a new employer. |
| SmartRecruiters (`smartrecruiters`) | The company in each listing page must agree with the first page. | Require the correct tenant and posting IDs. A robots refusal on the shared API stops the read. |
| Recruitee (`recruitee`) | The public offers feed and, when needed, the tenant’s front page establish the name. | Accept postings on the same tenant under `/o/`. |
| Pinpoint (`pinpoint`) | The tenant’s postings and public name must agree with the registry’s checks. | Accept same-tenant posting paths, including a supported language prefix. |
| Breezy HR (`breezy`) | The tenant’s JSON response or front page establishes the name. | Require the public URL on the tenant with the expected job ID. |
| Personio (`personio`) | The public page supplies the name and positions. | Require the matching tenant and a numeric job ID. The current registry accepts `.de` for this path. Regions rejected by its card contract stay in review. |
| Teamtailor (`teamtailor`) | The jobs feed names the employer. | Require the same tenant and a matching public job path. Custom domains remain in review. |
| JazzHR (`jazzhr`) | The public application board names the employer. | Require a tenant-specific application URL with the correct posting ID. |
| JOIN (`join`) | The company page identifies the company and count. | Only the pinned reader’s public listing query may use POST. Missing page metadata or inconsistent counts leave the link in review. |

A supported system means the worker can attempt verification. Access policies and page formats vary by board. Other systems, including Workday, go straight to review for new employers. The pinned registry has readers for Homerun and Taleez but cannot yet guarantee a complete list for either. The worker skips those requests. Invalid or private addresses and excluded job portals retain the existing safeguards.

The [dispatcher](board-work.mjs) selects the registry reader from the normalized board. A single worker owns the durable queue on each private instance, so two companies cannot publish over the same base at once. There is no permanent process per provider. The [destination checks](board-targets.mjs) limit each new adapter to specific HTTPS origins, paths, methods and query parameters. For these nine adapters the reader allows at most ten outbound requests, ten seconds per response and a 25-second read budget including pacing. It can reuse a matching GET during that read. It checks robots evidence afresh and stores a provider’s requested pause across restarts. Other hosts can continue. A refusal, incomplete listing or over-budget board keeps the cleaned link in review with no partial publication.

A direct link from a company website can identify a board even when the board omits its website. A public domain becomes an alias for a new source only with evidence in both directions. A one-way link does not authorize buying a kit. An optional domain suggestion uses only a verified board’s public employer name and has its own spending limit.

## What changes a receipt

The [dialog](../public/intake.js) sends one cleaned public link on submit. `POST /map/intake/submit` returns a saved receipt after the SQLite write. `POST /map/intake/progress` takes an opaque ticket in the body. The browser polls only during active checks, stops when hidden or closed and can resume from recent submissions. Opening an existing receipt never starts another import.

| State | Evidence |
| --- | --- |
| `queued`, `finding` | The link is stored. The publisher claims it and checks known sources before looking for a careers page. |
| `checking` | The publisher checks the board, stop list, employer and open jobs. A new board goes through the registry reader and the local MCP adapter. |
| `branding` | Verified jobs exist. Logo lookup can fail independently. |
| `mapping`, `indexing` | New cards are located, indexed and checked in a separate candidate edition. The old map keeps serving searches. |
| `ready` | An exact employer query succeeds against the serving version. For a new board the result count must equal the verified count. Show two examples at most. Only open a city or country automatically if it preserves every result. |
| `review`, `empty`, `publishing` | The source needs review, has no listed jobs or is waiting for a matching searchable edition. |
| `paused`, `excluded` | A transient failure exhausted its retries, or the source is ineligible. Visitors can retry a paused check. Operators can revisit a review or paused check. |

A tab open on the previous edition can search the live additions on its next search. Story previews use full geographic results from the new version and retry one edition change. The explorer reopens the submitted filters in the new edition without carrying over old job row numbers.

The browser retains up to four receipt labels and tickets for 30 days after the last check. Expired entries are pruned on the next visit to this dialog. Clearing recent submissions removes the local list. The operator's private inbox retains the cleaned public URLs, evidence, job references and state. Treat tickets as capabilities. Keep them out of URLs, logs, analytics and reports. The private inbox needs its own retention policy.

Only the winning insert reports `fresh`. A separate marker binds the original staging receipt to the promoted board, reference and edition. The success message credits the visitor when both the local receipt and the verified import agree. A duplicate submission or another URL for the same company can open the same jobs without claiming the addition. A share link contains the company profile path. On a private publisher the copy action keeps the current origin and omits external social buttons.

## Review a saved website

The current queue remains private to the operator. Totals need no URL export. Use `--by-ats` to prioritize missing readers. It counts pending leads by platform, state and reason without names, URLs or tickets. It groups unrecognized platforms under `other`. A lead is a saved link, so two different websites can describe the same employer. The command without flags prints one JSON record per distinct review or paused check, without receipt tickets, subscriber details or URL queries. Paths resembling identifiers are suppressed. Keep the output private.

```sh
npm run --silent intake:review -- --count
npm run --silent intake:review -- --by-ats
npm run --silent intake:review
npm run intake:resolve -- "$CLEAN_WEBSITE"
npm run intake:resolve -- "$CLEAN_WEBSITE" "$CANONICAL_BOARD"
```

Choose one of the last two commands. The first repeats discovery for an existing lead. The second supplies a canonical ATS address after you verify that the employer links to it. Copy the exact cleaned website from the review list. Inspect records with a hidden path privately. The operator action only queues a check. It cannot grant domain ownership, bypass admission, replace a saved success or publish a job. A successful recheck updates the original receipt even after the contributor leaves. The worker also picks up changes on restart.

### Revisit saved links after enabling a reader

Run the following on the private publisher with the same registry checkout and `MAP_INTAKE_ATS` setting. The first command is read-only. It counts distinct eligible boards without printing companies, tickets or URLs. The second explicitly queues up to five. Choose a size from 1 to 25 within the publisher’s remaining capacity and artwork budget.

```sh
npm run --silent intake:resolve -- --ats personio
npm run --silent intake:resolve -- --ats personio --queue 5
```

This targets only links held because a reader was unavailable (`unsupported`). It skips active boards and paused, blocked, excluded or ambiguous receipts. Aliases of the same board share one check per batch. A retry preserves the original receipt and all previous evidence. It does not grant manual approval, bypass site policies or authorize spending. The worker applies its usual publication and artwork checks. If `notify` is false, restart the publisher to pick up the committed queue.

## Company profiles and brand kits

A verified new employer gets a stable URL under `/map/company/` based on the name and the board identity. The receipt, company search, job details, filtered links, local directory and share image all refer to the same employer. The page shows actual counts, roles and locations. A community profile is independent of editorial approval for the sitemap and landing page.

The [profile reader](company-kit.mjs) builds public fields from the private inbox when a supplement starts. The [brand resolver](artwork.mjs) is shared by all 12 ATS readers. It stores one kit per verified domain. To use it on a second board, the publisher must verify the new board independently and match the original employer and domain. A name match alone never transfers a kit. The closed catalog and the MCP delivery do not contain the new artwork.

1. Reuse an approved local kit for an exact match when possible. Automatic brand discovery requires the employer’s website to link back to the exact board. An operator can also supply an independently verified [brand identity](#reviewing-brand-identity). A website's own short description is eligible only after its identity and link to the board are checked. For Greenhouse, the board’s own short company introduction is also eligible. The [text reader](profile-text.mjs) ignores scripts, contacts and job descriptions. Profiles credit the originating site or careers page when that text is used.
2. With the optional [Brand API](https://www.logo.dev/docs/brand/introduction), the publisher requests the full profile in one server-side lookup. It checks the returned name and domain, filters text and links, then saves the square logo, horizontal mark, first banner, color palette, description and company LinkedIn URL when available. It keeps only public display data and re-encoded WebPs. Follow the [self-hosting guidance](https://www.logo.dev/docs/platform/self-hosting) and use only temporary download URLs supplied by the API. No key, signed image URL, raw response or original submission is exposed to the browser. The image host receives no API authorization header.
3. Without a full kit, the publisher can use the verified tenant's square and horizontal images. The [decoder](brand.mjs) limits byte size and dimensions before processing. A missing palette falls back to colors sampled from the icon or the horizontal mark. The [same contrast adjustment](../brand-palette.mjs) used for reviewed profiles keeps text legible on dark backgrounds. If the source offers no usable images the map uses initials. Missing text and banners are omitted.
4. Artwork does not determine job eligibility. A documented, unbilled `202 not_indexed` can schedule at most two follow-ups against the same reservation, respecting `Retry-After` and expiring in 24 hours. The worker first serves verified postings. When the kit arrives the supervisor warms a new presentation for that edition, without touching the search index or issuing another MCP batch. The previous presentation remains available until the new worker is ready. An open tab checks the directory hash when the user next opens search. Submitting a search or following an updated receipt picks up the new profiles. An already open profile keeps its position until the visitor navigates or reloads.

During indexing the supervised publisher can reuse approved local assets and fetch the board’s own images in parallel. Once the new edition passes search checks, the successor resumes any outstanding artwork from the [inbox](store.mjs). Pending job checks take priority. A separate refresh changes the presentation when additional evidence becomes available. The [receipt](../public/intake.js) can refresh a fallback tile up to three times while visible, leaving the verified result and keyboard focus intact.

### Reviewing brand identity

The board host often belongs to an ATS. Sending that domain to Logo.dev could give every employer the same logo. The worker rejects known portal and image hosts before making a reservation. The [private identity table](brand-identity.mjs) keeps this evidence separate from job search, registry keys and website aliases.

| Employer evidence | Action |
| --- | --- |
| The verified board names a corporate domain | Check the employer website for the same canonical board using the [bounded discovery reader](discover.mjs). |
| Only the public employer name is available | With the optional [Search API](https://www.logo.dev/docs/brand-search/introduction) enabled, ask for a candidate. Require one exact normalized name and a website that links back to the same board. A tie, truncated list, mismatched host or network failure leaves the kit unresolved. Search image URLs are ignored. |
| A reviewer has verified both the exact tenant and the corporate identity | The operator may pin a record in the local inventory below. Resolving a company suggestion in the ordinary inbox grants no authority to buy images. |
| The kit is missing, partial or still indexing | Use the verified tenant’s artwork where available, then initials. Keep every verified posting searchable. |

The free fallback can use the Ashby theme, Personio header, Breezy listing, JazzHR header, JOIN organization metadata, Lever header metadata and the verified Greenhouse, Teamtailor or Recruitee page. These are optional sources. Some tenants supply only a wide mark or a generic image. The [image reader](board-marks.mjs) accepts only specific company slots, image formats and CDN paths. Workable, Pinpoint and SmartRecruiters currently rely on verified kits, reviewed assets or initials. The browser only requests local images. No ATS image host receives credentials. A better kit can replace the temporary tile while its old URL remains readable.

For a reviewed exception, set `MAP_INTAKE_BRAND_IDENTITIES` to an absolute path to a private JSON file outside the repository and web root. An entry must identify the exact canonical board, its current public employer name and the verified corporate domain. Use the optional `brandName` only for a separately confirmed trading name. The provider must return this name and the approved domain. A conflicting board website blocks the request. The record does not rename the employer or change search links.

```json
[
  {
    "board": "https://acme.jobs.personio.de",
    "name": "Acme - Careers",
    "domain": "acme.example",
    "brandName": "Acme"
  }
]
```

An optional `icon` field holds the lowercase SHA-256 digest of an approved square PNG, JPEG or WebP of at most 512,000 bytes. Keep the image alongside the inventory with the digest as its entire filename. The publisher checks the bytes, dimensions and visibility before making a local WebP. This fills the square slot when a portal supplies only a wordmark. Keep third-party artwork out of Git.

### Spending controls

Paid lookups default to zero. Set only the allowance you need and supply `LOGO_DEV_SECRET_KEY` to the private publisher through a secret store. Keep `MAP_LOGO_LIMIT=0` to disable the unrelated on-demand browser icon budget. Consult the current [provider pricing](https://www.logo.dev/pricing), [credit rules](https://www.logo.dev/docs/platform/credits) and your plan before enabling paid reads.

| Setting | Scope | Example |
| --- | --- | --- |
| `MAP_INTAKE_BRAND_CREDITS` | Full kits for new verified companies, five credits per reservation | 100 credits allow up to 20 kits. |
| `MAP_INTAKE_BRAND_SEARCH_LIMIT` | Maximum number of optional name searches across the private inbox. Requires discovery and a nonzero full-kit allowance. | 1,000 calls use one [Search credit](https://www.logo.dev/docs/platform/credits). |
| `MAP_INTAKE_LOGO_CREDITS` | Independent logo-only budget, two credits per reservation | 100 credits allow up to 50 icons. Use `MAP_INTAKE_LOGO_LIMIT` in attempts as an alternative. |

For new companies prefer a single full-kit budget and leave the logo-only budget at zero. The full-kit path never buys a second logo after a Brand lookup. The Brand API receives a verified domain. If enabled separately, the Search API receives only the public employer name from the checked board. The worker reserves at most one suggestion per board, before the network call. It does not send a visitor’s query, pasted link, posting, CV or receipt. `intake:check` reports these attempts as `searchReservations`. The SQLite ledger reserves before any billable request, once per domain for each allowance. A timeout or uncertain response retains the reservation. The cap persists across process restarts, calendar months and edition changes. A reservation is an upper bound on spending. Preserve the ledger through backups and upgrades. New inboxes have independent limits.

To repair older additions, stop the private publisher and run `npm run intake:artwork` with the same base, inbox and registry. To limit the pass to a single existing board, set `MAP_INTAKE_RECHECK_BOARD` to its exact canonical URL for that command. An unknown value aborts the pass before any lookup. Restart normally. Alternatively set `MAP_INTAKE_RECHECK_LOGOS=1` for one launch and unset it afterwards. This maintenance pass checks the active delivery and revalidates the tenant. It reuses existing artwork and obeys the configured spending limits. It never imports the postings again. Run `npm run intake:check` to inspect counts and reservations. The `profiles` counts reflect the fields actually available after validation. A complete profile has an icon, a wordmark, a banner, a supplied palette, a bio and a company LinkedIn link. Sampled colors appear under `sampled`. An initials tile never counts as an icon. The `kits` count includes partial records.

## Shared search and updates

Each new board goes through the registry reader and the [local MCP handlers](mcp.mjs) before it reaches the [Map projection](snapshot.mjs). The projection uses the same [row writer](../catalog-rows.mjs) and [geographic resolver](places.py) as the closed catalog. A source must pass both identity and duplicate checks. The browser only needs a public link.

The sealed base stays read-only. Each private revision references its base by edition and digest. Its three small SQLite files hold all additions so far. IDs start after the last base row. [Search](../search-parts.mjs) reads both parts, merges matches before pagination and reuses the base text index and cached columns. A new employer costs a copy of the previous additions plus the new rows. Historical revisions, delivery files, place menus, receipts, artwork and caches require additional storage.

The [supervisor](preview.mjs) checks the replacement worker and its exact employer searches before switching `trial.json`. A failed candidate leaves the old map available. Every browser on this instance can search the new edition. An open search dialog checks the version on entry. Links from earlier additions are reconciled by stable posting reference, so an old link cannot silently open an unrelated job with the same numeric row ID.

## Measure contributions

With `MAP_INTAKE_DIR` set, run the [read-only report](impact.mjs) locally.

```sh
npm run --silent intake:impact
```

* `active` counts boards and postings in the current supplement. Existing companies and repeated submissions cannot inflate this number.
* `links` groups distinct inbox URLs by operational state. A website and its ATS can be different inbox links for a single employer.
* `confirmation` measures elapsed milliseconds from the original insert to the first successful search for an active import. It excludes historical receipts without both timestamps. A null median means there are no observations.
* `reservations` reports the ledger and the maximum credits reserved. Consult the provider for actual charges.
* `observedActions` is optional and approximate. To collect these browser totals, set `MAP_INTAKE_COUNTS=1` on the private publisher before startup. The default is off. The UI observes the search exclusion setting, Do Not Track and Global Privacy Control. The [server](http.mjs) also checks the HTTP signals.

The optional action endpoint accepts one allowlisted event via same-origin POST. The counter table holds only an event name and total. Entry points are `link` (search by URL), `missing` (name recovery), `story` (sharing scene) and `other`. Each has a `_sent` count for a newly issued receipt and a `_published` count when that same open form observes a verified new import. A closed tab can miss a confirmation. `added_job_open` counts openings of community jobs, including repeat visits. The report displays `<5` for totals below five, including zero. These counters cannot identify unique visitors or attribute a job opening to a contributor. No HTTP endpoint serves the report.

## Verify, recover and read changes

Run the following commands in another shell with the same configuration. Wait for the first successful addition and its background delivery before checking the handoff.

```sh
npm run intake:check
npm run intake:handoff
npm run intake:triage
npm run intake:pending
npm run intake:pending -- "$LAST_ACCEPTED_EDITION"
```

For an existing board with changed listings, use [the private refresh procedure](SHARED.md#refresh-one-admitted-employer). It separates reviewing a diff, rebuilding the small layer, confirming the original receipt, publishing to readers and [reconciling corrections for a downstream consumer](SHARED.md#hand-off-changes-to-another-consumer). Each service keeps its own accepted checkpoint.

* `intake:check` audits the current private edition. It checks hashes for the three supplement files, exact searches, posting references, titles, URLs, locations, source bindings, logos, budget reservations and the persisted local MCP handoff. A remote job may have no city.
* `intake:handoff` reruns the [delivery step](handoff.mjs). A separate process normally starts it after activation and on restart. If it fails, the supervisor retries up to three times. The public cards and their keys are sealed with the search rows, so recovery needs no browser, second crawl or logo purchase. Repeating an intact delivery yields the same batch. A mismatch fails closed. Investigate a corrupted directory before restoring it from a trusted copy.
* `intake:triage` compares the verified batch against both Map indexes by stable posting ID and the pinned employer registry. It prints counts and revisions only. Exit 0 means every source can proceed to further checks or the layer is empty. Exit 2 requires review, including a board already registered, withdrawn or stopped. Exit 1 means verification failed. On 1 or 2, stop before exporting or publishing. Keep the original receipts and resolve the discrepancy with the registry owner. This command never submits a board, updates a checkpoint or opens a PR.
* `intake:pending` verifies the active delivery and produces a private batch of previously unseen boards. The first call without a checkpoint includes all additions. Later calls take the last accepted 24-character edition ID. The [consumer](consumer.mjs) rechecks exclusions and the contents of the new batch. It rejects an unrelated or expired checkpoint and refuses to treat changed or withdrawn sources as additions.

The pending check revalidates the whole active layer even when a consumer has already accepted the latest batch. If the active pointer changes while the command is running, rerun it from the last accepted checkpoint. An immutable historical batch is evidence only. A retired source stays excluded until the registry owner explicitly resolves it.

Inside `$MAP_INTAKE_DIR/outbox`, `<edition>.ready.json` identifies the verified cumulative `<batch>/`. The registry application reopens the stored index and runs `search_postings` and `get_postings` before the marker is written. The dialog's `ready` state means the jobs are searchable on this map. The delivery marker certifies only the local handoff. Neither means the public registry or public MCP has accepted a change.

| File in a batch | Purpose |
| --- | --- |
| `manifest.json` | Counts and file digests. The directory name is derived from the hashes. |
| `index.json`, `cards/`, `sources/` | Queryable public cards and their sources in the registry's index format. |
| `suggestions.ndjson` | Employer proposals validated with the registry importer. Review, deduplicate against the current registry and apply its admission policy before preparing a contribution. |
| `text-tasks.json` | Stable source, posting and card IDs plus a revision hash of the public card. The task contains no job description or contributor data. Text retrieval and permissions are a separate step. |

A nonempty `intake:pending` result names a smaller batch under `outbox/changes/<batch>/`. Each downstream service keeps its own cursor. Process the batch idempotently and persist its `edition` only after successful acceptance. A retry from the same checkpoint can include later arrivals. Deduplicate by stable source and posting IDs and use the revision for enrichment. An up-to-date checkpoint returns zero counts and writes no batch. These commands neither advance external cursors nor send data upstream.

Restart with the same directory and base to resume. The publisher reclaims expired leases. Keep historical revisions while receipts, links or consumers depend on them. To revert to the closed catalog, stop the supervisor and start the regular Map server with private intake settings unset. Preserve the inbox and ledger. At a base change, reconcile accepted IDs with the new catalog, recheck outstanding sources and take a new checkpoint. The trial supports additions only. It has no scheduled refresh or withdrawal worker.

## Before hosting

Keep the existing suggestion service in front of one durable inbox. Use an isolated worker, controlled submission volume and a shared release pointer across replicas. Publish and invalidate the version manifest consistently at the CDN. Set retention and withdrawal policies for receipts, sources and historical editions. Reconcile with each daily registry release and deduplicate outstanding proposals before submitting them for review. Check the real registry admission, official MCP results and corresponding active map separately before making any public claim about their availability. Keep private directories, spending ledgers and signing credentials out of build artifacts. The private supervisor refuses serverless execution.
