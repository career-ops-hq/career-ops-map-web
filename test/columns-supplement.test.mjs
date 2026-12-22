import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {buildColumns,decodeColumns,encodeColumns,supplementColumns} from '../search-columns.mjs'
import {openParts,supplemental} from '../search-parts.mjs'

const built='2026-03-01T12:00:00Z'
const baseVersion=Date.parse(built).toString(36)+'-base'
const joinedVersion=Date.parse(built).toString(36)+'-joined'
const records=[
  // Title, employer, markets, remote, date rank source, seen, cities.
  ['C++ Engineer','North','ES PT',1,4,100,[10,20]],
  ['Intern','South','ES',0,10,101,[20]],
  ['Analyst','North','PT',0,null,null,[30]],
  ['C# Engineer','South','ES',0,-1,103,[10]],
  ['Developer','North','ES',0,4,104,[20]],
  ['Engineer','South','',1,0,105,[]],
  ['C++ Trainee','New','GB ES',1,-3,106,[]],
  ['.NET Engineer','North','GB',0,2,107,[5,10]],
  ['Apprentice','New','ES',0,null,null,[20]]
]
const baseCount=6

function schema(db){
  db.exec(`create table card(title,company,location);
    create table facts(geo,remote,day,seen);
    create virtual table words using fts5(title,company,location,tags,content='',tokenize='unicode61 remove_diacritics 2');
    create table metadata(json)`)
}
function addRows(db,rows,first){
  const card=db.prepare('insert into card(rowid,title,company,location) values(?,?,?,?)')
  const facts=db.prepare('insert into facts(rowid,geo,remote,day,seen) values(?,?,?,?,?)')
  const words=db.prepare('insert into words(rowid,title,company,location,tags) values(?,?,?,?,?)')
  for(const [i,[title,employer,geo,remote,day,seen]] of rows.entries()){
    const id=first+i
    card.run(id,title,employer,'');facts.run(id,geo,remote,day,seen);words.run(id,title,employer,'','')
  }
}
function cities(db,rows,first,path=':memory:'){
  db.prepare('attach ? as cities').run(path)
  db.exec(`create table cities.places(id integer primary key);
    create table cities.links(card integer,city integer,primary key(card,city)) without rowid`)
  const place=db.prepare('insert or ignore into cities.places values(?)')
  const link=db.prepare('insert into cities.links values(?,?)')
  for(const [i,row] of rows.entries())for(const id of row[6]){
    place.run(id);link.run(first+i,id)
  }
}
function fixture(t,{orphan=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'columns-supplement-'))
  const base=new DatabaseSync(':memory:'),full=new DatabaseSync(':memory:')
  t.after(()=>{supplemental(base)?.db.close();base.close();full.close();rmSync(dir,{recursive:true,force:true})})
  const baseMeta={built,total:baseCount,version:baseVersion,seal:'official'}
  const meta={built,total:records.length,version:joinedVersion,seal:'joined'}
  const inherited=records.slice(0,baseCount),added=records.slice(baseCount)
  schema(base);addRows(base,inherited,1);cities(base,inherited,1)
  base.prepare('insert into metadata values(?)').run(JSON.stringify(baseMeta))
  const initial=buildColumns(base,baseMeta)
  const bytes=encodeColumns(initial,{meta:{version:baseVersion},total:baseCount,remote:2,unplaced:1,week:3,countries:[]})
  schema(full);addRows(full,records,1);cities(full,records,1)
  const supplement={catalog:join(dir,'catalog'),brands:join(dir,'brands'),cities:join(dir,'cities')}
  const extra=new DatabaseSync(supplement.catalog)
  schema(extra);addRows(extra,added,baseCount+1)
  extra.prepare('insert into metadata values(?)').run(JSON.stringify(meta))
  cities(extra,added,baseCount+1,supplement.cities)
  if(orphan)extra.prepare('insert into cities.links values(?,?)').run(1,10)
  extra.close()
  const url='https://jobs.ashbyhq.com/Synthetic',brandKey='board:'+createHash('sha256').update(url).digest('hex')
  const brands=new DatabaseSync(supplement.brands)
  brands.exec("create table edition(id); insert into edition values('joined'); create table logos(card integer primary key,domain,board,label,identity)")
  for(let id=baseCount+1;id<=meta.total;id++)brands.prepare('insert into logos values(?,?,?,?,null)').run(id,brandKey,'test','Synthetic')
  brands.close()
  const primary={built,version:'base',manifest:{hash:'official',listed:baseCount}}
  const edition={id:'joined',built,primary,supplement,manifest:{hash:'joined',listed:meta.total,
    intake:{sources:[{url,brandKey,name:'Synthetic',n:added.length}]}}}
  openParts(base,edition)
  supplemental(base).db.prepare('attach ? as cities').run(supplement.cities)
  return {base,full,initial,bytes,baseMeta,meta}
}

// New city IDs can precede existing ones numerically. A rebuilt dictionary
// is sorted globally, while an extension preserves the old city ordinals.
function semantic(columns){
  const {cityIds,city,...rest}=columns
  return {...rest,city:Array.from(city,i=>cityIds[i]),cityIds:[...cityIds].sort((a,b)=>a-b)}
}

test('extend an official blob with only supplemental rows and match a full rebuild',t=>{
  const {base,full,initial,bytes,baseMeta,meta}=fixture(t)
  const inherited=Buffer.from(bytes)
  const expected=buildColumns(full,meta)
  // No official SQL is needed after opening the verified pair.
  base.prepare=()=>{throw Error('Unexpected base scan')}
  const extended=supplementColumns(base,meta,bytes)
  assert.deepEqual(semantic(extended),semantic(expected))
  assert.deepEqual(extended.cityIds.slice(0,initial.cityIds.length),initial.cityIds)
  assert.deepEqual(bytes,inherited)
  assert.equal(extended.worldFacets,undefined)
  assert.deepEqual(decodeColumns(encodeColumns(extended),meta),extended)
  assert.deepEqual(decodeColumns(bytes,baseMeta).day,initial.day)
})

test('reject a wrong edition, damaged or inconsistent inherited indices and orphan additions',t=>{
  const {base,full,initial,bytes,meta}=fixture(t)
  assert.throws(()=>supplementColumns(full,meta,bytes),/joined edition/)
  assert.throws(()=>supplementColumns(base,meta,encodeColumns({...initial,version:'wrong'})),/mismatch/)
  assert.throws(()=>supplementColumns(base,meta,bytes.subarray(0,20)),/Damaged/)
  assert.throws(()=>supplementColumns(base,{...meta,total:meta.total+1},bytes),/mismatch/)
  assert.throws(()=>supplementColumns(base,meta,encodeColumns({...initial,day:Uint32Array.from(initial.day)})),/mismatch/)
  for(const key of ['day','geo','company','city','start','remote','training']){
    const corrupt=initial[key].slice();corrupt[1]=65535
    if(key==='training')corrupt[0]|=128
    assert.throws(()=>supplementColumns(base,meta,encodeColumns({...initial,[key]:corrupt})),/mismatch/)
  }
  const [key]=Object.keys(initial.spellings)
  const spellings={...initial.spellings,[key]:{...initial.spellings[key],ids:'[7]'}}
  assert.throws(()=>supplementColumns(base,meta,encodeColumns({...initial,spellings})),/mismatch/)
  const bad=fixture(t,{orphan:true})
  assert.throws(()=>supplementColumns(bad.base,bad.meta,bad.bytes),/Orphan city link/)
})
