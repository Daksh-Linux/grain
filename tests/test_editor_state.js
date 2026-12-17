"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {webcrypto}=require("node:crypto");
const source=fs.readFileSync(path.join(__dirname,"../editor.js"),"utf8");
const part=(start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,"production section is present: "+start);return source.slice(a,b);};

// The tests execute production storage/save/load/import functions. The local
// database below models transaction commit/abort and permits deterministic
// interleaving of reads, decodes and writes without touching real browser data.
function database(name="grain-alice",seed={}){
  const data=Object.fromEntries(["photos","sources","edits"].map(s=>[s,new Map((seed[s]||[]).map(r=>[r.id,structuredClone(r)]))]));
  return {name,data,failStore:null,holdWrites:false,pending:[],closed:false,
    close(){this.closed=true;},
    transaction(stores,mode){
      if(this.closed)throw new Error("database closed");
      const selected=Array.isArray(stores)?stores:[stores],staged=Object.fromEntries(selected.map(s=>[s,new Map(data[s])])),owner=this;
      const tx={error:null,aborted:false};tx.abort=()=>{tx.aborted=true;};
      tx.objectStore=s=>({
        get:id=>({result:structuredClone(staged[s].get(id))}),
        getAll:()=>({result:[...staged[s].values()].map(r=>structuredClone(r))}),
        put:r=>{if(owner.failStore===s)tx.error=Object.assign(new Error("quota exceeded"),{name:"QuotaExceededError"});else staged[s].set(r.id,structuredClone(r));return {};},
        delete:id=>{staged[s].delete(id);return {};}
      });
      const finish=()=>{
        if(tx.error||tx.aborted){(tx.onabort||tx.onerror)?.();return;}
        if(mode==="readwrite")for(const s of selected)data[s]=staged[s];
        tx.oncomplete?.();
      };
      if(mode==="readwrite"&&this.holdWrites)this.pending.push(finish);else queueMicrotask(finish);
      return tx;
    }
  };
}

function harness(db=database()){
  const storage=new Map(),elements=new Map(),timers=new Map(),decodes=new Map(),uploads=[],statuses=[];
  let timerId=0;
  const c={Blob,Uint8Array,TextEncoder,TextDecoder,crypto:webcrypto,structuredClone,console,
    setTimeout:fn=>{const id=++timerId;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id),
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},dispatchEvent:()=>{},confirm:()=>true,
    document:{createElement:()=>({}),head:{appendChild:()=>{}},querySelectorAll:()=>[]},
    $:s=>{if(!elements.has(s))elements.set(s,{disabled:false,hidden:false,textContent:"",style:{}});return elements.get(s);},
    cv:{hidden:true},status:(message,kind)=>statuses.push({message,kind}),
    syncPanel:()=>{},paintCurve:()=>{},uploadCurve:()=>{},render:()=>{},paintStrip:()=>{},
    setPhotoActionsEnabled:enabled=>{c.controlsEnabled=enabled;},
    useProgram:()=>{},uploadLDR:bitmap=>uploads.push(bitmap.name),uploadRAWFromHeap:()=>{},buildGuide:()=>{},
    decodeLDR:blob=>new Promise(resolve=>decodes.set(blob.name,resolve)),
    withRAW:async(blob,fn)=>fn({M:{},w:20,h:10,colors:3,meta:{}}),
    thumbFromBitmap:async()=>new Blob(["thumbnail"]),thumbFromRaw:async()=>new Blob(["thumbnail"]),
    captionFrom:()=>({}),readExifJPEG:()=>({}),
    endEditGesture:()=>{},recordEditHistory:()=>{},commitEditChange:fn=>fn(),
    restoreLibrary:async()=>{},exportBusy:false,controlsEnabled:false
  };
  vm.createContext(c);
  vm.runInContext(part('"use strict";',"const $ =")+
    part("const WORK_MAX =","async function quotaLine")+
    part("let rawModP = null;","async function decodeLDR")+
    part("function queueSave(){","function withRAW(")+
    part("async function loadImage(entry){","// Object URLs for the strip")+
    part("async function removeImage(entry){","/* Browsers give most raw files")+
    part("const RAW_RE =","/* -------------------------------------------------------------- export")+
    `let dragPoint=-1,selectedCurvePoint=-1;function setState(id,state){current={id,name:id+".jpg"};edits=freshEdits(state);}function inspectState(){return {current:current&&current.id,edits:freshEdits(edits),loading:imageLoading,pending:[...pendingSaves.values()]};}`,
    c);
  c.database=db;vm.runInContext("db=database;",c);
  return {context:c,run:code=>vm.runInContext(code,c),storage,elements,timers,decodes,uploads,statuses,database:db};
}

const settle=()=>new Promise(resolve=>setImmediate(resolve));
const bitmap=name=>({name,width:20,height:10,closed:false,close(){this.closed=true;}});

test("autosave snapshots retain the original photo ID and nested edit values after switching",async()=>{
  const h=harness();
  h.run('setState("a",{exposure:1,curve:[[0,0],[.5,.8],[1,1]]});queueSave();edits.curve[1][1]=.1;setState("b",{exposure:3});queueSave();');
  await h.context.flushSaves();
  assert.equal(h.database.data.edits.get("a").exposure,1);
  assert.equal(h.database.data.edits.get("a").curve[1][1],.8);
  assert.equal(h.database.data.edits.get("b").exposure,3);
  assert.equal(h.run('pendingSaves.size'),0);
});

