'use strict'
// One catalog powers the eight satellites and the setup picker. The small
// logos are local, lazy and optional in the standalone map. Selecting a
// client should never call it or include the visitor's search in a URL.
const mapAgents={
  claude:{
    name:'Claude Code',logo:'claude-color',moon:'Anthropic · Claude',orbit:'anthropic',
    command:'claude mcp add --transport http career-ops-map',
    check:'Open Claude Code and type /mcp to check the connection.'
  },
  codex:{
    name:'Codex',logo:'openai',moon:'OpenAI · Codex',
    command:'codex mcp add career-ops-map --url',
    check:'Run codex mcp list to check that career-ops-map is listed.'
  },
  cursor:{
    name:'Cursor',logo:'cursor',field:'url',
    how:'Use this for a new .cursor/mcp.json file. If it exists, merge only the career-ops-map entry.',
    check:'Enable career-ops-map in Cursor’s MCP settings.'
  },
  agy:{
    name:'Antigravity',logo:'antigravity-color',moon:'Google Antigravity',field:'serverUrl',
    how:'Use this for a new mcp_config.json file. If it exists, merge only the career-ops-map entry.',
    check:'Refresh the server list in Antigravity.'
  },
  gemini:{
    name:'Gemini CLI',logo:'gemini-color',moon:'Gemini',
    command:'gemini mcp add --transport http career-ops-map',
    check:'Open Gemini CLI and type /mcp to check the connection.'
  },
  copilot:{
    name:'GitHub Copilot',label:'Copilot',logo:'githubcopilot',
    how:'In VS Code, run MCP: Add Server in the Command Palette. Select HTTP and paste the URL.',
    check:'Name it career-ops-map. Start the server and open Copilot Chat in Agent mode.'
  },
  grok:{
    name:'Grok',logo:'grok',command:'grok mcp add --transport http career-ops-map',
    how:'Run this command in your terminal for the Grok CLI.',
    check:'Run grok mcp list to check that career-ops-map is listed.'
  },
  perplexity:{
    name:'Perplexity',logo:'perplexity-color',
    how:'In Perplexity, open Settings → Connectors. Add a custom remote connector and paste the URL.',
    check:'Choose open authentication. Enable the connector for your chat if your plan supports it.'
  },
  other:{
    name:'Other agents',label:'Other',
    how:'Find the MCP settings in your agent. Add a remote server using Streamable HTTP and paste the URL.',
    check:'Name it career-ops-map and check the connection in your agent.'
  }
}

