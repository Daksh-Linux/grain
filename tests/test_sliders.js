"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../sliders.js"),"utf8");

function harness({value=0,min=-1,max=1,step=.01,neutral=0,identity="photo:A",width=220,left=0,direction="ltr",capture=true}={}){
  const frames=new Map(),globalListeners=new Map(),writes=[],events=[];
  let frameId=0,begins=0,ends=0,activeGesture=null,focused=null;
  const history=[value];
  const model={value,identity,enabled:true};
  function listen(map,type,callback){if(!map.has(type))map.set(type,new Set());map.get(type).add(callback);}
  const context=vm.createContext({console,
    requestAnimationFrame:callback=>{const id=++frameId;frames.set(id,callback);return id;},
    cancelAnimationFrame:id=>frames.delete(id),
    getComputedStyle:()=>({direction,getPropertyValue:()=>"20px"}),
    addEventListener:(type,callback)=>listen(globalListeners,type,callback),
    removeEventListener:(type,callback)=>globalListeners.get(type)?.delete(callback)});
  vm.runInContext(source,context);
  const handlers=new Map(),properties=new Map(),attributes=new Map(),classes=new Set(),captures=new Set();
  const input={min:String(min),max:String(max),step:String(step),value:String(value),disabled:false,
    style:{setProperty:(key,value)=>properties.set(key,value)},setAttribute:(key,value)=>attributes.set(key,value),
    classList:{add:(...values)=>values.forEach(v=>classes.add(v)),remove:(...values)=>values.forEach(v=>classes.delete(v)),
      toggle:(value,yes)=>yes?classes.add(value):classes.delete(value)},
    getBoundingClientRect:()=>({left,width}),addEventListener:(type,callback)=>listen(handlers,type,callback),
    removeEventListener:(type,callback)=>handlers.get(type)?.delete(callback),
    focus(){if(focused && focused!==input)focused.emit("blur");focused=input;},
    setPointerCapture(id){if(!capture)throw new Error("capture unavailable");captures.add(id);},
    releasePointerCapture(id){if(captures.delete(id))input.emit("lostpointercapture",{pointerId:id});},
    emit(type,extra={}){
      const event={pointerId:1,pointerType:"mouse",isPrimary:true,button:0,clientX:110,clientY:0,shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,
        defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){},...extra};
      for(const callback of handlers.get(type)||[])callback(event);events.push({type,event});return event;
    }};
  const options={getValue:()=>model.value,setValue:(next,metadata)=>{
    writes.push({value:next,identity:model.identity,inAnimationFrame:!!metadata?.inAnimationFrame});model.value=next;
    if(activeGesture!==null)activeGesture=next;else if(next!==history.at(-1))history.push(next);
    context.syncRangeSlider(input);
  },neutral,identity:()=>model.identity,isEnabled:()=>model.enabled,formatValue:v=>`${v} EV`,
    beginGesture:()=>{begins++;activeGesture=model.value;},endGesture:()=>{
      ends++;if(activeGesture!==null && activeGesture!==history.at(-1))history.push(activeGesture);activeGesture=null;
    }};
  const binding=context.bindRangeSlider(input,options);
  return {input,model,writes,history,properties,attributes,classes,frames,events,binding,
    counts:()=>({begins,ends}),sync:()=>context.syncRangeSlider(input),
    focusForeign:onBlur=>{focused={emit:type=>{if(type==="blur")onBlur();}};},endEditorGesture:()=>options.endGesture(),
    frame:()=>{const callbacks=[...frames.values()];frames.clear();for(const callback of callbacks)callback();},
    global:(type,event={})=>{for(const callback of globalListeners.get(type)||[])callback({pointerId:1,clientX:110,clientY:0,...event});}};
}

test("track clicks select the pointer position and drag follows it with RAF-coalesced updates",()=>{
  const h=harness();
  assert.equal(h.input.emit("pointerdown",{clientX:210}).defaultPrevented,true);
  assert.equal(h.model.value,0);assert.equal(h.frames.size,1);
  h.frame();assert.equal(h.model.value,1);
  h.input.emit("pointermove",{clientX:190});h.input.emit("pointermove",{clientX:170});
  assert.equal(h.writes.length,1);assert.equal(h.frames.size,1);
  h.frame();assert.equal(h.model.value,.6);assert.equal(h.writes.length,2);
  h.input.emit("pointerup",{clientX:170});assert.deepEqual(h.counts(),{begins:1,ends:1});
  assert.deepEqual(h.history,[0,.6]);
});

