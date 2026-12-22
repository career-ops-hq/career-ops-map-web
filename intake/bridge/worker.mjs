// Private Cloudflare Worker. One credential for a trusted form handler,
// another for the Studio. Neither credential belongs in browser code.
import {readOverview} from './overview.mjs'

const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const positive = n => Number.isSafeInteger(n) && n > 0
const phase = ['finding','checking','branding','mapping','indexing']
const terminal = ['publishing','empty','review','paused','excluded']
const lifetime = 30 * 86400
const leaseSeconds = 120
const reply = (data,status=200) => Response.json(data,{status,headers:{
  'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'
}})
const invalid = () => reply({error:'Invalid request'},400)
const conflict = () => reply({error:'Superseded or not eligible'},409)
const missing = () => reply({error:'Unavailable'},404)
const own = (o,...keys) => Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k))
const version = s => typeof s==='string' && /^[a-z0-9-]{1,96}$/.test(s)
const grant = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('')

// Only the verified public listing belongs on a receipt, never its raw
// application link, internal evidence, submitted parameters or a CV.
export function validProof(p){
  return !!p && own(p,'version','org','name','matches','countries','profile') &&
    version(p.version) && typeof p.org==='string' && /^[a-f0-9]{20}$/.test(p.org) &&
    typeof p.name==='string' && p.name.length<=150 && p.name.trim().length>0 &&
    !/[<>\u0000-\u001f]|:\/\//.test(p.name) &&
    positive(p.matches) && Number.isSafeInteger(p.countries) && p.countries>=0 && p.countries<=300 &&
    !!p.profile && (own(p.profile,'path','index')||
      own(p.profile,'path','index','logo','inset','accent')&&
      typeof p.profile.logo==='string'&&/^\/map-assets\/[a-f0-9]{24}-logo\.webp$/.test(p.profile.logo)&&
      typeof p.profile.inset==='boolean'&&typeof p.profile.accent==='string'&&/^#[a-f0-9]{6}$/i.test(p.profile.accent)) &&
    typeof p.profile.path==='string' && p.profile.path.length<=256 && /^\/map\/company\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.profile.path) &&
    typeof p.profile.index==='string' && /^\/map-assets\/[a-f0-9]{24}-companies\.json$/.test(p.profile.index)
}

function status(row,now){
  if(!row)return missing()
  if(row.decision==='excluded' || row.state==='excluded')return reply({state:'excluded'})
  if(row.decision==='review')return reply({state:'review'})
  if(!row.target)return reply({state:'queued'})
  if(row.expires && now>=row.expires)return reply({state:'paused'})
  if(row.state!=='ready')return reply({state:row.state})
  const proof=JSON.parse(row.map_proof)
  return validProof(proof)?reply({state:'ready',...proof}):reply({state:'review'})
}

