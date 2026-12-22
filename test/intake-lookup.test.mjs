import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import address from '../public/intake.js'
import {openDirectory} from '../intake/registry.mjs'
import {createLookup,validLookup,publishedSource} from '../intake/lookup.mjs'

test('validates clean ATS job links and tenant boundaries',()=>{
  const board='https://jobs.ashbyhq.com/acme'
  assert(validLookup(board,board+'/abc-123'))
  for(const job of [board+'/abc?token=x',board+'/abc#x','https://jobs.ashbyhq.com/other/abc',board+'/abc/extra','https://user@jobs.ashbyhq.com/acme/abc'])assert.equal(validLookup(board,job),false)
  assert(validLookup('https://job-boards.greenhouse.io/acme','https://job-boards.greenhouse.io/acme/jobs/123'))
  assert(validLookup('https://jobs.eu.lever.co/acme','https://jobs.eu.lever.co/acme/123-abc'))
  assert.equal(validLookup('https://example.com','https://example.com/job/1'),false)
  const short='https://apply.workable.com/j/C0DE'
  assert.equal(validLookup(short,short),true)
  assert.equal(validLookup(short),false)
  assert.equal(validLookup(short,'https://apply.workable.com/other/j/C0DE'),false)
})

test('looks up only a verified company and exact published posting',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lookup-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'catalog');const db=new DatabaseSync(catalog)
  db.exec('create table card(company,url,title,location); create index by_url on card(url); create table posting(rowid integer,ref blob)')
  const board='https://jobs.ashbyhq.com/acme',job=board+'/abc'
  db.prepare('insert into card(rowid,company,url,title) values(?,?,?,?)').run(42,'Acme',job,'Researcher')
  db.prepare('insert into posting values(?,?)').run(42,Buffer.alloc(12,1));db.close()
  const source={name:'Acme',n:1,ref:'jc_'+ '01'.repeat(12)}
  const map={digest:'a',version:'v',identify:()=>({org:'org',domain:'acme.com'}),verify:async()=>({version:'v',matches:1,countries:1,examples:[]})}
  const reader=createLookup({core:{recognize:url=>url.startsWith('https://jobs.ashbyhq.com/')?url:null},base:{catalog,manifest:{}},directory:{digest:'a',lookup:()=>source},map,receipt:x=>x})
  t.after(()=>reader.close())
  assert.equal((await reader.lookup(board,job)).jobId,42)
  assert.equal((await reader.lookup(board,board+'/missing')).jobId,undefined)
  map.verify=async()=>null
  assert.deepEqual(await reader.lookup(board,board+'/missing'),{state:'unmatched',name:'Acme',version:'v'})
  const known=await reader.lookup(board)
  assert.equal(known.state,'board')
  assert.equal(known.jobId,42)
  assert.equal(known.jobTitle,'Researcher')
  assert.equal(known.matches,undefined)
  const copy=new DatabaseSync(catalog)
  copy.prepare('insert into card(rowid,company,url,title) values(?,?,?,?)').run(58,'Acme',board+'/other','Designer')
  copy.prepare('insert into card(rowid,company,url,title) values(?,?,?,?)').run(59,'Acme',board+'/other','Marketing')
  for(const id of [58,59])copy.prepare('insert into posting values(?,?)').run(id,Buffer.alloc(12,id))
  copy.close()
  assert.equal((await reader.lookup(board,board+'/other'))?.jobId,undefined)
  const one=await reader.lookup(board,job)
  assert.equal(one.state,'posting')
  assert.equal(one.jobId,42)
  for(const key of ['org','matches','profile'])assert.equal(one[key],undefined)
  assert.equal(await reader.highlight(),null)
})

test('HTTP lookup enforces origin, shape and explicit POST',async()=>{
  const {companyRoutes}=await import('../intake/http.mjs')
  const {Readable}=await import('node:stream')
  let calls=0
  const handler=companyRoutes({lookup:async()=>{calls++;return null},highlight:async()=>null},{site:'https://map.test',client:()=> 'test'})
  async function request(method,url,body,origin='https://map.test'){
    const req=Readable.from(body?[JSON.stringify(body)]:[])
    Object.assign(req,{method,url,headers:{origin,'content-type':'application/json'},socket:{}})
    const res={headers:{},setHeader(k,v){this.headers[k]=v},writeHead(status){this.status=status},end(data){this.data=data}}
    await handler(req,res);return res
  }
  const board='https://jobs.ashbyhq.com/acme'
  assert.equal((await request('POST','/map/intake/lookup',{board},'https://else.test')).status,403)
  assert.equal((await request('POST','/map/intake/lookup',{board,job:board+'/x?token=1'})).status,400)
  assert.equal((await request('GET','/map/intake/lookup')).status,405)
  const good=await request('POST','/map/intake/lookup',{board})
  assert.equal(good.status,200);assert.deepEqual(JSON.parse(good.data),{company:null});assert.equal(calls,1)
  assert.deepEqual(JSON.parse((await request('GET','/map/intake/highlight')).data),{company:null})
})

