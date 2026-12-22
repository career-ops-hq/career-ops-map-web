import {test} from 'node:test'
import assert from 'node:assert/strict'
import {discoveryEvidence} from '../intake/discovery-evidence.mjs'

const row=(url,evidence,channel='agy')=>({channel,url,evidence})
const source=(evidence,channel='agy')=>({channel,evidence})
const candidate=(url,...sources)=>({url,sources})
const board='https://job-boards.greenhouse.io/North_A'
const list='https://directory.example/companies/List'
const repo='https://github.com/fixture-org/fixture-repo/blob/main/README.md'
const valid=row(board,list)
const one=candidate(board,source(list))

test('one pass preserves first observations and distinct citations, never agent commentary',t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected request')})
  const other='https://jobs.eu.lever.co/North_A'
  const page='https://directory.example/es/selecci%C3%B3n/'
  const input=Object.freeze([
    row('https://BOARDS.greenhouse.io/North_A/?utm_source=fixture',list+'?ref=source&utm=fixture'),
    row(other,list,'directory'),row(board,repo,'repository'),
    row(board,list,'grok'),row(board,page,'grok'),row(other,repo,'repository'),
    {...row(board,board,'directory'),description:'private annotation'},
    valid,row(board,repo,'repository'),row(board,list+'?utm_medium=fixture','grok')
  ].map(Object.freeze))
  const before=structuredClone(input)
  let passes=0
  const single={*[Symbol.iterator](){assert.equal(++passes,1);yield* input}}
  const expected={candidates:[
    candidate(board,source(list),source(repo,'repository'),source(list,'grok'),source(page,'grok'),source(board,'directory')),
    candidate(other,source(list,'directory'),source(repo,'repository'))
  ],rejected:0}
  const result=discoveryEvidence(single)
  assert.deepEqual(result,expected)
  assert.equal(passes,1)
  assert.deepEqual(input,before)
  result.candidates[0].sources.pop()
  assert.deepEqual(discoveryEvidence(input),expected)
  assert.deepEqual(discoveryEvidence(input.toReversed()).candidates[0].sources,
    [source(list,'grok'),source(repo,'repository'),source(list),source(board,'directory'),source(page,'grok')])
  assert.equal(fetch.mock.callCount(),0)
})

test('Greenhouse and ClearCompany consume one identity before removing the query',()=>{
  const gh='https://boards.eu.greenhouse.io/embed/job_board/js?for='
  const cc='https://careers-content.clearcompany.com/careers/jobs?'
  const a='https://job-boards.eu.greenhouse.io/North_A'
  const b='https://job-boards.eu.greenhouse.io/north_a'
  const c='https://careers-api.clearcompany.com/v1/site-21'
  const d='https://careers-api.clearcompany.com/v1/site-22'
  assert.deepEqual(discoveryEvidence([
    row(gh+'North_A&utm_id=fixture',gh+'North_A'),row(gh+'north_a',list),
    row(cc+'siteId=Site-21',cc+'siteId=Site-21','grok'),row(cc+'siteid=SITE-22',repo),
    row(a,repo,'repository'),row(cc+'utm_source=fixture&siteid=site-21',list),
    row('https://boards.greenhouse.io/?for=North_A',list),row(board,list)
  ]),{candidates:[
    candidate(a,source(a),source(repo,'repository')),candidate(b,source(list)),
    candidate(c,source(c,'grok'),source(list)),candidate(d,source(repo)),one
  ],rejected:0})
})

