"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

function workflow(){
  const nodes = new Map(), events = new Map(), downloads = [], shares = [];
  function element(id){
    const listeners = new Map();
    const node = {id,value:"",disabled:false,hidden:false,open:false,
      setAttribute(){},focus(){},reset(){},showModal(){this.open=true;},
      close(){this.open=false;listeners.get("close")?.();},
      addEventListener(name,fn){listeners.set(name,fn);},
      fire(name,extra={}){return listeners.get(name)?.({preventDefault(){},...extra});}};
    return node;
  }
  function find(selector){return nodes.get(selector.slice(1));}
  nodes.set("btn-export",element("btn-export"));
  const doc = {createElement(){return element("");},body:{append(dialog){
    nodes.set(dialog.id,dialog);
    for(const match of dialog.innerHTML.matchAll(/id="([^"]+)"/g))nodes.set(match[1],element(match[1]));
    find("#export-format").value="image/jpeg"; find("#export-resolution").value="original";
  }}};
  const context=vm.createContext({document:doc,$:find,db:{},current:{id:"p",name:"Dunes.nef"},images:[{},{}],
    libraryGeneration:1,imageLoading:false,catalogPhotos:photos=>photos,File,
    addEventListener:(name,fn)=>events.set(name,fn),status(){},
    downloadLocalBlob:(blob,name)=>downloads.push(name)});
  vm.runInContext(readFileSync(join(__dirname,"../export.js"),"utf8"),context);
  context.initExportControls();
  const result={filename:"Dunes-grain.jpg",blob:new Blob(["result"],{type:"image/jpeg"}),width:101,height:89};
  context.exportPhoto=async options=>{assert.deepEqual({...options},{returnFile:true,outputSettings:true});return result;};
  context.openPhotoShare=(file,w,h)=>shares.push([file.name,w,h]);
  return {context,find,downloads,shares,result,events,
    submit:(id="export-confirm")=>find("#export-form").fire("submit",{submitter:find("#"+id)})};
}

test("single-photo options download or share the edited output through the chosen action",async()=>{
  const h=workflow();h.context.openExportDialog();
  assert.equal(h.find("#export-subject").textContent,"Dunes.nef");
  h.find("#export-format").value="image/png";h.find("#export-form").fire("input");
  assert.equal(h.find("#export-quality").disabled,true);
  await h.submit();assert.deepEqual(h.downloads,["Dunes-grain.jpg"]);
  h.context.openExportDialog();assert.equal(h.find("#export-format").value,"image/png");
  await h.submit("export-share");assert.deepEqual(h.shares,[["Dunes-grain.jpg",101,89]]);
});

test("batch confirmation uses the filtered count and bypasses single-photo rendering",async()=>{
  const h=workflow();let batches=0;
  h.context.exportPhoto=()=>assert.fail("unexpected single-photo export");
  h.context.openBatchExportDialog(()=>{batches++;});
  assert.equal(h.find("#export-share").hidden,true);
  assert.equal(h.find("#export-subject").textContent,"2 photos in the current library view");
  await h.submit();assert.equal(batches,1);assert.equal(h.find("#export-dialog").open,false);
});

test("dismissal and account lock discard an in-flight rendered file",async()=>{
  for(const kind of ["close","lock"]){
    const h=workflow();let finish;
    h.context.exportPhoto=()=>new Promise(resolve=>{finish=resolve;});h.context.openExportDialog();
    const pending=h.submit("export-share");assert.equal(h.find("#export-confirm").disabled,true);
    if(kind==="close")h.find("#export-close").fire("click");
    else{h.context.db=null;h.context.libraryGeneration++;h.events.get("grain:library-locked")();}
    finish(h.result);await pending;
    assert.deepEqual(h.shares,[]);assert.deepEqual(h.downloads,[]);
    assert.equal(h.find("#export-subject").textContent,"");
  }
});

test("an encoding error leaves export options available for a working-resolution retry",async()=>{
  const h=workflow();h.context.openExportDialog();
  h.context.exportPhoto=async()=>{throw Error("Choose working resolution");};
  await h.submit();assert.equal(h.find("#export-dialog").open,true);
  assert.equal(h.find("#export-feedback").textContent,"Choose working resolution");
  assert.equal(h.find("#export-options").disabled,false);
});
