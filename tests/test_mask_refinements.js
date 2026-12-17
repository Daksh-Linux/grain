"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs"),path=require("node:path");
const folder=path.join(__dirname,".."),read=file=>fs.readFileSync(path.join(folder,file),"utf8");
let canvas;
try {canvas=require(process.env.GRAIN_CANVAS_MODULE || "@napi-rs/canvas");} catch {}

function harness(){
  const c=vm.createContext({btoa,atob,Blob,TextEncoder,TextDecoder,document:{createElement:()=>canvas.createCanvas(1,1)}});
  for(const f of ["mask-drawing.js","mask-refinement.js"])vm.runInContext(read(f),c);
  return {c,brush:vm.runInContext("GrainBrushMask",c),refine:vm.runInContext("GrainMaskRefinements",c)};
}
const stroke=(brush,erase,strength,points=[[.5,.5]])=>({path:brush.pack(points),radius:.15,feather:0,strength,erase});
function coverage(ends,base,i){return (ends.low[i]+base*(ends.high[i]-ends.low[i]))/255;}

test("ordered paint and erase refine any starting coverage and leave untouched locations unchanged",{skip:!canvas},()=>{
  const {brush,refine}=harness(),add=stroke(brush,false,.5),erase=stroke(brush,true,.25);
  const side=96,center=48*side+48,outside=4*side+6;
  const both=refine.preview([add,erase],side,side),reverse=refine.preview([erase,add],side,side);
  for(const base of [0,.25,.5,.7,1]){
    assert.ok(Math.abs(coverage(both,base,center)-(.5+.5*base)*.75)<.012);
    assert.ok(Math.abs(coverage(reverse,base,center)-(.5+.5*.75*base))<.012);
    assert.equal(coverage(both,base,outside),base);
  }
  const weak=refine.preview([{...add,feather:1,strength:.01}],side,side);
  assert.ok(weak.low[center]>=1 && weak.low[center]<=3);
  const soft=refine.preview([{...erase,strength:1,feather:1}],side,side);
  assert.ok(soft.high[center]<10 && soft.high[center+8]>100 && soft.high[center+8]<220);
});

test("paint increases and erase reduces an inverted visible mask, while subsequent inversion flips the saved result",{skip:!canvas},()=>{
  const {brush,refine}=harness(),base=.7,i=40*80+40;
  for(const invert of [false,true])for(const erase of [false,true]){
    const m={invert},requested=stroke(brush,erase,.6),stored=refine.forMask(m,requested);
    assert.equal(stored.erase,erase!==invert);assert.equal(requested.erase,erase);
    const output=coverage(refine.preview([stored],80,80),base,i);
    const displayed=invert?1-output:output,initial=invert?1-base:base;
    const expected=erase?initial*.4:initial*.4+.6;
    assert.ok(Math.abs(displayed-expected)<.012);
    assert.ok(Math.abs((invert?output:1-output)-(1-expected))<.012);
  }
});

test("refinements survive edit snapshots and backup/restore with limits and defaults for older edits",async()=>{
  const {c,brush}=harness(),editor=read("editor.js");
  vm.runInContext(editor.slice(0,editor.indexOf("const $ =")),c);vm.runInContext(read("recovery.js"),c);
  const add=stroke(brush,false,.23);
  const masks=["linear","radial","hue","luminance","person","sky-color","region"].map(shape=>({
    shape,alpha:"A".repeat(6144),invert:true,exposure:.5,refinements:[{path:"?"},add]
  }));
  const saved=c.freshEdits({masks}),old=c.freshEdits({masks:[{shape:"linear"}]});
  assert.equal(old.masks[0].refinements,undefined);
  assert.equal(c.freshEdits({masks:[{shape:"linear",refinements:[{path:"bad"}]}]}).masks[0].refinements,undefined);
  for(const m of saved.masks){assert.equal(m.refinements.length,1);assert.equal(m.refinements[0].path,add.path);}
  const photo={id:"p",raw:false,name:"photo.jpg",w:10,h:6};
  const backup=c.buildLibraryBackup({photos:[photo],sources:[{id:"p",blob:new Blob(["source"])}],edits:[{id:"p",...saved}]});
  const restored=(await c.parseLibraryBackup(backup))[0].edits;
  assert.equal(JSON.stringify(restored.masks),JSON.stringify(saved.masks));
  masks[0].refinements[1].strength=.9;assert.equal(saved.masks[0].refinements[0].strength,.23);
  assert.equal(c.freshEdits({masks:[{shape:"linear",refinements:Array(110).fill(add)}]}).masks[0].refinements.length,brush.strokeLimit);
  assert.equal(c.freshEdits({masks:[{shape:"brush",strokes:[add],refinements:[add]}]}).masks[0].refinements,undefined);
});

