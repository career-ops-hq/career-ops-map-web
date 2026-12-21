import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digest} from '../artifacts.mjs'
import {stageCompanyProfiles} from '../intake/company-stage.mjs'

const id='34ac98efcb01c0ffeebb',name='Lilac',domain='lilac.example',board='lever:lilac'
const slug='lilac',oldSlug='lilac-'+id.slice(0,8),reviewedAt='2026-02-02'
const flags={banner:false,bio:false,reviewedAt}
const selection={id,name,domain,board,slug,oldSlug}
const record={id,name,slug,domains:[domain],aliases:[],boards:[board],oldSlugs:[oldSlug],
  provider:'board:'+id,...flags,status:'verified'}
const json=(dir,key,value)=>writeFileSync(join(dir,key+'.json'),JSON.stringify(value)+'\n')
const read=(dir,key)=>JSON.parse(readFileSync(join(dir,key+'.json')))

function fixture(t){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'carry-pages-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const base=join(root,'previous'),reviewed=join(root,'approved'),parent=join(root,'next')
  for(const path of [base,reviewed,parent])mkdirSync(path)
  const shared=join(root,'shared')
  mkdirSync(shared)
  writeFileSync(join(shared,'old-file'),'prior')
  symlinkSync(shared,join(base,'profiles'),'dir')
  const from=join(reviewed,'profiles',digest(domain))
  mkdirSync(from,{recursive:true})
  // A 1x1 WebP. The offline handoff should also run without an image decoder.
  const icon=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64')
  const p={id:'board:'+id,name,slug,domain,resolved:domain,assets:{logo:{filename:'logo.webp',bytes:icon.length}}}
  writeFileSync(join(from,'logo.webp'),icon)
  writeFileSync(join(from,'unreviewed.txt'),'not part of this company')
  json(from,'profile',p)
  json(base,'identities',[])
  json(base,'approved',[])
  json(base,'verified',{})
  json(reviewed,'identities',[record])
  json(reviewed,'approved',[{name,domain,...flags}])
  json(reviewed,'verified',{[board]:domain})
  return {input:{base,reviewed,selected:[selection],parent},icon,shared,from,p}
}

test('copy the reviewed brand and leave an immutable shared profile directory untouched',t=>{
  const {input,icon,shared}=fixture(t)
  const result=stageCompanyProfiles(input)
  const to=join(result.dir,'profiles',digest(domain))
  assert.equal(result.added,1)
  assert.deepEqual(read(result.dir,'identities'),[record])
  assert.deepEqual(read(result.dir,'verified'),{[board]:domain})
  assert.deepEqual(readdirSync(to).sort(),['logo.webp','profile.json'])
  assert.deepEqual(readFileSync(join(to,'logo.webp')),icon)
  assert.deepEqual(read(input.base,'identities'),[])
  assert.deepEqual(readdirSync(shared),['old-file'])
  const again=stageCompanyProfiles({...input,base:result.dir})
  assert.equal(again.added,0)
  assert.equal(result.proof,again.proof)
})

test('handle a verified monogram without downloading an image',t=>{
  const {input,p,from}=fixture(t)
  p.assets.logo={kind:'initials'}
  json(from,'profile',p)
  json(input.reviewed,'approved',[{name,domain,...flags,initials:'L'}])
  const result=stageCompanyProfiles(input)
  assert.deepEqual(readdirSync(join(result.dir,'profiles',digest(domain))),['profile.json'])
})

test('preserve the base when no reviewed source is active',t=>{
  const {input}=fixture(t)
  const result=stageCompanyProfiles({...input,selected:[]})
  assert.equal(result.added,0)
  assert.deepEqual(readdirSync(join(result.dir,'profiles')),['old-file'])
})

test('mismatched domain, provider or unexpected asset invalidates the entire stage',t=>{
  const {input,p,from}=fixture(t)
  for(const change of [{resolved:'other.example'},{id:'board:other'},{slug:'other'},
    {description:'A description outside the approval'},{assets:{logo:{kind:'initials'}}},
    {assets:{...p.assets,extra:{}}},{assets:{logo:{filename:'../logo.webp'}}}]){
    json(from,'profile',{...p,...change})
    assert.throws(()=>stageCompanyProfiles(input),/^Error: Could not stage reviewed company profiles$/)
    assert.deepEqual(readdirSync(input.parent),[])
  }
})

test('reject replacement bytes and truncated artwork even when the filename matches',t=>{
  const {input,from,icon}=fixture(t)
  const {dir}=stageCompanyProfiles(input)
  const replacement=Buffer.from(icon)
  replacement[replacement.length-2]^=1
  writeFileSync(join(from,'logo.webp'),replacement)
  assert.throws(()=>stageCompanyProfiles({...input,base:dir}))
  assert.deepEqual(readFileSync(join(dir,'profiles',digest(domain),'logo.webp')),icon)
  replacement.writeUInt32LE(4000,4)
  writeFileSync(join(from,'logo.webp'),replacement)
  assert.throws(()=>stageCompanyProfiles(input))
})

test('reject links inside a profile and refuse to stage below the source',t=>{
  const {input,shared,from}=fixture(t)
  assert.throws(()=>stageCompanyProfiles({...input,parent:shared}))
  symlinkSync(from,join(shared,'external'),'dir')
  assert.throws(()=>stageCompanyProfiles(input))
  rmSync(join(shared,'external'))
  rmSync(join(from,'logo.webp'))
  symlinkSync(join(shared,'old-file'),join(from,'logo.webp'))
  assert.throws(()=>stageCompanyProfiles(input))
  assert.deepEqual(readdirSync(input.parent),[])
})
