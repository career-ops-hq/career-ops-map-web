import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'

const source=/^board\napplicantpro\n\n([a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/
const reserved=/^(www|feeds|embed|wday|jobs|careers|api|null|undefined|none|nan|test|example|exampleco|[0-9]+)$/
const check=ok=>{if(!ok)throw Error()}

// Inspect only plain data from the transport, without invoking getters.
function data(input,allowed){
  check(input&&typeof input==='object'&&!isProxy(input)&&!Array.isArray(input))
  const proto=Object.getPrototypeOf(input)
  check(proto===null||proto===Object.prototype)
  const result=Object.create(null)
  for(const name of Reflect.ownKeys(input)){
    const field=Object.getOwnPropertyDescriptor(input,name)
    check(allowed.includes(name)&&field.enumerable&&Object.hasOwn(field,'value'))
    result[name]=field.value
  }
  return result
}

function reply(type,text){
  // Keep the backing store private even for tiny robots and list replies.
  const body=Buffer.from(new TextEncoder().encode(text).buffer)
  return {status:200,headers:{'content-type':type},body}
}

export function afternoonReply(input){
  try{
    const {key,url,init={},serial}=data(input,['key','url','init','serial'])
    check(typeof key==='string'&&typeof url==='string')
    check(Number.isInteger(serial)&&serial>=1&&serial<=400)
    const board=source.exec(key)?.[1]
    check(board&&!reserved.test(board))
    const {method='GET',body,headers={},timeoutMs}=data(init,['method','body','headers','timeoutMs'])
    check(method==='GET'&&body===undefined)
    check(timeoutMs===undefined||Number.isSafeInteger(timeoutMs)&&timeoutMs>0)
    for(const value of Object.values(data(headers,['user-agent','accept'])))
      check(typeof value==='string'&&!/[\r\n\0]/.test(value))

    // Compare the entire request as sent. URL normalization would accept
    // other spellings of the host, path or the reader's fixed empty query.
    const origin='https://'+board+'.applicantpro.com'
    if(url===origin+'/robots.txt')return reply('text/plain','User-agent: *\nAllow: /\n')

    // A tenant-specific prefix separates boards even if a serial is reused.
    // Forty bits leave room for the serial and a separate safe posting ID.
    const domainId=createHash('sha256').update(key).digest().readUIntBE(0,5)*1000+serial
    if(url===origin+'/jobs/'){
      // page-v2 needs the first title, inline data and one static mount.
      return reply('text/html','<!doctype html><html><head><title>Job Listings - Fictional Studio '+serial+
        ' Jobs</title></head><body><div id="job_listings"></div><script type="application/json">'+
        JSON.stringify({domainId})+'</script></body></html>')
    }
    check(url===origin+'/core/jobs/'+domainId+'?getParams=%7B%7D')
    const job={id:String(domainId*2+1),title:'Software Engineer '+serial,jobLocation:'Example District'}
    return reply('application/json',JSON.stringify({success:true,data:{jobs:[job],jobCount:1}}))
  }catch{
    const error=TypeError('Unexpected afternoon request')
    error.stack=error.toString()
    throw error
  }
}
