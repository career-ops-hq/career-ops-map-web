// The directory remains a list of crawlable links even with scripts disabled.
{
  const form=document.querySelector('#directoryFilters')
  const rows=[...document.querySelectorAll('#employers a')]
  const count=document.querySelector('#directoryCount')
  const suggest=document.querySelector('#directorySuggest')
  const fold=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  const names=rows.map(row=>fold(row.querySelector('span').textContent))
  // Filter the existing server-rendered rows locally. Keep their canonical links
  // available when the visitor clears the query.
  function update(){
    const term=fold(form.elements.company.value)
    const remote=form.elements.remote.checked
    let visible=0,byName=0
    rows.forEach((row,i)=>{
      const matches=names[i].includes(term)
      if(matches)byName++
      row.hidden=!matches||remote&&!Number(row.dataset.remote)
      if(!row.hidden)visible++
    })
    // This is the editorial directory, only a subset of searchable employers.
    const total=rows.length.toLocaleString('en-US')
    // A remote filter can hide a known company. Never ask for its URL
    // in that case, or send any typed search string to the intake form.
    suggest.hidden=term.length<2||byName>0
    count.textContent=!visible&&byName?'No remote jobs for these profiles. Clear the remote filter.':
      !visible?'No featured profile matches. The full map may still have jobs there.':
      visible===rows.length?total+' featured company profiles':
      visible.toLocaleString('en-US')+' of '+total+' featured company profiles'
  }
  form.oninput=update
  form.onsubmit=e=>{e.preventDefault();document.querySelector('#employers a:not([hidden])')?.focus()}
  form.onreset=()=>{setTimeout(update);form.elements.company.focus()}
  form.hidden=false
  update()
}
