"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm");
const fs=require("node:fs"),path=require("node:path");
function harness(extra={}){
  const listeners={},ctx=vm.createContext({atob,btoa,queueMicrotask,
    addEventListener:(name,fn)=>(listeners[name]??=[]).push(fn),...extra});
  for(const name of ["selection.js","region-selection.js","mask-raster.js"]){
    vm.runInContext(fs.readFileSync(path.join(__dirname,"..",name),"utf8"),ctx);
  }
  return {ctx,raster:vm.runInContext("GrainRasterMask",ctx),event:name=>listeners[name]?.forEach(fn=>fn())};
}
const uv=(x,y)=>[(x+.5)/96,(y+.5)/96];
function rgba(color){
  const out=new Uint8ClampedArray(96*96*4);
  for(let y=0;y<96;y++)for(let x=0;x<96;x++)out.set(color(x,y),4*(y*96+x));
  return out;
}
function confidence(x,y){
  if(y>=24 && y<70){
    if(x>=14 && x<30)return 15;
    if(x>=63 && x<80)return 13;
    if(x===30 || x===62)return 4;
  }
  if(y===50 && x>30 && x<62)return 2;
  return 0;
}
function packed(fn){
  const bytes=new Uint8Array(96*96/2);let count=0;
  for(let y=0;y<96;y++)for(let x=0;x<96;x++){
    const p=y*96+x,k=fn(x,y);bytes[p>>1]|=k<<(p%2?0:4);if(k>=8)count++;
  }
  return {bytes,count};
}
const at=(h,r,x,y)=>h.ctx.decodePeopleAlpha(r.alpha)[y*96+x]/17;

test("dragging across sampled colors expands the connected seed and preserves transparent barriers",()=>{
  const h=harness();
  const image=rgba(x=>{
    if(x===76)return [100,100,100,0];
    const level=x<24?35:x<44?55:x<77?106:35;
    return [level,level,level,255];
  });
  const start=uv(10,40);
  const click=h.raster.fit("region",image,start,start,.05);
  const drag=h.raster.fit("region",image,start,uv(60,40),.05);
  assert.equal(click.count,24*96);assert.equal(drag.count,76*96);
  assert.equal(at(h,drag,61,40),15);assert.equal(at(h,click,61,40),0);assert.equal(at(h,drag,85,40),0);
});
test("sky drag selects whole intersected color patches, honoring oriented corners and reverse drags",()=>{
  const h=harness();
  const image=rgba((x,y)=>(x>=39&&x<=46&&y>=50&&y<=57)||(x>=20&&x<=27&&y>=33&&y<=39)?
    [102,162,222,255]:[35,62,40,255]);
  const corners=[uv(45,28),uv(69,52),uv(45,76),uv(21,52)];
  const result=h.raster.fit("sky-color",image,corners[0],corners[2],.35,corners);
  assert.equal(result.count,8*8);assert.equal(at(h,result,43,54),15);assert.equal(at(h,result,24,35),0);
  const whole=h.raster.fit("sky-color",image,uv(20,28),uv(69,76),.35);
  assert.equal(whole.count,8*8+8*7);
  assert.equal(h.raster.fit("sky-color",image,uv(69,76),uv(20,28),.35).alpha,whole.alpha);
  assert.equal(h.raster.fit("sky-color",image,uv(1,1),uv(2,2)).count,0);
  assert.equal(h.raster.fit("sky-color",image,uv(42,50),uv(42,50),.35,Array(4).fill(uv(42,50))).count,64);
});
test("people boxes retain whole confident components and their original soft alpha across a faint bridge",()=>{
  const h=harness(),frame=packed(confidence);
  const one=h.raster.peopleInArea(frame.bytes,uv(16,42),uv(25,50));
  assert.equal(one.count,16*46);assert.equal(at(h,one,16,65),15);assert.equal(at(h,one,30,29),4);
  assert.equal(at(h,one,70,29),0);assert.equal(at(h,one,62,50),0);assert.equal(at(h,one,10,10),0);
  const both=h.raster.peopleInArea(frame.bytes,uv(85,60),uv(14,38));
  assert.equal(both.count,frame.count);assert.equal(at(h,both,68,40),13);assert.equal(at(h,both,48,50),2);
  assert.equal(h.raster.peopleInArea(frame.bytes,uv(30,30),uv(30,30)).count,16*46);
  assert.equal(h.raster.peopleInArea(frame.bytes,uv(24,11),uv(34,14)).count,0);
});
test("a rotated people box excludes a second component inside only its bounding rectangle",()=>{
  const h=harness(),frame=packed((x,y)=>((x>=40&&x<=44&&y>=40&&y<=44)||(x>=22&&x<=26&&y>=22&&y<=26))?12:0);
  const corners=[uv(40,20),uv(60,40),uv(40,60),uv(20,40)];
  const r=h.raster.peopleInArea(frame.bytes,corners[0],corners[2],corners);
  assert.equal(r.count,25);assert.equal(at(h,r,42,42),12);assert.equal(at(h,r,24,24),0);
});

