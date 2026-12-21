// Server-rendered, with the same projection, land mesh and catalog as the explorer.
// Build both the wide preview and vertical story from the same search. Geometry is
// selected from resolved filters and catalog locations only.
function makePoster(data,filters,shapes,portrait=false,branding){
  const card=document.createElement('canvas'),globe=document.createElement('canvas')
  const W=card.width=portrait?1080:1200,H=card.height=portrait?1920:630
  const g=card.getContext('2d')
  const {job,comparison,city,countries,meta}=data
  const pair=job?.locations.length?job.locations.map(p=>({...p,n:1})):comparison
  const local=shapes&&(city||data.local.places.length||pair)
  const size=globe.width=globe.height=portrait?946:554
  if(local){
    cityMap(globe,()=>{},true).set({...data,comparison:pair},filters.country,shapes)
  }else{
    const earth=makeEarth(globe,()=>{},true)
    const points=job?.locations||[]
    const code=job?.geo.split(' ')[0]||filters.country||(branding?countries[0]?.code:'')
    earth.lighting(1,!points.length,points)
    earth.set(code==='XX'?[]:countries,code,true)
  }
  g.fillStyle='#0a0908';g.fillRect(0,0,W,H)
  // Keep the procedural background reproducible so cache rebuilds and pixel
  // comparisons do not depend on the clock.
  let seed=73
  const random=()=>{seed=seed*16807%2147483647;return seed/2147483647}
  for(let i=0;i<1300;i++){
    g.fillStyle='rgba(255,230,190,'+random()*.46+')'
    g.fillRect(random()*W,random()*H,1.55,1.55)
  }
  const x=portrait?67:W-size-32,y=portrait?717:38
  g.save();g.beginPath();g.roundRect(x,y,size,size,24);g.clip()
  g.drawImage(globe,x,y);g.restore()
  if(local){g.strokeStyle='#ffda954a';g.stroke()}
  const gold='#ffce85',muted='#cfc3af',white='#fffbf3'
  if(portrait)g.scale(1.6,1.6)
  const width=portrait?590:530
  function write(txt,y,color,font,max=width,x=42){
    g.font=font;g.fillStyle=color;g.fillText(txt,x,y,max)
  }
  const where=city?city.name+' · '+city.country+(+filters.drive?' · '+filters.drive+' min by car':+filters.radius?' · '+filters.radius+' km':''):countries.find(p=>p.code===filters.country)?.name||(filters.country==='XX'?'Country unknown':'Worldwide')
  const role=job?.title||[filters.q,filters.employer,...data.entityLabels||[]].filter(Boolean).join(' · ')||'All roles'
  g.fillStyle=white;g.beginPath();g.roundRect(42,40,44,44,9);g.fill()
  write('co',73,'#100d0b','35px Serif,serif',36,49)
  write('career-ops.org/map',72,white,'600 26px Inter,sans-serif',410,100)
  if(branding){
    g.fillStyle=white;g.beginPath();g.roundRect(42,102,56,56,10);g.fill()
    g.drawImage(branding.logo,47,107,46,46)
    write(countries.length===1?'1 MARKET':countries.length+' COUNTRIES & TERRITORIES',139,branding.accent,'18px Mono,monospace',405,113)
  }
  const flag=!job&&!comparison&&hasFlag(filters.country)
  if(flag)drawFlag(g,filters.country,42,140,24)
  const inset=flag?34:0
  if(!branding)write((job?.company|| (comparison?'City comparison':where)).toUpperCase(),147,gold,'19px Mono,monospace',width-inset,42+inset)
  const font='650 56px Inter,sans-serif'
  g.font=font
  const lines=['']
  for(const word of role.split(/\s+/)){
    const next=(lines.at(-1)+' '+word).trim()
    if(g.measureText(next).width>width&&lines.length<2&&lines.at(-1))lines.push(word)
    else lines[lines.length-1]=next
  }
  lines.forEach((v,i)=>write(v,212+i*62,white,font))
  if(comparison&&!job){
    comparison.forEach((p,i)=>{
      drawFlag(g,p.country,42,316+i*46,24)
      write(p.name+' · '+jobCountText(p.n),330+i*46,gold,'italic 44px Serif,serif',width-34,76)
    })
  }else{
    const headline=job?(job.locations.length>1?job.locations.length+' mapped cities':job.location||where):
      data.matches.toLocaleString('en-US')+' job '+(data.matches===1?'posting':'postings')
    write(headline,349,gold,'italic 61px Serif,serif')
  }
  if(branding){
    const markets=countries.slice(0,2)
    markets.forEach((p,i)=>{
      const x=42+i*width/2
      drawFlag(g,p.code,x,393,25)
      write(p.name+' · '+p.n.toLocaleString('en-US'),400,white,'500 18px Inter,sans-serif',width/2-44,x+34)
    })
    const unplaced=data.unplaced?' · '+data.unplaced.toLocaleString('en-US')+' without a country':''
    write(data.remote.toLocaleString('en-US')+' marked remote'+unplaced,443,muted,'18px Mono,monospace')
  }
  else write([filters.from?'Remote from '+filters.from:'',filters.since?'Added since '+new Date(Number(filters.since)*1000).toISOString().slice(0,10):'',filters.scope?'Title only':'',filters.remote?'Remote':'',filters.week?'Posted in 7 days':''].filter(Boolean).join(' · '),414,muted,'18px Mono,monospace')
  const bottom=portrait?1124:534
  // This renderer also runs without the explorer's date helpers.
  const day=(s,month='short')=>new Date(s).toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month,year:'numeric'})
  const base=day(meta.built),end=day(meta.asOf??meta.built)
  if(base===end)write('Catalog as of '+day(meta.built,'long'),bottom,white,'20px Mono,monospace')
  else write('Base '+base+' · Additions through '+end,bottom,white,'18px Mono,monospace')
  // The Latin font subset has no arrow glyph. A small path stays identical
  // on the server and in the browser, including on the scaled, tall card.
  const prompt=branding?(countries.length?'Explore jobs on the map':'Browse job postings'):'What about your profession?'
  write(prompt,bottom+50,gold,'500 24px Inter,sans-serif')
  g.save()
  g.translate(54+g.measureText(prompt).width,bottom+42)
  g.strokeStyle=gold;g.lineWidth=2;g.lineCap='round';g.lineJoin='round'
  g.beginPath();g.moveTo(0,0);g.lineTo(17,0)
  g.moveTo(10,-7);g.lineTo(17,0);g.lineTo(10,7);g.stroke()
  g.restore()
  return card
}