test("grabbing the thumb preserves its offset and does not jump on press",()=>{
  const h=harness({value:.25});
  h.input.emit("pointerdown",{clientX:143});h.frame();
  assert.equal(h.model.value,.25);assert.equal(h.writes.length,0);
  h.input.emit("pointermove",{clientX:153});h.input.emit("pointerup",{clientX:153});
  assert.equal(h.model.value,.35);assert.deepEqual(h.history,[.25,.35]);
});

test("absolute positions include the track's page offset and reverse for RTL",()=>{
  const h=harness({left:300});h.input.emit("pointerdown",{clientX:460});h.input.emit("pointerup",{clientX:460});
  assert.equal(h.model.value,.5);
  const r=harness({left:300,direction:"rtl"});r.input.emit("pointerdown",{clientX:460});r.input.emit("pointerup",{clientX:460});
  assert.equal(r.model.value,-.5);
});

test("focused numeric field blurs before the new slider history gesture starts",()=>{
  const h=harness();h.focusForeign(()=>h.endEditorGesture());
  h.input.emit("pointerdown",{clientX:110});
  h.input.emit("pointermove",{clientX:120});h.frame();
  h.input.emit("pointermove",{clientX:130});h.frame();h.input.emit("pointerup",{clientX:130});
  assert.deepEqual(h.history,[0,.2],"numeric blur must not close the slider's new gesture");
});

test("Shift slows dragging without changing quantum or jumping when the modifier changes",()=>{
  const h=harness();h.input.emit("pointerdown",{clientX:110});
  h.input.emit("pointermove",{clientX:130});h.frame();assert.equal(h.model.value,.2);
  h.input.emit("pointermove",{clientX:130,shiftKey:true});h.frame();assert.equal(h.model.value,.2);
  h.input.emit("pointermove",{clientX:150,shiftKey:true});h.frame();assert.equal(h.model.value,.22);
  h.input.emit("pointermove",{clientX:150,shiftKey:false});h.frame();assert.equal(h.model.value,.22);
  h.input.emit("pointermove",{clientX:170});h.input.emit("pointerup",{clientX:170});assert.equal(h.model.value,.42);
  assert.ok(h.writes.every(w=>Math.abs(w.value*100-Math.round(w.value*100))<1e-9));
});

test("starting Shift on the track retains the current value and uses fine relative movement",()=>{
  const h=harness({value:.25});h.input.emit("pointerdown",{clientX:10,shiftKey:true});h.frame();
  assert.equal(h.model.value,.25);assert.equal(h.writes.length,0);
  h.input.emit("pointermove",{clientX:30,shiftKey:true});h.input.emit("pointerup",{clientX:30,shiftKey:true});
  assert.equal(h.model.value,.27);assert.deepEqual(h.history,[.25,.27]);
});

test("release synchronously includes the latest delivered position and cancels its queued frame",()=>{
  const h=harness();h.input.emit("pointerdown",{clientX:110});h.input.emit("pointermove",{clientX:120});
  h.input.emit("pointerup",{clientX:130});assert.equal(h.model.value,.2);assert.equal(h.writes.length,1);
  assert.equal(h.frames.size,0);h.frame();assert.equal(h.writes.length,1);
});

test("only queued RAF publications allow the preview to render in the current animation frame",()=>{
  const h=harness();h.input.emit("pointerdown",{clientX:110});
  h.input.emit("pointermove",{clientX:120});h.frame();
  assert.equal(h.writes.at(-1).inAnimationFrame,true);
  h.input.emit("pointermove",{clientX:130});h.input.emit("pointerup",{clientX:130});
  assert.equal(h.writes.at(-1).inAnimationFrame,false);
  h.input.emit("keydown",{key:"ArrowRight"});h.input.emit("keyup",{key:"ArrowRight"});
  assert.equal(h.writes.at(-1).inAnimationFrame,false);
  h.input.value=".37";h.input.emit("input");h.input.emit("change");
  assert.equal(h.writes.at(-1).inAnimationFrame,false);
});

test("clamps, snaps to the min-based grid, and maps endpoints rather than accumulating outside the track",()=>{
  const h=harness({min:-5,max:5,step:.01});h.input.emit("pointerdown",{clientX:110});
  h.input.emit("pointermove",{clientX:400});h.frame();assert.equal(h.model.value,5);
  h.input.emit("pointermove",{clientX:399});h.frame();assert.equal(h.model.value,5);
  h.input.emit("pointerup",{clientX:209});assert.equal(h.model.value,4.95);
  const f=harness({min:0,max:1,step:.005,value:.11,neutral:.11});
  f.input.emit("pointerdown",{clientX:32});f.input.emit("pointermove",{clientX:33});f.input.emit("pointerup",{clientX:33});
  assert.equal(f.model.value,.115);
});