// D1 batch is the transaction boundary. Every completion checks both the
// lease and revision. An expired reader may finish its local computation,
// but can never publish that result over a later decision.
export async function execute(db,op,b,now=Math.floor(Date.now()/1000)){
  const sql=(q,...params)=>params.length?db.prepare(q).bind(...params):db.prepare(q)
  if(op==='notice'){
    if(!b||!own(b,'refs')||!Array.isArray(b.refs)||!b.refs.length||b.refs.length>50)return invalid()
    const refs=[...new Set(b.refs)]
    if(!refs.every(hash))return invalid()
    // Keep the first occurrence of each link and a single arrival time.
    // Only the positions are generated SQL. All references are bound.
    const input='WITH notice(ref,pos) AS (VALUES '+refs.map((_,i)=>'(?,'+i+')').join(',')+')'
    // Drive the join from the small batch to avoid scanning every eligible
    // lead. Retries need no writes once human and priority are set.
    await db.batch([
      sql(`${input}
        INSERT INTO leads(ref,received,human,catalog)
        SELECT ref,?,1,0 FROM notice ORDER BY pos
        ON CONFLICT(ref) DO UPDATE SET human=1 WHERE human<>1`,...refs,now),
      sql(`${input}
        UPDATE work SET priority=0 WHERE priority=1 AND state!='excluded' AND target IN
          (SELECT target FROM notice CROSS JOIN leads USING(ref) WHERE decision='eligible')`,...refs)
    ])
    return reply({ok:true})
  }
  const {ref,digest,channel,target,lease,revision,state}=b
  // The trusted Studio is the only caller. The public form cannot request
  // counts, link digests or job proofs. There is no arbitrary query API.
  if(op==='overview')return own(b)?reply(await readOverview(db,now)):invalid()
  const receipt=()=>sql(`SELECT l.decision,l.target,w.state,w.map_proof,w.expires
    FROM receipts r JOIN leads l ON l.ref=r.ref LEFT JOIN work w ON w.target=l.target
    WHERE r.digest=? AND r.expires>?`,digest,now)
  const ack=async stmt=>(await stmt.run()).meta.changes===1?reply({ok:true}):conflict()
  if(op==='receive'||op==='recover'){
    const human=op==='receive'
    const review=human&&b.review===true
    if(!hash(ref) || (human?(!own(b,'ref','digest','channel',...review?['review']:[]) || !hash(digest) ||
       !['web','cli'].includes(channel)):(!own(b,'ref','channel') || !['catalog','inbox'].includes(channel))))return invalid()
    const user=channel!=='catalog'
    const batch=[sql(`INSERT INTO leads(ref,received,human,catalog,decision) VALUES(?,?,?,?,?)
      ON CONFLICT(ref) DO UPDATE SET human=max(human,excluded.human),catalog=max(catalog,excluded.catalog)`,
      ref,now,+user,+!user,review?'review':'pending')]
    if(human)batch.push(sql('INSERT INTO receipts(digest,ref,channel,expires) VALUES(?,?,?,?)',digest,ref,channel,now+lifetime))
    if(user)batch.push(sql(`UPDATE work SET priority=0 WHERE priority=1 AND target=
      (SELECT target FROM leads WHERE ref=? AND decision='eligible')`,ref))
    if(human){
      // Repeated submissions can use a result already visible on this
      // edition. The form still checks the serving replica before display.
      batch.push(receipt())
      const read=(await db.batch(batch)).at(-1).results[0]
      return reply({ok:true,progress:await status(read,now).json()})
    }
    await db.batch(batch)
    return reply({ok:true})
  }
  if(op==='progress'){
    if(!own(b,'digest')||!hash(digest))return invalid()
    return status(await receipt().first(),now)
  }
  if(op==='pending'){
    if(!own(b,'limit')||!positive(b.limit)||b.limit>30)return invalid()
    const {results:items}=await sql(`SELECT ref,received,human,catalog FROM leads WHERE decision='pending'
      ORDER BY human DESC,received,ref LIMIT ?`,b.limit).all()
    // Humans sort first. Idle polls and smaller FIFO polls need no receipt read.
    if(b.limit!==30||!items[0]?.human)return reply({items})
    // Bound the index walk before deduplication and point lookups. A repeat
    // receipt can signal a waiting user but cannot move the original arrival.
    const {results:waiting}=await sql(`WITH recent AS (
        SELECT ref FROM receipts INDEXED BY receipt_lifetime WHERE expires>?
        ORDER BY expires DESC,rowid DESC LIMIT 32
      )
      SELECT l.ref,l.received,l.human,l.catalog,1 AS interactive
      FROM (SELECT DISTINCT ref FROM recent) CROSS JOIN leads l USING(ref)
      WHERE l.decision='pending' AND l.human=1
      ORDER BY l.received,l.ref LIMIT ?`,now,b.limit).all()
    const promoted=new Set(waiting.map(row=>row.ref))
    return reply({items:waiting.concat(items.filter(row=>!promoted.has(row.ref))).slice(0,b.limit)})
  }
  if(op==='route'){
    if(!own(b,'ref','decision','target') || !hash(ref) || !['eligible','review','excluded'].includes(b.decision))return invalid()
    if(b.decision!=='eligible'){
      if(target!==null)return invalid()
      if(b.decision==='excluded')return ack(sql("UPDATE leads SET decision='excluded' WHERE ref=?",ref))
      return ack(sql(`UPDATE leads SET decision=? WHERE ref=? AND target IS NULL AND decision IN ('pending','review')`,b.decision,ref))
    }
    if(!hash(target))return invalid()
    // A verified, versioned registry key groups different URLs. A source
    // already routed to another owner cannot be silently reassigned.
    const [,assigned]=await db.batch([
      sql(`INSERT INTO work(target,state,priority,created,updated)
        SELECT ?,'queued',1-human,received,? FROM leads WHERE ref=? AND (target IS NULL OR target=?) AND decision!='excluded'
        ON CONFLICT(target) DO UPDATE SET priority=min(priority,excluded.priority),created=min(created,excluded.created)`,
        target,now,ref,target),
      sql(`UPDATE leads SET target=?, decision='eligible' WHERE ref=? AND (target IS NULL OR target=?) AND decision!='excluded'`,
        target,ref,target)])
    return assigned.meta.changes===1 ? reply({ok:true}) : conflict()
  }
  if(op==='withdraw'){
    // A current registry veto covers earlier tickets and aliases, even if a
    // different Studio is still working. Persist the tombstone before routing
    // more leads. A late retry must not resurrect the target.
    if(!own(b,'target')||!hash(target))return invalid()
    await sql(`INSERT INTO work(target,state,priority,created,updated) VALUES(?,'excluded',0,?,?)
      ON CONFLICT(target) DO UPDATE SET revision=revision+1,state='excluded',
      updated=excluded.updated,lease=NULL,expires=NULL,map_proof=NULL,mcp_edition=NULL
      WHERE state!='excluded'`,target,now,now).run()
    return reply({ok:true})
  }
  if(op==='claim'){
    // A disconnected Studio may have only part of the private inbox. Never
    // reserve a board whose material and current decision it has not read.
    const targets=own(b)?[]:b.targets
    if(!own(b)&&(!own(b,'targets')||!Array.isArray(targets)||!targets.length||
       targets.length>30||!targets.every(hash)||new Set(targets).size!==targets.length))return invalid()
    const restrict=targets.length?' AND target IN ('+targets.map(()=>'?').join(',')+')':''
    // A single atomic statement picks up interrupted jobs. A bounded retry
    // count moves repeated failures to explicit operator review.
    const next=grant()
    const [_,result]=await db.batch([
      sql(`UPDATE work SET state='paused',updated=?,expires=NULL,lease=NULL WHERE expires<=? AND attempts>=3`,now,now),
      sql(`UPDATE work SET state='finding',attempts=attempts+1,lease=?,expires=?,updated=?
        WHERE target=(SELECT target FROM work WHERE (state='queued' OR expires<=?)
          AND attempts<3${restrict} ORDER BY priority,created,target LIMIT 1)
        RETURNING target,revision,lease,expires,attempts`,next,now+leaseSeconds,now,now,...targets)])
    return reply({job:result.results[0]??null})
  }
  if(op==='advance'){
    if(!own(b,'target','revision','lease','state')||!hash(target)||!positive(revision)||!hash(lease)||
       ![...phase,...terminal].includes(state))return invalid()
    const finish=terminal.includes(state)
    const allowed=finish?phase:phase.slice(0,phase.indexOf(state)+1)
    return ack(sql(`UPDATE work SET state=?,updated=?,lease=?,expires=?
      WHERE target=? AND revision=? AND lease=? AND expires>? AND state IN (${allowed.map(()=>'?').join(',')})`,
      state,now,finish?null:lease,finish?null:now+leaseSeconds,target,revision,lease,now,...allowed))
  }
  if(op==='evidence'){
    if(!own(b,'target','revision','destination','proof')||!hash(target)||!positive(revision))return invalid()
    // A new release must supersede a previous proof explicitly. A stale
    // observer cannot assert readiness for a different cut of the same job.
    if(b.destination==='map'&&validProof(b.proof)){
      const proof=JSON.stringify(b.proof)
      return ack(sql(`UPDATE work SET state='ready',map_proof=?,updated=? WHERE target=? AND revision=?
        AND (state='publishing' OR (state='ready' AND map_proof=?))`,proof,now,target,revision,proof))
    }
    if(b.destination==='mcp'&&hash(b.proof))return ack(sql(`UPDATE work SET mcp_edition=?,updated=?
      WHERE target=? AND revision=? AND state IN ('publishing','ready') AND (mcp_edition IS NULL OR mcp_edition=?)`,
      b.proof,now,target,revision,b.proof))
    return invalid()
  }
  if(op==='inspect'){
    if(!own(b,'target')||!hash(target))return invalid()
    const job=await sql(`SELECT target,state,revision,attempts,updated,expires,map_proof,mcp_edition FROM work WHERE target=?`,target).first()
    return job?reply({job}):missing()
  }
  if(op==='replace'||op==='exclude'||op==='revalidate'){
    if(op==='revalidate'&&own(b,'target','revision','proof')){
      // When both readers already agree on the new proof, replace the old
      // one in one write. Never clear a separate MCP acknowledgement.
      if(!hash(target)||!positive(revision)||!validProof(b.proof))return invalid()
      const proof=JSON.stringify(b.proof)
      return ack(sql(`UPDATE work SET revision=revision+(map_proof<>?),updated=?,map_proof=?
        WHERE target=? AND revision=? AND state='ready'`,proof,now,proof,target,revision))
    }
    if(!own(b,'target','revision')||!hash(target)||!positive(revision))return invalid()
    // A cutover revalidates visibility without another fetch or logo bill.
    // Replacing a source instead invalidates both destinations.
    const cut=op==='revalidate'
    return ack(sql(`UPDATE work SET revision=revision+1,updated=?,attempts=0,state=?,lease=NULL,expires=NULL,
      map_proof=NULL,mcp_edition=${cut?'mcp_edition':'NULL'} WHERE target=? AND revision=? AND
      ${cut?"state='ready'":"state!='excluded'"}`,now,op==='exclude'?'excluded':cut?'publishing':'queued',target,revision))
  }
  if(op==='expire'){
    if(!own(b))return invalid()
    const removed=await sql('DELETE FROM receipts WHERE digest IN (SELECT digest FROM receipts WHERE expires<=? LIMIT 500)',now).run()
    return reply({removed:removed.meta.changes})
  }
  return missing()
}

