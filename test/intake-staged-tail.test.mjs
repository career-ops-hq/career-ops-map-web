import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stagedTail } from '../intake/staged-tail.mjs';

// Insert the even sequences backwards, then the odd ones, to expose accidental sorting.
function picture(size) {
  const rows = new Map();
  function add(seq) {
    rows.set(seq, Object.freeze({
      seq, id: String(seq), card_sha256: 'digest-' + seq,
      places_version: 'places', roles_version: 'roles',
    }));
  }
  for (let i = size - size % 2; i > 0; i -= 2) add(i);
  for (let i = 1; i <= size; i += 2) add(i);
  return rows;
}

// The writer filters before sorting the expected placement.
function filtered(rows, above) {
  return Array.from(rows.values()).filter((row) => !above || row.seq > above);
}

test('matches the original filter in iteration order, including both sides of one percent', () => {
  for (const size of [1, 7, 99, 100, 101, 199, 200, 201, 999, 1000, 1001, 5000, 10001]) {
    const rows = picture(size);
    const original = [...rows];
    const limit = Math.floor(size / 100);
    for (const count of new Set([0, 1, limit - 1, limit, limit + 1, Math.floor(size / 2), size])) {
      if (count < 0 || count > size) continue;
      const above = size - count;
      const expected = filtered(rows, above);
      const view = stagedTail(rows, above);
      assert.equal(view.compact, above > 0 && count * 100 <= size);
      const selected = view.expectedAt(above);
      assert.deepEqual(filtered(selected, above), expected);
      if (view.compact) {
        const kept = [...selected.values()];
        assert.equal(kept.length, count);
        kept.forEach((row, i) => assert.equal(row, expected[i]));
      } else {
        assert.equal(selected, rows);
        assert.equal(view.expectedAt(above + 1), rows);
      }
    }
    assert.deepEqual([...rows], original);
  }
});

test('keeps the original set for a nonpositive or unusable visible limit', () => {
  const rows = picture(200);
  for (const above of [0, -1, 199.5, '200', 200n, undefined, null, NaN, Infinity, 2 ** 53]) {
    const view = stagedTail(rows, above);
    assert.equal(view.compact, false);
    assert.equal(view.expectedAt(199), rows);
  }
});

test('rejects any changed captured limit before exposing even an empty compact tail', () => {
  for (const [rows, above] of [[new Map(), 10], [picture(200), 200], [picture(200), 198]]) {
    const view = stagedTail(rows, above);
    assert.equal(view.compact, true);
    for (const changed of [above - 1, above + 1, String(above), undefined]) {
      assert.throws(() => view.expectedAt(changed), /visible_max_seq/);
    }
    assert.deepEqual([...view.expectedAt(above).values()], filtered(rows, above));
  }
});

// Only the expected side may be compacted. The first FTS page also exposes
// nonpositive rowids, even when there are no expected rows above the limit.
function matchesPlacement(view, above, indexed) {
  const expected = filtered(view.expectedAt(above), above).sort((a, b) => a.seq - b.seq);
  const actual = [...indexed.values()].filter((row) => row.seq <= 0 || row.seq > above)
    .sort((a, b) => a.seq - b.seq);
  const fields = ['seq', 'id', 'card_sha256', 'places_version', 'roles_version'];
  return actual.length === expected.length &&
    actual.every((row, i) => fields.every((key) => row[key] === expected[i][key]));
}

test('an empty tail still allows the writer to detect invalid FTS rowids', () => {
  const rows = picture(100);
  const view = stagedTail(rows, 100);
  assert.ok(matchesPlacement(view, 100, rows));
  for (const seq of [0, -1]) {
    const indexed = new Map(rows);
    indexed.set(seq, { seq });
    assert.equal(matchesPlacement(view, 100, indexed), false);
  }
});

test('a same-size reread cannot replace the expected posting identity or edition', () => {
  const view = stagedTail(picture(100), 99);
  for (const key of ['id', 'card_sha256', 'places_version', 'roles_version']) {
    const indexed = picture(100);
    indexed.set(100, { ...indexed.get(100), [key]: 'changed' });
    assert.equal(matchesPlacement(view, 99, indexed), false);
  }
});

test('retains the independent expectation across a reread and detects a moved posting', () => {
  const rows = picture(200);
  const above = 198;
  const last = rows.get(200);
  const view = stagedTail(rows, above);
  rows.clear();
  const reread = picture(200);
  reread.delete(200);
  reread.set(201, { ...last, seq: 201 });

  assert.equal([...view.expectedAt(above).values()][0], last);
  assert.equal(matchesPlacement(view, above, reread), false);
  // Rebuilding the expectation from the committed rows would mask the move.
  assert.ok(matchesPlacement(stagedTail(reread, above), above, reread));
  assert.ok(matchesPlacement(view, above, picture(200)));
});
