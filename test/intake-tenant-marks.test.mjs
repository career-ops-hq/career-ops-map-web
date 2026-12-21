import {test} from 'node:test'
import assert from 'node:assert/strict'
import {tenantMarks,tenantAsset} from '../intake/tenant-marks.mjs'

const board='https://acme.breezy.hr', logo='https://gallery-cdn.breezy.hr/01234567-89ab-cdef-0123-456789abcdef/logo.jpg'
const args={ats:'breezy',board,name:'Acme',url:board+'/json'}
const bytes=company=>Buffer.from(JSON.stringify([{company}]))
const company={name:'Acme',friendly_id:'acme',logo_url:logo}
test('Breezy listing ties a company logo to the verified tenant',()=>{
  assert.deepEqual(tenantMarks({...args,bytes:bytes(company)}),{wordmark:logo})
  assert.equal(tenantAsset('breezy',board,logo),true)
})
test('rejects mismatched tenant, unsafe URLs and unverified content',()=>{
  for(const patch of [{name:'Other'},{url:board+'/p/job'},{board:'https://other.breezy.hr'},{ats:'pinpoint'}])assert.equal(tenantMarks({...args,...patch,bytes:bytes(company)}),null)
  for(const value of [logo+'?x=1',logo.replace('logo.jpg','logo.svg'),logo.replace('gallery-cdn.breezy.hr','evil.example'),logo.replace('logo.jpg','other.jpg')])assert.equal(tenantAsset('breezy',board,value),false)
  assert.equal(tenantMarks({...args,bytes:bytes({...company,friendly_id:'other'})}),null)
  assert.equal(tenantMarks({...args,bytes:Buffer.from('bad')}),null)
  assert.equal(tenantMarks({...args,bytes:Buffer.from(JSON.stringify([{company},{company:{...company,name:'Other'}}]))}),null)
})

test('extracts designated company marks from the verified portal home',()=>{
  const cases=[
    ['teamtailor','https://acme.teamtailor.com','https://images.teamtailor-cdn.com/images/s3/teamtailor-production/logotype-v3/image_uploads/11111111-1111-1111-1111-111111111111/original.png',u=>`<div class="header__logo"><a data-test="company-logo" href="https://acme.teamtailor.com/"><img alt="Acme career site" src="${u}"></a></div>`],
    ['recruitee','https://acme.recruitee.com','https://careers.recruiteecdn.com/image/upload/q_auto,f_auto,w_400,c_limit/production/images/Abcd/Example123.png',u=>`<a class="custom-css-style-navigation-logo"><img class="custom-css-style-navigation-logo-image" alt="Acme logo" src="${u}"></a>`],
    ['jazzhr','https://acme.applytojob.com/apply','https://s3.amazonaws.com/resumator/customer_20220101010101_ABC123/logos/20220101010101_acme.png',u=>`<span class="logo-container"><div class="brand-logo"><img alt="brand logo" src="${u.replace('https:','')}"></div></span>`]
  ]
  for(const [ats,board,logo,html] of cases){
    const url=ats==='jazzhr'?board:board+'/'
    const args={ats,board,name:'Acme',url,bytes:Buffer.from(html(logo))}
    assert.deepEqual(tenantMarks(args),{wordmark:logo})
    assert.equal(tenantMarks({...args,url:board+'/jobs'}),null)
    assert.equal(tenantMarks({...args,bytes:Buffer.from(html(logo+'?token=bad'))}),null)
    assert.equal(tenantMarks({...args,bytes:Buffer.from(`<footer><img src="${logo}"></footer>`)}),null)
    assert.equal(tenantAsset(ats,board,logo.replace('.png','.svg')),false)
  }
})
test('rejects ambiguous home logos and unsupported Pinpoint images',()=>{
  const board='https://acme.teamtailor.com', prefix='https://images.teamtailor-cdn.com/images/s3/teamtailor-production/logotype-v3/image_uploads/'
  const img=id=>`<a data-test="company-logo" href="${board}/"><img alt="Acme career site" src="${prefix}${id}/original.png"></a>`
  const bytes=Buffer.from(img('11111111-1111-1111-1111-111111111111')+img('22222222-2222-2222-2222-222222222222'))
  assert.equal(tenantMarks({ats:'teamtailor',board,name:'Acme',url:board+'/',bytes}),null)
  assert.equal(tenantMarks({ats:'pinpoint',board:'https://acme.pinpointhq.com',name:'Acme',url:'https://acme.pinpointhq.com/',bytes}),null)
})
