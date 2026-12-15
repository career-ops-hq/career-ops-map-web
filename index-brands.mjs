// Keeps the catalog immutable. The bridge to the persistent icon store is
// versioned by snapshot, never by employer display name or posting hostname.
import {companyIndex} from './company-index.mjs'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {readFileSync as read,renameSync,mkdirSync,existsSync} from 'node:fs'

const root=process.argv[2]||process.env.MAP_CATALOG_ROOT||'data/publication'
const index=JSON.parse(read(root+'/index.json'))
const db=new DatabaseSync('data/catalog.sqlite',{readOnly:true})
const meta=JSON.parse(db.prepare('select json from metadata').get().json)
const same=meta.built===index.built_at
const overrides=existsSync('data/logos/verified.json')?JSON.parse(read('data/logos/verified.json')):{}
const boards=new Map(), candidates=new Map()
// Conflicting claims for the same key leave it ambiguous. Once a key maps to null,
// another duplicate cannot restore it by accident.
function admit(key,domain,board,label){
  const tag=domain+'|'+label
  if(!boards.has(tag))boards.set(tag,new Set())
  boards.get(tag).add(board)
  const value={domain,board,label}
  if(!candidates.has(key))candidates.set(key,value)
  else if(candidates.get(key)?.domain!==domain||candidates.get(key)?.board!==board)candidates.set(key,null)
}
let id=0
// Follow the same listing filter and order as build.mjs. Only a matching publication
// can use row numbers directly.
for(const sh of index.shards){
  const block=read(root+'/cards/'+sh.prefix+'.'+sh.sha256+'.ndjson')
  if(createHash('sha256').update(block).digest('hex')!==sh.sha256)throw Error('Invalid shard')
  for(const line of block.toString().trimEnd().split('\n')){
    const c=JSON.parse(line)
    if(c.listing.state!=='listed')continue
    id++
    const board=c.source.ats+':'+c.source.board
    const raw=Object.hasOwn(overrides,board)?overrides[board]:c.employer?.website
    if(!raw)continue
    let domain
    try{domain=new URL(raw.includes('://')?raw:'https://'+raw).hostname.replace(/^www\./,'')}catch{continue}
    if(!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(domain)||domain.length>253)continue
    if(new URL(c.url).hostname===domain&&!Object.hasOwn(overrides,board))continue
    admit(same?id:JSON.stringify([c.employer.name,c.url]),domain,board,c.employer.name)
  }
}
if(id!==index.totals.listed)throw Error('Incomplete source')
if(!same){
  // Backfill older previews only on a unique exact (employer, URL) match.
  for(const row of db.prepare('select rowid id,company,url from card').iterate()){
    const domain=candidates.get(JSON.stringify([row.company,row.url]))
    if(domain)candidates.set(row.id,domain)
  }
}
mkdirSync('data/logos',{recursive:true})
// Rebuild the assignment database beside its destination and expose it with a single
// rename after all reviewed matches have been applied.
const file='data/logos/'+Date.parse(meta.built)+'.sqlite'
const tmp=file+'.'+process.pid
const out=new DatabaseSync(tmp)
out.exec('create table logos(card integer primary key,domain text,board text,label text,identity text); begin')
const put=out.prepare('insert into logos values(?,?,?,?,null)')
for(const [key,value] of candidates)if(typeof key==='number'&&value)put.run(key,value.domain,value.board,value.label)
companyIndex(out,db,meta,boards,overrides)
out.exec('commit')
console.log(meta.built,same?'direct':'matched by exact URL and employer',out.prepare('select count(*) cards,count(distinct domain) domains from logos').get())
out.close()
renameSync(tmp,file)
