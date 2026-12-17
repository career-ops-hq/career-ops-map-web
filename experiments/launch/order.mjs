// Compare the first five results of the same structured searches on two
// checkouts. A literal title prefix is observable and easy to reproduce.
// It does not measure fit. A senior title may be an excellent match too.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {fields} from '../../role-fields.mjs'
import {keywordQuery} from '../../filters.mjs'
import {normalizedTitle} from '../../search-columns.mjs'

// Use one copy of this driver and its spellings for both runs. Only
// retrieval comes from the working directory when --checkout is set.
const {values,positionals}=parseArgs({options:{checkout:{type:'boolean'}},allowPositionals:true})
const source=values.checkout?pathToFileURL(resolve('catalog.mjs')):new URL('../../catalog.mjs',import.meta.url)
const {meta,search}=await import(source)
const before=positionals[0]&&JSON.parse(readFileSync(positionals[0],'utf8'))
if(before)assert.equal(before.version,meta.version,'Compare the same catalog edition')

const roles=new Set([...Object.values(fields).flat(),'Sales','Solutions engineer','Machine learning engineer',
  'Senior data engineer','Senior software engineer','Senior data scientist','Customer service','Human resources',
  'Financial services','Java developer','Business intelligence','ML engineer','Front end developer',
  'Full stack engineer','Backend developer'])
const markets=[{},...['ES','DE','US','PT','FR','GB'].map(country=>({country})),
  {country:'ES',city:3117735},{country:'GB',city:2643743},{country:'PT',city:2267057},
  {country:'DE',city:2950159},{from:'ES'}]
const rows=[]
for(const role of roles){
  const words=keywordQuery(role,true,false,true).spellings.map(normalizedTitle)
  for(const market of markets){
    const params=new URLSearchParams({entities:JSON.stringify([['role',role]]),...market})
    const {matches,cards}=search(params)
    const page=cards.slice(0,5),ids=page.map(c=>c.id)
    assert.equal(new Set(ids).size,Math.min(matches,5))
    const titles=page.map(c=>normalizedTitle(c.title))
    // Compare token boundaries so "Managerial" never counts as "Manager".
    // Keep only counts and a digest of the order in the local report.
    const exact=titles.filter(t=>words.includes(t)).length
    const leading=titles.filter(t=>words.some(w=>(t+' ').startsWith(w+' '))).length
    const phrase=titles.filter(t=>words.some(w=>(' '+t+' ').includes(' '+w+' '))).length
    const order=createHash('sha256').update(JSON.stringify(ids)).digest('hex')
    rows.push({role,market,matches,shown:page.length,exact,leading,phrase,order})
  }
}
const sum=field=>rows.reduce((n,r)=>n+r[field],0)
const summary={queries:rows.length,nonempty:rows.filter(r=>r.matches).length,shown:sum('shown'),
  exact:sum('exact'),leading:sum('leading'),phrase:sum('phrase')}
let comparison
if(before){
  assert.equal(rows.length,before.rows.length)
  comparison={changed:0,moreLeading:0,fewerLeading:0}
  for(const [i,row] of rows.entries()){
    const b=before.rows[i]
    for(const key of ['role','market','matches','shown'])assert.deepEqual(row[key],b[key],row.role+' '+key)
    if(b.order!==row.order)comparison.changed++
    if(b.leading<row.leading)comparison.moreLeading++
    if(b.leading>row.leading)comparison.fewerLeading++
  }
}
console.log(JSON.stringify({version:meta.version,summary,comparison,rows},null,2))
