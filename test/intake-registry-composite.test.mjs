import {after,beforeEach,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {prepareRegistryBatch} from '../intake/registry-batch.mjs'
import {openRegistryLedger,registryDeliveryDigest as digest} from '../intake/registry-ledger.mjs'

// Keep Map's proposal checks, joint review and ledger intact. Only the six
// external registry modules resolve to the synthetic adapter below.
const registryRoot=fileURLToPath(new URL('../.qa/composite-fixture/',import.meta.url))
const paths=new Set([
  'intake/address.mjs','catalog/read-list.mjs','catalog/registry-seed/candidates.mjs',
  'catalog/registry-seed/identity.mjs',
  'catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs',
  'catalog/registry-seed/vendor/career-ops/seeds/employers-inbox.mjs'
].map(path=>pathToFileURL(join(registryRoot,path)).href))
const parents=new Set(['registry-review','board-proposals'].map(name=>new URL('../intake/'+name+'.mjs',import.meta.url).href))
const hooks=registerHooks({resolve(name,context,next){
  if(parents.has(context.parentURL)&&paths.has(name))return {url:import.meta.url,shortCircuit:true}
  return next(name,context)
}})
after(()=>hooks.deregister())

// Derive the coordinates from the CSV URL alone, independently of the
// claimed key. Keep site spelling for reconstruction, fold case for keys.
function coordinates(url){
  const oracle=/^https:\/\/([a-z0-9-]+\.fa\.ocs\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/en\/sites\/([\w-]+)\/jobs$/.exec(url)
  if(oracle)return {ats:'oraclecloud',board:oracle.slice(1).join('/')}
  const workday=/^https:\/\/([a-z0-9-]+)\.(wd\d{1,3})\.myworkdayjobs\.com\/([\w-]+)$/.exec(url)
  if(workday)return {ats:'workday',board:workday.slice(1).join('/')}
  throw Error('Unexpected synthetic board')
}
export const loadAggregatorDomains=()=>new Set()
export const identityOf=({ats,board})=>ats+':'+board.toLowerCase()
export function readAddress(url){
  const coords=coordinates(url)
  return {ok:true,url,coords,identity:identityOf(coords)}
}
let fixture
beforeEach(()=>{fixture={groups:[],recase:null}})
export function importCandidates(csv){
  const lines=csv.split('\n')
  assert.ok(lines.shift()==='url'&&lines.pop()==='')
  const candidates=lines.map(line=>coordinates(JSON.parse(line))).reverse()
  if(candidates.length>1){
    fixture.groups.push(candidates.length)
    for(const row of candidates)if(row.ats===fixture.recase)row.board=row.board.toLowerCase()
  }
  return {candidates,rejected:[]}
}
export function inboxCareersUrl({ats,board}){
  if(ats==='oraclecloud'){
    const [host,site]=board.split('/')
    return 'https://'+host+'/hcmUI/CandidateExperience/en/sites/'+site+'/jobs'
  }
  const [tenant,instance,site]=board.split('/')
  return 'https://'+tenant+'.'+instance+'.myworkdayjobs.com/'+site
}
export const registryBoardKey=({ats,board})=>'board\n'+ats+'\n\n'+board.toLowerCase()

const day='2026-03-08',next='2026-03-09'
const noon=value=>Date.parse(value+'T12:00:00Z')
const oracle=site=>({
  key:'board\noraclecloud\n\nlilac-labs.fa.ocs.oraclecloud.com/'+site.toLowerCase(),
  url:'https://lilac-labs.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/'+site+'/jobs',
  name:'',origin:'inbox'
})
const workday=instance=>({
  key:'board\nworkday\n\norchid-labs/'+instance+'/open_roles',
  url:'https://orchid-labs.'+instance+'.myworkdayjobs.com/Open_Roles',
  name:'',origin:'public',evidence:'https://orchid.example/careers/'
})
const campusA=oracle('Campus_A'),campusB=oracle('Campus-B')
const wd5=workday('wd5'),wd72=workday('wd72')
const entries=Object.freeze([wd72,campusA,wd5,campusB].map(Object.freeze))

async function prepare(day,entries){
  const batch=await prepareRegistryBatch({registryRoot,day,entries})
  return {batch,entries,policy:'a'.repeat(64)}
}
function privateFile(t){
  t.mock.timers.enable({apis:['Date'],now:noon(day)})
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'registry-composite-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,'referrals.sqlite')
  writeFileSync(file,'',{flag:'wx',mode:0o600})
  return file
}
function reserveAndClose(file,input){
  const ledger=openRegistryLedger(file,{initialize:true})
  try{return ledger.reserve(input,digest(input))}finally{ledger.close()}
}
function reserved(ledger,day,id,inbox,discovery){
  const expected={day,digest:id,inbox,discovery,acknowledgement:null,state:'reserved'}
  assert.ok(/^[a-f0-9]{64}$/.test(id)&&isDeepStrictEqual(ledger.status(day),expected),'Unexpected reservation metadata')
}
function notPrepared(error){
  assert.ok(error.stack==='Error: Unable to prepare registry batch'&&error.stack===error.toString())
  assert.ok(error.cause===undefined&&!Object.keys(error).length)
  return true
}
function notReserved(error){
  assert.ok(error.message==='Registry referral not reserved. Check review, day and previous deliveries')
  assert.ok(!error.stack.includes('https://')&&error.cause===undefined&&!Object.keys(error).length)
  return true
}

test('two Oracle sites and two Workday instances survive reimport and a reservation restart',async t=>{
  const file=privateFile(t)
  const original=await prepare(day,entries)
  const expected={day,count:4,
    inbox:[campusB,campusA].map(row=>row.url+'\t\tbuzón web o CLI de career-ops\n').join(''),
    public:[wd5,wd72].map(row=>row.url+'\t\t'+row.evidence+'\n').join('')}
  assert.ok(isDeepStrictEqual(original.batch,expected),'Unexpected composite TSV bytes')
  const id=reserveAndClose(file,original)
  const reopened=openRegistryLedger(file)
  try{
    const replay=await prepare(day,entries.toReversed())
    assert.ok(isDeepStrictEqual(replay.batch,expected)&&digest(replay)===id,'Reimport changed the delivery')
    assert.deepEqual(fixture.groups,[4,4])
    reserved(reopened,day,id,2,2)
    for(const [pair,unused] of [[[campusA,campusB],oracle('Third')],[[wd5,wd72],workday('wd105')]]){
      assert.equal(reopened.known(unused),false)
      // known() matches either column. Isolate each one with a fresh peer.
      for(const row of pair){
        assert.equal(reopened.known({key:row.key,url:unused.url}),true)
        assert.equal(reopened.known({key:unused.key,url:row.url}),true)
      }
    }
    assert.throws(()=>reopened.reserve(replay,id),notReserved)
    reserved(reopened,day,id,2,2)
  }finally{reopened.close()}

  // Membership alone would miss a permutation of the stored associations.
  const hash=value=>createHash('sha256').update(value.toLowerCase()).digest('hex')
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    const pairs=db.prepare('SELECT board,address FROM sent WHERE day=?').all(day)
    assert.equal(pairs.length,4)
    for(const {key,url} of entries)
      assert.ok(pairs.some(row=>row.board===hash(key)&&row.address===hash(url)),'Composite pair missing')
  }finally{db.close()}
  const bytes=readFileSync(file)
  for(const text of ['https://','board\n','oraclecloud.com','myworkdayjobs.com','orchid.example'])
    assert.equal(bytes.includes(text),false)
})

test('swapping sites or instances rejects the whole referral and preserves the earlier day',async t=>{
  const file=privateFile(t),prior=oracle('Original')
  const id=reserveAndClose(file,await prepare(day,[prior]))
  t.mock.timers.setTime(noon(next))
  const ledger=openRegistryLedger(file)
  try{
    for(const [a,b] of [[campusA,campusB],[wd5,wd72]]){
      // Both sets are still unique. Only the key-to-URL association is wrong.
      const proposal=await prepare(next,[a,b])
      const approval=digest(proposal)
      const swapped=[{...a,url:b.url},{...b,url:a.url}]
      await assert.rejects(prepare(next,swapped),notPrepared)
      // Changing the entries after review must also fail against the approved TSV.
      assert.throws(()=>ledger.reserve({...proposal,entries:swapped},approval),notReserved)
      assert.equal(ledger.status(next),null)
      assert.equal(ledger.known(a)||ledger.known(b),false)
      assert.equal(ledger.known(prior),true)
      reserved(ledger,day,id,1,0)
    }
    assert.deepEqual(fixture.groups,[2,2,2,2])
    const valid=await prepare(next,entries)
    const approval=digest(valid)
    assert.ok(ledger.reserve(valid,approval)===approval)
    reserved(ledger,next,approval,2,2)
  }finally{ledger.close()}
  const reopened=openRegistryLedger(file)
  try{
    reserved(reopened,day,id,1,0)
    for(const row of [prior,...entries])assert.equal(reopened.known(row),true)
  }finally{reopened.close()}
})

test('case folding for deduplication never authorizes a respelled URL',async t=>{
  const file=privateFile(t)
  const valid=await prepare(day,[campusA,wd5]),approval=digest(valid)
  const variants=[oracle('campus_a'),{...wd5,url:wd5.url.replace('Open_Roles','open_roles')}]
  const ledger=openRegistryLedger(file,{initialize:true})
  try{
    for(const variant of variants){
      const rows=valid.entries.map(row=>row.key===variant.key?variant:row)
      const respelled=await prepare(day,rows)
      assert.ok(digest(respelled)!==approval,'A change in TSV spelling must change approval')
      assert.throws(()=>ledger.reserve(respelled,approval),notReserved)
      assert.equal(ledger.status(day),null)
      assert.equal(ledger.known(variant),false)
    }
    assert.ok(ledger.reserve(valid,approval)===approval)
  }finally{ledger.close()}
  const reopened=openRegistryLedger(file)
  try{
    // A changed site spelling during joint reimport keeps the folded key
    // but no longer reconstructs the exact approved address.
    for(const system of ['oraclecloud','workday']){
      fixture.recase=system
      await assert.rejects(prepare(day,valid.entries),notPrepared)
    }
    reserved(reopened,day,approval,1,1)
    const unused=oracle('Third')
    for(const {url} of variants)assert.equal(reopened.known({key:unused.key,url}),true)
  }finally{reopened.close()}
})
