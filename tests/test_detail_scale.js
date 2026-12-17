"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");
const editor=fs.readFileSync(path.join(root,"editor.js"),"utf8");
const exporting=fs.readFileSync(path.join(root,"export.js"),"utf8");
const viewport=fs.readFileSync(path.join(root,"viewport.js"),"utf8");
function section(source,start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a);
  return source.slice(a,b);
}
function harness(){
  const trace={renders:[],uploads:[],downloads:[],status:[],encoded:[]};
  const listeners=new Map();
  const sources=new Map(),elements=new Map([
    ["#export-format",{value:"image/png"}],["#export-resolution",{value:"original"}],["#btn-add",{disabled:false}],
    ["#fname",{}],["#empty",{}]
  ]);
  function canvas(width=1,height=1){return {width,height,getContext:()=>({
    save(){},restore(){},clearRect(){},scale(){},translate(){},rotate(){},drawImage(){},fillRect(){},putImageData(){},
    getImageData:()=>({data:[255,255,255,255]})
  }),toBlob(callback,type){
    trace.encoded.push({width:this.width,height:this.height,type});
    if(context.failEncoding)throw new Error("synthetic encoder failure");
    if(context.afterEncode)context.afterEncode();
    callback({type});
  }};}
  const context=vm.createContext({console,trace,cv:canvas(),db:{name:"grain-test"},sources,
    document:{createElement:type=>type==="canvas"?canvas():{click(){trace.downloads.push(this.download);},remove(){}},body:{append(){}}},
    $:selector=>elements.get(selector),setTimeout(){},URL:{createObjectURL:()=>"blob:fixture",revokeObjectURL(){}},
    flushSaves:async()=>{},requireCurrentLibrary(account,generation){
      if(account!==context.db || generation!==vm.runInContext("libraryGeneration",context))throw new Error("library changed");
    },
    dbGet:async(store,id)=>store==="sources"?sources.get(id):null,
    status:(...args)=>trace.status.push(args),setPhotoActionsEnabled:enabled=>trace.enabled=enabled,
    useProgram(){},buildGuide(){},uploadCurve(){},syncPanel(){},paintCurve(){},paintStrip(){},
    CustomEvent:class{constructor(type,options){this.type=type;this.detail=options?.detail;}},
    addEventListener(type,listener){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(listener);},
    dispatchEvent(event){for(const listener of listeners.get(event.type)||[])listener(event);},
    uploadLDR(bitmap){context.cv.width=bitmap.width;context.cv.height=bitmap.height;
      context.gl.drawingBufferWidth=bitmap.width;context.gl.drawingBufferHeight=bitmap.height;
      trace.uploads.push([bitmap.width,bitmap.height]);},
    uploadRAWFromHeap(module,width,height){context.uploadLDR({width,height});},
    decodeLDR:async(blob,{full=false}={})=>{
      if(context.beforeDecode)await context.beforeDecode(blob,full);
      return {width:full?blob.fullWidth:blob.width,height:full?blob.fullHeight:blob.height,close(){}};
    },
    withRAW:async(blob,use,{full=false}={})=>use({M:{},w:full?blob.fullWidth:blob.width,h:full?blob.fullHeight:blob.height,colors:3}),
    gl:{MAX_TEXTURE_SIZE:1,MAX_RENDERBUFFER_SIZE:2,MAX_VIEWPORT_DIMS:3,NO_ERROR:0,
      getParameter:key=>key===3?[16384,16384]:16384,getError:()=>0,isContextLost:()=>false},
    render(){},renderNow(){
      trace.renders.push({width:context.cv.width,height:context.cv.height,
        texel:[...vm.runInContext("detailSamplingTexel()",context)]});
    }
  });
  vm.runInContext(section(editor,'"use strict";','const $ =')+
    "let dragPoint=-1,selectedCurvePoint=-1,debugMask=false;",context);
  vm.runInContext(viewport.split("const grainViewport")[0],context);
  vm.runInContext(section(editor,"async function loadImage(entry){","// Object URLs for the strip"),context);
  vm.runInContext(exporting,context);
  vm.runInContext("getOutputCanvas=geometry=>GrainGeometry.draw(document.createElement('canvas'),cv,geometry);",context);
  const run=code=>vm.runInContext(code,context);
  async function load(id,{width=3000,height=2000,fullWidth=6000,fullHeight=4000,raw=false}={}){
    const entry={id,name:id+(raw?".DNG":".JPEG"),raw};sources.set(id,{blob:{id,width,height,fullWidth,fullHeight}});
    context.nextEntry=entry;await run("loadImage(nextEntry)");return entry;
  }
  return {context,trace,elements,sources,load,run};
}

// Exercise production loadImage, exportPhoto, renderExportSource and the source
// grid selector. Different image/account ownership must not inherit a radius.
test("full JPEG and RAW export retain the working preview's normalized detail scale and full output pixels",async()=>{
  for(const raw of [false,true]){
    const h=harness();await h.load("photo",{raw});
    const preview=[...h.run("detailSamplingTexel()")];
    assert.deepEqual(preview,[1/3000,1/2000]);
    h.run("edits.geometry.crop=[.25,.25,.5,.5];bypass=true;debugMask=true;");
    await h.run("exportPhoto()");
    assert.deepEqual(h.trace.renders.map(render=>[render.width,render.height]),[[6000,4000],[3000,2000]]);
    for(const render of h.trace.renders){
      assert.deepEqual(render.texel,preview);
      // A 3-pixel preview kernel becomes 6 original pixels, covering the same
      // source-image fraction; dividing by export size used to halve it.
      assert.equal(render.texel[0]*render.width*3,render.width===6000?6:3);
    }
    assert.deepEqual(h.trace.encoded,[{width:3000,height:2000,type:"image/png"}]);
    assert.equal(h.trace.downloads.length,1);assert.equal(h.run("exportDetailReference"),null);
    assert.deepEqual([...h.run("detailSamplingTexel()")],preview);
    assert.equal(h.run("bypass && debugMask && !imageLoading && !exportBusy"),true);
  }
});

