// Process-local limits cover both many tiny entries and one very large one.
// The caller chooses the unit (bytes, ids, etc.). No key is persisted.
export function lru(limit,budget=Infinity){
  const entries=new Map()
  let used=0
  function remove(key){
    const row=entries.get(key)
    if(!row)return
    used-=row.weight
    entries.delete(key)
  }
  return {
    get(key){
      const row=entries.get(key)
      if(!row)return
      entries.delete(key)
      entries.set(key,row)
      return row.value
    },
    put(key,value,weight=1){
      remove(key)
      if(weight>budget||!limit)return value
      while(entries.size>=limit||used+weight>budget)remove(entries.keys().next().value)
      entries.set(key,{value,weight})
      used+=weight
      return value
    },
    remove
  }
}
