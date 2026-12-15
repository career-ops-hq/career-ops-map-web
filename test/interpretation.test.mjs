// Pin the meaning of the user's words independently of job counts or a live server.
import test from 'node:test'
import assert from 'node:assert/strict'
import model from '../experiments/entities/model.js'
const {index,rank,norm,shard,partsFor,interpretations,filters,refine}=model
const rows=[
  {type:'city',name:'London',cc:'GB',value:'2',n:450},
  {type:'city',name:'London',cc:'CA',value:'3',n:800},
  {type:'city',name:'Madrid',cc:'ES',value:'4',n:100},
  {type:'city',name:'Madrid',cc:'US',value:'5',n:5},
  {type:'company',name:'Acme'}, {type:'company',name:'Nets'},
  {type:'country',name:'Canada',cc:'CA',value:'CA'},
  {type:'country',name:'Spain',cc:'ES',value:'ES',aliases:['España']},
  {type:'country',name:'United Kingdom',cc:'GB',value:'GB'},
  {type:'country',name:'Netherlands',cc:'NL',value:'NL'},
  {type:'role',name:'Data engineer'},{type:'role',name:'Project manager'},
  {type:'role',name:'Product manager'}, {type:'skill',name:'Go'},
  {type:'role',name:'Teacher'}, {type:'skill',name:'Python'}
].map(index)
function plans(input,cc){
  const shards=new Set([input,...partsFor(input)].map(t=>shard(norm(t))))
  const lookup=q=>{
    assert(shards.has(shard(q)), 'Missing dictionary shard '+q)
    return rows.filter(r=>r.terms.some(t=>shard(t)===shard(q)))
  }
  return interpretations(input,lookup,rows,cc).map(filters)
}
test('offer distinct occupations and respect a place, its country and its radius',()=>{
  const results=plans('PM en Madrid')
  const meanings=results.slice(0,2).map(p=>JSON.parse(p.entities)[0][1])
  assert.deepEqual(meanings.sort(),['Product manager','Project manager'])
  assert(results.slice(0,2).every(p=>p.country==='ES'))
  assert.deepEqual(plans('teacher in London').map(p=>p.country),['CA','GB'])
  assert.deepEqual(plans('teacher in London, UK').map(p=>p.country),['GB'])
  assert.deepEqual(plans('profesor en Londres').map(p=>p.country),['GB'])
  assert.equal(plans('profesor en Londres')[0].entities,'[["role","Teacher"]]')
  assert.deepEqual(plans('jobs in London','GB'),[{country:'GB',city:'2'}])
  assert.deepEqual(plans('Londres a 25 km'),[{country:'GB',city:'2',radius:'25'}])
  assert.equal(plans('teacher within 50 km of Madrid')[0].radius,'50')
  assert.deepEqual(plans('teacher in London, Spain'),[])
})
test('remote eligibility, listing country, employers and residual terms stay distinct',()=>{
  assert.deepEqual(plans('trabajo en remoto desde España'),[{from:'ES'}])
  assert.deepEqual(plans('remote jobs from Spain'),[{from:'ES'}])
  assert.deepEqual(plans('remote jobs in Spain'),[{remote:'1',country:'ES'}])
  assert.deepEqual(plans('ingeniera de datos en remoto desde España'),[{from:'ES',entities:'[["role","Data engineer"]]'}])
  assert.deepEqual(plans('jobs at Acme'),[{employer:'Acme',exact:'1'}])
  assert.deepEqual(plans('Staff Platform Artist in Spain'),[{q:'Staff Platform Artist',country:'ES'}])
  assert.deepEqual(plans('Python engineer in Spain'),[{country:'ES',entities:'[["role","Python engineer"]]'}])
  assert.deepEqual(plans('Unknown software engineer in Spain'),[{country:'ES',q:'Unknown software engineer'}])
  assert.deepEqual(plans('profesor en España últimos 7 días'),[{country:'ES',week:'1',entities:'[["role","Teacher"]]'}])
  assert.deepEqual(plans('C++ in Spain'),[{q:'C++',country:'ES'}])
  for(const q of ['no remote jobs','not remote in Spain','España sin experiencia','Acme from Spain','remote hybrid','today last week','jobs in Qzxqxyz','data engineer in London in Madrid','jobs at Acmec','Spain*'])
    assert.deepEqual(plans(q),[],q)
})
test('never propose a country because a programming language lost punctuation',()=>{
  for(const q of ['C++','C#','F#','.NET','.NET Core','Go']){
    assert(rank(rows,q).every(e=>e.type==='skill'),q)
    assert.deepEqual(plans(q),[])
  }
  assert.equal(rank(rows,'Go')[0].type,'skill')
  assert.equal(rank(rows,'ca')[0].cc,'CA')
  assert.equal(plans('Dtaa engineer in Mdarid')[0].city,'4')
  assert.equal(plans('Data enginer in Madrid')[0].entities,'[["role","Data engineer"]]')
})
test('a suggested search never replaces an existing constraint or makes an implicit OR',()=>{
  const [uk,ca,madrid,,acme,,canada]=rows
  const hybrid={type:'mode',value:'hybrid'}
  assert.equal(refine([madrid],[uk]),undefined)
  assert.equal(refine([canada],[uk]),undefined)
  assert.deepEqual(refine([canada],[ca]),[ca])
  assert.equal(refine([hybrid],[{type:'mode',value:'remote'}]),undefined)
  assert.equal(refine([acme],[{type:'company',name:'Other'}]),undefined)
  assert.equal(refine([{...uk,radius:'50'}],[{...uk,radius:'25'}]),undefined)
  assert.deepEqual(filters(refine([uk],[{type:'text',name:'Kotlin'}],true)),{country:'GB',city:'2',q:'Kotlin',scope:'title'})
})
test('Enter keeps positive literals, typos and unresolved words, and never swaps cities',()=>{
  const read=(text,counts)=>model.interpretations(text,()=>rows,rows).map((entries,i)=>({entries,count:counts[i]}))
  const madrid=read('ingeniero de datos en madrid',[63,0])
  assert.equal(madrid.length,2)
  assert.equal(model.submission(0,madrid),'open')
  assert.equal(model.submission(3,madrid),'literal')
  assert.equal(model.submission(0,read('ingeniero de datos en Madrid',[0,0])),'literal')
  assert.equal(model.submission(0,read('ingeniero de datos en Madrid',[0,2])),'choose')
  assert.equal(model.submission(0,read('ingeniero de datos en Madrid',[63,2])),'choose')
  assert.equal(model.submission(0,read('ingeniero de datos en Madrid',[63])),'choose')
  assert.equal(model.submission(0,read('PM en Madrid',[63,0,0])),'choose')
  assert.equal(model.submission(0,read('Data engineer in Madird',[63,0])),'literal')
  assert.equal(model.submission(0,read('Unusual job in Madrid',[63,0])),'literal')
  assert.equal(model.submission(undefined,madrid),'literal')
})