test("held arrows including browser change events form one history gesture; limits and Page keys work",()=>{
  const h=harness();
  for(let i=0;i<5;i++){
    assert.equal(h.input.emit("keydown",{key:"ArrowRight",repeat:i>0}).defaultPrevented,true);
    h.input.emit("change");
  }
  assert.equal(h.model.value,.05);assert.deepEqual(h.counts(),{begins:1,ends:0});
  h.input.emit("keyup",{key:"ArrowRight"});assert.deepEqual(h.history,[0,.05]);
  h.input.emit("keydown",{key:"ArrowRight",shiftKey:true});h.input.emit("keyup",{key:"ArrowRight"});assert.equal(h.model.value,.06);
  h.input.emit("keydown",{key:"PageUp"});h.input.emit("keyup",{key:"PageUp"});assert.equal(h.model.value,.26);
  h.input.emit("keydown",{key:"Home"});h.input.emit("keyup",{key:"Home"});assert.equal(h.model.value,-1);
  h.input.emit("keydown",{key:"End"});h.input.emit("keyup",{key:"End"});assert.equal(h.model.value,1);
});

test("Ctrl, Meta and Alt keyboard shortcuts are untouched",()=>{
  const h=harness();
  for(const flags of [{ctrlKey:true},{metaKey:true},{altKey:true}]){
    assert.equal(h.input.emit("keydown",{key:"ArrowRight",...flags}).defaultPrevented,false);
    assert.equal(h.input.emit("keydown",{key:"z",...flags}).defaultPrevented,false);
  }
  assert.equal(h.writes.length,0);assert.equal(h.counts().begins,0);
});

test("vertical touch or pen movement cannot edit exposure before scrolling cancels capture",()=>{
  for(const pointerType of ["touch","pen"]){
    const h=harness({min:-5,max:5,step:.01});
    h.input.emit("pointerdown",{clientX:100,clientY:100,pointerType});
    h.input.emit("pointermove",{clientX:104,clientY:104,pointerType});h.frame();
    assert.equal(h.writes.length,0);
    h.input.emit("pointermove",{clientX:108,clientY:150,pointerType});h.frame();
    h.input.emit("pointercancel",{clientX:108,clientY:150,pointerType});
    assert.equal(h.model.value,0);assert.deepEqual(h.history,[0]);assert.equal(h.frames.size,0);
    assert.deepEqual(h.counts(),{begins:1,ends:1});
  }
});

test("touch horizontal intent enables normal absolute dragging promptly, with no pre-intent changes",()=>{
  const h=harness();h.input.emit("pointerdown",{clientX:160,clientY:100,pointerType:"touch"});h.frame();
  h.input.emit("pointermove",{clientX:163,clientY:102,pointerType:"touch"});h.frame();assert.equal(h.model.value,0);
  h.input.emit("pointermove",{clientX:167,clientY:102,pointerType:"touch"});h.frame();assert.equal(h.model.value,.57);
  h.input.emit("pointerup",{clientX:180,clientY:102,pointerType:"touch"});assert.equal(h.model.value,.7);
  assert.deepEqual(h.history,[0,.7]);
});

test("tiny touch track taps select on release, thumb taps retain value, and vertical releases never edit",()=>{
  const h=harness();h.input.emit("pointerdown",{clientX:160,clientY:100,pointerType:"touch"});h.frame();assert.equal(h.model.value,0);
  h.input.emit("pointerup",{clientX:162,clientY:102,pointerType:"touch"});assert.equal(h.model.value,.52);
  h.input.emit("pointerdown",{clientX:162,clientY:100,pointerType:"touch"});
  h.input.emit("pointerup",{clientX:163,clientY:101,pointerType:"touch"});assert.equal(h.model.value,.52);
  const v=harness();v.input.emit("pointerdown",{clientX:160,clientY:100,pointerType:"pen"});
  v.input.emit("pointerup",{clientX:163,clientY:125,pointerType:"pen"});assert.equal(v.model.value,0);assert.deepEqual(v.history,[0]);
});

test("two short real touch drags never infer reset",()=>{
  const h=harness({value:.4});
  for(let i=0;i<2;i++){
    h.input.emit("pointerdown",{clientX:150+i*10,pointerType:"touch"});
    h.input.emit("pointermove",{clientX:160+i*10,pointerType:"touch"});
    h.input.emit("pointerup",{clientX:160+i*10,pointerType:"touch"});
  }
  assert.equal(h.model.value,.6);assert.equal(h.counts().begins,2);assert.equal(h.counts().ends,2);
});

