// Public metadata must be useful before JavaScript runs. Never promote
// arbitrary filtered searches, personal data or a demo as the live catalog.
import {JSDOM} from 'jsdom'
import assert from 'node:assert/strict'
import test from 'node:test'
import links from '../public/links.js'
import {homeHead,pageGraph,resolveMap} from '../sharing.mjs'

const origin='https://example.org'
const meta={total:2500000,built:'2026-01-07T01:00:00Z',version:'v1'}
function documentOf(t,head){
  const window=new JSDOM('<!doctype html><head>'+head+'</head>').window
  t.after(()=>window.close())
  return window.document
}
test('search title and social title share the same canonical page and publication date',t=>{
  for(const catalog of [meta,{...meta,total:17}]){
    const doc=documentOf(t,homeHead(origin,catalog,'/cover.png'))
    assert.equal(doc.title,links.mapTitle(catalog.total))
    assert.equal(doc.title.includes('millions'),catalog.total>=2000000)
    assert.match(doc.querySelector('[property="og:title"]').content,/shared map of who’s hiring/)
    const graph=JSON.parse(doc.querySelector('script[type="application/ld+json"]').textContent)['@graph']
    const page=graph.find(x=>x['@id']===origin+'/map')
    assert.equal(page['@type'],'WebPage')
    const data=graph.find(x=>x['@id']===page.mainEntity['@id'])
    assert.equal(data.dateModified,catalog.built)
    assert.equal(data.creator['@id'],origin+'/#organization')
    assert(!data.license)
  }
})
test('untrusted employer names cannot break out of a structured data block',t=>{
  const name='Firm </script><script>unexpected</script> & Co.'
  for(const domain of ['employer.example','bad.example/private']){
    const doc=documentOf(t,pageGraph(origin,{path:'/map/company/sample',name,description:name,company:{name,domain}}))
    assert.equal(doc.scripts.length,1)
    const [page,trail]=JSON.parse(doc.scripts[0].textContent)['@graph']
    assert.equal(page.about.name,name)
    assert.equal(page.about.url,domain==='employer.example'?'https://employer.example/':undefined)
    assert.equal(trail.itemListElement.length,4)
    assert.equal(trail.itemListElement.at(-1).item,page.url)
  }
})
test('reserved words stay searchable without producing a reserved path',()=>{
  const cities={slug:()=>null}
  for(const q of ['company','COMPANIES','job','Jobs','places','Data','about','guide','API']){
    const url=new URL(links.mapPath({q,scope:'title'},{meta},'jobs'),origin)
    assert.equal(url.pathname,'/map/all-roles/world')
    assert.equal(resolveMap(url,cities,meta).filters.q,q)
    const legacy=new URL('/map/'+q.toLowerCase()+'/world',origin)
    assert.equal(resolveMap(legacy,cities,meta).filters.q,q.toLowerCase())
  }
  assert.match(links.mapPath({q:'Data engineer'},{meta},'jobs'),/^\/map\/data-engineer\//)
})
