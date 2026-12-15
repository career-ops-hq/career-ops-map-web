// Create a local gallery of genuine examples from the same immutable snapshot.
// No profile descriptions, links to third-party images or keys are published.
import {DatabaseSync} from 'node:sqlite'
import {readFileSync as read} from 'node:fs'
import {meta} from './catalog.mjs'
import {mapEdition} from './map-edition.mjs'
import {atomic,digest} from './artifacts.mjs'

const db=new DatabaseSync(mapEdition().catalog,{readOnly:true})
const root='data/logos',version=Date.parse(meta.built)
db.prepare('attach ? as brand').run('file:'+mapEdition().brands+'?mode=ro')
const approved=new Map(JSON.parse(read(root+'/approved.json')).map(e=>[e.domain,e]))
const rows=db.prepare(`select domain,company,count(*) jobs,min(card.rowid) sample from brand.logos
  join card on card.rowid=logos.card where identity is not null group by domain,company order by jobs desc`).all()
const posting=db.prepare('select title,url,posted,location from card where rowid=?')
let cards=0
const examples=[]
for(const {domain,company,jobs,sample} of rows){
  const entry=approved.get(domain)
  if(!entry)continue
  if(company!==entry.name){console.log('Other label on the same board',domain,company,jobs);continue}
  const job=posting.get(sample)
  if(!/^https?:\/\//i.test(job.url))continue
  examples.push({name:company,domain,jobs,...job})
  cards+=jobs
}
for(const {name} of approved.values())if(!examples.some(e=>e.name===name))console.log('No example',name)
const profiles=[...approved.keys()].map(domain=>JSON.parse(read(root+'/profiles/'+digest(domain)+'/profile.json')))
const count=fn=>profiles.filter(fn).length
console.log({examples:examples.length,cards,share:(cards/meta.total*100).toFixed(2),colors:count(p=>p.colors.length),
  mark:count(p=>p.assets.brandmark),banners:count(p=>p.assets['banner-0']),socials:count(p=>Object.keys(p.socials).length),description:count(p=>p.description)})
atomic(root+'/gallery-'+version+'.json',JSON.stringify(examples))
