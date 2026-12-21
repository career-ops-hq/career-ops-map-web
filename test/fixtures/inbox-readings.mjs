import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'
import {readings} from './board-readings.mjs'

const check=ok=>{if(!ok)throw Error()}
const systems=['greenhouse','jazzhr','join','workable','personio','breezy']
const reserved=/^(embed|wday|jobs|careers|api|www|null|undefined|none|nan|test|example|exampleco|[0-9]+)$/
const widget='https://apply.workable.com/api/v1/widget/accounts/'
const graphql='https://join.com/candidate-api/graphql'

// Only the pinned reader's first page is needed for a one-posting board.
// Match its entire request, including the account behind the shared URL.
const query=`query PublicJobsList($input: PublicJobsQueryInput!) {
  publicJobs(input: $input) {
    items {
      id
      title
      createdAt
      descriptionHtml
      language {
        iso6391
      }
      workplaceType
      remoteType
      remoteRegion {
        name
      }
      city {
        cityName
        countryName
      }
      country {
        name
      }
    }
    pageInfo {
      pageCount
    }
  }
}`
const postBody=companyId=>JSON.stringify({
  operationName:'PublicJobsList',query,
  variables:{input:{companyId,paginationPage:{page:1,pageSize:100},filters:{}}}
})

// Only known synthetic constants reach the older fixture. In particular,
// never let it interpolate a caller's address into its error messages.
const template=(fixture,suffix='')=>fixture.respond(fixture.board+suffix).body.toString()
const personio=template(readings.personio,'/')
const jazzhr=template(readings.jazzhr)
const joinPage=template(readings.join)
const joinJobs=readings.join.respond(graphql,{method:'POST',body:postBody(4242)}).body.toString()
const workable=readings.workable.respond(widget+'example-tenant?details=true').body.toString()
const breezy=template(readings.breezy,'/json')

function data(object,allowed){
  check(object&&typeof object==='object'&&!isProxy(object)&&!Array.isArray(object))
  const proto=Object.getPrototypeOf(object)
  check(proto===null||proto===Object.prototype)
  const values=Object.create(null)
  for(const key of Reflect.ownKeys(object)){
    const field=Object.getOwnPropertyDescriptor(object,key)
    check(allowed.includes(key)&&field.enumerable&&Object.hasOwn(field,'value'))
    values[key]=field.value
  }
  return values
}

function request(init={}){
  const {method='GET',body,headers={},timeoutMs}=data(init,['method','body','headers','timeoutMs'])
  check(timeoutMs===undefined||Number.isSafeInteger(timeoutMs)&&timeoutMs>0)
  check(method==='GET'?body===undefined:method==='POST'&&typeof body==='string')
  const fields=data(headers,['user-agent','accept','content-type'])
  for(const value of Object.values(fields))check(typeof value==='string'&&!/[\r\n\0]/.test(value))
  if(fields['content-type']!==undefined)check(method==='POST'&&fields['content-type']==='application/json')
  return {method,body}
}

function reply(value,type='application/json'){
  const text=typeof value==='string'?value:JSON.stringify(value)
  // Give each tenant a fresh backing store, including very short replies.
  const body=Buffer.from(new TextEncoder().encode(text).buffer)
  return {status:200,headers:{'content-type':type},body}
}

// Canonical keys fold ASCII case. A path-based account can retain its
// original spelling, but the origin, route and query must match exactly.
function account(url,prefix,board,suffix=''){
  const token=url.slice(prefix.length,prefix.length+board.length)
  check(/^[A-Za-z0-9._-]+$/.test(token)&&token.toLowerCase()===board&&url===prefix+token+suffix)
  return token
}

function answer({key,url,init,serial}){
  check(Number.isInteger(serial)&&serial>=1&&serial<=200)
  check(typeof key==='string'&&typeof url==='string')
  const parts=key.split('\n'),[kind,ats,region,board]=parts
  check(parts.length===4&&kind==='board'&&systems.includes(ats))
  check(ats==='greenhouse'?region==='us'||region==='eu':region==='')
  check(/^[a-z0-9][a-z0-9._-]{0,62}[a-z0-9]$/.test(board)&&!board.includes('..')&&!reserved.test(board))
  if(ats==='workable')check(!board.includes('.'))
  if(['breezy','personio','jazzhr'].includes(ats))check(board.length<=63&&!/[._]/.test(board))
  const {method,body}=request(init)
  const origin={
    greenhouse:'https://boards-api.greenhouse.io',join:'https://join.com',workable:'https://apply.workable.com',
    jazzhr:'https://'+board+'.applytojob.com',personio:'https://'+board+'.jobs.personio.de',
    breezy:'https://'+board+'.breezy.hr'
  }[ats]
  if(method==='GET'&&url===origin+'/robots.txt')return reply('User-agent: *\nAllow: /\n','text/plain')
  const name='Example Observatory '+serial,title='Software Engineer '+serial
  if(ats==='join'){
    // Bind the page and POST even if two callers reuse a serial.
    const companyId=createHash('sha256').update(key).digest().readUIntBE(0,5)*256+serial
    if(method==='GET'){
      account(url,origin+'/companies/',board)
      return reply(joinPage.replace('"id":4242','"id":'+companyId).replace(readings.join.name,name),'text/html')
    }
    check(url===graphql&&body===postBody(companyId))
    const result=JSON.parse(joinJobs)
    Object.assign(result.data.publicJobs.items[0],{id:9000+serial,title})
    return reply(result)
  }
  check(method==='GET')
  if(ats==='greenhouse'){
    const slug=account(url,origin+'/v1/boards/',board,'/jobs?content=true')
    const host=region==='eu'?'job-boards.eu.greenhouse.io':'job-boards.greenhouse.io'
    const id=7100000+serial
    return reply({jobs:[{id,title,absolute_url:'https://'+host+'/'+slug+'/jobs/'+id,
      location:{name:'Madrid, Spain'},first_published:'2026-11-01T10:00:00Z',content:'Software engineering'}]})
  }
  if(ats==='workable'){
    const slug=account(url,widget,board,'?details=true')
    const result=JSON.parse(workable),shortcode='ABC'+(100+serial)
    result.name=name
    Object.assign(result.jobs[0],{shortcode,title,url:origin+'/'+slug+'/j/'+shortcode+'/'})
    return reply(result)
  }
  if(ats==='breezy'){
    check(url===origin+'/json')
    const result=JSON.parse(breezy),id='a1b2c3d4e'+(100+serial)
    const friendly_id=id+'-software-engineer'
    Object.assign(result[0],{id,friendly_id,name:title,url:origin+'/p/'+friendly_id,company:{name,friendly_id:board}})
    return reply(result)
  }
  if(ats==='personio'){
    check(url===origin+'/')
    return reply(personio.replaceAll(/\b101\b/g,String(1000+serial))
      .replace(readings.personio.name,name).replaceAll('Software Engineer',title),'text/html')
  }
  check(ats==='jazzhr'&&url===origin+'/apply')
  return reply(jazzhr.replace('AbCdE00001','AbCdE'+String(serial).padStart(5,'0'))
    .replace(readings.jazzhr.name,name).replace('Software Engineer',title),'text/html')
}

export function inboxReply(input){
  try{
    return answer(data(input,['key','url','init','serial']))
  }catch{
    const error=TypeError('Unexpected inbox request')
    error.stack=error.toString()
    throw error
  }
}
