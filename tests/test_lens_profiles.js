"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const fixture=require("./profile-fixture.cjs");
const root=path.join(__dirname,".."),read=name=>fs.readFileSync(path.join(root,name),"utf8");
let native;try{native=require(process.env.GRAIN_CANVAS_MODULE || "@napi-rs/canvas");}catch{}
const c=vm.createContext({document:{createElement:()=>native.createCanvas(1,1)}});
for(const file of ["vendor/lensfun/profiles.js","lens-profiles.js","optics.js","retouch.js","viewport.js"])vm.runInContext(read(file),c);
const profiles=vm.runInContext("GrainProfiles",c), optics=vm.runInContext("GrainOptics",c);
const geometry=vm.runInContext("GrainGeometry",c);
const metadata={camera:"Canon EOS 5D Mark III",lens:"EF50mm f/1.8 II",focalMm:50};
const auto={mode:"auto"};

test("Known Canon prime selects measured coefficients and full-frame calibration; ambiguous or missing data stays neutral",()=>{
  const result=profiles.resolve(auto,{exif:metadata});
  assert.equal(result.focal,50);
  assert.equal(result.polynomial[3],.00163);
  assert.equal(result.polynomial[2],-.01449);
  assert.equal(result.red[0],1.0000353);
  assert.equal(profiles.data.lenses[result.lens][3],1);
  for(const difference of [{camera:"different camera"},{lens:"different 50mm lens"},{focalMm:65},{focalMm:0}]){
    assert.equal(profiles.resolve(auto,{exif:{...metadata,...difference}}),null);
  }
  const body=profiles.cameraFor(metadata);
  const manual={mode:"manual",body,lens:result.lens,focal:50};
  assert.equal(profiles.resolve(manual,{exif:{}}).key,result.key);
  assert.equal(profiles.resolve(null,{exif:metadata}),null);
  assert.equal(optics.active(optics.normalize({})),false);
});

test("A calibrated lens alters image pixels and matches the source-coordinate map used by masks",{skip:!native},()=>{
  c.current={exif:{camera:"Canon EOS 5D Mark III",lens:"Canon EF 24-105mm f/4L IS USM",focalMm:24}};
  const result=profiles.resolve(auto,c.current);
  assert.ok(result);
  const input=native.createCanvas(300,200), ctx=input.getContext("2d"), image=ctx.createImageData(300,200);
  for(let y=0;y<200;y++)for(let x=0;x<300;x++)image.data.set([x*.8,x*.8,x*.8,255],4*(300*y+x));
  ctx.putImageData(image,0,0);
  const settings=optics.normalize({profile:auto});
  const corrected=geometry.draw(native.createCanvas(1,1),input,null,{optics:settings});
  let changed=0;
  const pixels=corrected.getContext("2d").getImageData(0,0,300,200).data;
  const mapper=optics.makeSourceMapper(300,200,settings);
  for(let x=5;x<295;x+=5){
    const src=mapper([(x+.5)/300,80.5/200]);
    const measured=pixels[4*(80*300+x)+1];
    assert.ok(Math.abs(measured-(src[0]*300-.5)*.8)<1.5);
    if (Math.abs(measured-x*.8)>1) changed++;
  }
  assert.ok(changed>5);
});

test("JPEG EXIF retains model/lens and exact rational focal length for matching",()=>{
  const editor=read("editor.js");const context=vm.createContext({});
  vm.runInContext(editor.slice(editor.indexOf("const EXIF_TAGS"),editor.indexOf("/* -------------------------------------------------------------- decode")),context);
  const tiff=fixture("Canon EOS 5D Mark III"),jpeg=Buffer.concat([Buffer.from([255,216,255,225,0,0,69,120,105,102,0,0]),tiff]);
  jpeg.writeUInt16BE(tiff.length+8,4);
  const meta=context.captionFrom(context.readExifJPEG(jpeg.buffer.slice(jpeg.byteOffset,jpeg.byteOffset+jpeg.length)));
  assert.equal(meta.camera,metadata.camera);assert.equal(meta.lens,metadata.lens);assert.equal(meta.focalMm,50);
  assert.ok(profiles.resolve(auto,{exif:meta}));
});

// The production WASM is distributed separately from the source snapshot.
// This integration check can point at its locally verified runtime file.
const wasm=process.env.GRAIN_LIBRAW_WASM || path.join(root,"libraw.wasm");
test("Shipped LibRaw applies embedded camera matrices and camera-model fallback to identical Bayer pixels",{skip:!fs.existsSync(wasm)},async()=>{
  const previous=global.fetch;
  global.fetch=async()=>new Response(fs.readFileSync(wasm),{headers:{"Content-Type":"application/wasm"}});
  try{
    const mod=await require("../libraw.js")();
    function decode(model,matrix){
      const bytes=fixture(model,matrix), p=mod._malloc(bytes.length);
      try{
        mod.HEAPU8.set(bytes,p);assert.equal(mod._grain_decode(p,bytes.length,0),0);
        const meta=JSON.parse(mod.UTF8ToString(mod._grain_meta()));
        assert.equal(meta.lens,metadata.lens);assert.equal(meta.focal,50);
        assert.equal(profiles.dngColorMatrices(bytes),matrix?1:0);
        const offset=mod._grain_data()/2+(20*64+30)*3;
        return Array.from(mod.HEAPU16.slice(offset,offset+3));
      } finally {mod._grain_release();mod._free(p);}
    }
    assert.deepEqual(decode("Canon EOS 5D Mark III",null),[13378,8834,7649]);
    assert.deepEqual(decode("Canon EOS 7D",null),[13308,8893,7637]);
    assert.deepEqual(decode("Grain fixture",[10000,0,0,0,10000,0,0,0,10000]),[16572,6840,8085]);
    assert.deepEqual(decode("Grain fixture",[9000,500,800,500,9000,600,1100,600,9000]),[18460,6256,7607]);
  } finally {global.fetch=previous;}
});
