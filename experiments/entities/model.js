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
    'data engineer':['ingeniero de datos','ingeniera de datos','ingenieria de datos','ing de datos','ingenieros de datos','ingenieras de datos','data engineers'],
    'software engineer':['swe','ingeniero de software','ingeniera de software','ing de software','programador'],
    'machine learning engineer':['mle','ml engineer','ingeniero de machine learning','ingeniera de machine learning'],
    'product manager':['pm','jefe de producto','jefa de producto','responsable de producto'],
    'project manager':['pm','jefe de proyecto','jefa de proyecto','gestor de proyectos','gestora de proyectos'],
    'data scientist':['cientifico de datos','cientifica de datos'],
    'data analyst':['analista de datos','analistas de datos','data analysts'],
    'nurse':['enfermera','enfermero','enfermeria','enfermeras','enfermeros','nurses'],
    'registered nurse':['rn'],'sales development representative':['sdr'],'account executive':['ae'],
    'chief technology officer':['cto'],'frontend developer':['front end developer','desarrollador frontend','desarrolladora frontend','desarrollador front end','desarrolladora front end'],
    'backend developer':['back end developer','desarrollador backend','desarrolladora backend','desarrollador back end','desarrolladora back end'],
    'user experience':['ux'],'user interface':['ui'],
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
    'Marketing':['mercadotecnia'],'Digital marketing':['marketing digital'],
    'Logistics':['logística'],'Consultant':['consultor','consultora'],
    'Graphic designer':['diseñador gráfico','diseñadora gráfica'],
    'Product designer':['diseñador de producto','diseñadora de producto'],
    'Civil engineer':['ingeniero civil','ingeniera civil'],'Architect':['arquitecto','arquitecta'],
    'Web developer':['desarrollador web','desarrolladora web'],
    'Security engineer':['ingeniero de seguridad','ingeniera de seguridad'],
    'Support engineer':['ingeniero de soporte','ingeniera de soporte'],
    'Solutions Engineer':['ingeniero de soluciones','ingeniera de soluciones'],
    'Fullstack developer':['desarrollador full stack','desarrolladora full stack','full stack developer'],
    'Sales manager':['responsable de ventas','gerente de ventas','jefe de ventas','jefa de ventas'],
    'Developer':['desarrollador','desarrolladora']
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
    ['waiter',['camarero','camarera']],['waitress',['camarero','camarera']],
    // A title written as "Administrativo/a" is indexed as two words,
    // not as "Administrativa". Keep the pairs explicit. Changing the
    // last letter blindly would break words such as "recepcionista".
    ...[['administrativo','administrativa'],['dependiente','dependienta'],
      ['operario','operaria'],['becario','becaria']].flatMap(pair=>pair.map(term=>[term,pair])),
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
    const roles=list.filter(e=>e.type==='role'||e.type==='text'),places=list.filter(e=>geo.includes(e.type))
    if(roles.length!==1||places.length!==1||places[0].cc!=='ES'||places[0].type==='region'||
      list.some(e=>e.approximate||e.type==='text'&&!e.singleTerm))return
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
  // Compose one level with a complete, known role. Indexing every spelling
  // of every level in each shard would make even unrelated lookups heavier.
  // Keep both meanings of abbreviations such as PM. Unrecognised modifiers
  // (including specialisations) must remain part of the original text.
  const knownTitles=new Map()
  for(const name of coreRoles)for(const term of names({type:'role',name})){
    if(!knownTitles.has(term))knownTitles.set(term,[])
    knownTitles.get(term).push(name)
  }
  const levels=new Map([['senior','Senior'],['sr','Senior'],['junior','Junior'],['jr','Junior'],
    ['staff','Staff'],['principal','Principal'],['lead','Lead']])
  function withLevel(text){
    const words=norm(text).split(' ')
    const i=words.findIndex(w=>levels.has(w))
    if(i<0||i>0&&i!==words.length-1&&words[i+1]!=='de')return
    const level=levels.get(words.splice(i,1)[0])
    return knownTitles.get(words.join(' '))?.map(name=>({
      type:'role',name:level+' '+name[0].toLowerCase()+name.slice(1),terms:[norm(text)]
    }))
  }
  // Used only to *offer* a broader search after a verified zero. Do not
  // turn a specialised title (e.g. "Senior data engineer – platform") or
  // an ambiguous abbreviation into a different job.
  function anyLevel(title){
    const [level,...rest]=norm(title).split(' ')
    const roles=knownTitles.get(rest.join(' '))
    if(levels.has(level)&&roles?.length===1)return roles[0]
  }
  // A place of residence is a clue, not permission to assume a commute.
  // Propose the location for review only after two explicit clauses.
  // As with a remote request, the full sentence stays in the dialog.
  function localRequest(input){
    const first=input.match(/^(?:soy|trabajo como|i am|i['’]m|i work as) (?:(?:un|una|an?) )?([^,]{2,72}?)[,.]? (?:y |and )?(?:vivo en|resido en|i live in|i['’]m based in|based in) (.{2,72}?)\.?$/i)
    const home=first?null:input.match(/^(?:vivo en|resido en|i live in) (.{2,72}?)(?:, |,? (?:y|and) )(?:soy|busco (?:un )?(?:trabajo|empleo) como|quiero trabajar como|i am|i['’]m) (?:(?:un|una|an?) )?([^,]{2,72}?)\.?$/i)
    if(first||home){
      const rest=first?first[1]+' in '+first[2]:home[2]+' in '+home[1]
      return {rest,review:{local:true}}
    }
  }
  // A base city tells us where someone can work from, not where an
  // employer is based. Parse only complete clauses. Keep optional skills
  // and employer geography separate from filters that this catalog can
  // verify. The dialog must present these limits before applying a plan.
  function remoteRequest(input){
    if(!/\b(?:remot[eo]s?|remota|remotely|teletrabajo)\b/i.test(input))return
    let rest=input.replace(/\.$/,'')
    const review={}
    const prefer=rest.match(/,?\s+(?:preferiblemente (?:con|en)|a ser posible con|ideally (?:with|using)|preferably with)\s+([\p{L}\d.+# -]{1,36})$/iu)
    if(prefer){
      review.prefer=prefer[1]
      rest=rest.slice(0,prefer.index)
    }
    const employer=rest.match(/\s+(?:para empresas (europeas|de europa|de la ue)|for (european|eu)(?:-based)? companies)$/i)
    if(employer){
      review.employers=/\b(?:ue|eu)\b/i.test(employer[0])?'EU':'Europe'
      rest=rest.slice(0,employer.index)
    }
    const profile=rest.match(/^(?:soy|trabajo como|i am|i['’]m|i work as)\s+(?:(?:un|una|an?)\s+)?([^,]{2,72}?)[,.]?\s+(?:(?:y |and )?(?:vivo en|resido en|i live in|i['’]m based in|based in))\s+(.+?)(?:,?\s+(?:y |and )?)(?:(?:quiero trabajar|busco (?:un )?(?:trabajo|empleo)) en remoto|busco teletrabajo|(?:i )?want to work remotely|(?:i['’]m )?looking for remote work)$/i)
    const home=rest.match(/^(?:vivo en|resido en)\s+([^,]{2,65}?),?\s+(?:y )?(?:busco (?:un )?(?:trabajo|empleo)|quiero trabajar) (?:en )?remoto como (.{2,72})$/i)||
      rest.match(/^i live in (.{2,65}?),? (?:and )?(?:(?:i['’]m |i am )?looking for a remote job|(?:i )?want to work remotely) as (?:an? )?(.{2,72})$/i)
    const seeking=rest.match(/^(?:soy |i am |i['’]m )(?:(?:un|una|an?) )?([^,]{2,72}?),? (?:(?:y )?busco (?:un )?(?:trabajo|empleo) (?:en )?remoto desde|looking for remote work from) (.{2,72})$/i)
    const roleFirst=profile||seeking
    if(roleFirst||home){
      review.profile=true
      rest=roleFirst?roleFirst[1]+' remote from '+roleFirst[2]:home[2]+' remote from '+home[1]
    }
    if((review.profile||prefer||employer)&&/\b(?:desde|from)\s+/i.test(rest))return {rest,review}
  }
  const validDrive=value=>['30','45','60'].includes(value)
  const hasBudget=e=>validDrive(e.drive)||!e.drive&&['25','50','100'].includes(e.radius)
  const duration=/\d[ -]?min(?:s|utes?|utos?)?\b/i
  // Strip articles and trailing job labels only around a complete known
  // occupation. Keep unknown titles, specialisms and employer names intact.
  function requestedTitle(text){
    const title=text.replace(/^(?:an?|una?) /i,'').replace(/ (?:roles?|positions?)$/i,'')
    if(knownTitles.has(norm(title))||withLevel(title))return title
  }
  const introduction=/^(?:busco|buscar|(?:estoy )?buscando|(?:quiero|me gustar[ií]a)(?: encontrar)?|¿?hay(?= (?:ofertas?|trabajos?|empleos?|puestos?|vacantes?))|(?:i am |i['’]m )?looking for|(?:i want|i['’]d like)(?: to)?) /i
  const work=/^(?:trabajar(?: de| como)?|work(?: as(?: an?)?)?)(?: |$)/i
  const jobs=/^(?:(?:una? )?(?:ofertas?(?: de (?:trabajo|empleo))?|trabajos?|empleos?|puestos?(?: de trabajo)?|vacantes?)(?: de| como)?|(?:a )?(?:jobs?|roles?|positions?)(?: for| as(?: an?)?)?)(?: |$)/i
  const negative=/\b(?:no|not|without|sin|except|excepto|menos|or|o|neither|nor|ni|never|nunca|excluding|excluyendo|cannot|non[- ](?:remote|hybrid)|(?:do|does|did|ca|wo|would|is|are)n['’]t)\b/i
  // Split only at explicit qualifiers. A failed parse always leaves the user's
  // literal query available. In particular "not remote" is not a Remote filter.
  function phrase(raw){
    let rest=raw.trim().replace(/\s+/g,' '),radius='',explicit=false
    const picked=[],chunks=[]
    const empty={picked:[],chunks:[]}
    // A final state abbreviation in "Portland, OR" is not a disjunction.
    const statement=rest.replace(/,\s*OR$/i,'')
    if(!rest||rest.length>160||negative.test(statement)||/["*]/.test(rest))return empty
    const request=remoteRequest(rest)||localRequest(rest)
    if(request)rest=request.rest
    // Only consume minutes in a location clause. A duration on its own
    // could describe a shift, and other modes have no driving estimate.
    const trip=rest.match(/(?:^| )(?:(?:within(?: a)?|up to|a|hasta) )?(30|45|60)[ -]?min(?:s|utes?|utos?)?\.?(?: (?:en (?:coche|auto|carro)|conduciendo|drive|driving|by car))? (?:desde|de|from|of) (?=\S)/i)
    const drive=trip?.[1]
    if(trip){
      rest=rest.replace(trip[0],' near ').replace(/ (?:en (?:coche|auto|carro)|by car)$/i,'').trim()
      if(duration.test(rest)||/\b(?:by (?:bus|train|subway|bike)|on foot|public (?:transport|transit)|en (?:bus|autob[uú]s|tren|metro|bici|transporte)|a pie|andando|walking|shift|turno|jornada)\b/i.test(rest))return empty
      explicit=true
    }
    const area=rest.match(/(?:^|\s+)(?:within\s+|a\s+)?(25|50|100)\s*km(?:\s+(?:of|de))?(?=\s|$)/i)
    if(area){
      if(drive)return empty
      radius=area[1]
      rest=rest.replace(area[0],area.index+area[0].length===rest.length?'':' near ').trim()
      explicit=true
      if(!rest)return empty
    }
    rest=rest.replace(/(^| )(?:(?:en|por) las afueras de|en los alrededores de|(?:in|on) the outskirts of|around) /gi,'$1near ')
    for(const [re,type,name,value] of [
      [/\b(?:remote(?:ly)?|remot[oa]s?|teletrabajo|wfh|desde casa|work from home)\b/i,'mode','Remote','remote'],
      [/\b(?:hybrid|h[ií]brid[oa]s?)\b/i,'mode','Hybrid','hybrid'],
      [/\b(?:posted today|today|hoy)\b/i,'age','Posted today','1'],
      // JS word boundaries treat an initial accented vowel as punctuation.
      [/(?<![\p{L}\p{N}])(?:last (?:7 days|week)|past week|esta semana|[uú]ltimos 7 d[ií]as)\b/iu,'age','Posted 7d','7']
    ]){
      const match=re.exec(rest)
      if(!match)continue
      let left=rest.slice(0,match.index),right=rest.slice(match.index+match[0].length)
      // "at Remote" names an employer. In "en híbrido en Madrid" only
      // the first preposition belongs to the mode, even after a title.
      if(type==='mode'){
        if(/\b(?:at|para) $/i.test(left))continue
        if(left.endsWith('(')&&right.startsWith(')')){left=left.slice(0,-1);right=right.slice(1)}
        left=left.replace(/\b(?:en (?:modalidad )?|modalidad |que sean? )$/i,'')
        if(/^remotely$/i.test(match[0]))left=left.replace(/\bworking $/i,'')
      }
      if(picked.some(e=>e.type===type))return empty
      picked.push({type,name,value})
      rest=(left+' '+right).replace(/\s+/g,' ').trim()
    }
    // Remove a mode before reading the introduction: "trabajo híbrido
    // de ..." and "a remote job as ..." now have the same title boundary.
    const prior=rest
    rest=rest.replace(introduction,'')
    if(rest!==prior||picked.some(e=>e.type==='mode')||/^(?:trabajar (?:de|como)|work as) /i.test(rest))
      rest=rest.replace(work,'').replace(/^(?:como|as(?: an?)?) /i,'')
    rest=rest.replace(jobs,'').replace(/\s+jobs?$/i,'').trim()
    if(rest!==prior){
      explicit=true
      // Keep "para" as an employer marker unless the entire suffix is
      // a known title. Moving a "from" clause must preserve eligibility.
      const area=rest.match(/^(en|in|desde|from) (.+?) (?:para|for|como|as) (.+)$/i)
      const title=area&&requestedTitle(area[3])
      if(title)rest=title+' '+area[1]+' '+area[2]
      // "En ventas" can introduce a field, while "en Madrid" is a place.
      if(/^en /i.test(rest)){
        const field=rest.slice(3).split(/\s+(?:en|desde|con|para|cerca de)\s+/i)[0]
        if(requestedTitle(field)||norm(field)==='practicas')rest=rest.slice(3)
      }
    }
    const parts=rest.split(/(?:^|\s+)(at|in|en|para|with|con|near|cerca de|from|desde)\s+/i)
    for(let i=0;i<parts.length;i+=2){
      const pre=parts[i-1]?.toLowerCase()
      let text=parts[i].replace(/\s+jobs?$/i,'').trim(),qualifier=''
      if(!text)continue
      if(!pre&&(explicit||picked.length||parts.length>1))text=requestedTitle(text)||text
      if(pre||radius){
        const location=text.match(/^([^,]+),\s*([^,]+)$/)
        if(location&&(!pre||['in','en','near','cerca de','from','desde'].includes(pre))){
          text=location[1].trim()
          qualifier=location[2]
        }
      }
      chunks.push({text,pre,qualifier,singleTerm:/^\p{L}{3,}$/u.test(parts[i].trim())})
    }
    // Explicit km and driving clauses also produce "near" internally.
    // Only propose a default for an unmeasured request. A radius includes
    // the centre, so even an exact match needs the user's confirmation.
    let review=request?.review
    if(!radius&&!drive&&chunks.some(c=>c.pre==='near'||c.pre==='cerca de')){
      if(duration.test(raw)||/\d\s*km\b/i.test(raw))return empty
      radius='25'
      review={...review,nearby:true}
    }
    return {picked,chunks,radius,explicit,review,...(drive&&{drive})}
  }
  // Only a posting location and a remote origin can both be qualified.
  // Four parts plus two qualifiers leave room for the input and seed in
  // the eight-fragment cache. Preserve review flags even for longer drafts.
  const withinBudget=chunks=>chunks.length<=4&&chunks.filter(c=>c.qualifier).length<=2
  function partsFor(input){
    const {chunks}=phrase(input)
    return withinBudget(chunks)?chunks.flatMap(c=>[c.text,c.qualifier].filter(Boolean)):[]
  }
  // A phrase without "in" or "en" is only a possible split. Check it
  // after a literal zero or for a known multiword alias. Never drop a word.
  // The full title and place still have to exist in this edition.
  function shorthand(input,parsed=phrase(input)){
    if(symbol(input))return
    if(parsed.chunks.length!==1)return
    const [{text,pre,qualifier}]=parsed.chunks
    if(pre||qualifier||!/^[\p{L}\p{M} '’,-]+$/u.test(text))return
    const whole=norm(text)
    if(knownTitles.has(whole)||withLevel(whole))return
    const words=text.split(' ')
    if(words.length>10)return
    // Prefer "sales engineer" to "sales" and require a word boundary.
    for(let i=words.length-1;i>=Math.max(1,words.length-4);i--){
      const title=words.slice(0,i).join(' ').replace(/,$/,'')
      if(title.includes(','))continue
      const term=norm(title),roles=knownTitles.get(term)||withLevel(term)?.map(e=>e.name)
      if(!roles&&!/\b(?:developer|engineer|analyst|manager)$/i.test(title))continue
      const place=words.slice(i).join(' ')
      if(place.includes(',')||norm(place).length<2)return
      const alias=i>=2&&roles?.length===1&&norm(roles[0])!==term
      return {...parsed,implicit:whole,alias,chunks:[{text:title},{text:place,pre:'in'}]}
    }
  }
  const geo=['city','country','region']
  // Exact matches first. If the first two letters are wrong, the current shard
  // cannot help. Fall back to the already-downloaded seed for one edit only.
  function resolve(text,types,lookup,seed,{cc,allowed,allCities}={}){
    const q=norm(text)
    if(!q||symbol(text))return []
    const relevant=e=>types.includes(e.type)&&(!cc||e.cc===cc)&&(!allowed||allowed(e))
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
    // A city called Mexico must not silently narrow a search for the
    // country. Leave both readings visible for an unqualified job location.
    // Remote eligibility and explicit city qualifiers have different rules.
    const countryToo=types===geo&&chosen==='city'&&exact.some(e=>e.type==='country')
    const result=matches.filter(e=>e.type===chosen||countryToo&&e.type==='country').sort((a,b)=>
      Number(b.type==='country')-Number(a.type==='country')||
      Number(b.terms[0]===q)-Number(a.terms[0]===q)||
      (b.n||b.weight||0)-(a.n||a.weight||0))
    // A lower-ranked homonym can rule out a region even when it won't
    // appear in the three suggestions for remote eligibility.
    if(allCities&&chosen==='city'&&exact.length)return result
    return result.slice(0,3).map(e=>exact.length?e:{...e,approximate:true})
  }
  // Match a qualifier against the city's actual market before truncating
  // the list of homonyms. "CA" may be Canada or California. If both fit
  // the city, keep both choices and let the normal ambiguity rules apply.
  function qualifiedCities(text,qualifier,lookup,seed,allCities){
    const suffix=norm(qualifier)
    const regions=lookup(suffix).filter(e=>e.type==='region'&&e.terms.includes(suffix))
    if(/^[a-z]{2}$/.test(suffix)){
      const state=seed.find(e=>e.type==='region'&&e.value==='US.'+suffix.toUpperCase())
      if(state)regions.push(state)
    }
    const market=resolve(qualifier,['country'],lookup,[])[0]
    const matchesRegion=e=>regions.some(r=>r.cc===e.cc&&r.name===e.region)
    const allowed=e=>matchesRegion(e)||market?.cc===e.cc
    if(!market&&!regions.length)return []
    return resolve(text,['city'],lookup,seed,{allowed,allCities}).map(e=>
      market?.approximate&&!matchesRegion(e)?{...e,approximate:true}:e)
  }
  // Accept "London UK" without a comma only when the city and country
  // both match exactly. The country seed is already local. Looking up
  // the shorter city uses the same prefix shard as the original phrase.
  function withCountrySuffix(text,lookup,seed,allCities){
    const q=norm(text)
    if(!q.includes(' '))return []
    for(let i=q.indexOf(' ');i!==-1;i=q.indexOf(' ',i+1)){
      const suffix=q.slice(i+1)
      const country=seed.find(e=>e.type==='country'&&e.terms.includes(suffix))
      if(!country)continue
      const cities=resolve(q.slice(0,i),['city'],lookup,[],{cc:country.cc,allCities}).filter(e=>!e.approximate)
      if(cities.length)return cities
    }
    return []
  }
  // Country is the filter. Explain it with a region only when every exact
  // candidate left by the qualifier in that country supports the label.
  function remoteRegion(city,choices){
    if(typeof city.region!=='string')return
    const region=city.region.trim(),label=norm(region)
    if(!label||label===norm(city.name))return
    for(const other of choices){
      if(other===city||other.cc!==city.cc||other.approximate)continue
      if(typeof other.region!=='string'||norm(other.region)!==label)return
    }
    return region
  }
  // Return distinct readings, not a union of unrelated jobs. The menu presents
  // them separately. Spelling fixes always need explicit confirmation.
  function interpretations(input,lookup,seed=[],country='',parsed=phrase(input)){
    const {picked,chunks,radius,drive,explicit,implicit,review}=parsed
    if(!withinBudget(chunks)||!chunks.length&&!picked.length)return []
    // Preserve a multiword title or employer intact, even if its ending
    // looks like a city or a two-letter country code.
    if(implicit&&lookup(implicit).some(e=>e.terms.includes(implicit)))return []
    const from=picked.some(e=>e.value==='remote')&&chunks.some(c=>['from','desde'].includes(c.pre))
    // A standalone origin needs a complete name. Keep the ordinary menu
    // when an employer, a posting location or another intent shares it.
    if(!picked.length&&chunks.length===1&&!chunks[0].pre&&!explicit&&!symbol(input)){
      const q=norm(input),exact=lookup(q).filter(e=>e.terms.includes(q))
      if(exact.length&&exact.every(e=>e.type==='city'&&e.originOnly))
        return exact.filter(e=>e.terms[0]===q&&(!country||country===e.cc)&&hasBudget(e)).slice(0,3).map(e=>[e])
    }
    // Both tables are part of the small seed. Never guess a preferred
    // skill or use the person's city as a hard posting location.
    const skill=review?.prefer&&seed.find(e=>e.type==='skill'&&e.terms.includes(norm(review.prefer)))
    if(review?.prefer&&!skill)return []
    // Remote eligibility uses its own catalog tags. A country filter instead
    // describes where the job is listed and can give a very different result.
    let plans=[picked.filter(e=>!from||e.value!=='remote')],hasCity=false
    for(const chunk of chunks){
      const {text,pre,qualifier}=chunk
      const source=['from','desde'].includes(pre)
      const eligible=source&&from
      const location=source&&!from||!!radius&&chunks.length===1||pre&&['in','en','near','cerca de'].includes(pre)
      const types=eligible?qualifier?['city']:['country','city']:['at','para'].includes(pre)?['org','company']:
        ['con','with'].includes(pre)?['skill']:location?radius||drive||source||qualifier?['city']:geo:
        ['role','org','company','skill']
      const cc=location?country:''
      let choices=qualifier?qualifiedCities(text,qualifier,lookup,seed,eligible):
        (types.includes('role')&&!symbol(text)?withLevel(text):null)??resolve(text,types,lookup,seed,{cc,allCities:eligible})
      if(qualifier&&cc)choices=choices.filter(e=>e.cc===cc)
      if(!choices.length&&!qualifier&&!implicit&&(location||eligible))
        choices=withCountrySuffix(text,lookup,seed,eligible).filter(e=>!cc||e.cc===cc)
      // The first "en" in a job request may mean an employer. A later
      // place makes that reading explicit, otherwise offer both meanings.
      if(explicit&&(!radius||review?.nearby)&&!drive&&pre==='en'&&!qualifier&&chunk===chunks[0]){
        const employers=resolve(text,['org','company'],lookup,seed)
        if(employers.length){
          const place=chunks.slice(1).some(c=>['in','en','near','cerca de'].includes(c.pre))
          if(!choices.length||choices[0].approximate||place)choices=employers
          else choices=[choices[0],employers[0],...choices.slice(1)]
        }
      }
      if(implicit){
        if(!choices.length||choices.some(e=>e.approximate||!(location?['city','country']:['role']).includes(e.type)))return []
        choices=choices.map(e=>({...e,implicit:true,alias:parsed.alias}))
      }
      // A rare title may miss the top-title dictionary. Accept a known skill
      // followed by a profession without stripping words or assuming seniority.
      if(!choices.length&&!pre&&!location&&chunks.length>1&&!symbol(text)){
        const skill=text.match(/^(.+) (engineer|developer|architect|analyst|consultant|designer|specialist|administrator)$/i)?.[1]
        if(skill&&text.length<=80&&lookup(norm(skill)).some(e=>e.type==='skill'&&e.terms.includes(norm(skill)))){
          choices=[{type:'role',name:text}]
        }
      }
      if(!choices.length){
        if(pre||location||chunks.length===1&&!picked.length)return []
        choices=[{type:'text',name:text,singleTerm:chunk.singleTerm}]
      }
      if(eligible){
        const byCountry=new Map()
        for(const e of choices.slice(0,3)){
          if(byCountry.has(e.cc))continue
          const city=e.type==='city'
          const market=city?seed.find(row=>row.type==='country'&&row.cc===e.cc):e
          if(!market||city&&e.approximate)continue
          const note=city||review?{city:city?e.name:'',employers:review?.employers,prefer:skill?.name}:undefined
          const region=city&&remoteRegion(e,choices)
          if(region)note.region=region
          if(review?.nearby)note.nearby=true
          byCountry.set(e.cc,{type:'from',value:e.cc,cc:e.cc,name:'Remote from '+market.name,approximate:e.approximate,review:note})
        }
        choices=[...byCountry.values()]
        if(!choices.length)return []
      }
      if(review?.local&&location)choices=choices.map(e=>({...e,review}))
      if(location&&choices.some(e=>e.type==='city')){
        if(review?.nearby)choices=choices.filter(e=>!cc||e.cc===cc).map(e=>({...e,review}))
        if(source)choices=choices.filter(e=>e.originOnly)
        if(drive)choices=choices.filter(e=>e.commute===true||validDrive(e.drive))
        if(radius||drive)choices=choices.map(({drive:oldDrive,radius:oldRadius,...e})=>drive?{...e,drive}:{...e,radius})
        else choices=choices.filter(e=>!e.originOnly||hasBudget(e)&&!duration.test(input))
        if(!choices.length)return []
        hasCity=true
      }
      // Take one reading per existing branch before adding more places. With
      // "PM in Madrid" both professions should be visible before a second Madrid.
      plans=choices.flatMap(e=>plans.map(plan=>e.type==='text'?[e,...plan]:[...plan,e])).slice(0,3)
    }
    if((radius||drive)&&!hasCity)return []
    const valid=plans.filter(plan=>{
      if(review?.nearby&&!review.local&&!review.employers&&!review.prefer&&!review.profile){
        if(plan.some(e=>e.approximate))return false
      }else if(review){
        if(plan.some(e=>e.type==='text'||e.approximate))return false
        if(review.local){
          if(plan.length!==2||!plan.some(e=>e.type==='role')||!plan.some(e=>geo.includes(e.type)))return false
        }else if(!from)return false
      }
      const dimensions=plan.map(e=>geo.includes(e.type)?'area':group(e.type)).filter(g=>g!=='skill')
      if(new Set(dimensions).size!==dimensions.length)return false
      if(plan.length>1||explicit||chunks[0]?.pre)return true
      const first=plan[0]
      // A standalone spelling fix belongs to the literal keyword path.
      // Suggest a single translated title only for a known alias.
      return first?.type==='role'&&first.terms.includes(norm(input))&&norm(first.name)!==norm(input)
    })
    // A preference is not a requirement. Offer title-only skill matching
    // as an explicit second option, never as a silent replacement.
    if(skill&&valid.length===1&&!valid[0].some(e=>e.type==='skill'))valid.push([...valid[0],skill])
    return valid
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
        if(entry.radius&&entry.radius!==existing.radius||entry.drive&&entry.drive!==existing.drive)return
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
  const singlePlace=e=>e.originOnly||e.commute===true&&validDrive(e.drive)
  // Represent the draft as editable entries. Only convert to the canonical API shape
  // when requesting a count, preview or search.
  function merge(list,entry){
    const g=group(entry.type)
    let next=list.filter(e=>key(e)!==key(entry))
    if(['age','text','mode'].includes(g))next=next.filter(e=>group(e.type)!==g)
    if(g==='place')next=next.filter(e=>e.type!=='country'&&
      !(group(e.type)==='place'&&(singlePlace(entry)||singlePlace(e))))
    if(g==='country')next=next.filter(e=>group(e.type)!=='place')
    return [...next,entry]
  }
  // Simple filters have a portable URL representation. Additional roles, skills and
  // alternative locations use the versioned entity grammar.
  function filters(list){
    if(list.some(singlePlace)&&list.filter(e=>geo.includes(e.type)).length>1)list=list.reduce(merge,[])
    const f={},tokens=[]
    const places=list.filter(e=>group(e.type)==='place'),countries=list.filter(e=>e.type==='country')
    const employers=list.filter(e=>group(e.type)==='company')
    if(places.length&&places.every(e=>e.cc===places[0].cc))f.country=places[0].cc
    for(const e of list){
      const v=e.value??e.name
      if(e.type==='text'){f.q=v;if(e.title)f.scope='title'}
      else if(e.type==='city'&&places.length===1){f.city=v;if(e.drive)f.drive=e.drive;else if(e.radius)f.radius=e.radius}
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
  // Describe a loose title match without another API request. This is
  // evidence about the words, never an assertion about the job or the CV.
  // In an OR group, one continuous match is enough to suppress the note.
  function separatedTitle(title,entities,pairs){
    if(!entities)return
    const roles=JSON.parse(entities).filter(([type])=>type==='role')
    if(!roles.length)return
    function fold(value){
      let text=' '+norm(value)+' '
      for(const [a,b] of pairs)text=text.replaceAll(' '+b+' ',' '+a+' ')
      return text
    }
    const full=fold(title)
    let loose
    for(const [,role] of roles){
      if(role.includes('*')||symbol(role))return
      const query=fold(role)
      if(full.includes(query))return
      const tokens=query.trim().split(' ')
      if(tokens.length>1&&tokens.every(w=>full.includes(' '+w+' ')))loose??=role
    }
    return loose
  }
  // FTS can find "sales", "in" and "Madrid" in three unrelated fields.
  // A verified, fully parsed request can be stronger than those matches.
  // Keep the text route for partial parses, spelling guesses and
  // failures to obtain a reliable count. Uncertain splits require a choice.
  function submission(matches,plans){
    if(plans?.[0]?.entries.some(e=>e.review))return 'choose'
    if(matches==null||plans?.[0]?.count==null)return 'literal'
    const first=plans[0]
    const entries=first.entries
    if(entries.some(e=>e.type==='city'&&(e.originOnly||validDrive(e.drive))))return 'choose'
    if(first.translated)return !matches&&first.count>0?'choose':'literal'
    if(entries.some(e=>e.implicit)){
      // A translated role can be much broader than scattered literal
      // matches. Only suggest the split if it adds results. Always ask.
      const offer=!matches||entries.some(e=>e.implicit&&e.alias)
      return offer&&first.count>matches?'choose':'literal'
    }
    if(entries.some(e=>e.approximate))return 'literal'
    const place=entries.some(e=>geo.includes(e.type)||e.type==='from')
    const text=entries.find(e=>e.type==='text')
    // Keep C++ / C# / F# / .NET and single terms missing from the
    // dictionary as keywords. Do not infer a role from a partial title.
    if(text){
      const intact=text.singleTerm||!matches&&symbol(text.name)
      return place&&intact&&first.count>matches?'choose':'literal'
    }
    const mode=entries.some(e=>e.type==='mode')
    const company=entries.some(e=>group(e.type)==='company')
    if(!place&&!mode&&!company)return 'literal'
    // Never invent an opening outside the requested employer or city.
    // A zero at the intersection is a valid result, with explicit ways
    // to widen the search. An empty role translation is weaker evidence.
    const intersection=company&&(place||mode)
    if(!first.count&&matches&&!intersection)return 'literal'
    if(plans.length>1){
      const signature=entries=>entries.filter(e=>e.type!=='city').map(key).join('|')
      const city=first.entries.find(e=>e.type==='city')
      if(!city||plans.some(p=>signature(p.entries)!==signature(first.entries)||
        p.entries.find(e=>e.type==='city')?.name!==city.name))return 'choose'
      if(plans.slice(1).some(p=>p.count!==0))return 'choose'
    }
    // Keep an explicit empty intersection editable. E.g. a senior role
    // in a small city can offer all levels or the same level nationwide.
    const role=entries.some(e=>e.type==='role')
    return first.count>0||intersection||!matches&&role&&(place||mode)?'open':'literal'
  }
  // A fixed delay can fire once per character on touch keyboards. Extend
  // only the remote preview. The median ignores a single pause in fast
  // typing and a quick pair of taps in slower typing. Two quick gaps
  // restore the normal delay. Paste, IME and long pauses start fresh.
  // The dialog keeps only two intervals. These timings never leave it.
  function previewDelay(){
    let last,previous=0,older=0
    return (at,kind)=>{
      const editing=kind==='insertText'||kind==='deleteContentBackward'||kind==='deleteContentForward'
      const gap=editing&&at>last&&at-last<900?at-last:0
      const pace=gap?[older,previous,gap].sort((a,b)=>a-b)[1]:0
      older=gap?previous:0
      previous=gap
      last=editing?at:undefined
      return Math.max(340,Math.min(700,Math.round(pace*1.45)))
    }
  }
  function plainCompanyText(value,q){
    if(q.length<3||q.length>70||symbol(value)||!(/^[\p{L}\d][\p{L}\p{M}\d '&.’+-]*$/u.test(value)))return false
    if(q.split(' ').length>4)return false
    const parsed=phrase(value)
    if(parsed.picked.length||parsed.explicit||parsed.radius||parsed.drive||
       parsed.chunks.length!==1||parsed.chunks[0].pre)return false
    return !/\b(?:jobs?|trabajo|empleo|hiring|vacantes?|looking|busco|engineer|ingenier[oa]|developer|software|desarrollador[a]?|camarero|barista|designer|manager|analyst|tecnico|remote|remoto|senior|junior|intern|practicas|en|in|near|desde|from|km)\b/.test(q)
  }
  // A low-confidence invitation, never a claim that the employer is
  // missing. A filter may simply hide its jobs. Give spelling, role and
  // place suggestions the first chance to solve a zero-result search.
  function companyHint(raw,rows=[]){
    const value=raw.trim(),q=norm(value)
    if(!plainCompanyText(value,q)||rows.some(e=>e.terms.includes(q)))return false
    return !q.includes(' ')||/\b(?:labs?|inc|group|technologies|studio|systems|solutions|corp|ltd|sa|sl|gmbh|holdings|company|health|capital|bank|ventures)\b/.test(q)||
      value.split(/\s+/).every(word=>/^\p{Lu}/u.test(word))
  }
  // Capitalization and business suffixes are only hints for an invitation.
  // An indexed name needs distinct words and must leave known titles alone.
  function companyQuery(input){
    const q=norm(input),words=q.split(' ')
    return words.some(w=>w!==words[0])&&words.some(w=>w.length>=3)&&
      !knownTitles.has(q)&&!withLevel(q)&&plainCompanyText(input.trim(),q)&&!shorthand(input)
  }
  const employerName=name=>name.trim().normalize('NFC').toLowerCase()
  function companyEntry(input,rows,seed=[]){
    const q=norm(input)
    let found
    // Test the whole prefix, before ranking or truncating. An alias, a
    // homonym or a different intent can be outside the visible shortlist.
    for(const entry of rows){
      if(!entry.terms.includes(q))continue
      if(found||group(entry.type)!=='company'||entry.exact===false||
        employerName(entry.name)!==employerName(input)||!Number.isSafeInteger(entry.n)||entry.n<=0||
        entry.type==='org'&&(typeof entry.value!=='string'||!/^[a-f0-9]{20}$/.test(entry.value)))return
      found=entry
    }
    // The seed can veto a conflicting identity, but is never a full index.
    if(found&&seed.some(e=>e.terms.includes(q)&&(key(e)!==key(found)||e.name!==found.name||e.n!==found.n)))return
    return found
  }
  // The literal first page ranks exact titles ahead of employer matches.
  // Require evidence of both the employer and a different, longer name
  // supplying the same words. Counts alone cannot explain a keyword hit.
  function companyWins(entry,page){
    if(!Number.isSafeInteger(page?.matches)||page.matches<=entry.n||page.offset||page.completion||
      !Array.isArray(page.cards)||page.cards.length>page.matches)return false
    const name=employerName(entry.name),q=norm(name),tokens=q.split(' ')
    const org=entry.type==='org'?entry.value:null
    let exact=0,other=0
    for(const card of page.cards){
      if(typeof card?.title!=='string'||!card.title.trim()||typeof card.company!=='string')return false
      const title=norm(card.title).split(' ')
      if(tokens.every(word=>title.includes(word)))return false
      if(employerName(card.company)===name){
        if(card.org&&card.org!==org)return false
        exact++
      }else{
        if(org&&card.org===org)return false
        const label=norm(card.company),words=label.split(' ')
        // A complete phrase inside another brand can itself be a partial
        // company lookup. Only override scattered matches across its words.
        if((' '+label+' ').includes(' '+q+' ')||words.length<=tokens.length||
          !tokens.every(word=>words.includes(word)))return false
        other++
      }
    }
    return exact>0&&exact<=entry.n&&other>0&&other<=page.matches-entry.n
  }
  return {companyHint,companyQuery,companyEntry,companyWins,previewDelay,norm,shard,group,key,labels,names,index,near,correction,rank,aliases,occupations,coreRoles,phrase,partsFor,shorthand,interpretations,interpret,refine,merge,filters,symbol,countBucket,countFile,tableCount,submission,spanishForms,localTitles,separatedTitle,anyLevel}
})()
if(typeof module!=='undefined')module.exports=EntitySearch
