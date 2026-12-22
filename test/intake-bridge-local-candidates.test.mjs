import {test} from 'node:test'
import assert from 'node:assert/strict'
import {localCandidates} from '../intake/bridge/local-candidates.mjs'

const url='https://job-boards.greenhouse.io/LindenHarbor'
const site='https://www.lindenharbor.co.uk'
const evidence=site+'/careers'
const first={url,evidence}
const second={url:'https://jobs.eu.lever.co/NorthCove',evidence:'https://northcove.studio/team'}
const line=JSON.stringify(first)
const encode=rows=>rows.map(row=>JSON.stringify(row)).join('\n')

function invalid(text){
  assert.throws(()=>localCandidates(text),error=>{
    assert.equal(error.name,'TypeError')
    assert.equal(error.message,'Invalid local candidates')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('ordinary JSON spelling, both field orders, LF and CRLF, and an optional final newline',t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected request')})
  const reverse=JSON.stringify({evidence:second.evidence,url:second.url})
  const escaped=line.replace('"url"','"\\u0075rl"').replace('https://','https:\\/\\/')
  for(const newline of ['\n','\r\n'])for(const end of ['',newline]){
    const text=' \t'+escaped+' '+newline+reverse+end
    assert.deepEqual(localCandidates(text),[first,second])
  }
  assert.deepEqual(localCandidates(''),[])
  assert.equal(fetch.mock.callCount(),0)
})

test('keep first arrival per exact board without folding account case, region or citation',()=>{
  const lower={url:url.toLowerCase(),evidence:site+'/es/selecci%C3%B3n/'}
  const europe={url:url.replace('boards.','boards.eu.'),evidence:site+'/'}
  const later={url,evidence:site+'/about'}
  const text=encode([first,second,lower,later,europe,first])
  const result=localCandidates(text)
  assert.deepEqual(result,[first,second,lower,europe])
  result[0].evidence='changed'
  assert.deepEqual(localCandidates(text),[first,second,lower,europe])
  assert.deepEqual(localCandidates(encode([later,first])),[later])
})

test('keep canonical pilot boards, the fixed JazzHR /apply route and compound sites',()=>{
  const rows=[
    'https://job-boards.eu.greenhouse.io/FirValley',
    'https://jobs.lever.co/FirValley',
    'https://jobs.ashbyhq.com/FirValley',
    'https://careers.smartrecruiters.com/FirValley',
    'https://apply.workable.com/FirValley',
    'https://join.com/companies/firvalley',
    'https://firvalley.breezy.hr',
    'https://firvalley.applytojob.com/apply',
    'https://firvalley.teamtailor.com',
    'https://firvalley.recruitee.com',
    'https://firvalley.pinpointhq.com',
    'https://firvalley.jobs.personio.de',
    'https://firvalley.wd5.myworkdayjobs.com/Jobs'
  ].map(url=>({url,evidence:'https://careers.firvalley.org/our-team'}))
  assert.deepEqual(localCandidates(encode(rows)),rows)
})

test('count all original UTF-8 bytes and physical rows before merging or removing the final newline',()=>{
  const max=256*1024
  const exact=line.padEnd(max-2)+'\r\n'
  assert.equal(Buffer.byteLength(exact),max)
  assert.deepEqual(localCandidates(exact),[first])
  invalid(' '+exact)
  invalid(line.padEnd(max)+'\n')
  const multibyte=line.replace('careers','é'.repeat(max/2))
  assert(multibyte.length<max&&Buffer.byteLength(multibyte)>max)
  invalid(multibyte)
  const rows=Array.from({length:100},(_,i)=>({url:url+i,evidence}))
  assert.deepEqual(localCandidates(encode(rows)+'\n'),rows)
  invalid(encode([...rows,first]))
  assert.deepEqual(localCandidates((line+'\r\n').repeat(100)),[first])
  invalid((line+'\r\n').repeat(101))
})

test('never trim away blank records, bare CR, invalid Unicode or a truncated last row',()=>{
  for(const text of ['\n','\r\n',' ','\t','\uFEFF'+line,'\n'+line,line+'\n\n',line+'\n ',
    line+'\r',line+'\r\r\n',line.replace('{','{\r'),line+'\r'+line,line+'\n\n'+line,
    line+'\r\n\t\r\n'+line,line+'\u2028'+line,line+line,line+'\n{"url":"private-marker"',
    line.replace('careers','\uD800'),line.replace('careers','\\udfff')])invalid(text)
})

test('duplicate names cannot hide an earlier value, including escaped and nested names',()=>{
  const tail=line.slice(1)
  for(const prefix of ['"url":"private-marker"','"evidence":false','"\\u0075rl":null',
    '"evid\\u0065nce":17','"url":[]','"url":{"url":"hidden"}','"channel":"directory"',
    '"__proto__":{}','"extra":null','"url":'+JSON.stringify(url)]){
    invalid('{'+prefix+','+tail)
  }
  invalid(line.slice(0,-1)+',"evi\\u0064ence":'+JSON.stringify(evidence)+'}')
  for(const value of [null,1,false,'private-marker',[],[first],{},{url},{evidence},
    {URL:url,evidence},{...first,url:[url]},{...first,evidence:{}},{...first,evidence:null}])
    invalid(JSON.stringify(value))
})

test('reject nonstrings without coercion or inspecting their properties',()=>{
  let calls=0
  const trap=()=>{calls++;throw Error('private-marker')}
  for(const text of [null,undefined,1,false,Symbol(),Buffer.from(line),new String(line),
    {toString:trap},new Proxy({},{get:trap,getPrototypeOf:trap})])invalid(text)
  assert.equal(calls,0)
})

test('reject any normalization, job detail, application or unrecognized board',()=>{
  for(const value of [url+'/',url+'/jobs/123',url+'?ref=source',url+'#',url+'/apply',
    url.replace('job-boards','boards'),url.replace('job-boards','JOB-BOARDS'),url.replace('https','http'),
    url.replace('/Linden',':443/Linden'),site+'/careers','https://jobs.lever.co/',
    'https://boards.greenhouse.io/embed/job_board?for=LindenHarbor',
    'https://apply.workable.com/j/ABC','https://jobs.lever.co/LindenHarbor/role/apply',
    'https://lindenharbor.applytojob.com/apply/abc/Role',
    'https://lindenharbor.breezy.hr/'])invalid(encode([{url:value,evidence}]))
})

test('require an unchanged employer citation, not a portal, directory, private site or form',()=>{
  for(const value of [url,url+'/jobs/123','https://jobs.lever.co/AnotherFirm',
    'https://greenhouse.io/about','https://otherfirm.teamtailor.com/',
    'https://github.com/northcove/boards','https://www.linkedin.com/company/northcove',
    'https://forms.gle/submit','https://forms.firvalley.org/careers','https://firvalley.typeform.com/to/post',
    site,site+'/#',site+'/?',site+'/careers?utm_source=public',site+'/careers#jobs',
    site+'/a/../careers',site+'//careers',site+'/forms/apply',site+'/form',site+'/applications',
    site+'/apply',site+'/%61pply',site+'/job-application',site+'/auth',site+'/users/me',
    site+'/private',site+'/person/profile',site+'/name%40firm.co',site+'/1234567890',
    site+'/receipts/ab',site+'/ticket',site+'/'+'r'.repeat(32),site+'/%E2%80%AE',
    site+'/selección',site+':443/careers',site.replace('www','WWW')+'/careers',
    'https://@firvalley.org/','https://name:private-marker@firvalley.org/','http://firvalley.org/',
    'https://localhost/','https://127.0.0.1/','https://[::1]/','https://2130706433/',
    'https://company.local/','https://company.internal/','https://company.ts.net/'])
    invalid(encode([{url,evidence:value}]))
})

test('reject synthetic accounts, hosts and decoded paths in either field',()=>{
  for(const slug of ['test','testing3','Demo','sandbox','staging-west','ExampleCo','placeholder','dummy']){
    invalid(encode([{url:'https://jobs.lever.co/'+slug,evidence}]))
    invalid(encode([{url:'https://'+slug.toLowerCase()+'.breezy.hr',evidence}]))
    invalid(encode([{url,evidence:site+'/'+slug}]))
  }
  for(const value of ['https://north.example/','https://north.test/','https://example.org/careers',
    'https://www.example.net/','https://staging.firvalley.org/','https://example.com/',site+'/%74est'])
    invalid(encode([{url,evidence:value}]))
})

test('a provider parent, sibling, or bare public suffix is not independent employer evidence',()=>{
  const adp='https://myjobs.adp.com/LindenHarbor/cx/job-listing'
  for(const [board,citation] of [
    ['https://lindenharbor.homerun.co','https://homerun.co/team'],
    [adp,'https://www.adp.com/people-team'],[adp,'https://myjobs.adp.com/about'],
    [url,'https://co.uk/openings'],[url,'https://hr.corp/careers'],
    [url,'https://1234567890.lindenharbor.co.uk/']
  ])invalid(encode([{url:board,evidence:citation}]))
  const valid={url:adp,evidence:'https://careers.lindenharbor.com.au/jobs'}
  assert.deepEqual(localCandidates(encode([valid])),[valid])
})

test('reject placeholder tenants without discarding ordinary names with digits or similar prefixes',()=>{
  for(const account of ['TestCompany','DemoCorp','SampleTenant','exampleBoard','Acme','Ejemplo',
    'unknown','undefined','null','1234']){
    invalid(encode([{url:'https://jobs.lever.co/'+account,evidence}]))
    invalid(encode([{url:'https://'+account.toLowerCase()+'.breezy.hr',evidence}]))
  }
  for(const account of ['Testament','NorthTest','100Percent','Demopolis']){
    const row={url:'https://jobs.lever.co/'+account,evidence}
    assert.deepEqual(localCandidates(encode([row])),[row])
  }
})

test('distinguish a shared host prefix from a reserved subdomain account',()=>{
  for(const board of ['https://jobs.breezy.hr','https://careers.teamtailor.com',
    'https://jobs.applytojob.com/apply','https://jobs.lever.co/jobs','https://join.com/companies/www'])
    invalid(encode([{url:board,evidence}]))
  assert.deepEqual(localCandidates(encode([first,second])),[first,second])
})

test('a later invalid duplicate or normalized alias rejects the entire file',()=>{
  for(const bad of [{url,evidence:evidence+'?ref=old'},{url:url+'/',evidence},
    {url,evidence:site+'/login'},{...second,evidence:site+'/sandbox'},{...first,notes:'private-marker'}]){
    invalid(encode([first,second,first,bad]))
    invalid(encode([bad,second,first]))
  }
})
