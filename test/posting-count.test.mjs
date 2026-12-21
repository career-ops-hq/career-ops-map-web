// Registry numbers are tied to the active edition. Keep social copy and
// the interactive map on the same side of each milestone.
import test from 'node:test'
import assert from 'node:assert/strict'
import links from '../public/links.js'
import {catalogStamp,homeHead,jobVolume,mapHead} from '../sharing.mjs'

test('only show an additional day when supplemental postings cross midnight UTC',()=>{
  const built='2026-03-10T23:10:00Z',asOf='2026-03-11T00:02:00.000Z'
  assert.deepEqual(catalogStamp({built}),{last:'2026-03-10',added:false,label:'Catalog 2026-03-10'})
  assert.deepEqual(catalogStamp({built,asOf:'2026-03-10T23:59:59Z'}),catalogStamp({built}))
  assert.deepEqual(catalogStamp({built,asOf}),{
    last:'2026-03-11',added:true,label:'Base 2026-03-10 · Additions through 2026-03-11'
  })
  const head=homeHead('https://example.org',{built,asOf,total:12345,version:'test'},'/cover.png')
  assert(head.includes('"dateModified":"'+asOf+'"'))
})

test('show two rounded decimals in millions using postings rather than distinct addresses',()=>{
  for(const [total,number,short] of [
    [8832,'8,832','8,832'],[999999,'999,999','999,999'],
    [1000000,'1.00 million','1.00M'],[2393909,'2.39 million','2.39M'],
    [2444999,'2.44 million','2.44M'],[2445000,'2.45 million','2.45M'],
    [2445610,'2.45 million','2.45M'],[2446149,'2.45 million','2.45M'],
    [2499999,'2.50 million','2.50M'],[2500000,'2.50 million','2.50M']
  ]){
    const meta={total,unique:total-4000,version:'test'}
    assert.equal(links.postingCount(total,true),short)
    assert.equal(jobVolume(meta),number+' job postings')
    const cover='/map-assets/brand-cover.png'
    const head=homeHead('https://example.org',meta,cover)
    assert.equal(head.split('https://example.org'+cover).length,3)
    const headline=total>=2000000?'Millions of job postings':number+' job postings'
    // The catalog schema can repeat the descriptive copy. Check each social
    // channel directly rather than counting strings across the whole head.
    for(const tag of ['property="og:description"','name="twitter:description"'])
      assert(head.includes(tag+' content="Built by the people looking. '+headline+' from employers’ job boards'))
  }
  assert.equal(jobVolume({total:1}),'1 job posting')
})

test('one remote job stays singular in the shared title, even without client scripts',()=>{
  const origin='https://example.org'
  const filters={q:'',remote:'1',entities:'[["role","Solutions Engineer"]]'}
  const data={city:{name:'Sevilla',country:'ES',slug:'sevilla'},countries:[],matches:1,
    entityLabels:['Solutions Engineer'],meta:{built:'2026-01-15',version:'test'}}
  const path=links.mapPath(filters,data,'jobs')
  const head=mapHead(new URL(path,origin),origin,data,filters)
  const title='Solutions Engineer · Sevilla, ES · 1 remote job | career-ops Map'
  assert.ok(head.includes('<title>'+title+'</title>'))
  for(const tag of ['og:title','twitter:title'])assert.ok(head.includes('"'+tag+'" content="'+title+'"'))
  const image=new URL(/property="og:image" content="([^"]+)"/.exec(head)[1].replaceAll('&#38;','&'))
  assert.equal(image.pathname,'/map/all-roles/sevilla/preview.png')
  assert.equal(image.searchParams.get('remote'),'1')
  assert.equal(image.searchParams.get('entities'),filters.entities)
  assert.equal(image.searchParams.get('v'),data.meta.version)
  assert.equal(links.jobCountText(0,true),'0 remote jobs')
  assert.equal(links.jobCountText(1),'1 job')
  assert.equal(links.jobCountText(1001),'1,001 jobs')
})

test('social cards distinguish a remote work restriction from the location of the job',()=>{
  const origin='https://example.org'
  const data={countries:[],matches:28,entityLabels:['Data engineer'],meta:{built:'2026-01-15',version:'test'}}
  const head=(filters,more={})=>mapHead(new URL('/map/all-roles/world',origin),origin,{...data,...more},filters)
  assert.match(head({from:'ES'}),/<title>Data engineer · Worldwide · Remote from ES · 28 jobs \|/)
  assert.match(head({country:'XX'}),/<title>Data engineer · Country unknown · 28 jobs \|/)
  assert.match(head({remote:'1'},{comparison:[{name:'Madrid',n:1},{name:'Sevilla',n:0}]}),
    /<title>Data engineer · Remote · Madrid 1 vs Sevilla 0 \|/)
  assert.match(head({remote:'1'},{job:{title:'Systems Engineer',company:'Example'}}),
    /<title>Systems Engineer · Example \|/)
})
