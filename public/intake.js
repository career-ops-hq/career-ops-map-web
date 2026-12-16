'use strict'
// Prepare the public address without a lookup. On explicit submission the
// registry distinguishes public employer leads from recognized job boards.
;(()=>{
  const byHost=new Map(Object.entries({
    'applicantpro.com':'/jobs/','prevueaps.ca':'/jobs/','careers.hibob.com':'/jobs',
    'applytojob.com':'/apply','keka.com':'/careers','avature.net':'/careers/SearchJobs',
    'eightfold.ai':'/careers'
  }))
  for(const domain of ['recruitee.com','breezy.hr','bamboohr.com','pinpointhq.com','hirehive.com',
    'homerun.co','schoolspring.com','taleez.com','varbi.com','teamtailor.com','hire.trakstar.com',
    'turbohire.co','jobs.personio.de','jobs.personio.com'])byHost.set(domain,'')
  const segment=s=>s&&/^[\w.-]{1,100}$/.test(s)&&s!=='.'&&s!=='..'?s:''
  // Recognize a single public address. Never accept credentials or raw input
  // as a form field to post. Reject private paths containing an email or token.
  function companyURL(input){
    const value=input.trim()
    if(!value||value.length>4096||/[\s\\]/.test(value))return ''
    let u
    try{u=new URL(/^[a-z][\w+.-]*:/i.test(value)?value:'https://'+value)}
    catch{return ''}
    if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.port)return ''
    const h=u.hostname.replace(/\.$/,'')
    if(!/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(h)||/\.(local|internal|localhost)$/.test(h))return ''
    u.hostname=h
    return u
  }
  function boardAddress(input){
    const u=companyURL(input)
    if(!u)return ''
    const h=u.hostname
    const parts=u.pathname.split('/').filter(Boolean)
    const [first,second,third,fourth]=parts.map(segment)
    const base='https://'+h
    const [label,...rest]=h.split('.'),domain=rest.join('.')
    const query=k=>segment(u.searchParams.get(k))
    const path=(host,id,suffix='')=>id?'https://'+host+'/'+id+suffix:''
    function known(){
      if(/^(?:job-)?boards\.(?:eu\.)?greenhouse\.io$/.test(h))
        return path(h.replace(/^boards\./,'job-boards.'),!first||first==='embed'?query('for'):first)
      if(/^boards-api\.(?:eu\.)?greenhouse\.io$/.test(h)&&first==='v1'&&second==='boards')
        return path(h.replace('boards-api','job-boards'),third)
      if(/^api\.(?:eu\.)?lever\.co$/.test(h)&&first==='v0'&&second==='postings')return path(h.replace('api.','jobs.'),third)
      if(h==='api.ashbyhq.com'&&first==='posting-api'&&second==='job-board')return path('jobs.ashbyhq.com',third)
      if(h==='api.smartrecruiters.com'&&first==='v1'&&second==='companies')return path('careers.smartrecruiters.com',third)
      if(['jobs.lever.co','jobs.eu.lever.co','jobs.ashbyhq.com','jobs.jobvite.com','careers.smartrecruiters.com'].includes(h))return path(h,first)
      if(h==='jobs.smartrecruiters.com')return path('careers.smartrecruiters.com',first)
      if(h==='apply.workable.com'){
        const account=first==='api'?parts.indexOf('accounts'):-1
        return path(h,account>=0?segment(parts[account+1]):first==='j'||first==='api'?'':first)
      }
      if(h==='ats.rippling.com'){
        const i=/^[a-z]{2}-[A-Z]{2}$/.test(first)?1:0
        return path(h,segment(parts[i+(parts[i]==='embed'?1:0)]),'/jobs')
      }
      if(h==='myjobs.adp.com')return path(h,first,'/cx/job-listing')
      if(/^(www\.)?join\.com$/.test(h)&&first==='companies')return path('join.com/companies',second)
      if(h==='feed.homerun.co'&&first)return 'https://'+first.toLowerCase()+'.homerun.co'
      if(h==='www.applicantpro.com'&&first==='openings'&&second)return 'https://'+second.toLowerCase()+'.applicantpro.com/jobs/'
      if(h==='careers-api.clearcompany.com'&&first==='v1')return path(h+'/v1',second?.toLowerCase())
      if(h==='careers-content.clearcompany.com')return path('careers-api.clearcompany.com/v1',(query('siteId')||query('siteid')).toLowerCase())
      if(h==='recruiting.paylocity.com'&&third?.toLowerCase()==='all')return path(h+'/Recruiting/Jobs/All',fourth?.toLowerCase())
      if(h==='careers.pageuppeople.com'&&first&&second&&third)return base+'/'+[first,second,third].join('/').toLowerCase()
      if(/\.fa\.(?:[a-z0-9-]+\.)*(?:oraclecloud\d*)\.com$/.test(h)&&parts.includes('CandidateExperience')){
        const i=parts.indexOf('sites')
        if(i>0)return path(h+'/hcmUI/CandidateExperience/en/sites',segment(parts[i+1]),'/jobs')
      }
      const locale=/^[a-z]{2}-[A-Z]{2}$/.test(first)
      if(/^wd\d+\.myworkdayjobs\.com$/.test(domain))
        return path(h,first==='wday'&&second==='cxs'?fourth:locale?second:first)
      if(/^wd\d+\.myworkdaysite\.com$/.test(h)&&(locale?second:first)==='recruiting'){
        const tenant=locale?third:second
        if(tenant)return path(h+'/recruiting/'+tenant.toLowerCase(),locale?fourth:third)
      }
      if(domain==='recruiterbox.com')return 'https://'+label+'.hire.trakstar.com'
      if(/^zohorecruit\.(com(\.au|\.cn)?|ca|eu|in|jp|sa)$/.test(domain))return base+'/jobs/Careers'
      if(byHost.has(domain))return base+byHost.get(domain)
      return ''
    }
    const canonical=known()||base+u.pathname
    if(canonical.length>300)return ''
    let decoded
    try{decoded=decodeURIComponent(canonical)}catch{return ''}
    if(/[@?#\\\x00-\x1f]|%(?:25|40|23|3f)|\/(?:login|signin|password|token|reset|invite|auth|unsubscribe)(?:\/|$)/i.test(decoded))return ''
    return canonical
  }
  // The local HTTP handler rechecks the same address before forwarding it.
  if(typeof document==='undefined'){
    module.exports={boardAddress}
    return
  }
  const guide='https://career-ops.org/docs/introduction/guides/add-your-company'
  function openIntake(){
    panel('Add a company',null,{compact:true,editable:true})
    const form=node('form','','boardForm'),url=node('input','')
    url.type='text';url.inputMode='url';url.id='boardLink';url.autocomplete='off'
    url.enterKeyHint='send'
    url.spellcheck=false;url.autocapitalize='none';url.placeholder='https://company.com';url.maxLength=4096
    const intro=node('p','Know a company that’s hiring? Share its website, careers page or a job posting.','boardIntro')
    const label=node('label','Company or job link')
    const field=node('div','','boardLinkField')
    field.innerHTML='<svg aria-hidden="true"><use href="#link"/></svg>'
    field.append(url)
    label.htmlFor=url.id
    const address=node('output','')
    address.id='boardAddress'
    address.setAttribute('for',url.id)
    url.setAttribute('aria-describedby',address.id)
    const submit=node('button','Share this link →','primary')
    submit.type='submit';submit.disabled=true
    const reply=node('div','','boardReply')
    reply.setAttribute('role','status')
    // A long listing or an account-specific path need not lose the company.
    // Offer a local edit to the bare website. It never submits the original
    // path, and still needs an explicit Share gesture after the edit.
    const site=action('',()=>{
      if(!root||busy)return
      url.value=root
      update()
      url.focus()
    },'boardSite')
    site.type='button'
    site.hidden=true
    let busy=false,request,shown='',root=''
    function update(){
      if(busy)return
      const clean=boardAddress(url.value)
      const source=!clean&&companyURL(url.value)
      root=source&&source.pathname!=='/'?boardAddress('https://'+source.hostname+'/'):''
      site.hidden=!root
      submit.hidden=!!root
      site.textContent=root?'Use only '+source.hostname+' →':''
      shown=clean
      address.textContent=clean?clean===url.value.trim()?'':'Link to share · '+clean:
        root?'This path is too long or may contain private details. You can share just the website.':
        url.value?'Enter a public web address without private details.':''
      url.setAttribute('aria-invalid',String(!!url.value&&!clean))
      submit.disabled=!clean||busy
      reply.removeAttribute('data-state')
      submit.textContent='Share this link →'
      reply.replaceChildren()
    }
    url.oninput=update
    form.append(label,field,address,submit,site)
    const note=node('p','Only the public link is sent for review. Leave out personal details.','boardNote')
    const help=external('How to add a company ↗',guide)
    contents.append(intro,form,reply,note,help)
    function done(message,description,jobs,eligible=true){
      intro.hidden=form.hidden=note.hidden=help.hidden=true
      reply.dataset.state=eligible?'received':'excluded'
      const again=action('Add another company',()=>{
        intro.hidden=form.hidden=note.hidden=help.hidden=false
        url.value=''
        update()
        url.focus()
      },'textLink')
      const host=node('bdi',new URL(shown).hostname.replace(/^www\./,''),'boardHost')
      const receipt=node('div','','boardReceipt')
      receipt.append(host,node('strong',message))
      if(description)receipt.append(node('p',description))
      reply.replaceChildren(receipt,...[jobs,again].filter(Boolean))
      ;(jobs||again).focus({preventScroll:true})
      dialog.scrollTop=0
    }
    dialog.addEventListener('close',()=>{request?.abort();url.value='';address.textContent=''},{once:true})
    form.onsubmit=async event=>{
      event.preventDefault()
      const board=boardAddress(url.value)
      if(!board||busy||submit.disabled||form.hidden)return
      if(board!==shown){update();return}
      url.value=board
      address.textContent=''
      busy=url.readOnly=submit.disabled=true
      url.blur()
      submit.textContent='Sending…'
      request=new AbortController()
      const timer=setTimeout(()=>request.abort(),10000)
      reply.textContent=''
      reply.removeAttribute('data-state')
      form.setAttribute('aria-busy','true')
      let complete=false
      try{
        const res=await fetch('/api/v1/companies',{method:'POST',credentials:'omit',
          headers:{'Content-Type':'application/json'},referrerPolicy:'no-referrer',redirect:'error',
          signal:request.signal,body:JSON.stringify({boards:[board]})})
        if(res.status===429){
          reply.textContent='Too many requests. Wait a moment and try again.'
          return
        }
        if(!res.ok)throw Error()
        const data=await res.json(),result=data.results?.[0]
        if(!form.isConnected||request.signal.aborted)return
        if(data.paused||!result)throw Error()
        if(result.status==='known'&&typeof result.name==='string'&&result.name){
          const employer=result.name
          done('Good news! '+employer+' is already on the map.','',
            action('See its jobs →',()=>{dialog.close();explore({employer,exact:'1'},'jobs')},'primary'))
          complete=true
        }else if(result.status==='saved'||result.status==='unreadable'){
          // For a sanitized HTTP(S) URL the intake route commits the lead
          // before replying. 'unreadable' means its ATS wasn't recognized,
          // not that persistence failed. Do not ask for a second submission.
          done('Thanks. Your link is saved for review.',result.status==='unreadable'?
            'We’ll look for this company’s job board. You don’t need to send another link.':
            'We’ll check this job board before adding it to the map.')
          complete=true
        }else if(result.status==='not_accepted'){
          // Rejected sources can be recorded without being admitted as boards.
          done('Link received. This job board isn’t eligible.',
            'You can share the employer’s own website so we can look for its job listings.',null,false)
          complete=true
        }else throw Error()
      }catch{
        reply.textContent='We couldn’t confirm this link. Try again later or use the guide below.'
      }finally{
        clearTimeout(timer)
        form.removeAttribute('aria-busy')
        busy=url.readOnly=false
        submit.textContent=complete?'Share this link →':'Try again →'
        submit.disabled=complete||!boardAddress(url.value)
      }
    }
  }
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return
    if(!event.target.closest?.('[data-add-board]'))return
    event.preventDefault()
    openIntake()
  })
})()
