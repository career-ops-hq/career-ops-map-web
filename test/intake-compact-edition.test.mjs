import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,mkdirSync,realpathSync,readFileSync as read,readdirSync,rmSync,writeFileSync as write} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {edition} from '../map-edition.mjs'
import {logoStore} from '../logos.mjs'
import {projectProfile} from '../intake/compact-profile.mjs'
import {compactEdition} from '../intake/compact-edition.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const file=path=>({bytes:read(path).length,sha256:sha(read(path))})

// One row deliberately uses a different local id from the original search.
// A carried identity must follow the stable reference, never a row number.
function fixture(t){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'map-company-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const source=join(root,'source'),output=join(root,'output')
  const id='a'.repeat(24),dir=join(source,id)
  mkdirSync(dir,{recursive:true})
  mkdirSync(output)
  const name='Amber Example',url='https://job-boards.greenhouse.io/amberexample'
  const inbox=new DatabaseSync(':memory:')
  inbox.exec('create table mark(domain text primary key,id text,bytes blob)')
  const profile=projectProfile(inbox,{name,url,brandKey:'board:'+sha(url),n:1,uniqueName:1})
  inbox.close()
  const ref='5378bbe4c247ae906511cdad'
  const job={id:'jc_'+ref,title:'Data Engineer',url:url+'/jobs/123456'}
  const catalog=join(dir,'catalog.sqlite'),brands=join(dir,'brands.sqlite')
  const c=new DatabaseSync(catalog)
  c.exec('create table metadata(json text);create table posting(ref blob unique);create table card(title text,company text,url text)')
  const hash=sha('example'),built='2026-01-01T00:00:00Z'
  c.prepare('insert into metadata values(?)').run(JSON.stringify({total:1,seal:hash,built}))
  c.prepare('insert into posting(rowid,ref) values(?,?)').run(7,Buffer.from(ref,'hex'))
  c.prepare('insert into card(rowid,title,company,url) values(?,?,?,?)').run(7,job.title,name,job.url)
  c.close()
  const b=new DatabaseSync(brands)
  b.exec('create table logos(card integer primary key,domain text,board text,label text,identity text);'+
    'create table companies(id text primary key,slug text unique,record text);create table edition(id text)')
  b.prepare('insert into edition values(?)').run(id)
  b.prepare('insert into logos values(7,?,?,?,null)').run('amber.example','greenhouse:amberexample',name)
  b.close()
  write(join(dir,'cities.sqlite'),'unchanged')
  write(join(dir,'slugs.json'),'[]')
  const files={catalog:file(catalog),brands:file(brands),cities:file(join(dir,'cities.sqlite'))}
  const manifest={schema:1,id,built,hash,files,slugs:sha('[]'),inputs:sha('inputs'),parent:'base',listed:1}
  write(join(dir,'manifest.json'),JSON.stringify(manifest))
  const receipt={edition:id,manifest:sha(JSON.stringify(manifest)),catalog:hash,listed:1,companies:1,added:1,references:sha(job.id)}
  return {source,output,groups:[{profile,postings:[job]}],receipt}
}

test('releasing community profiles keeps the exact index and assigns a new web version',async t=>{
  const inputs=fixture(t),{output,receipt,source,groups}=inputs
  const {id,community}=await compactEdition(inputs)
  assert.notEqual(id,receipt.edition)
  assert.deepEqual(community,{schema:1,companies:1,postings:1})
  const base=edition(receipt.edition,source+'/'),result=edition(id,output+'/')
  assert.equal(result.manifest.hash,base.manifest.hash)
  for(const k of ['cities','slugs','catalog'])assert.deepEqual(read(result[k]),read(base[k]))
  assert.deepEqual(file(base.brands),base.manifest.files.brands)
  assert.deepEqual(file(result.brands),result.manifest.files.brands)
  const b=new DatabaseSync(result.brands,{readOnly:true})
  assert.equal(b.prepare('select count(*) n from companies').get().n,0)
  assert.equal(b.prepare('select id from edition').get().id,id)
  assert.equal(b.prepare('select identity from logos where card=7').get().identity,groups[0].profile.id)
  b.close()
  const logos=logoStore(result.built,{file:result.brands,root:source,cacheRoot:output,budget:0})
  const card={id:7,company:groups[0].profile.name}
  logos.decorate({cards:[card]})
  assert.equal(card.org,groups[0].profile.id)
  assert.equal(card.logo,groups[0].profile.fields.logo)
  assert.equal(card.community,true)
  await assert.rejects(compactEdition(inputs))
})

test('a different set of references or a link swapped under the same id leaves no usable edition',async t=>{
  const inputs=fixture(t)
  const bad={...inputs.receipt,references:sha('someone-else')}
  await assert.rejects(compactEdition({...inputs,receipt:bad}))
  inputs.groups[0].postings[0].url+='0'
  await assert.rejects(compactEdition(inputs))
  assert.deepEqual(readdirSync(inputs.output),[])
})

test('a changed or unsealed input cannot publish a company profile',async t=>{
  const inputs=fixture(t)
  const path=join(inputs.source,inputs.receipt.edition,'cities.sqlite')
  write(path,'corrupted')
  await assert.rejects(compactEdition(inputs))
  assert.deepEqual(readdirSync(inputs.output),[])
})
