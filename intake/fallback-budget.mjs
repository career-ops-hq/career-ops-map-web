import {DatabaseSync} from 'node:sqlite'
import {isProxy,isStringObject} from 'node:util/types'
import {planSourceFallback} from './source-fallback.mjs'

const application=0x4d464231 // MFB1
const max=Number.MAX_SAFE_INTEGER
const schema=`
  CREATE TABLE policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    budget INTEGER NOT NULL CHECK(budget BETWEEN 0 AND ${max}),
    requests INTEGER NOT NULL CHECK(requests BETWEEN 0 AND ${max}),
    treg INTEGER CHECK(treg BETWEEN 1 AND ${max}),
    firecrawl INTEGER CHECK(firecrawl BETWEEN 1 AND ${max})
  ) STRICT;
  CREATE TABLE attempt (
    fingerprint BLOB PRIMARY KEY CHECK(length(fingerprint)=32),
    reserved INTEGER NOT NULL CHECK(reserved BETWEEN 1 AND ${max}),
    billed INTEGER CHECK(billed BETWEEN 0 AND reserved)
  ) STRICT, WITHOUT ROWID;
  PRAGMA application_id=${application};
  PRAGMA user_version=1;`

function protect(run){
  try{return run()}catch{
    // Never propagate paths, SQL diagnostics or errors from the input iterator.
    const error=Error('Fallback budget operation failed')
    error.stack=error.toString()
    throw error
  }
}

function field(object,name){
  const entry=Object.getOwnPropertyDescriptor(object,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function projection(object,names){
  if(!object||typeof object!=='object'||isProxy(object)||Array.isArray(object))throw Error()
  const proto=Object.getPrototypeOf(object)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(object).length!==names.length)throw Error()
  const copy={}
  for(const name of names)copy[name]=field(object,name)
  return copy
}

function snapshot(rows){
  if(!rows||typeof rows!=='object'||isProxy(rows)||isStringObject(rows))throw Error()
  const batch=[]
  const capture=row=>batch.push(projection(row,['fingerprint','state','approved']))
  if(Array.isArray(rows)&&Object.getPrototypeOf(rows)===Array.prototype&&
     !Object.hasOwn(rows,Symbol.iterator)){
    for(let i=0;i<rows.length;i++)capture(field(rows,i))
  }else for(const row of rows)capture(row)
  return batch
}

function bytes(fingerprint){
  if(typeof fingerprint!=='string'||!/^[0-9a-f]{64}$/.test(fingerprint))throw Error()
  return Buffer.from(fingerprint,'hex')
}

function write(db,run){
  db.exec('BEGIN IMMEDIATE')
  try{
    const result=run()
    db.exec('COMMIT')
    return result
  }catch(error){
    if(db.isTransaction)db.exec('ROLLBACK')
    throw error
  }
}

function initialize(db,{budgetMicros,maxRequests,prices:{treg,firecrawl}}){
  const id=db.prepare('PRAGMA application_id').get().application_id
  const version=db.prepare('PRAGMA user_version').get().user_version
  if(!id&&!version&&!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()){
    db.exec(schema)
    db.prepare('INSERT INTO policy VALUES(1,?,?,?,?)').run(budgetMicros,maxRequests,treg,firecrawl)
  }else if(id!==application||version!==1)throw Error()
  const saved=db.prepare('SELECT budget,requests,treg,firecrawl FROM policy WHERE id=1').get()
  if(!saved||saved.budget!==budgetMicros||saved.requests!==maxRequests||
     saved.treg!==treg||saved.firecrawl!==firecrawl)throw Error()
}

function ledger(db,{budgetMicros,maxRequests,prices}){
  // Sum only open ceilings: the sum of all historical ceilings can overflow
  // even when the current charges and reservations fit the original policy.
  const balance=db.prepare(`SELECT count(*)-count(billed) AS pending,
    coalesce(sum(billed),0) AS billedMicros,
    coalesce(sum(reserved) FILTER (WHERE billed IS NULL),0) AS reservedMicros,
    count(*) AS requests FROM attempt`)
  const history=db.prepare('SELECT lower(hex(fingerprint)) AS fingerprint FROM attempt')
  const lookup=db.prepare('SELECT reserved,billed FROM attempt WHERE fingerprint=?')
  const insert=db.prepare('INSERT INTO attempt(fingerprint,reserved) VALUES(?,?)')
  const confirm=db.prepare('UPDATE attempt SET billed=? WHERE fingerprint=? AND billed IS NULL')

  function totals(){
    const result=balance.get()
    const {pending,billedMicros,reservedMicros,requests}=result
    if(!Object.values(result).every(n=>Number.isSafeInteger(n)&&n>=0)||pending>requests||
       requests>maxRequests||reservedMicros>budgetMicros-billedMicros)throw Error()
    return {...result}
  }

  function* used(batch,requests){
    // Retrieve the smaller side of the match. Both paths include attempts
    // with an outstanding receipt as well as those finally billed at zero.
    if(!requests)return
    if(requests<=batch.length){
      for(const row of history.iterate())yield row.fingerprint
      return
    }
    const keys=new Set(batch.map(row=>row.fingerprint))
    for(const key of keys)if(lookup.get(bytes(key)))yield key
  }

  function reserve(batch){
    const current=totals()
    const result=planSourceFallback(batch,{
      budgetMicros:budgetMicros-current.billedMicros-current.reservedMicros,
      maxRequests:maxRequests-current.requests,prices,used:used(batch,current.requests)
    })
    for(const [index,plan] of result.plans.entries()){
      if(plan.micros===0)continue
      if(insert.run(bytes(batch[index].fingerprint),plan.micros).changes!==1)throw Error()
    }
    return result
  }

  function settle(fingerprint,billedMicros){
    const key=bytes(fingerprint)
    const attempt=lookup.get(key)
    if(!attempt||!Number.isSafeInteger(billedMicros)||billedMicros<0||billedMicros>attempt.reserved)throw Error()
    if(attempt.billed===billedMicros)return
    if(attempt.billed!==null||confirm.run(billedMicros,key).changes!==1)throw Error()
  }

  totals()
  return {
    reserve:rows=>protect(()=>{
      if(!db.isOpen)throw Error()
      // Snapshot mutable projections and finish user iteration before the lock.
      const batch=snapshot(rows)
      return write(db,()=>reserve(batch))
    }),
    settle:(fingerprint,billedMicros)=>protect(()=>write(db,()=>settle(fingerprint,billedMicros))),
    totals:()=>protect(totals),
    close:()=>protect(()=>{if(db.isOpen)db.close()})
  }
}

/**
 * Open one operator-owned, private file for a lifetime budget in USD micros.
 * Only a paid plan returned after commit grants an attempt. Never resend an
 * uncertain call: absent a receipt, the full reservation remains outstanding.
 * Local readers and rejected rows leave no trace in this file.
 */
export function openFallbackBudget(file,options){
  return protect(()=>{
    if(typeof file!=='string'||!file.trim()||!file.isWellFormed()||file.includes('\0')||
       /^(?:[a-z][\w+.-]*:|:memory:|\/\/)/i.test(file))throw Error()
    const policy=projection(options,['budgetMicros','maxRequests','prices'])
    policy.prices=projection(policy.prices,['treg','firecrawl'])
    planSourceFallback([],{...policy,used:[]})
    const db=new DatabaseSync(file,{timeout:2500})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
      write(db,()=>initialize(db,policy))
      return ledger(db,policy)
    }catch(error){
      db.close()
      throw error
    }
  })
}
