// Build a fresh SQLite catalog in the staging directory chosen by refresh-catalog.
// Starting over is safe here because a failed candidate never becomes active.
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync as read,renameSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {companyKey} from './filters.mjs'
import {publication,sourceKey} from './catalog-source.mjs'
import {placesOf, placeTerms, PLACES_VERSION} from './data/places.mjs'

if(existsSync('data/catalog.sqlite'))throw Error('Use npm run catalog -- prepare to preserve the installed map')
const source = process.argv[2] || process.env.MAP_CATALOG_ROOT||'data/publication'
const joined=process.argv.includes('--joined')?publication(source):null
const index = joined?.index??JSON.parse(read(source+'/index.json'))
const meta = {built:index.built_at, boards:index.totals.sources, seal:joined?.hash??read(source+'/SELLO.txt','utf8').trim().split(' · ')[0], places:PLACES_VERSION}
const temp = 'data/build-'+process.pid+'.sqlite'
const db = new DatabaseSync(temp)
// A crash may leave this disposable file incomplete. Never use these durability
// settings on an installed database or an edition pointer.
db.exec(`
PRAGMA journal_mode=OFF;
PRAGMA synchronous=OFF;
PRAGMA cache_size=-220000;
CREATE TABLE card(title,company,location,url,posted);
CREATE TABLE facts(geo TEXT,remote INT,day INT,seen INT);
CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='',tokenize='unicode61 remove_diacritics 2');
CREATE TABLE metadata(json);
BEGIN;`)
// Each listed card consumes exactly one row in the same order in every table. The
// FTS rowid is also the key into the compact search columns and city links.
const card=db.prepare('insert into card values (?,?,?,?,?)')
const facts=db.prepare('insert into facts values (?,?,?,?)')
const fts=db.prepare('insert into words(rowid,title,company,location,tags) values (?,?,?,?,?)')
if(joined)db.exec('CREATE TABLE posting(ref BLOB NOT NULL)')
const posting=joined&&db.prepare('insert into posting values (?)')
const day=Date.parse(meta.built.slice(0,10))
let total=0, mapped=0, remote=0, dated=0, recent=0
// A published shard includes delisted cards too. Verify the bytes and physical row
// count before filtering to the subset visible on the map.
for(const sh of index.shards) {
  const block=read(source+'/cards/'+sh.prefix+'.'+sh.sha256+'.ndjson')
  if(createHash('sha256').update(block).digest('hex')!==sh.sha256) throw Error(sh.prefix)
  const lines=block.toString().trimEnd().split('\n')
  if(lines.length!==sh.cards)throw Error('Partial shard '+sh.prefix)
  for(const line of lines){
    const c=JSON.parse(line)
    if(c.listing.state!=='listed') continue
    if(joined){
      const key=sourceKey(c.source)
      if(!(joined.boards.get(key)>0)||!/^jc_[a-f0-9]{24}$/.test(c.id))throw Error('Unexpected posting '+c.id+' '+key)
      joined.boards.set(key,joined.boards.get(key)-1)
      posting.run(Buffer.from(c.id.slice(3),'hex'))
    }
    // Use one publication day throughout the import. The posted date powers the age
    // filter, while first_seen_at drives saved searches and Discover.
    const place=placesOf(c)
    const geo=place.in
    const age=c.posted_on? Math.floor((day-Date.parse(c.posted_on.slice(0,10)))/86400000):null
    const tags=geo.length?geo.map(x=>'c'+x):['unplaced']
    if(place.remote) tags.push('remote')
    if(age!==null&&age>=0&&age<7){tags.push('week');recent++}
    const company=c.employer?.name||'', location=(c.locations||[]).join(' · ')
    if(company)tags.push(companyKey(company))
    tags.push(...placeTerms(place).filter(t=>t.startsWith('remote')&&t!=='remoteunscoped'))
    const seen=Math.floor(Date.parse(c.listing.first_seen_at)/1000)
    card.run(c.title,company,location,c.url,c.posted_on??null)
    facts.run(geo.join(' '),Number(place.remote),age,Number.isFinite(seen)?seen:null)
    fts.run(++total,c.title,company,location,tags.join(' '))
    mapped+=Number(geo.length>0); remote+=Number(place.remote); dated+=Number(!!c.posted_on)
  }
  if(parseInt(sh.prefix,16)%32===31) console.log(sh.prefix,total)
}
// The board counters must reconcile individually. A matching grand total could hide
// postings attributed to the wrong source.
if(total!==index.totals.listed) throw Error('count mismatch')
if(joined){
  if([...joined.boards.values()].some(n=>n!==0))throw Error('Board count mismatch')
  db.exec('CREATE UNIQUE INDEX by_ref ON posting(ref); CREATE INDEX by_url ON card(url)')
}
Object.assign(meta,{total,mapped,remote,dated,recent})
db.prepare('insert into metadata values (?)').run(JSON.stringify(meta))
db.exec('COMMIT; CREATE INDEX by_seen ON facts(seen) WHERE seen IS NOT NULL;')
console.log(meta)

db.close()
// Subsequent stages read the completed catalog from this staging path. Selecting it
// for traffic is a separate operation.
renameSync(temp,'data/catalog.sqlite')
await import('./finalize.mjs')
await import('./index-brands.mjs')
