import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Run the actual intake adapter against an isolated, synthetic GeoNames tree.
// Madrid is both a municipality and a subdivision. Other names deliberately
// collide across countries, administrative boundaries and postal addresses.
const madrid=3117735
const towns=[
  [madrid,'Madrid','ES','29'],[101,'Getafe','ES','29'],[102,'Sevilla','ES','51'],
  [103,'Madrid','US','IA'],[104,'California','US','MO'],[105,'Washington','US','DC'],
  [106,'Springfield','US','IL'],[107,'Springfield','US','MA'],[108,'Ontario','CA','QC'],
  [109,'Berlin','DE','16'],[110,'New York City','US','NY'],[111,'Victoria','AU','02']
]
let root
before(()=>{
  root=mkdtempSync(join(tmpdir(),'map-workplace-'))
  const geo=join(root,'data','geo')
  mkdirSync(geo,{recursive:true})
  mkdirSync(join(root,'intake'))
  for(const file of ['cities.py','intake/places.py'])
    copyFileSync(new URL('../'+file,import.meta.url),join(root,file))
  writeFileSync(join(root,'data','countries.csv'),'code,name\nES,Spain\nUS,United States\nCA,Canada\nDE,Germany\nAU,Australia\n')
  const regions=[
    ['ES.29','Madrid'],['DE.16','Berlin'],['CA.ON','Ontario'],['CA.QC','Quebec'],['AU.07','Victoria'],
    ['US.CA','California'],['US.WA','Washington'],['US.DC','District of Columbia'],
    ['US.IL','Illinois'],['US.MA','Massachusetts'],['US.NY','New York']
  ]
  writeFileSync(join(geo,'regions.txt'),regions.map(([code,name])=>[code,name,name].join('\t')).join('\n'))
  const lines=towns.map(([id,name,country,region])=>
    [id,name,name,'',1,2,'P','PPL',country,'',region,'','','',1000,'','','',''].join('\t'))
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

test('a leading workplace label leaves a city in the same position as a trailing label',()=>{
  check([
    ['Madrid, Híbrido','ES',[madrid]],
    ...['Híbrido','HÍBRIDA','Hibrido','Presencial','Hybrid','Onsite','On-site','On‑site','On site',
      'Hybride','Sur site','Ibrido','Ibrida'].map(label=>[label+', Madrid','ES',[madrid]]),
    ['Vor Ort – Berlin','DE',[109]],
    ['Híbrido: Madrid','ES',[madrid]],
    ['(Híbrido) Madrid, España','ES',[madrid]],
    ['(Hybrid) - Madrid','ES',[madrid]],
    ['Presencial (Híbrido) – Madrid','ES',[madrid]],
    ['Hybrid, Híbrido, Madrid','ES',[madrid]],
    ['(Hybrid), (Híbrido), Madrid','ES',[madrid]]
  ])
})

test('only standalone labels can precede a city that is also a subdivision',()=>{
  check([
    ['Híbrido, Getafe, Madrid, España','ES',[101]],
    ['Híbrido / Getafe, Madrid','ES',[101]],
    ['Híbrido, Madrid, Getafe','ES',[101]],
    ['Híbrido: Madrid 28001, Getafe','ES',[101]],
    ['Calle Mayor 12, Madrid','ES',[]],
    ['Calle Mayor 12, Getafe, Madrid','ES',[101]],
    ['Híbrido, Avenida Central 12, Madrid','ES',[]],
    ['Hybrid Park, Madrid','ES',[]],
    ['Office, Madrid','ES',[]],
    ['Presencial, Madrid 28001','ES',[madrid]],
    ['Híbrido, Madrid, 28001','ES',[madrid]],
    ['Hybrid, Springfield 62701-1234, IL','US',[106]]
  ])
})

test('a mode is not evidence for a state, province or ambiguous municipality',()=>{
  check([
    ['Hybrid, California','US',[]],
    ['Hybrid, Victoria','AU',[]],
    ['Onsite, Ontario, Canada','CA',[]],
    ['Hybrid, Washington, United States','US',[]],
    ['Hybrid / Washington','US',[]],
    ['Hybrid, New York','US',[]],
    ['Hybrid, Washington, DC','US',[105]],
    ['On-site, New York, NY','US',[110]],
    ['Hybrid, Springfield','US',[]],
    ['Hybrid, Springfield, MA','US',[107]],
    ['Hybrid, Springfield, IL','US',[106]]
  ])
})

test('country scope, remote eligibility, multiple locations and repeated matches stay separate',()=>{
  check([
    ['Remoto, Madrid','',[]],
    ['Remoto, Madrid',null,[]],
    ['Remote, Madrid, Spain','',[]],
    ['Remoto, Madrid · Getafe','ES',[101]],
    ['Híbrido, Madrid','',[]],
    ['Híbrido, Madrid, España','US',[]],
    ['Híbrido, Madrid','ES US',[]],
    ['Híbrido, Madrid, España','ES US',[madrid]],
    ['Híbrido, Madrid / Getafe','ES',[101,madrid]],
    ['Híbrido, Getafe, Sevilla, España','ES',[101,102]],
    ['Hybrid / Getafe, Sevilla','ES',[101,102]],
    ['Híbrido, Madrid · Presencial, Sevilla | Madrid, Híbrido','ES',[102,madrid]],
    ['Híbrido, Madrid','ES',[madrid]],
    ['Híbrido, Madrid','US',[103]],
    ['Híbrido, Madrid','ES',[madrid]]
  ])
})