test('a missing preposition is a request for confirmation, never an automatic filter',()=>{
  const pair=(q,cc='',extra=[])=>{
    const parsed=model.shorthand(q)
    if(!parsed)return []
    return interpretations(q,()=>rows.concat(extra),rows,cc,parsed)
  }
  const compact='data engineer Madrid 25 km'
  assert.deepEqual(plans(compact),[]) // The normal parser stays literal.
  const proposed=pair(compact)
  assert.equal(proposed.length,2)
  assert.deepEqual(proposed.map(filters),plans('data engineer in Madrid 25 km'))
  assert.equal(filters(proposed[0]).radius,'25')
  assert.equal(filters(pair('ingeniera de datos, Madrid remoto','ES')[0]).remote,'1')
  assert.deepEqual(pair('profesor Londres').map(filters),plans('profesor en Londres'))
  assert.deepEqual(pair('PM Madrid').map(filters),plans('PM en Madrid'))
  assert.deepEqual(pair('teacher UK').map(filters),plans('teacher in UK'))
  assert.equal(pair('teacher Madrid','CA').length,0)
  assert.equal(refine([rows[0]],proposed[0]),undefined)
  const option={entries:proposed[0],count:67}
  assert.equal(model.submission(0,[option]),'choose')
  assert.equal(model.submission(1,[option]),'literal')
  assert.equal(model.submission(0,[{...option,count:0}]),'literal')
  assert.equal(model.submission(0,[{entries:proposed[0]}]),'literal')
  for(const name of ['Data Engineer Madrid','data engineer MADRID'])
    assert.deepEqual(pair(compact,'',[index({type:'company',name})]),[])
  for(const s of ['Teacher Madrid*','Teacher Madird','Software engineer III','Teacher Madrid contract',
    'C++ Madrid','Go Madrid','Teacher in London','no teacher Madrid','teacher or nurse Madrid',
    'Teacher Spain 25 km','Teacher 30 km Madrid','Teacher near Madrid','Teacher from Spain',
    'Teacher UK and Spain','Acme Madrid','"Teacher Madrid"','a developer Madrid','PM España sin experiencia'])
    assert.deepEqual(pair(s),[],s)
})

