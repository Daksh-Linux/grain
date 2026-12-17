"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const c=vm.createContext({Blob,Uint16Array,Uint8Array,Float32Array,Uint8ClampedArray,DOMException});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../compare-merge.js"),"utf8"),c);
const scene=(x,y)=>0.23+0.07*Math.sin(x*0.18+y*0.07)+0.05*Math.cos(x*0.04-y*0.22)+0.025*Math.sin((x+3)*(y+6));
function frame(w,h,at,ev=null){
  const rgb=new Uint16Array(w*h*3);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const out=at(x,y),i=3*(y*w+x);
    for(let k=0;k<3;k++)rgb[i+k]=Math.round(65535*Math.min(1,Math.max(0,out[k])));
  }
  return {w,h,rgb,ev};
}
const recover=(bytes,i)=>Array.from(bytes.slice(i,i+3),value=>value*2**(bytes[i+3]-136));
test("registers a translated +1 EV frame, measures exposure, crops overlap and leaves original arrays intact",()=>{
  const w=160,h=100,dx=4,dy=-3;
  const sample=(x,y,gain)=>{const v=scene(x,y)*gain;return [v,v*0.8,v*0.4];};
  const a=frame(w,h,(x,y)=>sample(x,y,1)),b=frame(w,h,(x,y)=>sample(x-dx,y-dy,2));
  const original=a.rgb.slice();
  const merged=c.mergeBracket([a,b]);
  assert.equal(merged.shifts[1].dx,dx);assert.equal(merged.shifts[1].dy,dy);
  assert.ok(Math.abs(merged.evs[1]-1)<0.001);
  assert.equal(merged.w,w-dx);assert.equal(merged.h,h+dy);assert.deepEqual(a.rgb,original);
  const i=4*(15*merged.w+18),values=recover(merged.rgbe,i);
  const target=sample(18,15+3,Math.sqrt(2));values.forEach((v,k)=>assert.ok(Math.abs(v-target[k])<0.003));
  assert.equal(merged.rgba[i+3],255);assert.ok(merged.rgba[i]>merged.rgba[i+1]);
});
test("recovers highlight radiance above one from unclipped bracket frames",()=>{
  const base=[1.8,1.2,0.45];
  const frames=[-2,0,2].map(ev=>frame(9,6,()=>base.map(n=>n*2**ev),ev));
  const merged=c.mergeBracket(frames,false),radiance=recover(merged.rgbe,0);
  assert.ok(radiance[0]>1);radiance.forEach((v,k)=>assert.ok(Math.abs(v-base[k])<0.01));
  assert.ok(merged.rgba[0]<255);assert.ok(merged.rgba[0]>merged.rgba[1]);
});
test("rejects unrelated, flat unregistrable, unequal-size and duplicate-exposure inputs",()=>{
  const a=frame(50,50,(x,y)=>[scene(x,y),0.2,0.1]);
  const b=frame(50,49,()=>[0.1,0.2,0.3]);
  assert.throws(()=>c.mergeBracket([a,b]),/matching dimensions/);
  assert.throws(()=>c.mergeBracket([a,a]),/differ by less/);
  assert.throws(()=>c.mergeBracket([b,b]),/Could not align/);
  const inverse=frame(50,50,(x,y)=>[1-scene(x,y),0.8,0.9]);
  assert.throws(()=>c.mergeBracket([a,inverse]),/Could not align/);
});
test("HDR export encodes valid orientation, pixel channels and multi-block scanline literals",async()=>{
  const w=145,h=2,rgbe=Uint8Array.from({length:w*h*4},(_,i)=>(i*13+19)%256);
  const file=Buffer.from(await c.radianceFile({w,h,rgbe}).arrayBuffer());
  const marker=Buffer.from("-Y 2 +X 145\n"),start=file.indexOf(marker)+marker.length;
  assert.ok(start>marker.length);
  let p=start;
  for(let y=0;y<h;y++){
    assert.deepEqual([...file.subarray(p,p+4)],[2,2,0,145]);p+=4;
    for(let k=0;k<4;k++){
      let x=0;
      while(x<w){const count=file[p++];assert.ok(count>0 && count<=128);
        for(let n=0;n<count;n++,x++) assert.equal(file[p++],rgbe[(y*w+x)*4+k]);}
    }
  }
  assert.equal(p,file.length);
});
