import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registryKeyCoordinates} from '../intake/registry-delivery.mjs'
import {registryConcern} from '../intake/registry-triage.mjs'

const key=(account,ats='synthetic',region='')=>['board',ats,region,account].join('\n')
const agency='possibleAgency',unclear='unclearAccount'
const signals=[
  'staffing','recruiter','recruiting','recrutement','agencia','outsourcing',
  'personalvermittlung','arbeitnehmerüberlassung','temporary-staff','jobboard','headhunt',
  'manpowergroup','te-k-systems','robert-half','randstad','adecco','michael-page',
  'employment-agency','seleccion','recursos-humanos','recruiting-services','jobs',
  'agency','interim','talent-partner','jobmarket','HR','temp','empleo','hiring','hire'
]
const markers=['demo','test','example','private','beta','staging','acme','internal']

test('intermediary and portal signals survive separators and changes of case',()=>{
  for(const signal of signals)for(const account of [
    signal,'north-'+signal.toUpperCase()+'-east','north_'+signal.replaceAll('-','_')+'_east'
  ])assert.equal(registryConcern(key(account)),agency,account)
})

test('localized recruitment, employment services and job boards retain their signals',()=>{
  const cases=[
    'selección','seleccio\u0301n','RecursosHumanos','agencia-de-empleo','reclutamiento',
    'Bolsa-de-Trabajo','trabajo_temporal','rr-hh',
    'NorthStaffing','northrecruitment','TalentPartners','temp-staff','head-hunters',
    'job-board','job.market','employment-services','public-jobs','job-portal','jobs-platform','jobseeker',
    'recrutement-local','recruteur','agence-intérim','intérim','emploi-public','travail-temporaire',
    'Personal-Vermittlung','Arbeitnehmer-Überlassung','arbeitnehmerueberlassung','Zeitarbeit',
    'Arbeitsvermittlung','Stellenbörse','Jobboerse','Agentur-für-Arbeit','Arbeitsmarkt','Personalberatung',
    'Manpower-Group','TEKSYSTEMS','te.k.systems','RobertHalf','michael_page'
  ]
  for(const account of cases)assert.equal(registryConcern(key(account)),agency,account)
})

test('test accounts and missing identities remain distinct from intermediaries',()=>{
  for(const marker of markers){
    for(const account of [marker,'North-'+marker.toUpperCase(),marker+'_Unit']){
      assert.equal(registryConcern(key(account)),unclear,account)
    }
  }
  for(const account of ['0','000000','00-00','---','___','...','demo23','test001','sandbox','prueba',
    'ejemplo','exemple','beispiel','unknown','placeholder','anonymous','confidential','undefined','null',
    'test-account','AcmeCorp','demoaccount','TestTenant']){
    assert.equal(registryConcern(key(account)),unclear,account)
  }
  assert.equal(registryConcern(key('demo-recruiting')),agency)
})

test('provider and region signals cannot override the account or legalize a path',()=>{
  const providers=['agency','jobs','hr','hiring','hire','temp','staffing','demo','test','example',
    'private','beta','staging','acme','internal','unknown','recruiter','recrutement','agencia','outsourcing']
  const regions=['jobs','HR','hire','staffing','demo','internal','test','acme','emplois','agency']
  const groups=[
    [null,['paper-sky','north.hr2','sapphire','thread','unit000']],
    [unclear,['internal','test01','000000','Acme','demo']],
    [agency,['hiring','north-hr','recruteur','empleo','zeitarbeit']]
  ]
  for(const ats of providers)for(const region of regions){
    for(const [result,accounts] of groups)for(const account of accounts){
      const valid=key(account,ats,region),invalid=key(account+'/jobs',ats,region)
      assert.ok(registryKeyCoordinates(valid))
      assert.equal(registryConcern(valid),result)
      assert.equal(registryKeyCoordinates(invalid),null)
      assert.equal(registryConcern(invalid),unclear)
    }
  }
})

test('casing alone neither splits nor hides a token',()=>{
  for(const token of ['hr','hire','temp','jobs',...markers]){
    const expected=markers.includes(token)?unclear:agency
    for(let bits=0;bits<2**token.length;bits++){
      const variant=Array.from(token,(c,i)=>bits&(1<<i)?c.toUpperCase():c).join('')
      assert.equal(registryConcern(key('unit-'+variant+'-west')),expected,variant)
    }
  }
})

test('short words require a token and neutral identifiers carry no decision',()=>{
  for(const account of ['HR','hr-team','unit_HR','unit.hr.west','HR-24','unit-Hire','unit-Temp']){
    assert.equal(registryConcern(key(account)),agency,account)
  }
  for(const account of ['North','Thread','chronicle','Three','shrub','Throughline','hr2','horizonHR','HRNorth',
    'Oxfordshire','Sapphire','Chiringuito','temple','tempest','attempt','template','ConTest','latest','attest','demography',
    'Betamax','privateer','company-000','00120','Río-Azul','Étoile','Bäume','北星','Talent','Partner']){
    assert.equal(registryConcern(key(account)),null,account)
  }
})

test('only the tenant or first Oracle label matters across instances, host variants and sites',()=>{
  const owners=[['north-lab',null],['regional-staffing',agency],['agency',agency],
    ['jobs',agency],['hr',agency],['demo',unclear],['0000',unclear]]
  // The registry requires ASCII site identifiers on both providers.
  const sites=[...signals,...markers,'0','Open_Roles'].map(name=>
    name[0].toUpperCase()+name.slice(1).replace('ü','ue'))
  for(const [owner,result] of owners){
    for(const site of sites){
      for(const instance of ['wd5','wd072']){
        assert.equal(registryConcern(key(owner+'/'+instance+'/'+site,'workday')),result)
      }
      for(const suffix of ['.fa.oraclecloud.com','.fa.ocs.oraclecloud2.com','.fa.hiring.ocs.oraclecloud99.com']){
        assert.equal(registryConcern(key(owner+suffix+'/'+site,'oraclecloud')),result)
      }
    }
    assert.equal(registryConcern(key(owner,'workday','Jobs')),result)
    assert.equal(registryConcern(key(owner,'oraclecloud','Test')),result)
    assert.equal(registryConcern(key(owner,'jobboard','hiring')),result)
  }
})

test('registry rejections take precedence and never echo or coerce input',()=>{
  let touched=false
  const opaque={toString(){touched=true;throw Error('private')}}
  for(const value of [undefined,null,123,Symbol(),opaque,[],false,'','hiring',
    'board\nworkday\n\n','board\nworkday\n\na/wd1/jobs\nextra','board\nagency\n\nx\ud800',
    key('agency','icims'),key('agency','rippling'),key('agency','Workday'),
    key('agency','a'.repeat(65)),key('a/b'),key('staffing%2Fjobs'),key('https://unit.example/jobs'),
    key('agency','other','../eu'),key('agency/wd5/site','workday','eu'),
    key('staffing/wd1234/site','workday'),key('unit/wd1/site/Jobs','workday'),
    key('agency.fa.oraclecloud0.com/site','oraclecloud'),key('unit.fa.oraclecloud.com/','oraclecloud'),
    key('jobs').padEnd(1025,'x')]){
    assert.equal(registryConcern(value),unclear)
  }
  assert.equal(touched,false)
  assert.equal(registryConcern(key('north').padEnd(1024,'x')),null)
  assert.equal(registryConcern(key('1'.repeat(999)+'a')),null)
})
