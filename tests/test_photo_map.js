"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const root=path.join(__dirname,".."),read=name=>fs.readFileSync(path.join(root,name),"utf8");
const editor=read("editor.js"),recovery=read("recovery.js");
const c=vm.createContext({Blob,TextEncoder,TextDecoder});
vm.runInContext(editor.slice(0,editor.indexOf("const $ =")),c);
vm.runInContext(read("photo-map.js"),c);
vm.runInContext(recovery,c);
test("manual photo coordinates reject invalid or missing values and keep west, south and zero",()=>{
  for(const value of [null,{}, {lat:"0",lon:0},{lat:null,lon:0},{lat:0,lon:Infinity},{lat:91,lon:0},{lat:0,lon:-181}])assert.equal(c.cleanPhotoLocation(value),null);
  assert.equal(c.cleanPhotoLocation({lat:0,lon:0}).lon,0);
  const p=c.cleanPhotoLocation({lat:-33.12345678,lon:-120,place:"  West coast  "});
  assert.equal(p.lat,-33.123457);assert.equal(p.lon,-120);assert.equal(p.place,"West coast");
  assert.equal(c.cleanPhotoLocation({lat:90,lon:180,place:"a".repeat(200)}).place.length,120);
});
test("local map projection and inverse wrap the date line consistently",()=>{
  const view={lon:175,lat:-20,zoom:4};
  for(const lon of [178,-179,-170,160])for(const lat of [-10,-20,-30]){
    const p=c.mapPoint(view,lon,lat,800,400),recovered=c.pointLocation(view,p.x,p.y,800,400);
    assert.ok(Math.abs(recovered.lat-lat)<1e-10);assert.ok(Math.abs(recovered.lon-lon)<1e-10);
  }
  assert.equal(c.pointLocation({lon:0,lat:85,zoom:1},0,0,800,400).lat,90);
});
test("map query combines location and photo tags; backups round-trip manual locations including old untagged photos",async()=>{
  const row={id:"p",name:"wedding.jpg",raw:false,w:6,h:4,keywords:["family"],location:{lat:45.25,lon:12.25,place:"Venice"}};
  const old={...row,id:"old",name:"old.jpg",location:undefined};
  assert.equal(c.mapPhotos([row,old],"VENICE family").length,1);
  const archive=c.buildLibraryBackup({photos:[row,old],edits:[],sources:[row,old].map(r=>({id:r.id,blob:new Blob(["original"])}))});
  const results=await c.parseLibraryBackup(archive);assert.equal(results[0].photo.location.place,"Venice");assert.equal(results[0].photo.location.lon,12.25);
  assert.equal(results[1].photo.location,null);
});
test("shipped map is a bounded offline coastline and is served and precached with the map module",()=>{
  const land=JSON.parse(read("map-land.json"));
  assert.equal(land.rings.length,128);assert.equal(land.rings.flat().length,5143);
  for(const [lon,lat] of land.rings.flat())assert.ok(lon>=-180 && lon<=180 && lat>=-90 && lat<=90);
  for(const name of ["/photo-map.js","/map-land.json"]){assert.ok(read("server.py").includes('"'+name+'"'));assert.ok(read("sw.js").includes('"'+name+'"'));}
});
