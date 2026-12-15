// Small, dependency-free primitives for build outputs, posters and keys.
// Importing them must never open the live catalog or start a search worker.
import {createHash,randomUUID} from 'node:crypto'
import {writeFileSync,renameSync,rmSync} from 'node:fs'

export const digest=value=>createHash('sha256').update(value).digest('hex').slice(0,24)

// Keep the temporary file on the same volume so readers see either complete
// version. A failed write must never remove the previous artifact.
export function atomic(file,bytes){
  const tmp=file+'.'+randomUUID()+'.tmp'
  try{
    writeFileSync(tmp,bytes,{flag:'wx'})
    renameSync(tmp,file)
  }finally{rmSync(tmp,{force:true})}
}
