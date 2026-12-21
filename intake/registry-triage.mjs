import {registryKeyCoordinates} from './registry-delivery.mjs'

// Distinctive stems and phrases can run together in a registry identifier.
// Match short, ambiguous words only as separate tokens.
const intermediaryTerms=[
  'staffing','temporarystaff','tempstaff','recruit','headhunt','outsourcing','agency',
  'talentpartner','employmentservice','humanresources','executivesearch','nowhiring',
  'jobboard','jobmarket','jobportal','jobplatform','jobsearch','jobseeker','jobcenter','jobcentre','publicjobs',
  'agencia','reclutamiento','reclutador','seleccion','recursoshumanos','rrhh','empleo',
  'bolsadetrabajo','trabajotemporal','cazatalentos',
  'recrutement','recruteur','agence','interim','emploi','travailtemporaire','ressourceshumaines',
  'personalvermittlung','arbeitnehmeruberlassung','arbeitnehmerueberlassung','zeitarbeit',
  'arbeitsvermittlung','arbeitsagentur','agenturfurarbeit','agenturfuerarbeit','arbeitsmarkt',
  'personalberatung','personaldienstleist','stellenmarkt','stellenborse','stellenboerse','jobborse','jobboerse',
  'manpowergroup','teksystems','roberthalf','randstad','adecco','michaelpage'
]
const intermediaryWords=new Set(['hr','temp','hire','hiring','jobs','agencies','ett'])
const unclearWords=new Set([
  'demo','test','testing','example','private','beta','staging','acme','internal','sandbox',
  'sample','placeholder','unknown','dummy','anonymous','confidential','undefined','null',
  'prueba','pruebas','ejemplo','exemple','beispiel'
])
const sampleAccount=/^(?:demo|test|example|sample|acme)(?:account|tenant|board|company|corp|org|inc)$/

function accountWords(key,ats){
  let account=key.split('\n')[3]
  if(ats==='workday')account=account.split('/',1)[0]
  if(ats==='oraclecloud')account=account.split('.',1)[0]
  // Only separators create token boundaries. Changing case cannot create an HR token.
  return account.normalize('NFKD').replace(/\p{M}+/gu,'')
    .toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]
}

/**
 * Flag an account for private review. A null result grants no permission.
 * @param {unknown} key
 * @returns {'possibleAgency'|'unclearAccount'|null}
 */
export function registryConcern(key){
  const coords=registryKeyCoordinates(key)
  if(!coords)return 'unclearAccount'
  const words=accountWords(key,coords.ats)
  const compact=words.join('')
  if(!compact||/^0+$/.test(compact))return 'unclearAccount'
  // On a valid account keep the intermediary signal even if a test marker coexists.
  if(words.some(word=>intermediaryWords.has(word))||
     intermediaryTerms.some(term=>compact.includes(term)))return 'possibleAgency'
  for(const word of words){
    const stem=/^([a-z]+)\d*$/.exec(word)?.[1]
    if(stem&&(unclearWords.has(stem)||sampleAccount.test(stem)))return 'unclearAccount'
  }
  return null
}
