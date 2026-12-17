"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.join(__dirname,".."),read=file=>fs.readFileSync(path.join(root,file),"utf8");
let native;try{native=require(process.env.GRAIN_CANVAS_MODULE || "@napi-rs/canvas");}catch{}
function harness(extra={}){
  const c=vm.createContext({btoa,atob,document:{createElement:()=>native.createCanvas(1,1)},...extra});
  for(const file of ["mask-drawing.js","viewport.js","retouch.js","optics.js"])vm.runInContext(read(file),c);
  return {c,brush:vm.runInContext("GrainBrushMask",c),geometry:vm.runInContext("GrainGeometry",c)};
}
function stroke(brush,points,props={}){return {erase:false,radius:.11,feather:.35,strength:1,path:brush.pack(points),...props};}
test("packed brush paths survive edit serialization and malformed paths cannot fill the raster",()=>{
  const {c,brush}=harness();const points=[[.12345,.98765],[0,1],[1,0]],path=brush.pack(points);
  brush.unpack(path).forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-points[i][j])<1/65535)));
  const editor=read("editor.js");
  vm.runInContext(editor.slice(0,editor.indexOf("const $ =")),c);
  c.source={masks:[{shape:"brush",invert:true,exposure:1.25,strokes:[
    {path,radius:99,feather:-1,strength:.75},{path:"bad"},{path:"a".repeat(12000)},{path:"not/len="}]}]};
  const result=vm.runInContext("freshEdits(JSON.parse(JSON.stringify(freshEdits(source))))",c).masks[0];
  assert.equal(result.strokes.length,1);assert.equal(result.strokes[0].radius,.3);
  assert.equal(result.strokes[0].feather,0);assert.equal(result.strokes[0].strength,.75);assert.equal(result.strokes[0].path,path);
  assert.equal(result.invert,true);assert.equal(result.exposure,1.25);
});
test("paint, erase, feather and pressure-independent strength compose only along the saved path",{skip:!native},()=>{
  const {brush}=harness(),paint=stroke(brush,[[.2,.5],[.7,.5]],{radius:.15,feather:1}),erase=stroke(brush,[[.45,.5]],{erase:true});
  const size=160,mask=brush.alpha(brush.canvas([paint,erase],size,size));
  const at=(x,y)=>mask[Math.floor(y*size)*size+Math.floor(x*size)];
  assert.ok(at(.25,.5)>250);
  assert.ok(at(.25,.57)>110 && at(.25,.57)<160);
  assert.ok(at(.45,.5)<5);assert.equal(at(.85,.5),0);
  const weak=brush.alpha(brush.canvas([stroke(brush,[[.5,.5]],{strength:.35})],size,size));
  assert.ok(Math.abs(weak[80*size+80]-.35*255)<2);
  const faint=brush.alpha(brush.canvas([stroke(brush,[[.5,.5]],{strength:.01,feather:1})],size,size));
  assert.ok(faint[80*size+80]>0 && faint[80*size+80]<=3);
});
test("cached brush layers refresh on a second stroke, erase, resize and edited stroke settings",{skip:!native},()=>{
  const uploads=[];let bound=0,alignment=4;
  const gl={TEXTURE0:0,TEXTURE6:6,TEXTURE_2D_ARRAY:1,UNPACK_ALIGNMENT:2,createTexture:()=>({}),deleteTexture(){},bindTexture(){},
    texStorage3D(){},texParameteri(){},isContextLost:()=>false,activeTexture:n=>{bound=n;},getParameter:()=>alignment,
    pixelStorei:(_,n)=>{alignment=n;},texSubImage3D(...a){assert.equal(bound,6);uploads.push(a.at(-1));}};
  const {c,brush}=harness({gl});
  const s=stroke(brush,[[.1,.1]]),m={shape:"brush",strokes:[s]};
  c.updateBrushTexture([m],200,120);c.updateBrushTexture([m],200,120);
  assert.equal(uploads.length,1);
  m.strokes.push(stroke(brush,[[.5,.5]]));c.updateBrushTexture([m],200,120);
  assert.ok(uploads[1][60*200+100]>250);
  m.strokes[1].erase=true;c.updateBrushTexture([m],200,120);assert.equal(uploads[2][60*200+100],0);
  c.updateBrushTexture([m],400,240);assert.equal(uploads[3].length,400*240);
  assert.equal(bound,0);assert.equal(alignment,4);
});
test("source mapper preserves registration across crop, straighten, flips, lens and aspect",()=>{
  const {c,geometry}=harness();const w=1024,h=672,original=vm.runInContext("GrainRetouch",c),lens=vm.runInContext("GrainOptics",c);
  for(const turns of [0,1,2,3])for(const flipH of [true,false])for(const flipV of [true,false]){
    const g={quarterTurns:turns,flipH,flipV,angle:9,crop:[.08,.12,.64,.69]};
    const optics={distortion:-.48,red:.32,blue:-.14,horizontal:.3,vertical:-.15},d=geometry.dimensions(w,h,g);
    const map=c.maskSourceMapper(w,h,g,optics);
    for(const point of [[.13,.19],[.8,.5],[.2,.7],[0,1]]){
      const expected=lens.sourcePoint(original.sourcePoint(...point,w,h,d),w,h,optics),found=map(...point);
      assert.ok(Math.max(Math.abs(found[0]-expected[0]),Math.abs(found[1]-expected[1]))<1e-9);
    }
  }
});
test("linear endpoints span the chosen feather and radial drags set source-relative bounds",()=>{
  const {c}=harness(),last={x:.5,y:.5,feather:.8};
  const start=[.2,.25],end=[.5,.65],aspect=1.25,m=c.draggedMask("linear",start,end,last,"draw",aspect);
  const distance=p=>(p[0]-m.x)*aspect*Math.cos(m.angle*Math.PI/180)+(p[1]-m.y)*Math.sin(m.angle*Math.PI/180);
  assert.ok(Math.abs(distance(start)+m.width*last.feather)<1e-6);assert.ok(Math.abs(distance(end)-m.width*last.feather)<1e-6);
  const r=c.draggedMask("radial",[.5,.5],[.8,.7],last,"draw",aspect);
  assert.equal(r.x,.5);assert.ok(Math.abs(r.width-.3)<1e-6);assert.ok(Math.abs(r.height-.2)<1e-6);
  assert.ok(Math.abs(c.draggedMask("radial",[.5,.5],[.65,.6],last,"move",aspect).x-.65)<1e-6);
});

