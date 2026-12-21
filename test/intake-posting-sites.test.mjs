import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {companyKey} from '../filters.mjs'
import {buildPostingSites,openPostingSites} from '../intake/posting-sites.mjs'

test('index requires matching edition, complete unique source and exclusive public host',()=>{
 const dir=mkdtempSync(join(tmpdir(),'posting-sites-'))
 try{
  const sf=join(dir,'sources'),cf=join(dir,'catalog'),out=join(dir,'index')
  const s=new DatabaseSync(sf),c=new DatabaseSync(cf)
  s.exec("CREATE TABLE edition(digest); INSERT INTO edition VALUES('seal'); CREATE TABLE source(key,url,domain,name,n,ref,uniqueName)")
  c.exec("CREATE TABLE metadata(json); INSERT INTO metadata VALUES('{\"seal\":\"seal\"}'); CREATE TABLE card(company,url); CREATE TABLE posting(ref); CREATE VIRTUAL TABLE words USING fts5(tags,content='')")
  let id=0
  function company(name,domain,{shared=false,unique=1,missing=false}={}){
   const first=++id
   s.prepare('INSERT INTO source VALUES(?,?,?,?,?,?,?)').run(name,'https://boards.vendor.test/'+name,null,name,2,'jc_'+first.toString(16).padStart(24,'0'),unique)
   for(let i=0;i<2;i++){
    const row=first+i
    c.prepare('INSERT INTO card(rowid,company,url) VALUES(?,?,?)').run(row,name,`https://jobs.${domain}/job/${i}`)
    c.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)').run(row,Buffer.from(row.toString(16).padStart(24,'0'),'hex'))
    if(!missing||i===0)c.prepare('INSERT INTO words(rowid,tags) VALUES(?,?)').run(row,companyKey(name))
   }
   id++
   if(shared)c.prepare('INSERT INTO card(rowid,company,url) VALUES(?,?,?)').run(-first,'Other',`https://other.${domain}/jobs/1`)
  }
  company('Acme','acme.com');company('Shared','shared.com',{shared:true});company('Ambiguous','ambiguous.com',{unique:0});company('Missing','missing.com',{missing:true})
  s.close();c.close()
  assert.deepEqual(buildPostingSites(out,sf,cf),{digest:'seal',sites:1,postings:2})
  const db=openPostingSites(out,'seal')
  assert.equal(db.lookup('https://www.acme.com/').name,'Acme')
  assert.equal(db.lookup('shared.com'),null)
  assert.equal(db.lookup('https://user@acme.com'),null)
  db.close()
  assert.equal(openPostingSites(out,'wrong').lookup('acme.com'),null)
  assert.equal(openPostingSites(join(dir,'absent'),'seal').lookup('acme.com'),null)
  const change=new DatabaseSync(cf);change.exec("UPDATE metadata SET json='{\"seal\":\"other\"}'");change.close()
  assert.throws(()=>buildPostingSites(out,sf,cf),/does not match/)
  const still=openPostingSites(out,'seal');assert.equal(still.lookup('acme.com').name,'Acme');still.close()
 }finally{rmSync(dir,{recursive:true,force:true})}
})
