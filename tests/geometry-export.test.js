const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const sourceRoot=path.resolve(__dirname,'..');
const viewport=fs.readFileSync(path.join(sourceRoot,'viewport.js'),'utf8');
const geometryContext=vm.createContext({console});
vm.runInContext(viewport.split('const grainViewport')[0],geometryContext);
const geometry=vm.runInContext('GrainGeometry',geometryContext);

assert.equal(geometry.dimensions(6000,4000,null).width,6000);
assert.equal(geometry.dimensions(6000,4000,{quarterTurns:1}).width,4000);
assert.equal(geometry.dimensions(6000,4000,{quarterTurns:1}).height,6000);
assert.equal(geometry.dimensions(6000,4000,{crop:[.25,.25,.5,.5]}).width,3000);
assert.equal(geometry.dimensions(6000,4000,{crop:[.25,.25,.5,.5]}).height,2000);
const invalid=geometry.normalize({angle:Infinity,quarterTurns:-1,crop:[2,-5,.001,8],flipH:true});
assert.equal(invalid.angle,0);assert.equal(invalid.quarterTurns,3);
assert.equal(geometry.normalize({quarterTurns:Infinity}).quarterTurns,0);
assert.deepEqual([...invalid.crop],[.98,0,.02,1]);

// Invert every safe-frame corner through rotation/flips; it must land inside
// the original rectangle. Covers portrait, landscape and extreme panoramas.
let corners=0;
for(const [width,height] of [[6000,4000],[4000,6000],[12000,900],[900,12000],[320,320]])
for(const angle of [-15,-7.2,0,8.6,15])
for(const quarterTurns of [0,1,2,3])
for(const flipH of [false,true])for(const flipV of [false,true]){
  const d=geometry.dimensions(width,height,{angle,quarterTurns,flipH,flipV},true);
  const a=-angle*Math.PI/180,q=-quarterTurns*Math.PI/2;
  for(const sx of [-1,1])for(const sy of [-1,1]){
    const x=sx*d.safeWidth/2,y=sy*d.safeHeight/2;
    let tx=x*Math.cos(a)-y*Math.sin(a),ty=x*Math.sin(a)+y*Math.cos(a);
    tx*=flipH?-1:1;ty*=flipV?-1:1;
    const originalX=tx*Math.cos(q)-ty*Math.sin(q),originalY=tx*Math.sin(q)+ty*Math.cos(q);
    assert.ok(Math.abs(originalX)<=width/2+1e-7);
    assert.ok(Math.abs(originalY)<=height/2+1e-7);corners++;
  }
}
console.log(`geometry: ${corners} transformed safe-frame corners remain inside the source`);

let nativeCanvas;
try { nativeCanvas=require(process.env.GRAIN_CANVAS_MODULE || '@napi-rs/canvas'); } catch(error) {}
if(nativeCanvas){
const pixels=nativeCanvas.createCanvas(40,20),pixelContext=pixels.getContext('2d');
const colors=[[240,20,30],[30,210,40],[30,40,230],[230,220,10],
  [230,20,220],[20,220,220],[230,230,230],[20,20,20]];
colors.forEach((color,index)=>{pixelContext.fillStyle=`rgb(${color.join(',')})`;pixelContext.fillRect((index%4)*10,Math.floor(index/4)*10,10,10);});
let pixelsChecked=0;
for(const quarterTurns of [0,1,2,3])for(const flipH of [false,true])for(const flipV of [false,true])
for(const crop of [[0,0,1,1],[0,0,.5,1]]){
  const g={quarterTurns,flipH,flipV,crop},d=geometry.dimensions(40,20,g);
  const target=nativeCanvas.createCanvas(1,1);geometry.draw(target,pixels,g);
  const result=target.getContext('2d').getImageData(0,0,target.width,target.height).data;
  for(let y=5;y<target.height;y+=10)for(let x=5;x<target.width;x+=10){
    let tx=x+.5+d.safeWidth*(crop[0]-.5),ty=y+.5+d.safeHeight*(crop[1]-.5);
    tx*=flipH?-1:1;ty*=flipV?-1:1;
    const a=-quarterTurns*Math.PI/2;
    const originalX=Math.floor((tx*Math.cos(a)-ty*Math.sin(a)+20)/10);
    const originalY=Math.floor((tx*Math.sin(a)+ty*Math.cos(a)+10)/10);
    const expected=[...colors[originalY*4+originalX],255];
    assert.deepEqual([...result.slice((y*target.width+x)*4,(y*target.width+x)*4+4)],expected);
    pixelsChecked++;
  }
}
console.log(`geometry Canvas2D: ${pixelsChecked} actual rotated/flipped/cropped pixels match inverse mapping`);

const exactSource=nativeCanvas.createCanvas(4,2),exactCtx=exactSource.getContext('2d');
const exactPixels=exactCtx.createImageData(4,2);colors.forEach((color,i)=>exactPixels.data.set([...color,255],i*4));
exactCtx.putImageData(exactPixels,0,0);
const exactOutput=nativeCanvas.createCanvas(1,1);geometry.draw(exactOutput,exactSource,null);
assert.deepEqual([...exactOutput.getContext('2d').getImageData(0,0,4,2).data],[...exactPixels.data]);
geometry.draw(exactOutput,exactSource,{quarterTurns:1});
const exactRotation=exactOutput.getContext('2d').getImageData(0,0,2,4).data;
assert.deepEqual([...exactRotation.slice(0,8)],[...colors[4],255,...colors[0],255]);

} else console.log('native Canvas2D pixel checks skipped (set GRAIN_CANVAS_MODULE to @napi-rs/canvas)');

