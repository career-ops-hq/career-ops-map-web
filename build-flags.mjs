// Regenerate SVG sources with npm install --prefix .qa/flag-assets
// --ignore-scripts flag-icons@7.8.0. Use --webp-only on a checkout to
// re-encode the existing PNG with libwebp's cwebp and dwebp tools.
import {createCanvas,loadImage} from '@napi-rs/canvas'
import {copyFileSync,readdirSync,writeFileSync,readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'

const source='.qa/flag-assets/node_modules/flag-icons'
const dir=source+'/flags/4x3'
const original='public/flags.png'
if(!process.argv.includes('--webp-only')){
  const sheet=createCanvas(26*48,26*36)
  const ctx=sheet.getContext('2d')
  ctx.imageSmoothingQuality='high'
  for(const file of readdirSync(dir).filter(f=>/^[a-z]{2}\.svg$/.test(f))){
    const x=(file.charCodeAt(1)-97)*48,y=(file.charCodeAt(0)-97)*36
    const flag=await loadImage(dir+'/'+file)
    ctx.drawImage(flag,x,y,48,36)
  }
  writeFileSync(original,await sheet.encode('png'))
  copyFileSync(source+'/LICENSE','public/flags-LICENSE.txt')
}

// Use the same PNG decoder on both sides. Canvas implementations can round
// semi-transparent pixels differently when premultiplying WebP and PNG.
async function pixels(png){
  const image=await loadImage(png)
  assert.equal(image.width,26*48)
  assert.equal(image.height,26*36)
  const ctx=createCanvas(image.width,image.height).getContext('2d')
  ctx.drawImage(image,0,0)
  return ctx.getImageData(0,0,image.width,image.height).data
}
const webp=execFileSync('cwebp',['-quiet','-lossless','-exact','-z','9',original,'-o','-'])
const png=execFileSync('dwebp',['-quiet','-o','-','--','-'],{input:webp})
assert.deepEqual(await pixels(png),await pixels(readFileSync(original)))
writeFileSync('public/flags.webp',webp)
console.log('Verified lossless flag sheet',webp.length,'bytes')
