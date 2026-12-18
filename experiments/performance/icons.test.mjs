// Use a synthetic checkerboard so this test never needs a provider account.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCanvas,loadImage} from '@napi-rs/canvas'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digest} from '../../artifacts.mjs'
import {logoStore} from '../../logos.mjs'
import {tileLogo} from '../../orbit-icons.mjs'

function source(width,height){
  const canvas=createCanvas(width,height),g=canvas.getContext('2d')
  for(let y=0;y<height;y+=2)for(let x=0;x<width;x+=2){
    const level=(x*17+y*41+x*y)%256
    g.fillStyle='rgb('+[level,level,level].join(',')+')'
    g.fillRect(x,y,2,2)
  }
  return canvas.toBuffer('image/png')
}
test('opening icons reduce the tile payload without replacing a job logo',async()=>{
  const original=source(256,256),backup=Buffer.from(original)
  const tile=tileLogo(original)
  assert(original.equals(backup))
  assert(tile.length+512<original.length)
  const image=await loadImage(tile)
  assert.deepEqual([image.width,image.height],[128,128])
  assert.equal(tileLogo(source(128,128)),undefined)
  assert.equal(tileLogo(source(256,128)),undefined)
  assert.equal(tileLogo(Buffer.alloc(12)),undefined)
  assert.equal(tileLogo(),undefined)
})

test('small map labels share a tile with search cards while details retain the reviewed logo',t=>{
  const root=mkdtempSync(join(tmpdir(),'map-icon-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,'local.sqlite')
  const db=new DatabaseSync(file)
  db.exec("create table logos(card integer primary key,domain text);insert into logos values(1,'example.org')")
  db.close()
  const domain='example.org',dir=join(root,'profiles',digest(domain))
  mkdirSync(dir,{recursive:true})
  const original=source(256,256)
  writeFileSync(join(dir,'profile.json'),JSON.stringify({domain,assets:{logo:true},colors:[]}))
  writeFileSync(join(dir,'logo.webp'),original)
  writeFileSync(join(root,'approved.json'),JSON.stringify([{name:'Example',domain}]))
  const assets=new Map()
  function asset(name,bytes){
    const path='/map-assets/'+digest(bytes)+'-'+name
    assets.set(path,bytes)
    return path
  }
  const opts={budget:0,root,file,request:()=>assert.fail('provider request')}
  const built=logoStore('local',{...opts,asset})
  const prepared=logoStore('local',{...opts,preparedBrands:[...built.brands],preparedDomains:[...built.domains],
    asset:()=>assert.fail('a prepared site must not regenerate assets')})
  const row=()=>({id:1,company:'Example'})
  for(const store of [built,prepared]){
    const {cards:[card],job,featured,vicinity}=store.decorate({
      cards:[row()],job:row(),featured:row(),vicinity:{employers:[row()],examples:[row()]}
    })
    assert.match(card.thumb,/^\/map-assets\/[0-9a-f]{24}-orbit\.webp$/)
    assert(assets.get(card.thumb).length<original.length)
    assert(assets.get(card.logo).equals(original))
    assert.equal(card.logo,job.logo)
    assert.equal(card.logo,featured.logo)
    assert(!job.thumb&&!featured.thumb)
    for(const pin of [...vicinity.employers,...vicinity.examples]){
      assert.equal(pin.logo,card.thumb)
      assert(!pin.thumb)
    }
  }
  assert.equal(assets.size,2)
  const legacy=logoStore('local',{...opts,preparedBrands:[[domain,{logo:'original',employer:'Example'}]]})
  assert.equal(legacy.decorate({vicinity:{examples:[row()]}}).vicinity.examples[0].logo,'original')
})