test('tenants, sites, regions and exact path spelling remain distinct in either input order',()=>{
  const wd='https://orchid.wd5.myworkdayjobs.com/'
  const oracle='https://lilac.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/'
  const pairs=[
    [wd+'en-GB/External',wd+'External'],[wd+'External_2',wd+'External_2'],
    [wd.replace('wd5','wd72')+'External',wd.replace('wd5','wd72')+'External'],
    [wd.replace('orchid','lilac')+'External',wd.replace('orchid','lilac')+'External'],
    ['https://wd5.myworkdaysite.com/en-GB/recruiting/Orchid/Jobs','https://wd5.myworkdaysite.com/recruiting/orchid/Jobs'],
    [oracle+'fr/sites/Campus_A/jobs',oracle+'en/sites/Campus_A/jobs'],
    [oracle+'en/sites/Campus-B/jobs',oracle+'en/sites/Campus-B/jobs'],
    ['https://api.eu.lever.co/v0/postings/Unit','https://jobs.eu.lever.co/Unit'],
    ['https://jobs.lever.co/Unit/','https://jobs.lever.co/Unit'],
    ['https://apply.workable.com/Unit/','https://apply.workable.com/Unit'],
    ['https://unit.applytojob.com/apply','https://unit.applytojob.com/apply'],
    ['https://work.example/careers/One','https://work.example/careers/One'],
    ['https://work.example/careers/one/','https://work.example/careers/one/']
  ]
  for(const order of [pairs,pairs.toReversed()]){
    const rows=order.map(([url],i)=>row(url,'https://references.example/boards/'+i))
    const candidates=order.map(([,url],i)=>candidate(url,source(rows[i].evidence)))
    assert.deepEqual(discoveryEvidence(rows),{candidates,rejected:0})
  }
  const aliases=[row(wd+'wday/cxs/orchid/External/jobs',repo),row(wd+'External',list)]
  assert.deepEqual(discoveryEvidence(aliases),{
    candidates:[candidate(wd+'External',source(repo),source(list))],rejected:0
  })
})

test('evidence retains the actual public page on a recognized hosting platform',()=>{
  const host='https://fixture.teamtailor.com'
  const a=host+'/pages/Teams',b=host+'/pages/Other'
  assert.deepEqual(discoveryEvidence([row(host,a),row(host,b),row(host,a+'?utm_campaign=fixture')]),{
    candidates:[candidate(host,source(a),source(b))],rejected:0
  })
})

test('ordinary account names and public identifiers are not action paths or tracking tokens',()=>{
  const siteId='a1b2c3d4'.repeat(4)
  const permalink='https://github.com/fixture-org/fixture-repo/blob/'+'0123456789'.repeat(4)+'/list.md'
  const urls=['https://jobs.lever.co/people-first','https://jobs.ashbyhq.com/Home-Lab',
    'https://jobs.ashbyhq.com/Go-Lab','https://careers-api.clearcompany.com/v1/'+siteId]
  const input=urls.map(url=>row(url,permalink,'repository'))
  input.push(row('https://careers-content.clearcompany.com/jobs?siteId='+siteId,permalink,'repository'))
  assert.deepEqual(discoveryEvidence(input),{
    candidates:urls.map(url=>candidate(url,source(permalink,'repository'))),rejected:0
  })
})

test('unsupported, uncited and malformed observations are counted individually',()=>{
  let called=0
  const trap=()=>{called++;throw Error('private data')}
  const bad=[null,undefined,[],false,'free text',{},Object.create(valid),
    {channel:'grok',url:'https://invented.example/positions'},row(board,''),row(board,null),
    row(board,undefined),row(null,list),row(board,'The employer is probably hiring'),
    row(board,list,'Grok'),row(board,list,'unknown'),row(board,list,'web'),
    row({toString:trap},list),row(board,{toString:trap}),new Proxy(valid,{get:trap,getOwnPropertyDescriptor:trap})]
  for(const field of ['channel','url','evidence'])bad.push(Object.defineProperty({...valid},field,{get:trap}))
  assert.deepEqual(discoveryEvidence([...bad,valid,...bad]),{candidates:[one],rejected:2*bad.length})
  assert.equal(called,0)
  assert.deepEqual(discoveryEvidence([]),{candidates:[],rejected:0})
})

function rejectEither(links){
  for(const value of links){
    const actual=discoveryEvidence([row(value,repo),valid,row(board,value)])
    assert.deepEqual(actual,{candidates:[one],rejected:2},value)
  }
}

