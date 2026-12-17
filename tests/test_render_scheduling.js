"use strict";

const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");
const editor=fs.readFileSync(path.join(root,"editor.js"),"utf8");
const sliderSource=fs.readFileSync(path.join(root,"sliders.js"),"utf8");
const viewportSource=fs.readFileSync(path.join(root,"viewport.js"),"utf8");
// Execute the application's actual scheduler and renderer, including the
// WebGL uniform writes; the test double records the resulting draw.
const renderSource=editor.slice(editor.indexOf("let pending = false;"),
  editor.indexOf("/* -------------------------------------------------------------- panel"));

function renderHarness(){
  const frames=new Map(),cancelled=[],draws=[],previews=[],metadata=[],handlers=new Map();
  let nextFrame=0;
  const cv={width:4096,height:2731},edits={exposure:0,temp:0,tint:0,curve:[[0,0],[1,1]],hsl:Array.from({length:8},()=>[0,0,0])};
  const context=vm.createContext({console,cv,edits,current:{id:"synthetic"},exportBusy:false,bypass:false,debugMask:false,
    CONTROLS:[{k:"exposure"}],active:{prog:{},uni:{exposure:"exposure"}},
    gl:{TRIANGLES:4,useProgram(){},uniform1i(){},uniform1f(){},uniform2f(){},uniformMatrix3fv(){},uniform3fv(){},
      drawArrays:()=>draws.push(edits.exposure)},wbMatrix:()=>new Float32Array(9),
    drawPreview:()=>previews.push(edits.exposure),scheduleHistogram(){},
    requestAnimationFrame:callback=>{const id=++nextFrame;frames.set(id,callback);return id;},
    cancelAnimationFrame:id=>{cancelled.push(id);frames.delete(id);},
    getComputedStyle:()=>({direction:"ltr",getPropertyValue:()=>"20px"}),
    addEventListener(){},removeEventListener(){}});
  vm.runInContext(renderSource,context);
  vm.runInContext(sliderSource,context);
  const input={min:"-5",max:"5",step:"0.01",value:"0",disabled:false,
    style:{setProperty(){}},classList:{add(){},remove(){},toggle(){}},setAttribute(){},
    getBoundingClientRect:()=>({left:0,width:220}),focus(){},setPointerCapture(){},releasePointerCapture(){},
    addEventListener:(type,callback)=>{
      if(!handlers.has(type))handlers.set(type,[]);handlers.get(type).push(callback);
    },removeEventListener(){}};
  context.bindRangeSlider(input,{getValue:()=>edits.exposure,setValue:(value,frame)=>{
    edits.exposure=value;metadata.push(frame);context.render(frame);
  },neutral:0,isEnabled:()=>!context.exportBusy,identity:()=>"synthetic"});
  return {context,input,cv,edits,frames,cancelled,draws,previews,metadata,
    emit:(type,extra={})=>{
      const event={pointerId:1,pointerType:"mouse",isPrimary:true,button:0,clientX:110,clientY:10,
        shiftKey:false,preventDefault(){},...extra};
      for(const handler of handlers.get(type)||[])handler(event);
    },
    frame:()=>{
      // A frame takes a callback snapshot. A callback cancelled earlier in
      // the same frame must not run; newly queued callbacks wait one frame.
      const callbacks=[...frames];
      for(const [id,callback] of callbacks){
        if(!frames.has(id))continue;frames.delete(id);callback(16);
      }
    }};
}

test("actual slider RAF draws the latest value and preview in the same frame",()=>{
  const h=renderHarness();h.emit("pointerdown");
  h.emit("pointermove",{clientX:120});h.emit("pointermove",{clientX:130});
  assert.equal(h.edits.exposure,0);assert.equal(h.frames.size,1);
  h.frame();
  assert.equal(h.edits.exposure,1);assert.deepEqual(h.draws,[1]);assert.deepEqual(h.previews,[1]);
  assert.equal(h.metadata.length,1);assert.equal(h.metadata[0].inAnimationFrame,true);
  assert.equal(h.frames.size,0,"the renderer must not introduce a second RAF");
  h.frame();assert.deepEqual(h.draws,[1]);
  assert.deepEqual(h.cv,{width:4096,height:2731},"native render dimensions stay intact");
});

