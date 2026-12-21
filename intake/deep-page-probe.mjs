const DEEP_RANK = 490;
const EARLY_RANK = 11;

function checkedTitle(seq, previous, id, titleFor) {
  if (!Number.isSafeInteger(seq) || seq <= previous) {
    throw new RangeError('Expected strictly increasing positive safe sequence numbers');
  }
  if (typeof id !== 'string' || !id) throw new TypeError('Expected a nonempty card id');
  let title;
  try {
    title = titleFor(id);
  } catch {
    // A projection error can include the original title.
    throw new Error('FTS title lookup failed');
  }
  if (typeof title !== 'string') throw new TypeError('Expected an FTS title string');
  return title;
}

function ascendingHit(idOfSeq, titleFor, word, remaining) {
  const prefix = word + ' ';
  const suffix = ' ' + word;
  const middle = suffix + ' ';
  let previous = 0;
  for (const [seq, id] of idOfSeq) {
    const title = checkedTitle(seq, previous, id, titleFor);
    previous = seq;
    if (title === word || title.startsWith(prefix) || title.endsWith(suffix) || title.includes(middle)) {
      if (--remaining === 0) return seq;
    }
  }
  throw new Error('FTS matches changed between passes');
}

/** The writer supplies a stable, one-to-one map and already tokenized FTS titles. */
export function chooseDeepPage(idOfSeq, titleFor) {
  if (!(idOfSeq instanceof Map) || typeof titleFor !== 'function') {
    throw new TypeError('Expected a sequence map and a title lookup');
  }
  const terms = new Map();
  const recent = [];
  let leader = null;
  let leaderHits = 0;
  let previous = 0;
  for (const [seq, id] of idOfSeq) {
    const title = checkedTitle(seq, previous, id, titleFor);
    previous = seq;
    const before = leader;
    // Scan ASCII spaces without allocating an array of repeated terms.
    for (let start = 0; start < title.length;) {
      let end = title.indexOf(' ', start);
      if (end < 0) end = title.length;
      const word = title.slice(start, end);
      start = end + 1;
      if (!word) continue;

      let term = terms.get(word);
      if (!term) {
        term = { word, count: 0, last: 0, early: 0 };
        terms.set(word, term);
      }
      // Strict sequence order makes the last hit a per-card duplicate check.
      if (term.last === seq) continue;
      term.last = seq;
      term.count++;
      if (term.count <= EARLY_RANK) term.early = seq;
      if (!leader || term.count > leader.count || (term.count === leader.count && term.word < leader.word)) {
        leader = term;
      }
    }

    // Track only the final leader of each card, including a tie resolved on its last token.
    if (leader !== before) leaderHits = 0;
    if (leader?.last === seq) {
      recent[leaderHits % DEEP_RANK] = seq;
      leaderHits++;
    }
  }
  if (!leader) return null;

  const { word, count } = leader;
  const index = count >= 500 ? DEEP_RANK - 1 : Math.max(0, count - EARLY_RANK);
  // In ascending order this is the last hit up to 11, then hit 11 through 500.
  const fromStart = count - index;
  let cursor;
  if (fromStart <= EARLY_RANK) {
    cursor = leader.early;
  } else if (leaderHits >= DEEP_RANK) {
    // Once full, the next slot to overwrite is the 490th hit from the end.
    cursor = recent[leaderHits % DEEP_RANK];
  } else {
    cursor = ascendingHit(idOfSeq, titleFor, word, fromStart);
  }
  return { word, cursor, match: index + 1 };
}