function agentPanel(initial){
  const endpoint='https://mcp.career-ops.org/mcp'
  const first=Object.hasOwn(mapAgents,initial)?initial:'claude'
  const assets=typeof storyIcons==='undefined'?{}:storyIcons
  panel('Connect your AI agent')
  dialog.classList.add('agentPanel')
  const heading=$('#panelTitle'),mark=node('img','')
  mark.width=mark.height=36
  mark.alt=''
  heading.classList.add('agentTitle')

  // Take the same snapshot for every client, including changes made on
  // the map. Only a deliberate press on Copy puts it on the clipboard.
  const local=!selected()&&storyModel&&currentChapter>=2?storyModel.ctx:null
  const example=!local&&!selected()&&!storyModel?.custom
  let search=node('span','')

  function graphic(id){
    const ns='http://www.w3.org/2000/svg'
    const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use')
    svg.setAttribute('aria-hidden','true')
    use.setAttribute('href','#'+id)
    svg.append(use)
    return svg
  }
  function clip(label,value,event){
    const button=action('',async()=>{
      if(!await copy(value,{quiet:true}))return
      if(event)metric(event)
      caption.textContent='Copied ✓'
      button.classList.add('done')
    },'copy agentClip')
    const caption=node('span',label)
    caption.prepend(graphic('copy'))
    button.setAttribute('aria-label',label)
    caption.setAttribute('role','status')
    button.append(node('code',value),caption)
    return button
  }
  function step(n,label){
    const el=node('h3',label)
    el.prepend(node('span',n))
    return el
  }
  const choose=node('section','','agentLeft'),work=node('section','','agentRight')
  const promptTitle=node('h3','Your search, ')
  promptTitle.append(node('i','in your agent.'))
  const choices=node('div','','agentChoices')
  choices.setAttribute('role','group')
  choices.setAttribute('aria-label','Choose your agent')
  const instructions=node('div','','agentSetup')
  const privacy=node('details','','agentPrivacy')
  privacy.append(node('summary','What gets shared?'),
    node('p','Your AI provider sees the conversation. When your agent runs a search, the MCP server receives search filters and the network address of the connection. Leave personal information out of searches. Results can change as the catalog updates.'))
  const clientHint=node('p','The map’s MCP server needs no account or API key. Search is built into career-ops 2.0.','agentHint')
  choose.append(promptTitle,choices,clientHint)
  work.append(instructions,step('2',example?'Try a search':'Try your search'),node('p','Paste this into a chat with your connected agent.'),
    search,privacy)
  contents.append(choose,work)
  // The explorer briefly keeps the previous results while a request is
  // pending. Configuration is independent of the search and always works.
  // Never copy the previous filters in that interval.
  if(selected()){
    const explorer=$('#explorer')
    const watch=new MutationObserver(()=>{
      if(!dialog.open||!work.isConnected)return watch.disconnect()
      updatePrompt()
    })
    watch.observe(explorer,{attributes:true,attributeFilter:['aria-busy']})
    watch.observe(dialog,{attributes:true,attributeFilter:['open']})
    watch.observe(contents,{childList:true})
  }
  updatePrompt()
  function updatePrompt(){
    const busy=selected()&&$('#explorer').hasAttribute('aria-busy')
    const query=example?'find five remote data scientist jobs':currentSearch(local).replace(/^./,s=>s.toLowerCase())
    const prompt='Use the career-ops Map to '+query+'. Include each company, location and original posting link.'
    const next=clip('Copy search',busy?'Loading your search…':prompt)
    next.disabled=busy
    search.replaceWith(next)
    search=next
  }

  function select(key,generic=false){
    const target=mapAgents[key]
    const label=generic?'Connect your AI agent':key==='other'?'Connect another agent':'Connect '+target.name
    mark.src=generic?'/career-ops.svg':assets[target.logo]||'/career-ops.svg'
    heading.replaceChildren(mark,node('span',label))
    for(const button of choices.children)button.setAttribute('aria-pressed',String(button.dataset.client===key))
    const {command,field,how,check}=target
    // Generate a complete JSON document for first-time setup. Never
    // read, modify or embed a visitor's existing client configuration.
    const value=command?command+' '+endpoint:field?
      JSON.stringify({mcpServers:{'career-ops-map':{[field]:endpoint}}},null,2):endpoint
    const copyLabel=command?'Copy command':field?'Copy JSON':'Copy URL'
    instructions.replaceChildren(step('1','Connect once'),node('p',how||'Run this command in your terminal.'),
      clip(copyLabel,value,'mcp_config_copied'),node('p',check,'agentCheck'))
    if(key==='codex'){
      const manual=node('details','','agentManual')
      manual.append(node('summary','Use config.toml instead'),node('p','Add this section to ~/.codex/config.toml.'),
        clip('Copy configuration','[mcp_servers.career-ops-map]\nurl = "'+endpoint+'"','mcp_config_copied'))
      instructions.append(manual)
    }
  }
  for(const [key,client] of Object.entries(mapAgents)){
    const button=action(client.label||client.name,()=>select(key),'agentChoice')
    button.dataset.client=key
    button.setAttribute('aria-label',client.name)
    if(assets[client.logo]){
      const img=node('img','')
      img.width=img.height=24
      img.alt=''
      img.src=assets[client.logo]
      button.prepend(img)
    }else button.prepend(graphic(key==='other'?'link':'globe'))
    choices.append(button)
  }
  select(first,!initial)
}
for(const button of document.querySelectorAll('[data-agent]'))button.onclick=()=>agentPanel()
