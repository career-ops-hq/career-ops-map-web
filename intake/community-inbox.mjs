// Public NDJSON only. The coordinator supplies a verified snapshot and owns
// the eventual contribution, including checking that it is still current.
import {isProxy} from 'node:util/types'
import {domainToASCII,domainToUnicode} from 'node:url'
import {additionalEndpoints} from './board-targets.mjs'
import {domainName} from './company-keys.mjs'

const partSize=5000
const coordinates=['ats','board','region','workday_host']
const fields=[...coordinates,'name','website']
const options=['date','login','rows','existing','occupied']
const check=ok=>{if(!ok)throw TypeError('Invalid community inbox input')}

// Snapshot plain data without invoking accessors, coercions or custom iterators.
function record(input,allowed){
  check(input&&typeof input==='object'&&!isProxy(input))
  const proto=Object.getPrototypeOf(input)
  check(proto===Object.prototype||proto===null)
  const copy=Object.create(null)
  for(const key of Reflect.ownKeys(input)){
    check(allowed.includes(key))
    const entry=Object.getOwnPropertyDescriptor(input,key)
    check(entry.enumerable&&Object.hasOwn(entry,'value')&&entry.value!==undefined)
    copy[key]=entry.value
  }
  return copy
}

function* list(input){
  check(!isProxy(input)&&Array.isArray(input)&&Reflect.ownKeys(input).length===input.length+1)
  for(let i=0;i<input.length;i++){
    const entry=Object.getOwnPropertyDescriptor(input,i)
    check(entry?.enumerable&&Object.hasOwn(entry,'value'))
    yield entry.value
  }
}

function validDay(day){
  return typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&
    new Date(day+'T00:00:00Z').toJSON()?.slice(0,10)===day
}

function validLogin(login){
  return typeof login==='string'&&login.length<=39&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(login)
}

function reservations(occupied){
  const used=new Set()
  for(const id of list(occupied)){
    check(typeof id==='string'&&id.length<=53&&validDay(id.slice(0,10))&&id[10]==='-')
    const [login,number,...extra]=id.slice(11).split('.')
    check(validLogin(login)&&!extra.length&&(number===undefined||/^(?:[2-9]|[1-9]\d)$/.test(number)))
    used.add(id)
  }
  return used
}

// Match board-work's original three and nine direct readers. Use the pure
// tenant checks without loading the HTML collectors or performing any I/O.
const direct=new Map([
  ['smartrecruiters',b=>'careers.smartrecruiters.com/'+b],
  ['workable',b=>'apply.workable.com/'+b],
  ['join',b=>'join.com/companies/'+b],
  ['jazzhr',b=>b+'.applytojob.com/apply'],
  ['teamtailor',b=>b+'.teamtailor.com'],
  ['personio',(b,r)=>b+'.jobs.personio.'+(r??'de')],
  ['recruitee',b=>b+'.recruitee.com'],
  ['pinpoint',b=>b+'.pinpointhq.com'],
  ['breezy',b=>b+'.breezy.hr']
])

function identity(row,existing=false){
  const {ats,board,region,workday_host}=row
  check(typeof ats==='string'&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ats)&&
    typeof board==='string'&&/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(board))
  check(workday_host===undefined||ats==='workday'&&(workday_host==='jobs'||workday_host==='site'))
  const regional=ats==='greenhouse'||ats==='lever'
  if(region!==undefined)check(regional?region==='us'||region==='eu':
    ats==='personio'?region==='com':ats==='zoho-recruit'&&['au','ca','cn','eu','in','jp','sa'].includes(region))
  const host=direct.get(ats)
  if(!host&&!regional&&ats!=='ashby')return null
  check(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(board)&&!/^\d+$/.test(board)&&
    !/^(?:embed|wday|jobs|careers|api|www|null|undefined|none|nan|test|example|exampleco|placeholder|template|your[-_]?company)$/i.test(board))
  // The full base can include accounts outside the pilot's reader limits.
  // Keep their veto even if the current reader would not admit a new one.
  if(!existing){
    if(host)check(additionalEndpoints('https://'+host(board,region),row))
    else check(board.length<=90)
  }
  // The registry folds account case for duplicate detection. Keep the
  // verified spelling for the URL and omit the US default on the wire.
  return [ats,board.toLowerCase(),region==='us'?'':region??''].join('\n')
}

