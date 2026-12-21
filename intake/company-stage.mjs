// Isolate a reviewed brand inventory before refresh-catalog fingerprints it.
// The base is the last release. Only profile files named by the approved
// identity can cross from the pilot to the new working directory.
import {constants,cpSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,sep} from 'node:path'
import {digest} from '../artifacts.mjs'
import {sha} from '../catalog-source.mjs'
import {carryReviewedCompanies} from './company-carry.mjs'

const check=value=>{if(!value)throw Error()}
const fields=['identities','approved','verified']

function read(path,maxSize){
  const stat=lstatSync(path)
  check(stat.isFile()&&stat.size>0&&stat.size<=maxSize)
  return readFileSync(path)
}
function inventory(root){
  return Object.fromEntries(fields.map(key=>[key,JSON.parse(read(join(root,key+'.json'),32*1024*1024))]))
}

// Never use a filename supplied by an employer, the chart or an asset provider.
function transfer({id,name,domain,slug},approval,profiles,output){
  const token=digest(domain)
  const from=join(profiles,token),to=join(output,token)
  check(lstatSync(from).isDirectory())
  const bytes=read(join(from,'profile.json'),128*1024)
  const p=JSON.parse(bytes)
  check(p.id==='board:'+id&&p.domain===domain&&p.resolved===domain&&p.name===name&&p.slug===slug)
  const files=[['profile.json',bytes]]
  check(p.assets?.logo&&approval.bio===!!p.description&&approval.banner===!!p.assets['banner-0'])
  check(!!approval.initials===(p.assets.logo.kind==='initials'))
  for(const [role,meta] of Object.entries(p.assets)){
    check(['logo','brandmark','banner-0'].includes(role))
    if(role==='logo'&&meta.kind==='initials'){
      check(Object.keys(meta).length===1)
      continue
    }
    const filename=role+'.webp'
    check(meta.filename===filename)
    const image=read(join(from,filename),8*1024*1024)
    check(image.length===meta.bytes&&image.length>=20&&image.readUInt32LE(4)===image.length-8&&
      image.toString('ascii',0,4)==='RIFF'&&image.toString('ascii',8,12)==='WEBP')
    files.push([filename,image])
  }
  const prior=lstatSync(to,{throwIfNoEntry:false})
  if(prior)check(prior.isDirectory())
  else mkdirSync(to,{mode:0o700})
  for(const [filename,data] of files){
    const path=join(to,filename)
    // An existing domain must be byte-identical. Changing artwork is a
    // separate operation with its own approval and spending rules.
    if(prior)check(read(path,data.length).equals(data))
    else writeFileSync(path,data,{flag:'wx',mode:0o600})
  }
  return files.map(([name,data])=>[token,name,sha(data)])
}

/**
 * stageCompanyProfiles is for a trusted, offline operator. Use the selection
 * from publishedCompanies, and immutable input roots. Only the caller may
 * move the result into an isolated build. Never point it at a serving app.
 */
export function stageCompanyProfiles({base,reviewed,selected,parent}){
  let dir
  try{
    check([base,reviewed,parent].every(isAbsolute))
    const destination=realpathSync(parent)
    const profiles=realpathSync(join(base,'profiles'))
    const reviewedProfiles=realpathSync(join(reviewed,'profiles'))
    for(const root of [profiles,reviewedProfiles,realpathSync(base),realpathSync(reviewed)])
      check(destination!==root&&!destination.startsWith(root+sep))
    const old=inventory(base)
    check(Array.isArray(selected))
    const next=selected.length?carryReviewedCompanies({base:old,reviewed:inventory(reviewed),selected}):old
    dir=mkdtempSync(join(destination,'.company-stage-'))
    const output=join(dir,'profiles')
    // Some editions share an immutable profiles directory. Materialize the
    // root and refuse nested links before adding a single file to the copy.
    cpSync(profiles,output,{recursive:true,mode:constants.COPYFILE_FICLONE,
      filter:src=>{const stat=lstatSync(src);check(stat.isFile()||stat.isDirectory());return true}})
    const files=[]
    const approvals=new Map(next.approved.map(row=>[row.domain,row]))
    for(const company of selected)
      files.push(...transfer(company,approvals.get(company.domain),reviewedProfiles,output))
    for(const key of fields){
      const bytes=JSON.stringify(next[key],null,2)+'\n'
      writeFileSync(join(dir,key+'.json'),bytes,{flag:'wx',mode:0o600})
      files.push([key,sha(bytes)])
    }
    return {dir,selected:selected.length,added:next.identities.length-old.identities.length,
      proof:sha(JSON.stringify(files))}
  }catch{
    if(dir)rmSync(dir,{recursive:true,force:true})
    throw Error('Could not stage reviewed company profiles')
  }
}
