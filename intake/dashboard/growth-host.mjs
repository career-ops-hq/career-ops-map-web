// Operator-only view of closed editions and their public health observations.
// Match providers against the published vocabulary. A guessed or internal
// source name must never travel in a report alongside the aggregate counts.
import {reportHost} from './report-host.mjs'

const supported=new Set([
  'workday','smartrecruiters','phenom','greenhouse','successfactors','oraclecloud',
  'paylocity','adpmyjobs','lever','ashby','workable','jazzhr','teamtailor','personio',
  'recruitee','breezy','join','pinpoint','applicantpro','avature','clearcompany',
  'taleez','pageup','homerun'
])
const requireValue=valid=>{if(!valid)throw Error('Growth observation unavailable')}
function fields(entry,names){
  const copy={}
  for(const name of names){
    const value=entry?.[name]
    requireValue(Number.isSafeInteger(value)&&value>=0)
    copy[name]=value
  }
  return copy
}
function date(value){
  requireValue(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
  const parsed=new Date(value)
  requireValue(parsed.getUTCFullYear()>0&&parsed.toISOString()===value.replace(/(\d\d:\d\d:\d\d)Z$/,'$1.000Z'))
  return value
}
function catalog(d){
  const built=date(d?.built)
  const {listed,uniqueUrls}=fields(d,['listed','uniqueUrls'])
  requireValue(uniqueUrls<=listed)
  return {built,listed,uniqueUrls}
}

// Copy individual scalars. Never serialize local observations, work queues,
// private channel identifiers or any text from an employer's site.
export function growthSnapshot(data){
  const observed=date(data?.observed)
  const {target,gains,losses,top200}=fields(data,['target','gains','losses','top200'])
  const map=catalog(data.map),mcp=catalog(data.mcp)
  const previous={built:date(data.previous?.built),...fields(data.previous,['listed'])}
  const sameEdition=data.sameEdition
  requireValue(typeof sameEdition==='boolean'&&target>0)
  requireValue(Date.parse(observed)>=Math.max(Date.parse(map.built),Date.parse(mcp.built)))
  requireValue(Date.parse(previous.built)<Date.parse(mcp.built))
  // Only an upstream comparison of the full edition identifiers can set
  // sameEdition. Equal daily counts or coincident times are insufficient.
  if(sameEdition)requireValue(Date.parse(map.built)===Date.parse(mcp.built)&&
    map.listed===mcp.listed&&map.uniqueUrls===mcp.uniqueUrls)
  requireValue(top200<=mcp.listed&&gains<=mcp.listed&&losses<=previous.listed&&
    mcp.listed-gains===previous.listed-losses)
  requireValue(Array.isArray(data.providers)&&data.providers.length>0&&data.providers.length<=supported.size)
  const providers=[],seen=new Set()
  let total=0,sources=0
  for(const entry of data.providers){
    const ats=entry?.ats
    requireValue(supported.has(ats)&&!seen.has(ats))
    seen.add(ats)
    const group=fields(entry,['listed','sources','p50','p90','large'])
    requireValue(group.sources>0&&group.large<=group.sources&&group.large<=Math.floor(group.listed/5000))
    requireValue(group.p50<=group.p90&&group.p90<=group.listed)
    total+=group.listed
    sources+=group.sources
    requireValue(Number.isSafeInteger(total)&&Number.isSafeInteger(sources))
    providers.push({ats,...group})
  }
  requireValue(total===mcp.listed&&(sources>200||top200===total))
  const result={observed,target,sameEdition,map,mcp,previous,gains,losses,top200,providers}
  if(Object.hasOwn(data,'leads')){
    const leads=fields(data.leads,['considered','matched','newAccounts','pendingProof'])
    requireValue(leads.newAccounts<=leads.matched&&leads.matched<=leads.considered-leads.pendingProof)
    result.leads=leads
  }
  return result
}

export function growthHost(options){
  return reportHost('growth',options,growthSnapshot)
}