vm.runInContext(viewport.slice(viewport.indexOf('const grainViewport')),geometryContext);
const adjust=vm.runInContext('adjustedCrop',geometryContext);
assert.deepEqual([...adjust([.2,.2,.4,.4],'move',2,-2)],[.6,0,.4,.4]);
const resize=adjust([.2,.2,.4,.4],'nw',1,1);
assert.ok(Math.abs(resize[2]-.02)<1e-12 && Math.abs(resize[3]-.02)<1e-12);
assert.deepEqual([...adjust([.2,.2,.4,.4],'se',1,1)],[.2,.2,.8,.8]);

const previewCanvas={width:1,height:1,getContext:()=>({save(){},restore(){},clearRect(){},scale(){},translate(){},rotate(){},drawImage(){}})};
const previewFrame={style:{},hidden:true};
const previewStage={clientWidth:400,clientHeight:300,getBoundingClientRect:()=>({left:0,top:0})};
const viewportTest=vm.createContext({console,devicePixelRatio:2,current:{id:'one'},imageLoading:false,bypass:false,
  edits:{geometry:null},cv:{width:4096,height:2731},
  getComputedStyle:()=>({paddingLeft:'8',paddingRight:'8',paddingTop:'8',paddingBottom:'50'}),
  document:{activeElement:null,querySelectorAll:()=>[]},
  $:selector=>({'#preview':previewCanvas,'#image-frame':previewFrame,'#stage':previewStage})[selector]
});
vm.runInContext(viewport,viewportTest);
vm.runInContext('drawPreview()',viewportTest);
assert.ok(previewCanvas.width<=800 && previewCanvas.height<=600,'fit preview raster respects CSS size and device density');
vm.runInContext('setViewportZoom(1)',viewportTest);
assert.equal(previewCanvas.width,4096);assert.equal(previewCanvas.height,2731);
assert.equal(previewFrame.style.width,'4096px');

