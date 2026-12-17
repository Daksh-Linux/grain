"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");
const tools=fs.readFileSync(path.join(root,"tools.js"),"utf8");
const normalization=fs.readFileSync(path.join(root,"editor.js"),"utf8").split("/* ---------------------------------------------------------------- state")[0];
const history=fs.readFileSync(path.join(root,"recovery.js"),"utf8").split("function readLocalEditRecord")[0];

function pixels(groups){
  const values=[];
  for(const [count,value,alpha=255] of groups)for(let n=0;n<count;n++){
    const rgb=Array.isArray(value)?value:[value,value,value];values.push(...rgb,alpha);
  }
  return new Uint8ClampedArray(values);
}
function calculation(data){
  const context=vm.createContext({document:{createElement:()=>({})},pixels:data});
  vm.runInContext(tools,context);
  return JSON.parse(vm.runInContext("JSON.stringify(calculateAutoLight(pixels))",context));
}
function harness({raw=true,data=pixels([[100,40]]),readError=false,renderError=false,stale=false}={}){
  const elements=new Map(),renders=[],reads=[],draws=[],messages=[];
  let context,saves=0;
  const element=()=>({value:"0",disabled:false,hidden:false});
  for(const name of ["raw-profile","raw-profile-controls","btn-auto-light",
    "mixer-0","mixer-1","mixer-2","mixer-value-0","mixer-value-1","mixer-value-2"])elements.set("#"+name,element());
  const cv={width:6000,height:4000};
  const document={activeElement:null,querySelectorAll:()=>[],createElement:()=>({width:0,height:0,getContext(){
    const canvas=this;
    return {drawImage:(source,x,y,width,height)=>draws.push({source,width,height}),getImageData:(x,y,width,height)=>{
      reads.push({width,height,canvasWidth:canvas.width,canvasHeight:canvas.height});
      if(readError)throw new Error("synthetic sample failure");return {data};
    }};
  }})};
  context=vm.createContext({console,document,$:name=>elements.get(name),cv,
    current:{id:"photo",raw},db:{name:"grain-disposable-test"},imageLoading:false,exportBusy:false,
    imageLoadGeneration:1,libraryGeneration:1,bypass:true,debugMask:true,
    render:()=>renders.push({scheduled:true}),renderNow:()=>{
      renders.push(JSON.parse(vm.runInContext("JSON.stringify({bypass,debugMask,profile:edits.rawProfile})",context)));
      if(renders.length===1 && stale){
        context.current={id:"changed",raw};context.imageLoadGeneration++;
        vm.runInContext("edits=freshEdits({rawProfile:'classic',exposure:-.2,saturation:.66})",context);
      }
      if(renders.length===1 && renderError)throw new Error("synthetic renderer failure");
    },queueSave:()=>{saves++;vm.runInContext("recordEditHistory()",context);},
    syncPanel(){context.syncExtraTools();},uploadCurve(){},paintCurve(){},updateHistoryButtons(){},dispatchEvent(){},
    CustomEvent:function(){},status:(message,kind)=>messages.push({message,kind})});
  vm.runInContext(normalization,context);vm.runInContext(history,context);vm.runInContext(tools,context);
  vm.runInContext(`edits=freshEdits({rawProfile:"classic",exposure:.4,contrast:.6,highlights:.3,shadows:-.2,
    whites:.1,blacks:-.5,vibrance:.2,saturation:.15,clarity:.1,geometry:{crop:[0,0,.5,.5]}});
    resetHistory(current.id,edits);extraToolsReady=true;syncExtraTools();`,context);
  return {context,elements,cv,renders,reads,draws,messages,saves:()=>saves,
    edits:()=>JSON.parse(vm.runInContext("JSON.stringify(edits)",context)),
    history:()=>JSON.parse(vm.runInContext("JSON.stringify(activeHistory())",context)),
    run:code=>vm.runInContext(code,context)};
}

