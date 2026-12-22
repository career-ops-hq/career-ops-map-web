import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sharedMarks,sharedAsset} from '../intake/shared-marks.mjs'
const board='https://join.com/companies/acme'
const logo='https://cdn.join.com/0123456789abcdef01234567/acme-logo-m.png'
const html=o=>Buffer.from(`<script type="application/ld+json">${JSON.stringify(o)}</script>`)
const org={'@type':'Organization',name:'Acme',url:board,logo}
const marks=(o=org,extra={})=>sharedMarks({ats:'join',board,name:'Acme',url:board,bytes:html(o),...extra})
test('accepts a tenant-matched JOIN organization logo',()=>{
  assert.deepEqual(marks(),{wordmark:logo})
  assert.equal(sharedAsset('join',board,logo),true)
})
test('rejects mismatched tenant, identity, source and unsafe assets',()=>{
  for(const o of [{...org,name:'Other'},{...org,url:board+'/jobs'},{...org,logo:logo+'?x=1'},{...org,logo:logo.replace('.png','.svg')},{...org,logo:'https://cdn.join.com/job-ad-app/static/images/favicon/favicon-32x32.png'}])assert.equal(marks(o),null)
  assert.equal(marks(org,{url:board+'/jobs'}),null)
  assert.equal(marks(org,{ats:'workable'}),null)
  assert.equal(sharedAsset('join',board,logo.replace('cdn.join.com','cdn.join.com.evil.test')),false)
})
test('recognizes Greenhouse company header and Lever metadata',()=>{
  const cases=[
    ['greenhouse','https://job-boards.eu.greenhouse.io/acme','https://s101-recruiting.cdn.greenhouse.io/external_greenhouse_job_boards/logos/123/456/789/original/acme.png?1730302676', '<meta property="og:title" content="Acme"><main><img class="logo" alt="Acme Logo" src="URL"></main>'],
    ['lever','https://jobs.lever.co/Acme','https://lever-client-logos.s3.us-west-2.amazonaws.com/01234567-89ab-cdef-0123-456789abcdef-1732062343020.png','<meta name="twitter:title" content="Acme"><meta property="og:url" content="BOARD"><meta name="twitter:image" content="URL">']
  ]
  for(const [ats,board,asset,template] of cases){
    const bytes=Buffer.from(template.replace('URL',asset).replace('BOARD',board))
    const args={ats,board,name:'Acme',url:board,bytes}
    assert.deepEqual(sharedMarks(args),{wordmark:asset})
    assert.equal(sharedMarks({...args,name:'Other'}),null)
    assert.equal(sharedMarks({...args,url:board+'/jobs'}),null)
    assert.equal(sharedAsset(ats,board,asset+'&evil=1'),false)
    assert.equal(sharedAsset(ats,board,asset.replace('.png','.svg')),false)
  }
})
