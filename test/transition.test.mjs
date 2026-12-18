import {gzipSync,brotliCompressSync} from 'node:zlib'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digest} from '../artifacts.mjs'
import {transition} from '../deploy/origin/transition.mjs'

function fixture(file,values,changes={}){
 const db=new DatabaseSync(file)
 db.exec('create table compressed(path text primary key,br blob,gzip blob); create table resources(path text primary key, bytes blob not null); create table info(payload text not null); create table other(value text); insert into other values (\'kept\')')
 const put=db.prepare('insert into resources values (?,?)')
 for(const value of values){const b=Buffer.from(value);put.run('/map-assets/'+digest(b)+'-'+value+'.js',b)}
 const info={version:'edition-r1',templates:{landing:'<script>{"api":"https://example.test"}</script>'},resources:values.length,...changes}
 db.prepare('insert into info values (?)').run(JSON.stringify(info)); db.close()
}
test('transition preserves inputs and unions assets',t=>{
 const dir=mkdtempSync(join(tmpdir(),'transition-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const a=join(dir,'a'),b=join(dir,'b'),out=join(dir,'out')
 fixture(a,['old','shared']);fixture(b,['new','shared'])
 const input=[readFileSync(a),readFileSync(b)]
 const result=transition(a,b,out);assert.equal(result.added,1);assert.equal(result.resources,3)
 assert.deepEqual(readFileSync(a),input[0]);assert.deepEqual(readFileSync(b),input[1])
 const db=new DatabaseSync(out,{readOnly:true});assert.equal(db.prepare('select value from other').get().value,'kept');db.close()
 assert.throws(()=>transition(a,b,out));assert(existsSync(out))
})
test('rejects invalid metadata and resource hashes and cleans output',t=>{
 const dir=mkdtempSync(join(tmpdir(),'transition-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const a=join(dir,'a'),b=join(dir,'b'),out=join(dir,'out');fixture(a,['old']);fixture(b,['new'],{version:'edition-r2'})
 assert.throws(()=>transition(a,b,out));assert(!existsSync(out))
 const db=new DatabaseSync(b);db.prepare('update info set payload=?').run(JSON.stringify({version:'edition-r1',templates:{landing:'{"api":"https://other.test"}'},resources:1}));db.close()
 assert.throws(()=>transition(a,b,out));assert(!existsSync(out))
  const old=new DatabaseSync(a);old.exec("update resources set bytes=x'00'");old.close()
 const fixed=new DatabaseSync(b);fixed.prepare('update info set payload=?').run(JSON.stringify({version:'edition-r1',templates:{landing:'{"api":"https://example.test"}'},resources:1}));fixed.close()
 assert.throws(()=>transition(a,b,out));assert(!existsSync(out))
})

test('rejects non-asset paths even when the digest is valid',t=>{
  const dir=mkdtempSync(join(tmpdir(),'transition-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const a=join(dir,'a'),b=join(dir,'b'),out=join(dir,'out')
  fixture(a,['old']);fixture(b,['new'])
  const prefix='/map-assets/'+digest('old')+'-'
  for(const path of [prefix,prefix+'../script.js',prefix+'old.js?q=1','/api/map']){
    const db=new DatabaseSync(a)
    db.prepare('update resources set path=?').run(path)
    db.close()
    assert.throws(()=>transition(a,b,out),/Invalid resource/)
    assert(!existsSync(out))
  }
})

test('keeps verified encodings and rejects a mismatched compressed response',t=>{
  const dir=mkdtempSync(join(tmpdir(),'transition-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const a=join(dir,'a'),b=join(dir,'b'),out=join(dir,'out')
  fixture(a,['map']);fixture(b,['new'])
  const old=new DatabaseSync(a)
  const {path,bytes}=old.prepare('select * from resources').get()
  old.prepare('insert into compressed values (?,?,?)').run(path,brotliCompressSync(bytes),gzipSync(bytes))
  old.close()
  assert.equal(transition(a,b,out).variants,1)
  const bad=new DatabaseSync(a)
  bad.prepare('update compressed set gzip=?').run(gzipSync('bad'))
  bad.close()
  assert.throws(()=>transition(a,b,join(dir,'bad')),/encoding/)
  assert(!existsSync(join(dir,'bad')))
})
