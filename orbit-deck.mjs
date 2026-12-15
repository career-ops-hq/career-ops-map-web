import {orbitPostings,titleReach,withPostingFacts} from './catalog.mjs'
import {fields} from './role-fields.mjs'

export function professionGroups(){
  return Object.entries(fields).map(([field,titles])=>({
    field,roles:titles.map(title=>({title,...titleReach(title)}))
      .filter(r=>r.total>=500&&r.markets>=10)
      .sort((a,b)=>b.total-a.total)
  })).filter(group=>group.roles.length)
}

// Rotate through different fields and regions, then favour unseen cities.
// All logos are already local, validated against the current edition.
const sectors=[/nurs|medic|health|therap|pharmac/i,/design|creative|artist/i,
  /teach|educat|instructor/i,/sales|retail|store|customer/i,/finance|account|bank|audit/i,
  /software|developer|data|cloud|security/i,/engineer|mechanic|technician|electric/i,
  /cook|chef|food|hotel|restaurant/i,/market|communicat|writer/i,/supply|logistic|warehouse/i]

export function orbitDeck(logos){
  // "More like this" searches the actual title. Score the same query here,
  // not in the browser or on every impression. Saturate both signals so a
  // broad title like "Manager" cannot crowd out distinct professions.
  const reach=new Map(),pool=[]
  for(const card of orbitPostings(logos.brands)){
    const title=card.title.trim().toLowerCase()
    if(!/\p{L}{3}/u.test(title)||title.split(/\s+/).length>10||/^(intern|executive|manager|senior manager|store pro)$/.test(title))continue
    if(!reach.has(title))reach.set(title,titleReach(title))
    const {total,markets}=reach.get(title)
    if(total<250||markets<10)continue
    const city=card.locations[0]
    const band=Math.floor((city.lon+180)/15)
    const breadth=Math.min(3,Math.log2(total/250)*.68)+Math.min(3,Math.log2(markets/10))
    pool.push({card,city,band,breadth,title,sector:sectors.findIndex(re=>re.test(title))})
  }
  const chosen=[],used=new Map(),titles=new Set()
  const count=key=>used.get(key)||0
  while(pool.length&&chosen.length<136){
    let best=-1,score=-Infinity
    pool.forEach(({card,city,band,sector,breadth,title},index)=>{
      if(count(card.company)||count(city.id)>1||titles.has(title))return
      const rank=32/(1+count(band))+8/(1+count(city.country))+5/(1+count(city.id))
        +(sector<0?0:6/(1+count(~sector)))+Math.min(2,30/card.title.length)+breadth
      if(rank>score){best=index;score=rank}
    })
    if(best===-1)break
    const [{card,city,band,sector,title}]=pool.splice(best,1)
    for(const key of [card.company,city.id,band,city.country,~sector])used.set(key,count(key)+1)
    titles.add(title)
    chosen.push(card)
  }
  return logos.decorate(withPostingFacts({cards:chosen})).cards.filter(c=>c.logo?.endsWith('-logo.webp'))
}
