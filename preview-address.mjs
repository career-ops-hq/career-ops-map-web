// Look up this machine's private preview address at startup. No hostname
// belongs in the source tree, shared assets or contributor instructions.
import {networkInterfaces} from 'node:os'
import {lookupService} from 'node:dns/promises'
import {BlockList} from 'node:net'

const range=new BlockList()
range.addSubnet('100.64.0.0',10)
export const isPrivatePeer=address=>range.check(address)

// Keep loopback-only use independent of the OS tunnel and DNS resolver.
// The optional private preview currently supports the Mac tunnel interface.
export async function previewAddress(port,tailnet){
  if(!tailnet)return {listen:'127.0.0.1',name:'localhost'}
  const ips=Object.entries(networkInterfaces()).filter(([dev])=>dev.startsWith('utun'))
    .flatMap(([,ips])=>ips.filter(p=>p.family==='IPv4'&&isPrivatePeer(p.address)))
  if(ips.length!==1)throw Error('Expected one Tailscale interface')
  const listen=ips[0].address
  const {hostname}=await lookupService(listen,port)
  const name=hostname.toLowerCase().replace(/\.$/,'')
  if(!name.endsWith('.ts.net'))throw Error('Tailscale DNS name unavailable')
  return {listen,name}
}

// Private review scripts may contact this machine only. Reuse the server's
// own hostname check and fail before sending a request to an unrelated host.
export async function previewOrigin(value){
  const url=new URL(value)
  if(url.protocol==='http:'&&url.port&&!url.username&&!url.password){
    if(url.hostname==='127.0.0.1'||url.hostname==='localhost')return url.origin
    if(url.hostname.endsWith('.ts.net')&&url.hostname===(await previewAddress(Number(url.port),true)).name)
      return url.origin
  }
  throw Error('Use the private preview')
}
