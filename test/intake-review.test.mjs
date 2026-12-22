import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'

test('private queue yields only approved fields and aggregate counts',()=>{
  const dir=mkdtempSync(join(tmpdir(),'review-'))
  try{
    const db=new DatabaseSync(join(dir,'inbox.sqlite'))
    db.exec('CREATE TABLE lead(url TEXT,state TEXT,data TEXT)')
    const add=db.prepare('INSERT INTO lead VALUES(?,?,?)')
    add.run('https://example.com/careers?token=secret','review',JSON.stringify({careers:'https://jobs.lever.co/example?secret=x',reason:'no-board',ats:'lever',ticket:'secret'}))
    add.run('https://example.com/careers?token=secret','review',JSON.stringify({careers:'https://jobs.lever.co/example?secret=x',reason:'no-board',ats:'lever'}))
    add.run('https://other.example/','paused','invalid')
    add.run('https://ignored.example/','ready','{}')
    db.close()
    const env={PATH:process.env.PATH,MAP_INTAKE_DIR:dir}
    const run=(...args)=>spawnSync(process.execPath,['intake/review.mjs',...args],{env,encoding:'utf8'})
    const result=run(); assert.equal(result.status,0); assert.doesNotMatch(result.stdout,/secret|ticket/)
    const rows=result.stdout.trim().split('\n').map(JSON.parse)
    assert.deepEqual(rows,[{url:'https://example.com/careers',state:'review',careers:'https://jobs.lever.co/example',reason:'no-board',ats:'lever'},{url:'https://other.example/',state:'paused'}])
    const count=run('--count'); assert.deepEqual(JSON.parse(count.stdout),{review:2,paused:1}); assert.doesNotMatch(count.stdout,/https/)
    assert.notEqual(run('--bad').status,0)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('private review never turns a redacted path into an actionable homepage or runs on a site host',()=>{
  const dir=mkdtempSync(join(tmpdir(),'review-'))
  try{
    const db=new DatabaseSync(join(dir,'inbox.sqlite'))
    db.exec('CREATE TABLE lead(url TEXT,state TEXT,data TEXT)')
    db.prepare('INSERT INTO lead VALUES(?,?,?)').run('https://acme.example/'+'a'.repeat(43),'review',
      JSON.stringify({careers:'https://acme.example/'+'b'.repeat(25),reason:'private',ats:'not an id'}))
    db.close()
    const env={PATH:process.env.PATH,MAP_INTAKE_DIR:dir}
    const run=()=>spawnSync(process.execPath,['intake/review.mjs'],{env,encoding:'utf8'})
    assert.deepEqual(JSON.parse(run().stdout),{host:'acme.example',pathHidden:true,state:'review'})
    env.VERCEL='1'
    const denied=run()
    assert.notEqual(denied.status,0)
    assert.equal(denied.stdout,'')
  }finally{rmSync(dir,{recursive:true,force:true})}
})