test('neither field can retain sensitive parameters, ambiguous identities or redirect targets',()=>{
  const gh='https://boards.greenhouse.io/embed/job_board'
  const cc='https://careers-content.clearcompany.com/jobs'
  rejectEither([
    gh,gh+'?for=',gh+'?for=A&for=B',gh+'?for=A&for=A',gh+'?for=A%2FB',gh+'?for=..',
    gh+'?for=apply',gh+'?for=embed',gh+'?for=Unit&token=private',board+'?for=Other',
    cc,cc+'?siteId=',cc+'?siteId=One&siteid=Two',cc+'?siteid=One&siteid=Two',cc+'?siteId=owner%40host.example',
    'https://other.example/board?tenant=Unit','https://other.example/board?siteId=Unit',
    'https://other.example/board?for=Unit','https://bit.ly/fixture','https://redirect.example/Unit',
    'https://docs.example/redirect/Unit','https://example.test/out?url=https%3A%2F%2Fother.example',
    'https://go.example/fwd','https://short.example/name','https://docs.example/redirect-to/Unit',
    'https://unit.wd12.myworkdayjobs.com/wday/%63xs/other/role',
    ...['?&&','?ref=x&&source=y','?token=private','?email=user%40host.example','?next=other','?redirect=dest','?utm_source=a%40b.example',
      '#private','#/other/account','?utm_id=x#private'].map(suffix=>board+suffix)
  ])
})

test('a missing or conflicting tenant or site cannot silently become another board',()=>{
  const urls=['https://jobs.smartrecruiters.com/','https://boards-api.greenhouse.io/v1/boards',
    'https://jobs.lever.co/','https://apply.workable.com/j/123','https://unit.wd5.myworkdayjobs.com/en-GB/',
    'https://unit.wd5.myworkdayjobs.com/wday/cxs/other/External/jobs',
    'https://unit.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/A/sites/B/jobs',
    'https://unit.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/']
  assert.deepEqual(discoveryEvidence([valid,...urls.map(url=>row(url,repo))]),{
    candidates:[one],rejected:urls.length
  })
})

test('raw private, personal and application links cannot hide behind an ATS rewrite',()=>{
  const a='https://jobs.ashbyhq.com/Unit/'
  rejectEither([
    'https://jobs.lever.co/Unit/role/apply','https://boards.greenhouse.io/embed/job_app?for=Unit',
    'https://github.com/fixture-person','https://www.linkedin.com/in/fixture-person',
    'https://directory.example/people/fixture','https://unit.applytojob.com/apply/role/form',
    'https://people.example/fixture','https://directory.example/phone/555-010-1024',
    'https://apply.example/fixture','https://careers-content.clearcompany.com/jobs?siteId=555-010-1024',
    'https://directory.example/1234567890','https://directory.example/opaque/'+'a'.repeat(90),
    ...['application','applicationForm','apply','applyNow','%61pply','candidate/123','candidateLogin',
      'contacts/Unit','personal/Unit','accounts/profile','person/Unit','users/Unit','api-key/private-value',
      'member/Unit','invite/abc','login.html','auth/session','internal/list','redirect/to','resumes/Unit',
      'unit@host.example','name%40host.example','name%2540host.example','unit%EF%BC%A0host.example'
    ].map(path=>a+path)
  ])
})

test('malformed authorities, local hosts, dot segments and hidden characters are never repaired',()=>{
  const a='https://directory.example/'
  rejectEither([
    'file:///tmp/fixture','javascript:alert(1)','mailto:unit@example.test','//host.example/jobs',
    'http://host.example/jobs','https:///host.example/jobs','https://@host.example/',
    'https://user@host.example/','https://host.example:443/','https://host.example:8080/',
    'https://host.example./','https://[::1]/','https://127.0.0.1/','https://127.1/','https://0x7f000001/',
    'https://2130706433/','https://192.0.2.1/','https://localhost/','https://host.local/',
    'https://internal.example/jobs','https://host.home.arpa/jobs','https://intranet.example/',
    ' '+board,board+' ','https://host.exa\nmple/jobs',a+'x'.repeat(4096),
    ...['//abc','jobs\\other','x/../y','a/./b','%2e%2e/abc','%252e%252e/abc','a%2fb','b%5cjobs','%23',
      '%','%00','%0a','%C2%85','%E2%80%AE','a\u200Db','\ud800','a;id=1','x\ty'].map(path=>a+path)
  ])
})

