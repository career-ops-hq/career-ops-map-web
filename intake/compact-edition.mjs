// Keep links from a fast board admission when the postings first enter the
// complete catalog. This is a private build step. It never writes the active
// selector and neither the intake inbox nor the receipts go into the image.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {constants,copyFileSync,createReadStream,existsSync,lstatSync,mkdtempSync,
  readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {edition} from '../map-edition.mjs'
import {indexCommunity} from './compact-index.mjs'
import {validateProfile} from './compact-profile.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const hex=/^[a-f0-9]{64}$/
const dataFiles=['catalog','cities','brands']
const digestFile=async path=>{
  const hash=createHash('sha256')
  assert(lstatSync(path).isFile())
  for await(const bytes of createReadStream(path))hash.update(bytes)
  return {bytes:statSync(path).size,sha256:hash.digest('hex')}
}

function checkedGroups(groups,receipt){
  assert(Array.isArray(groups)&&groups.length>0&&groups.length===receipt.companies)
  const ids=new Set(),normalized=[]
  for(const {profile,postings} of groups){
    validateProfile(profile)
    assert(Array.isArray(postings)&&postings.length>0)
    for(const {id} of postings){
      assert(/^jc_[a-f0-9]{24}$/.test(id)&&!ids.has(id),'Duplicate or invalid posting reference')
      ids.add(id)
    }
    normalized.push({profile,postings:[...postings].sort((a,b)=>a.id.localeCompare(b.id,'en'))})
  }
  assert.equal(ids.size,receipt.added)
  assert.equal(sha([...ids].sort().join('\n')),receipt.references,'Community rows differ from the accepted catalog')
  return normalized.sort((a,b)=>a.profile.id.localeCompare(b.profile.id,'en'))
}

function cleanIndex(path){
  for(const suffix of ['-wal','-shm','-journal'])assert(!existsSync(path+suffix),'Unsealed SQLite input')
}

// The caller supplies the accepted manifest digest, the set of stable posting
// references already checked against the second reader and an unused output
// directory. Never use row numbers from an earlier edition.
export async function compactEdition({source,output,receipt,groups}){
  assert(hex.test(receipt.manifest)&&hex.test(receipt.catalog)&&hex.test(receipt.references))
  const root=resolve(source),dest=resolve(output)
  assert(realpathSync(root)===root&&realpathSync(dest)===dest&&root!==dest)
  assert.match(receipt.edition,/^[a-f0-9]{24}$/)
  const raw=join(root,receipt.edition),path=join(raw,'manifest.json')
  assert.equal(realpathSync(path),path)
  assert.equal(sha(readFileSync(path)),receipt.manifest)
  const original=edition(receipt.edition,root+'/'),m=original.manifest
  assert(!m.intake&&!m.community&&m.hash===receipt.catalog&&m.listed===receipt.listed)
  const records=checkedGroups(groups,receipt)
  const inputs=sha(JSON.stringify(['community-v1',m.inputs,receipt.manifest,records]))
  // Use refresh-catalog's normal identity formula. Profile or artwork changes
  // therefore invalidate the bundle without changing the MCP catalog digest.
  const id=sha(JSON.stringify([1,m.hash,inputs,m.parent])).slice(0,24)
  const destination=join(dest,id)
  assert(!existsSync(destination))
  const tmp=mkdtempSync(join(dest,'.community-'))
  try{
    for(const name of dataFiles){
      cleanIndex(original[name])
      assert.equal(realpathSync(original[name]),original[name])
      const target=join(tmp,name+'.sqlite')
      copyFileSync(original[name],target,constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL)
      assert.deepEqual(await digestFile(target),m.files[name])
    }
    const slugs=join(tmp,'slugs.json')
    copyFileSync(original.slugs,slugs,constants.COPYFILE_EXCL)
    assert.equal(sha(readFileSync(slugs)),m.slugs)
    const brandsFile=join(tmp,'brands.sqlite')
    const catalog=new DatabaseSync(join(tmp,'catalog.sqlite'),{readOnly:true})
    let stats,brands
    try{
      brands=new DatabaseSync(brandsFile)
      assert.equal(brands.prepare('select id from edition').get().id,receipt.edition)
      const health=JSON.parse(catalog.prepare('select json from metadata').get().json)
      assert(health.seal===m.hash&&health.total===m.listed&&health.built===m.built)
      stats=indexCommunity(brands,catalog,records)
      assert.equal(stats.companies,receipt.companies)
      assert.equal(stats.postings,receipt.added)
      assert.equal(brands.prepare('update edition set id=? where id=?').run(id,original.id).changes,1)
      assert.equal(brands.prepare('pragma quick_check').get().quick_check,'ok')
    }finally{brands?.close();catalog.close()}
    cleanIndex(brandsFile)
    const files={...m.files,brands:await digestFile(brandsFile)}
    const community={schema:1,companies:stats.companies,postings:stats.postings}
    const manifest={...m,id,inputs,files,community}
    const bytes=JSON.stringify(manifest,null,2)+'\n'
    assert.equal(sha(readFileSync(path)),receipt.manifest)
    writeFileSync(join(tmp,'manifest.json'),bytes,{flag:'wx',flush:true})
    renameSync(tmp,destination)
    return {id,manifest:sha(bytes),catalog:m.hash,listed:m.listed,community}
  }finally{rmSync(tmp,{force:true,recursive:true})}
}
