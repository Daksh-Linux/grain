"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.join(__dirname,"..");
const read=name=>fs.readFileSync(path.join(root,name),"utf8");
let native;
try {native=require(process.env.GRAIN_CANVAS_MODULE || "@napi-rs/canvas");} catch {}
const context=vm.createContext({document:{createElement:()=>native.createCanvas(1,1)}});
for (const name of ["optics.js","retouch.js","viewport.js"]) vm.runInContext(read(name),context);
const optics=vm.runInContext("GrainOptics",context),geometry=vm.runInContext("GrainGeometry",context);
const pixel=(canvas,x,y)=>[...canvas.getContext("2d").getImageData(x,y,1,1).data];
function ramp(width,height){
  const c=native.createCanvas(width,height),ctx=c.getContext("2d"),image=ctx.createImageData(width,height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)image.data.set([x*255/(width-1),x*255/(width-1),x*255/(width-1),255],4*(width*y+x));
  ctx.putImageData(image,0,0);return c;
}
test("manual optics is neutral on legacy photos, bounds imported values and never maps outside the original",()=>{
  assert.equal(optics.active(optics.normalize(null)),false);
  assert.equal(optics.normalize({red:5}).red,1);assert.equal(optics.normalize({blue:Infinity}).blue,0);
  for(const distortion of [-1,0,1])for(const red of [-1,1])for(const blue of [-1,1]){
    const settings={distortion,red,blue};
    for(const [x,y] of [[0,0],[1,1],[.12,.86],[.99,0],[.5,.5]]){
      const p=optics.sourcePoint([x,y],640,480,settings);
      assert.ok(p.every(v=>v>=0 && v<=1));
      if(x===.5 && y===.5)assert.deepEqual([...p],[.5,.5]);
    }
  }
});
test("the manual warp samples the expected original coordinate at two resolutions and under rotation",{skip:!native},()=>{
  const src=ramp(240,120),settings={distortion:-.9,red:0,blue:0};
  const exportPhoto=geometry.draw(native.createCanvas(1,1),src,{quarterTurns:1},{optics:settings});
  const preview=geometry.draw(native.createCanvas(1,1),src,{quarterTurns:1},{optics:settings,maxEdge:120});
  const sx=195.5/240,sy=31.5/120;
  const p=optics.sourcePoint([sx,sy],240,120,settings);
  assert.ok(Math.abs(pixel(exportPhoto,88,195)[1]-(p[0]*240-.5)*255/239)<=1);
  assert.ok(Math.abs(pixel(preview,44,97)[1]-pixel(exportPhoto,88,195)[1])<=2);
  assert.ok(Math.abs(pixel(exportPhoto,88,195)[1]-pixel(src,195,31)[1])>4);
});
test("lateral channel alignment moves red and blue independently and leaves the optical center fixed",{skip:!native},()=>{
  const src=ramp(401,101),settings={distortion:0,red:-1,blue:1};
  const ctx=src.getContext("2d");
  for(let x=350;x<401;x++){
    const v=(x-350)*5;
    ctx.fillStyle="rgb("+v+","+v+","+v+")";ctx.fillRect(x,0,1,101);
  }
  const out=geometry.draw(native.createCanvas(1,1),src,null,{optics:settings});
  const right=pixel(out,390,50);
  assert.ok(right[0]<right[1] && right[1]<right[2],right);
  assert.deepEqual(pixel(out,200,50),pixel(src,200,50));
});
test("cloned source texture travels through lens correction before framing",{skip:!native},()=>{
  const src=native.createCanvas(240,120),ctx=src.getContext("2d");
  ctx.fillStyle="#24415b";ctx.fillRect(0,0,240,120);
  ctx.fillStyle="#99aa11";ctx.fillRect(48,54,14,14);
  const settings={distortion:-1,red:0,blue:0};
  const p=optics.sourcePoint([.83,.5],240,120,settings);
  const retouch=[{mode:"clone",points:[p],source:[.23,.5],radius:.045,feather:.1,opacity:1}];
  const out=geometry.draw(native.createCanvas(1,1),src,{quarterTurns:1},{optics:settings,retouch});
  assert.deepEqual(pixel(out,59,199),[153,170,17,255]);
  assert.deepEqual(pixel(src,199,60),[36,65,91,255]);
});
test("optics and denoise survive edit undo and redo without changing old photo defaults",()=>{
  const state=vm.createContext({document:{},addEventListener(){},dispatchEvent(){},CustomEvent:class{},
    $:()=>null,syncPanel(){},uploadCurve(){},paintCurve(){},render(){},queueSave(){}});
  vm.runInContext(read("optics.js"),state);
  const editor=read("editor.js");
  vm.runInContext(editor.slice(0,editor.indexOf("const $ =")),state);
  const recovery=read("recovery.js");
  vm.runInContext(recovery.slice(0,recovery.indexOf("function readLocalEditRecord")),state);
  vm.runInContext('let db={name:"demo"};function updateHistoryButtons(){};current={id:"image"};resetHistory(current.id,edits);'+
    'commitEditChange(()=>{edits.optics.red=.4;edits.lumanoise=.45;edits.chromanoise=.85;});recordEditHistory();',state);
  assert.equal(vm.runInContext("edits.optics.red",state),.4);
  vm.runInContext("moveEditHistory(-1)",state);
  assert.equal(vm.runInContext("edits.lumanoise",state),0);assert.equal(vm.runInContext("edits.optics.red",state),0);
  vm.runInContext("moveEditHistory(1)",state);
  assert.equal(vm.runInContext("edits.chromanoise",state),.85);
  assert.equal(vm.runInContext("freshEdits(JSON.parse(JSON.stringify(edits))).optics.red",state),.4);
});
