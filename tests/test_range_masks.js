"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const read = file => fs.readFileSync(path.join(__dirname,"..",file),"utf8");
const near = (actual,want,amount=.001) => assert.ok(Math.abs(actual-want)<=amount,`${actual} differs from ${want}`);
const modulo = value => value-Math.floor(value);

function signal([r,g,b]){
  const high=Math.max(r,g,b),low=Math.min(r,g,b),span=Math.max(high-low,.00001);
  const sector=high===r ? (g-b)/span : high===g ? 2+(b-r)/span : 4+(r-g)/span;
  const t=Math.min(1,Math.max(0,(high-low-.005)/.035));
  return [.2126*r+.7152*g+.0722*b,modulo(sector/6),t*t*(3-2*t)];
}

function packedGrid(w,h,color){
  const packed=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const [l,hue,chroma]=signal(color(x,y)),lc=Math.round(l*4095),hc=Math.round(hue*4095);
    const i=4*((h-1-y)*w+x);
    packed.set([lc>>4,hc>>4,(lc&15)*16+(hc&15),Math.round(chroma*255)],i);
  }
  return {width:w,height:h,packed};
}

function harness(width=4,height=3,color=()=>[.5,.5,.5]){
  const gl={}, parameters={},events={};
  const names=["DRAW_FRAMEBUFFER_BINDING","READ_FRAMEBUFFER_BINDING","RENDERBUFFER_BINDING","CURRENT_PROGRAM",
    "VIEWPORT","DITHER","FRAMEBUFFER","RENDERBUFFER","RGBA8","COLOR_ATTACHMENT0","FRAMEBUFFER_COMPLETE",
    "DRAW_FRAMEBUFFER","READ_FRAMEBUFFER","TRIANGLES","RGBA","UNSIGNED_BYTE"];
  names.forEach(k=>gl[k]=k);
  const otherProgram={},priorDraw={},priorRead={},priorRB={};
  Object.assign(parameters,{CURRENT_PROGRAM:otherProgram,DRAW_FRAMEBUFFER_BINDING:priorDraw,READ_FRAMEBUFFER_BINDING:priorRead,
    RENDERBUFFER_BINDING:priorRB,VIEWPORT:[14,23,123,456]});
  const state={dither:true,reads:0,mode:0,complete:true,renderCount:0,fbDeletes:0,rbDeletes:0};
  const prog={},rangeSample={},rangeWindow={};
  Object.assign(gl,{
    getParameter:k=>parameters[k],isContextLost:()=>false,isEnabled:()=>state.dither,
    createFramebuffer:()=>({}),createRenderbuffer:()=>({}),
    bindFramebuffer:(which,target)=>{
      if(which===gl.FRAMEBUFFER || which===gl.DRAW_FRAMEBUFFER)parameters.DRAW_FRAMEBUFFER_BINDING=target;
      if(which===gl.FRAMEBUFFER || which===gl.READ_FRAMEBUFFER)parameters.READ_FRAMEBUFFER_BINDING=target;
    },
    bindRenderbuffer:(which,target)=>{parameters.RENDERBUFFER_BINDING=target;},
    renderbufferStorage(){},framebufferRenderbuffer(){},
    checkFramebufferStatus:()=>state.complete?gl.FRAMEBUFFER_COMPLETE:0,
    viewport:(...values)=>{parameters.VIEWPORT=values;},disable:()=>{state.dither=false;},enable:()=>{state.dither=true;},
    useProgram:p=>{parameters.CURRENT_PROGRAM=p;},uniform1f:(location,value)=>{
      assert.equal(location,rangeSample);assert.equal(parameters.CURRENT_PROGRAM,prog);state.mode=value;
    },
    uniform4f:(location,...window)=>{assert.equal(location,rangeWindow);state.window=window;},
    drawArrays:()=>{assert.equal(state.mode,1);assert.equal(state.dither,false);state.renderCount++;},
    readPixels:(x,y,w,h,format,type,buffer)=>{
      state.reads++;
      if(state.failRead)throw Error("readback failed");
      const [left,top,spanX,spanY]=state.window;
      buffer.set(packedGrid(w,h,(sx,sy)=>color(Math.floor((left+(sx+.5)*spanX/w)*width),
        Math.floor((top+(sy+.5)*spanY/h)*height))).packed);
    },
    deleteFramebuffer:()=>state.fbDeletes++,deleteRenderbuffer:()=>state.rbDeletes++
  });
  const c=vm.createContext({gl,active:{prog,uni:{rangeSample,rangeWindow}},current:{id:"photo"},db:{},imageLoading:false,
    exportBusy:false,imageLoadGeneration:1,cv:{width,height},addEventListener:(name,fn)=>{events[name]=fn;}});
  vm.runInContext(read("mask-range.js"),c);
  function restored(){
    assert.equal(parameters.CURRENT_PROGRAM,otherProgram);
    assert.equal(parameters.DRAW_FRAMEBUFFER_BINDING,priorDraw);
    assert.equal(parameters.READ_FRAMEBUFFER_BINDING,priorRead);
    assert.equal(parameters.RENDERBUFFER_BINDING,priorRB);
    assert.deepEqual(parameters.VIEWPORT,[14,23,123,456]);
    assert.equal(state.dither,true);assert.equal(state.mode,0);
    assert.equal(state.fbDeletes,state.rbDeletes);
  }
  return {range:vm.runInContext("GrainRangeMask",c),state,c,events,restored};
}

