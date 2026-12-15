// Use a synthetic checkerboard so this test never needs a provider account.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCanvas,loadImage} from '@napi-rs/canvas'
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
