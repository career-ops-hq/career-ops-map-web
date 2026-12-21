import {test} from 'node:test'
import assert from 'node:assert/strict'
import {brotliCompressSync,constants} from 'node:zlib'
import {digest} from '../artifacts.mjs'
import {packFiles,restoreFiles} from '../community-delta.mjs'

const wire=value=>JSON.parse(JSON.stringify(value))
const pathFor=(name,bytes)=>'/map-assets/'+digest(bytes)+'-'+name
const file=(name,bytes)=>[pathFor(name,bytes),Buffer.from(bytes).toString('base64')]
function add(base,name,bytes){
  const path=pathFor(name,bytes)
  base.set(path,Buffer.from(bytes))
  return path
}

test('preserves exact bytes, file order and literals with only named reads on a replica',()=>{
  const base=new Map()
  const row='{"name":"Zoë 東京 🗺","value":"\\u003c","n":1,"n":2}'
  const before='[\r\n'+Array(80).fill(row).join(',\n')+'\r\n]\n'
  const after=before.replace('Zoë','Zoè').replace('},\n','}, {"new":true},\n').replace(']\n','] ')
  const ref=add(base,'entities.json',before)
  const other=add(base,'entities.json','["'+'z'.repeat(500)+'"]')
  const counts=add(base,'role-counts.json',before)
  add(base,'company.json',before)
  add(base,'market.json',before)
  add(base,'logo.webp',before)
  add(base,'sound.webm',before)
  const files=[
    file('logo.png',Buffer.from([0,255,1,2])),file('entities.json',after),
    file('company.json',after),file('role-counts.json',after),file('openings.js','x()'),
    file('logo.webp',Buffer.alloc(500)),file('entities.json','[]'),file('places.json','[1]'),
    file('entities.json','["'+'x'.repeat(300)+'"]')
  ]
  const original=wire(files)
  const reads=[]
  const packed=wire(packFiles(files,{keys:()=>base.keys(),has:p=>base.has(p),get(p){
    reads.push(p)
    return base.get(p)
  }}))
  assert.deepEqual(files,original)
  assert.deepEqual(reads.sort(),[ref,other,counts].sort())
  assert.equal(packed[1][1][0],ref)
  assert.equal(packed[3][1][0],counts)
  for(const i of [0,2,4,5,6,7,8])assert.deepEqual(packed[i],files[i])
  const fetched=[]
  const replica={keys(){assert.fail('Catalog enumeration')},has:p=>base.has(p),get(p){
    fetched.push(p)
    return base.get(p)
  }}
  assert.deepEqual(restoreFiles(packed,replica),files)
  assert.deepEqual(fetched,[ref,counts])
  assert.deepEqual(restoreFiles(packFiles([],base),replica),[])
  const literals=[files[2],files[4],files[5]]
  assert.deepEqual(packFiles(literals,replica),literals)
  assert.deepEqual(packFiles(files,new Map()),files)
})

test('recovers shifted, deleted and reordered records across byte alignments',()=>{
  const base=new Map()
  const records=Array.from({length:130},(_,i)=>({id:i,name:'Cité '+i+' 海',total:i%7}))
  add(base,'places.json',JSON.stringify(records))
  const files=Array.from({length:64},(_,i)=>file('places.json',JSON.stringify([
    'x'.repeat(i),...records.slice(80),...records.slice(0,70)
  ])))
  const packed=wire(packFiles(files,base))
  assert.ok(packed.every(([,value])=>Array.isArray(value)))
  assert.deepEqual(restoreFiles(packed,base),files)
})

test('rejects unauthorized sources before touching their contents',()=>{
  const content='["'+'a'.repeat(150)+'"]'
  const ref=pathFor('entities.json',content)
  const target=pathFor('entities.json',content+' ')
  const denied={keys(){assert.fail()},has(){return true},get(){assert.fail('Unauthorized read')}}
  const patch=path=>[path,content.length,[[0,content.length]]]
  for(const path of ['/private.json',ref+'?a',ref.replace('entities','../entities'),ref.replace('entities','%2e'),
    ref.replace('entities','role-counts'),ref.replace('entities','company'),ref.replace('.json','.png'),
    ref.replace('/map-assets/','/other/'),null,[ref]]){
    assert.throws(()=>restoreFiles([[target,patch(path)]],denied),/Invalid community/)
  }
  for(const name of ['company.json','logo.webp','openings.js']){
    const path=pathFor(name,content)
    assert.throws(()=>restoreFiles([[path,patch(path)]],denied),/Invalid community/)
  }
  assert.throws(()=>restoreFiles([[target,patch(ref)]],new Map()),/Invalid community/)
  assert.throws(()=>restoreFiles([[target,patch(ref)]],{has:()=>true,get:()=>undefined}),/Invalid community/)
})

