import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openInbox} from '../intake/store.mjs'

test('the first reservation owns its domain, while each product keeps its own quota',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reservation-order-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let time=Date.UTC(2026,0,31)
  const connect=()=>openInbox(dir,{now:()=>time})
  const logos=connect(),kits=connect()
  try{
    // Neither attempt produced a usable asset. Only the ledger records it.
    assert.equal(logos.reserve('first.example',1),true)
    assert.equal(kits.reserveKit('first.example',1),false)
    assert.equal(kits.reserveKit('second.example',1),true)
    assert.equal(logos.reserve('second.example',2),false)
  }finally{logos.close();kits.close()}

  time=Date.UTC(2026,1,1)
  const reopened=connect()
  try{
    for(const domain of ['first.example','second.example']){
      assert.equal(reopened.reserveKit(domain,100),false)
      assert.equal(reopened.reserve(domain,100),false)
    }
    assert.equal(reopened.reserveKit('third.example',1),false)
    assert.equal(reopened.reserve('fourth.example',1),false)
    assert.equal(reopened.reserveKit('third.example',2),true)
    assert.equal(reopened.reserve('fourth.example',2),true)
  }finally{reopened.close()}
})
