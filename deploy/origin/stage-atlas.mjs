// Produce an isolated static site outside the repository. No wrangler config,
// Pages Functions, scripts, databases, access tokens or account metadata go
// into the upload. A previously checked release can be re-staged offline.
import {copyFileSync,constants,lstatSync,mkdirSync,mkdtempSync,readFileSync as read,readdirSync,writeFileSync as write} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {sha} from '../../experiments/terrain/world-grid.mjs'

const [input,receipt]=process.argv.slice(2)
assert(input&&receipt,'Usage: stage-atlas.mjs atlas-folder verification.json')
const {release,bytes,assets}=JSON.parse(read(receipt))
assert(/^[a-f0-9]{24}$/.test(release))
const dir=resolve(input,'public',release)
assert(lstatSync(dir).isDirectory())
const meta=read(join(dir,'manifest.json'))
assert.equal(sha(meta).slice(0,24),release)
const {files}=JSON.parse(meta)
assert(files.length===assets-1&&assets+2<20000,'Asset count exceeds the static site budget')
const root=mkdtempSync(join(tmpdir(),'map-atlas-')),site=join(root,'site')
mkdirSync(join(site,release),{recursive:true})
let total=0
for(const [name,n,digest] of [...files,['manifest.json',meta.length,sha(meta)]]){
  assert(/^(?:[tr]-\d+\.bin|g-\d+-\d+\.bin|times\.jsonl\.gz|manifest\.json)$/.test(name))
  const src=join(dir,name),dest=join(site,release,name)
  assert(lstatSync(src).isFile()&&n<=24*1024*1024)
  copyFileSync(src,dest,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
  const data=read(dest)
  assert(data.length===n&&sha(data)===digest,'Modified static object')
  total+=n
}
assert.equal(total,bytes)
assert.equal(readdirSync(join(site,release)).length,assets)
// Public, non-personal, content-addressed data. CORS reads are anonymous.
// Keep the browser from applying a second decompression pass. The archive
// reader opens gzip members after HTTPS transfer, without custom headers.
write(join(site,'_headers'),'/'+release+'/*\n'+[
  'Access-Control-Allow-Origin: *',
  'Cross-Origin-Resource-Policy: cross-origin',
  'Cache-Control: public, max-age=31536000, immutable, no-transform',
  'Referrer-Policy: no-referrer',
  'X-Robots-Tag: noindex',
  'X-Content-Type-Options: nosniff',
  "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'"
].map(line=>'  '+line+'\n').join(''))
write(join(site,'404.html'),'<!doctype html><meta name="robots" content="noindex"><title>Missing map data</title>Map data unavailable.\n')
console.log(JSON.stringify({root,site,bytes,assets,release,manifest:sha(meta)}))
