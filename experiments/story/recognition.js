'use strict'
// Build the contributor row from the local release snapshot. Keep the profile links
// available to keyboard and screen-reader users.
function recognition(){
  const repo='https://github.com/career-ops-hq/career-ops'
  const all=repo+'#builders'
  const nav=$('#coreRepo'),count='900+'
  // The server shares a single compact figure between both placements.
  // The release template supplies the offline value for an unconnected demo.
  const stars=mapConfig.starLabel||nav.dataset.stars
  // Reserve the image box before loading and fall back to an initial. The link still
  // carries the GitHub identity when a portrait is unavailable.
  function portrait({login,contributions,src},details=false){
    const link=external('','https://github.com/'+login,details?'personLink':'portrait')
    const avatar=node('img','')
    avatar.width=avatar.height=36
    avatar.alt=''
    avatar.loading='lazy'
    avatar.decoding='async'
    avatar.onerror=()=>avatar.replaceWith(node('span',login[0].toUpperCase(),'initial'))
    avatar.src=src
    const name='@'+login,commits=fmt(contributions)+' commits'
    link.setAttribute('aria-label',name+' · '+commits+' · Open GitHub profile')
    link.append(avatar)
    if(details){
      const label=node('span',name)
      label.append(node('small',commits))
      link.append(label)
    }else link.dataset.name=name
    return link
  }
  // Only the expanded panel needs all portraits. Its link leads to the full
  // contributor list beyond the sampled profiles.
  function meet(){
    panel('Meet the contributors')
    const grid=node('div','','peopleGrid')
    for(const person of storyPeople)grid.append(portrait(person,true))
    contents.append(node('p','Meet some of the people behind career-ops.'),
      external('See the full contributor wall ↗',all),grid,
      external('Project founder · @santifer ↗','https://github.com/santifer'))
  }
  const builders=node('div','','builders')
  for(const person of storyPeople.slice(0,6))builders.append(portrait(person))
  const more=storyPeople.length?action(count+' contributors →',meet,'meetPeople')
    :external('Meet the contributors ↗',all,'meetPeople')
  if(storyPeople.length)more.setAttribute('aria-haspopup','dialog')
  builders.append(more)
  $('#boardCount').before(builders)

  const links=node('div','','closingLinks')
  // Use the same vector star in the header and the credits. A typographic
  // star may fall back to an emoji or sit below the counter's baseline.
  const star='M12 2l3 6.4 7 1-5 5 .9 7-5.9-3.3-6 3.3 1-7-5-5 7-1z'
  function symbol(path){
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
    icon.setAttribute('viewBox','0 0 24 24')
    icon.setAttribute('aria-hidden','true')
    const line=document.createElementNS(icon.namespaceURI,'path')
    line.setAttribute('d',path)
    icon.append(line)
    return icon
  }
  function stat(url,value,label,path,cls){
    const link=external('',url,cls||'statLink')
    const icon=symbol(path)
    const number=node('strong',value)
    number.prepend(icon)
    link.append(number,' '+label)
    links.append(link)
    return number
  }
  const closingStars=stat(repo,stars,'GitHub stars',star)
  stat(all,count,'contributors','M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 3a4 4 0 0 1 0 8m2 3a5 5 0 0 1 4 5v2')
  stat('https://discord.gg/8pRpHETxa4','5k+','on Discord','M21 11.5a9 9 0 0 1-13 8L3 21l1.5-5a9 9 0 1 1 16.5-4.5ZM8 12h.2m3.8 0h.2m3.8 0h.2','communityLink')
  const tally=node('span',stars,'repoStars')
  tally.prepend(symbol(star))
  nav.append(tally)
  mapConfig.updateStars=value=>{
    nav.dataset.stars=value
    nav.setAttribute('aria-label','career-ops on GitHub · '+value+' stars')
    // Keep the vector icons and focus intact if the cold response arrived
    // before the shared website statistic was ready.
    tally.lastChild.textContent=closingStars.lastChild.textContent=value
  }
  mapConfig.updateStars(stars)
  return links
}
