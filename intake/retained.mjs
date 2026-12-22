// Only the operator can supply proof of a previous Map publication. Keep the
// capability separate from candidate admission and out of serialized options.
export const recheckProjection=Symbol('recheckProjection')

const text=value=>typeof value==='string'&&value.length>0&&value.trim()===value
const check=ok=>{if(!ok)throw Error()}

function partition(readings,{boards,duplicates,review}){
  check(duplicates===0&&review===0&&Array.isArray(boards)&&boards.length===readings.length)
  // The registry sorts by identity, not by the sealed source order.
  const byUrl=new Map(boards.map(board=>[board.url,board]))
  const keys=new Set(),identities=new Set(),candidates=[],registered=[]
  for(const row of readings){
    const board=byUrl.get(row.url)
    check(board&&text(row.key)&&!keys.has(row.key)&&text(board.identity)&&!identities.has(board.identity))
    byUrl.delete(row.url)
    keys.add(row.key)
    identities.add(board.identity)
    if(board.status==='candidate')candidates.push(row)
    else if(board.status==='registered')registered.push({row,identity:board.identity})
    else throw Error()
  }
  check(!byUrl.size)
  return {candidates,registered}
}

export function withRetention(eligibility,verifyRetained){
  if(verifyRetained===undefined)return eligibility
  if(typeof verifyRetained!=='function'||typeof eligibility?.audit!=='function'||
     typeof eligibility.assertCurrent!=='function'||typeof eligibility.requireCandidates!=='function')
    throw TypeError('Invalid Map retention policy')

  return Object.freeze({...eligibility,async [recheckProjection](readings,part,signal){
    // The website bridge adds its assignment fence to the receiving policy.
    // The proof itself must always see the original registry policy.
    const current=()=>{
      signal?.throwIfAborted()
      check(this.assertCurrent()!==false)
    }
    try{
      current()
      const urls=readings.map(row=>row.url)
      check(urls.length&&urls.every(text))
      const audit=await eligibility.audit(urls,signal)
      current()
      const {candidates,registered}=partition(readings,audit)
      if(candidates.length){
        check(await this.requireCandidates(candidates,signal)!==false)
        current()
      }
      if(registered.length){
        check(await verifyRetained({eligibility,registered,part,signal})===true)
        current()
      }
    }catch{
      // Neither a private verifier failure nor an abort reason is public.
      if(signal?.aborted)throw new DOMException('Projection check cancelled','AbortError')
      throw Error('A source now requires registry review')
    }
  }})
}
