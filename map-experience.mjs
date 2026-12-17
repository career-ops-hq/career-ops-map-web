// Assemble the story and entity layers from reviewed local inputs. The release and
// preview use different packaging with the same execution order.
import {readFileSync as read,existsSync} from 'node:fs'
import {orbitDeck} from './orbit-deck.mjs'
import {tileLogo} from './orbit-icons.mjs'
import {meta,search,withPostingFacts} from './catalog.mjs'
import {entityAssets} from './entity-index.mjs'
import {titlePairs} from './filters.mjs'

export function storySources(published,{release=false}={}){
  const file=name=>read('experiments/story/'+name,'utf8')
  // The portrait list is a versioned snapshot. A visit never calls GitHub or changes
  // the contributor order.
  // Without a reviewed snapshot, link to the upstream contributors page.
  const snapshot=existsSync('experiments/story/people/index.json')?JSON.parse(file('people/index.json')):{contributors:[]}
  const people=snapshot.contributors.map(({login,contributions,file})=>({
    login,contributions,src:published.asset('contributor-'+file,read('experiments/story/people/'+file))
  }))
  const icons={}
  for(const name of ['openai','anthropic','claude-color','grok','antigravity-color','cursor','gemini-color','githubcopilot','perplexity-color']){
    icons[name]=published.asset(name+'.svg',file('agents/'+name+'.svg'))
  }
  // Supplement the default country's first ten jobs from the same snapshot.
  // Only cards with a local logo and a mapped location are useful here.
  const extra={}
  for(const [key,data] of Object.entries(published.initial)){
    const params=new URLSearchParams(key)
    if(!params.has('country')||params.has('city')||data.matches<=data.cards.length)continue
    const examples=[],seen=new Set()
    // Sample once at startup. New boards sometimes fill an entire page.
    for(let offset=data.cards.length;offset<Math.min(80,data.matches)&&examples.length<6;offset+=10){
      params.set('offset',String(offset))
      const {cards}=published.logos.decorate(withPostingFacts(search(params)),published.asset)
      for(const card of cards){
        if(!card.logo||seen.has(card.company)||!card.locations?.some(p=>p.country===params.get('country')))continue
        examples.push(card)
        seen.add(card.company)
        if(examples.length===6)break
      }
    }
    extra[key]=examples
  }
  // The original remains on each job for its detail and company links.
  const jobs=orbitDeck(published.logos)
  for(const card of jobs){
    const icon=tileLogo(published.assets.get(card.logo))
    if(icon)card.thumb=published.asset('orbit.webp',icon)
  }
  // Load the active country's geography on demand. A change of city or
  // search within it can reuse the same immutable resource.
  const areas={}
  for(const [code,area] of Object.entries(JSON.parse(read('data/geo/subdivisions.json','utf8')))){
    areas[code]=published.asset('subdivisions.json',JSON.stringify(area))
  }
  const areaFile=published.asset('subdivision-index.json',JSON.stringify(areas))
  const scripts=['flights.js','preview.js','navigation.js','comparison.js','setup.js','showcase.js','recognition.js','pulse.js','closing.js',
    'subdivisions.js','destinations.js','vicinity.js','sharing.js','orbit.js'].map(file)
  // Job titles and thumbnails change with the catalog. Keep them out of the
  // long-lived release script. A stale or missing deck must never let a card
  // id open a different job. The private comparison remains self-contained.
  const deck=release?published.asset('openings.js','const mapOpenings='+JSON.stringify({
    version:meta.version,storyExtra:extra,openingJobs:jobs
  })+';\n'+file('first-visit.js')):null
  const declarations=release?
    'const storyIcons='+JSON.stringify(icons)+',storyPeople='+JSON.stringify(people)+';\n'+
    'const {storyExtra={},openingJobs=[]}=typeof mapOpenings!=="undefined"&&mapOpenings.version===mapConfig.version?mapOpenings:{};':
    'const storyIcons='+JSON.stringify(icons)+',storyExtra='+JSON.stringify(extra)+',storyPeople='+JSON.stringify(people)+',openingJobs='+JSON.stringify(jobs)+';'
  return {
    deck,
    css:['preview.css','showcase.css','vicinity.css','orbit.css','recognition.css','pulse.css','setup.css'].map(file).join('\n'),
    js:declarations+'\nconst subdivisionIndex='+JSON.stringify(areaFile)+';\n'+scripts.join('\n;\n')
  }
}

// Only the manifest URL enters the script. The search controller chooses an
// immutable prefix file when the visitor types.
export function searchSources(published,{release=false}={}){
  const source=name=>read('experiments/entities/'+name,'utf8')
  const config=published.asset('entity-index.json',JSON.stringify(entityAssets(published,meta)))
  const index=release?'mapConfig.entityIndex':JSON.stringify(config)
  // The result explanation must understand the same title abbreviations
  // as the FTS compiler. Ship the small dictionary with the client.
  const pairs='const titlePairs='+JSON.stringify(titlePairs)+';\n'
  return {manifest:config,css:source('search.css'),js:'const entityIndex='+index+';\n'+pairs+source('model.js')+'\n;'+source('search.js')}
}

// The comparison switches live only on private previews. Release assets
// concatenate the same sources into the base JS and CSS to save round trips.
export function previewTags(published,classic){
  function tags(name,files){
    const css=published.asset(name+'.css',files.css)
    const js=published.asset(name+'.js',files.js)
    return '<link rel="stylesheet" href="'+css+'"><script defer src="'+js+'"></script>'
  }
  const boot=published.asset('first-visit.js',read('experiments/story/first-visit.js'))
  return {first:'<script defer src="'+boot+'"></script>',story:tags('story-trial',storySources(published)),
    search:classic?'':'<meta name="entity-search" content="1">'+tags('search',searchSources(published))}
}
