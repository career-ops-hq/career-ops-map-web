// Aggregate only public fields from the selected edition. No job title, URL
// or full card has to be loaded to draw trend bars or a list of employers.
const daySeconds=86400
// Match SQLite's BINARY collation for tied company names, including non-Latin
// characters for which JavaScript's UTF-16 order can differ from UTF-8.
const compareNames=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b))

export function summaries(columns,markets,asOf){
  const {company,companies,geo,seen}=columns
  const end=Math.floor(Date.parse(asOf)/1000)
  // Keep the five leaders, not a fully sorted list of every employer.
  // Ordinals let us count in a small flat array even for the entire world.
  function employers(ids,limit,withExample=false){
    const hits=new Uint32Array(companies.length)
    const first=withExample?new Uint32Array(companies.length):null
    for(const id of ids){
      const key=company[id]
      if(!hits[key]++&&first)first[key]=id
    }
    const rows=[]
    for(let i=0;i<companies.length;i++){
      const n=hits[i],company=companies[i]
      if(!company||!n||(rows.length===limit&&n<rows[limit-1].n))continue
      rows.push(first?{id:first[i],company,n}:{company,n})
      rows.sort((a,b)=>b.n-a.n||compareNames(a.company,b.company))
      if(rows.length>limit)rows.pop()
    }
    return rows
  }
  function insights(ids){
    // First appearance of cards still listed today, not historical vacancy totals.
    const series=[0,0,0,0],periods=[0,0,0]
    for(const id of ids){
      const seconds=end-seen[id]
      if(!seen[id]||seconds<0||seconds>=30*daySeconds)continue
      const age=Math.floor(seconds/daySeconds)
      if(age<28)series[3-Math.floor(age/7)]++
      if(age<1)periods[0]++
      if(age<7)periods[1]++
      periods[2]++
    }
    return {matches:ids.length,series,periods,employers:employers(ids,5),built:asOf}
  }
  function discovery(ids){
    const counts=new Uint32Array(companies.length)
    const groups=new Array(companies.length)
    for(const id of ids){
      const codes=markets[geo[id]],key=company[id]
      if(!codes.length)continue
      const group=groups[key]??=new Set()
      counts[key]++
      for(const cc of codes)group.add(cc)
    }
    const rows=[]
    for(let i=0;i<companies.length;i++){
      const group=groups[i]
      if(!companies[i]||!group||group.size<2||(rows.length===5&&group.size<rows[4].markets.size))continue
      rows.push({name:companies[i],markets:group,n:counts[i]})
      rows.sort((a,b)=>b.markets.size-a.markets.size||b.n-a.n||compareNames(a.name,b.name))
      if(rows.length>5)rows.pop()
    }
    return rows.map(g=>({...g,markets:[...g.markets].sort()}))
  }
  return {employers,insights,discovery,end}
}