test('rejects malformed entries, invalid ranges, wrong records and altered literals',()=>{
  const base=new Map()
  const text=JSON.stringify(Array.from({length:50},(_,i)=>'item '+i))
  const ref=add(base,'entities.json',text)
  const [path,raw]=file('entities.json',text+' ')
  const n=text.length
  const value=[ref,n+1,[[0,n],'IA==']]
  assert.deepEqual(restoreFiles([[path,value]],base),[[path,raw]])
  const invalid=entries=>assert.throws(()=>restoreFiles(entries,base),/Invalid community/)
  for(const input of [null,{},'bad',[null],[[path]],[[path,raw,0]],[[1,raw]],[['/private.json',raw]],
    [[path,raw],[path,raw]],Array(25001)])invalid(input)
  for(const changed of [null,{},[],[ref,n+1],value.concat(1),[ref,n+1,[]],[ref,n+1,null],
    [ref,n+1,[raw]],[ref,n+1,Array(4097).fill([0,24])],[ref,n,[[0,n]]],[ref,n+2,value[2]],
    [ref,n+1,[[0,n],'KA==']],[ref,n+1,[[0,n],'IB==']],[ref,n+1,[[0,n],'IA==','']],
    [ref,n+1,[[1,n-1],'XSA=']],raw+'\n',raw.slice(4),raw.replace(/^./,'*')])invalid([[path,changed]])
  for(const range of [null,{},[0],[0,n,0],[0,0],[0,-1],[-1,n],[1,n],[0,n+1],[0.5,n],
    [0,n+0.5],[0,'1'],['0',n],[0,Number.MAX_SAFE_INTEGER+1],[Infinity,1]])
    invalid([[path,[ref,n+1,[range,'IA==']]]])
  const changed=Buffer.from(text)
  changed[30]^=1
  invalid([[path,[ref,n+1,[[0,28],[29,n-29],'XSA=']]]])
  assert.throws(()=>restoreFiles([[path,value]],new Map([[ref,changed]])),/Invalid community/)
  assert.throws(()=>packFiles([[path,'Zh==']],base),/Invalid community/)
  for(const raw of ['Zh==','Zg=','Zg==    ','Zg==Zg==','Zg-_'])
    invalid([[pathFor('logo.png','f'),raw]])
})

test('applies the 64 MiB limit across both literal and copied bytes before the next allocation',()=>{
  const limit=64*1024*1024
  const base=new Map()
  const bytes='["'+'a'.repeat(512)+'"]'
  const ref=add(base,'entities.json',bytes)
  const first=file('logo.png','x')
  const second=[pathFor('entities.json',bytes+' '),[ref,bytes.length+1,[[0,bytes.length],'IA==']]]
  const last=size=>[pathFor('entities.json','[]'),[ref,size,[[0,size]]]]
  let reads=0
  const reader={has:p=>base.has(p),get(p){reads++;return base.get(p)}}
  for(const size of [-1,0,1.5,'12',NaN,limit+1,Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>restoreFiles([last(size)],reader),/Invalid community/)
  assert.equal(reads,0)
  assert.throws(()=>restoreFiles([first,second,last(limit-bytes.length-1)],reader),/Invalid community/)
  assert.equal(reads,1)
})

test('reduces sparse changes to 70 of 645 suggestion shards and 96 role-count files after Brotli',t=>{
  const base=new Map(),files=[]
  const code=n=>(Math.imul(n+1,2654435761)>>>0).toString(36)
  for(let group=0;group<645;group++){
    const rows=Array.from({length:group<70?950:160},(_,i)=>{
      const id=group*1000+i
      return {type:'city',name:'Town '+code(id),value:String(id),cc:'XX',region:code(group),n:id%217}
    })
    add(base,'entities.json',JSON.stringify(rows))
    if(group>=70)continue
    rows[group].n++
    rows.splice(485,0,{type:'company',name:'Employer '+code(group),n:3})
    rows[800].n+=2
    files.push(file('entities.json',JSON.stringify(rows)))
  }
  for(let group=0;group<96;group++){
    const records={}
    for(let i=0;i<350;i++){
      const id=group*1000+i
      records['XX:'+id]={1:id%200,15:id%60,82:i%91,109:id%29}
    }
    const counts=version=>JSON.stringify({version,stamp:digest(version),records})
    add(base,'role-counts.json',counts('closed'))
    records['XX:'+(group*1000+120)][1]++
    files.push(file('role-counts.json',counts('supplement')))
  }
  const packed=packFiles(files,base)
  const before=JSON.stringify(files),after=JSON.stringify(packed)
  assert.deepEqual(restoreFiles(JSON.parse(after),base),files)
  const brotli=text=>brotliCompressSync(text,{params:{[constants.BROTLI_PARAM_QUALITY]:5}}).length
  const oldSize=brotli(before),newSize=brotli(after)
  t.diagnostic('Synthetic ui.files bytes, JSON '+before.length+' -> '+after.length+
    ', Brotli q5 '+oldSize+' -> '+newSize)
  assert.ok(after.length<before.length/10)
  assert.ok(newSize<oldSize/5)
})
