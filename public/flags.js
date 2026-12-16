// One local sheet shared by the UI and the server-rendered social cards.
// The first ISO letter selects a row, the second a column.
const flagSheet=typeof Image==='function'?new Image():flagSprite
function warmFlags(){
  if(typeof Image==='function'&&!flagSheet.src)flagSheet.src='/flags.png'
}
// The opening shows job cards, without country labels. Give the first
// gesture a head start on fetching flags. Deep links need them immediately.
if(typeof document!=='undefined'&&document.body?.classList.contains('firstVisit')){
  window.addEventListener('scroll',warmFlags,{once:true,passive:true})
}else warmFlags()
function hasFlag(code){return code!=='XX'&&/^[A-Z]{2}$/.test(code)}
function flagCell(code){return [code.charCodeAt(1)-65,code.charCodeAt(0)-65]}
// Use a decorative sprite next to a text name. An unknown market stays readable even
// when its flag has no sprite cell.
function flagLabel(el,code,text){
  el.textContent=text
  if(hasFlag(code)){
    const [x,y]=flagCell(code)
    const icon=document.createElement('bdi')
    icon.className='countryFlag'
    icon.setAttribute('aria-hidden','true')
    icon.style.backgroundPosition=x*4+'% '+y*4+'%'
    el.prepend(icon)
  }
  return el
}
// Native options and text inputs can only display plain text.
function flagText(code,text){
  if(!hasFlag(code))return text
  const [x,y]=flagCell(code)
  return String.fromCodePoint(0x1f1e6+y,0x1f1e6+x)+' '+text
}
// Canvas positions use the visual center of the flag. Keep the image on the same
// baseline as the country next to it.
function drawFlag(ctx,code,x,mid,width){
  if(!hasFlag(code))return
  if(!flagSheet.width){
    // Invisible cached country labels can be painted on frame zero.
    if(typeof document==='undefined'||!document.body?.classList.contains('opening'))warmFlags()
    return
  }
  const [col,row]=flagCell(code)
  const h=width*.75,y=mid-h/2
  ctx.save()
  ctx.beginPath();ctx.roundRect(x,y,width,h,2);ctx.clip()
  ctx.drawImage(flagSheet,col*48,row*36,48,36,x,y,width,h)
  ctx.strokeStyle='#ffffff38';ctx.lineWidth=1;ctx.stroke()
  ctx.restore()
}
