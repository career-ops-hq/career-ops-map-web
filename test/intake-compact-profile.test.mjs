import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {createCanvas} from '@napi-rs/canvas'
import {projectProfile,validateProfile} from '../intake/compact-profile.mjs'
import {kitReader,profileSlug} from '../intake/company-kit.mjs'
import {boardId} from '../search-parts.mjs'

const url='https://jobs.ashbyhq.com/AmberOak'
const source=Object.freeze({url,brandKey:'board:'+hash('sha256',url),name:'Ámber & Oak',
  domain:'amber.example',linked:false,key:'internal-key',ref:'private-reference'})
const linkedin='https://www.linkedin.com/company/amber-oak/'
const metadata={colors:['#1734ab','#fe894a'],bio:'We make maps.',indexed:'2026-03-07T08:13:59Z',linkedin,
  request:'private-request',origin:'https://private.example/art?token=unpublished'}
const privateIcon='7'.repeat(24)
const pathFor=(file,bytes)=>'/map-assets/'+hash('sha256',bytes).slice(0,24)+'-'+file

function art(width,height,fill,padding=0,quality=88){
  const canvas=createCanvas(width,height)
  const ctx=canvas.getContext('2d')
  ctx.fillStyle=fill
  ctx.fillRect(padding,padding,width-2*padding,height-2*padding)
  return canvas.toBuffer('image/webp',quality)
}
const icon=art(96,96,'#2976ab',12)
const wordmark=art(300,90,'white',10)
const banner=art(540,180,'#d94a17')

function inbox(t,legacy=false){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('CREATE TABLE mark(domain TEXT PRIMARY KEY,id TEXT,bytes BLOB,origin TEXT)')
  if(!legacy)db.exec('CREATE TABLE kit(board TEXT PRIMARY KEY,domain TEXT,name TEXT,metadata TEXT,wordmark BLOB,banner BLOB);'+
    'CREATE TABLE board_mark(board TEXT PRIMARY KEY,name TEXT,wordmark BLOB);'+
    'CREATE TABLE board_site(board TEXT PRIMARY KEY,domain TEXT,name TEXT,bio TEXT,linkedin TEXT);'+
    'CREATE TABLE board_intro(board TEXT PRIMARY KEY,name TEXT,bio TEXT);'+
    'CREATE TABLE brand_binding(board TEXT PRIMARY KEY,name TEXT,domain TEXT,employer TEXT)')
  return db
}
function prepared(t){
  const db=inbox(t)
  const {brandKey,domain,name}=source
  db.prepare('INSERT INTO mark VALUES(?,?,?,?)').run(brandKey,privateIcon,icon,'private-provider')
  db.prepare('INSERT INTO kit VALUES(?,?,?,?,?,?)').run(brandKey,domain,name,JSON.stringify(metadata),wordmark,banner)
  db.exec('PRAGMA query_only=ON')
  return db
}

