import test from 'node:test'
import assert from 'node:assert/strict'
import {responseCoding} from '../cache.mjs'

test('Brotli requires an available variant and an explicit, positive preference',()=>{
  for(const [header,prepared,want] of [
    [undefined,true,''],['*',true,''],['br',false,''],['gzip, br',false,'gzip'],
    ['gzip, deflate, br, zstd',true,'br'],['br;q=0, gzip',true,'gzip'],
    ['BR ; q=0.4, gzip ; q=0.5',true,'gzip'],['br; q=1.0, gzip',true,'br'],
    ['gzip; q=0, br;q=0',true,''],['br;q=bogus,gzip;q=2',true,''],
    ['br;q=0.8, gzip;q=0.7, identity',true,'']
  ])assert.equal(responseCoding(header,prepared),want,String(header))
})
