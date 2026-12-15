// One SQLite reader and bounded result caches per worker. Only immutable
// typed columns share memory. HTTP, quota, logos and errors stay in server.mjs.
import {parentPort,workerData} from 'node:worker_threads'
import {installColumns,cityDB} from './catalog.mjs'
import {dictionaries} from './snapshot.mjs'
import {execute} from './search-service.mjs'

installColumns(workerData.columns)
cityDB.installOrder(workerData.cityOrder)
dictionaries()
parentPort.on('message',request=>{
  try{parentPort.postMessage({data:execute(request)})}
  catch{parentPort.postMessage({error:'Invalid search'})}
})
