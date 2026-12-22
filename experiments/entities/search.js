'use strict'
// Unified search for the story, header and explorer. Each open dialog owns its
// input, pending requests and keyboard cursor. The static dictionary outlives the
// dialog.
;(()=>{
  const {key,labels,group,rank,merge,shard,norm,index,filters,partsFor,interpretations,refine}=EntitySearch
  const loaded=new Map()
  // Entity dictionaries are shared static assets. Only a paused keyword
  // preview or a submitted search sends text to the map origin.
  // Keep failed reads scoped to their edition. A late error from an old
  // request must not evict a newer manifest or spelling dictionary.
  let edition={path:entityIndex}
  function dictionary(){
    if(mapConfig.checkingIndex)return mapConfig.checkingIndex.then(dictionary)
    const cache=edition
    return cache.manifest??=readJSON(cache.path).catch(err=>{cache.manifest=null;throw err})
  }
  const jobs=n=>jobCountText(n)
  const journey=e=>e.type==='city'&&(e.originOnly||['30','45','60'].includes(e.drive))
  const journeyPlans=plans=>plans?.some(p=>p.entries.some(journey))
  const budget=e=>e.drive?'Within '+e.drive+' min by car from ':e.radius?'Within '+e.radius+' km of ':''
  const placeKind=e=>e.originOnly?'Starting point · jobs nearby':'Starting point'
  const placeHint=e=>[journey(e)?placeKind(e):'City',e.region!==e.name&&e.region,countryName(e.cc)].filter(Boolean).join(' · ')
  // A single, edition-bound file can answer e.g. London in three countries.
  // Keep the last four files, never the full dictionary. Any missing file or
  // extra filter falls back to one exact count at the search origin.
  const recentTables=new Map()
  // The edition belongs to this tab, even when Enter closes the dialog
  // before the check finishes. Native form submissions can also need it
  // before opening a dialog to interpret a departure.
  function checkIndex(){
    if(!mapConfig.checkAdditions||mapConfig.checkingIndex)return
    const check=mapConfig.checkAdditions().then(current=>{
      if(!current||current.entities===edition.path)return
      edition={path:current.entities}
      loaded.clear()
      recentTables.clear()
    }).finally(()=>{
      if(mapConfig.checkingIndex===check)mapConfig.checkingIndex=null
    })
    mapConfig.checkingIndex=check
  }
  function preferredPlaces(plans){
    // Keep the intended place first even when empty. In the rest of the
    // menu, surface other cities with openings before verified zeros.
    if(plans.length<3||!plans.every(p=>p.focus.type==='city'&&p.focus.name===plans[0].focus.name))return plans
    const tail=plans.slice(1).sort((a,b)=>Number(a.count===0)-Number(b.count===0))
    return tail.some((p,i)=>p!==plans[i+1])?[plans[0],...tail]:plans
  }
  async function fillCounts(plans,signal,base,submitted=false){
    if(!plans?.length||signal.aborted||plans[0].count!=null)return plans
    // A journey is an explicit choice even without a verified count. City
    // totals describe postings at the centre, not reachable destinations.
    if(journeyPlans(plans))return plans
    // Plain locations already carry verified totals for this edition.
    if(plans.every(p=>p.next.length===1&&['country','city'].includes(p.focus.type)&&
      !p.focus.radius&&!p.focus.drive&&Number.isSafeInteger(p.focus.n))){
      for(const p of plans)p.count=p.focus.n
      return preferredPlaces(plans)
    }
    const f=filters(plans[0].next)
    const {counts}=await dictionary()
    const file=EntitySearch.countFile(f,counts,plans[0].next)
    if(file&&!signal.aborted){
      try{
        const table=recentTables.get(file)||await sharedRead('counts:'+file,signal,abort=>readJSON(file,abort))
        if(signal.aborted)return plans
        for(const plan of plans)plan.count=EntitySearch.tableCount(filters(plan.next),table,mapConfig.newIndex?.version||mapConfig.version,counts)
        if(plans[0].count!=null){
          if(!recentTables.has(file)&&recentTables.size>=4)recentTables.delete(recentTables.keys().next().value)
          recentTables.set(file,table)
          const local=titleOption(plans,base)
          if(local){
            local.count=EntitySearch.tableCount(filters(local.next),table,mapConfig.newIndex?.version||mapConfig.version,counts)
            if(local.count)return [local,...plans]
          }
          return preferredPlaces(plans)
        }
      }catch(error){if(signal.aborted)throw error}
    }
    if(!signal.aborted){
      // Check the optional skill independently. A failed secondary read
      // is unknown and must never be displayed as zero.
      const count=async p=>{p.count=(await mapData({...filters(p.next),count:1},signal)).matches}
      const other=plans.find(p=>p.withPreference)
      await Promise.all([count(plans[0]),other&&count(other).catch(()=>{})])
    }
    // A radius, work mode or employer cannot use the static table. Only
    // spend a second count on a submitted zero, never on a typing pause.
    const local=submitted&&!signal.aborted&&titleOption(plans,base)
    if(local){
      try{
        local.count=(await mapData({...filters(local.next),count:1},signal)).matches
        if(local.count)return [local,...plans]
      }catch{} // The regular list of interpretations is still usable.
    }
    return plans
  }
  // Only present a spelling alternative if the corrected text actually finds jobs
  // with the other selected filters still in place.
  async function corrected(list,signal){
    const text=list.find(e=>e.type==='text')
    if(!text||text.name.includes('*'))return
    const cache=edition
    const words=await (cache.spelling??=dictionary().then(d=>readJSON(d.spelling)).catch(err=>{cache.spelling=null;throw err}))
    const name=EntitySearch.correction(text.name,words)
    if(!name||name.length>160||signal.aborted)return
    const next=list.map(e=>e===text?{...e,name}:e)
    const {matches}=await mapData({...filters(next),count:1},signal)
    if(matches)return {name,next,matches}
  }
  const inspectLink=value=>mapConfig.companyLinks?.inspect(value)
  const icons={city:'pin',region:'pin',country:'globe',company:'briefcase',org:'briefcase',role:'briefcase',
    skill:'lens',text:'lens',mode:'laptop',age:'compass',from:'globe',since:'compass'}
  function icon(type){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    const use=document.createElementNS(svg.namespaceURI,'use')
    use.setAttribute('href','#'+icons[type])
    svg.setAttribute('aria-hidden','true')
    svg.append(use)
    return svg
  }
  function mark(e){
    const wrap=node('span','','entityMark')
    if(e.logo){
      const img=node('img','')
      img.alt='';img.src=(e.logo.startsWith('/map-icons/')?mapConfig.api||'':'')+e.logo
      img.onerror=()=>wrap.replaceChildren(icon(e.type))
      wrap.append(img)
    }else if(e.cc&&hasFlag(e.cc))flagLabel(wrap,e.cc,'')
    else wrap.append(icon(e.type))
    return wrap
  }
  // Subscribe to the next prefix before cancelling the previous input.
  // Successive keystrokes often need the same shard. Keep the seed and a
  // small recency-ordered working set for backspace and edits.
  function readGroup(k,signal){
    // Choose the cache key only after the edition is known. Discard
    // superseded prefixes before they can start a manifest download.
    if(signal?.aborted)return Promise.reject(signal.reason)
    if(mapConfig.checkingIndex)return mapConfig.checkingIndex.then(()=>readGroup(k,signal))
    if(loaded.has(k))return Promise.resolve(loaded.get(k))
    const generation=edition.path
    return sharedRead('entity:'+generation+k,signal,async abort=>{
      const config=await dictionary()
      if(abort.aborted)throw abort.reason
      if(generation!==edition.path)return readGroup(k,abort)
      const path=config.groups[k]
      const rows=path?await readJSON(path,abort):k==='seed'?config.seed:[]
      if(abort.aborted)throw abort.reason
      if(generation!==edition.path)return readGroup(k,abort)
      const list=rows.map(index)
      edition.version=config.version
      loaded.set(k,list)
      if(loaded.size>8){
        const first=[...loaded.keys()].find(id=>id!=='seed')
        loaded.delete(first)
      }
      return list
    })
  }
  const lookup=q=>loaded.get(shard(q))||loaded.get('seed')||[]
  function groupsFor(input){
    const keys=new Set(['seed'])
    if(norm(input))keys.add(shard(norm(input)))
    for(const text of partsFor(input))if(norm(text).length>=2)keys.add(shard(norm(text)))
    return keys
  }
  // The dialog and the empty screen must agree on every filter and its count.
  // A phrase never replaces a confirmed company, country or radius.
  function readings(value,base,title,parsed){
    const country=base.find(e=>e.type==='country'||e.type==='city')?.cc
    const plans=interpretations(value,lookup,loaded.get('seed')||[],country,parsed)
    const rows=[]
    for(const entries of plans){
      const next=refine(base,entries,title)
      if(!next)continue
      const place=entries.find(e=>e.type==='city')
      const from=entries.find(e=>e.type==='from')
      // The city behind remote eligibility can differ from the job location.
      const {city,region}=from?.review||{}
      const focus=place||entries.find(e=>e.cc||e.logo)||entries[0]
      const review=city?from.review:entries.find(e=>e.review)?.review
      const withPreference=!!review?.prefer&&entries.some(e=>e.type==='skill'&&e.name===review.prefer)
      const name=entries.map(e=>e.type==='skill'?e.name+' in title':short(e)).join(' · ')
      const location=place?journey(place)?placeHint(place):[place.region!==place.name&&place.region,countryName(place.cc)].filter(Boolean).join(', '):''
      const origin=city&&region&&norm(region)!==norm(city)?city+', '+region:city
      const preference=review?.prefer&&(withPreference?'Require a title mention':review.prefer+' optional')
      const hint=origin?[
        place?'Work from '+origin:origin,
        location&&!journey(place)?'Jobs in '+location:location,
        preference
      ].filter(Boolean).join(' · '):preference||location||from&&'Eligible location · check the posting'||
        entries.map(e=>labels[e.type]).join(' + ')
      const limits=[]
      // “Outskirts” has no fixed boundary. Always show the proposed
      // radius, and make the inclusion of the centre explicit before
      // the visitor accepts it. The original words remain selectable.
      if(review?.nearby&&place?.radius)limits.push('The suggested '+place.radius+' km radius includes the city centre.')
      if(review?.local)limits.push('Search by job location. Remote eligibility is a separate filter.')
      if(city)limits.push('For '+city+', we search by country of residence.')
      const check=city?['remote eligibility']:[]
      if(review?.employers)check.push('employer location ('+review.employers+')')
      if(review?.prefer&&!withPreference)check.push(review.prefer)
      if(check.length){
        const finalCheck=check.pop()
        limits.push('Check '+(check.length?check.join(', ')+' and ':'')+finalCheck+' in each posting.')
      }
      rows.push({entries,next,name,hint,focus,withPreference,review,limits:limits.join(' ')})
    }
    return rows
  }
  // An empty keyword search or a known multiword alias can justify
  // checking one extra place shard. This runs after a pause or submit.
  // A split always needs a separate click or keyboard confirmation.
  async function candidateReadings(value,base,title,signal,matches,plans=readings(value,base,title)){
    if(matches==null||plans.length&&matches>0)return plans
    const pair=EntitySearch.shorthand(value)
    if(!pair||signal.aborted||matches>0&&!pair.alias)return plans
    try{
      await readGroup(shard(norm(pair.chunks[1].text)),signal)
      if(!signal.aborted){
        const proposed=readings(value,base,title,pair)
        if(proposed.length)return proposed
      }
    }catch{} // An optional dictionary cannot disable the ordinary search.
    return plans
  }
  // One short-lived draft in memory makes "edit original words" possible.
  // It is never added to share URLs, local storage or event payloads.
  let original
  // The evaluator can ask about known preferences that the title index
  // cannot verify. Keep them out of the server request, saved filters and
  // shortlist. Only dictionary values cross this boundary, never the draft.
  reviewForEvaluation=context=>{
    if(!original?.review||context?.data!==last||original.id!==searchId(context.filters))return
    const {employers,prefer}=original.review
    const questions=[]
    if(employers)questions.push('whether the employer is based in '+(employers==='EU'?'the EU':'Europe'))
    if(prefer)questions.push('how the role uses '+prefer)
    if(questions.length)return 'Check '+questions.join(' and ')+'. Mark anything the posting does not confirm as unknown.'
  }
  function accept(plan,input,base,title,wordCount){
    const automatic=wordCount!=null
    original={input,base:base.slice(),title,id:searchId(filters(plan.next)),automatic,wordCount,limits:plan.limits,review:plan.review}
    metric(automatic?'interpretation_opened':'interpretation_selected')
    return apply(plan.next)
  }
  // Restore chips from canonical URL fields plus the ordered entity labels returned
  // by the origin. A remote company search must display both constraints.
  function readState(s,d){
    const list=[]
    if(s.q)list.push({type:'text',name:s.q,title:!!s.scope})
    if(s.employer)list.push({type:s.org?'org':'company',name:s.employer,value:s.org||s.employer,exact:!!s.exact,logo:orgCache.get(s.org)?.profile.logo})
    if(s.city&&d.city)list.push({type:'city',name:d.city.name,cc:s.country,value:s.city,radius:s.radius,
      drive:s.drive,originOnly:d.city.originOnly,commute:!!s.drive})
    else if(s.country&&!d.entityArea)list.push({type:'country',cc:s.country,name:countryName(s.country),value:s.country})
    if(s.remote)list.push({type:'mode',name:'Remote',value:'remote'})
    if(s.week)list.push({type:'age',name:'Posted 7d',value:'7'})
    if(s.since)list.push({type:'since',name:'New since '+date(Number(s.since)*1000),value:s.since})
    if(s.from)list.push({type:'from',name:'Remote from '+countryName(s.from),cc:s.from,value:s.from})
    if(s.entities)for(const [i,[type,value]] of JSON.parse(s.entities).entries()){
      const name=d.entityLabels?.[i]||value
      const cc=type==='country'?value:type==='region'?value.slice(0,2):type==='city'?name.slice(-2):''
      list.push({type,value,name:type==='city'?name.slice(0,-4):name,cc,extra:true})
    }
    return list
  }
  const short=e=>journey(e)?budget(e)+e.name:(e.title?'Title · ':e.type==='text'?'Keywords · ':'')+e.name+(+e.radius?' +'+e.radius+' km':'')
  const either=forms=>forms.map(e=>e.name).join(' or ')
  // Only for an empty literal and an empty first interpretation. A new
  // reading cannot rewrite a confirmed title, or resolve an ambiguous role.
  function titleOption(plans,base){
    const first=plans[0]
    if(!base||first.count!==0||base.some(e=>e.type==='role'))return
    const title=first.entries.find(e=>e.type==='role'||e.type==='text'&&e.singleTerm)
    if(!title||plans.some(p=>!p.entries.some(e=>key(e)===key(title))))return
    const option=EntitySearch.localTitles(first.next)
    if(!option)return
    const {forms,next}=option
    const name=first.entries.map(e=>e===title?either(forms):short(e)).join(' · ')
    return {translated:true,entries:first.entries.flatMap(e=>e===title?forms:[e]),
      ...(first.review?.city&&{review:first.review,limits:first.limits}),
      next,name,hint:'Spanish titles · '+first.hint,focus:first.focus===title?forms[0]:first.focus}
  }
  function chips(list,edit,remove,compact=false){
    return list.map((e,i)=>{
      const chip=node('span','','entityChip')
      const b=action('',()=>edit(i),'entityEdit')
      chip.dataset.type=e.type
      if(e.type==='role'&&list[i-1]?.type==='role')chip.append(node('span','or','entityOr'))
      const activeOrg=compact&&e.type==='org'&&e.exact&&e.value===state.org&&pilotOrg(state)
      b.append(mark(e),node('span',compact&&group(e.type)==='company'?compactEmployer(e.name,activeOrg):
        e.originOnly?'From '+e.name+' · '+(e.drive?e.drive+' min by car':e.radius?e.radius+' km':'Nearby'):short(e)))
      b.title=e.type==='text'?short(e):(journey(e)?placeKind(e):labels[e.type])+' · '+short(e)
      b.setAttribute('aria-label','Edit '+b.title)
      const x=action('×',()=>remove(i),'entityRemove')
      x.setAttribute('aria-label','Remove '+b.title)
      chip.append(b,x)
      return chip
    })
  }
  // Commit the draft to the current surface. Company pages and the general explorer
  // have different navigation history to preserve.
  function apply(list){
    const next={...empty(),...filters(list)}
    if(dialog.open)dialog.close()
    if(!selected())return explore(next,'jobs',true)
    return load(next,true,{tab:'jobs',personal:true})
  }
  // Keep the same buttons when rotating a phone. The strip scrolls with the
  // results on narrow screens so it never takes height away from the map.
  const strip=node('div','','entityStrip')
  strip.setAttribute('role','group')
  strip.setAttribute('aria-label','Active filters')
  function placeStrip(){
    if(!strip.childElementCount)return
    const parent=atlas.flat()?$('#resultPane'):$('#extras')
    if(strip.parentNode!==parent)parent.prepend(strip)
  }
  window.addEventListener('resize',placeStrip)
  function renderFilters(list){
    $('#employer').hidden=true
    $('#extras').replaceChildren()
    $('#explorer').classList.toggle('hasActiveFilters',!!list.length)
    if(!list.length){
      strip.replaceChildren()
      strip.remove()
      return
    }
    const remove=async i=>{
      const restore=strip.contains(document.activeElement)
      const rest=list.filter((_,j)=>j!==i)
      await apply(rest)
      if(restore&&document.activeElement===document.body){
        const buttons=strip.querySelectorAll('.entityRemove')
        ;(buttons[Math.min(i,buttons.length-1)]||field).focus({preventScroll:true})
      }
    }
    strip.replaceChildren(...chips(list,i=>begin(field,'',i),remove,true))
    if(original&&original.id===searchId(state)){
      const prior=original
      const edit=action('Edit words',()=>begin(field,prior.input,-1,{prior}),'textLink entityOriginal')
      edit.title='Edit “'+prior.input+'”'
      edit.setAttribute('aria-label',edit.title)
      // The submitted wording stays in this tab. The URL, the map and the
      // saved search all refer to the displayed filters. An explicit switch
      // back to words bypasses interpretation even if those words had hits.
      if(prior.limits&&!state.offset){
        const note=node('div','','entityLimit')
        let message=prior.limits
        const local=last.vicinity?.totals?.[0]
        if(prior.review?.nearby&&last.vicinity?.radius&&Number.isInteger(local)&&last.matches>=local){
          // A job with offices both inside and outside the city counts
          // only once. Use the same totals as the active area selector.
          const gain=last.matches-local
          message=jobs(local)+' in '+last.city.name+' · '+
            (gain?fmt(gain)+' more':'No additional jobs')+' within '+last.vicinity.radius+' km'
        }
        note.append(node('span',message),edit)
        $('#items').prepend(note)
      }else if(prior.automatic&&!state.offset){
        const note=node('div','','entityReading')
        edit.textContent=edit.title
        const exact=action('Keywords ('+fmt(prior.wordCount)+')',()=>{
          metric('interpretation_undone')
          apply([...prior.base,{type:'text',name:prior.input,title:prior.title}])
        },'textLink exactWords')
        exact.setAttribute('aria-label','Search by keywords “'+prior.input+'” instead · '+jobs(prior.wordCount))
        note.append(edit,exact)
        // On a short phone the two ways out of an empty search matter
        // more than restating the words. Keep the undo in the same list.
        if(!last.matches&&state.org)$('#items').append(note)
        else $('#items').prepend(note)
      }else strip.append(edit)
    }else original=null
    placeStrip()
    if(!state.q&&!activeCompany)field.placeholder='New search'
  }
  let alternatives
  // A zero-result view can suggest removing one constraint at a time. Show counts
  // from the real catalog and wait for an explicit choice.
  function offerAlternatives(list,box){
    const controller=alternatives=new AbortController()
    const {signal}=controller
    const options=node('div','','entityAlternatives')
    options.setAttribute('aria-live','polite')
    const company=list.find(e=>group(e.type)==='company'),city=list.find(e=>e.type==='city')
    const exactPair=company&&city&&list.length===2&&!Number(city.radius)&&!city.drive
    options.classList.toggle('companyChoices',!!exactPair)
    const title=node('p',state.q?'No matches for “'+state.q+'”.':exactPair?
      'No jobs at '+compactEmployer(company.name)+' in '+city.name+'.':'No jobs match all these filters.')
    const edit=action('Edit search',()=>begin(field,'',list.findIndex(e=>e.type==='text'),{forceRefine:true}),'textLink')
    box.replaceChildren(title,options,edit)
    if(activeCompany){
      box.append(action(findSaved(state)?'Manage saved searches':'Save this search',()=>findSaved(state)?openLibrary():$('#bookmark').click(),'idea'))
      if(activeCompany.related.length)box.append(companyPeers(activeCompany))
    }
    const text=list.find(e=>e.type==='text')
    const base=list.filter(e=>e!==text)
    const snapshot=last
    const available=()=>!signal.aborted&&options.childElementCount<2&&snapshot===last&&box.isConnected
    const offer=(label,n,choose,cls='')=>{
      if(!n||!available())return
      const button=action(label,()=>{
        metric('empty_recovery_selected')
        choose()
      },'idea '+cls)
      button.append(node('b',(exactPair?' ':' · ')+jobs(n)))
      options.append(button)
    }
    const count=async next=>(await mapData({...filters(next),count:1},signal)).matches
    async function interpretEmpty(){
      await Promise.all([...groupsFor(text.name)].map(k=>readGroup(k,signal)))
      if(!available())return
      const candidates=await candidateReadings(text.name,base,text.title,signal,0)
      if(!available())return
      const plans=await fillCounts(candidates,signal,base,true)
      if(plans.length){
        // Try the closest reading first. A similarly named city on another
        // continent is not a substitute for one with no openings.
        const first=plans[0].focus
        const local=plans.filter(p=>p.focus.type!=='city'||p.focus.value===first.value)
        for(const plan of local.slice(0,2)){
          if(!available())return
          const label=plan.name+(plan.focus.type==='city'?', '+countryName(plan.focus.cc):'')
          offer((plan.translated?'Spanish titles · ':'')+label,plan.count??await count(plan.next),
            ()=>accept(plan,text.name,base,text.title),'useMeaning')
        }
        // A rare title can have no local openings even after extracting
        // the city. Preserve the complete title (including C# or C++) and
        // offer its country only on request, never a different homonym.
        const only=local.length===1&&local[0]
        if(only&&only.count===0&&!base.length&&first.type==='city'&&!first.approximate&&
           !first.radius&&!first.drive&&only.next.length===2&&available()){
          const words=only.next.find(e=>e.type==='text')
          if(words){
            const name=countryName(first.cc)
            const next=[words,{type:'country',cc:first.cc,value:first.cc,name}]
            offer(short(words)+' · '+name,await count(next),
              ()=>accept({next},text.name,base,text.title),'useMeaning')
          }
        }
        return
      }
      const fix=await corrected(list,signal)
      if(!available())return
      if(fix){
        offer('Search “'+fix.name+'”',fix.matches,()=>apply(fix.next),'correction')
        return
      }
      // Never strip a possible location or remote qualifier as an extra word.
      if(text.name.trim().split(/\s+/).length<3||partsFor(text.name).length!==1||
          /\b(?:in|en|near|from|desde|at|remote|remoto|hybrid|km)\b/i.test(text.name))return
      const name=text.name.replace(/\s+\S+$/,'').trim()
      if(!norm(name))return
      const next=list.map(e=>e===text?{...e,name}:e)
      offer('Try “'+name+'”',await count(next),()=>apply(next),'shorterQuery')
    }
    async function recover(){
      if(text)await interpretEmpty().catch(()=>{})
      if(!available())return
      const translated=EntitySearch.localTitles(list)
      if(translated){
        const n=await count(translated.next).catch(()=>0)
        offer('Spanish titles · '+either(translated.forms),n,()=>apply(translated.next),'useMeaning')
        if(!available())return
      }
      const totals=city?.drive?snapshot.vicinity?.driveTotals:snapshot.vicinity?.totals
      if(city&&totals){
        const field=city.drive?'drive':'radius'
        const reach=(city.drive?[30,45,60]:[25,50,100]).find(k=>k>(+city[field]||0)&&totals[k]>0)
        if(reach)offer('Within '+reach+(city.drive?' min by car from ':' km of ')+city.name,totals[reach],
          ()=>apply(list.map(e=>e===city?{...city,[field]:String(reach)}:e)))
      }
      if(list.length<2)return
      // Widen just one dimension and spell out what will change. Keep the
      // city (including its radius), skills and work mode for a level change.
      // A nationwide count comes from the same facets as the current map.
      const roles=list.filter(e=>e.type==='role')
      const role=roles.length===1&&roles[0]
      const name=role&&EntitySearch.anyLevel(role.name)
      if(name&&available()){
        const next=list.map(e=>e===role?{type:'role',name}:e)
        const n=await count(next).catch(()=>0)
        offer(name+' · Any level',n,()=>apply(next))
      }
      if(role&&city&&!city.extra&&available()){
        const country=countryName(city.cc)
        const n=snapshot.countries.find(e=>e.code===city.cc)?.n
        const next=list.map(e=>e===city?{type:'country',cc:city.cc,name:country,value:city.cc}:e)
        offer('Across '+country,n,()=>apply(next))
      }
      // Removing one item from an OR group would make the search narrower.
      const relax=list.filter(e=>!['company','place','country','role'].includes(group(e.type))||
        !list.some(other=>other!==e&&group(other.type)===group(e.type)))
      const priority=e=>['age','since','skill','text','city','country','mode','from','role','region','org','company'].indexOf(e.type)
      for(const entry of relax.sort((a,b)=>priority(a)-priority(b)).slice(0,3)){
        if(!available())return
        const rest=list.filter(item=>item!==entry)
        const n=!entry.extra&&['city','country'].includes(entry.type)?snapshot.total:await count(rest)
        let label='Without '+short(entry)
        if(entry.type==='skill')label='Remove '+entry.name+' title filter'
        if(entry.type==='city'&&!entry.extra)label='Search worldwide'
        if(company&&city&&list.length===2)label=entry===city?compactEmployer(company.name)+' worldwide':
          'All employers '+(journey(city)?short(city):(Number(city.radius)?'near ':'in ')+city.name)
        offer(label,n,()=>apply(rest))
      }
    }
    recover().then(()=>{
      if(!available()||options.childElementCount||activeCompany||!text||base.length||text.title||!mapConfig.companyLinks||
        !EntitySearch.companyHint(text.name,lookup(norm(text.name))))return
      const invite=node('section','','entityInvite')
      invite.append(node('b','Looking for a company?'),node('span','Share its website and we’ll look for open jobs.'),
        action('+ Add a company',()=>mapConfig.companyLinks.open({entry:'missing'}),'textLink'))
      box.append(invite)
    }).catch(()=>{}) // Editing is still available if the optional counts fail.
  }
  app.addEventListener('mapresults',()=>{
    alternatives?.abort()
    const list=readState(state,last)
    renderFilters(list)
    if(last.completion)$('#items').prepend(node('p','Including words starting with “'+last.completion+'”.','entityHint completionNote'))
    const box=$('#items .alternatives')
    if(box&&!last.matches&&list.length)offerAlternatives(list,box)
  })
  let session
  function hasQualifiers(value){
    if(!value)return false
    const parsed=EntitySearch.phrase(value)
    const {chunks,picked}=parsed
    if(EntitySearch.symbol(value))return chunks.some(c=>['en','in','near','cerca de','desde','from'].includes(c.pre))
    return !!(chunks.some(c=>c.pre)||picked.length&&(chunks.length||parsed.explicit)||
      parsed.radius||parsed.drive||EntitySearch.shorthand(value,parsed))
  }
  function standaloneText(value){
    if(!mapConfig.terrain?.departures)return false
    const {chunks,picked,explicit}=EntitySearch.phrase(value)
    return norm(value).length>=2&&!picked.length&&chunks.length===1&&!chunks[0].pre&&!explicit&&!EntitySearch.symbol(value)
  }
  function standaloneOrigin(value){
    return standaloneText(value)&&interpretations(value,lookup,loaded.get('seed')||[]).some(entries=>entries.some(journey))
  }
  // The input dialog keeps an editable copy until submission. The revision guards
  // async responses inside this session, while the session id protects a newly
  // opened dialog.
  function begin(source,start='',editIndex=-1,{prior,forceRefine,openingEvent,checkedIndex}={}){
    if(dialog.open||!full)return
    const hero=source!==field
    // Chapter two edits its global search, not the sample city chosen later
    // in the story. Keep filters structured instead of parsing the caption.
    const role=source===roleEntry&&storyModel
    // The large search field starts a separate search. Chip edits, filters
    // and a company's own search box explicitly refine the current results.
    // Keep both drafts in this dialog only. Cancel never changes the map,
    // a saved search or the one recent search on this browser.
    const current=!hero?readState(state,last):[]
    const canSwitch=current.length>0||!!(!hero&&state.scope)
    let refining=canSwitch&&!!(forceRefine||prior||editIndex>=0||activeCompany)
    const drafts=[{list:[],title:false},{list:current,title:!!state.scope&&!state.q}]
    let list=prior?prior.base.slice():role?readState(role.global,role.world):drafts[+refining].list
    let cursor=-1,revision=0,request,draftValue,preview=role?role.world:hero?full:last,choices=[]
    if(role&&editIndex<0&&list.length===1&&list[0].type==='text')editIndex=0
    let localCounts=null,typed,typingTimer,typingRequest,typingPreview,fix,shardRequest,menu,target,fragment,submitting
    const mine=session={}
    const active=()=>session===mine&&dialog.open&&dialog.classList.contains('entityDialog')
    panel('Search the map',null,{inBody:true})
    dialog.classList.add('entityDialog')
    const input=node('input','','entityInput'),rail=node('div','','entityRail')
    const bar=node('div','','entityBar'),box=node('div','','entityList'),foot=node('div','','entityFoot')
    const heading=node('div','','entityHeading'),status=node('div','','entityStatus')
    const modes=node('div','','entityModes')
    const fresh=action('New search',()=>switchMode(false),'newQuery')
    const refine=action('Refine',()=>switchMode(true),'refineQuery')
    if(canSwitch){
      // The dialog keeps its accessible name. The two explicit actions
      // occupy the old title row, even on a narrow phone with a keyboard.
      contents.querySelector('#panelTitle').classList.add('entityLive')
      modes.setAttribute('role','group')
      modes.setAttribute('aria-label','Search mode')
      modes.append(fresh,refine)
      contents.append(modes)
    }
    function switchMode(next){
      if(refining===next){input.focus({preventScroll:true});return}
      drafts[+refining]={list,title:titleOnly}
      refining=next
      const draft=drafts[+next]
      list=draft.list;titleOnly=draft.title
      // The typed words follow the user. Recompute suggestions and counts
      // against only the visible chips, invalidating any earlier response.
      update()
      rail.scrollLeft=0
    }
    function syncMode(){
      if(!canSwitch)return
      const selected=refining?list:drafts[1].list
      const names=selected.map(short)
      if(refining?titleOnly:drafts[1].title)names.unshift('Title only')
      fresh.setAttribute('aria-pressed',String(!refining))
      refine.setAttribute('aria-pressed',String(refining))
      refine.textContent=names.length?'Refine · '+names.length:'Refine'
      refine.title=names.join(' · ')
      refine.setAttribute('aria-label',names.length?'Refine search · '+refine.title:'Refine search')
    }
    const reset=action('Clear all',()=>{
      // A pasted address is a draft. Clearing it must leave the visible
      // chips alone so the visitor can try a different company.
      if(!linkMode){list=[];titleOnly=false}
      input.value=''
      update()
    },'entityClear')
    // Touching the footer after navigating the list must confirm exactly
    // what Enter would. A mouse hover never changes the keyboard choice.
    const submit=action('Show jobs →',()=>confirmChoice(true),'primary entitySubmit')
    const keep=action('+ Keep keywords',()=>{
      const next=draft()
      if(!next||next.length>12)return
      list=next;input.value='';titleOnly=false
      update()
      rail.scrollLeft=rail.scrollWidth
    },'keepKeywords')
    keep.title='Keep these words and add more filters'
    const announce=node('span','','entityLive')
    announce.setAttribute('role','status')
    announce.setAttribute('aria-live','polite')
    const mode=node('span','','entityHint')
    const customize=action('Edit suggested filters',()=>{
      const top=menu?.plans[0]
      if(!top)return
      list=top.next.slice()
      input.value='';titleOnly=false
      update()
    },'textLink entityCustomize')
    input.type='search';input.autocomplete='off';input.maxLength=4096;input.spellcheck=false
    input.autocapitalize='none'
    input.enterKeyHint='search';input.value=start
    input.setAttribute('role','combobox')
    input.setAttribute('aria-autocomplete','list')
    input.setAttribute('aria-expanded','true')
    input.setAttribute('aria-controls','entityOptions')
    box.id='entityOptions';box.setAttribute('role','listbox');box.setAttribute('aria-label','Suggestions')
    status.setAttribute('role','status')
    bar.append(icon('text'),input,reset)
    const mapButton=action('Show my map →',()=>commit(),'primary entityMap')
    foot.append(status,keep,submit,mapButton)
    contents.append(rail,bar,heading,box,mode,customize,foot,announce)
    const stopFit=trackSearchViewport()
    // Release all session listeners, timers and reads on close. A stale close event
    // must not reset a replacement session.
    function dispose(){
      if(session===mine)stopLink()
      else linkMode?.controller?.abort()
      stopFit(session===mine)
      request?.abort()
      shardRequest?.abort()
      cancelSubmit()
      stopTyping()
      if(session===mine){
        dialog.classList.remove('entityDialog')
        session=null
        visibleMap().highlight('')
      }
    }
    dialog.addEventListener('close',dispose,{once:true})
    function remove(i){
      list.splice(i,1)
      update()
    }
    let titleOnly=prior?prior.title:refining&&drafts[1].title
    function edit(i,typed=false){
      const [e]=list.splice(i,1)
      titleOnly=!!e.title
      if(!typed)input.value=e.drive?'within a '+e.drive+' minute drive of '+e.name:
        e.originOnly&&e.radius?'within '+e.radius+' km of '+e.name:e.name
      update()
      if(!typed)input.select()
    }
    function draft(){
      const text=input.value.trim()
      if(linkMode||inspectLink(text))return
      if(!text)return list
      if(!norm(text))return
      const previous=list.find(e=>e.type==='text')
      const name=[previous?.name,text].filter(Boolean).join(' ')
      if(name.length>160||name.match(/[\p{L}\p{M}\p{N}]+/gu).length>24)return
      return merge(list,{type:'text',name,title:titleScope(text)||!!previous?.title})
    }
    function storyQuery(result){
      if(!hero||!atlas.opening||result?.length!==1)return
      if(input.value){
        const parts=EntitySearch.phrase(input.value)
        if(menu?.plans.length&&(!menu.plans[0].companyVersion||menu.promoted)||
          parts.picked.length||parts.explicit||parts.chunks.some(c=>c.pre))return
      }
      const item=result[0]
      if(item.type==='role'||item.type==='text'&&typed?.matches!==0)return item.name
    }
    function cancelSubmit(){
      if(!submitting)return
      submitting?.abort()
      submitting=null
      submit.removeAttribute('aria-busy')
      if(active()&&status.textContent==='Searching…')
        status.textContent=typed?.matches!=null?jobs(typed.matches):'Choose a search'
    }
    function canInterpret(value){
      // Coming back from the explorer can leave the very same role chip
      // on chapter two. refine() rejects any conflicting role, so repeating
      // the title in a new phrase can safely add a city to that chip.
      const base=!list.length||list.length===1&&list[0].type==='role'
      return base&&(value!==prior?.input||prior?.limits)&&hasQualifiers(value)
    }
    function journeyProbe(value){
      if(!mapConfig.terrain?.departures)return false
      return !!EntitySearch.phrase(value).drive||standaloneText(value)&&!loaded.has(shard(norm(value)))||
        journeyPlans(readings(value,list,false))
    }
    function companyQuery(value){
      return !refining&&source!==roleEntry&&!prior&&!list.length&&!titleOnly&&EntitySearch.companyQuery(value)
    }
    function companyPlan(value){
      const version=mapConfig.newIndex?.version||mapConfig.version
      if(!version||edition.version!==version||mapConfig.checkingIndex)return
      const rows=loaded.get(shard(norm(value)))
      const entry=rows&&EntitySearch.companyEntry(value,rows,loaded.get('seed'))
      if(entry)return {entries:[entry],next:[entry],name:entry.name,focus:entry,hint:'Exact company',
        count:entry.n,companyVersion:version}
    }
    // Use one decision for the menu, keyboard and native submit. A pasted
    // posting title that already matches verbatim stays a keyword search.
    function decision(value,plans,page=typed){
      if(journeyPlans(plans))return 'choose'
      const first=plans?.[0]
      if(first?.companyVersion)return first.companyVersion===page?.meta?.version&&
        EntitySearch.companyWins(first.focus,page)?'open':'literal'
      if(!canInterpret(value)||!page||page.cards.some(c=>norm(c.title)===norm(value)))return 'literal'
      return EntitySearch.submission(page.matches,plans)
    }
    // A recognised first-person request is for local interpretation.
    // Send only the proposed filters. Searching the full sentence requires
    // selecting the keyword row, even when the dictionary is unavailable.
    function previewWords(value,params,signal){
      if(EntitySearch.phrase(value).review)return {review:true,cards:[]}
      return mapData(params,signal)
    }
    // The sample's title-only setting is not the visitor's preference.
    // A replacement phrase can contain a place outside the job title.
    function titleScope(value){
      return titleOnly&&!(role?.example&&canInterpret(value))
    }
    // Keep an interrupted draft here, including its interpretation. The
    // timer updates a label only. Retrying is always an explicit action.
    // A changed draft may already have a cached answer during a cooldown.
    let retryAt=0,retryTimer
    function clearDelay(){
      clearTimeout(retryTimer)
      retryAt=0
      submit.removeAttribute('aria-disabled')
      mapButton.removeAttribute('aria-disabled')
    }
    function waitForRetry(until){
      clearDelay()
      retryAt=until
      function refresh(){
        if(!active()||!retryAt)return
        const left=retryAt-Date.now()
        showIntent()
        if(left>0)retryTimer=setTimeout(refresh,Math.min(1000,left))
      }
      refresh()
    }
    function showIntent(plans=menu?.plans){
      submit.removeAttribute('aria-describedby')
      if(linkMode){
        const picked=choices[Math.max(0,cursor)]
        if(picked){submit.textContent=picked.entry.button;submit.setAttribute('aria-describedby',picked.row.id)}
        return
      }
      if(submitting){
        status.textContent=submit.textContent='Searching…'
        return
      }
      if(retryAt){
        const seconds=Math.ceil((retryAt-Date.now())/1000)
        const message=seconds>0?'Search is busy':'Ready to retry'
        if(status.textContent!==message)status.textContent=message
        const description=box.querySelector('.keywordChoice small')
        if(!typed&&description)description.textContent=message
        for(const button of [submit,mapButton]){
          if(seconds>0&&(button===mapButton||cursor<0))button.setAttribute('aria-disabled','true')
          else button.removeAttribute('aria-disabled')
        }
        if(cursor<0){
          submit.textContent=seconds>0?'Retry in '+seconds+'s':'Retry search →'
          return
        }
      }
      if(cursor>=0){
        const {row,entry}=choices[cursor]
        submit.setAttribute('aria-describedby',row.id)
        submit.textContent=entry.button|| (row.classList.contains('jobChoice')?'Open job →':
          row.classList.contains('keywordChoice')?'Search words →':
          row.dataset.count==='0'?'See alternatives →':row.dataset.count!=null?'Show '+jobs(+row.dataset.count)+' →':
          entry.run?'Show jobs →':entry.remove?'Remove filter':'Add filter +')
        return
      }
      const value=input.value.trim()
      submit.textContent=!mapButton.hidden?'See jobs':value?(typed?.matches===0?'See alternatives →':'Search jobs →'):
        preview?.matches===0?'See alternatives →':'Show jobs →'
      if(typed?.review&&!plans?.length){
        status.textContent='Review your wording'
        submit.textContent='Edit search'
        return
      }
      const next=decision(value,plans)
      if(next==='open'){
        const n=plans[0].count
        submit.textContent=n?'Show '+jobs(n)+' →':'See alternatives →'
        status.textContent=plans[0].companyVersion?'Exact company':'Using suggested filters'
      }else if(next==='choose'){
        submit.textContent='Choose a search →'
        status.textContent=typed?.review?'Review filters':'Choose a search'
      }
    }
    // Enter should work even if the debounce hasn't fired or dictionaries
    // arrive late. Start the literal request now, join any pending reads and
    // never turn a chip edit or explicit keyword choice into a different
    // search. All speculative work dies with this input revision.
    async function submitPhrase(result,value,company){
      if(submitting)return true
      const controller=submitting=new AbortController(),{signal}=controller
      const id=revision
      const current=()=>active()&&!signal.aborted&&revision===id&&submitting===controller&&input.value.trim()===value
      clearTimeout(typingTimer)
      submit.setAttribute('aria-busy','true')
      status.textContent=submit.textContent='Searching…'
      const probe=journeyProbe(value)
      const shards=(!company||probe)&&Promise.all([...groupsFor(value)].map(k=>readGroup(k,signal))).catch(()=>null)
      let timeout
      try{
        const choose=plans=>{
          menu={...menuFor(norm(value),value,false),plans}
          cancelSubmit()
          render()
          select(0,true)
          announce.textContent=status.textContent='Choose a search'
          return true
        }
        // Confirm a recognised journey before waiting for a keyword result
        // or a count. A plain name can arrive before its prefix shard.
        if(probe){
          const ready=await Promise.race([shards,new Promise(done=>{timeout=setTimeout(done,1500)})])
          clearTimeout(timeout)
          if(!current())return true
          const plans=ready?readings(value,list,titleScope(value)):[]
          if(journeyPlans(plans))return choose(plans)
          if(!canInterpret(value)&&(!company||!ready))return false
        }
        if(company&&!typed&&!typingPreview){
          // Join the same edition check as mapData. A staged edition bypasses
          // the tab cache, so probing it here would repeat the literal request
          // if a title wins. Only use an existing preview in that case.
          if(mapConfig.checkingIndex)await mapConfig.checkingIndex
          if(!current())return true
          if(mapConfig.newIndex||loaded.has(shard(norm(value)))&&!companyPlan(value))return false
        }
        const words=typed&&!typed.review?typed:await (typingPreview||previewWords(value,filters(result),signal))
        if(!current())return true
        // The ordinary first page is the only evidence we wait for. Never
        // delay a company search for another shard or a separate count.
        if(company){
          const plan=companyPlan(value)
          if(!plan||decision(value,[plan],words)!=='open')return false
          accept(plan,value,list,false,words.matches)
          return true
        }
        typed=words
        // The extra interpretation is optional. A failed or slow dictionary
        // must never prevent an ordinary keyword search from opening.
        const resolve=async()=>{
          if(!await shards||!current())return
          const candidates=await candidateReadings(value,list,titleScope(value),signal,words.matches)
          if(current())return fillCounts(candidates,signal,words.matches===0?list:null,true)
        }
        const plans=await Promise.race([resolve(),new Promise(done=>{timeout=setTimeout(done,1500)})])
        if(!current())return true
        const next=decision(value,plans)
        if(next==='open'){
          accept(plans[0],value,list,titleScope(value),words.matches)
          return true
        }
        if(next==='choose'){
          // A second Enter confirms the highlighted reading. Merely pressing
          // the first Enter never chooses between professions or busy cities.
          return choose(plans)
        }
        return false
      }catch(error){
        if(!current())return true
        if(!error.retryAt)return false
        // Falling through to the literal here would discard the intent
        // and make the explorer retry a known empty keyword search.
        cancelSubmit()
        waitForRetry(error.retryAt)
        return true
      }
      finally{
        clearTimeout(timeout)
        if(submitting===controller)cancelSubmit()
      }
    }
    // Autofill can replace text without an input event. Neither a highlighted
    // option nor the counted first page belongs to the replacement draft.
    const unchanged=()=>input.value===(linkMode?linkMode.value:draftValue)
    function confirmChoice(direct=false){
      return cursor>=0&&unchanged()?choices[cursor].run():commit(null,direct)
    }
    // A selected posting can go directly to its detail. A single role from
    // the hero can instead start the guided tour.
    async function commit(card,direct=false,literal=false){
      if(!active())return
      if(!unchanged()||!linkMode&&inspectLink(input.value))suggest()
      if(linkMode)return linkMode.run?.()
      if(!card&&!literal&&retryAt){
        if(Date.now()<retryAt)return
        clearDelay()
      }
      const result=draft()
      if(!result){status.textContent='Use 1–24 words, up to 160 characters.';return}
      if(result.length>12){status.textContent='Remove a filter to add another.';return}
      if(hero&&!role)source.value=''
      const value=input.value.trim()
      if(!card&&!literal){
        const company=companyQuery(value)
        if((company||canInterpret(value)||journeyProbe(value))&&await submitPhrase(result,value,company))return
        if(EntitySearch.phrase(value).review){
          if(active()){
            showIntent()
            announce.textContent='Edit the request or choose to search by keywords.'
            input.focus()
          }
          return
        }
      }
      if(!active()||value!==input.value.trim())return
      const query=!card&&!direct&&storyQuery(result)
      if(query){
        dialog.close()
        // Closing the dialog restores the field, which hides the mobile dock.
        // Focus its form so Tab stays nearby and a held Enter cannot resubmit.
        if(document.activeElement===source&&app.classList.contains('sceneTrial')){
          source.form.tabIndex=-1
          source.form.focus({preventScroll:true})
        }
        if(showProfession(query,{q:'',scope:'',...filters(result)},true))return
      }
      const loading=apply(result),search=pending
      await loading
      if(card&&selected()&&!dialog.open&&pending===search&&!search.signal.aborted&&$('#searchRecovery').hidden&&
        last.cards.some(c=>c.id===card.id))detail(card)
    }
    function resetCursor(){
      cursor=-1;input.removeAttribute('aria-activedescendant')
    }
    // Keep focus in the text field. The active option is exposed via
    // aria-activedescendant so typing and native editing continue to work.
    function select(i,scroll){
      if(cursor>=0)choices[cursor].row.setAttribute('aria-selected','false')
      cursor=i
      const choice=choices[i]
      choice.row.setAttribute('aria-selected','true')
      input.setAttribute('aria-activedescendant',choice.row.id)
      showIntent()
      if(scroll){
        const row=choice.row.getBoundingClientRect(),bounds=box.getBoundingClientRect()
        if(row.top<bounds.top)box.scrollTop+=row.top-bounds.top
        else if(row.bottom>bounds.bottom)box.scrollTop+=row.bottom-bounds.bottom
      }
      const e=choice.entry
      if(visibleMap()===regional)regional.highlight(e.type==='city'?Number(e.value):0)
      else atlas.highlight(e.cc||'')
    }
    function option(e,run,detail,count){
      const row=node('div','','entityOption'),i=choices.length
      row.id='entity-option-'+i
      row.setAttribute('role','option');row.setAttribute('aria-selected','false')
      const body=node('span','','entityBody')
      body.append(node('bdi',e.name),node('small',detail))
      row.append(mark(e),body)
      if(count!=null)row.append(node('span',fmt(count),'entityNumber'))
      row.append(node('span',e.run?'→':'+','entityAdd'))
      row.onpointerdown=ev=>{if(ev.pointerType==='mouse')ev.preventDefault()}
      // Hover must not change what Enter submits.
      row.onpointermove=ev=>{
        if(ev.pointerType!=='mouse'||cursor<0)return
        choices[cursor].row.setAttribute('aria-selected','false')
        resetCursor()
        showIntent()
      }
      row.onclick=run
      choices.push({entry:e,run,row})
      ;(fragment||box).append(row)
      return row
    }
    function add(entries){
      let next=list
      for(const entry of entries)next=merge(next,entry)
      if(next.length>12||JSON.stringify(filters(next).entities||'').length>1500){
        status.textContent='Remove a filter to add another.';return
      }
      list=next;input.value='';titleOnly=false
      update()
      rail.scrollLeft=rail.scrollWidth
    }
    function pick(e){
      if(journey(e)){
        option({...e,name:short(e)},()=>add([e]),placeHint(e))
        return
      }
      let hint=labels[e.type],n=list.length?null:e.n
      if(e.type==='city')hint+=' · '+[e.region,countryName(e.cc)].filter(Boolean).join(', ')
      if(e.type==='region')hint+=' · '+countryName(e.cc)
      if(e.type==='skill')hint='Skill in job title'
      if(e.value==='hybrid')hint='Hybrid in title or location'
      if(e.type==='country'&&preview&&!list.some(t=>['country','region','city'].includes(t.type)))n=preview.countries.find(c=>c.code===e.cc)?.n??0
      if(e.type==='city'&&localCounts)n=localCounts.get(e.value)??0
      if(e.type==='mode'&&e.value==='remote'&&preview&&!list.some(t=>['city','country','mode'].includes(t.type)))n=preview.remote
      if(e.type==='age'&&e.value==='7'&&preview&&!list.some(t=>['city','country','age'].includes(t.type)))n=preview.week
      if(e.type==='city'&&preview?.local&&e.cc===target.country&&!list.some(t=>group(t.type)==='place'))n=preview.local.places.find(p=>String(p.id)===e.value)?.n
      if(n===0)hint+=' · no matches yet'
      option(e,()=>add([e]),hint,n)
    }
    function section(label){
      const labelRow=node('div',label,'entityHeading')
      labelRow.setAttribute('role','presentation')
      ;(fragment||box).append(labelRow)
    }
    function showJobs(){
      if(!typed?.cards.length)return
      section('Matching jobs')
      const seen=new Set()
      for(const c of typed.cards){
        const label=[c.company,c.location].filter(Boolean).join(' · ')
        const id=c.title+'|'+label
        if(seen.has(id))continue
        seen.add(id)
        const row=option({name:c.title,type:'role',logo:c.logo,run:true},()=>commit(c),label)
        row.classList.add('jobChoice')
        row.setAttribute('aria-label','Open job · '+c.title+' · '+label)
        if(seen.size===3)break
      }
    }
    // Keep an option's action stable as counts arrive.
    function planOption(plan,value,primary){
      const {focus,name,hint}=plan
      const row=option({...focus,name,run:true},()=>accept(plan,value,list,titleScope(value)),hint)
      row.classList.add('entityPlan')
      if(plan.translated)row.classList.add('translatedPlan')
      if(primary)row.classList.add('firstPlan')
      row.title=name+' · '+hint
      row.setAttribute('aria-label','View jobs · '+row.title)
      const count=node('span','','entityPlanCount')
      row.lastChild.before(count)
      plan.row=row
      showCount(plan)
    }
    function showCount(plan){
      if(!plan.row||plan.count==null)return
      const label=jobs(plan.count)
      plan.row.dataset.count=String(plan.count)
      plan.row.querySelector('.entityPlanCount').textContent=label
      plan.row.setAttribute('aria-label','View '+label+' · '+plan.row.title)
    }
    function menuFor(q,value,loading){
      let suggestions=q?rank(lookup(q),value,list):[]
      if(q.length>=4&&!suggestions.length&&!loading)suggestions=rank(loaded.get('seed')||[],value,list)
      const plans=q&&!loading&&draft()?readings(value,list,titleScope(value)):[]
      if(!loading&&!plans.length&&companyQuery(value)){
        const plan=companyPlan(value)
        if(plan){
          plans.push(plan)
          suggestions=suggestions.filter(e=>e!==plan.focus)
        }
      }
      return {suggestions,plans}
    }
    let pointing=false,deferred=false
    box.onpointermove=()=>{pointing=true}
    box.onpointerleave=()=>{pointing=false;resumeSuggestions()}
    box.onpointerdown=()=>{pointing=true}
    box.onscroll=()=>{if(box.scrollTop===0)resumeSuggestions()}
    const frozen=()=>cursor!==-1||box.scrollTop>0||pointing
    // A slow dictionary read must not replace the target under a finger.
    // Once the pointer leaves, still offer the completed interpretation.
    function resumeSuggestions(){
      if(!deferred||!active()||frozen())return
      render(box.getAttribute('aria-busy')==='true')
      if(typed)countPlan(revision,typingRequest.signal).catch(()=>{})
    }
    // A link belongs to a separate, read-only path. Do not rank it as
    // text, put it in a chip or send it to the keyword preview. Both a
    // fast Enter and a paste attach to this input revision's single read.
    const links=mapConfig.companyLinks
    let linkMode
    function stopLink(){
      linkMode?.controller?.abort()
      linkMode=null
      dialog.classList.remove('linkSearch')
      submit.disabled=false
      submit.removeAttribute('aria-busy')
    }
    function reviewLink(link){
      const scope=filters(list.filter(e=>group(e.type)!=='company'))
      // Replace the contents of the same native dialog. Its close event
      // must not later dispose a different search or abort a new form.
      dialog.removeEventListener('close',dispose)
      dispose()
      links.open({initial:link?.board,scope,entry:link?'link':'missing'})
    }
    function startLink(link,auto,verified){
      // No request from a mistyped link, a private path or a partial URL.
      const current=linkMode={link}
      dialog.classList.add('linkSearch')
      if(auto&&link.board)input.value=link.job||link.board
      current.value=input.value
      if((auto||verified)&&links.lookup&&link.board)return checkLink(current,false,verified)
      renderLink(current)
    }
    async function checkLink(current,confirm=false,verified){
      if(current!==linkMode||!active())return
      if(current.controller){current.confirm||=confirm;return}
      const {link}=current
      if(link.invalid)return
      if(!links.lookup)return reviewLink(link)
      const controller=current.controller=new AbortController()
      current.confirm=confirm
      current.error=false
      input.value=current.value=link.job||link.board
      renderLink(current)
      const timer=setTimeout(()=>controller.abort(),6500)
      try{
        const company=verified||await links.lookup(link,controller.signal)
        if(current!==linkMode||!active()||current.value!==input.value)return
        current.company=company
        current.checked=true
        if(company?.state==='ready'){
          const retained=list.filter(e=>group(e.type)!=='company')
          const scope=filters(retained)
          const scoped=links.matchingFilters(company,scope)
          if(scoped){
            current.scoped=scoped
            // Counts use the public identity, never the pasted address.
            try{
              if(company.version!==mapConfig.version)await mapConfig.checkAdditions?.()
              if(company.version!==(mapConfig.newIndex?.version||mapConfig.version))throw Error('Catalog changed')
              const data=await mapData({...scoped,count:1},controller.signal)
              if(Number.isSafeInteger(data.matches))current.matches=data.matches
              // A verified employer with zero matches is a filter problem.
              // Try removing just one constraint, bounded to two cheap
              // counts. Never drop a filter without an explicit action.
              if(data.matches===0){
                if(retained.length===1)current.without=short(retained[0])
                else if(retained.length<=5){
                  const relax=retained.filter(e=>retained.filter(t=>group(t.type)===group(e.type)).length===1)
                  const recoveries=await Promise.all(relax.slice(0,2).map(async item=>{
                    const rest=filters(retained.filter(e=>e!==item))
                    const next=links.matchingFilters(company,rest)
                    const {matches}=await mapData({...next,count:1},controller.signal)
                    return {name:short(item),matches,next}
                  }))
                  current.recovery=recoveries.find(r=>r.matches>0)
                }
              }
            }catch{} // An unknown filtered total is not an empty result.
          }
        }
      }catch{current.error=true}
      finally{
        clearTimeout(timer)
        current.controller=null
      }
      if(current!==linkMode||!active()||current.value!==input.value)return
      renderLink(current)
      // A quick Enter can open an exact hit. If only the board or the
      // employer matched, first let the visitor choose a broader search.
      const result=current.company
      if(current.confirm&&!current.error&&!current.scoped&&!['empty','board'].includes(result?.state)&&
        (!link.job||!result||result.jobId))
        current.run?.()
    }
    function renderLink(current){
      const {link,company:p,controller,error,checked,scoped,matches}=current
      resetCursor()
      choices=[]
      deferred=false
      box.replaceChildren()
      box.scrollTop=0
      box.setAttribute('aria-busy',String(!!controller))
      submit.classList.remove('textLink')
      submit.classList.add('primary')
      submit.disabled=!!link.invalid
      if(controller)submit.setAttribute('aria-busy','true')
      else submit.removeAttribute('aria-busy')
      mapButton.hidden=keep.hidden=customize.hidden=true
      reset.textContent='Clear link'
      reset.hidden=false
      mode.hidden=false
      const row=(name,label,run,button,logo)=>{
        const el=option({type:'company',name,logo,run:true,button},()=>{
          if(current===linkMode&&active()&&input.value===current.value)run()
        },label)
        el.classList.add('linkChoice')
        return el
      }
      heading.textContent=link.job?'Job link':'Company website'
      if(link.invalid){
        heading.textContent='Check the link'
        status.textContent='Link unavailable'
        mode.textContent='Leave out personal details, account links and sign-in information.'
        box.append(node('div','Enter one public company website, careers page or job link.','entityLinkNote'))
        submit.textContent='Check link'
      }else if(controller){
        status.textContent='Checking the map…'
        mode.textContent='Looking for matches in the current catalog.'
        submit.textContent='Checking…'
        box.append(node('div',link.host,'entityLinkNote'))
      }else if(error){
        status.textContent='Check unavailable'
        mode.textContent='Nothing has been submitted. Try again or review the link.'
        row('Try again','Check the map for '+link.host,()=>checkLink(current),'Try again →')
        row('Review link','Open the Add a company form',()=>reviewLink(link),'Review link →')
      }else if(p?.state==='empty'){
        heading.textContent='Already on the map'
        status.textContent='No open jobs'
        mode.textContent='We already check this job board. You don’t need to add it again.'
        row(p.name||link.host,'No openings in the current catalog',()=>{input.value='';update()},'New search →')
      }else if(p?.state==='unmatched'){
        heading.textContent='Job board found'
        status.textContent='No exact match'
        mode.textContent='We couldn’t verify this job. You can check the company’s job board instead.'
        row(p.name||link.host,'Already on the map',()=>{
          input.value=link.board
          suggest({inputType:'insertFromPaste'})
        },'Check board →')
      }else if(p?.state==='posting'||p?.state==='board'){
        const example=p.state==='board'
        heading.textContent=example?'Known job board · Example opening':'Job found'
        status.textContent=example?'Example job':'1 job'
        mode.textContent=!example?'This link matches one job. We couldn’t verify the company’s other openings.':
          'We already check this board. Here’s one of its listed jobs.'
        row(p.jobTitle,[p.name,p.jobLocation].filter(Boolean).join(' · '),
          ()=>links.show(p,{},p.jobId),example?'Open example →':'Open job →').classList.add('primaryMatch')
      }else if(p){
        const all=links.filters(p)
        const show=()=>links.show(p,all)
        const exact=p.jobId
        const profile=p.profile
        const tile=/^\/map-assets\/[a-f0-9]{24}-(?:logo|initials)\.webp$/.test(profile?.logo)?profile.logo:null
        heading.textContent=exact?'Job found':scoped&&matches===0?'No jobs with your filters':'Company on the map'
        const where=p.countries>1?' across '+fmt(p.countries)+' countries and territories':''
        const total=jobs(p.matches)
        status.textContent=scoped&&matches!=null?jobs(matches)+' with filters':total
        if(exact)row(p.jobTitle||'Open this job',[p.name,p.jobLocation].filter(Boolean).join(' · '),
          ()=>links.show(p,all,exact),'Open job →',tile).classList.add('primaryMatch')
        if(scoped&&matches!==0){
          row(p.name,matchingLabel(matches),()=>links.show(p,scoped),
            matches==null?'Keep filters →':'View '+jobs(matches)+' →',tile).classList.add('primaryMatch')
        }
        const recovery=current.recovery
        if(recovery&&!exact)status.textContent='Without '+recovery.name
        if(recovery)row('Without '+recovery.name,jobs(recovery.matches)+' at '+p.name+' · Keep other filters',
          ()=>links.show(p,recovery.next),'View '+jobs(recovery.matches)+' →',tile).classList.add('primaryMatch')
        const worldwide=row(p.name,total+where+(current.without?' · Without '+current.without:scoped?' · All jobs at this company':''),
          show,(scoped?'View all ':'View ')+total+' →',exact||recovery||scoped&&matches!==0?null:tile)
        if(!exact&&!recovery&&(!scoped||matches===0))worldwide.classList.add('primaryMatch')
        if(scoped&&matches===0)row('Edit filters','Keep this company and adjust your search',()=>{
          list=list.filter(e=>group(e.type)!=='company')
          add([{type:p.org?'org':'company',name:p.name,value:p.org||p.name,exact:true,logo:tile}])
        },'Edit filters →')
        if(!scoped&&!exact&&p.examples?.length){
          section('Open jobs')
          for(const job of p.examples.slice(0,2)){
            const open=Number.isSafeInteger(job.id)&&job.id>0
            if(open)row(job.title,job.location||p.name,()=>links.show(p,all,job.id),'Open job →')
            else box.append(node('div',[job.title,job.location].filter(Boolean).join(' · '),'entityLinkNote'))
          }
        }
        mode.textContent=link.job&&!exact?'We couldn’t verify this job. These are the company’s current openings.':
          scoped&&matches===0?'The company has openings outside your filters.':
          scoped?'Choose whether to keep your filters or see all jobs at this company.':
          'This company is already on the map.'
      }else{
        const review=checked||!links.lookup
        const label=review?'Review link →':'Check map →'
        const target=link.job||link.board
        if(review)heading.textContent=links.lookup?'No company match':'Public link'
        const el=row(target.replace(/^https:\/\//,'').replace(/\/$/,''),
          review?'Check this company’s careers page for open jobs.':'Look for this '+(link.job?'job':'company')+' on the map.',
          review?()=>reviewLink(link):()=>checkLink(current,true),label)
        el.classList.add('linkReview')
        if(review)box.append(node('div',links.lookup?
          'Verified jobs will appear on the map for everyone. If we can’t confirm them, we’ll keep the link for review.':
          'Share a company’s website to help others find its jobs.','entityLinkNote'))
        status.textContent=review?'Add a company':'Public link'
        mode.textContent=review?'Nothing has been submitted yet.':
          'Checking the map won’t add a company.'
      }
      function matchingLabel(n){
        return n==null?'Search with your filters':jobs(n)+' with your filters'
      }
      current.run=controller?()=>checkLink(current,true):choices[0]?.run
      if(choices.length){
        submit.textContent=choices[0].entry.button
        submit.setAttribute('aria-describedby',choices[0].row.id)
      }else submit.removeAttribute('aria-describedby')
      input.setAttribute('aria-expanded',String(!!choices.length))
      announce.textContent=heading.textContent+'. '+status.textContent+'. '+submit.textContent
    }
    function render(loading=false){
      if(linkMode)return
      deferred=false
      const value=input.value.trim(),q=norm(value)
      // A late count, preview or spelling fix changes presentation only.
      // Re-rank when the draft or its dictionary changes, once per revision.
      menu??=menuFor(q,value,loading)
      // Changing the number of options is safe only on a fresh render.
      // Until then the highlighted row and "Edit suggested filters" agree.
      if(menu.afterCounts){
        menu.plans=menu.afterCounts
        menu.afterCounts=null
      }
      const {suggestions,plans}=menu
      resetCursor();choices=[];fragment=document.createDocumentFragment()
      box.setAttribute('aria-busy',String(loading))
      heading.textContent=q?'Search jobs':list.length?'Refine your search':'Start exploring'
      customize.hidden=!plans.length
      if(q){
        const intent=decision(value,plans)
        const promote=plans.length&&(typed?.matches===0&&!plans[0].companyVersion||intent!=='literal'||!!plans[0].review)
        menu.promoted=!!promote
        if(promote){
          heading.textContent=plans[0].review?'Review filters':intent==='open'||plans.length===1?'Suggested search':'Choose a search'
          if(plans[0].limits){
            const limits=node('div',plans[0].limits,'entityLimit')
            limits.id='entityLimits'
            limits.setAttribute('role','presentation')
            fragment.append(limits)
          }
          for(const [i,plan] of plans.entries())planOption(plan,value,i===0)
          if(plans[0].limits)for(const plan of plans)plan.row.setAttribute('aria-describedby','entityLimits')
        }
        const description=typed?.review?'Use the full text as keywords':promote?'Search by keywords instead':typed?.matches===0?'No matches · see alternatives':typed?.completion?'Includes “'+typed.completion+'…”':titleScope(value)||list.some(e=>e.title)?'Job titles only':
          list.length?'Search within your filters':'Job titles, companies and locations'
        const row=option({type:'text',name:'Search “'+value+'”',run:true},()=>commit(null,true,true),description,typed?.matches)
        row.classList.add('keywordChoice')
        row.title=value
        if(fix)option({type:'text',name:'Did you mean “'+fix.name+'”?',run:true},()=>apply(fix.next),'Keep your other filters',fix.matches)
        row.classList.toggle('literalEmpty',!!promote)
        if(!promote)for(const [i,plan] of plans.entries())planOption(plan,value,i===0)
        if(links&&typed?.matches===0&&!loading&&!list.length&&!titleOnly&&!fix&&!plans.length&&
          EntitySearch.companyHint(value,lookup(q)))
          option({type:'company',name:'Looking for a company?',run:true,button:'Add a company →'},
            ()=>reviewLink(),'Add a company by sharing its website').classList.add('inviteChoice')
        if(suggestions.length)section('Suggested filters')
        const limit=typed?.cards.length?(dialog.classList.contains('compactSearch')?1:3):suggestions.length
        for(const e of suggestions.slice(0,limit))pick(e)
        // Literal cards often come from a different employer or country.
        // Keep the direct keyword action, but avoid implying these jobs
        // belong to the highlighted filter combination.
        if(!promote)showJobs()
        if(suggestions.length>limit){
          section('More filters')
          for(const e of suggestions.slice(limit))pick(e)
        }
      }else{
        if(preview?.matches===0&&list.length>1){
          heading.textContent='Widen your search'
          for(const e of list.slice(0,3)){
            option({...e,remove:true,name:'Remove '+short(e)},()=>remove(list.indexOf(e)),'Keep the other filters')
          }
        }
        const saved=[device.recent,...device.saved].filter(Boolean)
        if(!list.length){
          const seen=new Set()
          for(const row of saved){
            if(seen.has(row.label))continue
            seen.add(row.label)
            option({type:'text',name:row.label,run:true},()=>resumeEntry(row),row===device.recent?'Recent on this device':'Saved search',row.count)
            if(choices.length===3)break
          }
        }
        const seed=loaded.get('seed')||[]
        const examples=['Data engineer','Remote','Posted 7d','Product manager','Python','Hybrid','Nurse']
        const next=[]
        if(list.length&&preview?.matches){
          const where=filters(list)
          if(!where.country&&!list.some(e=>group(e.type)==='place')){
            for(const p of preview.countries.slice(0,3))next.push({type:'country',cc:p.code,name:p.name,value:p.code})
          }else if(!where.city&&where.country&&!preview.entityArea)for(const p of preview.local.places.slice(0,3))
            next.push({type:'city',cc:p.country,name:p.name,value:String(p.id),region:p.region})
          if(!list.some(e=>group(e.type)==='company')){
            const card=preview.cards.find(c=>c.company)
            if(card)next.push({type:'company',name:card.company,logo:card.logo?.startsWith('/map-assets/')?card.logo:undefined})
          }
        }
        for(const name of examples){
          const e=seed.find(e=>e.name===name)
          if(e)next.push(e)
        }
        for(const e of next)if(!list.some(item=>key(item)===key(e))&&choices.length<7)pick(e)
        if(!choices.length&&loading)heading.textContent='Loading filters…'
      }
      box.replaceChildren(fragment)
      fragment=null
      box.scrollTop=0
      const combined=list.length>new Set(list.map(e=>group(e.type))).size
      mode.hidden=!!plans.length
      mode.textContent=value?'Search now, or keep these keywords to add more filters.':combined?'Match any selected company, place or title within its group. Include every skill.':
        list.length?'Add a filter to narrow your search. Choose another city or company to include both.':links?'Try “Data engineer in Madrid” or paste a company or job link.':'Try “Data engineer in Madrid” or “Santander”'
      if(value&&!loading)announce.textContent=choices.length+' options. Use arrow keys to select.'
      status.textContent=value?(typed?.review?'Review filters':typed?typed.matches?jobs(typed.matches):plans.length?'No matches as typed':'No matches':'Free text'):preview?(preview.matches?jobs(preview.matches):'No matching jobs'):'Counting jobs…'
      reset.textContent='Clear all'
      reset.hidden=!list.length&&!value
      mapButton.hidden=!storyQuery(draft())
      submit.classList.toggle('primary',mapButton.hidden)
      submit.classList.toggle('textLink',!mapButton.hidden)
      keep.textContent=mapButton.hidden?'+ Keep keywords':'+ Keep'
      keep.setAttribute('aria-label','Keep keywords and add filters')
      keep.hidden=!value||!draft()||list.length>=12||!!EntitySearch.phrase(value).review
      showIntent(plans)
      input.setAttribute('aria-expanded',String(!!choices.length))
    }
    function stopTyping(){
      clearDelay()
      clearTimeout(typingTimer)
      typingRequest?.abort()
      typingPreview=typed=fix=null
    }
    // Debounce both paths together. Read at most one count source, after the
    // literal response. Homonymous places can share a single static file.
    async function countPlan(id,signal){
      const target=menu
      const current=()=>active()&&id===revision&&!signal.aborted&&target===menu
      if(!typed||!target||target.checking||target.plans[0]?.companyVersion||!current())return
      target.checking=true
      const value=input.value.trim()
      const plans=await candidateReadings(value,list,titleScope(value),signal,typed.matches,target.plans)
      if(!plans.length||!current())return
      const counted=await fillCounts(plans,signal,typed.matches===0?list:null)
      if(!current())return
      if(counted!==menu.plans||!menu.promoted&&decision(value,counted)!=='literal'){
        menu.afterCounts=counted
        if(frozen()){
          // Existing choices can receive their own counts in place. Insert
          // new choices only after the pointer or keyboard cursor has left.
          deferred=true
          menu.plans.forEach(showCount)
          return
        }
        render()
      }
      const matches=menu.plans[0].count
      menu.plans.forEach(showCount)
      showIntent(menu.plans)
      if(matches&&typed.matches===0){
        announce.textContent=jobs(matches)+' for '+menu.plans[0].name+'. '+submit.textContent
        metric('interpretation_recovery_offered')
      }
    }
    // Prefix ranking stays local. Only a pause after enough characters starts a job
    // preview, and a new keystroke cancels the last timer and read.
    const previewDelay=EntitySearch.previewDelay()
    function schedulePreview(id,q,delay){
      stopTyping()
      const listNow=draft()
      if(q.length<4&&q!=='go'&&!EntitySearch.symbol(input.value)||!listNow||listNow.length>12)return
      // Avoid sending a half-typed personal introduction for a preview.
      // An unrecognised sentence may still be submitted explicitly.
      if(/^(?:soy|trabajo como|vivo en|resido en|i am|i['’]m|i work as|i live in)\b/i.test(input.value.trim())&&
        !EntitySearch.phrase(input.value).review)return
      const current=typingRequest=new AbortController()
      const valid=()=>active()&&revision===id&&!current.signal.aborted&&unchanged()
      typingTimer=setTimeout(async()=>{
        if(!valid())return
        const target=filters(listNow)
        if(target.city&&!target.drive&&cityControls.vicinity)target.radius||='0'
        status.textContent='Searching…'
        const summary=box.querySelector('.keywordChoice small')
        if(summary)summary.textContent='Searching…'
        try{
          // Reuse the exact response when pressing Enter or opening a card.
          typingPreview=previewWords(input.value,target,current.signal)
          const result=await typingPreview
          if(!valid())return
          typingPreview=null
          typed=result
          if(!frozen())render()
          else{
            // Do not move an option under the user's finger or arrow cursor.
            deferred=true
            status.textContent=result.review?'Review filters':jobs(result.matches)
            if(summary)summary.textContent=result.review?'Use the full text as keywords':jobs(result.matches)
            if(!menu?.promoted)showJobs()
          }
          if(menu?.plans.length||result.matches===0&&box.getAttribute('aria-busy')!=='true')await countPlan(id,current.signal)
          if(valid()&&result.matches===0&&!menu?.plans.length&&!menu?.afterCounts&&box.getAttribute('aria-busy')!=='true'){
            const suggestion=await corrected(listNow,current.signal)
            if(valid()&&suggestion){
              fix=suggestion
              if(!frozen())render()
              else deferred=true
            }
          }
        }catch(error){
          if(!valid())return
          typingPreview=null
          if(submitting)return
          if(error.retryAt&&(!typed||!typed.matches&&canInterpret(input.value.trim()))){
            waitForRetry(error.retryAt)
          }else if(!typed){
            status.textContent='Preview unavailable'
            const detail=box.querySelector('.keywordChoice small')
            if(detail)detail.textContent='Press Search to retry'
          }
        }
      },delay)
    }
    // Register consumers for the new prefix before aborting the previous ones.
    // Neighboring keystrokes often need the same pending dictionary download.
    function suggest(event){
      cancelSubmit()
      // Switching from New search to Refine keeps the same verified
      // employer. Recount against the visible chips without rechecking
      // its link. An edit, a new edition or a closed dialog discards it.
      const prior=!event&&linkMode?.value===input.value&&linkMode.checked&&linkMode.company
      const verified=prior&&prior.version===(mapConfig.newIndex?.version||mapConfig.version)?prior:null
      stopLink()
      const id=++revision,link=inspectLink(input.value)
      pointing=false
      if(link){
        stopTyping()
        shardRequest?.abort()
        menu=null
        const paste=event?.inputType==='insertFromPaste'||event?.inputType==='insertFromDrop'||
          event?.data?.length>1&&event.data.trim()===input.value.trim()
        return startLink(link,paste,verified)
      }
      // Only a link can exceed the normal keyword limit. Keep a long
      // block of pasted prose out of the dictionary and preview requests.
      if(input.value.length>160)input.value=input.value.slice(0,160)
      draftValue=input.value
      const q=norm(input.value)
      // Ranking and dictionary lookup still start on this very event.
      // Enter cancels the timer and resolves the submitted text immediately.
      schedulePreview(id,q,previewDelay(event?.timeStamp,event?.inputType))
      menu=null
      const keys=groupsFor(input.value)
      const missing=[]
      for(const k of keys){
        // Recheck even cached keys after a possible switch. Refresh only
        // suggestions so a late reply cannot cancel Enter or restart typing.
        if(mapConfig.checkingIndex||!loaded.has(k)){missing.push(k);continue}
        const group=loaded.get(k)
        loaded.delete(k)
        loaded.set(k,group)
      }
      const next=new AbortController()
      const reads=missing.map(k=>readGroup(k,next.signal))
      shardRequest?.abort()
      shardRequest=next
      render(!!missing.length)
      if(missing.length)Promise.all(reads).then(()=>{
        if(!active()||id!==revision)return
        menu=null
        if(!frozen()){
          render()
          if(typed)countPlan(id,typingRequest.signal).catch(()=>{})
        }
        else{
          deferred=true
          box.setAttribute('aria-busy','false')
        }
      }).catch(()=>{
        if(active()&&id===revision){menu=null;render();mode.textContent='Suggestions unavailable. You can still search as typed.'}
      })
    }
    // A chip edit changes the base result set used by counts. Discard local counts
    // even when the remaining text is unchanged.
    function update(){
      syncMode()
      rail.replaceChildren(...chips(list,edit,remove))
      rail.hidden=!list.length
      input.placeholder=list.length?'Add keywords or filters':links?'Title, company, place or link':'Job title, company or place'
      input.setAttribute('aria-label',list.length?'Search within the displayed filters':'Search all jobs')
      input.focus({preventScroll:true})
      request?.abort()
      const current=request=new AbortController()
      target=filters(list)
      localCounts=null
      preview=list.length?null:full
      status.textContent=preview?jobs(preview.matches):'Counting jobs…'
      suggest(openingEvent)
      openingEvent=null
      if(!preview&&!linkMode){
        if(target.city&&!target.drive&&cityControls.vicinity)target.radius||='0'
        mapData(target,current.signal).then(data=>{
          if(!active()||current.signal.aborted)return
          preview=data
          if(!input.value)status.textContent=data.matches?jobs(data.matches):'No matching jobs'
          if(!frozen())render()
          // Only narrow selections need a worldwide city lookup. Never
          // transfer the full city catalog for a keyword or on keypress.
          if(data.total>0&&data.total<=2500&&!target.country&&!data.entityArea&&!list.some(e=>e.type==='country')){
            mapData({...target,cities:'world'},current.signal).then(result=>{
              if(!active()||current.signal.aborted)return
              localCounts=new Map(result.places.map(p=>[String(p.id),p.n]))
              if(!frozen()&&input.value)render()
            }).catch(()=>{})
          }
        }).catch(err=>{
          if(!active()||current.signal.aborted||linkMode)return
          status.textContent=err.message==='catalog-changed'?'Reload for the latest jobs':'Count unavailable'
        })
      }
    }
    input.oninput=event=>{if(!composing&&!event.isComposing)suggest(event)}
    let composing=false
    input.oncompositionstart=()=>{composing=true;revision++;cancelSubmit();shardRequest?.abort();stopTyping()}
    input.oncompositionend=()=>{composing=false;suggest()}
    input.onkeydown=e=>{
      if(composing||e.isComposing)return
      if(['ArrowDown','ArrowUp'].includes(e.key)&&choices.length){
        e.preventDefault()
        cancelSubmit()
        select(cursor<0?(e.key==='ArrowDown'?0:choices.length-1):(cursor+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length,true)
      }else if(e.key==='Enter'){
        e.preventDefault()
        if(e.repeat)return
        confirmChoice()
      }else if(e.key==='Backspace'&&!input.value&&list.length&&!e.repeat){
        e.preventDefault();remove(list.length-1)
      }
    }
    if(!checkedIndex)checkIndex()
    if(editIndex>=0)edit(editIndex,!!start)
    else update()
    return {submit:(direct=true)=>commit(null,direct)}
  }
  field.addEventListener('editfilters',()=>begin(field,'',-1,{forceRefine:true}))
  const options=$('#heroOptions')
  options.hidden=false
  options.onclick=()=>begin($('#heroForm input'))
  for(const form of [$('#heroForm'),$('#roleForm'),$('#find')]){
    const input=form.querySelector('input')
    // An autofilled field or a native keyboard submission may bypass the
    // input handler. Resolve that draft through the same revision and counts
    // as Enter. An explicitly scoped employer box replaces its own text
    // and keeps the company. Every other new query starts independently.
    const originalSubmit=form.onsubmit
    form.onsubmit=e=>{
      const value=input.value.trim()
      const changed=input===field&&value&&value!==state.q
      if(input===roleEntry&&value===roleLabel||input===field&&value===state.q)
        return originalSubmit(e)
      const send=(opts,direct=true)=>{
        if(dialog.open||value!==input.value.trim())return
        if(!full)return originalSubmit(e)
        if(input===roleEntry)restoreRole()
        else input.value=input===field?state.q:''
        return begin(input,value,input===field&&activeCompany&&state.q?0:-1,opts)?.submit(direct)
      }
      if(value.length>160&&!inspectLink(value)){
        e.preventDefault()
        toast('Try up to 160 characters.')
        return
      }
      if(!inspectLink(value)&&!changed&&!hasQualifiers(value)&&!standaloneOrigin(value)){
        const k=shard(norm(value))
        // A native submit can bypass the dialog entirely. Only reuse a
        // prefix already in the tab or the existing departure lookup.
        if(form.id==='heroForm'&&full&&(loaded.has(k)||standaloneText(value))&&EntitySearch.companyQuery(value)){
          e.preventDefault()
          return send({},false)
        }
        if(!standaloneText(value)||loaded.has(k)||!full)return originalSubmit(e)
        e.preventDefault()
        // Native Enter may arrive before the first input event. Only open
        // the dialog for an actual standalone origin on this path.
        checkIndex()
        const controller=new AbortController()
        let timeout
        return Promise.race([readGroup(k,controller.signal),new Promise(done=>{timeout=setTimeout(done,1500)})])
          .catch(()=>{}).then(()=>{
            if(dialog.open||value!==input.value.trim())return
            return standaloneOrigin(value)?send({checkedIndex:true}):originalSubmit(e)
          }).finally(()=>{clearTimeout(timeout);controller.abort()})
      }
      e.preventDefault()
      return !full&&initializing?initializing.then(()=>send()):send()
    }
    input.setAttribute('aria-haspopup','dialog')
    if(mapConfig.companyLinks)input.maxLength=4096
    // Pointer entry precedes the click and its edition check. Only a
    // fixed edition can safely warm its embedded index URL on hover.
    if(!mapConfig.checkAdditions)input.addEventListener('pointerenter',()=>readGroup('seed').catch(()=>{}),{once:true})
    if(form.id!=='find'){
      input.setAttribute('aria-describedby',options.id)
      // Let the lens and the padding open the same dialog with one tap.
      form.addEventListener('click',e=>{
        if(e.target===form||e.target.closest('svg')&&!e.target.closest('button'))begin(input)
      })
    }
    input.addEventListener('click',()=>begin(input))
    input.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown'){e.preventDefault();begin(input)}
    })
    input.addEventListener('input',e=>{
      if(e.isComposing||!full)return
      const q=input.value
      if(input===roleEntry)restoreRole()
      else input.value=input===field?state.q:''
      begin(input,q,input===field&&activeCompany&&state.q?0:-1,{openingEvent:e})
    })
  }
})()
