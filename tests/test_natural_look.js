"use strict";

const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../editor.js"),"utf8");
const context=vm.createContext({document:{querySelector:()=>null}});
vm.runInContext(source.slice(0,source.indexOf("/* ------------------------------------------------------------ gl state")),context);
const fresh=saved=>context.freshEdits(saved);
const display=(rgb,profile="natural")=>Array.from(context.rawDisplayColor(rgb,profile));
const decode=x=>x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4);
const encode=x=>x<=.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-.055;
const luminance=rgb=>rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
const close=(a,b,description)=>assert.ok(Math.abs(a-b)<1e-10,description+": "+a+" vs "+b);

test("new edit state chooses Natural while legacy and invalid profile records retain Classic",()=>{
  assert.equal(fresh(null).rawProfile,"natural");assert.equal(fresh(undefined).rawProfile,"natural");
  assert.equal(fresh({}).rawProfile,"classic");assert.equal(fresh({exposure:1}).rawProfile,"classic");
  for(const value of [undefined,null,"","Natural","unknown",0,false,{},[]])
    assert.equal(fresh({rawProfile:value}).rawProfile,"classic");
  assert.equal(fresh({rawProfile:"natural"}).rawProfile,"natural");
  assert.equal(fresh({rawProfile:"classic"}).rawProfile,"classic");
});

test("profile survives saved-record, edit-copy and backup-style JSON normalization",()=>{
  for(const rawProfile of ["natural","classic"]){
    const original=fresh({rawProfile,exposure:1.25,hsl:[[.2,-.3,.4]],geometry:{angle:3,crop:[.1,.2,.7,.6]}});
    const roundtrip=fresh(JSON.parse(JSON.stringify(original)));
    assert.equal(roundtrip.rawProfile,rawProfile);assert.equal(roundtrip.exposure,1.25);
    assert.deepEqual(Array.from(roundtrip.hsl[0]),[.2,-.3,.4]);assert.equal(roundtrip.geometry.angle,3);
    original.hsl[0][0]=.8;assert.equal(roundtrip.hsl[0][0],.2,"normalizing must not share editable arrays");
  }
});

test("Natural preserves neutral sRGB low/mid tones and opens the fixed-curve shadows",()=>{
  for(const rgb of [[0,0,0],[.018,.018,.018],[.18,.18,.18],[.5,.5,.5],[.5,.2,.1],[.1,.6,.3]]){
    assert.ok(luminance(rgb)<=.75);
    const result=display(rgb);
    for(let c=0;c<3;c++)close(result[c],encode(rgb[c]),"unaltered neutral low/mid-tone transfer");
  }
  assert.ok(display([.018,.018,.018])[0]>display([.018,.018,.018],"classic")[0]);
});

test("Natural shoulder has continuous slope, retained bright gradation and bounded HDR output",()=>{
  const epsilon=1e-6,knee=.75;
  const gray=value=>decode(display([value,value,value])[0]);
  close(gray(knee),knee,"knee position");
  const leftSlope=(gray(knee)-gray(knee-epsilon))/epsilon;
  const rightSlope=(gray(knee+epsilon)-gray(knee))/epsilon;
  assert.ok(Math.abs(leftSlope-1)<1e-5 && Math.abs(rightSlope-1)<1e-5,"shoulder slope joins the neutral ramp smoothly");
  const clouds=[1.2,1.5,2].map(gray);
  assert.ok(clouds[0]<clouds[1] && clouds[1]<clouds[2] && clouds[2]<1,"bright values retain distinct luminances");
  assert.ok(gray(32)>gray(8) && gray(32)<1,"HDR values approach white without a hard cutoff");
});

test("Natural color compression preserves luminance and chromatic direction without channel clipping",()=>{
  const knee=.75;
  for(const rgb of [[.2,.8,.1],[2,.3,.1],[.1,.2,3],[4,.8,.2],[.8,4,.2],[8,2,.8],[32,32,32]]){
    const encoded=display(rgb),linear=encoded.map(decode),inputLuminance=luminance(rgb),mapped=luminance(linear);
    assert.ok(encoded.every(x=>Number.isFinite(x) && x>=0 && x<=1));
    const expected=inputLuminance<=knee?inputLuminance:knee+.25*(inputLuminance-knee)/(inputLuminance-knee+.25);
    close(mapped,expected,"mapped luminance survives gamut compression");
    const chroma=rgb.map(value=>value-inputLuminance),resultChroma=linear.map(value=>value-mapped);
    let scale;
    for(let channel=0;channel<3;channel++){
      if(Math.abs(chroma[channel])<1e-10){close(resultChroma[channel],0,"neutral component");continue;}
      const ratio=resultChroma[channel]/chroma[channel];
      assert.ok(ratio>=-1e-10,"chroma direction cannot flip");
      if(scale===undefined)scale=ratio;else close(ratio,scale,"common chroma scale preserves hue direction");
    }
  }
});

test("Natural gray and colored exposure sweeps have monotonic luminance from -5 through +5 EV",()=>{
  for(const rgb of [[0,0,0],[.018,.018,.018],[.18,.18,.18],[1,1,1],[1,.2,.05],[.05,1,.2],[.05,.2,1]]){
    let prior=-1;
    for(let step=-500;step<=500;step++){
      const pixels=display(rgb.map(value=>value*2**(step/100)));
      assert.ok(pixels.every(value=>Number.isFinite(value) && value>=0 && value<=1));
      const current=luminance(pixels.map(decode));
      assert.ok(current+1e-12>=prior,"increasing exposure cannot reduce rendered luminance");prior=current;
    }
  }
});

test("Classic CPU thumbnail transform preserves the established repaired profile",()=>{
  for(const [input,expected] of [[0,0],[.018,.12343449892217888],[.18,.45311139167013403],
    [.5,.7428072283739328],[1,.9804374822524798],[8,1]])
    close(display([input,input,input],"classic")[0],expected,"Classic thumbnail/display match");
});

test("new RAW thumbnails use the chosen unedited display profile",async()=>{
  const begin=source.indexOf("async function thumbFromRaw"),end=source.indexOf("let statusTimer",begin);
  context.THUMB=320;
  context.OffscreenCanvas=class {
    constructor(width,height){this.width=width;this.height=height;}
    getContext(){return {createImageData:(width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData:image=>{this.image=image;}};}
    async convertToBlob(){return {pixels:Array.from(this.image.data)};}
  };
  vm.runInContext(source.slice(begin,end),context);
  const heap=new Uint16Array([0,11796,11796,11796,65535,13107,3277]);
  const decoded={HEAPU16:heap,_grain_data:()=>2};
  for(const profile of ["natural","classic"]){
    const thumbnail=await context.thumbFromRaw(decoded,2,1,3,profile),expected=[];
    for(const offset of [1,4])expected.push(...display(Array.from(heap.slice(offset,offset+3),x=>x/65535),profile).map(x=>Math.round(x*255)),255);
    assert.deepEqual(thumbnail.pixels,expected);
  }
});
