// Keep search phrases out of HTTP request targets (including suggestion
// reads). Both local previews and the public origin use the same form POST.
// GET remains available to tools and older tabs and never carries counters.
export async function searchForm(req,site){
  const headers=req.headers
  const allowed=site||'http://'+headers.host
  if(headers.origin!==allowed||
      (!site&&headers['sec-fetch-site']&&headers['sec-fetch-site']!=='same-origin'))return {status:403}
  if(headers['content-encoding']||
      !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']||''))return {status:415}
  const limit=16384
  if(Number(headers['content-length'])>limit)return {status:413}
  let size=0
  const pieces=[]
  for await(const piece of req){
    size+=Buffer.byteLength(piece)
    if(size>limit)return {status:413}
    pieces.push(Buffer.from(piece))
  }
  // URLSearchParams handles percent-encoding, including an escaped # or &.
  // Leave search-specific validation to the same functions used by GET.
  return {params:new URLSearchParams(Buffer.concat(pieces).toString('utf8'))}
}
