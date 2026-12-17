"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const context=vm.createContext({addEventListener(){}});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../patch-repair.js"),"utf8"),context);

test("Nearby-patch repair clears the blemish, preserves alpha and leaves every unmasked pixel intact",()=>{
  const width=128,height=96,cx=70,cy=42,radius=9;
  const scene=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const value=90+Math.round(14*Math.sin(x*.75)+6*Math.cos(y*.42));
    const i=4*(y*width+x);
    scene.set(Math.hypot(x-cx,y-cy)<4 ? [248,5,4,255] : [value,value+4,value+8,255],i);
  }
  const candidates=context.findRepairPatches(scene,width,height,cx,cy,radius);
  assert.ok(candidates.length>1);
  const match=candidates[0];
  assert.ok(Math.hypot(match.dx,match.dy)>2*radius);
  const repaired=scene.slice(),donor=new Uint8ClampedArray(scene.length);
  for(let y=cy-radius;y<=cy+radius;y++) for(let x=cx-radius;x<=cx+radius;x++){
    const source=4*((y+match.dy)*width+x+match.dx);
    donor.set(scene.subarray(source,source+4),4*(y*width+x));
  }
  context.fillRepairSpot(repaired,donor,width,height,cx,cy,radius,match.correction);
  const center=4*(cy*width+cx);
  assert.ok(repaired[center]<125 && repaired[center+2]>65);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const i=4*(y*width+x);
    assert.equal(repaired[i+3],scene[i+3]);
    if (Math.hypot(x-cx,y-cy)>=radius) assert.deepEqual(repaired.subarray(i,i+4),scene.subarray(i,i+4));
  }
});

test("A target with no eligible donor or visible search ring has no repair candidate",()=>{
  const small=new Uint8ClampedArray(8*8*4).fill(255);
  assert.equal(context.findRepairPatches(small,8,8,4,4,4).length,0);
  const clear=new Uint8ClampedArray(96*96*4);
  assert.equal(context.findRepairPatches(clear,96,96,48,48,4).length,0);
});
