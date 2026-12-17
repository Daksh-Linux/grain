"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname,"..");
const read = name => fs.readFileSync(path.join(root,name),"utf8");
const editor = read("editor.js");
const ctx = vm.createContext({Blob,TextEncoder,TextDecoder,addEventListener(){}});
vm.runInContext(editor.slice(0,editor.indexOf("const $ =")),ctx);
vm.runInContext(read("catalog.js"),ctx);
vm.runInContext(read("recovery.js"),ctx);
const plain = value => JSON.parse(JSON.stringify(value));

test("old library entries have neutral catalog fields and compound field queries preserve order",()=>{
  const old = {id:"a",name:"Cliff_1.JPG",added:"2026-01-01"};
  const newPhoto = {id:"b",name:"Cliff_20.NEF",exif:{camera:"Nikon Z6",iso:200},
    rating:5,flag:"pick",raw:true,label:"blue",albums:[" Coast ","Coast"],keywords:["Rock","rock"]};
  assert.deepEqual(plain(ctx.cleanCatalog(old)),{rating:0,flag:"",label:"",albums:[],keywords:[]});
  const filter = {query:"camera:nikon tag:rock type:raw",album:"coast",min:4,flag:"pick",label:"blue",sort:"name"};
  assert.deepEqual(plain(ctx.catalogPhotos([old,newPhoto],filter)).map(p=>p.id),["b"]);
  assert.equal(ctx.catalogPhotos([newPhoto],{...filter,query:"camera:nikon tag:sea"}).length,0);
});

test("saved versions, masks and channel curves round-trip through a legacy-compatible library backup",async()=>{
  const state = ctx.freshEdits({channelCurves:[[[0,0],[.5,.7],[1,1]]],
    masks:[{shape:"linear",exposure:9},{shape:"invalid"}],midsat:.24});
  const photo = {id:"a",name:"coast.jpg",w:100,h:100,raw:false,rating:4,flag:"pick",albums:["Hill"],
    keywords:["Fog"],label:"blue",versions:[{id:"v1",name:"First pass",state}]};
  const backup = ctx.buildLibraryBackup({photos:[photo],sources:[{id:"a",blob:new Blob(["original"])}],
    edits:[{id:"a",...state}]});
  const [restored] = await ctx.parseLibraryBackup(backup);
  assert.equal(restored.photo.versions[0].state.masks[0].exposure,4);
  assert.equal(restored.edits.masks.length,1);
  assert.equal(restored.edits.channelCurves[0][1][1],.7);
  assert.equal(restored.edits.midsat,.24);
  assert.equal(restored.photo.label,"blue");
  assert.equal(await restored.original.text(),"original");
  const neutral=ctx.freshEdits({});
  assert.equal(neutral.masks.length,0);assert.equal(neutral.channelCurves.length,3);assert.equal(neutral.midsat,0);
});

test("all Grain looks apply through supported edit fields and leave geometry and masks intact",()=>{
  const looks=vm.runInContext("[...grainLooks.values()]",ctx);
  assert.equal(looks.length,18);
  for(const look of looks){
    const changed=ctx.freshEdits({...ctx.freshEdits(null),masks:[{shape:"radial",exposure:1}],...look});
    for(const [key,value] of Object.entries(look))assert.equal(changed[key],value);
    assert.equal(changed.masks[0].shape,"radial");
  }
});
