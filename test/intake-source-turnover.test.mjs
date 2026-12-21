import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sourceTurnover} from '../intake/source-turnover.mjs'

const board='employer_board',portal='portal',max=Number.MAX_SAFE_INTEGER
const row=(key,listed,ats='synthetic',kind=board)=>({key,kind,ats,listed})
const move=(sources=0,listed=0)=>({sources,listed})
const group=(kind,ats,before,after,changes={})=>({kind,ats,before,after,
  added:move(),removed:move(),resumed:move(),silent:move(),up:move(),down:move(),...changes})

// Use independent, exact arithmetic even when adding gross movements to
// an edition total would exceed the safe range for Number.
function reconciled(previous,current){
  const result=sourceTurnover(previous,current)
  let before=0n,after=0n
  for(const g of result.groups){
    before+=BigInt(g.before)
    after+=BigInt(g.after)
    const gains=BigInt(g.added.listed)+BigInt(g.resumed.listed)+BigInt(g.up.listed)
    const losses=BigInt(g.removed.listed)+BigInt(g.silent.listed)+BigInt(g.down.listed)
    assert.equal(BigInt(g.before)+gains,BigInt(g.after)+losses)
    assert.ok(losses<=BigInt(g.before)&&gains<=BigInt(g.after))
  }
  assert.equal(BigInt(result.before),before)
  assert.equal(BigInt(result.after),after)
  return result
}

test('all transitions distinguish absent, silent and positive sources in both classes',()=>{
  const levels=[undefined,0,2,7]
  const moves=[
    [null,'added','added','added'],
    ['removed',null,'resumed','resumed'],
    ['removed','silent',null,'up'],
    ['removed','silent','down',null]
  ]
  for(const kind of [board,portal]){
    const rows=n=>n===undefined?[]:[row('private-key',n,'shared',kind)]
    for(const [i,left] of levels.entries())for(const [j,right] of levels.entries()){
      const before=left??0,after=right??0,bucket=moves[i][j]
      const changes=bucket?{[bucket]:move(1,Math.abs(after-before))}:{}
      const groups=i||j?[group(kind,'shared',before,after,changes)]:[]
      assert.deepEqual(reconciled(rows(left),rows(right)),{before,after,groups},kind+' '+i+' -> '+j)
    }
  }
})

test('unchanged volume can hide six offsetting movements, including zero-volume arrivals and exits',()=>{
  const previous=[row('old',40),row('old-zero',0),row('returns',0),row('stops',30),
    row('rises',10),row('falls',50),row('steady',7),row('empty',0)]
  const current=[row('new',30),row('new-zero',0),row('returns',20),row('stops',0),
    row('rises',50),row('falls',30),row('steady',7),row('empty',0)]
  const movements={added:move(2,30),removed:move(2,40),resumed:move(1,20),
    silent:move(1,30),up:move(1,40),down:move(1,20)}
  assert.deepEqual(reconciled(previous,current),{before:137,after:137,
    groups:[group(board,'synthetic',137,137,movements)]})
  const reverse=reconciled(current,previous).groups[0]
  for(const [a,b] of [['added','removed'],['resumed','silent'],['up','down']]){
    assert.deepEqual(reverse[a],movements[b])
    assert.deepEqual(reverse[b],movements[a])
  }
})

test('rank by all gross losses despite net growth, then by kind and ordinal ATS regardless of input order',()=>{
  const previous=[row('p',100,'same',portal),row('a',41,'alpha'),row('b',41,'Zebra'),
    row('c',41,'alpha',portal),row('d',17,'same'),row('e',13,'same'),row('f',25,'same'),
    row('g',16,'stable',portal)]
  const current=[row('g',16,'stable',portal),row('p',59,'same',portal),row('b',0,'Zebra'),
    row('e',0,'same'),row('f',11,'same'),row('h',150,'same')]
  const groups=[
    group(board,'same',55,161,{removed:move(1,17),silent:move(1,13),down:move(1,14),added:move(1,150)}),
    group(board,'Zebra',41,0,{silent:move(1,41)}),
    group(board,'alpha',41,0,{removed:move(1,41)}),
    group(portal,'alpha',41,0,{removed:move(1,41)}),
    group(portal,'same',100,59,{down:move(1,41)}),
    group(portal,'stable',16,16)
  ]
  for(const a of [previous,previous.toReversed()])for(const b of [current,current.toReversed()]){
    assert.deepEqual(reconciled(a,b),{before:294,after:236,groups})
  }
})

test('consume each input once and capture counters even if a generator reuses its row',()=>{
  function once(values){
    let started=false
    return {*[Symbol.iterator](){
      assert.equal(started,false)
      started=true
      const cursor={}
      for(const value of values)yield Object.assign(cursor,value)
      cursor.listed=-1
    }}
  }
  const previous=once([row('A',1),row('a',5),row('B',3)])
  const current=once([row('B',6),row('a',2),row('A',4)])
  assert.deepEqual(reconciled(previous,current),{before:9,after:12,
    groups:[group(board,'synthetic',9,12,{up:move(2,6),down:move(1,3)})]})
})

