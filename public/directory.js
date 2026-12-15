// The directory remains a list of crawlable links even with scripts disabled.
{
  const form=document.querySelector('#directoryFilters')
  const rows=[...document.querySelectorAll('#employers a')]
  const count=document.querySelector('#directoryCount')
  const fold=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  const names=rows.map(row=>fold(row.querySelector('span').textContent))
  // Filter the existing server-rendered rows locally. Keep their canonical links
  // available when the visitor clears the query.
  function update(){
    const term=fold(form.elements.company.value)
    const remote=form.elements.remote.checked
    let visible=0
    rows.forEach((row,i)=>{
      row.hidden=!names[i].includes(term)||remote&&!Number(row.dataset.remote)
      if(!row.hidden)visible++
    })
    // This is the editorial directory, only a subset of searchable employers.
    const total=rows.length.toLocaleString('en-US')
    count.textContent=!visible?'No profiles match. Clear the filters or search all job boards.':
      visible===rows.length?total+' featured company profiles':
      visible.toLocaleString('en-US')+' of '+total+' featured company profiles'
  }
  form.oninput=update
  form.onsubmit=e=>{e.preventDefault();document.querySelector('#employers a:not([hidden])')?.focus()}
  form.onreset=()=>{setTimeout(update);form.elements.company.focus()}
  form.hidden=false
  update()
}