test('raw and encoded controls cannot vanish into a board rewrite or survive in a citation',()=>{
  const codes=[...Array.from({length:32},(_,i)=>i),...Array.from({length:33},(_,i)=>127+i),
    0x00ad,0x200b,0x200c,0x200d,0x200e,0x200f,0x2028,0x2029,0x202a,0x202b,0x202c,0x202d,
    0x202e,0x2066,0x2067,0x2068,0x2069,0xfeff]
  const rows=[]
  for(const code of codes){
    const raw=String.fromCodePoint(code),escaped=encodeURIComponent(raw)
    for(const text of [raw,escaped,encodeURIComponent(escaped)]){
      rows.push(row(board+'/x'+text+'xx',list),row(board,list+'/x'+text+'xx','grok'))
    }
  }
  assert.deepEqual(discoveryEvidence([...rows,valid]),{candidates:[one],rejected:498})
})

test('a full mixed batch accounts for citations, exact replays and rejected rows independently',()=>{
  const rows=[],wanted=[]
  for(let i=0;i<100;i++){
    const unit='unit-'+i
    const wd='https://'+unit+'.wd5.myworkdayjobs.com/'
    const oc='https://'+unit+'.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/'
    const pairs=[
      ['https://boards.greenhouse.io/'+unit,'https://job-boards.greenhouse.io/'+unit],
      ['https://boards.eu.greenhouse.io/embed/job_board?for='+unit,'https://job-boards.eu.greenhouse.io/'+unit],
      ['https://jobs.lever.co/'+unit+'/','https://jobs.lever.co/'+unit],
      ['https://jobs.eu.lever.co/'+unit+'/','https://jobs.eu.lever.co/'+unit],
      [wd+'en-GB/External',wd+'External'],[wd+'es-ES/Regional',wd+'Regional'],
      [wd.replace('.wd5.','.wd12.')+'fr-FR/External',wd.replace('.wd5.','.wd12.')+'External'],
      [oc+'fr/sites/Campus_A/jobs',oc+'en/sites/Campus_A/jobs'],
      [oc+'de/sites/Campus_B/jobs',oc+'en/sites/Campus_B/jobs'],
      ['https://careers-content.clearcompany.com/jobs?siteId='+unit,'https://careers-api.clearcompany.com/v1/'+unit]
    ]
    for(const [raw,url] of pairs){
      const channel=i%2?'directory':'repository',page=i%2?list:repo
      rows.push(row(raw,list),row(url,repo,'grok'),row(raw,page,channel),
        row(url,list+'?utm_source=replay'),row(raw,undefined,'grok'))
      wanted.push(candidate(url,source(list),source(repo,'grok'),source(page,channel)))
    }
  }
  const {candidates,rejected}=discoveryEvidence(rows.values())
  assert.deepEqual(candidates,wanted)
  const citations=candidates.reduce((n,board)=>n+board.sources.length,0)
  assert.deepEqual([rows.length,candidates.length,citations,rows.length-citations-rejected,rejected],
    [5000,1000,3000,1000,1000])
  const replay=candidates.flatMap(({url,sources})=>sources.map(s=>({url,...s})))
  assert.deepEqual(discoveryEvidence(replay),{candidates:wanted,rejected:0})
})

test('the bound includes replays and rejections, and iterator failure never discloses a partial batch',()=>{
  const input=Array.from({length:5000},(_,i)=>row(board,'https://directory.example/p/'+i))
  const result=discoveryEvidence(input)
  assert.equal(result.rejected,0)
  assert.deepEqual(result.candidates,[candidate(board,...input.map(r=>source(r.evidence)))])
  const fail=rows=>assert.throws(()=>discoveryEvidence(rows),error=>{
    assert.equal(error.name,'TypeError')
    assert.equal(error.message,'Invalid discovery evidence input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    return true
  })
  for(const invalid of [null,undefined,1,'',{},Array(5001).fill(valid),Array(5001).fill(null)])fail(invalid)
  fail((function*(){yield valid;throw Error('private diagnostic '+repo)})())
  let visits=0,closed=false
  fail((function*(){try{while(true){visits++;yield valid}}finally{closed=true}})())
  assert.equal(visits,5001)
  assert.equal(closed,true)
})
