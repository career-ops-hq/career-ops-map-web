// The coordinator supplies a closed catalog and validated public profiles.
// Both handles belong to the caller, which may already have a transaction.
function batch(db,run){
  db.exec('SAVEPOINT compact_community')
  try{
    const result=run()
    db.exec('RELEASE compact_community')
    return result
  }catch(error){
    if(db.isTransaction)db.exec('ROLLBACK TO compact_community; RELEASE compact_community')
    throw error
  }
}

function unique(set,value,message){
  if(set.has(value))throw Error(message)
  set.add(value)
}

// A reviewed employer can reserve an old route even after a rename. Display
// names, on the other hand, can legitimately belong to unrelated tenants.
function reserved(brands){
  const ids=new Set(),slugs=new Set(),domains=new Set()
  for(const {id,slug,record} of brands.prepare('SELECT id,slug,record FROM main.companies').iterate()){
    ids.add(id)
    slugs.add(slug)
    let company
    try{company=JSON.parse(record)}catch{throw Error('Invalid verified company record')}
    if(!company)throw Error('Invalid verified company record')
    for(const old of company.oldSlugs??[])slugs.add(old)
    if(company.domain)domains.add(company.domain)
    for(const domain of company.domains??[])domains.add(domain)
  }
  return {ids,slugs,domains}
}

function postingLookup(catalog){
  // SQLite may choose a scan for a one-row table after ANALYZE. Check the
  // leading index column independently of the chosen plan.
  const indexed=catalog.prepare(`SELECT 1 FROM pragma_index_list('posting','main') i
    JOIN pragma_index_info(i.name,'main') k ON k.seqno=0
    WHERE i.partial=0 AND k.name='ref' COLLATE NOCASE LIMIT 1`).get()
  // A second reference is ambiguous even if only one has a matching card.
  const find=catalog.prepare(`SELECT p.ref,c.rowid AS card,c.company,c.title,c.url
    FROM main.posting p LEFT JOIN main.card c ON c.rowid=p.rowid WHERE p.ref=? LIMIT 2`)
  if(!indexed||find.columns()[0].type?.toUpperCase()!=='BLOB')
    throw Error('Expected an indexed binary posting reference')
  find.setReadBigInts(true)
  return find
}

const text=value=>typeof value==='string'&&value.trim().length>0

function assign(brands,catalog,groups){
  // A filtered view could hide another owner from a uniqueness check.
  for(const [db,table] of [[brands,'logos'],[brands,'companies'],[catalog,'posting'],[catalog,'card']]){
    if(db.prepare(`PRAGMA main.table_list(${table})`).get()?.type!=='table')
      throw Error('Missing community index table')
  }
  const find=postingLookup(catalog)
  const {ids,slugs,domains}=reserved(brands)
  const refs=new Set(),cards=new Set(),urls=new Set()
  brands.exec('CREATE TABLE main.community(id TEXT PRIMARY KEY, slug TEXT UNIQUE, record TEXT NOT NULL)')
  const insert=brands.prepare('INSERT INTO main.community(id,slug,record) VALUES(?,?,?)')
  const logo=brands.prepare('SELECT domain,label,identity FROM main.logos WHERE card=? LIMIT 2')
  const update=brands.prepare(`UPDATE main.logos SET domain=?,identity=?
    WHERE card=? AND identity IS NULL AND label=?`)
  const count=brands.prepare('SELECT count(*) AS n FROM main.logos WHERE identity=?')
  // SQLite also returns the last inserted rowid on UPDATE. Keep all row
  // numbers exact even when the caller supplied a sparse 64-bit catalog.
  insert.setReadBigInts(true)
  update.setReadBigInts(true)
  for(const {profile,postings} of groups){
    const {id,name,slug,brandKey}=profile
    if(!text(id)||!/^[a-f0-9]{20}$/.test(id)||!text(brandKey)||!/^board:[a-f0-9]{64}$/.test(brandKey)||
       brandKey.slice(6,26)!==id||!text(name)||!text(slug)||!Array.isArray(postings)||!postings.length)
      throw Error('Invalid community group')
    unique(ids,id,'Community identity collision')
    unique(slugs,slug,'Community slug collision')
    if(insert.run(id,slug,JSON.stringify(profile)).changes!==1n)throw Error('Missing community profile')
    for(const posting of postings){
      if(!text(posting.id)||!/^jc_[a-f0-9]{24}$/.test(posting.id)||!text(posting.title)||!text(posting.url))
        throw Error('Invalid community posting')
      unique(refs,posting.id,'Duplicate posting ID')
      const ref=Buffer.from(posting.id.slice(3),'hex')
      const [row,duplicate]=find.all(ref)
      if(!row||duplicate||!ref.equals(row.ref)||typeof row.card!=='bigint'||row.card<1n||row.company!==name||
         row.url!==posting.url||row.title!==posting.title)throw Error('Community posting mismatch')
      unique(cards,row.card,'Duplicate community card')
      unique(urls,row.url,'Duplicate community URL')
      const [current,other]=logo.all(row.card)
      if(!current)throw Error('Missing logos row for community posting')
      if(other||current.label!==name)throw Error('Community logo mismatch')
      if(current.identity!==null||domains.has(current.domain))throw Error('Verified brand collision')
      if(update.run(brandKey,id,row.card,name).changes!==1n)throw Error('Community assignment failed')
    }
    // Include pre-existing owners outside the selected cards in this check.
    if(Number(count.get(id).n)!==postings.length)throw Error('Community identity count mismatch')
  }
  // Every URL already has one distinct matching row. Check for additional
  // owners outside the batch in one query, using the catalog's by_url index.
  const total=catalog.prepare('SELECT count(*) AS n FROM main.card WHERE url COLLATE BINARY IN (SELECT value FROM json_each(?))')
  if(Number(total.get(JSON.stringify([...urls])).n)!==urls.size)throw Error('Catalog URL collision')
  return {companies:groups.length,postings:cards.size}
}

export function indexCommunity(brands,catalog,groups){
  if(!Array.isArray(groups)||brands===catalog)throw Error('Invalid community index input')
  return batch(brands,()=>batch(catalog,()=>assign(brands,catalog,groups)))
}