test("same-frame slider rendering cancels an older queued render without a duplicate draw",()=>{
  const h=renderHarness();h.emit("pointerdown");h.emit("pointermove",{clientX:130});
  h.context.render();const olderRender=[...h.frames.keys()].at(-1);
  assert.equal(h.frames.size,2);
  h.frame();
  assert.ok(h.cancelled.includes(olderRender));assert.deepEqual(h.draws,[1]);
  assert.equal(h.frames.size,0);h.frame();assert.deepEqual(h.draws,[1]);
  h.context.render();h.frame();assert.deepEqual(h.draws,[1,1],"cancellation does not leave the scheduler stuck");
});

test("ordinary rendering still coalesces and reads the latest edits at paint time",()=>{
  const h=renderHarness();h.edits.exposure=.1;h.context.render();
  h.edits.exposure=.2;h.context.render();h.edits.exposure=.3;h.context.render();
  assert.equal(h.frames.size,1);assert.equal(h.draws.length,0);
  h.frame();assert.deepEqual(h.draws,[.3]);
  h.edits.exposure=.4;h.context.render();h.frame();assert.deepEqual(h.draws,[.3,.4]);
});

test("pointer release flushes the final delivered value through the ordinary render scheduler",()=>{
  const h=renderHarness();h.emit("pointerdown");h.emit("pointermove",{clientX:120});
  h.emit("pointerup",{clientX:130});
  assert.equal(h.edits.exposure,1);assert.deepEqual(h.metadata,[undefined]);
  assert.deepEqual(h.draws,[]);assert.equal(h.frames.size,1);
  h.frame();assert.deepEqual(h.draws,[1]);assert.equal(h.frames.size,0);
});

test("queued and same-frame renders suppress preview work during export and recover afterward",()=>{
  const h=renderHarness();h.context.render();h.context.exportBusy=true;
  h.frame();assert.deepEqual(h.draws,[]);assert.deepEqual(h.previews,[]);
  h.context.render();h.context.render({inAnimationFrame:true});
  assert.equal(h.frames.size,0);assert.deepEqual(h.draws,[]);
  h.context.exportBusy=false;h.edits.exposure=.7;h.context.render();h.frame();
  assert.deepEqual(h.draws,[.7]);assert.deepEqual(h.previews,[.7]);
});

function viewportHarness(){
  const source={width:4096,height:2731},drawnSources=[],events=[];
  const preview={width:1,height:1,getContext:()=>({save(){},restore(){},clearRect(){},scale(){},translate(){},rotate(){},
    drawImage:canvas=>{drawnSources.push(canvas);events.push("raster");}})};
  const frame={style:{},hidden:true};
  const stage={clientWidth:400,clientHeight:300,getBoundingClientRect:()=>{
    events.push("bounds");return {left:0,top:0};
  }};
  const context=vm.createContext({console,devicePixelRatio:2,current:{id:"synthetic"},imageLoading:false,
    exportBusy:false,bypass:false,edits:{geometry:null},cv:source,
    getComputedStyle:()=>({paddingLeft:"8",paddingRight:"8",paddingTop:"8",paddingBottom:"50"}),
    document:{activeElement:null,querySelectorAll:()=>[]},
    $:selector=>({"#preview":preview,"#image-frame":frame,"#stage":stage})[selector]});
  vm.runInContext(viewportSource,context);
  return {context,source,preview,frame,events,drawnSources};
}

test("fit and 100% previews read bounds once before rasterizing and preserve their pixel dimensions",()=>{
  const h=viewportHarness();h.context.drawPreview();
  assert.deepEqual(h.events,["bounds","raster"]);
  assert.equal(h.preview.width,726);assert.equal(h.preview.height,484);
  assert.equal(h.frame.style.width,4096*(242/2731)+"px");
  assert.ok(Math.abs(parseFloat(h.frame.style.height)-242)<1e-9);
  h.events.length=0;vm.runInContext("grainViewport.zoom=1",h.context);h.context.drawPreview();
  assert.deepEqual(h.events,["bounds","raster"]);
  assert.equal(h.preview.width,4096);assert.equal(h.preview.height,2731);
  assert.equal(h.frame.style.width,"4096px");assert.equal(h.frame.style.height,"2731px");
  assert.deepEqual(h.source,{width:4096,height:2731});
  assert.equal(h.drawnSources.length,2);assert.ok(h.drawnSources.every(source=>source===h.source));
});

test("export prevents viewport reads and raster work",()=>{
  const h=viewportHarness();h.context.exportBusy=true;h.context.drawPreview();
  assert.deepEqual(h.events,[]);assert.deepEqual(h.drawnSources,[]);
  assert.equal(h.preview.width,1);assert.equal(h.preview.height,1);
  assert.deepEqual(h.source,{width:4096,height:2731});
});
