"use strict";

// Native ranges retain their focus, keyboard and assistive-technology semantics.
// Track presses select a position; dragging a thumb preserves its grab offset.
// Shift gives relative fine control. Touch/pen movement must establish horizontal
// intent before editing, so scrolling the panel does not change a photograph.
const grainRangeBindings = new WeakMap();

function bindRangeSlider(input,options){
  if(grainRangeBindings.has(input))return grainRangeBindings.get(input).public;
  if(!options || typeof options.getValue!=="function" || typeof options.setValue!=="function")
    throw new TypeError("a range slider needs getValue and setValue callbacks");
  const state={kind:null,identity:null,pointerId:null,lastX:0,startX:0,startY:0,
    touchPending:false,thumbGrab:false,grabOffset:0,trackLeft:0,travel:1,direction:1,
    shiftUsed:false,accumulator:0,pending:null,
    frame:null,keys:new Set(),writing:false,lastValue:Number(options.getValue()),captured:false};
  const listeners=[];
  const enabled=()=>!input.disabled && (!options.isEnabled || options.isEnabled());
  const identity=()=>options.identity?options.identity():null;
  const sameIdentity=()=>Object.is(state.identity,identity());
  const on=(target,type,handler,settings)=>{
    target.addEventListener(type,handler,settings);listeners.push([target,type,handler,settings]);
  };
  function limits(){
    const min=input.min!=="" && Number.isFinite(Number(input.min))?Number(input.min):0;
    const suppliedMax=input.max!=="" && Number.isFinite(Number(input.max))?Number(input.max):100;
    const max=Math.max(min,suppliedMax),any=input.step==="any";
    const suppliedStep=Number(input.step),step=suppliedStep>0 && Number.isFinite(suppliedStep)?suppliedStep:1;
    return {min,max,step,any,span:max-min};
  }
  function precision(value){
    const [number,exponent]=String(value).toLowerCase().split("e");
    return Math.max(0,Math.min(12,(number.split(".")[1]||"").length-Number(exponent||0)));
  }
  function legal(value){
    const l=limits(),clamped=Math.max(l.min,Math.min(l.max,value));
    if(l.any)return +clamped.toFixed(12);
    let ticks=Math.round((clamped-l.min)/l.step);
    ticks=Math.min(ticks,Math.floor((l.max-l.min)/l.step+1e-9));
    return +(l.min+ticks*l.step).toFixed(Math.max(precision(l.min),precision(l.step)));
  }
  function clearFrame(){
    if(state.frame!==null){cancelAnimationFrame(state.frame);state.frame=null;}
  }
  function finish(flush){
    if(!state.kind)return;
    if(flush && enabled() && sameIdentity())flushPointer();
    if(!state.kind)return;
    clearFrame();state.pending=null;
    const pointerId=state.pointerId,wasCaptured=state.captured;
    state.kind=null;state.pointerId=null;state.captured=false;state.keys.clear();
    input.classList.remove("range-dragging","range-fine");
    if(options.endGesture)options.endGesture();
    if(wasCaptured && pointerId!==null){
      try{input.releasePointerCapture(pointerId);}catch(error){}
    }
  }
  function valid(){
    if(state.kind && (!enabled() || !sameIdentity())){finish(false);sync();return false;}
    return enabled();
  }
  function start(kind){
    finish(true);
    if(!enabled())return false;
    if(options.beginGesture)options.beginGesture();
    state.kind=kind;state.identity=identity();state.lastValue=Number(options.getValue());
    return true;
  }
  function publish(value,metadata){
    if(!valid() || !Number.isFinite(value))return;
    const next=legal(value),previous=Number(options.getValue());
    if(next!==previous){
      state.writing=true;
      try{options.setValue(next,metadata);}
      catch(error){finish(false);throw error;}
      finally{state.writing=false;}
    }
    state.lastValue=Number(options.getValue());
    sync();
  }
  function flushPointer(inAnimationFrame=false){
    clearFrame();
    if(state.kind!=="pointer" || state.pending===null)return;
    const pending=state.pending;state.pending=null;
    publish(pending,inAnimationFrame?{inAnimationFrame:true}:undefined);
  }
  function thumbWidth(){
    if(typeof getComputedStyle!=="function")return 20;
    const value=parseFloat(getComputedStyle(input).getPropertyValue("--slider-thumb-size"));
    return Number.isFinite(value)&&value>=0?value:20;
  }
  function clamp(value){const l=limits();return Math.max(l.min,Math.min(l.max,value));}
  function absoluteValue(x){
    const l=limits(),position=(x-state.trackLeft-state.grabOffset)/state.travel;
    return clamp(l.min+(state.direction===1?position:1-position)*l.span);
  }
  function queuePointer(value){
    state.accumulator=clamp(value);state.pending=legal(state.accumulator);
    if(state.frame===null)state.frame=requestAnimationFrame(()=>{state.frame=null;flushPointer(true);});
  }
  function establishTouchIntent(event){
    if(!state.touchPending)return true;
    const dx=Math.abs(Number(event.clientX)-state.startX),dy=Math.abs(Number(event.clientY)-state.startY);
    if(dy>=6 && dy>=dx){finish(false);sync();return false;}
    if(dx<6 || dx<=dy)return false;
    state.touchPending=false;return true;
  }
  function movePointer(event){
    if(state.kind!=="pointer" || event.pointerId!==state.pointerId || !valid())return;
    const x=Number(event.clientX);if(!Number.isFinite(x))return;
    if(!establishTouchIntent(event))return;
    const delta=x-state.lastX;state.lastX=x;if(!delta)return;
    const l=limits();
    // Once fine control has been used, retain relative deltas through release
    // so toggling Shift never snaps back to the absolute track position.
    state.shiftUsed=state.shiftUsed || !!event.shiftKey;
    queuePointer(state.shiftUsed?state.accumulator+
      state.direction*delta*l.span/state.travel*(event.shiftKey?.1:1):absoluteValue(x));
    input.classList.toggle("range-fine",!!event.shiftKey);
  }
  function pointerDown(event){
    if(!enabled() || event.isPrimary===false || (event.button!==undefined && event.button!==0))return;
    if(state.kind==="pointer")return;
    event.preventDefault();
    finish(true);
    try{input.focus({preventScroll:true});}catch(error){input.focus();}
    if(!start("pointer"))return;
    state.pointerId=event.pointerId;state.lastX=Number(event.clientX);
    state.startX=state.lastX;state.startY=Number(event.clientY)||0;
    state.accumulator=Number(options.getValue());state.pending=null;
    const rect=input.getBoundingClientRect(),thumb=thumbWidth(),l=limits();
    state.trackLeft=(Number(rect.left)||0)+thumb/2;state.travel=Math.max(1,rect.width-thumb);
    state.direction=typeof getComputedStyle==="function" && getComputedStyle(input).direction==="rtl"?-1:1;
    const position=l.span?(state.accumulator-l.min)/l.span:0;
    const center=state.trackLeft+(state.direction===1?position:1-position)*state.travel;
    state.thumbGrab=Math.abs(state.startX-center)<=thumb/2;
    state.grabOffset=state.thumbGrab?state.startX-center:0;
    state.touchPending=event.pointerType==="touch" || event.pointerType==="pen";
    state.shiftUsed=!!event.shiftKey;
    input.classList.add("range-dragging");
    input.classList.toggle("range-fine",!!event.shiftKey);
    try{input.setPointerCapture(event.pointerId);state.captured=true;}catch(error){state.captured=false;}
    if(!state.touchPending && !state.thumbGrab && !state.shiftUsed)queuePointer(absoluteValue(state.startX));
  }
  function pointerUp(event){
    if(state.kind!=="pointer" || event.pointerId!==state.pointerId)return;
    movePointer(event);
    if(state.kind!=="pointer")return;
    if(state.touchPending){
      const dx=Math.abs(Number(event.clientX)-state.startX),dy=Math.abs(Number(event.clientY)-state.startY);
      // A true tap selects the track only on release. Thumb and Shift taps
      // retain the value, and ambiguous/vertical movement never edits.
      if(dx<6 && dy<6 && !state.thumbGrab && !state.shiftUsed)queuePointer(absoluteValue(Number(event.clientX)));
    }
    finish(true);sync();
  }
  function pointerCancel(event){
    if(state.kind!=="pointer" || event.pointerId!==state.pointerId)return;
    // Native touch scrolling may cancel a range gesture. Keep already shown
    // edits but discard an unpainted horizontal movement from that scroll.
    finish(false);sync();
  }
  function sync(){
    if(state.kind && (!enabled() || !sameIdentity()))finish(false);
    const value=Number(options.getValue()),l=limits();
    if(!Number.isFinite(value))return;
    if(state.kind && !state.writing && value!==state.lastValue){
      // Undo/reset has closed the editor's history gesture. Cancel this drag
      // or held key too, rather than creating per-frame undo entries afterward.
      finish(false);
    }
    state.lastValue=value;input.value=String(value);
    const suppliedNeutral=typeof options.neutral==="function"?options.neutral():options.neutral;
    const neutral=Number.isFinite(Number(suppliedNeutral))?Number(suppliedNeutral):l.min;
    const percent=n=>l.span?Math.max(0,Math.min(100,(n-l.min)/l.span*100)):0;
    const position=percent(value),rest=percent(neutral);
    const css=n=>Math.round(n*10000)/10000+"%";
    input.style.setProperty("--slider-position",css(position));
    input.style.setProperty("--slider-neutral",css(rest));
    input.style.setProperty("--slider-fill-start",css(Math.min(position,rest)));
    input.style.setProperty("--slider-fill-end",css(Math.max(position,rest)));
    if(options.formatValue)input.setAttribute("aria-valuetext",String(options.formatValue(value)));
  }
  const adjustmentKeys=new Set(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","PageUp","PageDown","Home","End"]);
  function keyDown(event){
    if(!adjustmentKeys.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || !enabled())return;
    event.preventDefault();
    // Undo, a target change or blur may have cancelled a still-held key.
    // Ignore its automatic repeats until another physical key press arrives.
    if(event.repeat && state.kind!=="keyboard")return;
    if(!valid())return;
    if(state.kind!=="keyboard" && !start("keyboard"))return;
    state.keys.add(event.key);
    const l=limits(),step=l.any?(l.span||1)/(event.shiftKey?1000:100):l.step;
    let next=Number(options.getValue());
    if(event.key==="Home")next=l.min;
    else if(event.key==="End")next=l.max;
    else{
      const amount=event.key.startsWith("Page")?Math.max(step*10,l.span*.1):step;
      const direction=["ArrowRight","ArrowUp","PageUp"].includes(event.key)?1:-1;
      next+=direction*amount;
    }
    // For a stepped range, Shift+arrow retains its smallest legal quantum;
    // Shift drag gives finer pointer sensitivity without hidden fractional edits.
    publish(next);
  }
  function keyUp(event){
    if(state.kind!=="keyboard" || !state.keys.has(event.key))return;
    state.keys.delete(event.key);if(!state.keys.size){finish(true);sync();}
  }
  function nativeInput(){
    if(state.writing)return;
    if(!valid()){sync();return;}
    if(state.kind==="pointer"){sync();return;}
    const value=Number(input.value);if(!Number.isFinite(value)){sync();return;}
    if(!state.kind && !start("native"))return;
    publish(value);
  }
  function nativeChange(){
    // Browser change events generated by repeated arrow keys must not split
    // the gesture; keyup (or blur) owns its completion.
    if(state.kind==="pointer" || state.kind==="keyboard")return;
    if(!state.kind && Number(input.value)!==Number(options.getValue()))nativeInput();
    finish(true);sync();
  }
  on(input,"pointerdown",pointerDown);
  on(input,"pointermove",movePointer);
  on(input,"pointerup",pointerUp);
  on(input,"pointercancel",pointerCancel);
  on(input,"lostpointercapture",event=>{
    if(state.kind==="pointer" && event.pointerId===state.pointerId){finish(true);sync();}
  });
  on(input,"keydown",keyDown);on(input,"keyup",keyUp);
  on(input,"input",nativeInput);on(input,"change",nativeChange);
  on(input,"blur",()=>{finish(true);sync();});
  if(typeof globalThis.addEventListener==="function"){
    on(globalThis,"pointermove",event=>{if(state.kind==="pointer" && !state.captured)movePointer(event);});
    on(globalThis,"pointerup",pointerUp);on(globalThis,"pointercancel",pointerCancel);
    on(globalThis,"blur",()=>{finish(true);sync();});
  }
  const binding={sync,public:{sync,cancel:()=>{finish(false);sync();},destroy:()=>{
    finish(false);for(const [target,type,handler,settings] of listeners)target.removeEventListener(type,handler,settings);
    grainRangeBindings.delete(input);
  }}};
  grainRangeBindings.set(input,binding);sync();return binding.public;
}

function syncRangeSlider(input){
  const binding=grainRangeBindings.get(input);if(binding)binding.sync();
}
