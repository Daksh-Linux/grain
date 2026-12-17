"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname,"..");
let native;
try { native = require(process.env.GRAIN_CANVAS_MODULE || "@napi-rs/canvas"); } catch {}
const context = vm.createContext({document:{createElement:() => native.createCanvas(1,1)}});
vm.runInContext(fs.readFileSync(path.join(root,"retouch.js"),"utf8"),context);
vm.runInContext(fs.readFileSync(path.join(root,"viewport.js"),"utf8"),context);
const retouch = vm.runInContext("GrainRetouch",context), geom = vm.runInContext("GrainGeometry",context);
const getPixel = (canvas,x,y) => [...canvas.getContext("2d").getImageData(x,y,1,1).data];
const stamp = (mode,x,y,extra) => ({mode,points:[[x,y]],source:[.25,.5],radius:.09,feather:.4,opacity:1,...extra});

test("retouch normalization isolates legacy photos, sanitizes imports and deep-copies stroke paths",() => {
  const input = [stamp("clone",.75,.5),{mode:"invalid",points:[[.1,.1]]},
    {mode:"brush",points:[[0,NaN]]},stamp("brush",-2,4,{radius:99,exposure:20,saturation:-3})];
  const saved = retouch.normalize(input);
  assert.equal(retouch.normalize(null).length,0);
  assert.equal(saved.length,2);
  assert.equal(saved[1].radius,.15); assert.equal(saved[1].exposure,3); assert.equal(saved[1].saturation,-1);
  assert.deepEqual([...saved[1].points[0]],[0,1]);
  assert.equal(retouch.normalize(Array(100).fill(input[0])).length,retouch.operationLimit);
  input[0].points[0][0] = .1;
  assert.equal(saved[0].points[0][0],.75);
  const editor = fs.readFileSync(path.join(root,"editor.js"),"utf8");
  vm.runInContext(editor.slice(0,editor.indexOf("/* ---------------------------------------------------------------- state")),context);
  context.sample = {retouch:saved};
  assert.equal(vm.runInContext("freshEdits(null).retouch.length",context),0);
  assert.equal(vm.runInContext("freshEdits(sample).retouch[1].mode",context),"brush");
});

test("a displayed point maps back to its uncropped original after all quarter turns, flips and straightening",() => {
  const width = 640,height = 360;
  for (const turns of [0,1,2,3]) for (const flipH of [false,true]) for (const flipV of [false,true]){
    const g = {quarterTurns:turns,flipH,flipV,angle:8.75,crop:[.12,.14,.67,.65]};
    const d = geom.dimensions(width,height,g);
    const u=.39,v=.54, [sx,sy] = retouch.sourcePoint(u,v,width,height,d);
    let x = (sx-.5)*width, y = (sy-.5)*height;
    const q = turns*Math.PI/2, a = g.angle*Math.PI/180;
    const tx = (x*Math.cos(q)-y*Math.sin(q))*(flipH?-1:1);
    const ty = (x*Math.sin(q)+y*Math.cos(q))*(flipV?-1:1);
    x = tx*Math.cos(a)-ty*Math.sin(a); y = tx*Math.sin(a)+ty*Math.cos(a);
    assert.ok(Math.abs((x/d.safeWidth+.5-g.crop[0])/g.crop[2]-u)<1e-10);
    assert.ok(Math.abs((y/d.safeHeight+.5-g.crop[1])/g.crop[3]-v)<1e-10);
  }
});

test("clone and heal transfer source texture; healing also matches the destination surround",{skip:!native},() => {
  const src = native.createCanvas(200,100), ctx=src.getContext("2d");
  ctx.fillStyle="#406080";ctx.fillRect(0,0,100,100);
  ctx.fillStyle="#7090a0";ctx.fillRect(100,0,100,100);
  ctx.fillStyle="#243444";ctx.fillRect(48,48,5,5);
  ctx.fillStyle="#fa0101";ctx.fillRect(148,48,5,5);
  const clone = geom.draw(native.createCanvas(1,1),src,null,{retouch:[stamp("clone",.75,.5)]});
  assert.deepEqual(getPixel(clone,150,50),getPixel(src,50,50));
  const heal = geom.draw(native.createCanvas(1,1),src,null,{retouch:[stamp("heal",.75,.5)]});
  assert.deepEqual(getPixel(heal,150,50),[0x54,0x64,0x64,255]);
  assert.deepEqual(getPixel(src,150,50),[250,1,1,255]);
  assert.deepEqual(getPixel(heal,100,75),getPixel(src,100,75));
});

test("a connected exposure brush retains its position in a scaled preview and rotated export",{skip:!native},() => {
  const src = native.createCanvas(256,128), ctx=src.getContext("2d");
  ctx.fillStyle="#808080";ctx.fillRect(0,0,256,128);
  const stroke=stamp("brush",.20,.30,{points:[[.20,.30],[.70,.30]],exposure:1,saturation:0});
  const exportView = geom.draw(native.createCanvas(1,1),src,{quarterTurns:1},{retouch:[stroke]});
  const preview = geom.draw(native.createCanvas(1,1),src,{quarterTurns:1},{maxEdge:128,retouch:[stroke]});
  const value = getPixel(exportView,90,100)[0];
  assert.ok(value>=174 && value<=177);
  assert.ok(Math.abs(value-getPixel(preview,45,50)[0])<=1);
  assert.equal(getPixel(exportView,35,100)[0],128);
});

test("before view bypasses strokes and original export reapplies them from saved edits",() => {
  const viewport = fs.readFileSync(path.join(root,"viewport.js"),"utf8");
  const calls = [], edits = {geometry:null,retouch:[stamp("clone",.6,.5)]};
  const frame = {style:{}},stage = {clientWidth:100,clientHeight:100,getBoundingClientRect:() => ({left:0,top:0})};
  const sandbox = vm.createContext({edits,cv:{width:100,height:100},current:{id:"test"},bypass:true,exportBusy:false,
    GrainGeometry:{dimensions:geom.dimensions,draw:(_target,_source,_geometry,options) => calls.push(options)},
    document:{createElement:() => ({}),querySelectorAll:() => []},getComputedStyle:() => ({}),
    $:selector => ({"#image-frame":frame,"#stage":stage,"#preview":{}})[selector]});
  vm.runInContext(viewport.slice(viewport.indexOf("const grainViewport")),sandbox);
  vm.runInContext("syncGeometryControls=()=>{};drawPreview();bypass=false;drawPreview();getOutputCanvas();",sandbox);
  assert.equal(calls[0].retouch.length,0);
  assert.equal(calls[1].retouch,edits.retouch);
  assert.equal(calls[2].retouch,edits.retouch);
});
