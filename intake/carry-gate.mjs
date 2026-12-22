// A carry projects the same collection cut as the ordinary rehearsal, plus
// separately accepted boards. It is a sibling of that Map edition. Keeping
// the clock at the collection timestamp prevents a false freshness signal.
// The caller has already checked the collection and the input files.
import assert from 'node:assert/strict'

const pin=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const count=value=>Number.isSafeInteger(value)&&value>=0

/** Only for local projection. Never turn this receipt into a release. */
export function checkCarriedCut(base,next,report,expected){
  const {decision,prior,summary,digest,replay}=expected
  assert([decision,prior,summary,digest,replay,base.hash].every(pin))
  assert.equal(new Set([decision,prior,summary,digest,base.hash]).size,5)
  assert.equal(replay,digest)
  assert.deepEqual(report.carry,{decision,prior,summary})
  assert.equal(report.kind,'map-local-carry-v1')
  assert.equal(report.base,base.hash)
  assert.equal(report.candidate,digest)
  assert.equal(next.hash,digest)
  assert.equal(next.index.built_at,base.index.built_at)
  const before=base.index.totals,after=next.index.totals,delta=report.joined
  assert([before.sources,before.listed,before.not_listed,after.sources,after.listed,after.not_listed,
    delta.new_cards,delta.new_sources,delta.cards,delta.sources].every(count))
  assert.equal(before.other_states,0)
  assert.equal(after.other_states,0)
  assert(delta.new_sources>0&&delta.new_sources<=30&&delta.new_cards>=delta.new_sources)
  assert.equal(after.not_listed,before.not_listed)
  assert.equal(after.listed,before.listed+delta.new_cards)
  assert.equal(after.sources,before.sources+delta.new_sources)
  assert.equal(delta.sources,after.sources)
  assert.equal(delta.cards,after.listed+after.not_listed)
}
