// Offline owner tool. Never import this file from the HTTP server or web
// bundle. The only network operation is an explicit sync of sealed blobs.
// The offline report includes no scripts, fonts or images from third parties.
import {createReadStream,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {homedir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {basename,dirname,join,resolve} from 'node:path'
import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomUUID} from 'node:crypto'
import {compactDecrypt} from 'jose'
import {checksum,demandPrefix,demandType,groupSize,validBlock} from './map-insights.mjs'

const defaultRoot=join(homedir(),'.career-ops-map-metrics')
const maxSealed=1024*1024
const batchName=/^\d{4}-\d\d-\d\d-[\da-f]{64}\.jwe$/
const dateFile=/^\d{4}-\d\d-\d\d\.ndjson$/

export function reportHTML(data){
  const template=readFileSync(new URL('./experiments/insights/dashboard.html',import.meta.url),'utf8')
  const body=template.match(/<script>([\s\S]+?)<\/script>/)[1]
  const hash=createHash('sha256').update(body).digest('base64')
  return template.replace('__JS_HASH__',hash).replace('__SUMMARY__',()=>JSON.stringify(data).replaceAll('<','\\u003c'))
}


// Guard against accidentally committing the key or shipping a readable
// report. Resolve links in parents before checking the real project boundary.
function privateDirectory(dir){
  const info=lstatSync(dir)
  if(!info.isDirectory()||info.mode&0o077||process.getuid&&info.uid!==process.getuid())
    throw Error('Use an owner-only directory with permissions 0700')
  const root=dirname(fileURLToPath(import.meta.url))
  const path=realpathSync(dir)
  for(let p=path;p!==dirname(p);p=dirname(p)){
    if(p===root||existsSync(join(p,'.git'))||existsSync(join(p,'.vercel')))
      throw Error('Keep owner files outside project and deployment directories')
  }
  return path
}

function privateFile(path){
  return join(privateDirectory(dirname(resolve(path))),basename(path))
}

const exclusive={mode:0o600,flag:'wx'}
const publicValue=key=>createPublicKey(key).export({format:'der',type:'spki'}).toString('base64url')

export function initOwner(dir){
  if(!existsSync(dir))mkdirSync(dir,{mode:0o700})
  const base=privateDirectory(dir)
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const key=join(base,'map-owner.pem')
  writeFileSync(key,privateKey.export({format:'pem',type:'pkcs8'}),exclusive)
  return publicValue(privateKey)
}

function ownerKey(path){
  const file=privateFile(path),info=lstatSync(file)
  if(!info.isFile()||info.mode&0o077||process.getuid&&info.uid!==process.getuid()||info.size>4096)
    throw Error('Use an owner-only key file with permissions 0600')
  const key=createPrivateKey(readFileSync(file))
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1')throw Error('Use the map owner key')
  return key
}

// Separate the operator's production archive from local testing. The web
// server gets the public value and a write destination, never this directory.
function folder(base,child){
  const dir=join(base,child)
  if(!existsSync(dir))mkdirSync(dir,{mode:0o700})
  return privateDirectory(dir)
}
export function prepareOwner(dir=defaultRoot){
  const path=join(dir,'map-owner.pem')
  // An existing owner must remain able to open previous weeks. Never
  // regenerate the key automatically, including when a file is unreadable.
  if(!existsSync(path)){
    // If an archive survives a partial restore, creating a new key here
    // would silently disconnect the sync from its old recipient.
    if(existsSync(dir)&&readdirSync(privateDirectory(dir)).some(name=>
      name==='production'||name==='local'||name.includes('.map-report.')))
      throw Error('Restore the original map owner key before opening this archive.')
    initOwner(dir)
  }
  const base=privateDirectory(dir)
  const key=ownerKey(path)
  return {base,key,recipient:publicValue(key),local:folder(base,'local'),production:folder(base,'production')}
}

// Temporary and final files are in the same private directory. Atomic
// replacement also keeps an interrupted refresh from truncating a report.
function save(path,bytes){
  const target=privateFile(path)
  if(existsSync(target))checkFile(target)
  const temporary=target+'.'+randomUUID()+'.tmp'
  writeFileSync(temporary,bytes,exclusive)
  renameSync(temporary,target)
}
function checkFile(path){
  const info=lstatSync(path)
  if(!info.isFile()||info.nlink!==1||info.mode&0o077||process.getuid&&info.uid!==process.getuid())
    throw Error('A report input or output is not an owner-only file')
  return info
}

export async function decode(line,key){
  // Never interpret old visit events, raw platform log lines or an
  // unencrypted "summary" as genuine counters.
  try{
    if(!line||Buffer.byteLength(line)>maxSealed)throw Error()
    const envelope=JSON.parse(line)
    if(envelope?.mapDemandSealed!==2||typeof envelope.jwe!=='string')throw Error()
    const {plaintext,protectedHeader}=await compactDecrypt(envelope.jwe,key,{
      keyManagementAlgorithms:['ECDH-ES'],contentEncryptionAlgorithms:['A256GCM']
    })
    if(protectedHeader.typ!==demandType)throw Error()
    const block=JSON.parse(Buffer.from(plaintext).toString('utf8'))
    if(!validBlock(block))throw Error()
    return block
  }catch{throw Error('Unreadable private batch. Verify the archive and owner key. No report was replaced.')}
}

// Tables are independent marginals. Do not join rows to infer a person or
// sum employers to derive a total. A comparison can name several employers.
export async function summarize(lines,key,source){
  if(!['local','production'].includes(source))throw Error('Choose a single report source')
  const seen=new Set(),weeks=new Map()
  for await(const line of lines){
    const id=checksum(line)
    if(seen.has(id))continue
    seen.add(id)
    const {week,rows}=await decode(line,key)
    if(!weeks.has(week))weeks.set(week,new Map())
    const table=weeks.get(week)
    for(const [axis,label,found,empty] of rows){
      const k=axis+'\n'+label
      const row=table.get(k)||[axis,label,0,0]
      row[2]+=found
      row[3]+=empty
      if(!Number.isSafeInteger(row[2]+row[3]))throw Error('Unexpected count')
      table.set(k,row)
    }
  }
  return {version:2,source,threshold:groupSize,weeks:[...weeks.keys()].sort().map(week=>({
    week,rows:[...weeks.get(week).values()].sort(([a,b],[c,d])=>a.localeCompare(c)||b.localeCompare(d))
  }))}
}

async function *archive(directory,source){
  for(const name of readdirSync(privateDirectory(directory)).sort()){
    if(!(source==='local'?dateFile:batchName).test(name))continue
    const path=join(directory,name)
    const info=checkFile(path)
    if(source==='local'){
      const input=createReadStream(path,{encoding:'utf8'})
      for await(const line of createInterface({input,crlfDelay:Infinity}))if(line)yield line
    }else{
      if(info.size>maxSealed)throw Error('Oversize private batch')
      const bytes=readFileSync(path)
      if(!name.endsWith(checksum(bytes)+'.jwe'))throw Error('Archive checksum mismatch')
      yield bytes.toString('utf8')
    }
  }
}

// Only ciphertext travels from the project. Verify the content-addressed
// filename before saving, and skip files already downloaded. The next sync
// after an interruption can resume with no duplicate counters.
export async function download(directory,recipient,store,token){
  const prefix=demandPrefix(recipient)
  const dir=privateDirectory(directory)
  let cursor,added=0
  do{
    const page=await store.list({prefix,limit:1000,cursor,token})
    const missing=[]
    for(const file of page.blobs){
      if(!file.pathname.startsWith(prefix)||file.size>maxSealed)throw Error('Unexpected private blob')
      const name=file.pathname.slice(prefix.length).replace('/','-')
      if(!batchName.test(name))throw Error('Unexpected private blob path')
      const path=join(dir,name)
      if(!existsSync(path))missing.push({file,path})
    }
    // Limit memory and concurrent reads during a first sync after a launch.
    for(let i=0;i<missing.length;i+=6){
      await Promise.all(missing.slice(i,i+6).map(async({file,path})=>{
        const blob=await store.get(file.pathname,{access:'private',token,useCache:false})
        if(!blob||blob.statusCode!==200)throw Error('Private batch unavailable')
        const bytes=Buffer.from(await new Response(blob.stream).arrayBuffer())
        if(bytes.length!==file.size||!path.endsWith(checksum(bytes)+'.jwe'))throw Error('Private batch checksum mismatch')
        save(path,bytes)
        added++
      }))
    }
    if(!page.hasMore)break
    if(!page.cursor||page.cursor===cursor)throw Error('Cannot continue sync')
    cursor=page.cursor
  }while(cursor)
  return added
}

// Protect spreadsheet users from formulas, including employer names
// beginning with a plus sign. JSON retains the exact catalog names.
const field=value=>{
  if(typeof value==='number')return String(value)
  const text=/^\s*[=+@-]/.test(value)?"'"+value:value
  return '"'+text.replaceAll('"','""')+'"'
}
export function reportCSV(data){
  const lines=['source,week_utc,dimension,label,with_results,no_results,total']
  for(const {week,rows} of data.weeks)for(const [axis,label,found,empty] of rows){
    lines.push([data.source,week,axis,label,found,empty,found+empty].map(field).join(','))
  }
  return '\uFEFF'+lines.join('\r\n')+'\r\n'
}
export async function makeReport(owner,source){
  const data=await summarize(archive(owner[source],source),owner.key,source)
  const stem=join(owner.base,source+'.map-report.')
  save(stem+'html',reportHTML(data))
  save(stem+'csv',reportCSV(data))
  save(stem+'json',JSON.stringify(data,null,2)+'\n')
  return {data,html:stem+'html',csv:stem+'csv',json:stem+'json'}
}
// Synthetic sample for design reviews. This path never reads the owner
// directory, touches storage or merges fixtures into a live report.
export function demoReport(){
  const rows=[
    ['total','all',1425,155],
    ['role','Data engineer',280,15],['role','Product designer',205,10],['role','Nurse',140,15],
    ['role','Solutions engineer',95,35],['role','Account manager',70,10],['role','Teacher',55,0],
    ['country','ES',445,30],['country','US',410,40],['country','GB',195,35],['country','DE',80,15],
    ['city','Madrid · ES',140,10],['city','London · GB',105,25],['city','Sevilla · ES',40,20],
    ['market','Data engineer · ES',120,5],['market','Solutions engineer · GB',50,25],
    ['market','Teacher · US',25,0],['market','Product designer · ES',60,10],
    ['skill','Python',130,5],['skill','SQL',65,15],['skill','TypeScript',55,10],
    ['employer','Example Studio',45,10],['employer','Example Labs',30,5],
    ['mode','any',715,45],['mode','hybrid',195,30],['mode','remote',515,80],
    ['coverage','other',135,40],['latency','<100',910,100],['latency','100–299',370,40],
    ['latency','300–999',115,15],['latency','1000+',30,0]
  ]
  return {version:2,source:'demo',threshold:groupSize,weeks:['2026-11-30','2026-12-07','2026-12-14'].map((week,i)=>({
    week,rows:rows.map(([axis,label,f,e])=>[axis,label,f*(i+1),e*(i===0?2:1)])
  }))}
}

// A provider may expose settings to the running container but withhold them
// from its CLI. In that case the owner can pin the two public settings from
// the reviewed release. Pin the exact project, scope and recipient together.
// Never accept a pin in place of a conflicting live value or a storage token.
function targetName(project,scope){
  if(![project,scope].every(x=>typeof x==='string'&&/^[a-z0-9][a-z0-9-]{0,80}$/.test(x)))
    throw Error('Provide valid Vercel project and scope names')
  return scope+'/'+project
}
export function pinTarget(owner,project,scope,settings){
  const target=targetName(project,scope)
  const lines=settings.trim().split(/\r?\n/).sort()
  if(lines.length!==2||lines[0]!=='MAP_DEMAND_PUBLIC_KEY='+owner.recipient||lines[1]!=='MAP_DEMAND_STORAGE=blob')
    throw Error('Project and report recipient do not match')
  // Only a public-key fingerprint and the project name are saved locally.
  save(join(owner.base,'production-target.json'),JSON.stringify({target,prefix:demandPrefix(owner.recipient)})+'\n')
}
export function readerTarget(base,recipient,project,scope,env){
  const target=targetName(project,scope)
  const {MAP_DEMAND_STORAGE:storage,MAP_DEMAND_PUBLIC_KEY:key,BLOB_READ_WRITE_TOKEN:token}=env
  const mismatch=()=>{throw Error('Project and report recipient do not match')}
  // The CLI can emit empty strings for Sensitive values. A nonempty
  // conflicting value still fails even if the local pin is valid.
  if(!token||!recipient||(key&&key!==recipient)||(storage&&storage!=='blob'))mismatch()
  if(key&&storage)return 'live'
  const path=join(privateDirectory(base),'production-target.json')
  if(!existsSync(path)||checkFile(path).size>1024)mismatch()
  const pin=JSON.parse(readFileSync(path,'utf8'))
  if(pin.target!==target||pin.prefix!==demandPrefix(recipient))mismatch()
  return 'pinned'
}

// The download subprocess uses the operator's Vercel CLI session for this
// project only. The reader runs afterwards without any platform credentials.
// An unavailable sync must not present an old archive as fresh data.
function sync(owner,project,scope){
  targetName(project,scope)
  const sync=spawnSync('vercel',['env','run','-e','production','--project',project,'--scope',scope,'--',
    process.execPath,fileURLToPath(import.meta.url),'--download','--dir='+owner.base,'--recipient='+owner.recipient,'--project='+project,'--scope='+scope],
    {stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:600000,env:{...process.env,VERCEL_TELEMETRY_DISABLED:'1'}})
  const success=sync.stdout?.match(/downloaded=(\d+) target=(live|pinned)/)
  if(sync.status!==0||!success)throw Error('Could not sync private counts. Check Vercel CLI login and project access. Use --offline to inspect your last download.')
  if(success[2]==='pinned')console.log('Destino verificado con la configuración pública guardada en este equipo.')
  console.log('Nuevos lotes cifrados · '+success[1])
}

async function main(args){
  const has=k=>args.includes('--'+k)
  const option=k=>args.find(a=>a.startsWith('--'+k+'='))?.slice(k.length+3)
  const dir=resolve(option('dir')||defaultRoot)
  if(has('demo')){
    const filename=resolve(option('html')||join(dir,'demo.map-report.html'))
    if(!existsSync(dirname(filename)))mkdirSync(dirname(filename),{mode:0o700,recursive:true})
    writeFileSync(filename,reportHTML(demoReport()),exclusive)
    return console.log('Ejemplo simulado · '+filename)
  }
  if(has('download')){
    // Keep the storage token out of command lines and the supplied public
    // value out of the report. Never upload an owner key to Vercel.
    const token=process.env.BLOB_READ_WRITE_TOKEN
    const recipient=option('recipient')
    const source=readerTarget(dir,recipient,option('project'),option('scope'),process.env)
    const count=await download(folder(privateDirectory(dir),'production'),recipient,await import('@vercel/blob'),token)
    return console.log('downloaded='+count+' target='+source)
  }
  if(!has('init')&&!existsSync(join(dir,'map-owner.pem')))throw Error('Run npm run metrics:init on the owner machine first')
  const owner=prepareOwner(dir)
  if(has('public-value'))return console.log(owner.recipient)
  if(has('init')||has('public'))return console.log('MAP_DEMAND_PUBLIC_KEY='+owner.recipient)
  const source=has('local')?'local':'production'
  const project=option('project')||process.env.MAP_REPORT_PROJECT||'',scope=option('scope')||process.env.MAP_REPORT_SCOPE||''
  if(option('pin-source')){
    pinTarget(owner,project,scope,readFileSync(option('pin-source'),'utf8'))
    return console.log('Destino de producción guardado para '+scope+'/'+project+'.')
  }
  if(source==='production'&&!has('offline'))sync(owner,project,scope)
  const report=await makeReport(owner,source)
  console.log(source==='local'?'Pruebas locales':has('offline')?'Producción · archivo sin sincronizar':'Producción · sincronizado')
  if(!report.data.weeks.length)console.log('Aún no hay grupos completos de '+groupSize+' búsquedas.')
  console.log([report.html,report.csv,report.json].join('\n'))
  if(has('open')){
    const mac=process.platform==='darwin'
    const result=spawnSync(mac?'open':'xdg-open',mac?['-a','Google Chrome',report.html]:[report.html],{stdio:'ignore'})
    if(result.status!==0)console.log('Abre el archivo HTML en tu navegador.')
  }
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main(process.argv.slice(2)).catch(error=>{
    // Never print a platform error, token, decrypted payload or query.
    const text=error.message||''
    const safe=/^(Provide valid Vercel|Restore the original|A report input|Use an owner-only|Use the map owner|Keep owner files|Unreadable private|Could not sync|Project and report|Run npm run metrics|Archive checksum)/
    console.error(safe.test(text)?text:'Cannot prepare private report. Check owner files, storage and permissions.')
    process.exitCode=1
  })
}
