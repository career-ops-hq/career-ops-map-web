// Check the browser decision, not just the offline parser. This fixture uses
// the private map edition so no real search or clipboard reaches another site.
import assert from 'node:assert/strict'

export async function checkIntent({w,d,$,js,wait,events,type,press,ready,results,errors}){
  const search=async(value,submit=true)=>{
    $(js('selected()')?'#find input':'#heroForm input').click()
    await ready()
    $('.entityClear').click()
    type(value)
    if(submit)press('Enter')
  }
  const filters=()=>JSON.parse(js('state.entities')||'[]')
  const jobs=()=>js('last.matches')
  const first=()=>$('.firstPlan')
  const selected=()=>first()?.getAttribute('aria-selected')==='true'
  const counted=()=>first()?.dataset.count!=null
  const suggestions=()=>[...d.querySelectorAll('.entityPlan')]
  const choices=()=>[...d.querySelectorAll('.entityAlternatives .idea')]
  const chapter=()=>w.location.hash

  // Two postings without a country and one in France must not be
  // presented as three French jobs. A multi-country posting counts once.
  assert.equal(js('searchFootprint({total:3,unplaced:2,countries:[{name:"France",n:1}]})'),' · 1 mapped in France')
  assert.equal(js('searchFootprint({total:3,unplaced:1,countries:[{n:2},{n:1}]})'),' · 2 mapped across 2 countries and territories')
  assert.equal(js('searchFootprint({total:3,unplaced:0,countries:[{name:"France",n:3}]})'),' in France')
  assert.equal(js('hiringSample([{company:"Acme GmbH"},{company:"Acme"},{company:"Other"}]).join(",")'),'Acme GmbH,Other')

  await search('C++ developer in London')
  await wait(()=>selected()&&counted(),'confirm a literal programming language and place')
  assert.match(first().textContent,/C\+\+ developer.*London.*United Kingdom/)
  press('Enter')
  await results()
  assert.equal(js('state.q'),'C++ developer')
  assert.equal(js('state.city'),'2643743')
  assert(jobs()>0)
  await search('C# developer in Madrid')
  await results()
  await wait(()=>choices().some(b=>b.textContent.includes('Spain')),'same keyword nationally')
  assert.equal(jobs(),0)
  choices().find(b=>b.textContent.includes('Spain')).click()
  await results()
  assert.equal(js('state.country'),'ES')
  assert(!js('state.city'))
  assert.equal(js('state.q'),'C# developer')
  assert(jobs()>0)

  // With a positive literal search, the first Enter still must resolve
  // both role and place. Madrid has more than one country in the fixture.
  await search('ventas en Madrid')
  await wait(()=>selected()&&counted(),'choose a Madrid')
  assert(suggestions().some(e=>e.textContent.includes('Colombia')))
  assert.match(first().textContent,/Sales.*Madrid.*Spain/)
  const sales=Number(first().dataset.count)
  press('Enter')
  await results()
  assert.equal(jobs(),sales)
  assert.equal(js('state.city'),'3117735')
  assert.deepEqual(filters(),[['role','Sales']])
  const destination=chapter()
  // Waiting for the menu, using the CTA or clicking the suggestion must
  // not change the result. A deliberate keyword selection remains literal.
  await search('busco trabajo en ventas en Madrid',false)
  await wait(()=>counted()&&$('.entitySubmit').textContent.includes('Choose'),'counted suggestion')
  $('.entitySubmit').click()
  await wait(selected,'choose from CTA')
  $('.entitySubmit').click()
  await results()
  assert.equal(chapter(),destination)
  await search('ventas en Madrid',false)
  await wait(counted,'sales preview')
  first().click()
  await results()
  assert.equal(chapter(),destination)
  await search('ventas en Madrid',false)
  await wait(counted,'keyword override')
  $('.keywordChoice').click()
  await results()
  assert.equal(js('state.q'),'ventas en Madrid')
  assert(jobs()>0&&jobs()<sales)
  assert(!js('state.city'))

  // A positive literal that spans unrelated fields must not stand in for
  // a company and its namesake city. Each exit retains exactly one filter.
  const bank='Banco Santander en Santander'
  for(const preserveCompany of [true,false]){
    await search(bank)
    await results()
    assert.equal(js('state.city'),'3109718')
    assert(js('state.org&&state.exact'))
    assert.equal(jobs(),0)
    await wait(()=>choices().length===2,'two one-filter exits')
    assert.match($('.companyChoices').textContent,/worldwide.*All employers in Santander/)
    const exit=choices()[preserveCompany?0:1]
    const count=Number(exit.querySelector('b').textContent.replace(/\D/g,''))
    assert(count>0)
    exit.click()
    await results()
    assert.equal(jobs(),count)
    assert.equal(!!js('state.org'),preserveCompany)
    assert.equal(!!js('state.city'),!preserveCompany)
  }
  await search(bank)
  await results()
  const undo=$('.exactWords')
  const literal=Number(undo.textContent.replace(/\D/g,''))
  assert(literal>0)
  undo.click()
  await results()
  assert.equal(js('state.q'),bank)
  assert.equal(jobs(),literal)
  assert(!js('state.city||state.org'))

  // The chosen level is part of the role, including after a change of language.
  await search('ingeniera de datos sénior en Madrid')
  await results()
  assert.deepEqual(filters(),[['role','Senior data engineer']])
  assert.equal(js('state.city'),'3117735')
  assert(jobs()>0)
  const senior=chapter()
  await search('Senior Data Engineer in Madrid',false)
  await wait(()=>counted()&&$('.entityStatus').textContent==='Using suggested filters','senior title')
  press('Enter')
  await results()
  assert.equal(chapter(),senior)
  await search('ingeniero de datos senior en Sevilla a 25 km')
  await results()
  assert.equal(jobs(),0)
  await wait(()=>choices().some(e=>e.textContent.includes('Any level')),'broaden seniority')
  choices().find(e=>e.textContent.includes('Any level')).click()
  await results()
  assert(jobs()>0)
  assert.equal(js('state.city'),'2510911')
  assert.equal(+js('state.radius'),25)
  assert.deepEqual(filters(),[['role','Data engineer']])

  // The resident chooses a listing city. The personal introduction is
  // never part of a count request, a saved filter or a share URL.
  const startLocal=events.length
  await search('Soy ingeniero de datos y vivo en Madrid')
  await wait(()=>selected()&&counted(),'review the job location')
  assert.match($('#entityLimits').textContent,/job location/)
  const madridCount=Number(first().dataset.count)
  press('Enter')
  await results()
  assert.equal(js('state.city'),'3117735')
  assert.deepEqual(filters(),[['role','Data engineer']])
  assert(!js('state.from||state.q||state.remote'))
  assert.equal(jobs(),madridCount)
  for(const s of [...events.slice(startLocal),w.location.href,JSON.stringify(w.localStorage)])
    assert.doesNotMatch(decodeURIComponent(s.replaceAll('+',' ')),/soy ingeniero|vivo en/i)

  // Positive scattered words do not hide a translated title. A
  // second Enter is still needed before the map applies the split.
  await search('ingeniero de datos Madrid')
  await wait(()=>selected()&&counted(),'compare shorthand with matching words')
  assert.equal(Number(first().dataset.count),madridCount)
  assert($('.keywordChoice'))
  press('Enter')
  await results()
  assert.equal(jobs(),madridCount)
  await search('administrativa en Sevilla')
  await wait(()=>selected()&&counted(),'offer both title forms after a verified zero')
  assert.match(first().textContent,/Administrativo or Administrativa/)
  press('Enter')
  await results()
  assert.equal(js('state.city'),'2510911')
  assert.deepEqual(filters(),[['role','Administrativa'],['role','Administrativo']])
  assert(jobs()>0)

  // An employer region and an optional skill are not hard filters. The
  // app cannot infer HQ or read skills in job descriptions from title data.
  const request='Soy ingeniero de datos senior, vivo en Sevilla y quiero trabajar en remoto para empresas europeas, preferiblemente con Python.'
  const begin=events.length
  await search(request)
  await wait(()=>selected()&&suggestions().length===2&&suggestions().every(e=>e.dataset.count!=null),'review remote eligibility')
  assert.match($('#entityLimits').textContent,/Sevilla.*Europe.*Python/)
  assert.match(first().textContent,/Remote from Spain.*Python optional/)
  assert.match(suggestions()[1].textContent,/Python in title/)
  const count=Number(first().dataset.count)
  assert(count>0)
  press('Enter')
  await results()
  assert.equal(jobs(),count)
  assert.equal(js('state.from'),'ES')
  assert(!js('state.q||state.city'))
  assert.deepEqual(filters(),[['role','Senior data engineer']])
  assert($('#items .entityLimit').textContent.includes('Europe'))
  const serialized=[...events.slice(begin),w.location.href,JSON.stringify(w.localStorage)]
  for(const value of serialized)assert.doesNotMatch(decodeURIComponent(value.replaceAll('+',' ')),/soy ingeniero|vivo en|europeas|preferiblemente/i)
  $('#items .result').click()
  $('.evaluateJob').click()
  const checks=$('.evaluationChecks').textContent
  assert.match(checks,/Europe.*Python.*unknown/)
  const requestText=$('.promptPreview>code').textContent
  assert(requestText.includes(checks))
  assert.doesNotMatch(requestText,/soy ingeniero|vivo en|sevilla|preferiblemente/i)
  $('#dismiss').click()
  await results()

  // A role is a title search, not an assessed match. Disclose non-adjacent
  // terms in both the results and the detail when no contiguous variant fits.
  await search('remote Solutions Engineer in Sevilla')
  await results()
  assert.equal(js('state.city'),'2510911')
  assert(js('state.remote'))
  const related=$('#items .result .titleNote')
  assert(related)
  related.closest('button').click()
  assert.match($('#contents .titleNote').textContent,/Solutions [eE]ngineer.*separately/)
  $('.evaluateJob').click()
  assert(!$('.evaluationChecks'),'previous preferences cannot leak into a later search')
  assert.deepEqual(errors,[])
  console.log('Verified search intent, literal override, role level, company + city exits, remote review and title evidence',w.innerWidth)
}
