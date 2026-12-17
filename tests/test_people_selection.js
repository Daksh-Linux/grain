"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {pathToFileURL} = require("node:url");
const root = path.resolve(__dirname,"..");
const worker = import(pathToFileURL(path.join(root,"selection-worker.mjs")).href);

test("People selection consumes RGB in the model's channel order and input range",async () => {
  const {normalizedRgb} = await worker;
  const rgba = new Uint8ClampedArray(192*192*4);
  rgba.set([255,0,128,255]);
  const input = normalizedRgb(rgba);
  assert.equal(input[0],1);
  assert.equal(input[192*192],-1);
  assert.ok(Math.abs(input[2*192*192] - (128/127.5-1)) < 1e-6);
});

test("People mask packing preserves orientation, partial coverage and ownership-independent persistence",async () => {
  const {packPeopleOutput} = await worker, dim=192, plane=dim*dim;
  const data=new Float32Array(plane*2);
  for (let y=0;y<dim;y++) for(let x=0;x<dim;x++) data[plane+y*dim+x] = y<96 ? (x<96 ? 1 : .5) : 0;
  const {bytes,count} = packPeopleOutput({type:"float32",dims:[1,2,dim,dim],data});
  assert.equal(count,96*48);
  const alpha = Buffer.from(bytes).toString("base64");
  const context = vm.createContext({atob,addEventListener(){}});
  vm.runInContext(fs.readFileSync(path.join(root,"selection.js"),"utf8"),context);
  const pixels=context.decodePeopleAlpha(alpha);
  assert.equal(pixels[0],255);
  assert.equal(pixels[95],136);
  assert.equal(pixels[95*96],0);
  const source=fs.readFileSync(path.join(root,"editor.js"),"utf8");
  vm.runInContext(source.slice(0,source.indexOf("const $ =")),context);
  const edit=context.freshEdits({masks:[{shape:"person",alpha,invert:true}]});
  assert.equal(edit.masks[0].alpha,alpha);
  assert.equal(edit.masks[0].invert,true);
  assert.equal(context.freshEdits({masks:[{shape:"person",alpha:"bad"}]}).masks.length,0);
});

test("Bundled people model and runtime match the offline integrity allowlist",() => {
  const sw=fs.readFileSync(path.join(root,"sw.js"),"utf8");
  const assets=[...sw.matchAll(/\["(\/vendor\/people\/[^"]+)","([0-9a-f]{64})"\]/g)];
  assert.equal(assets.length,4);
  for (const [,name,expected] of assets){
    const bytes=fs.readFileSync(path.join(root,name));
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"),expected,name);
  }
});

test("Connected selection keeps separated colors separate and sky only reaches top-connected areas",() => {
  const ctx = vm.createContext({btoa,atob,addEventListener(){}});
  for (const name of ["selection.js","region-selection.js"]) vm.runInContext(fs.readFileSync(path.join(root,name),"utf8"),ctx);
  const image = new Uint8ClampedArray(96*96*4);
  for (let y=0;y<96;y++) for (let x=0;x<96;x++){
    // Top sky, a dark-green ridge, then an excluded blue area of water.
    const color = y<28 || y>65 ? [100,166,211] : [39,81,38];
    image.set([...color,255],4*(y*96+x));
  }
  const sky = ctx.connectedSelection(image,"sky-color",0,0,.35);
  const water = ctx.connectedSelection(image,"region",40,85,.35);
  const pixels = encoded => ctx.decodePeopleAlpha(encoded.alpha);
  assert.equal(sky.count,96*28);
  assert.equal(pixels(sky)[10*96+15],255);
  assert.equal(pixels(sky)[80*96+15],0);
  assert.equal(pixels(water)[80*96+15],255);
  assert.equal(pixels(water)[10*96+15],0);
  assert.ok(pixels(sky)[27*96+15] > 0 && pixels(sky)[27*96+15] < 255);
});

test("The bundled CPU model runs on a uniform frame",async () => {
  const {env} = await import(pathToFileURL(path.join(root,"vendor/people/ort.wasm.min.mjs")).href);
  // Node cannot fetch file: URLs. Use the same local WASM bytes that the worker requests by URL.
  env.wasm.wasmBinary=fs.readFileSync(path.join(root,"vendor/people/ort-wasm-simd-threaded.wasm"));
  const {inferPeople} = await worker;
  const {bytes,count} = await inferPeople(new Uint8ClampedArray(192*192*4).fill(128),
    fs.readFileSync(path.join(root,"vendor/people/people.onnx")));
  assert.equal(bytes.length,4608);
  assert.equal(count,0);
});
