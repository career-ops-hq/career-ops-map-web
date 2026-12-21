// Studio only. The coordinator removes ref and target before serving the panel.
const day=86400
const lifetime=30*day

// Keep D1 metadata, including diagnostics, outside the snapshot.
function rows({success,results}){
  if(success===false||!Array.isArray(results))throw Error()
  return results.map(row=>({...row}))
}

export async function readOverview(db,now){
  if(!Number.isSafeInteger(now))throw TypeError('Expected UTC seconds')
  const firstDay=Math.floor(now/day)*day-29*day
  try{
    // A rolling lifetime can touch 31 UTC dates. Keep live receipts outside
    // the chart in one null bucket so they still contribute to both totals.
    const activity=db.prepare(`SELECT
      CASE WHEN expires BETWEEN ? AND ? THEN date(expires-?,'unixepoch') END AS day,
      count(*) FILTER (WHERE channel='web') AS web,
      count(*) FILTER (WHERE channel='cli') AS cli
      FROM receipts WHERE expires>? GROUP BY day ORDER BY day`)
      .bind(firstDay+lifetime,now+lifetime,lifetime,now)

    // Count links and boards independently, before limiting recent activity.
    const links=db.prepare(`SELECT count(*) AS links,
      count(*) FILTER (WHERE catalog=1) AS catalog,
      count(*) FILTER (WHERE decision='pending') AS pending,
      count(*) FILTER (WHERE decision='review') AS review,
      count(*) FILTER (WHERE decision='excluded') AS excluded FROM leads`)
    const boards=db.prepare(`SELECT count(*) AS boards,
      count(*) FILTER (WHERE state='ready') AS ready,
      count(mcp_edition) AS mcp, coalesce(sum(attempts),0) AS attempts,
      count(*) FILTER (WHERE expires>?) AS active FROM work`).bind(now)

    // Receipt counts expire immediately. The latest known submission time
    // remains available until the worker prunes the last receipt for a link.
    const recentLinks=db.prepare(`SELECT l.ref,l.received,l.human,l.catalog,l.decision,l.target,
      coalesce(r.web,0) AS web, coalesce(r.cli,0) AS cli, coalesce(r.last,l.received) AS last
      FROM leads l LEFT JOIN (
        SELECT ref, count(*) FILTER (WHERE channel='web' AND expires>?) AS web,
          count(*) FILTER (WHERE channel='cli' AND expires>?) AS cli, max(expires)-? AS last
        FROM receipts GROUP BY ref
      ) r ON r.ref=l.ref
      ORDER BY last DESC,l.ref LIMIT 100`).bind(now,now,lifetime)

    // Retain the recorded phase and deadline. An expired reservation can
    // await a retry while a deliberately paused job has no reservation.
    const recentJobs=db.prepare(`SELECT target,state,created,updated,attempts,revision,
      expires,map_proof,mcp_edition IS NOT NULL AS mcp
      FROM work ORDER BY updated DESC,target LIMIT 100`)

    const snapshot=await db.batch([activity,links,boards,recentLinks,recentJobs])
    const [counts,[linkCounts],[boardCounts],leads,jobs]=snapshot.map(rows)
    if(!linkCounts||!boardCounts||!leads||!jobs)throw Error()
    const totals={web:0,cli:0,...linkCounts,...boardCounts}
    const days=[]
    for(const entry of counts){
      totals.web+=entry.web
      totals.cli+=entry.cli
      if(entry.day!==null)days.push(entry)
    }
    return {at:now,totals,days,leads,jobs}
  }catch{
    throw Error('Unable to read overview')
  }
}
