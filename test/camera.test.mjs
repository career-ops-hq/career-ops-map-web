import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

const src=['world','earth'].map(f=>read('public/'+f+'.js','utf8')).join('\n;')
const {worldViewport,worldCamera,unfoldWorld,cameraBetween,globeRadius}=runInNewContext(
  src+'\n;({worldViewport,worldCamera,unfoldWorld,cameraBetween,globeRadius})')
const diff=(a,b)=>Math.abs(a-b)
const close=(a,b)=>assert(diff(a,b)<1e-6,a+' ≠ '+b)
const delta=(a,b)=>((a-b)%360+540)%360-180

test('Unfolding the globe on a phone ends on the untouched fitted map',()=>{
  for(const [w,h] of [[320,125],[390,289],[430,713],[820,390]]){
    for(const y of [-73,0,45,87]){
      const pose=Object.freeze({x:187,y,z:1.75,auto:true})
      const end=worldCamera(w,h,pose)
      const radius=globeRadius(w,h)*end.z*1.35
      let prev
      for(let i=0;i<=24;i++){
        const p=unfoldWorld(w,h,pose,radius,i/24)
        const view=worldViewport(w,h,pose,p)
        const [u,v]=view.at(pose.x,p.y)
        close(u,w/2);close(v,h/2)
        if(prev)assert(p.z<=prev.z)
        else {close(p.z*globeRadius(w,h),radius);close(p.y,y)}
        prev=p
      }
      for(const key of ['x','y','z'])close(prev[key],end[key])
      const extreme=unfoldWorld(w,h,pose,radius*200,0)
      close(extreme.z,3*end.z)
    }
  }
})

test('The world map and regional camera exchange actual centre and scale in any sheet state',()=>{
  for(const [w,h] of [[320,121],[360,346],[430,713],[820,390],[900,1080]]){
    for(const saved of [{x:4,y:18,z:1.75,auto:true},{x:179,y:-40,z:12},{x:-183,y:84,z:9},{x:-7,y:-66,z:1}]){
      const pose=Object.freeze(saved)
      const world=worldViewport(w,h,pose)
      const camera=worldCamera(w,h,pose)
      const start=worldViewport(w,h,pose,{...camera,offset:0})
      close(start.unit,world.unit)
      for(const [lon,lat] of [[179.2,-28],[0,0],[11.3,25.09],[86,88],[-135,54]]){
        const [u,v]=world.at(lon,lat),[x,y]=start.at(lon,lat)
        close(x,u);close(y,v)
      }
      const next=cameraBetween(camera,{x:2.17,y:41.39,z:20},.68)
      const view=worldViewport(w,h,pose,{...next,offset:11})
      const [x,y]=view.at(next.x,next.y)
      close(x,w/2);close(y,h/2+11)
      const [lon,lat]=view.inverse(x,y)
      close(delta(lon,next.x),0);close(lat,next.y)
      // Miller's east/west and north/south stretching must cancel at
      // the anchor. Compare the finite area of a tiny geographic patch.
      const unit=globeRadius(w,h)*next.z*Math.PI/180
      const eps=1e-6,[u,v]=view.at(next.x+eps,next.y+eps)
      if(Math.abs(next.y)<85)close(((u-x)*(y-v))/(eps*eps*unit*unit),Math.cos(next.y*Math.PI/180))
      close(worldViewport(w,h,pose).unit,world.unit)
    }
  }
})

test('Forward and reverse share the short arc and the same log scale, including nearly equal zooms',()=>{
  for(const [from,to] of [
    [{x:178,y:24,z:.72},{x:-179,y:44,z:180}],
    [{x:-3.8,y:41,z:12},{x:5,y:38,z:12}],
    [{x:-2,y:37,z:4.999999999999},{x:-1,y:38,z:5}],
    [{x:135,y:-40,z:435},{x:15,y:35,z:.6}]
  ]){
    let last=Infinity
    for(let i=0;i<=100;i++){
      const u=i/100,a=cameraBetween(from,to,u),b=cameraBetween(to,from,1-u)
      close(delta(a.x,b.x),0);close(a.y,b.y);close(a.z,b.z)
      const distance=Math.hypot(delta(a.x,to.x),a.y-to.y)*a.z
      assert(distance<last+1e-6,'A country cannot swing away during the approach')
      last=distance
      close(Math.log(a.z/from.z),Math.log(to.z/from.z)*u)
    }
  }
})
