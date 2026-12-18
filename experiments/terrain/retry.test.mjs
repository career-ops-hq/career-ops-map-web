import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'

// Exercise the browser controller with a tiny renderer. No real network,
// canvas or active edition is needed to reproduce a lost connection.
const client=readFileSync(new URL('./travel.js',import.meta.url),'utf8')
const renderer='data:text/javascript,'+encodeURIComponent(`
  export const decodeRoads=data=>data
  export function createRoadLayer(parent,data){
    return {
      show:()=>!!data.real,
      clear(){},
      destroy(){parent.removed++},
      extend(){parent.extended++}
    }
  }`)

test('a map retry restores failed road files once, without reloading good geometry',async t=>{
  const {window}=new JSDOM('<div></div>')
  t.after(()=>window.close())
  const {document}=window
  const node=tag=>document.createElement(tag)
  const mapConfig={terrain:{atlas:'mock',driving:{renderer}}}
  const create=Function('document','node','action','mapConfig','atlasReader',
    client+'\nreturn cityTravel')
  const calls=[]
  const archive={road(key){
    const read=Promise.withResolvers()
    calls.push({key,...read})
    return read.promise
  }}
  const layer=Object.assign(node('div'),{removed:0,extended:0})
  const travel=create(document,node,()=>node('button'),mapConfig,()=>archive)({layer,picker:node('div')})
  const routes='a'.repeat(24),more='b'.repeat(24)
  const vicinity={routes,radius:0,minutes:45,totals:{0:1,25:2},driveTotals:{0:1,45:2}}
  let painted=Promise.withResolvers()
  travel.set({city:{id:123},vicinity},()=>assert.fail('search changed'),()=>painted.resolve(),[0,25],[0,30,45,60])
  const places=new Map([[456,{id:456}]])
  const drive=()=>travel.trace({timed:true,tags:[456],places})
  const distance=()=>travel.trace({timed:false,tags:[456],places},456)
  drive()
  calls[0].reject(new Error('offline'))
  await painted.promise
  for(let i=0;i<5;i++)assert.equal(drive(),false)
  assert.equal(calls.length,1)

  painted=Promise.withResolvers()
  travel.retryRoads()
  drive()
  travel.retryRoads() // already in flight
  drive()
  assert.equal(calls.length,2)
  calls[1].resolve({real:true,more})
  await painted.promise
  assert.equal(drive(),true)
  travel.retryRoads()
  assert.equal(drive(),true)
  assert.equal(layer.removed,1)
  assert.equal(calls.length,2)

  // A supplement is needed only for a destination outside the timed set.
  assert.equal(distance(),true)
  calls[2].reject(new Error('offline'))
  await new Promise(resolve=>setImmediate(resolve))
  distance()
  assert.equal(calls.length,3)
  travel.retryRoads()
  drive()
  assert.equal(calls.length,3)
  painted=Promise.withResolvers()
  distance()
  calls[3].resolve({real:true})
  await painted.promise
  travel.retryRoads()
  distance()
  assert.deepEqual(calls.map(x=>x.key),[routes,routes,more,more])
  assert.equal(layer.extended,1)
  assert.equal(layer.removed,1)
  travel.hide()
})
