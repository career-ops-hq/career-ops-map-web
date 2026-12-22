// Private rehearsal of the registry server against a complete, sealed local
// search store. The registry owns SQL, ranking, paging and tool contracts.
// This adapter implements only the subset of D1 used to read that store.
// It is not a network handler or a publishing credential.
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {sha} from '../catalog-source.mjs'
import {confirmedCatalog} from './mcp-status.mjs'

const unavailable='Mismatched or unavailable rehearsal store'
const expect=condition=>{
  if(!condition)throw Error(unavailable)
}

// An actual read-only connection is essential. Even trusted upstream code
// should be unable to mutate the candidate while we collect evidence.
// SQL comes from the registry server. Never expose this interface over HTTP.
export function readBinding(path,version){
  expect(typeof version==='string'&&/^[a-f0-9]{64}$/.test(version))
  const db=new DatabaseSync(path,{readOnly:true,enableDoubleQuotedStringLiterals:false})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const rows=db.prepare('SELECT phase, catalog_version, cards, listed, built_at FROM store_state').all()
    expect(rows.length===1&&rows[0].phase==='ready'&&rows[0].catalog_version===version)
    const close=()=>db.close()
    // The transaction spans the whole rehearsal. There is one immutable
    // snapshot and no replication lag, so we never mint platform bookmarks.
    const binding={withSession(constraint){
      expect(constraint==='first-unconstrained')
      const statements=new WeakMap()
      function prepare(sql,values=[]){
        const stmt={bind:(...args)=>prepare(sql,args)}
        statements.set(stmt,()=>{
          const results=db.prepare(sql).all(...values)
          // Local SQLite has no billing data. Do not invent rows_read.
          return {success:true,results,meta:{rows_written:0}}
        })
        return stmt
      }
      return {prepare,async batch(queries){
        return queries.map(q=>{expect(statements.has(q));return statements.get(q)()})
      }}
    }}
    return {binding,close,state:rows[0]}
  }catch(error){db.close();throw error}
}

// registryRoot must be an operator-pinned local checkout. Never pass a
// submitted URL or other user-controlled input to the module loader.
export async function rehearseStore({registryRoot,catalog,database,digest,blockList,signal}){
  signal?.throwIfAborted()
  const header=readFileSync(join(catalog,'index.json'))
  expect(sha(header)===digest)
  const load=path=>import(pathToFileURL(join(registryRoot,path)))
  const [{createApp},{createFsStore},{lazyEditions},{EDITIONS}]=await Promise.all([
    load('server/app.mjs'),load('server/store/fs-store.mjs'),
    load('server/entry.mjs'),load('server/search/roles-editions.mjs')
  ])
  // Workers imports server.json as text. Node's JSON loader does not.
  // Read only versions actually bundled into this server revision.
  const editions=lazyEditions(EDITIONS.map(({version})=>{
    expect(/^\d{4}\.\d{2}\.\d+$/.test(version))
    return {version,text:()=>readFileSync(join(registryRoot,'ontology/roles/editions',version,'server.json'),'utf8')}
  }))
  const {binding,close,state}=readBinding(database,digest)
  try{
    const search={from:'store',databases:{SEARCH_A:binding},keepSince:true}
    const app=createApp({store:createFsStore(catalog),search,editions,roleSearch:true,searchKeep:true,blockList})
    // The app reports an unknown deployment tag when run outside the platform.
    // Always retain that distinction. A preview is not a production receipt.
    const fetch=async request=>{
      const pending=[]
      const response=await app.fetch(request,{}, {waitUntil:p=>pending.push(p)})
      await Promise.all(pending)
      return response
    }
    const response=await fetch(new Request('http://localhost/status',{signal}))
    expect(response.ok)
    let status,current
    try{
      status=await response.json()
      current=confirmedCatalog(status)
    }catch{
      signal?.throwIfAborted()
      throw Error(unavailable)
    }
    expect(current.digest===digest&&current.built_at===state.built_at&&status.cards?.listed===state.listed&&
      status.cards.listed+status.cards.not_listed+status.cards.other_states===state.cards)
    signal?.throwIfAborted()
    return {fetch,close,status}
  }catch(error){close();throw error}
}
