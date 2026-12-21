// Private preview only. Draw the same vectors as the city map. The sole pin is
// the city centre, never a guess about a company's office or a visitor's address.
import {readFile} from 'node:fs/promises'
import {createCanvas,Path2D} from '@napi-rs/canvas'
import {urbanEdition,readTile} from './files.mjs'
import terrainRenderer from './paint.js'

const terrain=terrainRenderer()
const cream='#fffaf1',gold='#ffd389',black='#0c0a08'
const fmt=n=>n.toLocaleString('en-US')
const jobs=n=>fmt(n)+(n===1?' job':' jobs')
const logo=await readFile('public/career-ops.svg','utf8')

function wordmark(g,x,y,scale){
  g.save()
  g.translate(x,y)
  g.scale(scale,scale)
  g.fillStyle=logo.match(/<rect [^>]*fill="([^"]+)"/)[1]
  g.beginPath();g.roundRect(0,0,96,96,14);g.fill()
  for(const [,d,color] of logo.matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)){
    g.fillStyle=color
    g.fill(new Path2D(d))
  }
  g.font='680 60px Inter';g.fillStyle=cream;g.letterSpacing='-2.6px'
  g.fillText('career-ops',120,70)
  g.fillStyle='#cec2b1'
  g.fillText('.org/map',121+g.measureText('career-ops').width,70)
  g.restore()
}

// Preserve every filter in the image. When a long search won't fit at a
// legible size, let the existing multi-filter template handle it instead.
function fit(g,text,max,size,minimum,lines,serif=false){
  for(let px=size;px>=minimum;px-=2){
    g.font=serif?'italic '+px+'px Serif':'735 '+px+'px Inter'
    g.letterSpacing=px*(serif?-.012:-.052)+'px'
    const words=text.split(/\s+/),rows=['']
    for(const word of words){
      const combined=rows.at(-1)?rows.at(-1)+' '+word:word
      if(g.measureText(combined).width>max)rows.push(word)
      else rows[rows.length-1]=combined
    }
    if(rows.length<=lines&&rows.every(row=>row&&g.measureText(row).width<=max)){
      return {rows,px,font:g.font,spacing:parseFloat(g.letterSpacing)}
    }
  }
}

function beacon(g,x,y,scale,distance){
  g.save();g.translate(x,y);g.scale(scale,scale)
  function circle(radius,stroke,width=1,fill=''){
    g.beginPath();g.arc(0,0,radius,0,Math.PI*2)
    if(fill){g.fillStyle=fill;g.fill()}
    if(stroke){g.strokeStyle=stroke;g.lineWidth=width;g.stroke()}
  }
  if(distance){
    g.setLineDash([6,7])
    circle(distance/scale,'#ffd382bf',1.8,'#ffc1560b')
    g.setLineDash([])
  }
  const halo=g.createRadialGradient(0,0,5,0,0,146)
  halo.addColorStop(0,'#ffd785');halo.addColorStop(.1,'#ffb545cc')
  halo.addColorStop(.4,'#ff9b263c');halo.addColorStop(1,'#ff9b2600')
  circle(146,null,0,halo)
  circle(51,'#ffc97864',1.45)
  circle(24,'#ffdd9c',2)
  circle(9,'#ffefcc',1.8,'#fffbee')
  g.restore()
}

