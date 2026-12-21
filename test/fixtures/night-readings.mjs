import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'

const source=/^board\nworkday\n\n([a-z0-9_-]+)\/(wd[0-9]+)\/([a-z0-9_-]+)$/
const list=/^https:\/\/([A-Za-z0-9._-]+)\/wday\/cxs\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/jobs$/
const firstPage=JSON.stringify({limit:20,offset:0,searchText:'',appliedFacets:{}})
const robotsLimit=500*1024+1 // The transport asks for one extra byte to detect overflow.
const check=ok=>{if(!ok)throw Error()}

// Take plain data only. Slow rounds include a private response header hook.
// The reader calls it on the returned reply. Never invoke it here.
function data(input,allowed,allowHook=false){
  check(input&&typeof input==='object'&&!isProxy(input)&&!Array.isArray(input))
  const proto=Object.getPrototypeOf(input)
  check(proto===null||proto===Object.prototype)
  const result=Object.create(null)
  for(const name of Reflect.ownKeys(input)){
    const field=Object.getOwnPropertyDescriptor(input,name)
    check(field.enumerable&&Object.hasOwn(field,'value'))
    if(allowHook&&typeof name==='symbol'&&name.description==='response headers'){
      check(typeof field.value==='function'&&!isProxy(field.value))
      allowHook=false
      continue
    }
    check(allowed.includes(name))
    result[name]=field.value
  }
  return result
}

function reply(type,text){
  // Separate backing stores keep small replies isolated between accounts.
  const body=Buffer.from(new TextEncoder().encode(text).buffer)
  return {status:200,headers:{'content-type':type},body}
}

export function nightReply(input){
  try{
    const {key,url,init={},serial}=data(input,['key','url','init','serial'])
    check(typeof key==='string'&&typeof url==='string')
    check(Number.isInteger(serial)&&serial>=1&&serial<=400)
    const [,tenant,instance,site]=source.exec(key)
    check(tenant.length+instance.length+site.length+2<=200)
    const {method='GET',body,headers={},timeoutMs,maxBytes}=data(init,
      ['method','body','headers','timeoutMs','maxBytes'],true)
    check(timeoutMs===undefined||Number.isSafeInteger(timeoutMs)&&timeoutMs>0)
    check(maxBytes===undefined||method==='GET'&&maxBytes===robotsLimit)
    const fields=data(headers,['user-agent','accept','content-type'])
    for(const value of Object.values(fields))check(typeof value==='string'&&!/[\r\n\0]/.test(value))
    if(Object.hasOwn(fields,'content-type'))check(method==='POST'&&fields['content-type']==='application/json')

    // The key folds ASCII case and omits workday_host. The registry row pins
    // one of these two origins. Shared site hosts identify tenants in the path.
    const hosts=[tenant+'.'+instance+'.myworkdayjobs.com',instance+'.myworkdaysite.com']
    if(method==='GET'){
      check(body===undefined&&hosts.some(host=>url==='https://'+host+'/robots.txt'))
      return reply('text/plain','User-agent: *\nAllow: /\n')
    }
    check(method==='POST'&&body===firstPage)
    const [,host,account,board]=list.exec(url)
    check(hosts.includes(host.toLowerCase())&&account.toLowerCase()===tenant&&board.toLowerCase()===site)

    // Workday extracts the requisition after the first underscore. Include
    // the board so even a reused serial has an independent posting identity.
    const token='R'+serial+'x'+createHash('sha256').update(key).digest('hex').slice(0,16)
    const job={title:'Software Engineer '+serial,externalPath:'/job/Example-District/Engineer_'+token,
      locationsText:'Example District'}
    return reply('application/json',JSON.stringify({total:1,jobPostings:[job]}))
  }catch{
    const error=TypeError('Unexpected night request')
    error.stack=error.toString()
    throw error
  }
}
