// Shared by the fast receipt, the brand inventory and offline SQLite verification.
// Keep these naming rules usable without the native image decoder.
import {isIP} from 'node:net'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const ats=['greenhouse.io','lever.co','myworkdayjobs.com','myworkdaysite.com','smartrecruiters.com','ashbyhq.com','bamboohr.com','icims.com','jobvite.com','recruitee.com','workable.com','successfactors.com','taleo.net',
  'personio.de','personio.com','pinpointhq.com','breezy.hr','teamtailor.com','applytojob.com','join.com',
  'recruiteecdn.com','teamtailor-cdn.com','amazonaws.com','logo.dev']
export function domainName(value){
  if(typeof value!=='string'||value.length>253||! /^[a-z0-9.-]+$/i.test(value))return null
  const d=value.toLowerCase()
  if(isIP(d)||!d.includes('.')||!d.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))||!/[a-z]/.test(d.split('.').at(-1))||ats.some(x=>d===x||d.endsWith('.'+x)))return null
  return d
}

export function profileSlug(name,id){
  const prefix=name.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').slice(0,58).replace(/^-+|-+$/g,'')||'employer'
  // The tenant suffix keeps the URL stable across future catalog additions.
  return prefix+'-'+id.slice(0,8)
}

export function validBrandBoard(value){
  if(typeof value!=='string')return false
  const match=/^([a-z0-9]+(?:-[a-z0-9]+)*):([A-Za-z0-9][A-Za-z0-9._/-]*)$/.exec(value)
  if(!match)return false
  const [,ats,account]=match
  // Reuse the site grammar for providers with compound accounts. The lookup
  // always uses the unmodified brand key, including tenant and site case.
  return registryKeyCoordinates('board\n'+ats+'\n\n'+account)!==null
}
