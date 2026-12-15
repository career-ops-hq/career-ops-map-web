// Both controls share one player and one user preference. A click authorizes loading
// the audio. The animated map itself never starts playback.
;(()=>{
  const hero=document.getElementById('sound')
  const compact=hero.cloneNode(true)
  compact.id='soundMini'
  document.querySelector('.exploreActions').prepend(compact)
  const buttons=[hero,compact]
  // Keep the shared controls in the DOM for layout changes. A source build
  // without media must never issue failed requests or offer a dead switch.
  if(typeof mapConfig!=='undefined'&&mapConfig.sound===false){
    for(const button of buttons)button.hidden=true
    return
  }
  const es=document.documentElement.lang.split('-')[0]==='es'
  const text=es?{off:'Sonido apagado',on:'Sonido encendido',loading:'Cargando…',label:'Sonido ambiente'}
    :{off:'Sound off',on:'Sound on',loading:'Loading…',label:'Ambient sound'}
  const tracks=['/audio/map-ambient-loop.webm','/audio/map-ambient-loop.m4a']
  const volume=.35
  let wanted=false,revision=0,player,stopTimer

  function show(state){
    for(const button of buttons){
      button.dataset.state=state
      button.setAttribute('aria-label',text.label)
      button.setAttribute('aria-pressed',String(state==='on'))
      button.setAttribute('aria-busy',String(state==='loading'))
      button.querySelector('span').textContent=text[state]
    }
  }
  show('off')
  const cue=setTimeout(()=>{
    if(!document.hidden&&!matchMedia('(prefers-reduced-motion: reduce)').matches)
      (hero.offsetWidth?hero:compact).classList.add('cue')
  },3000)

  // Let the browser request only the ranges it needs. Decoding the complete
  // 185s stereo track in JS held roughly 68 MiB of PCM before the first note.
  // Route the stream through the same gain curve, including on iOS where the
  // media element's own volume can be read-only.
  function mediaPlayer(){
    const audio=new Audio()
    audio.preload='none'
    audio.loop=true
    const opus=audio.canPlayType('audio/webm; codecs="opus"')
    const paths=opus?tracks:[tracks[1],tracks[0]]
    let frame=0,context,gain,source,disposed=false
    const Context=window.AudioContext||window.webkitAudioContext
    if(Context){
      try{
        context=new Context()
        gain=context.createGain()
        gain.gain.value=0
        gain.connect(context.destination)
        source=context.createMediaElementSource(audio)
        source.connect(gain)
      }catch(error){
        context?.close().catch(()=>{})
        if(source)throw error
        context=gain=undefined
      }
    }
    if(!context){
      audio.volume=0
      if(audio.volume!==0)throw Error('Volume unavailable')
    }
    async function play(){
      if(audio.src&&!audio.error)return audio.play()
      for(const path of paths){
        if(disposed)return
        audio.src=path
        try{await audio.play();return}
        catch(error){
          if(disposed||error.name==='AbortError'||error.name==='NotAllowedError')throw error
        }
      }
      throw Error('Audio unavailable')
    }
    return {
      // Both calls must start within the tap, before any async boundary.
      start(){return Promise.all([context?.resume(),play()])},
      fade(to,seconds){
        if(context){
          const at=context.currentTime,p=gain.gain
          const current=Math.min(volume,Math.max(0,p.value))
          p.cancelScheduledValues(at)
          p.setValueAtTime(current,at)
          p.linearRampToValueAtTime(to,at+seconds)
          return
        }
        cancelAnimationFrame(frame)
        const start=performance.now(),from=audio.volume
        function step(){
          const t=Math.min(1,(performance.now()-start)/(seconds*1000))
          audio.volume=Math.min(volume,Math.max(0,from+(to-from)*t))
          if(t<1)frame=requestAnimationFrame(step)
        }
        step()
      },
      stop(){
        cancelAnimationFrame(frame)
        audio.pause()
        if(context)return context.suspend()
        audio.volume=0
      },
      dispose(){
        disposed=true
        cancelAnimationFrame(frame)
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
        source?.disconnect()
        gain?.disconnect()
        context?.close().catch(()=>{})
      }
    }
  }

  // A new intent supersedes earlier asynchronous work. Compare the revision after
  // loading so a slow stream cannot undo a later mute.
  async function enable(){
    const id=++revision
    clearTimeout(stopTimer)
    show('loading')
    try{
      player??=mediaPlayer()
      await player.start()
      if(id!==revision||!wanted||document.hidden)return
      player.fade(volume,1.5)
      show('on')
    }catch{
      if(id!==revision)return
      wanted=false
      player?.dispose();player=null
      show('off')
    }
  }
  // Cancel a pending start before stopping. A delayed cleanup from the previous
  // click must never shut down the next player.
  function silence(immediate=false){
    const loading=hero.dataset.state==='loading'
    const id=++revision
    clearTimeout(stopTimer)
    show('off')
    if(!player)return
    if(immediate||loading){
      player.dispose();player=null
      return
    }
    player.fade(0,.4)
    stopTimer=setTimeout(async()=>{
      if(id!==revision||!player)return
      try{await player.stop()}catch{
        if(id===revision){player.dispose();player=null}
      }
    },410)
  }
  for(const button of buttons){
    button.addEventListener('click',()=>{
      clearTimeout(cue)
      buttons.forEach(el=>el.classList.remove('cue'))
      wanted=!wanted
      if(wanted)enable()
      else silence()
    })
  }
  document.addEventListener('visibilitychange',()=>{
    if(!wanted)return
    if(document.hidden)silence()
    else enable()
  })
  window.addEventListener('pagehide',()=>{
    wanted=false
    silence(true)
  })
})()