test('two synthetic cuts of 3.5 million each reconcile across 80,000 sources per cut',()=>{
  const systems=Array.from({length:20},(_,i)=>'synthetic-'+String(i).padStart(2,'0'))
  const levels=[undefined,0,1,14,160]
  function* edition(side){
    let id=0
    for(const kind of [portal,board])for(const ats of systems){
      for(const left of levels)for(const right of levels)for(let i=0;i<100;i++){
        id++
        const listed=side==='before'?left:right
        if(listed!==undefined)yield row('source-'+id,listed,ats,kind)
      }
    }
  }
  // Each 5 x 5 grid contributes 5 * (1 + 14 + 160) to each edition.
  // The three positive increases sum to 13 + 159 + 146. Losses mirror them.
  const groups=[]
  for(const kind of [board,portal])for(const ats of systems){
    groups.push(group(kind,ats,87500,87500,{
      added:move(400,17500),removed:move(400,17500),
      resumed:move(300,17500),silent:move(300,17500),up:move(300,31800),down:move(300,31800)
    }))
  }
  assert.deepEqual(reconciled(edition('before'),edition('after')),{before:3500000,after:3500000,groups})
})

test('keep composite keys opaque, return only group counts and leave frozen rows untouched',()=>{
  const a='board\nsynthetic\neu\nprivate-account',b='board\nsynthetic\nus\nprivate-account'
  const c='portal\nsynthetic\nprivate-account'
  const freeze=rows=>Object.freeze(rows.map(r=>Object.freeze({...r,name:'private name',
    url:'https://synthetic.example/private',get unused(){throw Error('private field')}})))
  const previous=freeze([row(a,8,'__proto__'),row(b,2,'__proto__'),row(c,5,'constructor',portal)])
  const current=freeze([row(a,2,'__proto__'),row(b,8,'__proto__'),row(c,5,'constructor',portal)])
  const expected={before:15,after:15,groups:[
    group(board,'__proto__',10,10,{up:move(1,6),down:move(1,6)}),group(portal,'constructor',5,5)
  ]}
  const result=reconciled(previous,current)
  assert.deepEqual(result,expected)
  assert.doesNotMatch(JSON.stringify(result),/private|https:|account/)
  result.groups[0].added.sources=42
  assert.deepEqual(result.groups[0].removed,move())
  assert.deepEqual(reconciled(previous,current),expected)
})

function rejected(previous,current){
  assert.throws(()=>sourceTurnover(previous,current),error=>{
    assert.equal(error.message,'Unable to measure source turnover')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('each opaque identity is unique per edition and belongs to exactly one group across editions',()=>{
  const zero=row('private-key',0)
  for(const other of [zero,row(zero.key,1),row(zero.key,2,'other'),row(zero.key,0,zero.ats,portal)]){
    rejected([zero,other],[])
    rejected([],[zero,other])
    rejected([zero],[zero,other])
  }
  rejected([zero],[row(zero.key,1,'other')])
  rejected([zero],[row(zero.key,0,zero.ats,portal)])
})

test('malformed rows and failures mid-stream abort both directions without private diagnostics',()=>{
  const valid=row('private-key',1)
  const fail=()=>{throw Error('private-key https://synthetic.example/diagnostic')}
  function* broken(){yield valid;fail()}
  for(const bad of [null,undefined,{},42,'',new Array(1),[null],[[]],[{}],[{...valid,get listed(){fail()}}],
    {get [Symbol.iterator](){fail()}}]){
    rejected(bad,[])
    rejected([],bad)
  }
  rejected(broken(),[valid])
  rejected([valid],broken())
  for(const [field,values] of [
    ['key',[null,undefined,false,1,{},'','  ']],['ats',[null,undefined,false,1,{},'','\t']],
    ['kind',[null,undefined,'','board','PORTAL','__proto__']],
    ['listed',[-1,0.5,max+1,NaN,Infinity,'0',0n,true,null,undefined]]
  ])for(const value of values){
    const bad={...valid,[field]:value}
    rejected([bad],[])
    rejected([],[bad])
  }
})

test('allow exact safe maxima with offsetting gains and reject group or edition overflow',()=>{
  const previous=[row('falls',max),row('resumes',0)]
  const current=[row('falls',1),row('resumes',max-1)]
  assert.deepEqual(reconciled(previous,current),{before:max,after:max,
    groups:[group(board,'synthetic',max,max,{down:move(1,max-1),resumed:move(1,max-1)})]})
  for(const extra of [row('extra',1),row('extra',1,'other'),row('extra',1,'synthetic',portal)]){
    rejected([...previous,extra],[])
    rejected([],[extra,...previous])
  }
})
