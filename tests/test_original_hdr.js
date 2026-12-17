"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const root=path.join(__dirname,".."),read=name=>fs.readFileSync(path.join(root,name),"utf8");
function harness(extra={}){
  const ctx=vm.createContext({Blob,TextEncoder,Uint8Array,Uint16Array,Float32Array,Uint8ClampedArray,DOMException,setTimeout,console,...extra});
  vm.runInContext(read("photo-scratch.js"),ctx);vm.runInContext(read("compare-merge.js"),ctx);return ctx;
}
const noop=()=>{};
test("native strips refine a scaled shift, preserve >2048 detail and write a complete HDR in bounded chunks",async()=>{
  const c=harness(),w=2776,h=195,dx=5,dy=-2;
  function source(gain,dx=0,dy=0){
    const data=new Uint16Array(w*h*3);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const sx=x-dx,sy=y-dy,i=3*(y*w+x);
      const light=0.15+0.035*Math.sin(sx*0.09+sy*0.04)+0.04*Math.cos(sx*0.007-sy*0.12)+0.035*Math.sin(sx*7+sy*5+sx*sy);
      for(let k=0;k<3;k++)data[i+k]=Math.round(light*gain*65535*(1-0.15*k));
    }
    return {w,h,rgb:data,blob:new Blob([data])};
  }
  const a=source(1),b=source(2,dx,dy),parts=[];
  const plan={previewW:694,previewH:49,align:true,shifts:[{dx:0,dy:0},{dx:1,dy:-1}],evs:[0,1]};
  const result=await c.writeOriginalHDR([a,b],plan,async bytes=>{parts.push(bytes);},noop);
  assert.equal(result.w,w-dx);assert.equal(result.h,h+dy);assert.equal(result.shifts[1].dx,dx);assert.equal(result.shifts[1].dy,dy);
  assert.ok(parts.length>2);assert.ok(parts.every(chunk=>chunk.byteLength<8*1024*1024));
  const hdr=Buffer.from(await new Blob(parts).arrayBuffer());
  const expected=c.fuseBracketRows([a,b],[{dx:0,dy:0},{dx,dy}],c.bracketGains(plan.evs),0,-dy,result.w,result.h);
  const full=Buffer.from(await c.radianceFile({w:result.w,h:result.h,rgbe:expected}).arrayBuffer());
  assert.deepEqual(hdr,full);
  const p=(70*result.w+2300)*4;
  assert.notDeepEqual([...expected.slice(p,p+4)],[...expected.slice(p+4,p+8)]);
});

test("cancelling after the first native band stops reading or writing further bands",async()=>{
  const c=harness(),w=2300,h=210,blob=new Blob([new Uint16Array(w*h*3)]),frames=[{w,h,blob},{w,h,blob}];
  let cancelled=false,writes=0;
  await assert.rejects(c.writeOriginalHDR(frames,{previewW:1024,previewH:94,align:false,shifts:[{dx:0,dy:0},{dx:0,dy:0}],evs:[0,1]},
    async (_bytes,done)=>{writes++;if(done>0)cancelled=true;},()=>{if(cancelled)throw new DOMException("Cancelled","AbortError");}),{name:"AbortError"});
  assert.equal(writes,2);
});

test("scratch chunks are immutable and a failed disk-backed job releases its temporary directory",async()=>{
  const c=harness(),buf=new Uint8Array([1,2]);
  const independent=await c.withLocalPhotoScratch(noop,async store=>{
    const temp=await store.writeFile("pixels",async output=>{await output.write(buf);buf[0]=9;});
    return new Blob([await temp.arrayBuffer()]);
  });
  assert.deepEqual([...new Uint8Array(await independent.arrayBuffer())],[1,2]);
  let deleted=false,closed=false;
  const job={getFileHandle:async()=>({createWritable:async()=>({write:async()=>{},close:async()=>{closed=true;},abort:async()=>{}}),getFile:async()=>new Blob([buf])})};
  const parent={async*entries(){},getDirectoryHandle:async()=>job,removeEntry:async()=>{deleted=true;}};
  Object.assign(c,{crypto:{randomUUID:()=>"12345678-1234-4321-8321-123456789abc"},navigator:{storage:{getDirectory:async()=>({getDirectoryHandle:async()=>parent})},locks:{request:async(_name,fn)=>fn({})}}});
  await assert.rejects(c.withLocalPhotoScratch(noop,async store=>{await store.writeFile("pixels",writer=>writer.write(buf));throw new Error("cancelled");}),/cancelled/);
  assert.ok(closed);assert.ok(deleted);
});

test("original RAW staging asks for full decoding, reads native channel order, and releases source ownership on cancellation",async()=>{
  const c=harness(),heap=new Uint16Array([11,12,13,14, 21,22,23,24, 31,32,33,34, 41,42,43,44]);
  let released=false;
  Object.assign(c,{dbGet:async()=>({blob:new Blob(["sensor"])}),withRAW:async(blob,consume,opts)=>{
    assert.equal(opts.full,true);
    try{return await consume({M:{_grain_bits:()=>16,HEAPU16:heap,_grain_data:()=>0},w:2,h:2,colors:4});}
    finally{released=true;}
  }});
  await assert.rejects(c.withOriginalLinearPixels({id:"a",name:"a.dng",raw:true},noop,pixels=>{
    assert.deepEqual([...pixels.readRect(1,0,1,2)],[21,22,23,41,42,43]);throw new DOMException("Cancelled","AbortError");
  }),{name:"AbortError"});
  assert.ok(released);
});
