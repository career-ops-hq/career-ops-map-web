import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseDeepPage } from '../intake/deep-page-probe.mjs';

// Deliberately keep and sort every hit in this small, independent oracle.
function reference(ids, titleFor) {
  const hits = new Map();
  for (const [seq, id] of ids) {
    for (const word of new Set(titleFor(id).split(' '))) {
      if (!word) continue;
      if (!hits.has(word)) hits.set(word, []);
      hits.get(word).push(seq);
    }
  }
  if (!hits.size) return null;
  const [word] = [...hits.keys()].sort().sort((a, b) => hits.get(b).length - hits.get(a).length);
  const descending = hits.get(word).sort((a, b) => b - a);
  const index = descending.length >= 500 ? 489 : Math.max(0, descending.length - 11);
  return { word, cursor: descending[index], match: index + 1 };
}

function catalog(size) {
  const ids = new Map();
  for (let i = 0; i < size; i++) ids.set(13 + i * 17, String(i));
  return ids;
}

function compare(titles) {
  const ids = catalog(titles.length);
  const expected = reference(ids, (id) => titles[id]);
  const calls = new Uint8Array(ids.size);
  const actual = chooseDeepPage(ids, (id) => {
    calls[id]++;
    return titles[id];
  });
  assert.deepEqual(actual, expected);
  assert.ok(calls.every((n) => n === 1 || n === 2));
  return { actual, calls };
}

test('skips empty terms, counts once per card and breaks ties by raw JS string order', () => {
  assert.equal(compare([]).actual, null);
  assert.equal(compare(['', '   ']).actual, null);
  assert.deepEqual(compare(['  z z z   a ', 'a', 'z']).actual, { word: 'a', cursor: 30, match: 1 });
  assert.equal(compare(['é  e\u0301 é']).actual.word, 'e\u0301');
  assert.equal(compare(['\ue000 𐀀', '𐀀 \ue000']).actual.word, '𐀀');
  assert.equal(compare(['a\tb a\u00a0b', 'a\tb']).actual.word, 'a\tb');
  assert.equal(compare(['Z z', 'z Z']).actual.word, 'Z');
});

test('selects the exact descending rank on sparse sequences without a second pass for a stable winner', () => {
  for (const [count, cursor, match] of [
    [1, 13, 1], [10, 166, 1], [11, 183, 1], [12, 183, 2],
    [489, 183, 479], [490, 183, 480], [499, 183, 489], [500, 183, 490], [501, 200, 490],
  ]) {
    const { actual, calls } = compare(Array(count).fill('needle needle'));
    assert.deepEqual(actual, { word: 'needle', cursor, match });
    assert.ok(calls.every((n) => n === 1));
  }
});

test('a late winner uses exact terms and stops at the required ascending hit', () => {
  const forms = ['art', 'art art', 'art other', 'other art', '  other  art   other '];
  const titles = Array(500).fill('a cart artful').concat(Array.from({ length: 501 }, (_, i) => forms[i % forms.length]));
  const { actual, calls } = compare(titles);
  assert.deepEqual(actual, { word: 'art', cursor: 13 + 511 * 17, match: 490 });
  assert.ok(calls.slice(0, 512).every((n) => n === 2));
  assert.ok(calls.slice(512).every((n) => n === 1));
});

test('does not mix the former leader into a partially refilled buffer', () => {
  for (const lead of [10, 11, 12, 490]) {
    const { calls } = compare(Array(lead).fill('a').concat(Array(501).fill('z')));
    if (lead <= 11) assert.ok(calls.every((n) => n === 1));
  }
  const { calls } = compare(Array(498).fill('a').concat(Array(499).fill('z')));
  assert.ok(calls.every((n) => n === 1));
});

test('handles a large hit count and gaps near the largest safe sequence', () => {
  const count = 100_000;
  const ids = new Map();
  for (let i = count - 1; i >= 0; i--) ids.set(Number.MAX_SAFE_INTEGER - i * 3, String(i));
  const expected = reference(ids, () => '東京 東京');
  let calls = 0;
  const actual = chooseDeepPage(ids, () => { calls++; return '東京 東京'; });
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual, { word: '東京', cursor: Number.MAX_SAFE_INTEGER - 489 * 3, match: 490 });
  assert.equal(calls, count);
});

test('rejects invalid order, sequences, identifiers and titles', () => {
  const title = () => 'word';
  assert.throws(() => chooseDeepPage(new Map([[9, 'a'], [7, 'b']]), title), /seq/i);
  for (const seq of [0, -1, 1.1, 2 ** 53, NaN, Infinity, '1', 1n]) {
    assert.throws(() => chooseDeepPage(new Map([[seq, 'a']]), title), /seq/i);
  }
  for (const id of ['', null, false, 1, {}]) {
    assert.throws(() => chooseDeepPage(new Map([[1, id]]), title), TypeError);
  }
  for (const value of [undefined, null, 1, ['word'], {}]) {
    assert.throws(() => chooseDeepPage(catalog(1), () => value), TypeError);
  }
});

test('counts only leader hits across gaps and ignores temporary ties within a title', () => {
  const titles = Array.from({ length: 2400 }, (_, i) => i % 3 === 0 ? 'z a z a' : ' ');
  const { calls } = compare(titles);
  assert.ok(calls.every((n) => n === 1));
});

test('rejects invalid lookups without disclosing the title or returning a guessed cursor', () => {
  const ids = catalog(1001);
  assert.throws(() => chooseDeepPage([], () => 'a'), TypeError);
  assert.throws(() => chooseDeepPage(ids, null), TypeError);
  assert.throws(() => chooseDeepPage(ids, () => { throw new Error('private text'); }),
    (error) => !error.message.includes('private text') && !error.cause);

  // The new leader has only one buffered hit, so a second lookup is required.
  for (const invalid of [null, '']) {
    let calls = 0;
    const titleFor = (id) => {
      if (++calls > ids.size) return invalid;
      return Number(id) < 500 ? 'a' : 'z';
    };
    assert.throws(() => chooseDeepPage(ids, titleFor), invalid === null ? TypeError : /matches changed/);
    assert.ok(calls > ids.size && calls <= 2 * ids.size);
  }
});
