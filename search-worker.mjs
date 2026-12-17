// One SQLite reader and bounded result caches per worker. Only immutable
// typed columns share memory. HTTP, quota, logos and errors stay in server.mjs.
import {parentPort,workerData} from 'node:worker_threads'
import {installColumns,cityDB,searchIndex} from './catalog.mjs'
import {dictionaries} from './snapshot.mjs'
import {execute} from './search-service.mjs'

installColumns(workerData.columns)
cityDB.installOrder(workerData.cityOrder)
dictionaries()
// Bind statements and city ordinals in the worker while the document loads.
// The first dynamic request may follow several static examples. No query or
// scan of all posting ids is needed to prepare the lookup tables.
searchIndex()
parentPort.on('message',request=>{
  try{parentPort.postMessage({data:execute(request)})}
  catch{parentPort.postMessage({error:'Invalid search'})}
})