test("GPU layers use compact RG endpoints on texture 7, survive resizing for export and release on reset",{skip:!canvas},()=>{
  const {brush,refine}=harness(),uploads=[],sizes=[],deleted=[];
  let texture=0,alignment=4;
  const gl={TEXTURE0:33984,TEXTURE_2D_ARRAY:1,RG8:2,RG:3,UNSIGNED_BYTE:4,UNPACK_ALIGNMENT:5,
    activeTexture:t=>{texture=t;},getParameter:()=>alignment,pixelStorei:(_,v)=>{alignment=v;},
    createTexture:()=>({}),isContextLost:()=>false,deleteTexture:t=>deleted.push(t),bindTexture(){},texParameteri(){},
    texStorage3D(_t,_levels,format,w,h,depth){assert.equal(format,this.RG8);sizes.push([w,h,depth]);},
    texSubImage3D(_target,_level,_x,_y,layer,w,h,_d,format,_type,data){
      assert.equal(texture,this.TEXTURE0+7);assert.equal(alignment,1);assert.equal(format,this.RG);
      uploads.push({layer,w,h,data});
    }};
  const paint=stroke(brush,false,.7),erase=stroke(brush,true,.6);
  const masks=[{shape:"brush",strokes:[erase]},{shape:"hue",refinements:[paint]},{shape:"region"},{shape:"person",refinements:[erase]}];
  const indices=Array.from(refine.upload(gl,masks,100,50));assert.deepEqual(indices,[-1,0,-1,1]);
  assert.deepEqual(sizes[0],[100,50,2]);assert.equal(uploads.length,2);
  const i=2*(25*100+50),data=uploads[0].data;
  assert.ok(data[i]>171 && data[i]<182 && data[i+1]===255);
  assert.ok(uploads[1].data[i]===0 && uploads[1].data[i+1]<110);
  masks[1].invert=true;refine.upload(gl,masks,100,50);assert.equal(uploads.length,2);
  masks[3].refinements[0]={...erase,strength:.2};refine.upload(gl,masks,100,50);
  assert.equal(uploads.length,3);assert.equal(uploads[2].layer,1);
  refine.upload(gl,masks,200,100);assert.deepEqual(sizes.at(-1),[200,100,2]);assert.equal(uploads.length,5);
  refine.upload(gl,masks,100,50);assert.deepEqual(sizes.at(-1),[100,50,2]);
  refine.release(gl);refine.upload(gl,[],1,1);assert.deepEqual(sizes.at(-1),[1,1,1]);
  assert.ok(deleted.length>=3);assert.equal(texture,gl.TEXTURE0);assert.equal(alignment,4);
});

test("undo and redo restore a single refinement without changing its mask, siblings or inversion",()=>{
  const {c,brush}=harness(),editor=read("editor.js");
  Object.assign(c,{$:()=>null,db:{name:"grain-test"},dispatchEvent(){},CustomEvent:class{},syncPanel(){},uploadCurve(){},paintCurve(){},render(){},
    queueSave(){c.recordEditHistory();},inputStroke:stroke(brush,true,.42)});
  vm.runInContext(editor.slice(0,editor.indexOf("const $ =")),c);vm.runInContext(read("recovery.js"),c);
  vm.runInContext('current={id:"one"}; edits=freshEdits({masks:[{shape:"radial",invert:true},{shape:"linear"}]});resetHistory(current.id,edits);',c);
  vm.runInContext('commitEditChange(()=>{edits.masks[0].refinements=[GrainMaskRefinements.forMask(edits.masks[0],inputStroke)];});',c);
  const state=()=>vm.runInContext("edits.masks",c);
  assert.equal(state()[0].refinements[0].erase,false);
  c.moveEditHistory(-1);assert.equal(state()[0].refinements,undefined);assert.equal(state()[0].invert,true);
  c.moveEditHistory(1);assert.equal(state()[0].refinements[0].strength,.42);assert.equal(state()[1].refinements,undefined);
});
