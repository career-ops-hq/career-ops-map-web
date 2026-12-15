// An external rewrite adds a second cache in front of the origin. A media
// probe (e.g. the first two bytes on Safari) must never be reused as the
// complete recording or as the answer to a different Range request.
// Keep the browser cache for the immutable file. Disable shared caches at
// both hops, including the outer one after Vercel has consumed its header.
export function sendAudio(req,res,ext,file,hash){
  res.setHeader('Content-Type',ext==='webm'?'audio/webm':'audio/mp4')
  res.setHeader('Accept-Ranges','bytes')
  res.setHeader('Vercel-CDN-Cache-Control','no-store')
  res.setHeader('CDN-Cache-Control','no-store')
  res.setHeader('Cache-Control',hash?'private, max-age=31536000, immutable':'private, max-age=86400')
  // Only a URL with a verified content hash has a strong validator. If the
  // player resumes a different revision, send a complete recording.
  const etag=hash?'"'+hash+'"':null
  if(etag)res.setHeader('ETag',etag)
  const validator=req.headers['if-range']
  const range=req.method==='GET'&&(!validator||validator===etag)&&req.headers.range
  let start=0,end=file.length-1
  if(range){
    // Endpoints in Content-Range are inclusive. Support open ranges and
    // suffix probes without encoding or recompressing these media bytes.
    const m=/^bytes=(\d*)-(\d*)$/i.exec(range)
    if(m){
      start=m[1]?Number(m[1]):Math.max(0,file.length-Number(m[2]))
      if(m[1]&&m[2])end=Math.min(end,Number(m[2]))
    }
    if(!m||(!m[1]&&!m[2])||start>end){
      res.writeHead(416,{'Content-Range':'bytes */'+file.length,'Cache-Control':'no-store'})
      return res.end()
    }
    res.statusCode=206
    res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+file.length)
  }
  res.setHeader('Content-Length',end-start+1)
  res.end(req.method==='HEAD'?undefined:file.subarray(start,end+1))
}
