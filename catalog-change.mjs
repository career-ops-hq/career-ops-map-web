// Compare two trusted, closed local directories. A missing id describes
// the two snapshots only, without inferring why it stopped appearing.
import {cardRows,publication,sourceKey,sourceRows} from './catalog-source.mjs'

const failure='Catalog comparison failed'
const check=ok=>{if(!ok)throw Error(failure)}
const count=n=>Number.isSafeInteger(n)&&n>=0
const counters=()=>({
  oldBoards:0,boards:0,absent:0,appeared:0,previous:0,now:0,common:0,added:0,lost:0,
  leftWithSource:0,addedWithSource:0,withdrawn:0,returned:0,disappeared:0,newIds:0
})

function open(dir,systems){
  check(typeof dir==='string'&&dir.length>0)
  const {hash,index,boards}=publication(dir)
  const {listed,not_listed,cards}=index.totals
  check(count(listed)&&count(not_listed)&&(cards===undefined||cards===listed+not_listed))
  // The shared directory retains only active counts. Read the source
  // metadata for optional per-board withdrawal counts and the ATS label.
  for(const part of index.source_files)for(const source of sourceRows(dir,part)){
    const key=sourceKey(source),{ats,board,region,kind,listed,not_listed}=source
    check(typeof ats==='string'&&/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(ats)&&
      typeof board==='string'&&board.trim()&&(region==null||typeof region==='string')&&
      boards.get(key)===listed&&count(listed)&&(not_listed===undefined||count(not_listed))&&
      (source.other_states===undefined||source.other_states===0))
    if(!systems.has(ats))systems.set(ats,{provider:ats,...counters()})
    boards.set(key,{row:systems.get(ats),kind,listed,not_listed})
  }
  return {dir,hash,boards,shards:index.shards,remaining:{listed,not_listed}}
}

function readShard(cut,part){
  const cards=new Map()
  for(const {id,listing,source} of cardRows(cut.dir,part)){
    // Pin each id to its only possible pair, including inactive ids.
    check(typeof id==='string'&&/^jc_[a-f0-9]{24}$/.test(id)&&
      id.slice(3,5)===part.prefix&&!cards.has(id))
    const key=sourceKey(source),board=cut.boards.get(key),state=listing.state
    check(board&&(board.kind==null||source.kind==null||board.kind===source.kind))
    check(--cut.remaining[state]>=0)
    if(board[state]!==undefined)check(--board[state]>=0)
    cards.set(id,{key,active:state==='listed',posting:source.posting_id})
  }
  return cards
}

function comparePair(before,after,i){
  const old=readShard(before,before.shards[i]),current=readShard(after,after.shards[i])
  for(const [id,card] of old){
    const next=current.get(id),row=before.boards.get(card.key).row
    if(next)check(next.key===card.key&&next.posting===card.posting)
    if(card.active){
      if(next?.active)row.common++
      else if(next)row.withdrawn++
      else row.disappeared++
    }else if(next?.active)row.returned++
  }
  for(const [id,card] of current){
    if(card.active&&!old.has(id))after.boards.get(card.key).row.newIds++
  }
}

function compare(beforeDir,afterDir){
  const systems=new Map()
  const before=open(beforeDir,systems),after=open(afterDir,systems)
  // A board can appear or disappear with no active cards. A shared id
  // must retain its source, so every active card on an absent board left.
  for(const [key,{row,listed,kind}] of before.boards){
    row.oldBoards++
    row.previous+=listed
    const next=after.boards.get(key)
    if(!next){
      row.absent++
      row.leftWithSource+=listed
    }else check(kind==null||next.kind==null||kind===next.kind)
  }
  for(const [key,{row,listed}] of after.boards){
    row.boards++
    row.now+=listed
    if(!before.boards.has(key)){
      row.appeared++
      row.addedWithSource+=listed
    }
  }
  for(let i=0;i<before.shards.length;i++)comparePair(before,after,i)
  for(const cut of [before,after]){
    check(cut.remaining.listed===0&&cut.remaining.not_listed===0)
    for(const board of cut.boards.values())check(board.listed===0&&(board.not_listed??0)===0)
  }
  const totals=counters(),bySystem=[...systems.keys()].sort().map(key=>systems.get(key))
  for(const row of bySystem){
    row.added=row.returned+row.newIds
    row.lost=row.withdrawn+row.disappeared
    check(row.common+row.lost===row.previous&&row.common+row.added===row.now)
    for(const name of Object.keys(totals))totals[name]+=row[name]
  }
  return {from:before.hash,to:after.hash,totals,bySystem}
}

export function compareCatalogs(beforeDir,afterDir){
  // Filesystem, JSON and publication errors can contain private values.
  try{return compare(beforeDir,afterDir)}catch{throw Error(failure)}
}

if(import.meta.main){
  try{
    check(process.argv.length===4)
    console.log(JSON.stringify(compareCatalogs(process.argv[2],process.argv[3])))
  }catch{
    console.error(failure)
    process.exitCode=1
  }
}
