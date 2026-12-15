// Production catalogs can supply reviewed country reference points. The demo
// uses Natural Earth label points, already distributed for drawing the map.
// Generate the tiny compatibility table in the throwaway demo directory only.
import {existsSync,readFileSync as read} from 'node:fs'

export function referenceCountries(){
  const local=new URL('../data/countries.csv',import.meta.url)
  if(existsSync(local))return read(local,'utf8')
  const rows=new Map()
  const geo=JSON.parse(read(new URL('../data/geo/world.geojson',import.meta.url),'utf8'))
  for(const {properties:p} of geo.features){
    const code=p.ISO_A2_EH,lat=p.LABEL_Y,lon=p.LABEL_X
    if(!/^[A-Z]{2}$/.test(code)||!Number.isFinite(lat)||!Number.isFinite(lon)||rows.has(code))continue
    rows.set(code,[code,lat,lon,String(p.NAME||code).replace(/[,\r\n]/g,' ')].join(','))
  }
  return ['country,latitude,longitude,name',...Array.from(rows.values()).sort(),''].join('\n')
}
