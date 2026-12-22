import {companyKey} from '../filters.mjs'
import {compareReading} from './compare-reading.mjs'

function byKey(rows){
  const index=new Map()
  for(const row of rows){
    if(!row||index.has(row.key))throw Error('Missing or duplicate candidate board')
    index.set(row.key,row)
  }
  return index
}

function claim(set,value){
  if(set.has(value))throw Error('Conflicting candidate identity')
  set.add(value)
}

// compareReading has validated fixed-width UTC seconds with an optional
// fraction. Compare every digit, including precision beyond milliseconds.
function earlier(fresh,prior){
  const [seconds,fraction='']=fresh.slice(0,-1).split('.')
  const [oldSeconds,oldFraction='']=prior.slice(0,-1).split('.')
  if(seconds!==oldSeconds)return seconds<oldSeconds
  const width=Math.max(fraction.length,oldFraction.length)
  return fraction.padEnd(width,'0')<oldFraction.padEnd(width,'0')
}

function verify(active,selected){
  const boards=new Set(),names=new Set(),ids=new Set(),paths=new Set()
  // Check each board once. An omitted board still owns its identities.
  // A board present on just one side must pass the same envelope and
  // posting checks as a repeated board.
  for(const [key,row] of new Map([...active,...selected])){
    const prior=active.get(key)??row
    if(compareReading(prior,row).status!=='unchanged')
      throw Error('Candidate board requires review before promotion')

    // compareReading binds every card to the board URL, but treats the
    // registry key as opaque. Check its coordinates even on a first read.
    const {ats,region,board}=row.cards[0].source
    if(typeof (region??'')!=='string'||key!==['board',ats,region??'',board.toLowerCase()].join('\n'))
      throw Error('Inconsistent candidate board key')
    claim(boards,row.url)
    claim(names,companyKey(row.profile.name))
    for(const card of row.cards){
      claim(ids,card.id)
      const url=new URL(card.url)
      claim(paths,url.origin+url.pathname.replace(/\/$/,''))
    }
  }
}

/**
 * Supply complete, approved pilot readings and the entire readings array
 * from a server-verified activeDelivery on the same closed base (including
 * [] for a bare base). The caller still verifies policy, catalog and seals.
 */
export function prepareCandidateReadings({readings,previous,...extra}){
  if(Reflect.ownKeys(extra).length||!Array.isArray(previous)||
     !Array.isArray(readings)||!readings.length||readings.length>30)
    throw TypeError('Expected approved candidate readings and a verified delivery')
  const active=byKey(previous)
  verify(active,byKey(readings))

  // The comparator returns the old profile and card order. Carry only the
  // verified first sighting into the new evidence, matched by stable ID.
  const prepared=structuredClone(readings)
  for(const row of prepared){
    const prior=active.get(row.key)
    if(!prior)continue
    const times=new Map(prior.cards.map(c=>[c.id,c.listing.first_seen_at]))
    for(const card of row.cards){
      const first=times.get(card.id)
      if(earlier(card.listing.first_seen_at,first))
        throw Error('Candidate first sighting predates the verified reading')
      card.listing={...card.listing,first_seen_at:first}
    }
  }
  return prepared
}
