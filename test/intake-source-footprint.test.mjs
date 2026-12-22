import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceFootprint } from '../intake/source-footprint.mjs';

const card = (provider, title) => ({ source: { provider }, title });
const sourceKey = (source) => source.provider;
const canonicalJson = ({ source, title }) => JSON.stringify({ source, title });

// Only the reference writer builds the text index alongside the stored card.
function rowsFor(c) {
  return {
    postings: { card: canonicalJson(c) },
    postings_fts: { title: c.title.toLowerCase().split(/\s+/).join(' ') },
  };
}

function writerSummary(cards) {
  const utf8 = new TextEncoder();
  const sizes = Object.create(null);
  let total = 0;
  for (const c of cards) {
    const bytes = utf8.encode(rowsFor(c).postings.card).length;
    const key = sourceKey(c.source) ?? '';
    sizes[key] = (sizes[key] ?? 0) + bytes;
    total += bytes;
  }
  // The stable size sort preserves the default string order for ties.
  return Object.keys(sizes).sort().sort((a, b) => sizes[b] - sizes[a]).slice(0, 10).map((key) => ({
    source: key.split('\n').join('/'),
    bytes: sizes[key],
    share: total ? Number((sizes[key] / total).toFixed(4)) : 0,
  }));
}

test('matches the writer across many providers, including late contributions to the top ten', () => {
  const cards = Array.from({ length: 4096 }, (_, i) =>
    card('feed\n' + (i % 1021), 'Málaga 東京 🧭 '.repeat(i % 9)));
  cards.push(card('__proto__', 'x'.repeat(2048)), card('feed\n0', '€'.repeat(1024)));
  assert.deepEqual(sourceFootprint(cards, canonicalJson, sourceKey), writerSummary(cards));
});

test('counts UTF-8 bytes without a trailing LF and groups all missing keys together', () => {
  const cards = [
    card('a\nb\nc', '🧭é'), card('a\nb\nc', 'e\u0301'),
    card(null, '漢'), card(undefined, 'a'), card('', 'b'),
  ];
  const line = (c) => JSON.stringify(c.title);
  assert.deepEqual(sourceFootprint(cards, line, sourceKey), [
    { source: 'a/b/c', bytes: 13, share: 0.5417 },
    { source: '', bytes: 11, share: 0.4583 },
  ]);
});

test('breaks ties on raw UTF-16 keys before display and includes the eleventh key in shares', () => {
  const keys = ['\ue000', '𐀀', 'é', 'a/b', 'a!b', 'a\nb', 'Z', '2', '10', 'Å', 'z'];
  const expected = ['10', '2', 'Z', 'a/b', 'a!b', 'a/b', 'z', 'Å', 'é', '𐀀'];
  assert.deepEqual(sourceFootprint(keys.map((key) => card(key, '')), () => '0', sourceKey),
    expected.map((source) => ({ source, bytes: 1, share: 0.0909 })));
});

test('rounds each share with toFixed even when the displayed shares do not sum to one', () => {
  const cards = [card('small', 'x'), card('large', 'x'.repeat(155))];
  // For 3 / 160, scaling by 10000 before rounding would give 0.0188.
  assert.deepEqual(sourceFootprint(cards, (c) => JSON.stringify(c.title), sourceKey), [
    { source: 'large', bytes: 157, share: 0.9812 },
    { source: 'small', bytes: 3, share: 0.0187 },
  ]);
});

test('handles an empty iterable and a zero total', () => {
  assert.deepEqual(sourceFootprint([], canonicalJson, sourceKey), []);
  assert.deepEqual(sourceFootprint([card('empty', '')], () => '', sourceKey),
    [{ source: 'empty', bytes: 0, share: 0 }]);
});

test('consumes a single-use iterable and finishes each card before pulling the next', () => {
  let opened = false;
  let lines = 0;
  let keys = 0;
  const cards = {
    *[Symbol.iterator]() {
      assert.equal(opened, false);
      opened = true;
      for (let i = 1; i <= 3; i++) {
        yield { source: { provider: 'one' }, get title() { assert.fail('unexpected indexing'); } };
        assert.equal(lines, i);
        assert.equal(keys, i);
      }
    },
  };
  const result = sourceFootprint(cards, () => { lines++; return '0'; }, (s) => { keys++; return sourceKey(s); });
  assert.deepEqual(result, [{ source: 'one', bytes: 3, share: 1 }]);
});

test('propagates failures without returning partial totals or reading further', () => {
  const error = new Error('rejected');
  const reject = () => { throw error; };
  function* input() {
    yield card('first', 'ok');
    yield card('second', 'bad');
    assert.fail('read past a rejected card');
  }
  const line = (c) => c.title === 'bad' ? reject() : canonicalJson(c);
  const key = (s) => s.provider === 'second' ? reject() : sourceKey(s);
  assert.throws(() => sourceFootprint(input(), line, sourceKey), (e) => e === error);
  assert.throws(() => sourceFootprint(input(), canonicalJson, key), (e) => e === error);
  function* interrupted() { yield card('first', 'ok'); reject(); }
  assert.throws(() => sourceFootprint(interrupted(), canonicalJson, sourceKey), (e) => e === error);
});
