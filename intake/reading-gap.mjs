// The provider owner holds its lock across this wait and the entire round.
// The reader still decides whether a hold or Retry-After forbids sending.
export async function waitForReadingGap({clock,monotonicNow,gapMs,signal}){
  if(!Number.isSafeInteger(gapMs)||gapMs<2000||gapMs>60000)throw new RangeError('Invalid reading gap')
  if(signal!==undefined&&!(signal instanceof AbortSignal))throw new TypeError('Invalid abort signal')
  signal?.throwIfAborted()
  if(typeof clock?.sleep!=='function'||typeof monotonicNow!=='function')throw new TypeError('Invalid reading clock')

  function sample(){
    const now=monotonicNow()
    signal?.throwIfAborted()
    if(!Number.isFinite(now)||now<0||now>Number.MAX_SAFE_INTEGER)throw new RangeError('Invalid monotonic time')
    return now
  }

  const start=sample()
  if(start>Number.MAX_SAFE_INTEGER-gapMs)throw new RangeError('Reading gap exceeds clock range')
  let previous=start,remaining=gapMs
  // Bound repeated short sleeps so a broken clock cannot spin indefinitely.
  for(let attempt=0;attempt<32;attempt++){
    await clock.sleep(remaining)
    signal?.throwIfAborted()
    const now=sample()
    if(now<=previous)throw new RangeError('Monotonic time did not advance')
    // Subtract the integer gap first. For fractional starts, now-start
    // can round to gapMs while a fraction of a millisecond remains.
    remaining=Math.ceil(start-(now-gapMs))
    if(remaining<=0)return
    previous=now
  }
  throw new Error('Reading gap retry limit reached')
}
