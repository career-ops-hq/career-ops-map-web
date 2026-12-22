// Both website discovery and ATS metadata use the product token actually
// sent in their request (RFC 9309 §2.2.1). Handle all matching groups and
// conservatively honour each applicable Disallow. Never run a site's regex.
const MAX_URL = 2048;
export function allowed(robots, path) {
  let budget = 8192;
  for (const line of robots.split(/\r\n|\r|\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*disallow\s*:\s*(\S+)/i);
    if (!m) continue;
    let pattern = m[1];
    budget -= pattern.length + 1;
    if (pattern.length > MAX_URL || budget < 0) return false;
    const end = pattern.endsWith('$');
    if (end) pattern = pattern.slice(0, -1);
    const parts = pattern.split('*');
    if (!path.startsWith(parts[0])) continue;
    let pos = parts[0].length, matched = true;
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      const at = path.indexOf(part, pos);
      if (at < 0) { matched = false; break; }
      pos = at + part.length;
    }
    if (matched && (!end || pattern.endsWith('*') || (parts.length === 1 ? pos === path.length : path.endsWith(parts.at(-1)) && path.length >= pos))) return false;
  }
  return true;
}

export function readerDelay(text,path,product){
  const generic=[],specific=[],unscoped=[]
  let agents=[],started=false
  for(const raw of text.split(/\r\n|\r|\n/)){
    const line=raw.split('#')[0].trim()
    const field=line.match(/^([a-z-]+)\s*:\s*(.*?)\s*$/i)
    if(!field)continue
    const name=field[1].toLowerCase(),value=field[2].toLowerCase()
    if(name==='user-agent'){
      if(started)agents=[]
      if(value)agents.push(value)
      started=false
      continue
    }
    if(!['disallow','allow','crawl-delay','content-signal'].includes(name))continue
    started=true
    const group=!agents.length?unscoped:agents.includes(product)?specific:
      agents.includes('*')?generic:null
    group?.push(line)
  }
  const rules=[...unscoped,...(specific.length?specific:generic)].join('\n')
  if(!allowed(rules,path)||/^content-signal\s*:.*\bsearch\s*=\s*no\b/im.test(rules))return null
  let delay=0
  for(const rule of rules.split('\n')){
    const field=rule.match(/^crawl-delay\s*:\s*(.*)$/i)
    if(!field)continue
    if(!/^\d+(?:\.\d+)?$/.test(field[1]))return null
    delay=Math.max(delay,Math.ceil(Number(field[1])*1000))
  }
  // Decline rather than exceed the queue lease on a slow host.
  return delay<=5000?delay:null
}
