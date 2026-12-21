import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Keep competing towns in the extract, even when only one country is allowed.
const towns=[
  [101,'London','GB','ENG'],[102,'London','US','CA'],[103,'London','CA','ON'],
  [104,'Nuremberg','DE','02'],[105,'Berlin','DE','16'],[106,'Essen','DE','06'],
  [107,'Essen','DE','07'],[108,'Essen','BE','VLG'],[109,'Getafe','ES','29'],
  [110,'Portland','US','OR'],[111,'Portland','US','ME'],[112,'Chicago','US','IL'],
  [113,'Springfield','US','IL'],[114,'Springfield','US','IL'],[115,'Washington','US','DC'],
  [116,'California','US','MO'],[117,'Ontario','CA','QC'],[118,'Singapore','SG','01'],
  [119,'Tbilisi','GE','51'],[120,'Madrid','ES','29'],[121,'West Coast','US','CA'],
  // An exact headword and its stripped form would select different centres.
  [122,'Hybrid London','GB','ENG'],[123,'London 12345','GB','ENG'],[124,'Hybrid Chicago','US','IL'],
  [125,'New York City','US','NY'],[126,'Nuremberg','US','DE'],[127,'San Francisco','US','CA']
]
let root
before(()=>{
  root=mkdtempSync(join(tmpdir(),'map-remote-alternative-'))
  const geo=join(root,'data','geo')
  mkdirSync(geo,{recursive:true})
  mkdirSync(join(root,'intake'))
  for(const name of ['cities.py','intake/places.py'])
    copyFileSync(new URL('../'+name,import.meta.url),join(root,name))
  writeFileSync(join(root,'data','countries.csv'),[
    'code,name','GB,United Kingdom','US,United States','CA,Canada','DE,Germany','BE,Belgium',
    'ES,Spain','GE,Georgia','SG,Singapore'
  ].join('\n'))
  const regions=[
    ['GB.ENG','England'],['DE.16','Berlin'],['ES.29','Madrid'],['CA.ON','Ontario'],['CA.QC','Quebec'],
    ['US.CA','California'],['US.OR','Oregon'],['US.ME','Maine'],['US.IL','Illinois'],
    ['US.DC','District of Columbia'],['US.WA','Washington'],['US.GA','Georgia'],['US.DE','Delaware'],
    ['US.NY','New York']
  ]
  writeFileSync(join(geo,'regions.txt'),regions.map(([code,name])=>[code,name,name].join('\t')).join('\n'))
  const lines=towns.map(([id,name,cc,area])=>
    [id,name,name,'',1,2,'P','PPL',cc,'',area,'','','',1000,'','','',''].join('\t'))
  writeFileSync(join(geo,'cities1000.txt'),lines.join('\n'))
  execFileSync('python3',['-I','-B','-m','zipfile','-c','cities1000.zip','cities1000.txt'],{cwd:geo})
})
after(()=>{if(root)rmSync(root,{recursive:true,force:true})})

function check(cases){
  const input=JSON.stringify(cases.map(([text,geo],i)=>[i,text,geo]))
  const rows=JSON.parse(execFileSync('python3',['-I','-B','-X','utf8','intake/places.py'],{cwd:root,input}))
  const found=cases.map(()=>[])
  for(const [i,id] of rows)found[i].push(id)
  cases.forEach(([text,geo,expected],i)=>assert.deepEqual(found[i],expected,JSON.stringify([text,geo])))
}

test('the office supplies its own country independently of the remote option',()=>{
  check([
    ['London, U.K., or Remote','GB US',[101]],
    ['London, U.K., or Remote','US',[]],
    ['London, U.K., or Remote','',[]],
    ['London, U.K., or Remote',null,[]],
    ['London, U.K., or Remote','GB US',[101]],
    ['London, Canada, or Remote within United Kingdom or United States','CA GB US',[103]],
    ['London, Canada, or Remote within United Kingdom','GB US',[]],
    ['Vor Ort – Nürnberg, Deutschland, OR REMOTE','DE',[104]],
    ['Presencial: Getafe, España, or Remote within Canada','ES',[109]],
    ['NYC, U.S.A., or Remote','US',[125]],
    ['SF, USA, or Remote','US',[]],
    ['Essen, Belgium, or Remote within Germany','BE DE',[108]]
  ])
})

