"use strict";

const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");

function dialogInput(){
  const canvas=new EventTarget(),window=new EventTarget(),frames=new Map(),updates=[];
  let next=0,captured=null,enabled=true;
  canvas.getBoundingClientRect=()=>({left:20,top:30,width:200,height:100});
  canvas.focus=()=>{};
  canvas.setPointerCapture=id=>{captured=id;};canvas.hasPointerCapture=id=>captured===id;
  canvas.releasePointerCapture=()=>{captured=null;};
  const c=vm.createContext({window,addEventListener:()=>{},requestAnimationFrame:fn=>{frames.set(++next,fn);return next;},
    cancelAnimationFrame:id=>frames.delete(id)});
  vm.runInContext(source("region-selection.js"),c);
  const dispose=c.bindMaskDialogPointer(canvas,(start,end,phase)=>updates.push({start:start && [...start],end:end && [...end],phase}),()=>enabled);
  function send(target,type,id,x,y,primary=true){
    const event=Object.assign(new Event(type,{cancelable:true}),{pointerId:id,clientX:x,clientY:y,isPrimary:primary,button:0});
    target.dispatchEvent(event);
  }
  const flush=()=>{for(const [id,fn] of [...frames]){frames.delete(id);fn();}};
  return {canvas,window,frames,updates,dispose,send,flush,disable:()=>{enabled=false;}};
}

test("dialog touch drags follow actual canvas bounds, ignore a second pointer and publish the release once",()=>{
  const h=dialogInput(),{canvas,window,send}=h;
  send(canvas,"pointerdown",3,40,50);send(canvas,"pointerdown",4,60,60,false);
  send(window,"pointermove",4,190,120);send(window,"pointerup",4,50,50);
  assert.equal(h.updates.length,1);
  send(window,"pointermove",3,80,55);send(window,"pointermove",3,100,70);
  assert.equal(h.frames.size,1);h.flush();
  assert.deepEqual(h.updates.at(-1),{start:[.1,.2],end:[.4,.4],phase:"draft"});
  send(window,"pointermove",3,150,90);send(window,"pointerup",3,300,0);h.flush();
  assert.deepEqual(h.updates.at(-1),{start:[.1,.2],end:[1,0],phase:"commit"});
  assert.equal(h.updates.length,3);
});

test("dialog cancellation, dismissal and source changes cannot turn an unfinished drag into a selection",()=>{
  const h=dialogInput(),{canvas,window,send}=h;
  send(canvas,"pointerdown",2,40,50);send(window,"pointermove",2,70,65);
  send(window,"pointercancel",2,70,65);send(window,"pointerup",2,70,65);h.flush();
  assert.deepEqual(h.updates.at(-1),{start:null,end:null,phase:"cancel"});
  send(canvas,"pointerdown",5,40,50);h.dispose();send(window,"pointerup",5,40,50);
  send(canvas,"pointerdown",6,40,50);h.disable();send(window,"pointerup",6,40,50);
  assert.ok(h.updates.every(update=>update.phase!=="commit"));
});

test("the on-photo brush outline maps to the saved source radius under zoom, reflection, rotation and shear",()=>{
  const c=vm.createContext({});vm.runInContext(source("mask-drawing.js"),c);
  const width=400,height=300,radius=.08;
  for(const [a,b,xy,d] of [[1,0,0,1],[2,0,0,2],[-1,0,0,2],[1.5,.2,-.4,1.1],[0,2,-3,0]]){
    const map=(u,v)=>[(a*width*u+xy*height*v)/width,(b*width*u+d*height*v)/height];
    const ring=c.maskBrushFootprint(map,[.45,.3],width,height,width,height,radius);
    const cos=Math.cos(ring.angle),sin=Math.sin(ring.angle);
    for(let theta=0;theta<2*Math.PI;theta+=.12){
      const ex=.5*ring.width*Math.cos(theta),ey=.5*ring.height*Math.sin(theta);
      const x=ex*cos-ey*sin,y=ex*sin+ey*cos;
      assert.ok(Math.abs(Math.hypot(a*x+xy*y,b*x+d*y)-radius*height)<1e-6);
    }
  }
});
