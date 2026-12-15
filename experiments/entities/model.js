'use strict'
// Pure search model shared by the dictionary builder, the browser and the offline
// tests. Keep the matching path independent of the DOM and network.
// The publisher and browser share these pure functions. Changing normalization
// or the shard key requires rebuilding the dictionary and client together.
const EntitySearch=(()=>{
  function norm(s){
    // Most dictionary entries are already ASCII. Avoid a full Unicode
    // normalization pass on those, but retain international and accented names.
    if(!/[^\x00-\x7f]/.test(s))return s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
    return s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
      .replaceAll('ß','ss').replaceAll('ø','o').replaceAll('ł','l')
      .replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  }
  const shard=word=>word.length<2?'seed':/^[a-z]{2}/.test(word)?word.slice(0,2):'other'
  const group=t=>t==='org'?'company':t==='city'||t==='region'?'place':t
  const key=e=>e.type+'='+String(e.value??e.name)
  const labels={org:'Company',company:'Company',city:'City',region:'Region',country:'Country',role:'Job title',skill:'In title',mode:'Work mode',age:'Date posted',text:'Keywords',since:'First seen',from:'Remote from'}
  const aliases={__proto__:null,
    'data engineer':['ingeniero de datos','ingeniera de datos','ingenieria de datos'],
    'software engineer':['swe','ingeniero de software','ingeniera de software','programador'],
    'machine learning engineer':['mle','ml engineer'], 'product manager':['pm','jefe de producto'],
    'project manager':['pm','jefe de proyecto'],'data scientist':['cientifico de datos','cientifica de datos'],
    'data analyst':['analista de datos'],'nurse':['enfermera','enfermero','enfermeria'],
    'registered nurse':['rn'],'sales development representative':['sdr'],'account executive':['ae'],
    'chief technology officer':['cto'],'frontend developer':['front end developer'],
    'backend developer':['back end developer'],'user experience':['ux'],'user interface':['ui'],
    'artificial intelligence':['ai','ia','inteligencia artificial'],'machine learning':['ml'],
    'python':['py'],'javascript':['js'],'typescript':['ts'],'kubernetes':['k8s'],
    'catalonia':['cataluña','catalunya'],'andalusia':['andalucía'],'basque country':['país vasco','euskadi'],
    'canary islands':['canarias'],'balearic islands':['baleares'],'bavaria':['bayern'],
    'united states':['usa','u s a','eeuu','ee uu','estados unidos'],'united kingdom':['uk','u k','reino unido','great britain'],
    'banco santander s a':['santander','banco santander'],'openai':['open ai']
  }
  // Keep occupation translations out of the employer and place vocabularies.
  // A translation is offered for confirmation, never added to literal FTS.
  const occupations={__proto__:null,
    'Sales':['ventas','comercial','vendedor','vendedora'],
    'Accountant':['accountants','contable','contador','contadora'],
    'Lawyer':['abogado','abogada'],'Designer':['diseñador','diseñadora'],
    'Teacher':['profesor','profesora','maestro','maestra','docente'],
    'Cook':['cocinero','cocinera'],'Chef':['jefe de cocina','jefa de cocina'],
    'Customer service':['atención al cliente','servicio al cliente'],
    'Customer support':['soporte al cliente'],'Cashier':['cajero','cajera'],
    'Receptionist':['recepcionista'],'Waiter':['camarero'],'Waitress':['camarera'],
    'Warehouse':['almacén'],'Warehouse worker':['mozo de almacén','moza de almacén'],
    'Driver':['conductor','conductora','chófer'],'Delivery driver':['repartidor','repartidora'],
    'Mechanic':['mecánico','mecánica'],'Electrician':['electricista'],
    'Technician':['técnico','técnica'],'Plumber':['fontanero','fontanera'],
    'Doctor':['médico','médica'],'Dentist':['dentista'],'Pharmacist':['farmacéutico','farmacéutica'],
    'Physiotherapist':['fisioterapeuta'],'Psychologist':['psicólogo','psicóloga'],
    'Social worker':['trabajador social','trabajadora social'],
    'Human resources':['recursos humanos','rrhh','rr hh','hr'],
    'Recruiter':['reclutador','reclutadora'],'Financial analyst':['analista financiero','analista financiera'],
    'Business analyst':['analista de negocio'],'Office manager':['responsable de oficina'],
    'Administrative assistant':['auxiliar administrativo','auxiliar administrativa'],
    'Marketing':['mercadotecnia'],'Logistics':['logística'],'Consultant':['consultor','consultora'],
    'Graphic designer':['diseñador gráfico','diseñadora gráfica'],
    'Product designer':['diseñador de producto','diseñadora de producto'],
    'Civil engineer':['ingeniero civil','ingeniera civil'],'Architect':['arquitecto','arquitecta'],
    'Web developer':['desarrollador web','desarrolladora web'],
    'Security engineer':['ingeniero de seguridad','ingeniera de seguridad'],
    'Support engineer':['ingeniero de soporte','ingeniera de soporte']
  }
  const roleTerms=new Map(Object.entries(occupations).map(([name,terms])=>[norm(name),terms]))
  // The publisher seeds these titles. The browser can recognize their
  // boundaries on a paste even before the first dictionary has arrived.
  const coreRoles=[...Object.keys(occupations),'Data engineer','Software engineer','Nurse',
    'Product manager','Project manager','Data scientist','Data analyst','Machine learning engineer',
    'Frontend developer','Backend developer','Registered nurse','Sales development representative',
    'Account executive','Chief technology officer']
  // Aliases used to recognize a request are broader than the words we
  // would search for in a job title. For example, "enfermería" also
  // matches teaching positions. Curate the reverse direction separately.
  const spanishTitles=new Map([
    ['nurse',['enfermera','enfermero']],
    ...['lawyer','cook','cashier','receptionist','driver','delivery driver',
      'electrician','plumber','dentist','physiotherapist','psychologist'].map(k=>[k,roleTerms.get(k)])
  ])
  function spanishForms(name){
    return spanishTitles.get(norm(name))?.map(word=>({type:'role',name:word[0].toUpperCase()+word.slice(1)}))
  }
  // An optional *replacement* for one empty occupation in one Spanish
  // location. Keep every other filter, including work eligibility, verbatim.
  // A "Remote from Spain" tag alone does not locate the job in Spain.
  function localTitles(list){
    const roles=list.filter(e=>e.type==='role'),places=list.filter(e=>geo.includes(e.type))
    if(roles.length!==1||places.length!==1||places[0].cc!=='ES'||places[0].type==='region'||
      list.some(e=>e.approximate||e.type==='text'))return
    const forms=spanishForms(roles[0].value??roles[0].name)
    if(!forms)return
    const next=list.flatMap(e=>e===roles[0]?forms:[e])
    if(next.length>12||filters(next).entities.length>1500)return
    return {forms,next}
  }
  const cityTerms=new Map([
    ['sevilla:ES',['seville']],['koln:DE',['cologne','colonia']],
    ['london:GB',['londres']],['munich:DE',['münchen']],['lisbon:PT',['lisboa']],
    ['milan:IT',['milano','milán']],['rome:IT',['roma']],['vienna:AT',['wien','viena']],
    ['brussels:BE',['bruxelles','bruselas','brussel']],['florence:IT',['firenze','florencia']],
    ['warsaw:PL',['warszawa','varsovia']],['new york city:US',['nyc','new york','nueva york']],
    ['mexico city:MX',['ciudad de méxico','cdmx']],['los angeles:US',['la']],['san francisco:US',['sf']],
    ['beijing:CN',['pekín']],['bengaluru:IN',['bangalore']],['bangalore:IN',['bengaluru']]
  ])
  // Fold the display label, localized alternatives and known aliases once per entry.
  // Keep the original label intact for chips and the results list.
  function names(e){
    const base=norm(e.name)
    const translations=e.type==='role'&&roleTerms.has(base)?roleTerms.get(base):
      e.type==='city'?cityTerms.get(base+':'+e.cc)||[]:aliases[base]||[]
    if(!translations.length&&!e.aliases?.length)return base?[base]:[]
    const terms=new Set([base])
    for(const alias of e.aliases||[])terms.add(norm(alias))
    for(const alias of translations)terms.add(norm(alias))
    terms.delete('')
    return [...terms]
  }
  function index(e){return {...e,terms:names(e)}}
  // A bounded one-edit check, including transposed neighbours.
  function near(q,s){
    if(q.length<4||Math.abs(q.length-s.length)>1)return false
    let i=0
    while(q[i]===s[i]&&i<q.length)i++
    if(q.length!==s.length)return q.slice(i+(q.length>s.length))===s.slice(i+(s.length>q.length))
    return q.slice(i+1)===s.slice(i+1)||(q[i]===s[i+1]&&q[i+1]===s[i]&&q.slice(i+2)===s.slice(i+2))
  }
  // Propose one edit to one unknown word. Never replace the committed query.
  function correction(text,vocabulary){
    for(const match of text.matchAll(/\p{L}{4,}/gu)){
      const word=norm(match[0])
      if(vocabulary.includes(word))continue
      const hit=vocabulary.find(s=>near(word,s))
      if(hit)return text.slice(0,match.index)+hit+text.slice(match.index+match[0].length)
    }
    return ''
  }
  // Keep the strongest example of each intent plus the top N overall.
  // Removing the winning intents from those N always leaves enough rows
  // to fill the menu. Sorting thousands of short-prefix hits is unnecessary.
  function shortlist(hits,limit){
    const byScore=(a,b)=>b.score-a.score||a.e.name.localeCompare(b.e.name)||a.order-b.order
    const best=new Map(),top=[]
    for(const hit of hits){
      if(hit.score>=60){
        const type=group(hit.e.type),winner=best.get(type)
        if(!winner||byScore(hit,winner)<0)best.set(type,hit)
      }
      if(top.length===limit&&byScore(hit,top[limit-1])>=0)continue
      let i=top.length
      while(i>0&&byScore(hit,top[i-1])<0)i--
      top.splice(i,0,hit)
      if(top.length>limit)top.pop()
    }
    const menu=[...best.values()].sort(byScore)
    for(const hit of top){
      if(menu.length>=limit)break
      if(best.get(group(hit.e.type))!==hit)menu.push(hit)
    }
    return menu.slice(0,limit).map(hit=>hit.e)
  }
  // Match the strongest term for each entry, then apply small context bonuses.
  // Diversity is applied after scoring so a frequent company cannot hide a city with
  // the same spelling.
  function rank(rows,input,active=[],limit=7){
    const q=norm(input)
    if(!q||limit<=0)return []
    // Punctuation is meaningful in a programming language. The dictionary
    // key "c" alone must never make "C++" a prefix of "Canada".
    if(symbol(input))return [] // use literal posting previews for these instead
    const go=q==='go'
    const used=active.length?new Set(active.map(key)):null,hits=[]
    const brands=q.length>=4?new Set():null
    const country=active.find(e=>e.type==='country'||e.cc)?.cc
    for(const e of rows){
      if(go&&e.type!=='skill'&&e.terms[0]!=='go')continue
      let score=0
      for(const s of e.terms){
        const weight=s===q?100:s.startsWith(q)?74:s.includes(' '+q)?63:near(q,s)?56:
          q.length>=4&&near(q,s.slice(0,q.length))?42:0
        score=Math.max(score,weight)
      }
      if(!score||used?.has(key(e)))continue
      if(country&&e.cc===country)score+=9
      if(e.type==='country'||e.type==='mode'||e.type==='age'||e.type==='skill')score+=4
      if(e.type==='country'&&e.terms[0]!==q&&e.terms[0].indexOf(q)!==0&&!e.terms.includes(q))score-=23
      if(e.logo){
        score+=3
        if(brands)for(const term of e.terms)brands.add(term)
      }

      score+=Math.min(16,Math.log2(1+(e.n||e.weight||0)))
      hits.push({e,score,order:hits.length})
    }
    if(brands?.size){
      for(const h of hits)if(h.e.type==='city'&&brands.has(h.e.terms[0]))h.score+=18
    }
    return shortlist(hits,limit)
  }
  function symbol(input){
    return input.toLowerCase().match(/\b(?:c\+\+|c#|f#)|\.net\b/)?.[0]
  }
  // Split only at explicit qualifiers. A failed parse always leaves the user's
  // literal query available. In particular "not remote" is not a Remote filter.
  function phrase(raw){
    let rest=raw.trim().replace(/\s+/g,' '),radius='',explicit=false
    const picked=[],chunks=[]
    const empty={picked:[],chunks:[]}
    if(!rest||rest.length>160||/\b(?:no|not|without|sin|except|excepto|menos|or|o)\b/i.test(rest)||/["*]/.test(rest))return empty
    const lead=/^(?:busco\s+|buscar\s+|looking for\s+)?(?:(?:ofertas?(?: de (?:trabajo|empleo))?|trabajos?|empleos?)(?: de| como)?|jobs?(?: for)?)\s+/i
    function trimJobWords(){
      const prior=rest
      rest=rest.replace(lead,'').replace(/\s+jobs?$/i,'').trim()
      if(rest!==prior)explicit=true
    }
    trimJobWords()
    const area=rest.match(/(?:^|\s+)(?:within\s+|a\s+)?(25|50|100)\s*km(?:\s+(?:of|de))?(?=\s|$)/i)
    if(area){
      radius=area[1]
      rest=rest.replace(area[0],area.index+area[0].length===rest.length?'':' near ').trim()
      explicit=true
      if(!rest)return empty
    }
    for(const [re,type,name,value] of [
      [/\b(?:remote|remot[oa]|teletrabajo|wfh|desde casa|work from home)\b/i,'mode','Remote','remote'],
      [/\b(?:hybrid|h[ií]brid[oa])\b/i,'mode','Hybrid','hybrid'],
      [/\b(?:posted today|today|hoy)\b/i,'age','Posted today','1'],
      // JS word boundaries treat an initial accented vowel as punctuation.
      [/(?<![\p{L}\p{N}])(?:last (?:7 days|week)|past week|esta semana|[uú]ltimos 7 d[ií]as)\b/iu,'age','Posted 7d','7']
    ]){
      if(re.test(rest)){
        if(picked.some(e=>e.type===type))return empty
        picked.push({type,name,value})
        rest=rest.replace(re,' ').replace(/\s+/g,' ').trim().replace(/\b(?:en|in)(?=\s+(?:desde|from)\b|$)/i,'').trim()
      }
    }
    trimJobWords()
    const parts=rest.split(/(?:^|\s+)(at|in|en|para|with|con|near|cerca de|from|desde)\s+/i)
    for(let i=0;i<parts.length;i+=2){
      const pre=parts[i-1]?.toLowerCase()
      let text=parts[i].replace(/\s+jobs?$/i,'').trim(),qualifier=''
      if(!text)continue
      if(pre||radius){
        const location=text.match(/^([^,]+),\s*([^,]+)$/)
        if(location&&(!pre||['in','en','near','cerca de'].includes(pre))){
          text=location[1].trim()
          qualifier=location[2]
        }
      }
      chunks.push({text,pre,qualifier})
    }
    return {picked,chunks,radius,explicit}
  }
  // These are also the only phrase shards the controller needs to prefetch.
  function partsFor(input){
    return phrase(input).chunks.slice(0,4).flatMap(c=>[c.text,c.qualifier].filter(Boolean))
  }
  // A phrase without "in" or "en" is only a possible split. Check it
  // after a literal zero. Never drop a trailing word to make a plan fit.
  // The full title and place still have to exist in this edition.
  const titlePrefixes=new Set(coreRoles.flatMap(name=>names({type:'role',name})))
  function shorthand(input,parsed=phrase(input)){
    if(symbol(input))return
    if(parsed.chunks.length!==1)return
    const [{text,pre,qualifier}]=parsed.chunks
    if(pre||qualifier||!/^[\p{L}\p{M} '’,-]+$/u.test(text))return
    const whole=norm(text)
    if(titlePrefixes.has(whole))return
    const words=text.split(' ')
    if(words.length>10)return
    // Prefer "sales engineer" to "sales" and require a word boundary.
    for(let i=words.length-1;i>=Math.max(1,words.length-4);i--){
      const title=words.slice(0,i).join(' ').replace(/,$/,'')
      if(title.includes(',')||!titlePrefixes.has(norm(title))&&!/\b(?:developer|engineer|analyst|manager)$/i.test(title))continue
      const place=words.slice(i).join(' ')
      if(place.includes(',')||norm(place).length<2)return
      return {...parsed,implicit:whole,chunks:[{text:title},{text:place,pre:'in'}]}
    }
  }
  const geo=['city','country','region']
  // Exact matches first. If the first two letters are wrong, the current shard
  // cannot help. Fall back to the already-downloaded seed for one edit only.
  function resolve(text,types,lookup,seed,cc=''){
    const q=norm(text)
    if(!q||symbol(text))return []
    const relevant=e=>types.includes(e.type)&&(!cc||e.cc===cc)
    const rows=lookup(q)
    const exact=rows.filter(e=>relevant(e)&&e.terms.includes(q))
    let matches=exact
    if(!exact.length&&q.length>=5){
      const candidates=new Map()
      for(const source of [rows,seed])for(const e of source){
        if(!relevant(e)||!['role','city','country'].includes(e.type))continue
        if(e.terms.some(term=>near(q,term)))candidates.set(key(e),e)
      }
      matches=[...candidates.values()]
      // Never guess a company or choose between unrelated typo corrections.
      if(new Set(matches.map(e=>norm(e.name))).size>1)return []
    }
    if(!matches.length)return []
    const chosen=types.find(type=>matches.some(e=>e.type===type))
    const result=matches.filter(e=>e.type===chosen).sort((a,b)=>
      Number(b.terms[0]===q)-Number(a.terms[0]===q)||
      (b.n||b.weight||0)-(a.n||a.weight||0))
    return result.slice(0,3).map(e=>exact.length?e:{...e,approximate:true})
  }
  // Return distinct readings, not a union of unrelated jobs. The menu presents
  // them separately. Spelling fixes always need explicit confirmation.
  function interpretations(input,lookup,seed=[],country='',parsed=phrase(input)){
    const {picked,chunks,radius,explicit,implicit}=parsed
    if(chunks.length>4||!chunks.length&&!picked.length)return []
    // Preserve a multiword title or employer intact, even if its ending
    // looks like a city or a two-letter country code.
    if(implicit&&lookup(implicit).some(e=>e.terms.includes(implicit)))return []
    const from=chunks.some(c=>['from','desde'].includes(c.pre))
    if(from&&!picked.some(e=>e.value==='remote'))return []
    // Remote eligibility uses its own catalog tags. A country filter instead
    // describes where the job is listed and can give a very different result.
    let plans=[picked.filter(e=>!from||e.value!=='remote')],hasCity=false
    for(const {text,pre,qualifier} of chunks){
      const eligible=['from','desde'].includes(pre)
      const location=!!radius&&chunks.length===1||pre&&['in','en','near','cerca de'].includes(pre)
      const types=eligible?['country']:['at','para'].includes(pre)?['org','company']:
        ['con','with'].includes(pre)?['skill']:location?radius||qualifier?['city']:geo:
        ['role','org','company','skill']
      const qualified=qualifier&&resolve(qualifier,['country'],lookup,[])[0]
      const cc=qualifier?qualified?.cc:location?country:''
      if(qualifier&&!cc)return []
      let choices=resolve(text,types,lookup,seed,cc)
      if(implicit){
        if(!choices.length||choices.some(e=>e.approximate||!(location?['city','country']:['role']).includes(e.type)))return []
        choices=choices.map(e=>({...e,implicit:true}))
      }
      // A rare title may miss the top-title dictionary. Accept a known skill
      // followed by a profession without stripping words or assuming seniority.
      if(!choices.length&&!pre&&!location&&chunks.length>1){
        const skill=text.match(/^(.+) (engineer|developer|architect|analyst|consultant|designer|specialist|administrator)$/i)?.[1]
        if(skill&&text.length<=80&&lookup(norm(skill)).some(e=>e.type==='skill'&&e.terms.includes(norm(skill)))){
          choices=[{type:'role',name:text}]
        }
      }
      if(!choices.length){
        if(pre||location||chunks.length===1&&!picked.length)return []
        choices=[{type:'text',name:text}]
      }
      if(qualified?.approximate)choices=choices.map(e=>({...e,approximate:true}))
      if(eligible)choices=choices.map(e=>({type:'from',value:e.cc,cc:e.cc,name:'Remote from '+e.name,approximate:e.approximate}))
      if(radius&&choices[0].type==='city'){
        hasCity=true
        choices=choices.map(e=>({...e,radius}))
      }
      // Take one reading per existing branch before adding more places. With
      // "PM in Madrid" both professions should be visible before a second Madrid.
      plans=choices.flatMap(e=>plans.map(plan=>e.type==='text'?[e,...plan]:[...plan,e])).slice(0,3)
    }
    if(radius&&!hasCity)return []
    return plans.filter(plan=>{
      const dimensions=plan.map(e=>geo.includes(e.type)?'area':group(e.type)).filter(g=>g!=='skill')
      if(new Set(dimensions).size!==dimensions.length)return false
      if(plan.length>1||explicit||chunks[0]?.pre)return true
      const first=plan[0]
      // A standalone spelling fix belongs to the literal keyword path.
      // Suggest a single translated title only for a known alias.
      return first?.type==='role'&&first.terms.includes(norm(input))&&norm(first.name)!==norm(input)
    })
  }
  // The legacy pure API is kept for callers that inspect the primary suggestion.
  function interpret(input,lookup){return interpretations(input,lookup)[0]||[]}
  // A one-step proposal may refine, but must never broaden or override a
  // confirmed filter. Unions are an explicit action in the chip editor.
  function refine(list,entries,title=false){
    let next=list
    for(let entry of entries){
      if(entry.type==='text'&&title)entry={...entry,title:true}
      const existing=next.find(item=>group(item.type)===group(entry.type))
      if(existing&&key(existing)===key(entry)){
        if(entry.radius&&entry.radius!==existing.radius)return
        continue
      }
      if(existing&&entry.type!=='skill')return
      const location=next.find(item=>geo.includes(item.type))
      if(geo.includes(entry.type)&&location&&
        !(location.type==='country'&&location.cc===entry.cc&&entry.type!=='country'))return
      next=merge(next,entry)
    }
    if(next===list||next.length>12||(filters(next).entities||'').length>1500)return
    return next
  }
  // Represent the draft as editable entries. Only convert to the canonical API shape
  // when requesting a count, preview or search.
  function merge(list,entry){
    const g=group(entry.type)
    let next=list.filter(e=>key(e)!==key(entry))
    if(['age','text','mode'].includes(g))next=next.filter(e=>group(e.type)!==g)
    if(g==='place')next=next.filter(e=>e.type!=='country')
    if(g==='country')next=next.filter(e=>group(e.type)!=='place')
    return [...next,entry]
  }
  // Simple filters have a portable URL representation. Additional roles, skills and
  // alternative locations use the versioned entity grammar.
  function filters(list){
    const f={},tokens=[]
    const places=list.filter(e=>group(e.type)==='place'),countries=list.filter(e=>e.type==='country')
    const employers=list.filter(e=>group(e.type)==='company')
    if(places.length&&places.every(e=>e.cc===places[0].cc))f.country=places[0].cc
    for(const e of list){
      const v=e.value??e.name
      if(e.type==='text'){f.q=v;if(e.title)f.scope='title'}
      else if(e.type==='city'&&places.length===1){f.city=v;if(e.radius)f.radius=e.radius}
      else if(e.type==='country'&&countries.length===1)f.country=v
      else if(group(e.type)==='company'&&employers.length===1){
        f.employer=e.name
        if(e.exact!==false)f.exact='1'
        if(e.type==='org')f.org=v
      }
      else if(e.type==='mode'&&v==='remote')f.remote='1'
      else if(e.type==='age'&&v==='7')f.week='1'
      else if(e.type==='since'||e.type==='from')f[e.type]=v
      else tokens.push([e.type,v])
    }
    if(tokens.length)f.entities=JSON.stringify(tokens.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1])))
    return f
  }
  // Use the canonical name from the dictionary so that aliases and homonyms
  // need at most one file. This hash decides storage only, never identity.
  function countBucket(groups,name,frequent){
    const list=frequent?groups.frequent:groups.other
    if(!Array.isArray(list)||!list.length)return
    const s=norm(name)
    let h=5381
    for(let i=0;i<s.length;i++)h=(h*33^s.charCodeAt(i))>>>0
    return list[h%list.length]
  }
  // Extra restrictions, including a radius, need the live search engine.
  function countColumn(f,files){
    if(!files?.index||!Object.hasOwn(files.index,f.entities))return
    if(Object.keys(f).some(k=>!['entities','country','city'].includes(k)))return
    if(f.country&&!/^[A-Z]{2}$/.test(f.country))return
    if(f.city&&(!f.country||!/^\d+$/.test(f.city)))return
    const column=files.index[f.entities]
    if(Array.isArray(column)&&column.length===2&&column.every(n=>Number.isSafeInteger(n)&&n>=0))return column
  }
  function countFile(f,files,entries){
    if(!countColumn(f,files))return
    if(!f.city)return countBucket(files,f.country||'',true)
    const city=entries?.find(e=>e.type==='city'&&e.cc===f.country&&e.value===f.city)
    if(city?.name)return countBucket(files,city.name,city.hub)
  }
  function tableCount(f,data,version,files){
    if(!data||data.version!==version||!data.stamp||data.stamp!==files?.stamp)return
    const column=countColumn(f,files)
    if(!column)return
    const record=data.records?.[f.city?f.country+':'+f.city:f.country||'']
    if(!record||typeof record!=='object'||Array.isArray(record))return
    // Missing row means a different place. Only a known row with an
    // absent role column is a verified zero.
    const [i,total]=column
    if(!Object.hasOwn(record,i))return 0
    const n=record[i]
    if(Number.isSafeInteger(n)&&n>=0&&n<=total)return n
  }
  // Only an empty literal can take the shortcut. A known title and a place
  // are strong evidence. Never silently fix a typo, infer an occupation from
  // a company or switch to a different city because it has more openings.
  function submission(matches,plans){
    if(matches!==0||!plans?.length)return 'literal'
    const first=plans[0]
    // A translated title is a different filter, even if it is the only
    // interpretation with jobs. Require an explicit selection.
    if(first.translated)return 'choose'
    if(first.entries.some(e=>e.implicit))return first.count>0?'choose':'literal'
    if(!first.entries.some(e=>e.type==='role')||!first.entries.some(e=>['country','city','from'].includes(e.type)))return 'literal'
    if(first.entries.some(e=>e.approximate||['text','org','company'].includes(e.type)))return 'literal'
    if(plans.length>1){
      const signature=entries=>entries.filter(e=>e.type!=='city').map(key).join('|')
      const city=first.entries.find(e=>e.type==='city')
      if(!city||plans.some(p=>signature(p.entries)!==signature(first.entries)||
        p.entries.find(e=>e.type==='city')?.name!==city.name))return 'choose'
      if(plans.slice(1).some(p=>p.count!==0))return 'choose'
    }
    return first.count>0?'open':'literal'
  }
  return {norm,shard,group,key,labels,names,index,near,correction,rank,aliases,occupations,coreRoles,phrase,partsFor,shorthand,interpretations,interpret,refine,merge,filters,symbol,countBucket,countFile,tableCount,submission,spanishForms,localTitles}
})()
if(typeof module!=='undefined')module.exports=EntitySearch
