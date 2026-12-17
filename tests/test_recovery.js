"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {test} = require("node:test");

// Exercise the production validators, history and backup implementation with
// deterministic local storage/transactions. No decoder, network or user data.
function fakeDB(name, seed = {}, failAt = null){
  const rows = Object.fromEntries(["photos", "sources", "edits"].map(store =>
    [store, new Map((seed[store] || []).map(row => [row.id, structuredClone(row)]))]));
  return {
    name, rows, failAt,
    transaction(stores, mode){
      const selected = Array.isArray(stores) ? stores : [stores];
      const staged = Object.fromEntries(selected.map(s => [s,new Map(rows[s])]));
      const requests = [], transaction = {error:null, aborted:false};
      transaction.abort = () => { transaction.aborted = true; };
      transaction.objectStore = store => ({
        getAll(){ const request = {result:[...staged[store].values()].map(row => structuredClone(row))}; requests.push(request); return request; },
        add(row){
          if (staged[store].has(row.id)) transaction.error = Object.assign(new Error("duplicate key"), {name:"ConstraintError"});
          else if (transactionDatabase.failAt === store)
            transaction.error = Object.assign(new Error("quota exceeded"), {name:"QuotaExceededError"});
          else staged[store].set(row.id, structuredClone(row));
          return {};
        },
        put(row){ staged[store].set(row.id, structuredClone(row)); return {}; }
      });
      const transactionDatabase = this;
      queueMicrotask(() => {
        if (transaction.error || transaction.aborted){
          if (transaction.onabort) transaction.onabort();
          else if (transaction.onerror) transaction.onerror();
          return;
        }
        if (mode === "readwrite") for (const store of selected) rows[store] = staged[store];
        if (transaction.oncomplete) transaction.oncomplete();
      });
      return transaction;
    }
  };
}

function harness(database = fakeDB("grain-alice")){
  const editor = fs.readFileSync(path.join(__dirname,"../editor.js"),"utf8");
  const stateAndValidators = editor.slice(0,editor.indexOf("const $ ="));
  const recovery = fs.readFileSync(path.join(__dirname,"../recovery.js"),"utf8");
  const storage = new Map(), elements = new Map(), events = new Map();
  const context = {
    Blob, TextEncoder, TextDecoder, DataView, Uint8Array, structuredClone, console,
    setTimeout:() => 0, clearTimeout:()=>{},
    CustomEvent:class {constructor(type,options){this.type=type;this.detail=options.detail;}},
    dispatchEvent:()=>{}, addEventListener:(name,fn)=>events.set(name,fn),
    document:{createElement:()=>({}),body:{appendChild:()=>{}}},
    prompt:()=>"preset", confirm:()=>true,
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,val)=>storage.set(key,val),removeItem:key=>storage.delete(key)},
    statuses:[], saved:[], downloads:[],
    $:selector => {
      if (!elements.has(selector)) elements.set(selector,{disabled:false,value:"",addEventListener(){},replaceChildren(){},appendChild(){}});
      return elements.get(selector);
    },
    status:(message,kind)=>context.statuses.push({message,kind}),
    syncPanel:()=>{},uploadCurve:()=>{},paintCurve:()=>{},render:()=>{},paintStrip:()=>{},
    loadImage:async()=>{},
  };
  vm.createContext(context);
  vm.runInContext(stateAndValidators + `
    let db;
    let idSerial=0;
    function accountStorageKey(suffix){return db.name+":"+suffix;}
    function requireCurrentLibrary(expected,generation){if(db!==expected||libraryGeneration!==generation)throw new Error("account changed");}
    function queueSave(){ saved.push({id:current.id,...freshEdits(edits)}); recordEditHistory(); }
    async function flushSaves(){endEditGesture();}
    async function dbAll(store){return [...db.rows[store].values()];}
    function newId(){return "restored-"+(++idSerial);}
    function dbAtomic(stores,write){return new Promise((resolve,reject)=>{
      const transaction=db.transaction(stores,"readwrite");
      transaction.oncomplete=resolve;
      transaction.onerror=transaction.onabort=()=>reject(transaction.error||new Error("aborted"));
      try{write(transaction);}catch(error){transaction.abort();reject(error);}
    });}
  ` + recovery + `
    downloadLocalBlob=(blob,name)=>downloads.push({blob,name});
    function choosePhoto(id,state){current={id,name:id+".jpg"};edits=freshEdits(state);resetHistory(id,edits);}
    function currentEdits(){return structuredClone(edits);}
    function switchAccount(next){endEditGesture();db=next;libraryGeneration++;current=null;}
  `, context);
  context.database = database;
  vm.runInContext("db=database;",context);
  return {context, run:code=>vm.runInContext(code,context), storage, elements, events};
}

