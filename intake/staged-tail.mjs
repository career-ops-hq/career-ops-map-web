// Keep the closure outside the selection loop's scope. A compact view must
// never capture the original map, even through a fallback branch.
function placementView(expected, above) {
  const compact = above !== undefined;
  return {
    compact,
    expectedAt(ceiling) {
      if (compact && ceiling !== above) {
        throw new Error('visible_max_seq changed after compacting the staged tail');
      }
      return expected;
    },
  };
}

/**
 * For the 0.4 pre-switch placement check only. Pass the captured visible_max_seq
 * to expectedAt. The writer still rereads all rows, checks nonpositive FTS rowids
 * and uses full snapshots for undo, recovery and ready checks.
 */
export function stagedTail(rows, above) {
  if (!(rows instanceof Map) || !Number.isSafeInteger(above) || above <= 0) {
    return placementView(rows);
  }

  const limit = Math.floor(rows.size / 100);
  const tail = [];
  for (const row of rows.values()) {
    if (row.seq > above) {
      if (tail.length === limit) return placementView(rows);
      tail.push(row);
    }
  }
  return placementView(tail, above);
}
