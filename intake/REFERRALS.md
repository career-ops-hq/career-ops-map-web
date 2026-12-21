# Sending the registry a reviewed set of employer links

Use this route when the registry team owns provider access. A visitor can submit a public page even when Map has no compatible reader. The original receipt stays in the private inbox. A resolved board can go to the registry for review. The [operator command](run-referral.mjs) prepares files locally. It makes no network requests, sends no messages and starts no future runs.

See [the publication contract](../ARCHITECTURE.md#what-counts-as-published) for the evidence required before calling an employer or an offer visible.

## Who owns what

1. The host stores a sanitized link and acknowledges receipt. A link can come from the web or CLI. Keeping a link does not imply it can be resolved.
2. The operator freezes the inbox projection, the active edition, source exclusions, registry checkout, core revision and relevant pending community proposals. The publisher preserves every earlier veto.
3. [Screening](registry-screen.mjs) checks the ordered input as a group. For each proposal the registry importer must reconstruct both address and key in individual and grouped imports. A disagreement, ambiguous identity or unsupported address stays in review.
4. [The pool](registry-pool.mjs) compares the proposals with the latest core tree, including withdrawals, and pending contributions. It also checks the independent employer importer. A recently merged entry can already be in core while the reader still uses an older commit. [Local concerns](registry-triage.mjs) flag possible agencies and uncertain accounts for review. The registry makes the final determination.
5. [Selection](operator-referral.mjs) removes previously covered, attempted and referred boards, respects provider and origin holds, and retains explicit manual holds. [The selector](registry-delivery.mjs) takes inbox links first and rotates across providers in arrival order within each turn. The delivery limit is shared by both origins. Regions and sites on the same ATS share its cap.
6. Only the operator can reserve an export. The recipient checks board activity, names, provenance and applicable restrictions. The recipient decides which boards to admit. Their regular publication advances the catalog. A separate Map release or an approved fast supplement advances web search.

A successful referral says nothing about a particular job being open. The registry can defer or reject any proposal. The Map fast reader has separate limits and permissions. Never start a second read to race the registry.

## Prepare a private operator directory

Use Node 26 and Git. Set `MAP_REGISTRY_ROOT` to an absolute, trusted, clean checkout of the registry. Set `MAP_EMPLOYER_REPO` to the absolute path of the core repository with the necessary Git objects available locally. Refresh and verify the core reference and review open contributions through the approved repository tooling before freezing the input. The command reads the local `refs/remotes/origin/main`. It cannot detect a change that has not reached that ref or the reviewed input yet.

Keep `STATE` outside all web roots and source control. Use mode `0700` for directories, `0600` for files and absolute paths throughout. Keep protected backups of the entire directory.

| Item | Purpose |
| --- | --- |
| `$STATE/referrals.sqlite` | One durable reservation ledger for every origin and every run. Losing this file requires recovery from backup. |
| `$STATE/turns/provider.sqlite` | Existing provider journal with all attempts and holds. A turn in progress blocks a handoff. |
| `$STATE/outbox/` | Private, immutable review and TSV files under each approved digest. |
| `$SOURCES` | The verified `sources.sqlite` for the full joined edition, including the exclusion directory. |
| `$INPUT` | The operator's private, frozen UTF-8 JSON manifest, at most 32 MiB. |

Provision state once. For a genuinely new installation, create an empty ledger file exclusively with `flag: 'wx'` and mode `0600`, then call `openRegistryLedger(path,{initialize:true}).close()` from [registry-ledger.mjs](registry-ledger.mjs). Only a new operator with no collection history may start an empty journal with [openProviderJournal](provider-journal.mjs). Use a restrictive umask before creating either file. On migration, [inheritProviderHistory](inherit-provider-history.mjs) combines one to eight closed parent journals at a **new** absolute target. It retains attempts and suspensions, rejects conflicts and active turns, and leaves each parent untouched. Resolve active work with its owner before switching. Never substitute a new ledger or journal to work around an uncertain previous operation.

## Freeze the input

The two input forms share the fields below. A fresh manifest is valid for less than two hours. Put no account credentials, user identities, private links, job text or intake tokens in it. The host and registry adapters handle actual records outside the public search bundle.

| Field | Source |
| --- | --- |
| `day`, `issuedAt` | UTC day of intended handoff in `YYYY-MM-DD`, and a fresh UTC timestamp with milliseconds, for example `2026-03-08T12:15:00.000Z`. Planning ahead is possible. Only today's UTC date can be reserved. |
| `base` | Full lowercase SHA-256 of the current closed catalog index header. |
| `core`, `registry` | Reviewed full commit IDs of core `origin/main` and the registry checkout `HEAD`. These differ from the registry reader's pin of core. |
| `systems` | Explicit list of registry-supported, checked ATS families for this review. Respect study holds and terms exclusions. Neither iCIMS nor Rippling is eligible on this route. |
| `evidence` | Lowercase SHA-256 of the private operator evidence for this projection. Keep the underlying record so it can be reproduced. A digest is an integrity check, never an authorization. |
| `covered` | Additional exact source keys from active supplements, earlier sources under protection and concurrent studies. Supply an empty array only after checking those sources. |
| `manual` | Optional exact keys to keep in review. Include unresolved owners, agencies and disputed accounts. |
| `limit`, `maxPerProvider` | Optional integers between 1 and 200. Defaults are 200 and 40. A lower provider limit can leave unused slots. |

### Frozen inbox

Set `mode` to `"inbox"` and include `urls` and `community`. Omit `entries`. The ordered URLs are the complete, deduplicated projection of the closed inbox pass, oldest first, with a deterministic tie breaker. Support is bounded to 5,000 URLs per input. Reconcile aliases across the full population before splitting larger inputs. Supply `community` as a reviewed array of outstanding board coordinates, each with `ats`, `board` and optional `region`. Keep pull request URLs and contributors out of the export. An empty array requires an actual check.

The command rebuilds the pool when planning and again before reservation. `screening` separates already registered, retired, stopped, newly merged, pending, review and screened rows. The second projection, `summary`, divides screened rows into known, paused, review, selected and deferred. Each partition counts links once. A stricter local hold can move a row to review without losing it from the inbox.

### Reviewed mixed origins

For an independently verified mixed batch omit `mode` and provide `entries` instead of `urls` and `community`. The operator must first perform the equivalent current-core and pending-proposal checks. Include only unique board keys, canonical HTTPS board URLs, and ranks from a stable private projection. An entry has `key`, `url`, `name`, `rank` and one `origin`. Use an empty string for an unverified company name. Keep the original account, region and site in the registry key. Never invent them from a guessed domain.

* `inbox` means a link submitted through the web or CLI. The export uses the registry's agreed label for that provenance.
* `public` requires a separate `evidence` field on the entry with the public HTTPS page where the link was found. Discovery never receives a user-submission label.

For both forms, the final [batch check](registry-batch.mjs) reimports the selected links and checks exact identity. Both exports are UTF-8, tab-separated, without a header. Columns are board URL, verified name or blank, and provenance. The files are sorted by key for reproducibility. This order has no bearing on the order of provider requests.

## Plan, reserve and reconcile

```sh
umask 077
node intake/run-referral.mjs status "$STATE" "$DAY"
node intake/run-referral.mjs plan "$STATE" "$INPUT" "$SOURCES"
```

An empty plan has no approval digest. For a nonempty plan, review the private sources and the aggregate breakdown. Recheck the public core revision, open proposals, publication, holds, and supplements immediately before using the approval. If any evidence changed, stop and generate a fresh manifest. The program binds the file bytes, registry policy, journal, directory matches, previous referrals and exact export to the approval. It cannot independently verify an external human decision or the completeness of a hand-curated list.

```sh
node intake/run-referral.mjs reserve "$STATE" "$INPUT" "$SOURCES" "$DIGEST"
node intake/run-referral.mjs status "$STATE" "$DAY"
```

Only a `reserved` record with the exact digest authorizes review of that day's exported files. The [package writer](referral-package.mjs) seals `review.json` under `$STATE/outbox/$DIGEST/`, claims the one UTC-day slot transactionally and exports the nonempty `inbox.tsv` and `public.tsv` files. Give only the appropriate TSV files to the authorized recipient, through the agreed private channel. Never send the review archive, intake database, or operator credentials.

After a confirmed receipt, retain the receipt separately. Record the SHA-256 of its stable receipt reference. The acknowledgement records delivery only.

```sh
node intake/run-referral.mjs ack "$STATE" "$DAY" "$DIGEST" "$RECEIPT_SHA256"
```

| Observed state | Recovery |
| --- | --- |
| `unused` | No claim for that day. Verify the journal, earlier receipts and any incomplete review before re-planning. A leftover complete, identical review can be reused. |
| `reserved` with missing TSV | Run `node intake/run-referral.mjs recover "$STATE" "$DAY" "$DIGEST"`. It verifies the sealed review and restores only identical bytes. Recovery sends nothing. Confirm with the recipient before any handoff. |
| `reserved` with uncertain receipt | Reconcile the original digest with the recipient. Do not send another copy on the assumption that the first failed. |
| `acknowledged` | Retain the ledger and the receipt. Follow the board through core, the reader pin, the closed publication and each serving reader. |
| Damaged files, changed policy, conflicting receipt or unknown state | Preserve the evidence, stop the affected operation and reconcile with the owner. Never overwrite the original export. |

## Prove the result

After acknowledgement, trace the sealed review through an exact range of core commits. Use the complete commit before the change as `BEFORE` and the merged commit as `AFTER`. The latter must already be in the local history of `origin/main`. Use the trusted registry checkout and the same private state directory as above.

```sh
node intake/run-referral.mjs trace "$STATE" "$DAY" "$DIGEST" "$BEFORE..$AFTER"
```

The [admission check](registry-admission.mjs) compares the original boards with both trees. The output names the two revisions and the registry reader used for the comparison. It contains aggregate counts for `inbox` and `public`. It never restores the exported TSV files. Keep the sealed review and the acknowledged ledger together.

| Counter | Meaning for one submitted board |
| --- | --- |
| `added` | An unambiguous active match appeared between the two revisions. |
| `existing` | The match was already active before the change. |
| `retired` | The matching account is marked retired. Keep it excluded. |
| `absent` | Neither revision contains the submitted identity or address. |
| `review` | An alias, conflict, identity change or incomplete match needs investigation. |

Include only the matching boards in reports. Even an exact match cannot establish who submitted it first. To count jobs, continue through the publication checks below.

Check the public change against the exact board keys and URLs. Another contribution may share the same merge. A current pin only establishes eligibility for future collection. Check the [closed edition and posting IDs](../ARCHITECTURE.md#measuring-coverage-without-an-ats-request), then search the serving Map and call both MCP tools around a stable official status. Record each result separately. A job that has closed since the trial must remain closed. Preserve the previous release until the [release checklist](../ARCHITECTURE.md#release-checklist) passes.