function fixture(){
  return {
    photos:[{id:"old-photo",name:"IMG_0001.CR3",w:4095,h:2731,raw:true,
      exif:{camera:"test camera",iso:"100"},added:"2026-10-01T00:00:00Z",thumb:new Blob([new Uint8Array([255,216,255,217])],{type:"image/jpeg"})}],
    sources:[{id:"old-photo",blob:new Blob([new Uint8Array([0,255,10,20,0,3])],{type:"application/octet-stream"})}],
    edits:[{id:"old-photo",exposure:2.5,curve:[[0,0],[0.4,0.6],[1,1]],hsl:[[0.2,-0.3,0.4]],geometry:{angle:3,crop:[0.1,0.2,0.7,0.6]}}]
  };
}

test("slider gesture is one undo step; replay saves and creates no extra history",()=>{
  const h = harness();
  h.run('choosePhoto("one");beginEditGesture();edits.exposure=1;queueSave();edits.exposure=2;queueSave();endEditGesture();');
  h.run('moveEditHistory(-1);');
  assert.equal(h.run('edits.exposure'),0);
  h.run('moveEditHistory(1);');
  assert.equal(h.run('edits.exposure'),2);
  assert.equal(h.run('activeHistory().states.length'),2);
  assert.equal(h.context.saved.at(-1).exposure,2);
});

test("history is independent per photo; new changes discard the redo branch",()=>{
  const h = harness();
  h.run('choosePhoto("one");commitEditChange(()=>{edits.exposure=1;});');
  h.run('choosePhoto("two");commitEditChange(()=>{edits.contrast=.4;});');
  h.run('choosePhoto("one",saved.findLast(row=>row.id==="one"));');
  assert.equal(h.run('edits.rawProfile'),"natural","reopening preserves the profile stored with a new photo");
  h.run('moveEditHistory(-1);commitEditChange(()=>{edits.exposure=3;});moveEditHistory(1);');
  assert.equal(h.run('edits.exposure'),3);
  h.run('choosePhoto("two",saved.findLast(row=>row.id==="two"));');
  assert.equal(h.run('edits.rawProfile'),"natural");
  h.run('moveEditHistory(-1);');
  assert.equal(h.run('edits.contrast'),0);
});

test("discrete mutation normalizes nested edits, snapshots by value, and always saves",()=>{
  const h = harness();
  h.run('choosePhoto("one");commitEditChange(()=>{edits.curve=[[0,0],[.5,.9],[1,1]];edits.hsl[0][0]=5;});');
  assert.equal(h.run('edits.hsl[0][0]'),1);
  h.run('commitEditChange(()=>{edits.curve[1][1]=.2;});moveEditHistory(-1);');
  assert.equal(h.run('edits.curve[1][1]'),.9);
  const before = h.context.saved.length;
  h.context.render = () => { throw new Error("view failed"); };
  assert.throws(()=>h.run('commitEditChange(()=>{edits.exposure=4;});'),/view failed/);
  assert.equal(h.context.saved.length,before+1);
  assert.equal(h.context.saved.at(-1).exposure,4);
});

test("copy/paste and saved presets cannot cross local accounts",()=>{
  const h = harness();
  h.run('choosePhoto("one",{exposure:2});copyEdits();savePreset();');
  const second = fakeDB("grain-bob"); h.context.nextDB = second;
  h.run('switchAccount(nextDB);choosePhoto("two");pasteEdits();');
  assert.equal(h.run('edits.exposure'),0);
  assert.equal(h.run('Object.keys(localPresets()).length'),0);
  h.context.nextDB = h.context.database;
  h.run('switchAccount(nextDB);choosePhoto("three");pasteEdits();');
  assert.equal(h.run('edits.exposure'),2);
  assert.equal(h.run('localPresets().preset.exposure'),2);
});

