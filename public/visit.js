// Local, in-tab experience checks. No transport subscribes to these events.
// The same small set of event
// names supplies the denominator and the outcome. A visit with no action stays
// in the denominator. The clock starts at navigation, not at the first key.
function measureMapVisit({doc,now,emit,device,entry,history}){
  let visible=0,start=doc.hidden?null:0,opened=false
  const segment=[history,entry,device].join('_')
  function pause(){
    if(start===null)return
    visible+=Math.max(0,now()-start)
    start=null
  }
  function change(){
    if(doc.hidden)pause()
    else if(start===null)start=now()
  }
  emit('visit_'+segment)
  doc.addEventListener('visibilitychange',change)
  return ()=>{
    if(opened||doc.hidden)return
    opened=true
    pause()
    doc.removeEventListener('visibilitychange',change)
    emit('first_own_job_'+(visible<=60000?'within_60s_':'after_60s_')+segment)
  }
}
function entryType({path,job,shared}){
  if(job)return 'posting'
  if(/^\/map\/company\/[^/]+\/?$/.test(path))return 'company'
  return shared?'shared':'landing'
}
if(typeof module!=='undefined')module.exports={measureMapVisit,entryType}
