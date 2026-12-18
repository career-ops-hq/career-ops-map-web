// Input to the offline road estimator. Use only public place IDs and
// centres. A change to titles, postings or employers needs no road rebuild.
import {cityDB} from '../../../catalog.mjs'
const code=process.argv[2]
if(code!=='--all'&&!/^[A-Z]{2}$/.test(code))throw Error('Pass one ISO country code or --all')
const markets=new Map()
for(const {id,lat,lon,country} of cityDB.dictionary()){
  if(code!=='--all'&&country!==code)continue
  if(!markets.has(country))markets.set(country,[])
  markets.get(country).push({id,lat,lon})
}
if(!markets.size)throw Error('No places for this selection')
const snapshot=[...markets.keys()].sort().map(country=>({
  country,towns:markets.get(country).sort((a,b)=>a.id-b.id)
}))
process.stdout.write(JSON.stringify(code==='--all'?snapshot:snapshot[0]))