test('linked supplement domain resolves; shared ATS hosts require an exact board',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lookup-extra-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'catalog');const db=new DatabaseSync(catalog)
  db.exec('create table card(company,url,title,location); create index by_url on card(url); create table posting(rowid integer,ref blob)')
  assert.match(db.prepare('explain query plan select rowid from card where url=?').all('x').map(x=>x.detail).join(' '),/by_url/);db.close()
  const source={url:'https://jobs.ashbyhq.com/acme',linked:true,domain:'acme.com',name:'Acme',n:21,ref:'jc_'+ '01'.repeat(12),brandKey:'board:key'}
  let boardArg
  const reader=createLookup({core:{recognize:url=>url.startsWith('https://jobs.ashbyhq.com/')?url:null},base:{catalog,manifest:{intake:{sources:[source]}}},directory:{digest:'a',lookup:(url,board)=>{boardArg=board;return null}},map:{digest:'a',identify:()=>({org:'org'}),verify:async()=>({version:'v',matches:21,countries:5,examples:[]})},receipt:x=>x})
  t.after(()=>reader.close())
  assert.equal((await reader.lookup('https://acme.com/')).matches,21)
  assert.equal(await reader.lookup('https://jobs.ashbyhq.com/other'),null)
  assert.equal(boardArg,'https://jobs.ashbyhq.com/other')
})

test('link detection preserves programming names and never includes credentials or tracking parameters',()=>{
  for(const term of ['.NET','ASP.NET','VB.NET','Node.js','React.js','C#','C++','Socket.IO','Python 3.11','3.5','Data engineer','banco santander'])
    assert.equal(address.searchLink(term),null,term)
  for(const domain of ['example.sh','example.rs'])assert.equal(address.searchLink(domain).lookup,'https://'+domain+'/')
  for(const input of ['https://username:secret@company.example/jobs','person@example.org','https://127.0.0.1',
    'https://company.local/test','https://company.lan','https://jobs.ashbyhq.com/foo/login/abc','http://company.example/reset/password',
    'https://company.example/account/person%40example.org','https://company.example/%2540','file:///jobs',
    'https://company.example:8010/', 'please check https://sample.example?query=private'])
    assert.deepEqual(address.searchLink(input),{invalid:true},input)
  assert.deepEqual(address.searchLink('https://www.example.org/en/jobs?email=mail@example.org#id'),{
    host:'www.example.org',lookup:'https://www.example.org/',board:'https://www.example.org/en/jobs'})
  assert.equal(validLookup('https://example.org/careers'),false)
  for(const [input,board,job] of [
    ['http://boards.greenhouse.io/Foo/jobs/12?email=a@b.org','https://job-boards.greenhouse.io/Foo','jobs/12'],
    ['https://job-boards.eu.greenhouse.io/embed/job_app?for=demo&token=secret','https://job-boards.eu.greenhouse.io/demo'],
    ['jobs.eu.lever.co/Space/123#fragment','https://jobs.eu.lever.co/Space','123'],
    ['https://jobs.ashbyhq.com/Space/123?utm=invalid','https://jobs.ashbyhq.com/Space','123'],
    ['https://jobs.ashbyhq.com/talent/1/application','https://jobs.ashbyhq.com/talent'],
    ['https://foo.wd3.myworkdayjobs.com/en-GB/External/job/Spain/123','https://foo.wd3.myworkdayjobs.com/External'],
    ['https://example.jobs.personio.de/job/22','https://example.jobs.personio.de','job/22'],
    ['https://example.jobs.personio.de/job/22/apply','https://example.jobs.personio.de'],
    ['https://example.breezy.hr/p/123-engineer/apply','https://example.breezy.hr'],
    ['https://example.breezy.hr/p/abc1-data_engineer','https://example.breezy.hr','p/abc1-data_engineer'],
    ['https://example.teamtailor.com/jobs/123-data_engineer','https://example.teamtailor.com','jobs/123-data_engineer'],
    ['https://apply.workable.com/space/j/ABC123/apply','https://apply.workable.com/space']
  ]){
    const link=address.searchLink(input)
    assert.equal(link?.lookup,board,input)
    assert.equal(link?.job,job?board+'/'+job:undefined)
    assert.equal(validLookup(link.lookup,link.job),true)
  }
})

