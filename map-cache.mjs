// Inputs (the selected edition, reviews and approved marks) stay in data/.
// Only derived files and temporary writes follow MAP_CACHE_DIR.
import {join} from 'node:path'

export function cachePath(relative){
  return join(process.env.MAP_CACHE_DIR||'data',relative)
}
