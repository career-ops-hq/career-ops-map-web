// Exercise the integration check without the private catalog or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digest} from '../artifacts.mjs'
import {checkExport} from '../check-export.mjs'

function tinyExport(t,{index=false,api='https://catalog.example.org'}={}){
  const root=mkdtempSync(join(tmpdir(),'map-export-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,data)=>writeFileSync(join(root,name),data)
  const json=(name,data)=>put(name,JSON.stringify(data))
  const asset=(name,data)=>{
    const path='/map-assets/'+digest(data)+'-'+name
    put(path,data)
    return path
  }
  mkdirSync(join(root,'map-assets'))
  mkdirSync(join(root,'map-companies'))
  const version='v1',home='https://career-ops.org/map'
  const companies=asset('companies.json','[]')
  const manifest=asset('entity-index.json',JSON.stringify({version}))
  const hint=asset('hint.json','{}')
  const config={version,api,companyIndex:companies,entityIndex:manifest}
  const directives=index?'<meta name="robots" content="index,follow"><link rel="canonical" href="'+home+'">':'<meta name="robots" content="noindex,nofollow">'
  put('landing.html','<meta property="og:url" content="'+home+'">'+directives+'<link rel="icon" href="data:,">'+
    '<script type="application/json" id="map-data">'+JSON.stringify(config)+'</script>')
  json('map-version.json',{version})
  json('vercel.json',{rewrites:[{source:'/map-country.json',destination:hint},
    ...['/map/:role/:area','/map/:role/:area/:image'].map(source=>({source,destination:api+source}))]})
  put('map-sitemap.xml','<urlset>'+(index?'<url><loc>'+home+'</loc></url>':'')+'<url><loc>'+home+'/companies</loc></url></urlset>')
  put('map-companies/index.html','<title>Demo directory</title>')
  return {root,put,json,hint}
}

test('rehearsal origins and landing indexing are independent opt-ins',t=>{
  const {root}=tinyExport(t)
  assert.throws(()=>checkExport(root),/Example or private origin/)
  assert.equal(checkExport(root,{example:true}).indexHome,false)
  assert.throws(()=>checkExport(root,{example:true,requireHome:true}),/noindex/)
  const indexed=tinyExport(t,{index:true,api:'https://catalog.career-ops.org'})
  const result=checkExport(indexed.root,{requireHome:true})
  assert.equal(result.sitemap,2)
  assert.equal(result.indexHome,true)
  assert.throws(()=>checkExport(indexed.root,{env:{MAP_API_ORIGIN:'https://other.invalid'}}))
})

test('handoff rejects mixed versions, extra files, broken links and corrupt contents',t=>{
  const {root,put,json,hint}=tinyExport(t)
  const inspect=()=>checkExport(root,{example:true})
  json('map-version.json',{version:'old'})
  assert.throws(inspect,/Mixed catalog editions/)
  json('map-version.json',{version:'v1'})
  put('private.sqlite','should never be included')
  assert.throws(inspect,/private\.sqlite/)
  rmSync(join(root,'private.sqlite'))
  put('map-companies/index.html','<img src="/map-assets/aaaaaaaaaaaaaaaaaaaaaaaa-logo.webp">')
  assert.throws(inspect,/Missing .*logo\.webp/)
  put('map-companies/index.html','<title>Demo directory</title>')
  json(hint,{changed:true})
  assert.throws(inspect,/Corrupt asset/)
})
