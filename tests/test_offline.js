"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../offline.js"),"utf8");
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function harness({verify,worker}={}){
  const storage=new Map(),elements=new Map(),requests=[];
  const element=id=>{
    if(!elements.has(id))elements.set(id,{checked:false,disabled:false,hidden:false,width:20,height:10,textContent:"",dataset:{},listeners:{},
      addEventListener(type,fn){this.listeners[type]=fn;}});
    return elements.get(id);
  };
  const c={console,AbortController,CustomEvent:class{constructor(type){this.type=type;}},
    libraryGeneration:0,imageLoadGeneration:0,loadingPhotoId:null,imageLoading:false,
    db:{name:"grain-alice",close(){}},current:{id:"a"},images:[],
    setTimeout:()=>1,clearTimeout:()=>{},setInterval:()=>{},addEventListener:()=>{},dispatchEvent:()=>{},
    save:async()=>{},paintStrip:()=>{},setPhotoActionsEnabled:()=>{},location:{href:"/"},navigator:{onLine:true},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    document:{hidden:false,getElementById:element,querySelector:selector=>element(selector.slice(1)),addEventListener:()=>{}},
    fetch:async()=>({ok:true,status:200}),
    requireCurrentLibrary(expected,generation){if(c.db!==expected||c.libraryGeneration!==generation)throw new Error("account closed");},
    verifyHook:verify||(async()=>({authed:true,user:"alice",offline:false})),
    workerHook:type=>{requests.push(type);return worker?worker(type):Promise.resolve({shellReady:true,rawReady:false});}
  };
  vm.createContext(c);vm.runInContext(source,c);
  vm.runInContext(`requestVerifiedSession=verifyHook;offlineWorkerMessage=workerHook;checkOfflineReadiness=async()=>{};
    initOfflineControls({authed:true,user:"alice",offline:false});`,c);
  return {context:c,storage,elements,requests,run:code=>vm.runInContext(code,c),
    enable(){const checkbox=element("offline-enable");checkbox.checked=true;return checkbox.listeners.change();},
    prepareRaw(){return element("btn-offline-raw").listeners.click();}};
}

test("sign-out during shell preparation cannot restore revoked offline permission",async()=>{
  const readiness=deferred(),h=harness({worker:()=>readiness.promise});
  const enabling=h.enable();await settle();
  await h.context.logoutLocalSession();
  readiness.resolve({shellReady:true,rawReady:true});await enabling;
  assert.equal(h.storage.has("grain:offline-profile:v1"),false);
  assert.equal(h.run("offlineAccount"),null);
  assert.equal(h.context.db,null);
  assert.equal(h.elements.get("offline-enable").disabled,true);
});

test("account revocation during verification stops preparation before the worker request",async()=>{
  const verification=deferred(),h=harness({verify:()=>verification.promise});
  const enabling=h.enable();h.context.clearOfflineAccess();
  verification.resolve({authed:true,user:"alice",offline:false});await enabling;
  assert.equal(h.storage.has("grain:offline-profile:v1"),false);
  assert.equal(h.requests.length,0);
});

test("delayed opt-in cannot overwrite a different account's current device setting",async()=>{
  const readiness=deferred(),h=harness({worker:()=>readiness.promise});
  const enabling=h.enable();await settle();h.context.clearOfflineAccess();
  h.context.db={name:"grain-bob",close(){}};h.run('offlineAccount={authed:true,user:"bob",offline:false};');
  h.storage.set("grain:offline-profile:v1",JSON.stringify({user:"bob",enabled:true}));
  readiness.resolve({shellReady:true,rawReady:true});await enabling;
  assert.equal(JSON.parse(h.storage.get("grain:offline-profile:v1")).user,"bob");
  assert.equal(h.run("offlineAccount.user"),"bob");
});

test("delayed RAW readiness does not restore account UI or permission after lock",async()=>{
  const readiness=deferred(),h=harness({worker:()=>readiness.promise});
  const preparing=h.prepareRaw();h.context.clearOfflineAccess();
  readiness.resolve({shellReady:true,rawReady:true});await preparing;
  assert.equal(h.run("offlineReadiness.rawReady"),false);
  assert.equal(h.run("offlineAccount"),null);
  assert.equal(h.elements.get("btn-offline-raw").disabled,true);
  assert.equal(h.storage.has("grain:offline-profile:v1"),false);
});

test("current verified account can enable offline access and prepare its decoder",async()=>{
  let raw=false;const h=harness({worker:type=>Promise.resolve({shellReady:true,rawReady:raw=type==="GRAIN_CACHE_RAW"||raw})});
  await h.enable();assert.equal(JSON.parse(h.storage.get("grain:offline-profile:v1")).user,"alice");
  assert.equal(h.elements.get("offline-enable").disabled,false);
  await h.prepareRaw();assert.equal(h.run("offlineReadiness.rawReady"),true);
  assert.equal(h.elements.get("btn-offline-raw").textContent,"RAW ready offline");
});