test("working-resolution export keeps loaded scale and dimensions without reopening the source",async()=>{
  const h=harness();await h.load("small",{width:1800,height:1200,fullWidth:7200,fullHeight:4800});
  h.elements.get("#export-resolution").value="working";await h.run("exportPhoto()");
  assert.deepEqual(h.trace.uploads,[[1800,1200]]);
  assert.deepEqual(h.trace.renders,[{width:1800,height:1200,texel:[1/1800,1/1200]}]);
  assert.deepEqual(h.trace.encoded,[{width:1800,height:1200,type:"image/png"}]);
  assert.equal(h.run("exportDetailReference"),null);
});

test("encoding failure restores the working preview and detail scope without a download",async()=>{
  const h=harness();await h.load("failure");h.context.failEncoding=true;
  await h.run("exportPhoto()");
  assert.equal(h.trace.downloads.length,0);
  assert.deepEqual(h.trace.uploads,[[3000,2000],[6000,4000],[3000,2000]]);
  assert.equal(h.run("exportDetailReference"),null);
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1/3000,1/2000]);
  assert.equal(h.run("exportBusy || imageLoading"),false);
  assert.match(h.trace.status.at(-1)[0],/export failed.*encoder failure/);
});

test("account lock during original decode clears the export scope and never uploads stale pixels",async()=>{
  const h=harness();await h.load("old");
  h.context.beforeDecode=async(blob,full)=>{if(full){h.context.db=null;h.run("libraryGeneration++;current=null;cv.width=1;cv.height=1;");}};
  await h.run("exportPhoto()");
  assert.deepEqual(h.trace.uploads,[[3000,2000]]);assert.equal(h.trace.downloads.length,0);
  assert.equal(h.run("exportDetailReference"),null);
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1,1]);
});

test("photo, account and library generation changes reject a stale loaded detail reference",async()=>{
  for(const change of ["current={id:'other'}", "db={name:'grain-test'}", "libraryGeneration++"]){
    const h=harness();await h.load("old");
    h.run(change+";cv.width=1600;cv.height=900;");
    assert.deepEqual([...h.run("detailSamplingTexel()")],[1/1600,1/900]);
  }
});

test("library lock releases both stored working and temporary export references",async()=>{
  const h=harness();await h.load("old");
  h.run("exportDetailReference=workingDetailReference;db=null;current=null;libraryGeneration++;cv.width=cv.height=1;dispatchEvent(new CustomEvent('grain:library-locked'));");
  assert.equal(h.run("workingDetailReference"),null);assert.equal(h.run("exportDetailReference"),null);
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1,1]);
});

test("a late working decode cannot replace the newer photo's captured detail grid",async()=>{
  const h=harness();let finishSlow,enteredSlow;
  const entered=new Promise(resolve=>{enteredSlow=resolve;});
  const paused=new Promise(resolve=>{finishSlow=resolve;});
  h.context.beforeDecode=async blob=>{if(blob.id==="slow"){enteredSlow();await paused;}};
  const oldLoad=h.load("slow",{width:4096,height:2731});await entered;
  await h.load("new",{width:1800,height:1200});finishSlow();await oldLoad;
  assert.deepEqual(h.trace.uploads,[[1800,1200]]);
  assert.equal(h.run("workingDetailReference.photoId"),"new");
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1/1800,1/1200]);
});

test("a late source read cannot install old export edits into a new account's current photo",async()=>{
  const h=harness();await h.load("old");
  h.context.dbGet=async()=>{
    h.context.db={name:"grain-new"};
    h.run("libraryGeneration++;current={id:'new'};edits.exposure=2;cv.width=800;cv.height=600;");
    return h.sources.get("old");
  };
  await h.run("exportPhoto()");
  assert.equal(h.run("edits.exposure"),2);assert.equal(h.trace.downloads.length,0);
  assert.deepEqual(h.trace.uploads,[[3000,2000]]);
  assert.equal(h.run("exportDetailReference"),null);
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1/800,1/600]);
});

test("failed preview restoration still removes the original-export reference",async()=>{
  const h=harness();await h.load("restore");
  h.context.beforeDecode=async(blob,full)=>{if(!full)throw new Error("synthetic preview restore failure");};
  await h.run("exportPhoto()");
  assert.equal(h.trace.downloads.length,0);assert.equal(h.run("exportDetailReference"),null);
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1/3000,1/2000]);
  assert.match(h.trace.status.at(-1)[0],/working preview could not be restored/);
});

test("safe fallback returns finite texels when no loaded grid exists",()=>{
  const h=harness();h.run("cv.width=0;cv.height=NaN;");
  assert.deepEqual([...h.run("detailSamplingTexel()")],[1,1]);
});