test('only reciprocal domains can resolve new employers, and ambiguity cancels the match',()=>{
  const domain='company.example',url='https://'+domain+'/'
  const first={domain,key:'one',url:'https://jobs.ashbyhq.com/one'}
  const directory={lookup:()=>null}
  const store={hasSite:s=>s===first}
  assert.equal(publishedSource({directory,added:[first]},url),null)
  assert.equal(publishedSource({directory,added:[first],store},url),first)
  const other={...first,key:'two',url:'https://jobs.ashbyhq.com/two',linked:true}
  assert.equal(publishedSource({directory,added:[first,other],store},url),null)
  assert.equal(publishedSource({directory,added:[first,other],store},first.url,first.url),first)
  assert.equal(publishedSource({directory:{lookup:()=>other},added:[first],store},url),null)
})

test('a stripped Greenhouse query still reaches the exact posting, including legacy regional hosts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lookup-greenhouse-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'catalog'),db=new DatabaseSync(catalog)
  db.exec('CREATE TABLE card(company,url,title,location); CREATE INDEX by_url ON card(url); CREATE TABLE posting(ref BLOB)')
  const source={name:'Example',n:3,ref:'jc_'+'01'.repeat(12)}
  const board='https://job-boards.eu.greenhouse.io/example'
  const reader=createLookup({core:{recognize:url=>url},base:{catalog,manifest:{}},
    directory:{digest:'d',lookup:(_url,key)=>key===board?source:null},receipt:view=>view,
    map:{digest:'d',identify:()=>({org:'o',domain:'example.org'}),verify:async()=>({matches:3,version:'v'})}})
  t.after(()=>{reader.close();db.close()})
  function put(id,url){
    db.prepare('INSERT INTO card(rowid,company,url) VALUES(?,?,?)').run(id,source.name,url)
    db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)').run(id,Buffer.alloc(12,id))
  }
  put(1,'https://boards.eu.greenhouse.io/example/jobs/123?gh_jid=123')
  put(2,'https://boards.greenhouse.io/example/jobs/123?gh_jid=123')
  put(3,board+'/jobs/1234?public=true')
  put(4,board+'/jobs/123/extra')
  put(5,board+'/jobs/12?public=true')
  const result=async id=>(await reader.lookup(board,board+'/jobs/'+id))?.jobId
  assert.equal(await result(123),1)
  assert.equal(await result(12),5)
  assert.equal(await result(1234),3)
  assert.equal(await result(1),undefined)
  const embed='https://boards.eu.greenhouse.io/embed/job_app?for=example&token=71&gh_jid=71'
  put(7,embed)
  const clean=address.searchLink(embed+'&tracking=hidden#discard')
  assert.equal(clean.job,board+'/jobs/71')
  assert.equal(await result(71),7)
  for(const other of [embed.replace('71&','72&'),embed.replace('&gh_jid=71',''),embed+'&gh_jid=72',embed.replace('71&','secret&')]){
    assert.equal(address.searchLink(other)?.job,undefined)
  }
  put(8,board+'/jobs/71')
  assert.equal(await result(71),undefined)
  put(6,board+'/jobs/123')
  assert.equal(await result(123),undefined,'an ambiguous URL can offer the employer only')
  assert.match(db.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM card WHERE url>=? AND url<? LIMIT 2')
    .all('x?','x@').map(row=>row.detail).join(' '),/SEARCH .*by_url/)
})

test('only an observed tenant spelling resolves a unique case variant within the same region',t=>{
  const dir=mkdtempSync(join(tmpdir(),'lookup-case-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'sources.sqlite')
  const db=new DatabaseSync(file)
  db.exec("CREATE TABLE edition(digest,built); INSERT INTO edition VALUES('d','now');"+
    'CREATE TABLE source(url,domain,n,ref); CREATE INDEX by_url ON source(url)')
  const us='https://jobs.lever.co/',eu='https://jobs.eu.lever.co/'
  for(const name of ['mixed','Studio','Clash','clash'])
    db.prepare('INSERT INTO source VALUES(?,NULL,1,?)').run(us+name,name)
  db.close()
  const directory=openDirectory(file)
  t.after(()=>directory.close())
  const map={printedBoard:(s,url)=>s.ref==='Studio'&&url===us+'studio'||s.ref==='mixed'&&url===us+'Mixed'}
  const resolve=url=>publishedSource({directory,map},url,url)
  assert.equal(resolve(us+'Mixed')?.ref,'mixed')
  assert.equal(resolve(us+'studio')?.ref,'Studio')
  assert.equal(resolve(us+'MIXED'),null)
  assert.equal(resolve(eu+'Mixed'),null)
  assert.equal(directory.variant(us+'CLASH'),null)
  assert.equal(directory.variant('https://careers.example/Studio'),null)
})
