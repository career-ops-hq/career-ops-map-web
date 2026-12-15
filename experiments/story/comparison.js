'use strict'
// Choose real postings for the illustration without changing the result set.
// The first seat belongs to the job the visitor followed, or a city match.
// The rest prefer distinct employers and cities. Only relax geography after
// using the country cards. The source of every row travels with it to detail.
function jobComparison(model,market,related=[],examples=[]){
  const rows=[],ids=new Set(),urls=new Set()
  const origin=model.city,cc=model.place.code
  function take(cards,scope,limit=3){
    const choices=[]
    for(const card of cards||[]){
      if(!card?.id||!card.title||!card.company||!/^https?:\/\/\S+$/i.test(card.url))continue
      const points=(card.locations||[]).filter(p=>p.country===cc&&Number.isFinite(p.lon)&&Number.isFinite(p.lat))
      const here=points.find(p=>p.id===origin?.id)
      // A city filter may match a multi-location posting. Pin its local
      // branch, and never manufacture a point for an unlocated remote role.
      const places=scope==='city'?[here||null]:points.length?points:[null]
      for(const point of places)choices.push({card,point,scope})
    }
    while(rows.length<limit){
      let next,best=-1
      for(const item of choices){
        const {card,point}=item
        if(ids.has(card.id)||urls.has(card.url))continue
        const seen=!point||point.id===origin?.id||rows.some(r=>r.point?.id===point.id)
        const different=rows.every(r=>r.card.company!==card.company)
        const gap=seen?0:Math.min(.03,...[origin,...rows.map(r=>r.point)].filter(Boolean).map(p=>distanceTo(p,point)))
        const score=(point?16:0)+(seen?0:8)+(different?4:0)+(card.logo?2:0)+gap*40
        if(score>best){best=score;next=item}
      }
      if(!next)break
      rows.push(next)
      ids.add(next.card.id)
      urls.add(next.card.url)
    }
  }
  if(model.focus)take([model.focus],'city',1)
  const local=origin?model.data.cards:[]
  take(local,'city',1)
  take(market.cards,'country')
  take(local,'city')
  if(!model.widen)take(model.world.cards,'world')
  // An empty search gets an explicit recovery action, never an apparent
  // match. Supplementary rows are clearly marked and never sent as matches.
  if(rows.length&&rows.length<3){
    take(related,'related')
    if(rows.length<3)take(examples,'example')
  }
  return rows
}
