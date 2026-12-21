/** Call only after the reader has chosen fault. The reader owns redirects,
 * protection and pauses. These signals explain that exit at the time it
 * occurs and cannot establish a past cause or authorize any action. */
export function readerInterruption(phase,status,error,bodyError,cut,refused,hasText){
  if(arguments.length!==7)return null
  if(phase!=='tiles'&&phase!=='search'&&phase!=='list')return null
  // Validate every primitive before applying precedence. Never inspect a
  // response object or coerce an unexpected value into diagnostic evidence.
  if(typeof error!=='boolean'||typeof bodyError!=='boolean'||typeof cut!=='boolean'||
    typeof refused!=='boolean'||typeof hasText!=='boolean')return null
  if(status!==null){
    if(!Number.isInteger(status)||status<100||status>599)return null
    if(status===304)return {phase,reason:'not_modified'}
    if((status>=300&&status<400)||status===401||status===403||status===429)return null
  }
  if(error)return {phase,reason:'transport'}
  if(bodyError)return {phase,reason:'body_error'}
  if(cut)return {phase,reason:'cut'}
  if(refused)return {phase,reason:'refused'}
  if(status===null)return {phase,reason:'missing_status'}
  if(status<200||status>=300)return {phase,reason:'non_2xx'}
  if(!hasText)return {phase,reason:'no_text'}
  return null
}