test('one read-only projection matches the published kit, including all three immutable images',t=>{
  const db=prepared(t)
  // Check the read-only guard, row writes (including rollbacks) and DDL.
  const state=db.prepare('SELECT total_changes() AS writes, schema_version, query_only FROM pragma_schema_version, pragma_query_only')
  const before=state.get()
  assert.equal(before.query_only,1)
  const assets=[]
  const {card,fields}=kitReader(db)(source,(file,bytes)=>{
    const path=pathFor(file,bytes)
    assets.push({path,body:bytes.toString('base64')})
    return path
  })
  assert.match(card.logo,/^\/map\/intake\//)
  const profile=projectProfile(db,source)
  const id=boardId(source),{name,brandKey}=source
  assert.deepEqual(profile,{id,name,brandKey,slug:profileSlug(name,id),card:{...card,logo:fields.logo},fields,assets})
  assert.equal(assets.length,3)
  assert.equal(profile.card.brand.darkMark,true)
  assert.equal(profile.fields.domain,source.domain)
  assert.equal(profile.fields.linkedin,linkedin)
  assert.equal(profile.fields.indexed,'2026-03-07')
  assert.deepEqual(profile.fields.colors,metadata.colors)
  assert.equal(profile.fields.bio,metadata.bio)
  assert.equal(profile.slug,'amber-oak-'+id.slice(0,8))
  assert.equal(validateProfile(profile),profile)
  const text=JSON.stringify(profile)
  for(const secret of [url,source.ref,source.key,privateIcon,'private-','/map/intake/','?token='])
    assert(!text.includes(secret))
  assert.deepEqual(validateProfile(JSON.parse(text)),profile)
  assert.deepEqual(projectProfile(db,source),profile)
  assert.deepEqual(state.get(),before)
})

test('old inboxes and unavailable artwork keep a safe profile without a domain claim',t=>{
  for(const broken of [false,true]){
    const db=inbox(t,true)
    if(broken)db.prepare('INSERT INTO mark VALUES(?,?,?,?)').run(source.brandKey,privateIcon,Buffer.from('bad'),'board')
    db.exec('PRAGMA query_only=ON')
    const p=projectProfile(db,source)
    assert.equal(p.assets.length,1)
    assert.match(p.fields.logo,/^\/map-assets\/[a-f0-9]{24}-initials\.webp$/)
    assert.equal(p.fields.logo,p.card.logo)
    assert.equal(p.card.community,true)
    assert.equal(p.card.org,p.id)
    assert.deepEqual(p.fields.colors,[])
    assert.equal(p.fields.bio,'')
    assert(!Object.hasOwn(p.fields,'domain'))
    assert.equal(validateProfile(p),p)
    assert.equal(projectProfile(db,{...source,linked:true}).fields.domain,source.domain)
  }
})

test('public board copy, verified website and sampled colors retain their own provenance',t=>{
  const db=inbox(t)
  const {brandKey,name,domain}=source
  db.prepare('INSERT INTO board_intro VALUES(?,?,?)').run(brandKey,name,'A public board introduction.')
  db.prepare('INSERT INTO board_mark VALUES(?,?,?)').run(brandKey,name,icon)
  db.prepare('INSERT INTO board_site VALUES(?,?,?,?,?)').run(brandKey,domain,name,'We design maps.',linkedin)
  db.exec('PRAGMA query_only=ON')
  const board=projectProfile(db,{...source,domain:null})
  assert.equal(board.fields.fromBoard,true)
  assert.equal(board.fields.domain,undefined)
  assert.equal(board.fields.derived,true)
  assert(board.fields.colors.length)
  assert.equal(board.assets.length,2)
  assert.match(board.card.brand.mark,/-brandmark\.webp$/)
  const home=projectProfile(db,source)
  assert.equal(home.fields.fromBoard,undefined)
  assert.equal(home.fields.fromWebsite,true)
  assert.equal(home.fields.linkedin,linkedin)
  assert.equal(home.fields.domain,domain)
})

test('a board-only lossless tile retains sampled colors and a visible inset',t=>{
  const db=inbox(t,true)
  const bytes=art(96,96,'#284bb3',15,100)
  db.prepare('INSERT INTO mark VALUES(?,?,?,?)').run(source.brandKey,privateIcon,bytes,'board')
  db.exec('PRAGMA query_only=ON')
  const p=projectProfile(db,source)
  assert.equal(p.fields.derived,true)
  assert.equal(p.fields.inset,true)
  assert.equal(p.card.brand.inset,true)
  assert.equal(p.fields.domain,undefined)
  assert.deepEqual(p.assets,[{path:pathFor('logo.webp',bytes),body:bytes.toString('base64')}])
  rejectEach(p,{
    removed:p=>delete p.fields.derived,
    invented:p=>p.fields.colors.push('#080808'),
    mismatched:p=>p.card.brand.inset=p.fields.inset=false
  })
})

test('only the sealed board selects its kit, even for an employer with several portals',t=>{
  const db=prepared(t)
  const next='https://jobs.ashbyhq.com/Other'
  const other={...source,url:next,brandKey:'board:'+hash('sha256',next)}
  assert.throws(()=>projectProfile(db,{...source,url:next}))
  assert.throws(()=>projectProfile(db,{...source,brandKey:other.brandKey}))
  const forged=projectProfile(db,{...other,kitOwner:source.brandKey,kitName:source.name})
  assert.equal(forged.fields.domain,undefined)
  assert.equal(forged.fields.bio,'')
  assert.equal(forged.assets.length,1)
  assert.notEqual(forged.id,boardId(source))
  for(const change of [{name:'Different'}, {domain:'elsewhere.example'}]){
    const p=projectProfile(db,{...source,...change})
    assert.equal(p.fields.bio,'')
    assert.equal(p.fields.banner,undefined)
    assert.equal(p.fields.domain,undefined)
  }
})

test('only an exact private binding can reuse the artwork of another portal',t=>{
  const db=inbox(t)
  const {brandKey,name,domain}=source
  const employer='Ámber & Oak Group'
  const owner='board:'+hash('sha256','https://jobs.lever.co/AmberOak')
  db.prepare('INSERT INTO kit VALUES(?,?,?,?,?,?)').run(owner,domain,employer,JSON.stringify(metadata),wordmark,banner)
  db.prepare('INSERT INTO brand_binding VALUES(?,?,?,?)').run(brandKey,name,domain,employer)
  db.prepare('INSERT INTO mark VALUES(?,?,?,?)').run(brandKey,privateIcon,icon,'private-provider')
  db.exec('PRAGMA query_only=ON')
  const p=projectProfile(db,{...source,domain:null})
  assert.equal(p.id,boardId(source))
  assert.equal(p.name,name)
  assert.equal(p.fields.bio,metadata.bio)
  assert.equal(p.fields.domain,domain)
  assert.equal(p.assets.length,3)
  assert(!JSON.stringify(p).includes(owner))
  const other=projectProfile(db,{...source,name:'Namesake'})
  assert.equal(other.fields.domain,undefined)
  assert.equal(other.fields.bio,'')
  assert.match(other.card.logo,/-initials\.webp$/)
})

function checkBio(t,{kit,website,board},expected,origin){
  const db=inbox(t)
  const {brandKey,domain,name}=source
  if(kit!==undefined)db.prepare('INSERT INTO kit VALUES(?,?,?,?,?,?)')
    .run(brandKey,domain,name,JSON.stringify({bio:kit}),null,null)
  if(website!==undefined)db.prepare('INSERT INTO board_site VALUES(?,?,?,?,?)').run(brandKey,domain,name,website,null)
  if(board!==undefined)db.prepare('INSERT INTO board_intro VALUES(?,?,?)').run(brandKey,name,board)
  db.exec('PRAGMA query_only=ON')
  const {fields}=projectProfile(db,source)
  assert.equal(fields.bio,expected)
  assert.equal(fields.fromWebsite,origin==='website'?true:undefined)
  assert.equal(fields.fromBoard,origin==='board'?true:undefined)
}

for(const [origin,limit] of [['kit',800],['website',400],['board',400]]){
  test(origin+' bio stops before a surrogate pair split at '+limit+' UTF-16 units',t=>{
    const prefix='a'.repeat(limit-1)
    checkBio(t,{[origin]:prefix+'🌐after'},prefix,origin)
    // Dropping a split pair can expose a space below the normal clipping limit.
    const short='b'.repeat(limit-2)
    checkBio(t,{[origin]:short+' \t 🌐after'},short,origin)
  })

  test(origin+' bio keeps an exact fit and a normal space at the limit',t=>{
    const fit='a'.repeat(limit-2)+'🌐'
    checkBio(t,{[origin]:fit},fit,origin)
    checkBio(t,{[origin]:' \t '+fit+'after'},fit,origin)
    const prefix='b'.repeat(limit-1)
    checkBio(t,{[origin]:prefix+'   after'},prefix+' ',origin)
  })

  test(origin+' bio filters the entire input before clipping',t=>{
    checkBio(t,{[origin]:'a'.repeat(limit)+' contact@private.example'},'')
    // Whitespace normalization can expose a contact that the raw text hid.
    checkBio(t,{[origin]:'a'.repeat(limit-12)+' 1234\t56789🌐after'},'')
  })
}

test('malformed kit text is discarded before clipping and only the selected source is credited',t=>{
  // JSON preserves lone surrogates that a direct SQLite text binding replaces.
  for(const kit of ['a\ud800b','\udc00','a'.repeat(800)+'\ud800'])
    checkBio(t,{kit},'')
  checkBio(t,{kit:'\ud800',website:'Public site.',board:'Public board.'},'Public site.','website')
  checkBio(t,{kit:'\udc00',website:'<private>',board:'Public board.'},'Public board.','board')
})

test('the text boundary preserves ordinary punctuation and a bio cut mid-sentence',t=>{
  const db=inbox(t)
  const name='Synthetic Data: Design',bio='Our metadata: '+'x'.repeat(785)+' and more.'
  db.prepare('INSERT INTO kit VALUES(?,?,?,?,?,?)').run(source.brandKey,source.domain,name,JSON.stringify({bio}),null,null)
  db.exec('PRAGMA query_only=ON')
  const p=projectProfile(db,{...source,name})
  assert.equal(p.fields.bio,bio.slice(0,800))
  assert(p.fields.bio.endsWith(' '))
  assert.equal(p.name,name)
  const unicode=projectProfile(db,{...source,name:'星雲'})
  assert.equal(unicode.slug,'employer-'+p.id.slice(0,8))
  assert.notEqual(unicode.fields.logo,p.fields.logo)
})

test('untrusted source extensions cannot supply a domain, execute code or leak a request',t=>{
  const db=inbox(t,true)
  db.exec('PRAGMA query_only=ON')
  for(const raw of [url+'?token=private',url+'#private','https://user@jobs.ashbyhq.com/AmberOak']){
    const invalid={...source,url:raw,brandKey:'board:'+hash('sha256',raw)}
    assert.throws(()=>projectProfile(db,invalid),error=>!error.message.includes(raw))
  }
  assert.throws(()=>projectProfile(db,{...source,linked:'false'}))
  let touched=0
  const extension={...source,get privateState(){touched++}}
  assert.equal(projectProfile(db,extension).fields.domain,undefined)
  Object.defineProperty(extension,'name',{get(){touched++;return source.name}})
  assert.throws(()=>projectProfile(db,extension))
  assert.equal(touched,0)
})

function rejectEach(original,changes){
  for(const [label,change] of Object.entries(changes)){
    const p=structuredClone(original)
    change(p)
    assert.throws(()=>validateProfile(p),label)
  }
}

test('identity, display fields and card must agree in the serialized profile',t=>{
  const original=projectProfile(prepared(t),source)
  rejectEach(original,{
    id:p=>p.id='0'.repeat(20),brandKey:p=>p.brandKey='board:'+'0'.repeat(64),
    truncated:p=>p.brandKey=p.brandKey.slice(0,-1),org:p=>p.card.org='0'.repeat(20),
    slug:p=>p.slug='unrelated',name:p=>p.name='Different',community:p=>p.card.community=false,
    accent:p=>p.card.brand.accent=p.fields.accent='#123456',inset:p=>p.card.brand.inset=!p.fields.inset,
    darkMark:p=>p.card.brand.darkMark=false,missingMark:p=>delete p.card.brand.mark,
    colors:p=>p.fields.colors.push('#abc'),excess:p=>p.fields.colors=Array(13).fill('#123456'),
    derived:p=>p.fields.derived=true,invalidDate:p=>p.fields.indexed='2026-02-31',
    boardAndSite:p=>p.fields.fromWebsite=p.fields.fromBoard=true,
    empty:p=>p.fields.bio=null,tooLong:p=>p.fields.bio='a'.repeat(801),
    local:p=>p.card.logo='/map/intake/'+privateIcon+'.webp',foreign:p=>p.fields.banner=url,
    link:p=>p.fields.linkedin='https://other.example/company/amber',
    credentials:p=>p.fields.linkedin='https://private@www.linkedin.com/company/amber',
    query:p=>p.fields.linkedin=linkedin+'?ref=private',
    boardDomain:p=>p.fields.domain='jobs.ashbyhq.com',badDomain:p=>p.fields.domain='bad.example/job',
    text:p=>p.fields.bio='Visit '+url,mail:p=>p.fields.bio='contact@private.example',
    privatePath:p=>p.fields.bio='/map/intake/private.webp',markup:p=>p.fields.bio='<p>unsafe</p>',
    unpaired:p=>p.fields.bio='a'.repeat(799)+'\ud83c',encoded:p=>p.fields.bio='data:text/plain;base64,SGVsbG8=',
    token:p=>p.fields.bio='token=private',unusedSpace:p=>p.fields.bio='A trailing space ',
    bareLink:p=>p.fields.bio='See jobs.ashbyhq.com/AmberOak',
    auth:p=>p.fields.bio='Authorization: Bearer synthetic-only',
    route:p=>p.fields.bio='Image:/map/intake/private.webp',
    unsafeName:p=>{p.name=url;p.slug=profileSlug(p.name,p.id)}
  })
})

test('unknown, hidden and executable properties cannot cross the public boundary',t=>{
  const original=projectProfile(prepared(t),source)
  let calls=0
  rejectEach(original,{
    receipt:p=>p.ref=source.ref,card:p=>p.card.identity=p.id,verification:p=>p.card.brand.verified=true,
    seo:p=>p.fields.seo=true,extraAsset:p=>p.assets[0].url=url,hidden:p=>Object.defineProperty(p,'note',{value:'private'}),
    optional:p=>p.fields.derived=undefined,symbol:p=>p.fields[Symbol()]=1,colors:p=>p.fields.colors.note='private',
    array:p=>p.assets.key='private',sparse:p=>delete p.assets[0],
    inherited:p=>Object.setPrototypeOf(p.card,{provider:'private'}),
    accessor:p=>Object.defineProperty(p.card,'logo',{get(){calls++;return p.fields.logo}}),
    proxy:p=>p.fields=new Proxy(p.fields,{get(){calls++}})
  })
  assert.equal(calls,0)
})

function replaceLogo(p,bytes,file='logo.webp'){
  const asset=p.assets.find(entry=>entry.path===p.fields.logo)
  p.card.logo=p.fields.logo=asset.path=pathFor(file,bytes)
  asset.body=bytes.toString('base64')
}

test('every local image is canonical, intact, role-specific and referenced exactly once',t=>{
  const original=projectProfile(prepared(t),source)
  const extra=Buffer.concat([icon,Buffer.from('private data')])
  const padded=Buffer.from(extra)
  padded.writeUInt32LE(padded.length-8,4)
  rejectEach(original,{
    missing:p=>p.assets.pop(),duplicate:p=>p.assets.push(p.assets[0]),
    unreferenced:p=>delete p.fields.banner,
    alien:p=>p.assets[0].path='https://other.example/'+p.assets[0].path,
    wrongRole:p=>replaceLogo(p,icon,'banner.webp'),renamed:p=>replaceLogo(p,icon,'initials.webp'),
    digest:p=>p.assets[0].body=p.assets[1].body,
    noncanonical:p=>p.assets[0].body+='\n',empty:p=>p.assets[0].body='',
    fake:p=>replaceLogo(p,Buffer.from('RIFF0000WEBPprivate')),
    wrongFormat:p=>replaceLogo(p,createCanvas(96,96).toBuffer('image/png')),
    trailing:p=>replaceLogo(p,extra),padded:p=>replaceLogo(p,padded),
    unused:p=>p.assets.push({path:pathFor('logo.webp',wordmark),body:wordmark.toString('base64')})
  })
  assert.deepEqual(validateProfile({...original,assets:[...original.assets].reverse()}).fields,original.fields)
})

test('a new hash cannot authorize extra metadata, nested WebP files or hidden suffixes',t=>{
  const profile=projectProfile(prepared(t),source)
  // Alter the container and the digest together. Many decoders stop after
  // displaying the first frame and will not complain about the extra bytes.
  const frame=icon.indexOf('VP8 ')
  assert(frame>=12)
  function extend(suffix){
    const bytes=Buffer.concat([icon,suffix])
    bytes.writeUInt32LE(bytes.length-8,4)
    bytes.writeUInt32LE(icon.readUInt32LE(frame+4)+suffix.length,frame+4)
    return bytes
  }
  const meta=Buffer.concat([icon,Buffer.from('XMP \x06\0\0\0hidden')])
  meta.writeUInt32LE(meta.length-8,4)
  const oversized=Buffer.from(icon)
  oversized.writeUInt16LE(16000,frame+14)
  rejectEach(profile,{
    nested:p=>replaceLogo(p,extend(banner)),
    suffix:p=>replaceLogo(p,extend(Buffer.from('secret'))),
    metadata:p=>replaceLogo(p,meta),
    oversized:p=>replaceLogo(p,oversized)
  })
  const icc=icon.indexOf('ICCP')
  if(icc!==-1){
    const modified=Buffer.from(icon)
    modified[icc+16]^=1
    rejectEach(profile,{untrustedColorProfile:p=>replaceLogo(p,modified)})
  }
})

test('a valid image cannot stand in for the required initials, even at a valid asset path',t=>{
  const db=inbox(t,true)
  db.exec('PRAGMA query_only=ON')
  const p=projectProfile(db,source)
  const other=projectProfile(db,{...source,name:'Other Initials'})
  rejectEach(p,{
    other:p=>replaceLogo(p,Buffer.from(other.assets[0].body,'base64'),'initials.webp'),
    duplicate:p=>p.assets.push(p.assets[0]),
    spare:p=>p.assets.push({path:pathFor('banner.webp',banner),body:banner.toString('base64')}),
    inventedPalette:p=>p.fields.derived=true,
    unsupportedLink:p=>p.fields.linkedin=linkedin,
    unsupportedBio:p=>p.fields.bio='A new description.'
  })
})