test('US state lists require complete pairs with either form of remote option',()=>{
  check([
    ['Portland, OR, or Remote','US',[110]],
    ['Portland - ME, or Remote','US',[111]],
    ['Hybrid: Portland, OR, Chicago, IL, or Remote','US',[110,112]],
    ['San Francisco, CA, or Remote','CA US',[127]],
    ['Washington, DC, or Remote','US',[115]],
    ['New York, NY, or Remote','US',[125]],
    ['Portland, OR, or Remote within Canada or United States','US',[110]],
    ['Chicago, IL, or Remote within CA USA','US',[112]],
    ['Portland, OR, or Remote','CA',[]],
    ['Chicago, OR Remote','US',[]],
    ['Portland, OR Remote','US',[]],['Portland, OR, Remote','US',[]],
    ['Springfield, IL, or Remote','US',[]],
    ['Chicago, IL, Springfield, IL, or Remote','US',[]],
    ['London, CA, or Remote','CA US',[]]
  ])
})

test('eligibility, residency, annotations and incomplete alternatives supply no workplace',()=>{
  check([
    ...['Remote','Remote within Germany','Remote, Nürnberg, Germany','Nürnberg, Germany (Remote)',
      'Nürnberg, Germany, Remote','Nürnberg, Germany / Remote','Nürnberg, Germany - Fully Remote',
      'Nürnberg, Germany, or Remote only for residents','Nürnberg, Germany, or Remote within Berlin',
      'Nürnberg, Germany, or Remote within Germany or Unknown','Remote, Nürnberg, Germany, or Remote',
      'Berlin, or Remote within Germany','Nürnberg, or Remote','Remote, Berlin · Remote, Nürnberg'
    ].map(text=>[text,'DE',[]]),
    ['London, or Remote within United Kingdom','GB US',[]],
    ['London, UK, or Remote within Georgia','GB GE US',[]],
    ['Nürnberg, DE, or Remote','DE US',[]],
    ['Nuremberg, DE, or Remote','DE US',[]],
    ['Nürnberg, Germany, or Remote within CA USA','DE',[]],
    ['London, CA USA, or Remote','CA GB US',[]],
    ['London, UK, USA, or Remote','GB US',[]],
    ['London, UK / Chicago, IL, or Remote','GB US',[]],
    ['Street 12, London, UK, or Remote','GB',[]],
    ['Office, Madrid, Spain, or Remote','ES',[]],
    ['Getafe, Spain, or Remote, or Remote within Spain','ES',[]]
  ])
})

test('a country cannot turn a subdivision, a country name or a homonym into an office',()=>{
  check([
    ['Essen, Germany, or Remote','BE DE',[]],
    ['Berlin, Germany, or Remote','DE',[]],
    ['Madrid, España, or Remote within Spain','ES',[]],
    ['New York, USA, or Remote','US',[]],
    ['California, United States, or Remote','US',[]],
    ['Hybrid: Washington, USA, or Remote','US',[]],
    ['Onsite, Ontario, Canada, or Remote','CA',[]],
    ['Tbilisi, Georgia, or Remote','GE US',[]],
    ['Singapore, Singapore, or Remote','SG',[]],
    ['West Coast, USA, or Remote','US',[]]
  ])
})

test('a later prefix or postcode cleanup cannot move the office to a different town',()=>{
  check([
    ['Hybrid London, UK, or Remote','GB',[]],
    ['London 12345, UK, or Remote','GB',[]],
    ['Hybrid Chicago, IL, or Remote','US',[]],
    ['Hybrid: Chicago, IL, or Remote','US',[112]]
  ])
})

test('independent workplaces survive an invalid option and deduplicate recovered offices',()=>{
  check([
    ['Chicago, IL · London, UK, or Remote','GB US',[101,112]],
    ['London, UK • London, UK, or Remote | Remote, Chicago','GB US',[101]],
    ['Chicago, IL · London, UK, or Remote within Unknown','GB US',[112]],
    ['Remote, Berlin · Portland, ME, or Remote within Canada','DE US',[111]],
    ['Getafe, Madrid, Spain · London, UK','ES GB',[101,109]]
  ])
})
