// Check every own counter, including new reasons and non-enumerable
// properties on objects supplied directly by a local adapter.
function countersAreZero(counts,required){
  return counts!==null&&typeof counts==='object'&&!Array.isArray(counts)&&
    required.every(key=>Object.hasOwn(counts,key))&&Reflect.ownKeys(counts).every(key=>counts[key]===0)
}

// A transition can still serve the previous digest. Readiness applies to
// this read only and grants no permission to publish.
export function confirmedCatalog(status){
  try{
    const store=status?.store,catalog=status?.catalog,digest=catalog?.digest
    if(status?.available===true&&store?.phase==='ready'&&
       typeof digest==='string'&&/^[a-f0-9]{64}$/.test(digest)&&
       countersAreZero(store.failed,['unreachable','rows_missing','query_failed'])&&
       countersAreZero(store.skipped,['card_not_json','id_not_the_cards']))return catalog
  }catch{
    // A throwing accessor must not expose the response through its error.
  }
  throw Error('Unconfirmed MCP catalog')
}