function publicName(name){
  check(typeof name==='string'&&name.length>0&&name.length<=80&&name.trim()===name&&name.isWellFormed()&&
    !/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}<>]/u.test(name))
  const visible=name.normalize('NFKC')
  check(!/@|\/\/|https?:|www\.|[\p{L}\p{N}-]+\.(?:\p{L}{2,}|xn--[a-z0-9-]+)(?![\p{L}\p{N}-])/iu.test(visible)&&
    !/\p{Nd}(?:[\s().+/\p{Pd}]*\p{Nd}){6}/u.test(visible))
}

// The approved website is already registrable. Reject URLs, subdomains and
// bare common multi-label suffixes here without deriving a different owner.
function publicWebsite(value){
  check(typeof value==='string'&&domainName(value)===value&&!value.startsWith('www.')&&
    !/\.(?:local|internal|localhost|localdomain|lan|home|invalid|onion)$/.test(value))
  if(/(^|\.)xn--/.test(value)){
    // URL parsing can leave malformed A-labels untouched.
    const unicode=domainToUnicode(value)
    check(unicode&&!/(^|\.)xn--/.test(unicode)&&domainToASCII(unicode)===value)
  }
  const parts=value.split('.')
  const compound=/^(?:ac|co|com|edu|gov|gob|net|org|ne|or|go)\.[a-z]{2}$/.test(parts.slice(-2).join('.'))
  check(parts.length===(compound?3:2)&&/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(parts.at(-1)))
}

function select(rows,existing){
  const proposals=new Map()
  for(const item of list(rows)){
    const row=record(item,fields)
    const key=identity(row)
    const {ats,board,name,website,region}=row
    publicName(name)
    if(website!==undefined)publicWebsite(website)
    if(!key)continue
    const prior=proposals.get(key)
    if(prior&&(prior.name!==name||prior.board!==board||
       website&&prior.website&&website!==prior.website))throw Error('Conflicting community board claims')
    if(!prior||website){
      const entry={ats,board,name}
      if(website)entry.website=website
      if(region&&region!=='us')entry.region=region
      proposals.set(key,entry)
    }
  }
  // Check all claims before removing known identities. Only the day's
  // proposals need an index, even when the base is much larger.
  for(const item of list(existing))proposals.delete(identity(record(item,coordinates),true))
  return [...proposals.keys()].sort().map(key=>proposals.get(key))
}

/** Paths are relative to employers/. Occupied IDs exclude the part and
 * extension. Count each received row once, including repeats and exclusions. */
export function communityInbox(input){
  const {date,login,rows,existing,occupied}=record(input,options)
  check(validDay(date)&&validLogin(login))
  const used=reservations(occupied)
  const batch=select(rows,existing)
  const files=[],added=batch.length,skipped=rows.length-added
  if(added){
    const base=date+'-'+login
    let id=base
    for(let n=2;used.has(id);n++){
      if(n>99)throw Error('No free community contribution number')
      id=base+'.'+n
    }
    const numbered=added>partSize||/-\d{3}$/.test(login)
    for(let offset=0;offset<added;offset+=partSize){
      const part=numbered?'-'+String(files.length+1).padStart(3,'0'):''
      const content=batch.slice(offset,offset+partSize).map(row=>JSON.stringify(row)).join('\n')+'\n'
      files.push({path:'inbox/'+id+part+'.ndjson',content})
    }
  }
  return {files,added,skipped}
}
