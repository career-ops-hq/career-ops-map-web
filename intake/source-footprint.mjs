import { Buffer } from 'node:buffer';

/** Diagnostic only, after the writer has validated the catalog and its full plan. */
export function sourceFootprint(cards, canonicalJson, sourceKey) {
  const bySource = new Map();
  let total = 0;
  for (const card of cards) {
    const bytes = Buffer.byteLength(canonicalJson(card));
    const key = sourceKey(card.source) ?? '';
    bySource.set(key, (bySource.get(key) ?? 0) + bytes);
    total += bytes;
  }

  // Rank raw keys first. Different keys can have the same display name.
  return [...bySource]
    .sort(([a, aBytes], [b, bBytes]) => bBytes - aBytes || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 10)
    .map(([key, bytes]) => ({
      source: key.replaceAll('\n', '/'),
      bytes,
      share: total ? Number((bytes / total).toFixed(4)) : 0,
    }));
}
