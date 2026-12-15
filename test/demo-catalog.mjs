// A disposable edition for contributors. Companies, jobs and application
// URLs are fictional. Coordinates are a subset of the GeoNames cities1000 database
// (GeoNames, CC BY 4.0). Madrid covers each of the three radius bands.
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,writeFileSync as write} from 'node:fs'
import {join} from 'node:path'
import {createCanvas} from '@napi-rs/canvas'
import {digest} from '../artifacts.mjs'
import {companyKey} from '../filters.mjs'

const places=[
  [3117735,'ES','Madrid','29',40.4165,-3.70256],
  [3121437,'ES','Getafe','29',40.30571,-3.73295],
  [3130616,'ES','Alcalá de Henares','29',40.48205,-3.35996],
  [2510409,'ES','Toledo','54',39.8581,-4.02263],
  [3128760,'ES','Barcelona','56',41.38879,2.15899],
  [3109718,'ES','Santander','39',43.46589,-3.80493],
  [2643743,'GB','London','ENG',51.50853,-.12574],
  [2643123,'GB','Manchester','ENG',53.48095,-2.23743],
  [2988507,'FR','Paris','11',48.85341,2.3488],
  [2950159,'DE','Berlin','16',52.52437,13.41053],
  [2267057,'PT','Lisbon','14',38.72509,-9.1498],
  [5128581,'US','New York City','NY',40.71427,-74.00597],
  [4887398,'US','Chicago','IL',41.85003,-87.65005],
  [6167865,'CA','Toronto','08',43.65333,-79.38389],
  [3530597,'MX','Mexico City','09',19.42847,-99.12766],
  [3448439,'BR','São Paulo','27',-23.5475,-46.63611],
  [3435910,'AR','Buenos Aires','07',-34.61315,-58.37723],
  [2332459,'NG','Lagos','05',6.45407,3.39467],
  [360630,'EG','Cairo','11',30.06263,31.24967],
  [1512569,'UZ','Tashkent','13',41.26465,69.21627],
  [1277333,'IN','Bengaluru','19',12.97194,77.59369],
  [1850147,'JP','Tokyo','40',35.6895,139.69171],
  [1835848,'KR','Seoul','11',37.566,126.9784],
  [2147714,'AU','Sydney','02',-33.86785,151.20732]
]
const roles=['Data scientist','Data engineer','Nurse','Product manager','Product designer',
  'Accountant','Sales associate','Electrician','Teacher','Chef','Operations manager',
  'Software engineer','Analyst','Physical therapist','Marketing manager','C++ Engineer']
const names=['Santander Studio','Polar Finch','Amber Shore','Spring Telescope','Blue Cedar',
  'White Comet','Cedar Sun','Orbit Finch','Iris Harbor','Silver Juniper','Rain Lantern',
  'Boreal Grove','Coral Summit','Willow Moon','Meadow Star','Juniper Glass','Fern Circle']
const built='2025-01-15T12:00:00Z'
const dayMs=86400000

// Reproduce the local identity bridge with monograms and .example domains.
// The real logo cache, consent records and network clients are never opened.
function employer(root,label,index){
  const name=label+' Demo',slug=name.toLowerCase().replaceAll(' ','-')
  const domain=slug+'.example',id=digest(domain).slice(0,20)
  const dir=join(root,'profiles',digest(domain))
  mkdirSync(dir,{recursive:true})
  const hex=['#4540a2','#08564a','#93265c','#224678'][index%4]
  const icon=createCanvas(128,128),ctx=icon.getContext('2d')
  ctx.fillStyle=hex
  ctx.fillRect(0,0,128,128)
  ctx.font='bold 54px sans-serif'
  ctx.fillStyle='#fff'
  ctx.textAlign='center'
  ctx.fillText(label.split(' ').map(word=>word[0]).join(''),64,82)
  write(join(dir,'logo.webp'),icon.toBuffer('image/webp',95))
  write(join(dir,'profile.json'),JSON.stringify({
    id,domain,resolved:domain,assets:{logo:true},colors:[{hex}],
    description:'Fictional employer for local development. These positions are examples.'
  }))
  return {id,name,slug,domain,domains:[domain],provider:id,aliases:[],bio:true}
}

