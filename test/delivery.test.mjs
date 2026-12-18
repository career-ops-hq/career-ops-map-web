// Route checks are independent of any deployed project and of the real catalog.
import test from 'node:test'
import assert from 'node:assert/strict'
import {assetPattern,companyPattern,publicRewrites,staticConfig} from '../deploy/origin/delivery.mjs'

const origin='https://container.example.invalid',cdn='https://assets.example.invalid'
const site='https://map.example.invalid'
const rules=staticConfig(origin,{site,policy:'default-src self',immutable:'immutable',publicPage:'public',version:'demo'})
const file='/map-assets/'+'b'.repeat(24)+'-foo'
const initial=rules.routes.findIndex(row=>row.handle==='filesystem')
const matched=rules.routes.findIndex(row=>row.handle==='hit')
const fallback=rules.routes.slice(initial+1,matched),headers=rules.routes.slice(matched+1)
const applies=(list,path,method='GET')=>list.filter(row=>row.methods.includes(method)&&new RegExp(row.src).test(path))

test('the existing website stays on the container by default and rejects loops',()=>{
  assert.deepEqual(publicRewrites(origin),[])
  const added=publicRewrites(origin,cdn)
  assert.equal(added.length,2)
  assert(added.every(r=>r.destination.startsWith(cdn+'/')))
  for(const unsafe of [origin,'https://career-ops.org','https://www.career-ops.org',
    'http://example.invalid','https://example.invalid/foo','https://user@example.invalid','https://example.invalid?x=1'])
    assert.throws(()=>publicRewrites(origin,unsafe))
  assert.throws(()=>staticConfig(site,{site}))
})

test('only approved URL shapes have a static hit policy and a GET/HEAD fallback',()=>{
  assert.equal(initial,0)
  assert(matched>initial)
  for(const path of [file+'.json',file+'.js',file+'.woff2',file+'.webp','/map/company/acme-42']){
    for(const method of ['GET','HEAD']){
      const [rule]=applies(fallback,path,method)
      assert.equal(path.replace(new RegExp(rule.src),rule.dest),origin+path)
      assert(!rule.headers)
      const [hit]=applies(headers,path,method)
      assert.equal(hit.headers['Cache-Control'],companyPattern.test(path)?'public':'immutable')
      assert.equal(hit.headers['Referrer-Policy'],'no-referrer')
      assert.equal(hit.headers['X-Robots-Tag'],companyPattern.test(path)?'index, follow':'noindex, nofollow')
    }
    for(const list of [fallback,headers])assert.deepEqual(applies(list,path,'POST'),[])
  }
})

test('no forwarding of searches, media, metrics, posters, identifiers or other paths',()=>{
  for(const path of ['/map','/map/companies','/map-country.json','/map-version.json','/map/role/world',
    '/map/company/abc/preview.png','/map/company/abc/story.png','/map/company/x%2Fy','/map/company/../foo',
    '/api/map','/api/related','/api/places','/api/v1/companies','/api/map-insights','/map-assets/other.png',
    file+'.webm',file+'.m4a',file+'.sqlite',file+'/file.json',file+'.json/other','/map-bundle.sqlite','/.env']){
    assert(!assetPattern.test(path)&&!companyPattern.test(path),path)
    for(const list of [fallback,headers])assert.deepEqual(applies(list,path),[],path)
  }
})
