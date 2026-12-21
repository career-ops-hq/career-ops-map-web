import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {appendFileSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

// Keep the two headwords separate from the comma-separated alternate names,
// just as in the GeoNames extract. Every town id and centre is synthetic.
const nuremberg=[101,'Nuremberg','DE','02','PPLA3','Nuernberg,Nurnberg,Nürnberg']
const towns=[
  nuremberg,[102,'Essen','DE','06','PPLA4'],[103,'Essen','DE','07','PPLA3'],
  [104,'Essen','BE','VLG'],[105,'Berlin','DE','16'],[106,'Madrid','ES','29'],
  [107,'Nuremberg','US','PA'],[108,'Nürnberg','DE','02','PPLX'],
  [109,'Other','DE','02','PPL','Unreviewed Alias'],[113,'Munich','DE','02']
]

// Several American namesakes would make a country-wide fallback unsafe.
const offices=[
  [201,'London','GB','ENG'],[202,'London','US','KY'],[203,'London','US','OH'],
  [204,'London','US','CA'],[205,'Cambridge','GB','ENG'],[206,'Cambridge','US','MA'],
  [207,'Cambridge','US','OH'],[208,'San Francisco','US','CA'],[209,'New York City','US','NY'],
  [210,'Columbus','US','OH'],[211,'Columbus','US','GA'],[212,'Dublin','IE','L'],
  [213,'Dublin','US','OH'],[214,'Dublin','US','CA'],[215,'London','CA','08'],
  [216,'Cambridge','CA','08'],[217,'Springfield','US','MA'],[218,'Springfield','US','IL'],
  [219,'Singapore','SG','01']
]

const international=[
  ...towns,...offices,
  [301,'Atlanta','US','GA'],[302,'Atlanta','US','TX'],[303,'Alpharetta','US','GA'],
  [304,'Tbilisi','GE','51'],[305,'Amsterdam','NL','07'],[306,'Amsterdam','US','NY'],
  [307,'Madrid','US','IA'],[308,'Barcelona','ES','56'],[309,'Chennai','IN','25'],
  [310,'Lagos','NG','05'],[311,'Cork','IE','M'],[312,'Toronto','CA','08'],
  [313,'Toronto','US','OH'],[314,'Hong Kong','HK','HCW'],[315,'Lagos','PT','09']
]

const branches=[
  ...international,
  [401,'Portland','US','OR'],[402,'Portland','US','ME'],[403,'Chicago','US','IL'],
  [404,'Cleveland','US','OH'],[405,'Cleveland','US','TN'],[406,'Fort Worth','US','TX'],
  [407,'Los Angeles','US','CA'],[408,'Troy','US','NY'],[409,'Troy','US','MI'],
  [410,'A Coruña','ES','58'],[411,'Bilbao','ES','59'],[412,'Gijón','ES','34'],
  [413,'Granada','ES','51'],[414,'Reus','ES','56'],[415,'Sevilla','ES','51'],
  [416,'Valencia','ES','60'],[417,'Getafe','ES','29'],[418,'Hong Kong','CN','30']
]

function check(t,cases,places=towns){
  const root=mkdtempSync(join(tmpdir(),'map-city-coverage-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const data=join(root,'data'),geo=join(data,'geo')
  mkdirSync(geo,{recursive:true})
  mkdirSync(join(root,'intake'))
  for(const name of ['cities.py','intake/places.py'])
    copyFileSync(new URL('../'+name,import.meta.url),join(root,name))
  const python=(args,cwd=root,input)=>execFileSync('python3',['-I','-B','-X','utf8',...args],{cwd,input})
  writeFileSync(join(data,'countries.csv'),[
    'code,name','DE,Germany','BE,Belgium','US,United States','GB,United Kingdom','ES,Spain',
    'CA,Canada','IE,Ireland','GE,Georgia','NL,Netherlands','IN,India','NG,Nigeria','PT,Portugal',
    'HK,Hong Kong','CN,China','SG,Singapore'
  ].join('\n')+'\n')
  // Use the full public GeoNames region table so foreign state collisions
  // are present. Keep the localized names used by the German alias tests.
  copyFileSync(new URL('../data/geo/regions.txt',import.meta.url),join(geo,'regions.txt'))
  appendFileSync(join(geo,'regions.txt'),[
    ['DE.02','Bavaria','Bayern'],['DE.06','Lower Saxony','Niedersachsen'],
    ['DE.07','North Rhine-Westphalia','Nordrhein-Westfalen'],['DE.16','Berlin','Berlin']
  ].map(row=>row.join('\t')).join('\n'))
  const points=new Map()
  const lines=places.map(([id,name,cc,area,type='PPL',alternates=''])=>{
    const lat=(4800+id)/100,lon=(800+id)/100
    points.set(id,[id,cc,name,area,lat,lon])
    return [id,name,name,alternates,lat,lon,'P',type,cc,'',area,'','','',id*1000,'','','',''].join('\t')
  })
  writeFileSync(join(geo,'cities1000.txt'),lines.join('\n'))
  python(['-m','zipfile','-c','cities1000.zip','cities1000.txt'],geo)

  // Give both production entry points identical location and country facts.
  const rows=cases.map(([text,scope],i)=>[i+1,text,scope])
  const catalog=new DatabaseSync(join(data,'catalog.sqlite'))
  try{
    catalog.exec('CREATE TABLE metadata(json); CREATE TABLE card(location); CREATE TABLE facts(geo)')
    catalog.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({built:'2026-03-01T00:00:00Z'}))
    const card=catalog.prepare('INSERT INTO card VALUES(?)'),facts=catalog.prepare('INSERT INTO facts VALUES(?)')
    for(const [,location,scope] of rows){
      card.run(location)
      facts.run(scope)
    }
  }finally{catalog.close()}
  python(['cities.py'])
  const db=new DatabaseSync(join(data,'cities.sqlite'),{readOnly:true})
  try{
    const links=db.prepare(`SELECT l.card,p.id,p.country,p.name,p.region,p.lat,p.lon
      FROM links l LEFT JOIN places p ON p.id=l.city ORDER BY l.card,l.city`)
    links.setReturnArrays(true)
    const full=links.all()
    const intake=JSON.parse(python(['intake/places.py'],root,JSON.stringify(rows)))
    assert.deepEqual(intake,full)
    for(const [row,location,scope] of rows){
      const expected=cases[row-1][2].map(id=>[row,...points.get(id)])
      assert.deepEqual(full.filter(entry=>entry[0]===row),expected,JSON.stringify([location,scope]))
    }
  }finally{db.close()}
  return root
}

test('city files remain byte-identical across Python hash seeds',t=>{
  // Fill several SQLite pages so insertion order affects the B-tree layout.
  const places=Array.from({length:420},(_,i)=>[500+i,'Exampletown'+i,'GB','ENG'])
  const root=check(t,places.map(([id,name,cc])=>[name,cc,[id]]),places)
  const build=seed=>{
    // Isolated mode ignores PYTHONHASHSEED. Pass a minimal environment
    // instead and disable the site directory to keep this a local fixture.
    execFileSync('python3',['-B','-S','-X','utf8','cities.py'],{cwd:root,
      env:{PATH:process.env.PATH,PYTHONHASHSEED:seed}})
    return readFileSync(join(root,'data','cities.sqlite'))
  }
  assert.ok(build('11').equals(build('22')))
})

test('both builders keep the original centre for the attested German spellings',t=>{
  check(t,[
    ...['Nürnberg','NÜRNBERG','Nu\u0308rnberg','Nurnberg','Nuernberg','Nuremberg',
      'Vor Ort – Nürnberg','Nürnberg, Deutschland','Hybrid: Nürnberg'].map(s=>[s,'DE',[101]]),
    ['Nürnberg · Nuernberg · Nuremberg','DE',[101]],
    ['Nürnberg / Berlin','DE',[101,105]],['München · Nürnberg','DE',[101,113]],
    ['Nürnberg','US',[]],['Nuremberg','US',[107]],['Nuremberg','DE US',[]],
    ['Nürnberg, United States','DE US',[]],['Nürnberg','',[]],['Nürnberg','DE',[101]],
    ['Nürnberg, DE','DE US',[101]],['Vor Ort – Nürnberg · Essen · Germany','BE DE',[101]],
    ['Nürnberger Land','DE',[]],['Unreviewed Alias','DE',[]]
  ])
})

test('neither population nor a unique foreign homonym resolves an ambiguous Essen',t=>{
  check(t,[
    ['Essen','DE',[]],['Essen, Deutschland','DE',[]],['Essen','BE DE',[]],
    ['Essen, Germany','DE BE',[]],['Essen, Belgium','BE DE',[104]],['Essen','BE',[104]],
    ['Essen, Niedersachsen','DE',[102]],['Essen, North Rhine-Westphalia','DE',[103]],
    ['Essen, Niedersachsen, Nordrhein-Westfalen','DE',[]],['Essen, Bayern','DE',[]],
    ['Essen / Niedersachsen','DE',[]],['Essen · Berlin','DE',[105]],
    ['Essen, Niedersachsen · Essen, Nordrhein-Westfalen','DE',[102,103]],['Essen','DE',[]]
  ])
})

test('a known state must narrow the pool to exactly one municipality',t=>{
  check(t,[
    ['Essen, Nordrhein-Westfalen','DE',[]],['Essen, Niedersachsen','DE',[102]],
    ['Essen, Niedersachsen','BE DE',[]],['Essen, Niedersachsen, Germany','BE DE',[102]]
  ],[...towns,[114,'Essen','DE','07']])
})

test('remote and broad labels cannot add a city from another workplace on the card',t=>{
  check(t,[
    ['West Coast, United States','US',[]],['deutschlandweit','DE',[]],
    ['Remoto, Madrid','',[]],['Remoto, Madrid','ES',[]],['UK - Remote','GB',[]],
    ['Remote, Nürnberg','DE',[]],['Remote Nuremberg','DE',[]],['Nürnberg - Remote','DE',[]],
    ['Nürnberg (100% Remote)','DE',[]],['Fully Remote, Nürnberg','DE',[]],
    ['Vor Ort – Nürnberg · Remote, Berlin','DE',[101]],
    ['Nuremberg (Remote)','DE',[]],['Remote, Nürnberg · Vor Ort – Berlin','DE',[105]],
    ['Remoto, Madrid · Nürnberg','DE ES',[101]],['Nürnberg · UK - Remote','DE GB',[101]]
  ],[...towns,[110,'West Coast','US','CA'],[111,'Deutschlandweit','DE','06']])
})

test('a different headword in an older extract still supports the existing alias',t=>{
  check(t,[['Nürnberg','DE',[112]],['Nuernberg','DE',[112]]],[[112,'Nuernberg','DE','02']])
})

test('colliding headwords stay unresolved regardless of their order in the extract',t=>{
  const cases=['Nürnberg','Nuernberg','Nuremberg'].map(text=>[text,'DE',[]])
  const colliding=[nuremberg,[112,'Nuernberg','DE','02']]
  check(t,cases,colliding)
  check(t,cases,colliding.toReversed())
})

test('international listings retain only the workplaces identified by their own address',t=>{
  check(t,[
    ['Cambridge, MA USA; London, UK; San Francisco, CA USA','GB US',[201,206,208]],
    ['London · United Kingdom · New York · New York City · United States','GB US',[201,209]],
    ['San Francisco · United States · London · United Kingdom','GB US',[201,208]],
    ['London & San Francisco','GB US',[208]],
    ['London · United Kingdom · New York · United States','GB US',[201,209]],
    ['OH - Columbus - Sawmill - Dublin','IE US',[210]],
    ['OH - Columbus - Sawmill - Dublin','GB US',[210]],
    ['OH - Columbus - Sawmill - Dublin','US',[210]]
  ],offices)
})

test('a standalone country belongs only to the immediately preceding dot-separated address',t=>{
  check(t,[
    ['London · United Kingdom · Cambridge','GB US',[201]],
    ['London · San Francisco · United States','GB US',[208]],
    ['London · Cambridge · United Kingdom','GB US',[205]],
    ['London · United States · Cambridge · United Kingdom','GB US',[205]],
    ['London · UK · London · U.S.A.','GB US',[201]],
    ['London; United Kingdom · Cambridge, MA USA','GB US',[206]],
    ['London | UK • Cambridge · United Kingdom','GB US',[205]],
    ['London, UK · Singapore','GB SG US',[201,219]],
    ['London · Remote, United Kingdom · New York, USA','GB US',[209]],
    ['London · United Kingdom · San Francisco · United States','US',[208]],
    ['London · United Kingdom · San Francisco · United States','GB',[201]],
    ['London · United Kingdom · San Francisco · United States','',[]]
  ],offices)
})

test('a single foreign namesake still cannot inherit the next country label',t=>{
  check(t,[
    ['London, UK','US',[]],['London · United Kingdom','US',[]],
    ['London · Cambridge · United States','GB US',[206]],
    ['London & Cambridge, MA USA','GB US',[206]],
    ['London · United Kingdom · Cambridge · United States','GB US',[201,206]],
    ['Cambridge · United States · London · United Kingdom','GB US',[201,206]]
  ],offices.filter(([id])=>[201,202,205,206].includes(id)))
})

test('separate labels, countries and states never migrate between offices in a list',t=>{
  check(t,[
    ['London, U.K. & San Francisco, CA USA','GB US',[201,208]],
    ['London · United Kingdom & San Francisco · United States','GB US',[201,208]],
    ['Cambridge · UK / London, OH','GB US',[203,205]],
    ['London & San Francisco, CA USA','GB US',[208]],
    ['San Francisco, CA / London','GB US',[208]],
    ['London, UK & Cambridge, MA USA','GB US',[201,206]],
    ['Hybrid: London · United Kingdom · On-site, Cambridge, MA USA','GB US',[201,206]],
    ['Hybrid / London, UK · Cambridge, MA, USA','GB US',[201,206]],
    ['London (UK) / London (OH) · London, KY','GB US',[201,202,203]],
    ['London, GB; Cambridge, MA US; London, UK','GB US',[201,206]],
    ['Remote, London · United Kingdom · San Francisco, CA USA','GB US',[208]],
    ['London, UK · Remote, San Francisco · United States','GB US',[201]],
    ['Hybrid: Remote, London · United Kingdom · On-site, San Francisco, CA USA','GB US',[208]],
    ['Remote, London & San Francisco, CA USA','GB US',[]],
    ['London, UK + On-site, Cambridge, MA USA','GB US',[201,206]],
    ['London, UK · Cambridge, Massachusetts, United States','US GB',[201,206]],
    ['Cambridge, MA USA · London, ON, Canada · London, UK','CA GB US',[201,206,215]]
  ],offices)
})

test('state qualifiers select one local centre without guessing on absent or conflicting evidence',t=>{
  check(t,[
    ['Cambridge, MA','GB US',[206]],['Cambridge, MA USA','GB',[]],
    ['Cambridge, USA','GB US',[]],['Cambridge, MA, OH','US',[]],
    ['London, OH','GB US',[203]],['London, KY','GB US',[202]],['London, UK','US',[]],
    ['London, OH','GB',[]],['London, OH, UK','GB US',[]],['London, UK, USA','GB US',[]],
    ['London, CA','CA GB US',[]],['London, CA, USA','CA GB US',[204]],
    ['London, ON','CA GB US',[215]],['London, Ontario','CA GB US',[215]],
    ['London, USA','GB US',[]],['London, MA USA','GB US',[]],
    ['Dublin, OH · Dublin, Ireland','IE US',[212,213]],['OH - Dublin','IE US',[213]],
    ['OH - Columbus - Sawmill - Dublin','IE',[]],
    ['On-site: OH – Columbus – Sawmill – Dublin · London, UK','GB IE US',[201,210]],
    ['OH - Unknown - Dublin','IE US',[]],['OH - Cambridge, MA USA','US',[]],
    ['Springfield, MA USA','GB US',[217]],['Springfield, USA','US',[]],
    ['London','GB US',[]],['London','GB',[201]],['London','GB US',[]]
  ],offices)
})

test('a country name can also qualify a municipality as a state',t=>{
  check(t,[
    ['Atlanta, Georgia, United States','US',[301]],['Alpharetta, Georgia, USA','US',[303]],
    ['Atlanta, Georgia','US',[301]],['Atlanta, GA','GE US',[301]],
    ['Atlanta, Georgia · Tbilisi, Georgia','GE US',[301,304]],
    ['Atlanta, Georgia · United States · Tbilisi, Georgia','GE US',[301,304]],
    ['Tbilisi, Georgia · Atlanta, Georgia, USA','GE US',[301,304]],
    ['Atlanta, GA, US · Atlanta, Texas, USA','US',[301,302]],
    ['Atlanta, Georgia, United States','GE',[]],['Atlanta, Georgia, TX, USA','US',[]],
    ['Atlanta, Georgia, TX, USA - San Francisco','US',[]],
    ['Cambridge, MA, OH, San Francisco','US',[]],
    ['Atlanta, USA','US',[]],['Georgia','GE US',[]],['Tbilisi, Georgia, USA','GE US',[]]
  ],international)
})

test('a local abbreviation in a named country cannot move the office to a US state',t=>{
  const sites=[
    ['Amsterdam, NH, Netherlands','NL',305],['Madrid, MD, Spain','ES',106],
    ['Barcelona, CT, Spain','ES',308],['Chennai, TN, India','IN',309],
    ['Lagos, LA, Nigeria','NG',310],['Cork, CO, Ireland','IE',311]
  ]
  check(t,[
    ...sites.flatMap(([site,cc,id])=>[
      [site,cc,[id]],[site,cc+' US',[id]],[site,'US',[]],
      [site+' · Atlanta, Georgia, USA',cc+' US',[id,301].sort((a,b)=>a-b)]
    ]),
    ['Madrid, MD, Spain / Amsterdam, NH, Netherlands','ES NL US',[106,305]],
    ['IN - Chennai, TN, India · DE - Nürnberg','DE IN',[101,309]],
    ['Lagos, LA, Nigeria · Lagos, Portugal','NG PT US',[310,315]],
    ['On-site: Madrid, MD, Spain · London, UK','ES GB US',[106,201]],
    ['Madrid, MD, Spain · Remote, Cork, CO, Ireland','ES IE US',[106]],
    ['Madrid, MD, Spain, USA','ES US',[]],['Lagos','NG PT US',[]]
  ],international)
  // A homonym outside the permitted countries cannot veto a local match.
  check(t,[['Madrid, MD, Spain','ES',[106]],['Amsterdam, NH, Netherlands','NL',[305]]],
    [...international,[316,'Madrid','US','MD'],[317,'Amsterdam','US','NH']])
})

test('a terminal country code can qualify the province of this site only',t=>{
  check(t,[
    ['Toronto, ON, CA','CA',[312]],['Toronto, ON, CA','CA US',[312]],
    ['CA - Toronto, ON','CA US',[312]],['CA - Toronto, ON','CA',[312]],
    ['Toronto, Ontario, CA · London, CA, USA','CA GB US',[204,312]],
    ['Toronto, ON, CA · Toronto, OH, US','CA US',[312,313]],
    ['Toronto, ON, CA','US',[]],['Toronto, ON, USA','CA US',[]],
    ['Toronto, OH, CA','CA US',[]],['London, CA','CA GB US',[]],
    ['OH - Columbus - Sawmill - Dublin · Cork, CO, Ireland','IE US',[210,311]],
    ['OH - Columbus - Sawmill - Dublin · Dublin, Ireland','IE US',[210,212]],
    ['OH - Columbus - Sawmill - Dublin, Ireland','IE US',[]],
    ['OH - Unknown - Dublin · Toronto, ON, CA','CA IE US',[312]]
  ],international)
})

test('an exact city label still requires its own country and an unambiguous centre',t=>{
  check(t,[
    ['Hong Kong, SAR, China','HK',[314]],['Hong Kong, SAR, China','CN HK US',[314]],
    ['Hong Kong SAR China','HK',[314]],['Hong Kong SAR, China','CN',[]],
    ['Hong Kong SAR China · United Kingdom · On-site, Singapore · India','GB HK IN SG',[219,314]],
    ['Hong Kong, SAR, China','CN',[]],['Hong Kong, SAR, China','',[]],
    ['Hong Kong, SAR, USA','HK US',[]],['Hong Kong, China','CN HK',[314]],
    ['Singapore','CN HK SG US',[219]],['Singapore','CN HK US',[]],
    ['Singapore · United States · London · United Kingdom','GB SG US',[201,219]],
    ['London, UK · Singapore · India','GB IN SG',[201,219]],
    ['Hong Kong, SAR, China · United States · Singapore','CN HK SG US',[219,314]],
    ['Amsterdam, NH, Netherlands · United States · London, UK','GB NL US',[201,305]],
    ['Singapore, United States','SG US',[]],
    ['Singapore · Hong Kong, SAR, China · London, UK','CN GB HK SG US',[201,219,314]],
    ['Remote, Hong Kong, SAR, China · On-site, Singapore','CN HK SG',[219]],
    ['Singapore (Remote) · Hybrid: Hong Kong, SAR, China','HK SG',[314]],
    ['Remote, Singapore · Remote, Hong Kong, SAR, China','CN HK SG',[]]
  ],international)
  check(t,[['Hong Kong, SAR, China','CN HK',[]],['Singapore','CN HK SG',[]]],
    [...international,[316,'Hong Kong','HK','HWC'],[317,'Singapore','SG','02']])
})

test('Hong Kong and China form one labelled office in either order within the admitted scope',t=>{
  const pairs=['Hong Kong, China','China - Hong Kong','Hong Kong - China','China, Hong Kong']
  check(t,[
    ...pairs.flatMap(text=>[
      [text,'CN HK',[314]],[text,'HK CN',[314]],[text,'CN',[]],[text,'HK',[]],[text,'GB US',[]],[text,'',[]],
      ['Remote, '+text,'CN HK',[]],[text+' (Remote)','CN HK',[]],
      ['On-site: '+text+' · London, UK','CN GB HK',[201,314]]
    ]),
    ['Hong Kong, China · China – Hong Kong · Hong Kong, SAR, China','CN HK',[314]],
    ['Singapore · China, Hong Kong · Remote, Berlin','CN DE HK SG',[219,314]],
    ['Hong Kong, USA','CN HK US',[]],['China, Hong Kong, USA','CN HK US',[]],
    ['China, Unknown, Hong Kong','CN HK',[]],['China','CN HK',[]]
  ],branches)
  check(t,pairs.map(text=>[text,'CN HK',[]]),[...branches,[419,'Hong Kong','HK','HWC']])
})

test('complete city and state pairs retain their own centres across a remote alternative',t=>{
  const options='San Francisco, CA, New York, NY, Portland, OR, or Remote within Canada or United States'
  const dashed='Atlanta - GA, Chicago - IL, Cleveland - OH, Fort Worth - TX, Los Angeles - CA'
  check(t,[
    [options,'US',[208,209,401]],[options,'CA US',[208,209,401]],[options,'CA',[]],[options,'',[]],
    [dashed,'US',[301,403,404,406,407]],[dashed,'GB',[]],
    ['Hybrid: '+options,'US',[208,209,401]],['On-site, '+dashed,'US',[301,403,404,406,407]],
    ['Portland, OR, or Remote within Canada or United States','US',[401]],
    ['Portland - ME, or Remote within United States','US',[402]],
    ['Portland, ME, Portland, OR, Portland, ME','US',[401,402]],
    ['Cleveland – TN, Atlanta – TX','US',[302,405]],
    ['Chicago, IL, Troy, NY, or Remote within Canada','US',[403,408]],
    ['Chicago, IL, Troy, NY, or Remote within Singapore or Hong Kong','HK SG US',[403,408]],
    ['London, CA, Chicago, IL','CA US',[403]],
    ['Troy, NY, New York, NY','US',[209,408]],
    ['London, UK · '+options,'GB US',[201,208,209,401]],
    ['Remote, Berlin · '+dashed,'DE US',[301,403,404,406,407]]
  ],branches)
  // An ambiguous state match cannot justify stripping the remote label.
  check(t,[[options,'US',[]],['Troy, New York','US',[]]],
    [...branches,[419,'Portland','US','OR'],[420,'Troy','US','NY']])
})

test('plain addresses and remote eligibility cannot turn states or streets into listed offices',t=>{
  check(t,[
    ['Troy, New York','US',[408]],['Troy, New York, United States','US',[408]],
    ['Troy, New York, NY','US',[408]],['Unknown, New York','US',[]],
    ['Berlin, remote','DE',[]],['Berlin, or Remote within Germany','DE',[]],
    ['Berlin, remote · Troy, New York','DE US',[408]],
    ['Remote, San Francisco, CA, Portland, OR','US',[]],
    ['Hybrid: Remote, Atlanta - GA, Chicago - IL','US',[]],
    ['Remote, Portland, OR, or Remote within Canada','US',[]],
    ['San Francisco, CA, Portland, OR, Remote','US',[]],
    ['San Francisco, CA, Portland, OR (100% Remote)','US',[]],
    ['San Francisco, CA, Portland, OR, or Remote within Chicago, IL','US',[]],
    ['San Francisco, CA, Portland, OR, or Remote within Unknown','US',[]],
    ['San Francisco, CA, Street 120, NY, or Remote within Canada','US',[]],
    ['Main Street 12, Troy, NY','US',[408]],['New York Avenue, Troy, NY','US',[408]],
    ['OH - Columbus - Sawmill - Dublin','IE US',[210]],
    ['Atlanta, Georgia, TX, USA - San Francisco','US',[]],
    ['San Francisco, CA, 12 Main Street, Portland, OR','US',[]],
    ['Cambridge, MA, OH, San Francisco','US',[]]
  ],branches)
})

test('a Spanish list of towns can include a region capital without promoting an address component',t=>{
  const list='A Coruña, Bilbao, Gijón, Granada, Madrid, Reus, Sevilla & Valencia, , Spain'
  check(t,[
    [list,'ES',[106,410,411,412,413,414,415,416]],[list,'US',[]],
    ['Gijón, Madrid, Reus & Valencia, España','ES',[106,412,414,416]],
    ['Remote, '+list,'ES',[]],['Calle Mayor 12, Madrid','ES',[]],
    ['Calle Mayor 12, Getafe, Madrid, España','ES',[417]],
    ['Presencial: '+list,'ES',[106,410,411,412,413,414,415,416]],
    ['Getafe, Madrid, Spain','ES',[417]],['Avenida Central 12, Getafe, Madrid','ES',[417]],
    ['Híbrido, Getafe, Madrid, España','ES',[417]]
  ],branches)
})
