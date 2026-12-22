import test from 'node:test'
import assert from 'node:assert/strict'
import {candidateView} from '../intake/dashboard/candidate.mjs'

const report={
  slugs:['acme-eu'],
  check:async slug=>({href:'/map/company/'+slug,jobs:[]}),
  summary:async()=>({state:'checking'})
}
test('candidate view only serves the known read surface',async()=>{
  const send=candidateView({report})
  const html=await send('GET','/candidata')
  assert.equal(html.status,200)
  assert((await html.text()).includes('Probar una empresa'))
  assert.match(html.headers.get('cache-control'),/no-store/)
  for(const name of ['mark.svg','sans.woff2','screen.mjs','screen.css','release.css','release.mjs']){
    const asset=await send('GET','/candidata/'+name)
    assert.equal(asset.status,200)
    assert((await asset.arrayBuffer()).byteLength>0)
  }
  assert.equal((await send('POST','/candidata/resumen')).status,405)
  for(const invalid of ['/candidata/empresa/acme','/candidata/empresa/acme-eu?q=test','/candidata/empresa/ACME-EU',
    '/candidata/../README.md','/candidata/dossier.md','/candidata/journal.mjs','/candidata/compare.mjs'])
    assert.equal((await send('GET',invalid)).status,404)
  assert.deepEqual(await (await send('GET','/candidata/resumen')).json(),{state:'checking'})
  assert.equal((await (await send('GET','/candidata/empresa/acme-eu')).json()).href,'/map/company/acme-eu')
})
test('only an operator-provided Markdown dossier is downloadable',async()=>{
  const send=candidateView({report,dossier:'# Operación'})
  const doc=await send('GET','/candidata/dossier.md')
  assert.match(doc.headers.get('content-disposition'),/^attachment/)
  assert.equal(await doc.text(),'# Operación')
})
test('failures and mismatched companies never export partial evidence',async()=>{
  const send=candidateView({report:{...report,
    summary:async()=>{throw Error('private diagnostics')},check:async()=>({href:'/map/company/other'})}})
  for(const path of ['/candidata/empresa/acme-eu','/candidata/resumen']){
    const res=await send('GET',path)
    assert.equal(res.status,503)
    assert.equal(await res.text(),'')
  }
  for(const slugs of [[],['broken/url'],['ab','ab'],['foo+bar']])
    assert.throws(()=>candidateView({report:{...report,slugs}}))
})