test("LDR and RAW use the same pre-local range signal for the picker and the saved effect",()=>{
  const src=read("editor.js"),from=src.indexOf("vec3 rangeSignal("),draw=src.indexOf("void main(){",from);
  const transform=src.slice(from,draw),select=src.slice(draw,src.indexOf("vec3 c = fetchSharpened",draw));
  assert.match(transform,/clamp\(linearToSrgb\(max\(linear,0\.0\)\),\s*0\.0,\s*1\.0\)/);
  assert.match(transform,/dot\(base,LUMA\),fract\(hue\/6\.0\),smoothstep\(0\.005,0\.04,hi-lo\)/);
  assert.match(select,/if \(u_rangeSample > 0.5\)\{\s*vec3 signal = rangeSignal\(fetchLinear\(/);
  assert.ok(select.indexOf("u_rangeSample")<select.indexOf("displayTransform(c0)"));
  assert.match(src.slice(draw),/vec3 c0 = fetchLinear\(v_uv\);[\s\S]*vec3 signal = rangeSignal\(c0\)/);
  assert.match(src,/programs\.ldr = build\(FRAG\("ldr"\), editUniforms\)/);
  assert.match(src,/programs\.raw = build\(FRAG\("raw"\), editUniforms\)/);
});

test("readback preserves separate framebuffer, program, viewport and dither state on success or failure",()=>{
  const h=harness(3,2,(x,y)=>y===0?[1,0,0]:[0,0,1]);
  const data=h.range.capture();h.restored();
  near(h.range.fit("hue",data,[.4,0]).center,0);
  near(h.range.fit("hue",data,[.4,1]).center,2/3);
  assert.equal(h.range.capture(),data);assert.equal(h.state.reads,1);
  h.c.imageLoadGeneration++;h.state.complete=false;
  assert.equal(h.range.capture(),null);h.restored();
  h.state.complete=true;h.state.failRead=true;
  assert.throws(()=>h.range.capture(),/readback failed/);h.restored();
  h.state.failRead=false;assert.notEqual(h.range.capture(),data);
  const reads=h.state.reads;h.events["grain:library-locked"]();h.range.capture();assert.equal(h.state.reads,reads+1);
  h.c.exportBusy=true;assert.equal(h.range.capture(),null);
});

test("hue wraps across red, ignores grays crossed by a drag and gives no result on an achromatic click",()=>{
  const {range}=harness(),colors=[[1,0,.18],[.5,.5,.5],[.51,.52,.5],[1,.18,0],[0,1,0]];
  const s=packedGrid(5,1,x=>colors[x]);
  const red=range.fit("hue",s,[0,.5],[.79,.5]);
  near(Math.min(red.center,1-red.center),0);assert.ok(red.width>.06 && red.width<.1);
  near(range.fit("hue",s,[.79,.5],[0,.5]).width,red.width);
  const m={...red,feather:.6,invert:true};
  assert.ok(range.coverage("hue",s,.01,.5,m)>.45);
  assert.equal(range.coverage("hue",s,.35,.5,m),0);
  assert.equal(range.coverage("hue",s,.99,.5,m),0);
  assert.equal(range.fit("hue",s,[.35,.5]),null);
  assert.equal(range.fit("hue",s,[.5,.5]),null);
  const click=range.fit("hue",s,[0,0]);assert.ok(click.width>0 && click.width<.06);
  const faint=packedGrid(1,1,()=>[.525,.5,.5]),confidence=signal([.525,.5,.5])[2];
  near(range.coverage("hue",faint,.5,.5,{center:0,width:.05,feather:1}),confidence,.003);
});

test("luminance follows the entire segment, including a cell clipped by a shallow diagonal",()=>{
  const {range}=harness(),s=packedGrid(3,2,(x,y)=>x===1&&y===0?[1,1,1]:[.1,.1,.1]);
  const start=[.01,.30],end=[.99,.75],m=range.fit("luminance",s,start,end);
  near(m.center,.55);assert.ok(m.width>.5);
  const reverse=range.fit("luminance",s,end,start);near(reverse.center,m.center);near(reverse.width,m.width);
  const click=range.fit("luminance",s,[.99,.99]);near(click.center,.1);assert.ok(click.width>=.03);
  const narrow={...click,feather:.55};assert.equal(range.coverage("luminance",s,.99,.99,narrow),1);
  assert.equal(range.coverage("luminance",s,.5,.01,narrow),0);
  assert.equal(range.coverage("luminance",s,-1,0,narrow),0);
  assert.equal(range.fit("luminance",s,[NaN,0],end),null);
});

test("a single native pixel remains pickable above the overview resolution and repeated drags reuse its tile",()=>{
  const h=harness(4000,2,(x,y)=>x===1754&&y===1?[0,1,0]:[.5,.5,.5]),s=h.range.capture();
  assert.ok(s.width<4000);assert.equal(h.state.reads,1);
  const point=[1754.5/4000,.75],result=h.range.fit("hue",s,point);
  near(result.center,1/3);assert.equal(h.state.reads,2);
  assert.equal(h.range.coverage("hue",s,...point,{...result,feather:.5}),1);
  assert.equal(h.range.coverage("hue",s,1755.5/4000,.75,{...result,feather:.5}),0);
  const extended=h.range.fit("hue",s,point,[1758.5/4000,.75]);
  near(extended.center,1/3);assert.equal(h.state.reads,2);
  assert.equal(h.range.fit("hue",s,[1754.5/4000,.25]),null);
  h.restored();
});