test("registered lens calibration is resolved once for a visible overlay, using the renderer's inverse map",()=>{
  let resolves=0;
  const profiles={resolve:()=>{resolves++;return {fit:1.12,polynomial:[1,.12,-.04,.01,0],radius:1.38};}};
  const {c}=harness({GrainProfiles:profiles});
  const settings={distortion:0,red:0,blue:0,profile:{mode:"auto"}},w=420,h=260;
  const coords=c.maskSourceMapper(w,h,{},settings),count=resolves;
  const points=[[.09,.17],[.3,.7],[.86,.9]];
  const samples=points.map(([x,y])=>coords(x,y));
  assert.equal(resolves,count);assert.ok(count>0);
  const optics=vm.runInContext("GrainOptics",c);
  samples.forEach((sample,i)=>{const expected=optics.sourcePoint(points[i],w,h,settings);
    assert.ok(Math.hypot(sample[0]-expected[0],sample[1]-expected[1])<1e-9);});
});

test("pointer gestures commit once, ignore a second touch, and discard cancelled or stale photo strokes",()=>{
  class Element{
    constructor(){this.value="";this.hidden=false;this.style={};this.children=[];this.handlers={};this.checked=true;}
    get length(){return this.children.length;}
    get options(){return this.children;}
    getBoundingClientRect(){return {left:30,top:50,right:230,bottom:150,width:200,height:100};}
    addEventListener(name,fn){(this.handlers[name] ||= []).push(fn);}
    emit(name,data={}){for(const fn of this.handlers[name] || [])fn({preventDefault(){},stopPropagation(){},...data});}
    setAttribute(){} focus(){} hasPointerCapture(){return false;} setPointerCapture(){}
    append(...kids){this.children.push(...kids);} replaceChildren(...kids){this.children=kids;}
    querySelectorAll(){return [];}
  }
  const nodes=new Map(),win=new Element(),$=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
  const c=vm.createContext({$,atob,btoa,requestAnimationFrame:()=>1,addEventListener:win.addEventListener.bind(win),
    document:{createElement:()=>new Element()},Option:class{constructor(text,value){this.text=text;this.value=value;}},
    maskEditable:()=>true,cv:{width:200,height:100},grainViewport:{space:false,cropMode:false},bypass:false,
    current:{id:"first"},db:{name:"local"},libraryGeneration:1,imageLoadGeneration:1,selectedMask:0,
    edits:{masks:[],geometry:{},optics:{}},status(){},commits:0});
  for(const file of ["mask-drawing.js","retouch.js","optics.js"])vm.runInContext(read(file),c);
  const viewport=read("viewport.js");vm.runInContext(viewport.slice(0,viewport.indexOf("const grainViewport")),c);
  $("#mask-kind").value="brush";
  c.commitEditChange=fn=>{fn();c.commits++;};
  c.initMaskDrawing();
  const surface=$("#image-frame").children[0],event=(id,x,y)=>({pointerId:id,clientX:x,clientY:y,isPrimary:true,button:0});
  surface.emit("pointerdown",event(4,50,70));
  win.emit("pointermove",event(9,200,110));win.emit("pointerup",event(9,200,110));
  assert.equal(c.commits,0);
  win.emit("pointermove",event(4,90,70));win.emit("pointerup",event(4,140,80));
  assert.equal(c.commits,1);assert.equal(c.edits.masks[0].strokes.length,1);
  const points=vm.runInContext("GrainBrushMask.unpack(edits.masks[0].strokes[0].path)",c);
  assert.ok(Math.abs(points[0][0]-.1)<.0001);assert.ok(Math.abs(points.at(-1)[0]-.55)<.0001);
  surface.emit("pointerdown",event(10,50,70));win.emit("pointercancel",event(10,60,80));
  win.emit("pointerup",event(10,60,80));assert.equal(c.commits,1);
  surface.emit("pointerdown",event(11,50,70));c.current={id:"other"};c.imageLoadGeneration++;
  win.emit("pointerup",event(11,160,80));assert.equal(c.commits,1);
});
