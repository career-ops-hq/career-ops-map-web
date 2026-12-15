// A miniature catalog for contributors. It exercises the real contentless
// FTS5 tokenizer, multi-location primary key and 1-based id contract. No
// employer data, downloads, credentials or on-disk database are involved.
import {DatabaseSync} from 'node:sqlite'
import {buildColumns,decodeColumns,encodeColumns} from '../search-columns.mjs'
import {resultsIndex} from '../search-results.mjs'
import {companyKey} from '../filters.mjs'

const built='2026-03-01T12:00:00Z'
export const end=Date.parse(built)/1000
const coords={ES:[0,0],PT:[0,.1]}
const locations=[
  [1,'ES','Center',0],[2,'ES','Near',.1],[3,'ES','Farther',.35],[4,'ES','Edge',.7],[5,'PT','Across',.1]
]
const records=[
  // Title, employer, markets, remote, posted age, first seen age, city ids.
  ['Data Engineer','North','ES PT',1,9,10,[1,2,5]],
  ['Data-Engineer','South','ES',0,2,3,[2,3]],
  ['Staff Data Engineer','North','ES',0,1,1,[3,4]],
  ['Data Platform Engineer','South','ES',0,0,0,[4]],
  ['Analyst','Data Engineer Inc','PT',1,0,0,[5]],
  ['Engineer','North','',1,null,null,[],'Data'],
  ['C++ Engineer','North','ES',0,0,0,[1]],
  ['C# Engineer','North','PT',0,0,0,[5]],
  ['  DATA ENGINEER  ','South','ES',0,null,30,[]]
]

export function fixture(t,rows=records){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    create table card(title,company,location,url,posted);
    create table facts(geo text,remote integer,day integer,seen integer);
    create virtual table words using fts5(title,company,location,tags,content='',tokenize='unicode61 remove_diacritics 2');
    attach ':memory:' as cities;
    create table cities.places(id integer primary key);
    create table cities.links(card integer,city integer,primary key(card,city)) without rowid;
    create index cities.by_city on links(city,card);
  `)
  const places=new Map()
  for(const [id,country,name,lon] of locations){
    db.prepare('insert into cities.places values(?)').run(id)
    places.set(id,{id,country,name,lon,lat:0,region:country==='ES'?'29':'11'})
  }
  const cityDB={place:id=>places.get(Number(id))}
  const addCard=db.prepare('insert into card values(?,?,?,?,?)')
  const addFacts=db.prepare('insert into facts values(?,?,?,?)')
  const addWords=db.prepare('insert into words values(?,?,?,?)')
  const addCity=db.prepare('insert into cities.links values(?,?)')
  rows.forEach(([title,company,geo,remote,age,first,ids,location=''],i)=>{
    const tags=geo?geo.split(' ').map(cc=>'c'+cc):['unplaced']
    if(remote)tags.push('remote')
    tags.push(companyKey(company))
    addCard.run(title,company,location,'https://example.test/jobs/'+(i+1),age===null?null:end-age*86400)
    addFacts.run(geo,remote,age,first===null?null:end-first*86400)
    addWords.run(title,company,location,tags.join(' '))
    for(const id of ids)addCity.run(i+1,id)
  })
  const meta={total:rows.length,built,version:'test-1'}
  const bytes=encodeColumns(buildColumns(db,meta))
  const columns=decodeColumns(bytes,meta)
  const index=resultsIndex(db,columns,cityDB,coords,meta)
  return {index,bytes,columns,db,meta,cityDB}
}
