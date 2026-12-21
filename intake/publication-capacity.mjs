// The fast lane carries eligible boards until the registry has admitted
// them. Bound that cumulative edition separately from a single import,
// an ATS request, an MCP batch, or the number of receipts in a web form.
export const maxPublishedBoards=160
export const maxBoardPostings=500
export const maxPublishedPostings=12500
export const communityIndexBytes=64*1024

// Leave room for one complete, as yet unread board. Count UTF-8 bytes,
// including JSON escaping. Reserve the full profile route, all optional
// artwork fields, commas and the public edition header. The publisher
// checks the final encoded size independently before signing.
export function publicationFull(sources){
  if(sources.length>=maxPublishedBoards)return true
  let postings=0,bytes=128
  for(const s of sources){
    if(!Number.isSafeInteger(s.n)||s.n<1||s.n>maxBoardPostings)return true
    postings+=s.n
    bytes+=1+Buffer.byteLength(JSON.stringify({
      board:s.url,domain:s.linked?s.domain??null:null,name:s.name,
      matches:s.n,countries:9999,org:'0'.repeat(20),
      profile:{path:'/map/company/'+'x'.repeat(67),logo:'/map-assets/'+'0'.repeat(24)+'-initials.webp',
        inset:false,accent:'#ffffff'}
    }))
  }
  return postings+maxBoardPostings>maxPublishedPostings||bytes+4096>communityIndexBytes
}