export function writeDemoCatalog(data){
  // Fail closed on a pre-existing store, even if a caller supplies a wrong path.
  mkdirSync(data)
  const root=join(data,'logos')
  const companies=names.map((label,i)=>employer(root,label,i))
  write(join(root,'approved.json'),JSON.stringify(companies.map(({domain,name})=>({domain,name}))))
  const db=new DatabaseSync(join(data,'catalog.sqlite'))
  try{
    db.prepare('attach ? as cities').run(join(data,'cities.sqlite'))
    db.prepare('attach ? as brands').run(join(root,Date.parse(built)+'.sqlite'))
    db.exec(`
      begin;
      create table metadata(json text);
      create table card(title,company,location,url,posted);
      create table facts(geo text,remote integer,day integer,seen integer);
      create index by_day on facts(day);
      create virtual table words using fts5(title,company,location,tags,content='',tokenize='unicode61 remove_diacritics 2');
      create table cities.info(built text);
      create table cities.places(id integer primary key,country text,name text,region text,lat real,lon real);
      create table cities.links(card integer,city integer,primary key(card,city)) without rowid;
      create index cities.by_city on links(city,card);
      create table brands.companies(record text);
      create table brands.logos(card integer primary key,domain text,identity text);
      create index brands.by_company on logos(identity);
    `)
    db.prepare('insert into cities.info values(?)').run(built)
    const place=db.prepare('insert into cities.places values(?,?,?,?,?,?)')
    for(const row of places)place.run(...row)
    const company=db.prepare('insert into brands.companies values(?)')
    for(const record of companies)company.run(JSON.stringify(record))
    const card=db.prepare('insert into card values(?,?,?,?,?)')
    const facts=db.prepare('insert into facts values(?,?,?,?)')
    const words=db.prepare('insert into words values(?,?,?,?)')
    const link=db.prepare('insert into cities.links values(?,?)')
    const logo=db.prepare('insert into brands.logos values(?,?,?)')
    const stats={built,boards:companies.length,total:0,mapped:0,remote:0,dated:0,recent:0}
    // Cover each role in at least ten countries. Use deterministic rowids
    // so pagination, same-city companies and comparisons are reproducible.
    for(const title of roles)for(let i=0;i<places.length*23;i++){
      const id=++stats.total,office=places[i%places.length]
      const {name,domain,id:org}=companies[(id+Math.floor(i/places.length))%companies.length]
      const offices=i%37===0?[office,places[(i+7)%places.length]]:[office]
      const location=offices.map(row=>row[2]).join(' / ')+(id%11===0?' · Hybrid':'')
      const codes=[...new Set(offices.map(row=>row[1]))].sort()
      const age=id%31,seen=Date.parse(built)-age*dayMs,remote=id%5===0
      const tags=[companyKey(name),...codes.map(c=>'c'+c)]
      if(remote)tags.push('remote','remote'+office[1].toLowerCase())
      if(age<=6)tags.push('week')
      card.run(title,name,location,'https://'+domain+'/job/'+id,new Date(seen).toISOString().slice(0,10))
      facts.run(codes.join(' '),+remote,age,seen/1000)
      words.run(title,name,location,tags.join(' '))
      for(const row of offices)link.run(id,row[0])
      logo.run(id,domain,org)
      stats.mapped++
      stats.dated++
      stats.remote+=+remote
      stats.recent+=+(age<=6)
    }
    db.prepare('insert into metadata values(?)').run(JSON.stringify({...stats,unique:stats.total}))
    db.exec('commit')
    return stats
  }finally{db.close()}
}
