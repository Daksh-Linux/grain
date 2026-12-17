"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const sandbox=vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../panorama.js"),"utf8"),sandbox);
const pano=vm.runInContext("GrainPanorama",sandbox);
Object.assign(sandbox,{Blob,DataView,Uint8Array,ReadableStream,CompressionStream,setTimeout});
for(const file of ["presentation.js","panorama-export.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname,"..",file),"utf8"),sandbox);
const original=vm.runInContext("GrainPanoramaExport",sandbox);
// Render views of one deterministic field with edges at multiple scales.
function subject(x,y){
  const a=Math.sin(.033*x+.046*y)+Math.cos(.079*y-.015*x)+Math.sin(.13*x+.019*y);
  const tile=((Math.floor(x/19)*17+Math.floor(y/13)*23)%31)/30;
  return Math.round(105+18*a+52*tile);
}
function frame(w,h,x0,y0,gain=1,offset=0){
  const data=new Uint8ClampedArray(4*w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const v=gain*subject(x+x0,y+y0)+offset,i=(y*w+x)*4;
    data[i]=v;data[i+1]=v*.93;data[i+2]=v*.61;data[i+3]=255;
  }
  return {w,h,data};
}
test("horizontal and vertical matching recover the known overlap across an exposure change",()=>{
  const A=frame(209,139,100,150);
  for(const [dx,dy,direction] of [[97,-9,"right"],[-91,11,"left"],[7,56,"down"],[-8,-72,"up"]]){
    const B=frame(209,139,100+dx,150+dy,1.08,3);
    const result=pano.align(A,B,direction);
    assert.equal(result.dx,dx);assert.equal(result.dy,dy);
    assert.ok(result.confident,JSON.stringify(result));
  }
});
test("featureless input requests manual alignment with a valid overlapping starting position",()=>{
  const A=frame(80,60,0,0,0,120),B=frame(80,60,0,0,0,140);
  const guess=pano.align(A,B,"right");
  assert.equal(guess.confident,false);assert.ok(guess.dx>0);
  assert.ok(pano.overlap(A,B,guess.dx,guess.dy).ratio>.15);
});
test("a three-frame translated panorama preserves original pixels and crops uneven top/bottom edges",()=>{
  const frames=[frame(86,67,0,0),frame(86,67,42,-4),frame(86,67,82,3)];
  const offsets=[{dx:42,dy:-4},{dx:40,dy:7}];
  const plan=pano.layout(frames,offsets,true,"right");
  assert.equal(plan.w,168);assert.equal(plan.h,60);assert.equal(plan.top,3);
  const before=Buffer.from(frames[0].data);
  for(let y=0;y<plan.h;y+=13){
    const rows=Math.min(13,plan.h-y),strip=pano.stripe(plan,y,rows);
    for(let dy=0;dy<rows;dy+=4)for(let x=0;x<plan.w;x+=3){
      const i=(dy*plan.w+x)*4;
      assert.ok(Math.abs(strip[i]-subject(x,y+dy+3))<=1);
      assert.equal(strip[i+3],255);
    }
  }
  assert.deepEqual(Buffer.from(frames[0].data),before);
  const full=pano.layout(frames,offsets,false,"right");
  const top=pano.stripe(full,0,1);
  assert.equal(top[3],0);assert.equal(top[45*4+3],255);
});
test("seam weighting blends in linear light and maintains a gradual transition",()=>{
  const a=frame(40,24,0,0,0,0),b=frame(40,24,0,0,0,250);
  const plan=pano.layout([a,b],[{dx:20,dy:0}],true,"right");
  const strip=pano.stripe(plan,12,1);
  let previous=0;
  for(let x=0;x<plan.w;x++){
    const value=strip[x*4];assert.ok(value>=previous);previous=value;
  }
  assert.ok(strip[30*4]>170 && strip[30*4]<190);
});

test("cylindrical projection converts a rotating pinhole-camera sweep into the expected translation",()=>{
  const w=240,h=150,geom=pano.cylinderGeometry(w,h,74),f=geom.focal;
  assert.ok(geom.w<w && geom.h<h);
  function camera(yaw){
    const sensor=frame(w,h,0,0);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const ray=Math.atan((x+.5-w/2)/f);
      const value=subject(400+f*(ray+yaw),220+(y+.5-h/2)*Math.cos(ray));
      const i=(y*w+x)*4;sensor.data[i]=sensor.data[i+1]=sensor.data[i+2]=value;
    }
    const projected={w:geom.w,h:geom.h,data:new Uint8ClampedArray(4*geom.w*geom.h)};
    for(let y=0;y<geom.h;y+=17)pano.projectRows(sensor,geom,projected.data,y,Math.min(geom.h,y+17));
    return projected;
  }
  const A=camera(0),B=camera(83/f),match=pano.align(A,B,"right");
  assert.equal(match.dx,83);assert.equal(match.dy,0);assert.ok(match.confident);
  for(const i of [3,4*(geom.w-1)+3,A.data.length-1])assert.equal(A.data[i],255);
  const x=102,y=46,i=(y*geom.w+x)*4,j=(y*geom.w+x-83)*4;
  assert.ok(Math.abs(A.data[i]-B.data[j])<=3);
});

test("cylindrical scratch bands match the complete inverse projection across tile boundaries",()=>{
  const src=frame(857,209,0,0),g=pano.cylinderGeometry(src.w,src.h,93);
  const ctx={getImageData(x,y,width,height){
    const data=new Uint8ClampedArray(width*height*4);
    for(let i=0;i<height;i++)data.set(src.data.subarray(((y+i)*src.w+x)*4,((y+i)*src.w+x+width)*4),i*width*4);
    return {width,height,data};
  }};
  const whole=new Uint8ClampedArray(g.w*g.h*4);
  pano.projectRows(src,g,whole,0,g.h);
  for(let y=0;y<g.h;y+=19){
    const count=Math.min(19,g.h-y),band=original.cylinderBand(ctx,src.w,src.h,g,y,count);
    assert.deepEqual(Buffer.from(band),Buffer.from(whole.subarray(4*g.w*y,4*g.w*(y+count))));
  }
});

test("streamed PNG checksums and decoded rows match the reference blend across source bands",async()=>{
  const zlib=require("node:zlib"),a=frame(191,173,40,50),b=frame(129,166,142,45);
  const plan=pano.layout([a,b],[{dx:102,dy:-5}],false,"right");
  const placed=plan.placed.map(({frame,x,y})=>({x,y,frame:{w:frame.w,h:frame.h,pixels:new Blob([frame.data])}}));
  const staged={...plan,placed};
  const png=Buffer.from(await (await original.png(staged,()=>{},()=>{})).arrayBuffer());
  const parts=[];
  for(let p=8;p<png.length;){
    const length=png.readUInt32BE(p),type=png.toString("ascii",p+4,p+8),end=p+8+length;
    assert.equal(zlib.crc32(png.subarray(p+4,end)),png.readUInt32BE(end));
    if(type==="IDAT")parts.push(png.subarray(p+8,end));
    if(type==="IHDR")assert.deepEqual([png.readUInt32BE(p+8),png.readUInt32BE(p+12)],[plan.w,plan.h]);
    p=end+4;
  }
  const pixels=zlib.inflateSync(Buffer.concat(parts)),stride=plan.w*4;
  assert.equal(pixels.length,(stride+1)*plan.h);
  for(let y=0;y<plan.h;y++){
    const first=y*(stride+1);
    assert.equal(pixels[first],1);
    const row=pixels.subarray(first+1,first+1+stride);
    for(let i=4;i<row.length;i++)row[i]+=row[i-4];
    assert.deepEqual(row,Buffer.from(pano.stripe(plan,y,1)));
  }
  let progressed=false;
  await assert.rejects(original.png(staged,()=>{if(progressed)throw new Error("cancelled");},()=>{progressed=true;}),/cancelled/);
});
