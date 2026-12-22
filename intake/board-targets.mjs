// Restrict both the collector destination and the displayed posting to the
// exact tenant. Unknown formats fail closed.
const label=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const token=/^[A-Za-z0-9][A-Za-z0-9_-]{0,89}$/
export function additionalEndpoints(board,candidate){
  const {ats,board:slug,region}=candidate??{}
  if(typeof slug!=='string'||(region!=null&&!(ats==='personio'&&region==='com'))||slug.length<2||/^[0-9]+$/.test(slug)||
     /^(?:embed|wday|jobs|careers|api|www|null|undefined|none|nan|test|example|exampleco)$/i.test(slug)||
     !/[A-Za-z0-9]$/.test(slug))return null
  let base,profile,api,paths
  if(ats==='smartrecruiters'&&token.test(slug)){
    base=`https://careers.smartrecruiters.com/${slug}`
    api='https://api.smartrecruiters.com'
    paths=[`/v1/companies/${slug}/postings`]; profile=api+paths[0]
  }else if(ats==='workable'&&token.test(slug)){
    base=`https://apply.workable.com/${slug}`; api='https://apply.workable.com'
    paths=[`/api/v1/widget/accounts/${slug}`]; profile=api+paths[0]
  }else if(ats==='join'&&/^[a-z0-9][a-z0-9-]*$/.test(slug)){
    base=`https://join.com/companies/${slug}`; api='https://join.com'
    paths=[`/companies/${slug}`,'/candidate-api/graphql']; profile=base
  }else if(ats==='jazzhr'&&label.test(slug)){
    base=`https://${slug}.applytojob.com/apply`; api=`https://${slug}.applytojob.com`; paths=['/apply']; profile=base
  }else if(ats==='teamtailor'&&label.test(slug)){
    base=`https://${slug}.teamtailor.com`; api=base; paths=['/jobs.rss']; profile=base+'/jobs.rss'
  }else if(ats==='personio'&&label.test(slug)){
    base=`https://${slug}.jobs.personio.${region==='com'?'com':'de'}`; api=base
    paths=['/']; profile=base+'/'
  }else if(label.test(slug)&&['recruitee','pinpoint','breezy'].includes(ats)){
    const suffix={recruitee:'recruitee.com',pinpoint:'pinpointhq.com',breezy:'breezy.hr'}[ats]
    base=`https://${slug}.${suffix}`; api=base
    paths=[{recruitee:'/api/offers/',pinpoint:'/postings.json',breezy:'/json'}[ats]]; profile=api+paths[0]
  }else return null
  return board===base?{slug,profile,api,paths}:null
}
export function additionalPosting(card,board,candidate){
  if(!additionalEndpoints(board,candidate))return false
  const id=card?.source?.posting_id, raw=card?.url
  if(typeof id!=='string'||typeof raw!=='string')return false
  let u
  try{u=new URL(raw)}catch{return false}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.href!==raw)return false
  if(u.search&&!(candidate.ats==='recruitee'&&/^\?lang=[a-z]{2}$/.test(u.search)))return false
  const {ats,board:slug}=candidate
  if(ats==='smartrecruiters')return /^[A-Za-z0-9]+$/.test(id)&&u.origin==='https://jobs.smartrecruiters.com'&&new RegExp(`^/${slug}/${id}(?:-[a-z0-9-]+)?$`).test(u.pathname)
  if(ats==='join')return /^[1-9][0-9]*$/.test(id)&&u.origin==='https://join.com'&&u.pathname===`/companies/${slug}/${id}`
  if(ats==='jazzhr')return /^[A-Za-z0-9]+$/.test(id)&&u.origin===new URL(board).origin&&u.pathname.startsWith(`/apply/${id}/`)&&/^\/apply\/[A-Za-z0-9]+\/[A-Za-z0-9-]+$/.test(u.pathname)
  if(ats==='workable'){
    if(!/^[A-Za-z0-9]+$/.test(id)||u.origin!=='https://apply.workable.com')return false
    const path=u.pathname.replace(/\/$/,'')
    // Widget responses also use a global shortcode. Only accept that form
    // inside an already identified board, paired with the collector's ID.
    return path===`/${slug}/j/${id}`||path==='/j/'+id&&card.source.board===slug&&card.source.ats===ats
  }
  if(u.origin!==board)return false
  if(ats==='teamtailor')return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)&&/^\/jobs\/[0-9]+-[a-zA-Z0-9_-]+$/.test(u.pathname)
  if(ats==='personio')return /^[1-9][0-9]*$/.test(id)&&u.pathname===`/job/${id}`
  if(ats==='pinpoint')return /^[1-9][0-9]*$/.test(id)&&(/^\/(?:[a-z]{2}\/)?postings\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(u.pathname)||new RegExp(`^/(?:[a-z]{2}/)?postings/${id}/?$`).test(u.pathname))
  if(ats==='recruitee')return /^[1-9][0-9]*$/.test(id)&&/^\/o\/[a-zA-Z0-9-]+\/?$/.test(u.pathname)
  if(ats==='breezy')return /^[a-z0-9]+$/.test(id)&&u.pathname.startsWith(`/p/${id}-`)&&/^\/p\/[a-z0-9]+-[a-z0-9_-]+$/.test(u.pathname)
  return false
}