test('the role counter is exact only for the current edition without additional restrictions',()=>{
  const entities=JSON.stringify([['role','Data engineer']])
  const data={stamp:'abc',version:'v',records:{'':{0:100},ES:{0:63},US:{0:44},'ES:4':{0:63},'US:5':{}}}
  const files={stamp:'abc',index:{[entities]:[0,100]},frequent:['/a','/b','/c'],other:['/long-tail']}
  const entries=[{type:'city',cc:'ES',value:'4',name:'Madrid',hub:1}]
  const city={country:'ES',city:'4',entities}
  const count=(f=city,table=data,v='v')=>model.tableCount(f,table,v,files)
  assert.equal(count(),63)
  assert.equal(count({country:'ES',entities}),63)
  assert.equal(count({country:'US',city:'5',entities}),0)
  assert.equal(count({country:'US',city:'4',entities}),undefined)
  assert.equal(count({entities}),100)
  assert.equal(count(city,data,'next'),undefined)
  assert.equal(count(city,{...data,stamp:'other'}),undefined)
  for(const record of [null,[],0,{0:-1},{0:101},{0:'63'},{0:null}])
    assert.equal(count(city,{...data,records:{'ES:4':record}}),undefined)
  const path=model.countFile(city,files,entries)
  assert(files.frequent.includes(path))
  assert.equal(model.countFile(city,files),undefined)
  const homonym={country:'US',city:'5',entities}
  assert.equal(model.countFile(homonym,files,entries),undefined)
  assert.equal(model.countFile(homonym,files,[{...entries[0],cc:'US',value:'5',name:'MÁDRID'}]),path)
  assert.equal(model.countFile(city,files,[{...entries[0],hub:0}]),'/long-tail')
  for(const key of ['remote','week','radius','q','from','employer','org','since','compare','discover','scope']){
    const withExtra={...city,[key]:'1'}
    assert.equal(model.countFile(withExtra,files,entries),undefined)
    assert.equal(count(withExtra),undefined)
  }
})
// Inverse translations can improve a verified zero without turning a
// profession into a broad field or loosening a geographic requirement.
test('Spanish job titles form one OR group, preserving the rest of the selection',()=>{
  const role={type:'role',name:'Nurse'}
  const madrid={type:'city',cc:'ES',value:'3117735',name:'Madrid',radius:'50'}
  const rest=[madrid,{type:'from',cc:'ES',value:'ES'},{type:'mode',value:'remote'},
    {type:'org',name:'Acme',value:'1234'},{type:'age',value:'7'},{type:'skill',name:'English'}]
  const previous=[role,...rest]
  const {forms,next}=model.localTitles(previous)
  assert.deepEqual(forms.map(f=>f.name),['Enfermera','Enfermero'])
  assert.deepEqual(filters(next),{...filters(previous),entities:JSON.stringify([
    ['role','Enfermera'],['role','Enfermero'],['skill','English']
  ])})
  assert.deepEqual(next.slice(2),rest)
  assert.equal(previous[0].name,'Nurse')
  assert.equal(model.submission(0,[{translated:true,count:4,entries:next}]),'choose')
  assert.equal(model.submission(3,[{translated:true,count:4,entries:next}]),'literal')
  const spain=rows.find(e=>e.type==='country'&&e.cc==='ES')
  assert.equal(model.localTitles([{type:'role',name:'Electrician'},spain]).forms[0].name,'Electricista')
  assert.equal(model.spanishForms('driver').length,3)
  for(const other of [
    [],[{type:'from',cc:'ES',value:'ES'}],[{...madrid,cc:'US'}],[{...madrid,approximate:true}],
    [{type:'region',cc:'ES'}],[madrid,spain],[madrid,{type:'role',name:'Doctor'}],
    [madrid,{type:'text',name:'noche'}],[madrid,...Array(10).fill({type:'skill',name:'A'})]
  ])assert.equal(model.localTitles([role,...other]),undefined)
  for(const name of ['Teacher','Sales','Security engineer','Pharmacist','Solutions Engineer','Enfermera']){
    assert.equal(model.localTitles([madrid,{type:'role',name}]),undefined)
  }
})