test("a newer queued snapshot survives an older write already in flight",async()=>{
  const h=harness();h.database.holdWrites=true;
  h.run('setState("a",{exposure:1});queueSave();');const work=h.context.save();
  h.run('edits.exposure=2;queueSave();');
  h.database.pending.shift()();await settle();
  assert.equal(h.run('pendingSaves.get("a").exposure'),2);
  h.database.pending.shift()();await work;
  assert.equal(h.database.data.edits.get("a").exposure,2);
  assert.equal(h.run('pendingSaves.size'),0);
});

test("failed autosave keeps both retry snapshot and account-scoped recovery journal",async()=>{
  const h=harness();h.database.failStore="edits";
  h.run('setState("a",{exposure:2});queueSave();');
  await assert.rejects(h.context.flushSaves(),e=>e.name==="QuotaExceededError");
  assert.equal(h.run('pendingSaves.get("a").exposure'),2);
  assert.equal(JSON.parse(h.storage.get("grain-alice:unsavedEdits"))[0].exposure,2);
  h.database.failStore=null;await h.context.flushSaves();
  assert.equal(h.database.data.edits.get("a").exposure,2);
  assert.equal(h.storage.has("grain-alice:unsavedEdits"),false);
});

test("slow stale decode cannot replace the newer photo or upload obsolete pixels",async()=>{
  const h=harness(database("grain-alice",{
    sources:[{id:"a",blob:{name:"a"}},{id:"b",blob:{name:"b"}}],edits:[{id:"a",exposure:1},{id:"b",exposure:2}]
  }));
  const a={id:"a",name:"a.jpg",raw:false},b={id:"b",name:"b.jpg",raw:false};
  const first=h.context.loadImage(a);await settle();const last=h.context.loadImage(b);await settle();
  const bPixels=bitmap("b");h.decodes.get("b")(bPixels);await last;
  const aPixels=bitmap("a");h.decodes.get("a")(aPixels);await first;
  assert.deepEqual(h.uploads,["b"]);
  assert.equal(h.run('current.id'),"b");assert.equal(h.run('edits.exposure'),2);
  assert.equal(aPixels.closed,true);assert.equal(bPixels.closed,true);assert.equal(h.context.controlsEnabled,true);
});

test("atomic import quota failure leaves no orphan original, photo or edits and keeps pending edits",async()=>{
  const h=harness();h.database.failStore="photos";
  h.run('setPending({"bad.jpg":{exposure:2}});');
  const file=new Blob(["original"] ,{type:"image/jpeg"});file.name="bad.jpg";
  const work=h.context.importFiles([file]);await settle();h.decodes.get("bad.jpg")(bitmap("bad.jpg"));await work;
  for(const store of ["sources","photos","edits"])assert.equal(h.database.data[store].size,0);
  assert.equal(h.run('pendingEdits()["bad.jpg"].exposure'),2);
  assert.equal(h.run('images.length'),0);
});

test("pending edit sets and crash journals are isolated by account database",()=>{
  const h=harness();h.run('setPending({"same.CR3":{exposure:2}});setState("a",{exposure:1});queueSave();');
  h.context.otherDB=database("grain-bob");h.run('db=otherDB;pendingSaves.clear();');
  assert.equal(h.run('Object.keys(pendingEdits()).length'),0);
  h.run('setPending({"same.CR3":{exposure:-1}});setState("b",{exposure:3});queueSave();');
  assert.equal(JSON.parse(h.storage.get("grain-alice:pendingEdits"))["same.CR3"].exposure,2);
  assert.equal(JSON.parse(h.storage.get("grain-bob:pendingEdits"))["same.CR3"].exposure,-1);
  assert.equal(JSON.parse(h.storage.get("grain-alice:unsavedEdits"))[0].id,"a");
  assert.equal(JSON.parse(h.storage.get("grain-bob:unsavedEdits"))[0].id,"b");
});

test("failed RAW script fetch resets the promise and permits a successful retry",async()=>{
  const h=harness();let attempts=0;
  h.context.document.head.appendChild=script=>queueMicrotask(()=>{if(++attempts===1)script.onerror();else script.onload();});
  const module={decoder:"ready"};h.context.createLibRaw=async()=>module;
  await assert.rejects(h.context.rawModule(),/could not load/);
  assert.equal(await h.context.rawModule(),module);
  assert.equal(await h.context.rawModule(),module);
  assert.equal(attempts,2);
});

test("before shader bypasses all edits using unsharpened source pixels in JPEG and RAW modes",()=>{
  const c={};vm.createContext(c);
  vm.runInContext(part("const COMMON =","/* ------------------------------------------------- white balance maths"),c);
  for(const mode of ["ldr","raw"]){
    const shader=vm.runInContext(`FRAG(${JSON.stringify(mode)})`,c),main=shader.slice(shader.indexOf("void main(){"));
    assert.match(main,/vec3 c0 = fetchLinear\(v_uv\);\s*if \(u_bypass > 0\.5\)\{ fragColor = vec4\(displayTransform\(c0\), 1\.0\); return; \}/);
    assert.ok(main.indexOf("u_bypass")<main.indexOf("fetchSharpened(v_uv)"));
    assert.ok(main.indexOf("u_bypass")<main.indexOf("u_exposure"));
    assert.ok(main.indexOf("u_bypass")<main.indexOf("applyHsl(d)"));
  }
});