export default {
  async fetch(request,env){
    try{
      const url=new URL(request.url)
      if(request.method!=='POST'||url.search||!/^\/v1\/[a-z]+$/.test(url.pathname))return missing()
      const op=url.pathname.slice(4)
      const secret=['receive','progress','notice'].includes(op)?env.INTAKE_GATE:env.INTAKE_STUDIO
      if(!hash(secret)||env.INTAKE_GATE===env.INTAKE_STUDIO||request.headers.get('authorization')!=='Bearer '+secret)return missing()
      if(request.headers.get('content-type')!=='application/json')return invalid()
      const reader=request.body?.getReader()
      if(!reader)return invalid()
      let text='',total=0
      const decoder=new TextDecoder('utf-8',{fatal:true})
      for(;;){
        const {value,done}=await reader.read()
        if(done)break
        total+=value.byteLength
        if(total>4096){await reader.cancel();return invalid()}
        text+=decoder.decode(value,{stream:true})
      }
      let body
      try{body=JSON.parse(text+decoder.decode())}catch{return invalid()}
      if(!body||Array.isArray(body)||typeof body!=='object')return invalid()
      return await execute(env.DB,op,body)
    }catch{
      // Do not echo SQL details, opaque IDs or request bodies to either side.
      return reply({error:'Unavailable'},503)
    }
  }
}