test("disabled or loading controls cannot write; pending movement is discarded",()=>{
  const h=harness();h.input.disabled=true;h.input.emit("pointerdown");h.input.emit("keydown",{key:"ArrowRight"});
  h.input.value=".5";h.input.emit("input");assert.equal(h.writes.length,0);assert.equal(Number(h.input.value),0);
  h.input.disabled=false;h.input.emit("pointerdown");h.input.emit("pointermove",{clientX:130});
  h.model.enabled=false;h.frame();h.input.emit("pointerup",{clientX:130});assert.equal(h.model.value,0);
  assert.equal(h.classes.has("range-dragging"),false);
});

test("photo/account/band identity changes discard a queued move before it can edit the new target",()=>{
  for(const cleanup of ["frame","sync","release"]){
    const h=harness();h.input.emit("pointerdown");h.input.emit("pointermove",{clientX:130});
    h.model.identity="photo:B";h.model.value=.75;
    if(cleanup==="frame")h.frame();else if(cleanup==="sync")h.sync();else h.input.emit("pointerup",{clientX:130});
    h.frame();assert.equal(h.model.value,.75);assert.equal(h.writes.length,0);assert.equal(h.frames.size,0);
  }
});

test("external undo/reset closes an active drag without resurrecting its old move or splitting later history",()=>{
  const h=harness();h.input.emit("pointerdown");h.input.emit("pointermove",{clientX:130});
  h.endEditorGesture();h.model.value=.5;h.sync();h.frame();assert.equal(h.model.value,.5);assert.equal(h.writes.length,0);
  h.input.emit("pointermove",{clientX:140});h.input.emit("pointerup",{clientX:140});assert.equal(h.model.value,.5);
  h.input.emit("pointerdown",{clientX:160});h.input.emit("pointermove",{clientX:170});h.input.emit("pointerup",{clientX:170});assert.equal(h.model.value,.6);
});

test("external undo while an arrow is held blocks repeats until a new physical key press",()=>{
  const h=harness();h.input.emit("keydown",{key:"ArrowRight"});h.input.emit("keydown",{key:"ArrowRight",repeat:true});
  h.endEditorGesture();h.model.value=0;h.sync();
  h.input.emit("keydown",{key:"ArrowRight",repeat:true});h.input.emit("keydown",{key:"ArrowRight",repeat:true});
  h.input.emit("keyup",{key:"ArrowRight"});assert.equal(h.model.value,0);
  h.input.emit("keydown",{key:"ArrowRight",repeat:false});h.input.emit("keyup",{key:"ArrowRight"});assert.equal(h.model.value,.01);
});

test("pointer cancellation discards unpainted movement, while lost capture/blur flush the latest move",()=>{
  const cancelled=harness();cancelled.input.emit("pointerdown");cancelled.input.emit("pointermove",{clientX:120});cancelled.frame();
  cancelled.input.emit("pointermove",{clientX:130});cancelled.input.emit("pointercancel",{clientX:130});cancelled.frame();
  assert.equal(cancelled.model.value,.1);assert.deepEqual(cancelled.history,[0,.1]);
  for(const end of ["lostpointercapture","blur"]){
    const h=harness();h.input.emit("pointerdown");h.input.emit("pointermove",{clientX:130});h.input.emit(end);h.frame();
    assert.equal(h.model.value,.2);assert.equal(h.frames.size,0);assert.equal(h.counts().ends,1);
  }
});

test("native input/change events still edit the model for assistive technology",()=>{
  const h=harness();h.input.value=".37";h.input.emit("input");assert.equal(h.model.value,.37);
  h.input.emit("change");assert.deepEqual(h.history,[0,.37]);
  h.input.emit("pointerdown",{clientX:147});h.input.value=".9";h.input.emit("input");
  assert.equal(h.model.value,.37,"native events cannot override an active captured pointer gesture");
  h.input.emit("pointerup",{clientX:147});
});

test("sync paints position, neutral-to-value fill, formatted accessibility text and native value",()=>{
  const h=harness({value:-.5});assert.equal(h.properties.get("--slider-position"),"25%");
  assert.equal(h.properties.get("--slider-neutral"),"50%");assert.equal(h.properties.get("--slider-fill-start"),"25%");
  assert.equal(h.properties.get("--slider-fill-end"),"50%");assert.equal(h.attributes.get("aria-valuetext"),"-0.5 EV");
  h.model.value=.5;h.sync();assert.equal(Number(h.input.value),.5);assert.equal(h.properties.get("--slider-fill-end"),"75%");
});

test("capture failure falls back to window release; destruction removes handlers and pending work",()=>{
  const h=harness({capture:false});h.input.emit("pointerdown");h.global("pointermove",{clientX:130});h.global("pointerup",{clientX:130});
  assert.equal(h.model.value,.2);h.input.emit("pointerdown");h.input.emit("pointermove",{clientX:150});
  h.binding.destroy();h.frame();assert.equal(h.model.value,.2);h.input.emit("pointerdown");assert.equal(h.frames.size,0);
});
