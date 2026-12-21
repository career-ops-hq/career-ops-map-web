// The inbox and the Studio journal record different facts. A user action
// creates a timed attempt. A cloud row aggregates every web/CLI receipt for
// the same board. In the default view, show one entry for the two, keeping
// both records accessible from the Piloto and Mis pruebas filters.
//
// Only the private broker can link a receipt to an attempt. Names, hostnames
// (many companies use one ATS), timestamps and counts are not identifiers.
export function groupActivity(rows,active){
  const trials=new Map(rows.filter(r=>r.kind==='pilot').map(r=>[r.id,r]))
  const grouped=new Map(),skip=new Set()
  for(const company of rows){
    if(company.kind!=='cloud')continue
    const matches=company.trials.map(id=>trials.get(id)).filter(Boolean)
    if(!matches.length)continue
    const latest=matches.find(r=>r.id===active)??matches.reduce((a,b)=>a.started>=b.started?a:b)
    // Prefer a running clock or a confirmed result. A lead previously marked
    // pending may have been published or withdrawn since the last attempt.
    const timed=latest.id===active||latest.state===company.state&&
      (latest.result?.version===company.result?.version||latest.result&&company.verified)
    const row=timed?latest:company
    skip.add(company.id)
    for(const trial of matches)skip.add(trial.id)
    grouped.set(row.id,{...row,activity:company,updated:Math.max(latest.updated,company.updated)})
  }
  return rows.flatMap(r=>grouped.has(r.id)?[grouped.get(r.id)]:skip.has(r.id)?[]:[r])
    .sort((a,b)=>b.updated-a.updated||b.started-a.started)
}