test("dark photographs receive bounded exposure and gentle shadows without a contrast S-curve",()=>{
  const edit=calculation(pixels([[100,35]]));
  assert.ok(edit.exposure>1 && edit.exposure<=1.5);assert.ok(edit.shadows>0 && edit.shadows<=.28);
  assert.equal(edit.highlights,0);assert.equal(edit.contrast,0);assert.equal(edit.whites,0);assert.equal(edit.blacks,0);
  assert.equal(Object.hasOwn(edit,"saturation"),false);assert.equal(Object.hasOwn(edit,"vibrance"),false);
});
test("a mixed dark subject and bright background uses highlight headroom and shadow lift",()=>{
  const edit=calculation(pixels([[80,36],[20,230]]));
  assert.ok(edit.exposure>=0 && edit.exposure<.5);assert.ok(edit.highlights<0 && edit.highlights>=-.35);
  assert.ok(edit.shadows>0 && edit.shadows<=.28);assert.equal(edit.contrast,0);
});
test("high-key and clipped samples stay finite and avoid large automatic darkening",()=>{
  for(const value of [220,255]){
    const edit=calculation(pixels([[100,value]]));
    assert.ok(edit.exposure>=-.35 && edit.exposure<=0);assert.equal(edit.shadows,0);
    assert.ok(edit.highlights>=-.35 && edit.highlights<=0);
    assert.ok(Object.values(edit).every(Number.isFinite));
  }
  const black=calculation(pixels([[100,0]]));assert.equal(black.exposure,1.5);assert.ok(black.shadows<=.28);
});
test("transparent pixels and tiny clipped outliers do not dominate robust metering",()=>{
  assert.deepEqual(calculation(pixels([[100,100],[100,255,0],[100,0,0]])),calculation(pixels([[100,100]])));
  const lamp=calculation(pixels([[99,40],[1,255]])),window=calculation(pixels([[80,40],[20,255]]));
  assert.equal(lamp.exposure,1.5);assert.ok(window.exposure<=.15);assert.ok(window.highlights<0);
  assert.throws(()=>calculation(pixels([[100,50,0]])),/no visible pixels/);
});
test("RAW Auto Light samples Natural clean pixels at <=256px, restores flags, and commits one undo",()=>{
  const h=harness(),before=h.edits();h.run("applyAutoLight()");
  assert.deepEqual(h.renders.slice(0,2),[
    {bypass:true,debugMask:false,profile:"natural"},{bypass:true,debugMask:true,profile:"classic"}]);
  assert.deepEqual(h.reads,[{width:256,height:171,canvasWidth:256,canvasHeight:171}]);
  assert.equal(h.draws[0].source,h.cv);assert.equal(h.context.bypass,true);assert.equal(h.context.debugMask,true);
  assert.equal(h.edits().rawProfile,"natural");assert.equal(h.edits().contrast,0);assert.ok(h.edits().exposure>0);
  assert.equal(h.edits().saturation,before.saturation);assert.equal(h.edits().clarity,before.clarity);
  assert.deepEqual(h.edits().geometry,before.geometry);assert.equal(h.history().index,1);assert.equal(h.saves(),1);
  h.run("applyAutoLight()");assert.equal(h.history().index,1,"repeating the same suggestion creates no duplicate undo state");
  h.run("moveEditHistory(-1)");assert.deepEqual(h.edits(),before);
});
test("JPEG Auto Light preserves its profile and non-light edits",()=>{
  const h=harness({raw:false}),before=h.edits();h.run("applyAutoLight()");
  assert.equal(h.edits().rawProfile,"classic");assert.equal(h.history().index,1);
  for(const name of ["vibrance","saturation","clarity","curve","hsl","geometry"])assert.deepEqual(h.edits()[name],before[name]);
  assert.equal(h.elements.get("#raw-profile-controls").hidden,true);
});
test("sample and renderer errors restore the selected profile and rendering without autosave",()=>{
  for(const options of [{readError:true},{renderError:true}]){
    const h=harness(options),before=h.edits();h.run("applyAutoLight()");
    assert.deepEqual(h.edits(),before);assert.equal(h.context.bypass,true);assert.equal(h.context.debugMask,true);
    assert.equal(h.renders.length,2);assert.equal(h.renders[1].profile,"classic");
    assert.equal(h.saves(),0);assert.equal(h.history().index,0);assert.equal(h.messages.at(-1).kind,"err");
    assert.equal(h.elements.get("#btn-auto-light").disabled,false);
  }
});
test("profile changes are discrete undoable edits and both light controls honor load/export/account guards",()=>{
  const h=harness();h.run("setRAWProfile('natural')");assert.equal(h.history().index,1);assert.equal(h.saves(),1);
  assert.equal(h.elements.get("#raw-profile").value,"natural");h.run("setRAWProfile('natural')");assert.equal(h.saves(),1);
  for(const guard of ["imageLoading","exportBusy"]){
    h.context[guard]=true;h.run("syncLightTools();setRAWProfile('classic');applyAutoLight()");
    assert.equal(h.elements.get("#raw-profile").disabled,true);assert.equal(h.elements.get("#btn-auto-light").disabled,true);
    assert.equal(h.saves(),1);h.context[guard]=false;
  }
  h.context.current.raw=false;h.run("syncLightTools();setRAWProfile('classic')");assert.equal(h.edits().rawProfile,"natural");
  assert.equal(h.elements.get("#raw-profile-controls").hidden,true);
  h.context.db=null;h.run("syncLightTools();applyAutoLight()");assert.equal(h.saves(),1);assert.equal(h.elements.get("#btn-auto-light").disabled,true);
});
test("a target change during sampling cannot apply the old source suggestion",()=>{
  const h=harness({stale:true});h.context.previousOwner=h.run("edits");h.run("applyAutoLight()");
  assert.equal(h.edits().rawProfile,"classic");assert.equal(h.edits().exposure,-.2);assert.equal(h.edits().saturation,.66);
  assert.equal(h.context.previousOwner.rawProfile,"classic","restoration belongs to the sampled owner");
  assert.equal(h.saves(),0);assert.equal(h.context.current.id,"changed");
  assert.equal(h.context.bypass,false);assert.equal(h.context.debugMask,false);
});
