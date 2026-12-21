// The inbox can keep accepting links while a new primary is prepared.
// Only a single process may advance the published *edition*. A separate
// SQLite database gives us an OS-backed lock released even on a crash.
// Never hold a transaction on the live inbox or the search indexes here.
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'

export function lockPublisher(directory){
  const lease=new DatabaseSync(join(directory,'publisher-lock.sqlite'),{timeout:0})
  try{lease.exec('BEGIN IMMEDIATE')}
  catch{
    lease.close()
    throw Error('A publisher already owns this directory')
  }
  return ()=>lease.close()
}
