// Public filter grammar v1. A value is a stable name, ISO/GeoNames key or
// catalog identity, never an offset into a particular suggestion dictionary.
import {readFileSync} from 'node:fs'
import {companyKey,keywordQuery} from './filters.mjs'

export const regionNames=new Map(readFileSync(new URL('./data/geo/regions.txt',import.meta.url),'utf8')
  .trim().split('\n').map(line=>line.split('\t',2)))
const countryNames=new Intl.DisplayNames('en',{type:'region'})
function invalid(){throw Error('Invalid search filters')}
const alternatives=xs=>'('+xs.join(' OR ')+')'
// Build a quoted token expression for each skill. Never treat the text of a chip or
// shared URL as a raw FTS expression.
function inTitle(text){
  const words=text.match(/[\p{L}\p{M}\p{N}]+/gu)
  if(!words||words.length>10||text.length>80)invalid()
  return '(title:"'+words.join('" AND title:"')+'")'
}
// Parse the URL grammar into independent query components. Validate ids before a
// selection reaches the cache. Preserve label order for social previews.
export function compileEntities(raw,places,codes,orgs){
  if(!raw)return null
  if(raw.length>1600)invalid()
  const entries=JSON.parse(raw)
  if(!Array.isArray(entries)||!entries.length||entries.length>12)invalid()
  const terms=[],roles=[],names=[],ids=[],cities=[],regions=[],countries=[],labels=[],args=[],queries=[]
  let age=0
  for(const entry of entries){
    if(!Array.isArray(entry)||entry.length!==2)invalid()
    const [kind,value]=entry
    if(typeof value!=='string'||!value.trim()||value.length>150||/[\u0000-\u001f]/.test(value))invalid()
    let label=value
    switch(kind){
      case 'company':names.push('tags:'+companyKey(value));break
      case 'org':
        if(!orgs.has(value))invalid()
        label=orgs.get(value).name
        ids.push(value);break
      case 'city':{
        const p=places.place(value)
        if(!p||String(p.id)!==value)invalid()
        cities.push(p.id);label=p.name+', '+p.country;break
      }
      case 'region':
        if(!regionNames.has(value))invalid()
        regions.push(value);label=regionNames.get(value);break
      case 'country':
        if(!codes.includes(value))invalid()
        countries.push(value);label=countryNames.of(value);break
      case 'role':
        if(value.length>80)invalid()
        roles.push(keywordQuery(value,true,false,true));break
      case 'skill':terms.push(inTitle(value));break
      case 'mode':
        if(value!=='hybrid')invalid()
        label='Hybrid (text)'
        terms.push('({title location}:"hybrid" OR {title location}:"hibrido" OR {title location}:"hibrida")')
        break
      case 'age':
        if(age||!['1','3','30'].includes(value))invalid()
        age=Number(value)
        label=age===1?'Posted today':'Posted '+age+'d';break
      default:invalid()
    }
    labels.push(label)
  }
  // Alternative roles and countries form unions inside their groups. Independent
  // groups and skill constraints are combined by catalog.mjs.
  if(roles.length)terms.push(alternatives(roles.map(r=>'('+r.expr+')')))
  if(countries.length)terms.push(alternatives(countries.map(cc=>'tags:c'+cc)))
  // Some employers have a verified id, others only an exact name. Unite those
  // candidates before intersecting them with the rest of the query.
  if(ids.length){
    let select='select card from brands.logos where identity in (select value from json_each(?))'
    args.push(JSON.stringify(ids))
    if(names.length){
      select+=' union select rowid from words where words match ?'
      args.push(alternatives(names))
    }
    queries.push('select * from ('+select+')')
  }else if(names.length)terms.push(alternatives(names))
  // The geographic mask and age are applied to the same candidate set in
  // search-results. Keep the chosen places so unrelated offices stay dark.
  return {terms,queries,args,labels,key:raw,countries,cities,regions,age,roles}
}
