import {mapProjection} from '../map-projection.mjs'
import {planReconciliation} from '../reconcile.mjs'
import {compareReceiptPlaces} from '../receipt-places.mjs'
import {resolveReceiptCompany} from '../receipt-company.mjs'
import {replicaProof} from '../replica-proof.mjs'
import {validProof} from './worker.mjs'

// The caller verifies the entire append-only history before selecting a
// reading. A later append can hide a replacement from the tip manifest.
export async function proveAbsorption(options){
  try{
    const {before,after,reading,sourceKey,readers,signal}=options
    signal?.throwIfAborted()
    const {key,url,profile,cards}=reading
    const {id,built,version}=after,primary=after.primary??after
    const intake=before.supplement.manifest.intake
    if(!before.primary||intake.replaces!==undefined||before.manifest.intake.replaces!==undefined||
       primary.manifest.intake||!!after.primary!==!!after.supplement||
       primary.id===before.primary.id||!(Date.parse(primary.built)>Date.parse(before.primary.built))||
       !Array.isArray(cards)||!cards.length||cards.length>500)return null

    // Handoff can reorder cards by reference and omit the domain. Keep the
    // sealed owner binding even when the caller has only the public fields.
    const sameBoard=s=>s.key===key||s.url===url
    const [source,duplicate]=intake.sources.filter(sameBoard)
    const refs=cards.map(card=>card.id)
    if(!source||duplicate||source.key!==key||source.url!==url||source.name!==profile.name||
       source.n!==cards.length||!refs.includes(source.ref)||
       profile.domain!==undefined&&profile.domain!==source.domain||
       reading.linked!==undefined&&reading.linked!==source.linked||
       after.supplement?.manifest.intake.sources.some(sameBoard))return null
    const receipt={board:url,domain:source.domain,refs}
    if(mapProjection({catalog:before.supplement.catalog,cards,signal}).same!==source.n||
       !resolveReceiptCompany({edition:before,...receipt}))return null

    // Only the closed layer can absorb a board. Check both layers for
    // duplicate references and use the served edition for the public proof.
    const row={...reading,profile:{...profile,domain:source.domain}}
    const plan=planReconciliation({primary,readings:[row],sourceKey})
    signal?.throwIfAborted()
    if(plan.conflicts.length||plan.carry.length||plan.absorbed.length!==1||plan.absorbed[0]!==row)return null
    const places=compareReceiptPlaces({before,after,refs})
    if(places.blockers.length)return null
    // A reviewed group can include additional boards, but it must still
    // cover all postings from this reading.
    const company=resolveReceiptCompany({edition:after,...receipt})
    if(!company||company.matches<source.n)return null
    const proof=await replicaProof({company,readers,signal})
    signal?.throwIfAborted()
    if(after.id!==id||after.built!==built||after.version!==version||
       !validProof(proof)||proof.version!==company.version)return null
    return {proof,places}
  }catch{return null}
}
