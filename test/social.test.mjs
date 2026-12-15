import {test} from 'node:test'
import assert from 'node:assert/strict'
import links from '../public/links.js'

const caption='C++ & R&D #1\nMálaga + Madrid'
const cases=[
  ['/map/company/banco-santander-s-a','company'],
  [links.mapPath({q:'C++',scope:'title',country:'ES',remote:'1',city:'3117735',radius:'25',org:'83433831d98eee1ea7a3',
    employer:'Banco Santander, S.A.',exact:'1'},{meta:{version:'v2'},city:{slug:'madrid'}},'jobs',{id:804}),'role and job'],
  [links.mapPath({q:'Data engineer',scope:'title',country:'ES',city:'3117735',compare:'3128760'},
    {meta:{version:'v2'},city:{slug:'madrid'}},'compare'),'city comparison'],
  [links.mapPath({q:'',entities:'[["role","Données & IA"]]',remote:'1'},{meta:{version:'v2'}},'jobs'),'entities']
]
for(const [path,name] of cases)test('the '+name+' link carries the full public route across channels',()=>{
  const expected='https://career-ops.org'+path
  for(const host of ['http://127.0.0.1:3305','http://preview.invalid','https://career-ops.org','https://www.career-ops.org','https://career-ops.org.example.com']){
    const input=new URL(path+'#explore?sensitive',host)
    const result=links.socialLinks(input,caption)
    assert.equal(result.url,expected)
    assert.equal(result.post,caption+'\n'+expected)
    for(const [name,href] of Object.entries(result.channels)){
      const params=new URL(href).searchParams
      const shared=new URL(name==='whatsapp'?params.get('text').split('\n').at(-1):params.get('url'))
      assert.equal(shared.searchParams.get('utm_source'),name)
      assert.equal(shared.searchParams.get('utm_medium'),'social')
      shared.searchParams.delete('utm_source')
      shared.searchParams.delete('utm_medium')
      assert.equal(shared.href,expected)
      if(name==='x')assert.equal(params.get('text'),caption)
    }
    assert.equal(input.origin,host)
    assert(input.hash)
  }
})
test('unrelated URLs cannot be promoted as map shares',()=>{
  assert.throws(()=>links.socialLinks(new URL('https://example.org/jobs'),caption))
  assert.throws(()=>links.socialLinks(new URL('http://127.0.0.1:3305//host/map'),caption))
})