test("binary backup round-trips original bytes, thumbnails and complete edit state",async()=>{
  const h = harness(); h.context.snapshot = fixture();
  // Backup construction must not read large originals as ArrayBuffers.
  h.context.snapshot.sources[0].blob.arrayBuffer = () => {throw new Error("read original into RAM");};
  const blob = h.run('buildLibraryBackup(snapshot)');
  const entries = await h.context.parseLibraryBackup(blob);
  assert.deepEqual([...new Uint8Array(await entries[0].original.arrayBuffer())],[0,255,10,20,0,3]);
  assert.deepEqual([...new Uint8Array(await entries[0].photo.thumb.arrayBuffer())],[255,216,255,217]);
  assert.equal(entries[0].edits.exposure,2.5);
  assert.equal(entries[0].edits.curve[1][1],.6);
  assert.equal(entries[0].edits.hsl[0][1],-.3);
  assert.equal(entries[0].edits.geometry.crop[2],.7);
  assert.equal(entries[0].photo.exif.camera,"test camera");
});

test("malformed and truncated backups are rejected before any restore write",async()=>{
  const database = fakeDB("grain-alice",fixture()), h = harness(database);
  h.context.snapshot = fixture(); const blob = h.run('buildLibraryBackup(snapshot)');
  await assert.rejects(h.context.restoreLibrary(blob.slice(0,blob.size-1)),/incomplete/);
  await assert.rejects(h.context.restoreLibrary(new Blob([blob,"trailing"])),/trailing/);
  await assert.rejects(h.context.restoreLibrary(new Blob(["not a backup"])),/backup/);
  assert.equal(database.rows.photos.size,1);
  assert.equal(database.rows.sources.size,1);
});

test("restore adds new IDs and preserves existing originals and edits",async()=>{
  const database = fakeDB("grain-alice",fixture()), h = harness(database);
  h.context.snapshot = fixture();const blob = h.run('buildLibraryBackup(snapshot)');
  await h.context.restoreLibrary(blob);
  assert.equal(database.rows.photos.size,2);
  assert.equal(database.rows.edits.get("old-photo").exposure,2.5);
  assert.equal(database.rows.edits.get("restored-1").exposure,2.5);
  assert.equal(database.rows.photos.get("restored-1").name,"IMG_0001.CR3");
  assert.deepEqual([...new Uint8Array(await database.rows.sources.get("restored-1").blob.arrayBuffer())],[0,255,10,20,0,3]);
});

test("quota failure rolls back all three stores, even after source adds were queued",async()=>{
  const database = fakeDB("grain-alice",fixture(),"photos"), h = harness(database);
  h.context.snapshot = fixture();const blob = h.run('buildLibraryBackup(snapshot)');
  await assert.rejects(h.context.restoreLibrary(blob),error=>error.name === "QuotaExceededError");
  for (const store of ["photos","sources","edits"]){
    assert.equal(database.rows[store].size,1);
    assert.ok(database.rows[store].has("old-photo"));
  }
});

test("account switch during asynchronous backup parsing cancels restore",async()=>{
  const database = fakeDB("grain-alice",fixture()), h = harness(database);
  h.context.snapshot = fixture();const blob = h.run('buildLibraryBackup(snapshot)');
  h.context.nextDB = fakeDB("grain-bob");
  const originalSlice = blob.slice.bind(blob); let first=true;
  blob.slice = (...args) => {
    const piece=originalSlice(...args);
    if(first){first=false; const arrayBuffer=piece.arrayBuffer.bind(piece);
      piece.arrayBuffer=async()=>{const value=await arrayBuffer();h.run('switchAccount(nextDB);');return value;};}
    return piece;
  };
  await assert.rejects(h.context.restoreLibrary(blob),/account changed/);
  assert.equal(database.rows.photos.size,1);
  assert.equal(h.context.nextDB.rows.photos.size,0);
});

test("filename edit export round-trips valid edits and rejects duplicate filenames",async()=>{
  const database=fakeDB("grain-alice",fixture()), h=harness(database);
  const blob=await h.context.exportEditSet();
  const doc=JSON.parse(await blob.text());
  assert.equal(doc.edits["IMG_0001.CR3"].exposure,2.5);
  assert.equal(doc.edits["IMG_0001.CR3"].hsl[0][0],.2);
  database.rows.photos.set("another",{...database.rows.photos.get("old-photo"),id:"another"});
  await assert.rejects(h.context.exportEditSet(),/duplicate filename/);
  assert.equal(h.context.downloads.length,1);
});