export async function cityPoster(data,filters,format){
  const {city,meta,matches}=data
  if(!city||!urbanEdition?.world&&!urbanEdition?.countries.includes(city.country)||data.job||data.comparison||filters.from||filters.since)return
  const portrait=format==='story',W=portrait?1080:1200,H=portrait?1920:630
  const role=[filters.q,filters.employer,...data.entityLabels||[]].filter(Boolean).join(' · ')
  const subject=role||'Who’s hiring?'
  const km=Number(filters.radius)||0
  const result=jobs(matches)+(km||filters.drive?' near ':' in ')+city.name
  const card=createCanvas(W,H),g=card.getContext('2d')
  const x=portrait?70:56
  const title=fit(g,subject,portrait?W-2*x:592,portrait?119:88,portrait?80:60,2)
  if(!title)return
  const room=(portrait?435:276)-title.rows.length*title.px
  let detail=fit(g,result,portrait?W-2*x:652,portrait?107:77,portrait?72:54,2,true)
  if(!detail||detail.rows.length*detail.px>room)
    detail=fit(g,result,portrait?W-2*x:652,Math.floor(room/2),portrait?65:46,2,true)
  if(!detail)return
  const country=new Intl.DisplayNames(['en'],{type:'region'}).of(city.country)
  const terms=[country,filters.drive?'Within '+filters.drive+' min by car':km?'Within '+km+' km':'',filters.scope?'Title only':'',filters.remote?'Remote':'',filters.week?'Posted in 7 days':''].filter(Boolean).join(' · ')
  g.font='22px Mono';g.letterSpacing='0px'
  if(g.measureText(terms).width>(portrait?W-2*x:640))return
  const day=value=>new Date(value).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
  const base=day(meta.built),last=day(meta.asOf??meta.built)
  const date=base===last?'Catalog · '+base:'Base '+base+' · Additions through '+last
  const more=!filters.drive&&[25,50,100].find(n=>n>km&&data.vicinity?.totals[n]>matches)
  let note=more?fmt(data.vicinity.totals[more]-matches)+' more within '+more+' km':'Explore the map →'
  if(!km&&more&&data.vicinity.totals[more]===matches+1){
    const town=data.vicinity.towns.find(p=>p.km<=more&&p.extra===1)
    const place=town&&data.local.places.find(p=>p.id===town.id)
    if(place&&place.name.length<18)note='1 more in '+place.name+' · '+Math.round(town.km)+' km'
  }
  const left=portrait?0:335,top=portrait?636:0
  const r=(portrait?1.55:1)*(km?238*6371/km:114000)
  const view={code:city.country,r,lon:city.lon,lat:city.lat,W:W-left,H:H-top,top:0,bottom:0,cx:portrait?W*.5:886-left,cy:portrait?553:312}
  const keys=terrain.cells(view,urbanEdition.world?{world:urbanEdition.world}:urbanEdition.grids)
  if(!keys.length)return
  const tiles=await Promise.all(keys.map(async key=>terrain.decode(key,await readTile(key))))
  g.fillStyle=black;g.fillRect(0,0,W,H)
  g.save();g.translate(left,top)
  terrain.draw(g,view,tiles)
  beacon(g,view.cx,view.cy,portrait?1.55:1,km?r*Math.sin(km/6371):0)
  g.restore()
  // Keep the text edge dark, with a continuous fade so the river and road
  // network can run behind the typography without becoming a second panel.
  const blend=portrait?g.createLinearGradient(0,0,0,H):g.createLinearGradient(0,0,W,0)
  const stops=portrait?[[0,black],[.345,black],[.46,'#0c0a0800'],[.735,'#0c0a0800'],[.90,black],[1,black]]:
    [[0,black],[.30,black],[.46,'#0c0a08ee'],[.64,'#0c0a0824'],[.76,'#0c0a0800']]
  for(const [at,color] of stops)blend.addColorStop(at,color)
  g.fillStyle=blend;g.fillRect(0,0,W,H)
  const shade=g.createLinearGradient(0,0,0,H)
  shade.addColorStop(0,'#0c0a0840');shade.addColorStop(.28,'#0c0a0800')
  shade.addColorStop(.68,'#0c0a0800');shade.addColorStop(1,'#0c0a08ed')
  g.fillStyle=shade;g.fillRect(0,0,W,H)
  function label(text,x,y,font,color,spacing=0){
    g.font=font;g.letterSpacing=spacing+'px';g.fillStyle=color;g.fillText(text,x,y)
  }
  wordmark(g,x,portrait?106:48,portrait?.68:.51)
  label(terms.toUpperCase(),x,portrait?289:177,(portrait?30:20)+'px Mono',gold,1.2)
  let y=portrait?322:194
  for(const group of [title,detail]){
    if(group===detail)y+=portrait?20:13
    for(const row of group.rows){
      y+=group.px
      label(row,x-3,y,group.font,group===title?cream:gold,group.spacing)
    }
  }
  label(note,x,portrait?1664:540,'580 '+(portrait?50:30)+'px Inter',cream,-.85)
  label(date,x,portrait?1727:582,(portrait?26:19)+'px Mono','#cabdae')
  return card.encode('png')
}
