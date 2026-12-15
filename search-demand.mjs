// Convert a successful, user-requested search into separate counters.
// Neither this module nor the accumulator receives a request, a visitor ID,
// network headers, the result cards or the visitor's geographic coordinates.
import model from './experiments/entities/model.js'
import {fields,skills} from './role-fields.mjs'

// Use only the original results request. Opening a cached view in a tab
// must never trigger network traffic for measurement.
// Background reads (even a full preview of the same words) omit the marker.
export function isResultsRequest(params){
  if(params.get('action')!=='results'||params.getAll('action').length!==1)return false
  if(params.has('offset')&&params.get('offset')!=='0')return false
  for(const field of ['story','discover','insights','count','cities','job','compare','since']){
    if(params.has(field))return false
  }
  return ['q','country','city','entities','org','employer','from','remote','week'].some(k=>params.get(k)?.trim())
}

// A typed company or skill can contain absolutely anything. Match a finite
// catalog *exactly* and use the label from the catalog, never the typed value.
// Do not silently reinterpret "C++" as C or "Node.js" as a different token.
const fold=value=>value.trim().normalize('NFC').toLowerCase()
export const safeLabel=s=>typeof s==='string'&&s.length>0&&s.length<=150&&!/[@\p{C}]|:\/\/|www\./iu.test(s)
function dictionary(names){
  const labels=new Map()
  for(const name of names)if(safeLabel(name))labels.set(fold(name),name)
  return labels
}
function addAliases(table,names,type){
  // Include curated translations, but decline ambiguous shorthand such as
  // PM (product or project manager). The actual search stays unchanged.
  const aliases=new Map()
  for(const name of names){
    for(const alias of model.names({type,name})){
      if(aliases.has(alias)&&aliases.get(alias)!==name)aliases.set(alias,null)
      else aliases.set(alias,name)
    }
  }
  return value=>{
    const term=fold(value)
    if(table.has(term))return table.get(term)
    if(/^[\p{L}\p{M} -]+$/u.test(term))return aliases.get(model.norm(term))
  }
}

export function searchDimensions({terms={},companies=new Map(),places,countries}){
  const roles=[...new Set([...model.coreRoles,...Object.values(fields).flat()])]
  const title=addAliases(dictionary([...(terms.roles||[]),...roles]),roles,'role')
  const skill=addAliases(dictionary(skills),skills,'skill')
  const employers=dictionary(terms.employers||[])
  const markets=new Set(countries)
  const exactCompany=value=>employers.get(fold(value))
  const org=value=>companies.get(value)?.name

  return function dimensions(params){
    const labels=new Map()
    const add=(axis,value)=>{
      if(!safeLabel(value))return
      // Multiple chips that refer to the same category still contribute one
      // search to it. Each axis is counted independently, never as a profile.
      labels.set(axis+'\n'+value,[axis,value])
    }
    const roles=new Set(),areas=new Set()
    function addRole(name){if(name){roles.add(name);add('role',name)}}
    function country(cc){
      if(markets.has(cc)&&cc!=='XX'){areas.add(cc);add('country',cc)}
    }
    function city(id){
      if(!id)return
      const place=places.place(id)
      if(!place||!markets.has(place.country))return
      country(place.country)
      add('city',place.name+' · '+place.country)
    }

    const q=params.get('q')?.trim()
    let hybrid=false,unrecognized=false
    if(q){
      const role=title(q),technology=skill(q)
      // A word in the job title can also be the name of an employer.
      // Attribute a company only when it was selected as a company.
      if(role)addRole(role)
      else if(technology)add('skill',technology)
      else unrecognized=true
    }
    if(params.get('org'))add('employer',org(params.get('org')))
    else if(params.get('employer')&&params.get('exact')==='1')add('employer',exactCompany(params.get('employer')))
    country(params.get('country'))
    city(params.get('city'))
    for(const [type,value] of JSON.parse(params.get('entities')||'[]')){
      if(type==='role'){
        const name=title(value)
        if(name)addRole(name)
        else unrecognized=true
      }else if(type==='skill'){
        const name=skill(value)
        if(name)add('skill',name)
        else unrecognized=true
      }else if(type==='org')add('employer',org(value))
      else if(type==='company')add('employer',exactCompany(value))
      else if(type==='country')country(value)
      else if(type==='region')country(value.slice(0,2))
      else if(type==='city')city(value)
      else if(type==='mode'&&value==='hybrid')hybrid=true
    }
    // A remote eligibility country does not give the user's location.
    if(params.get('from')&&!areas.size)country(params.get('from'))
    const remote=params.get('remote')==='1'||!!params.get('from')
    add('mode',hybrid?(remote?'both':'hybrid'):remote?'remote':'any')
    if(unrecognized)add('coverage','other')
    // This is the only two-dimensional breakdown. Do not construct a cross
    // product for multi-role comparisons, or combine a city with an employer.
    if(roles.size===1&&areas.size===1)add('market',[...roles][0]+' · '+[...areas][0])
    return [...labels.values()]
  }
}
