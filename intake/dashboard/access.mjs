// Optional owner-only transport for a dashboard hosted on a private Studio.
// Bind directly to the owner's Tailscale IPv4. Never infer identity from a
// forwarded header, a browser cookie, public DNS or a client-supplied address.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {isIPv4} from 'node:net'
const execute=promisify(execFile)

function inTailnet(ip){
  return typeof ip==='string'&&isIPv4(ip)&&ip.startsWith('100.')&&+ip.split('.')[1]>=64&&+ip.split('.')[1]<=127
}
export function localOwner(status){
  const me=status?.Self
  const user=me?.UserID
  const dns=String(me?.DNSName??'').toLowerCase().replace(/\.$/,'')
  const ip=me?.TailscaleIPs?.find(inTailnet)
  if(status?.BackendState!=='Running'||!Number.isSafeInteger(user)||user<=0||
    me?.Tags?.length||me?.Expired||me?.ShareeNode||me?.IsWireGuardOnly||
    !ip||!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/.test(dns))throw Error('No owner-bound address')
  const peers=new Set([ip])
  for(const peer of Object.values(status.Peer||{})){
    // Tagged devices belong to a service identity, even when managed by
    // the same person. Require a direct, unexpired device of the owner.
    if(!peer||peer.UserID!==user||peer.Tags?.length||peer.Expired||peer.ShareeNode||peer.IsWireGuardOnly)continue
    for(const addr of peer.TailscaleIPs||[])if(inTailnet(addr))peers.add(addr)
  }
  return {ip,dns,user,peers}
}
export async function ownerNetwork(binary,{clock=Date.now,load}={}){
  const read=load??(async()=>{
    const {stdout}=await execute(binary,['status','--json'],{
      timeout:3500,maxBuffer:2**21,env:{HOME:process.env.HOME,TAILSCALE_BE_CLI:'1',PATH:'/usr/bin:/bin:/opt/homebrew/bin'}})
    try{return JSON.parse(stdout)}catch{throw Error('Owner status unavailable')}
  })
  const identity=localOwner(await read())
  let cached=identity.peers,until=clock()+15000,pending
  async function allows(ip){
    if(!inTailnet(ip))return false
    if(clock()>=until){
      pending??=read().then(localOwner).then(next=>{
        if(next.user!==identity.user||next.ip!==identity.ip||next.dns!==identity.dns)throw Error('Owner changed')
        cached=next.peers
        until=clock()+15000
      }).catch(()=>{cached=new Set();until=clock()+2500}).finally(()=>{pending=null})
      await pending
    }
    return cached.has(ip)
  }
  return {ip:identity.ip,dns:identity.dns,allows}
}
