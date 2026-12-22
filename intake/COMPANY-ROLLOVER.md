# Keeping a company page across a catalog update

A visitor can share a link from a fast Map receipt while the registry is still reviewing the employer. Later the daily catalog supplies the actual list of jobs. The handoff below lets Map reuse the approved page, including its previous URL, without importing yesterday's jobs a second time.

This is an offline operator procedure. It runs once per prepared edition, outside the web request path. It makes no calls to an employer, an image provider or a deployment API.

## Inputs and ownership

| Input | Evidence the operator needs |
| --- | --- |
| New publication | The directory and exact digest confirmed by the registry and the serving MCP, or an explicitly marked private rehearsal |
| Approved selection | Up to 200 single-board identities from the [acknowledged receipt and registry comparison](REFERRALS.md#prove-the-result), each with an independent identity and domain review |
| Base inventory | The last approved Map `data/logos` tree, with all retained aliases and historical companies |
| Reviewed inventory | A sealed directory in the same format, with the verified pilot profiles, assets and three JSON indexes |
| Workspace | A fresh private directory on the build volume, separate from both inputs and any serving copy |

The first-time selection is the intersection of boards admitted by the registry and profiles approved by the operator. Supply only those rows. Never populate the selection from a submitted domain, a response from an image service or a list of search hits. If the receipt, ownership evidence or edition changes, review the intersection again.

Each selected record has seven fields. `key` is the regional source key returned by the registry. `board` is the literal `ats:account` used by the brand index. `id` is the 20-character company identifier already used in the receipt. `name` and `domain` are the reviewed employer and domain. `slug` is the permanent page. `oldSlug` is the receipt link produced by `profileSlug(name,id)`. Keep this projection, its original receipt and the input directory hashes private.

## Prepare and check

Run the following inside a trusted local operator module. The operator supplies the variables in the table above and the pinned registry's `sourceKey`. The module paths below are relative to the repository root.

```js
import {publishedCompanies} from './intake/company-rollover.mjs'
import {stageCompanyProfiles} from './intake/company-stage.mjs'
import {verifyCompanyBindings} from './intake/company-bindings.mjs'

const comparison = publishedCompanies({
  dir: publicationRoot, hash: publicationDigest, sourceKey,
  reviewed: approvedSelection
})
const stage = stageCompanyProfiles({
  base: previousInventory, reviewed: pilotInventory,
  selected: comparison.selected, parent: privateBuildRoot
})
```

1. Check `comparison.totals`. The registry source counters distinguish active, empty and missing boards. The account and region must match. Two live regions claiming the same brand key require review. The card pass streams the local shards once for the whole selection and keeps just the active identifiers for those accounts. A company with a changed employer label needs review.
2. Keep `comparison.expected` in the private build record with the publication digest. Verify `stage.added` and `stage.proof`. The proof covers the three output indexes and the file digests of the selected profiles. It complements the independent review of the inventories. Reapplying an unchanged record preserves its ID and both slugs.
3. Put `stage.dir` at `data/logos` in a new, isolated build tree before running [catalog preparation](../refresh-catalog.mjs). The stage materializes the base profiles even if the old directory is a shared link. Only the exact reviewed profile, icon, wordmark and banner can cross from the pilot. Initials remain initials when no approved artwork is present. For an empty selection keep using the normal base inventory. Never replace the live tree during preparation.
4. Verify the new edition manifest, its catalog digest and file hashes. Then check the prepared indexes. The expected references come from the new official publication. Withdrawals, newly opened roles and changed job counts can all be legitimate.

```js
if (prepared.manifest.hash !== publicationDigest) throw Error('Wrong edition')
if (comparison.expected.length) {
  const result = verifyCompanyBindings({
    catalog: prepared.catalog, brands: prepared.brands,
    expected: comparison.expected
  })
  if (result.companies !== comparison.totals.active ||
      result.postings !== comparison.totals.listed) throw Error('Incomplete handoff')
}
```

5. Open `/map/company/<oldSlug>` in a fresh client. It must redirect to `/map/company/<slug>`. Verify the HTML seed, local logo response and exact `org` search. Compare every page of results by reference, employer and original URL against the new edition. Check the same companies by ordinary text entry and in the serving MCP. Report offers with a known country separately from offers with a city marker.
6. Reconcile the remaining supplement and any held boards. Keep the public release decision separate. A later edition can retire a posting while its previous URL and identity stay reserved. Keep the prior edition available for rollback.

## If the check fails

Discard only the incomplete stage. Preserve both input directories and the serving reader. Resolve a changed domain, ambiguous account, conflicting slug or image mismatch with a new review. When a board is empty or absent, check the collection report before concluding that jobs closed. A simple increase in the global count does not prove that a particular company reached either reader.

Exercise the transition offline with `node --test test/intake-company-{rollover,carry,stage,bindings}.test.mjs` in a shell that supports brace expansion. The fixtures cover missing sources, reused accounts across regions, changed labels, unrelated profiles, duplicate identities, closed postings and broken redirects in the stored metadata.