function testContext(raw=false,fullWidth=6000){
  const trace={decodes:[],uploads:[],downloads:[],statuses:[],encoded:[]};
  const elements=new Map([
    ['#export-format',{value:'image/png'}],['#export-resolution',{value:'original'}],['#btn-add',{disabled:false}]
  ]);
  function canvas(width=1,height=1){return {width,height,getContext:()=>({
    save(){},restore(){},clearRect(){},scale(){},translate(){},rotate(){},drawImage(){},fillRect(){},putImageData(){},getImageData:()=>({data:[255,255,255,255]})
  }),toBlob(callback,type,quality){trace.encoded.push({width:this.width,height:this.height,type,quality});callback({type});}};}
  const context=vm.createContext({console,URL:{createObjectURL:()=>"blob:test",revokeObjectURL(){}},
    setTimeout(){},document:{createElement:type=>type==='canvas'?canvas():{
      click(){trace.downloads.push(this.download);},remove(){}},body:{append(){}}},
    $:selector=>elements.get(selector),trace,
    cv:canvas(4096,2731),db:{name:'grain-test'},libraryGeneration:1,
    current:{id:'one',name:raw?'original.CR3':'original.JPG',raw},imageLoading:false,
    edits:{geometry:{angle:0,quarterTurns:0,flipH:false,flipV:false,crop:[.25,.25,.5,.5]}},
    bypass:true,debugMask:true,
    freshEdits:value=>JSON.parse(JSON.stringify(value)),
    gl:{MAX_TEXTURE_SIZE:1,MAX_RENDERBUFFER_SIZE:2,MAX_VIEWPORT_DIMS:3,NO_ERROR:0,
      getParameter:key=>key===3?[16384,16384]:16384,getError:()=>0,isContextLost:()=>false},
    flushSaves:async()=>{},requireCurrentLibrary(){},dbGet:async()=>({blob:{}}),
    setPhotoActionsEnabled:enabled=>trace.actions=enabled,status:(...args)=>trace.statuses.push(args),
    render(){},renderNow(){trace.rendered=true;},useProgram(){},buildGuide(){},uploadCurve(){},
    decodeLDR:async(blob,options)=>{trace.decodes.push(options.full);return {width:options.full?fullWidth:4096,height:options.full?4000:2731,close(){}};},
    withRAW:async(blob,use,options)=>{trace.decodes.push(options.full);await use({M:{},w:options.full?fullWidth:4096,h:options.full?4000:2731,colors:3});}
  });
  vm.runInContext(viewport.split('const grainViewport')[0],context);
  vm.runInContext(`
    uploadLDR=bitmap=>{cv.width=bitmap.width;cv.height=bitmap.height;gl.drawingBufferWidth=cv.width;gl.drawingBufferHeight=cv.height;trace.uploads.push([cv.width,cv.height]);};
    uploadRAWFromHeap=(module,width,height)=>uploadLDR({width,height});
    gl.drawingBufferWidth=cv.width;gl.drawingBufferHeight=cv.height;
    getOutputCanvas=geometry=>GrainGeometry.draw(document.createElement('canvas'),cv,geometry);
  `,context);
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,'export.js'),'utf8'),context);
  return {context,trace,elements};
}
(async()=>{
  for(const raw of [false,true]){
    const {context,trace}=testContext(raw,8000);
    await vm.runInContext('exportPhoto()',context);
    assert.deepEqual(trace.decodes,[true,false]);
    assert.deepEqual(JSON.parse(JSON.stringify(trace.uploads)),[[8000,4000],[4096,2731]]);
    assert.deepEqual(trace.encoded,[{width:4000,height:2000,type:'image/png',quality:.95}]);
    assert.equal(trace.downloads[0],raw?'original-grain.png':'original-grain.png');
    assert.equal(vm.runInContext('cv.width',context),4096);
    assert.equal(vm.runInContext('imageLoading || exportBusy',context),false);
    assert.equal(vm.runInContext('bypass && debugMask',context),true);
    assert.equal(trace.actions,true);
  }
  {
    const {context,trace,elements}=testContext();elements.get('#export-resolution').value='working';elements.get('#export-format').value='image/jpeg';
    await vm.runInContext('exportPhoto()',context);
    assert.deepEqual(trace.decodes,[]);
    assert.equal(trace.encoded[0].width,2048);
    assert.equal(trace.encoded[0].type,'image/jpeg');
    assert.equal(trace.downloads[0],'original-grain.jpg');
  }
  {
    const {context,trace}=testContext(false,20000);
    await vm.runInContext('exportPhoto()',context);
    assert.equal(trace.downloads.length,0);
    assert.equal(trace.uploads.some(([width])=>width===20000),false);
    assert.ok(trace.statuses.at(-1)[0].includes('GPU limit'));
    assert.equal(vm.runInContext('cv.width',context),4096);
    assert.equal(vm.runInContext('imageLoading || exportBusy',context),false);
  }
  if(nativeCanvas){
    const {context}=testContext();
    const output=nativeCanvas.createCanvas(3,2),ctx=output.getContext('2d');
    ctx.fillStyle='red';ctx.fillRect(0,0,1,1);
    const before=[...ctx.getImageData(0,0,3,2).data];
    context.realCanvas=output;
    vm.runInContext('checkExportCanvas(realCanvas)',context);
    assert.deepEqual([...ctx.getImageData(0,0,3,2).data],before,'allocation check preserves color and transparent pixels');
  }
  {
    const {context,trace}=testContext();
    context.decodeLDR=async(blob,options)=>{
      context.db=null;context.libraryGeneration=2;context.current=null;context.cv.width=context.cv.height=1;
      return {width:6000,height:4000,close(){}};
    };
    await vm.runInContext('exportPhoto()',context);
    assert.equal(trace.uploads.length,0,'account lock during decode prevents old pixels being uploaded');
    assert.equal(trace.downloads.length,0);assert.equal(context.cv.width,1);
    assert.equal(vm.runInContext('exportBusy || imageLoading',context),false);
  }
  console.log('export: full JPEG/RAW dimensions, cropped PNG, working JPEG, oversized rejection and preview restoration passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