// Use the same optional NASA astronaut portrait as the browser workflow.
// No photo is required by the deterministic segmentation and ownership tests.
test("the shipped model selects either of two separated portraits with a source box",{skip:!process.env.GRAIN_TEST_PORTRAIT},async()=>{
  const {createCanvas,loadImage}=require(process.env.GRAIN_CANVAS_MODULE || "@napi-rs/canvas");
  const root=path.resolve(__dirname,".."),{pathToFileURL}=require("node:url");
  const {env}=await import(pathToFileURL(path.join(root,"vendor/people/ort.wasm.min.mjs")).href);
  env.wasm.wasmBinary=fs.readFileSync(path.join(root,"vendor/people/ort-wasm-simd-threaded.wasm"));
  const {inferPeople}=await import(pathToFileURL(path.join(root,"selection-worker.mjs")).href);
  const photo=await loadImage(process.env.GRAIN_TEST_PORTRAIT);
  const surface=createCanvas(192,192),ctx=surface.getContext("2d");
  ctx.fillStyle="#444";ctx.fillRect(0,0,192,192);
  ctx.drawImage(photo,4,55,78,78);ctx.drawImage(photo,110,55,78,78);
  const frame=await inferPeople(ctx.getImageData(0,0,192,192).data,fs.readFileSync(path.join(root,"vendor/people/people.onnx")));
  const h=harness(),fit=(start,end)=>h.raster.peopleInArea(frame.bytes,start,end);
  const left=fit([.01,.2],[.43,.75]),right=fit([.57,.2],[.99,.75]);
  assert.ok(left.count>100 && right.count>100);assert.notEqual(left.alpha,right.alpha);
  assert.equal(left.count+right.count,frame.count);
  const a=h.ctx.decodePeopleAlpha(left.alpha),b=h.ctx.decodePeopleAlpha(right.alpha);
  assert.ok(a.every((p,i)=>p===0 || b[i]===0));
});

function requestHarness(){
  const workers=[],messages=[],edits={masks:Array.from({length:8},(_,i)=>({shape:"person",invert:true,exposure:i}))};
  const h=harness({db:{name:"a"},current:{id:1},imageLoadGeneration:1,edits,selectedMask:0,gl:null,
    maskEditable:()=>true,syncMaskPanel(){},status:message=>messages.push(message),
    Worker:class{constructor(){workers.push(this);}postMessage(){}terminate(){this.stopped=true;}}
  });
  vm.runInContext("captureSelectionImage=()=>({getContext:()=>({getImageData:()=>({data:new Uint8ClampedArray(192*192*4)})})})",h.ctx);
  return {...h,workers,messages};
}
test("replacement can reselect at eight masks with one owner callback and reuse the local inference",async()=>{
  const h=requestHarness(),mask=h.ctx.edits.masks[3];let commits=0,done=0;
  const choose=(x,y)=>h.ctx.requestPeopleMask({start:uv(x,y),end:uv(x,y),guard:()=>h.ctx.edits.masks[3]===mask,
    onResult:r=>{commits++;mask.alpha=r.alpha;},onDone:()=>done++});
  assert.equal(choose(20,30),true);
  h.workers[0].onmessage({data:packed(confidence)});assert.equal(commits,1);assert.equal(done,1);
  assert.equal(at(h,mask,20,30),15);assert.equal(at(h,mask,70,30),0);
  assert.equal(choose(70,30),true);assert.equal(commits,1);await Promise.resolve();
  assert.equal(h.workers.length,1);assert.equal(at(h,mask,70,30),13);assert.equal(at(h,mask,20,30),0);
  assert.equal(commits,2);assert.equal(done,2);assert.equal(mask.invert,true);assert.equal(mask.exposure,3);
  assert.equal(h.ctx.edits.masks.length,8);
  assert.equal(choose(1,1),true);await Promise.resolve();assert.equal(commits,2);assert.equal(done,3);
});
test("a stale, canceled or failed worker finishes once without delivering model pixels",async()=>{
  const h=requestHarness();let guard=true,commits=0,done=0;
  const launch=()=>h.ctx.requestPeopleMask({start:uv(18,40),end:uv(25,45),guard:()=>guard,
    onResult:()=>commits++,onDone:()=>done++});
  launch();guard=false;h.workers[0].onmessage({data:packed(confidence)});assert.equal(done,1);assert.equal(commits,0);
  assert.equal(launch(),false);assert.equal(done,2);
  guard=true;launch();h.ctx.imageLoadGeneration++;h.event("grain:image-loaded");
  h.workers[1].onmessage({data:packed(confidence)});assert.equal(done,3);assert.equal(commits,0);assert.ok(h.workers[1].stopped);
  launch();h.ctx.cancelPeopleSelection();h.workers[2].onerror();assert.equal(done,4);assert.equal(commits,0);
  launch();h.workers[3].onerror();assert.equal(done,5);assert.equal(commits,0);
  launch();const frame=packed(confidence);h.workers[4].onmessage({data:frame});assert.equal(commits,1);
  launch();h.event("grain:library-locked");await Promise.resolve();
  assert.equal(done,7);assert.equal(commits,1);assert.ok(frame.bytes.every(x=>x===0));
  launch();assert.equal(h.workers.length,6);h.ctx.cancelPeopleSelection();
});
