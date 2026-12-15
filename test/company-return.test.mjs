// An employer may skip one edition. Reserve its public path even while
// absent, including when a different company uses the same display name.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {digest} from '../artifacts.mjs'
import {companyId,companyIndex} from '../company-index.mjs'

test('zero jobs removes the profile and preserves the verified identity for its return',()=>{
  const original=process.cwd(),work=mkdtempSync(join(tmpdir(),'map-company-return-'))
  const name='Cedar Demo',first='first.example',second='second.example'
  const board=domain=>'board:'+domain
  const registry='data/logos/identities.json'
  const approved=domains=>domains.map(domain=>({name,domain,reviewedAt:'2026-01-01'}))
  function profile(domain,id=domain){
    const folder=join('data/logos/profiles',digest(domain))
    mkdirSync(folder,{recursive:true})
    writeFileSync(join(folder,'profile.json'),JSON.stringify({name,id,domain,resolved:domain,assets:{logo:true}}))
  }
  function edition(reviewed,active){
    const db=new DatabaseSync(':memory:')
    try{
      db.exec('create table logos(card integer primary key,domain text,board text,label text,identity text)')
      const add=db.prepare('insert into logos(domain,board,label) values(?,?,?)')
      for(const domain of active)add.run(domain,board(domain),name)
      const boards=Object.fromEntries(reviewed.map(domain=>[board(domain),domain]))
      companyIndex(db,null,{},new Map(),boards,{registry,approvals:approved(reviewed)})
      const rows=db.prepare('select id,slug from companies order by id').all()
      return new Map(rows.map(({id,slug})=>[id,slug]))
    }finally{db.close()}
  }
  // companyIndex reads approved profiles relative to the project root.
  // Keep the entire fixture synchronous in this test file's isolated process.
  try{
    process.chdir(work)
    profile(first)
    const a=companyId(first),b=companyId(second)
    const one=edition([first],[first])
    assert.equal(one.size,1)
    const slug=one.get(a)
    assert(slug)
    assert.equal(edition([first],[]).size,0)
    assert.equal(JSON.parse(readFileSync(registry))[0].slug,slug)
    profile(second)
    const incoming=edition([first,second],[second])
    assert.equal(incoming.size,1)
    assert(incoming.get(b)&&incoming.get(b)!==slug)
    const returned=edition([second,first],[first,second])
    assert.equal(returned.get(a),slug)
    assert.equal(returned.get(b),incoming.get(b))
    profile(first,'different-provider-id')
    const unverified=edition([first,second],[first,second])
    assert(!unverified.has(a))
    assert.equal(unverified.get(b),incoming.get(b))
  }finally{
    process.chdir(original)
    rmSync(work,{recursive:true,force:true})
  }
})
