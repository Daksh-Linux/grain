"use strict";
const {selectTool,setMaskAction}=require("./browser_ui.cjs");
const assert=require("node:assert/strict");
const {createCanvas,loadImage}=require("@napi-rs/canvas");
const fs=require("node:fs");

module.exports=async function checkMaskDrags(page){
  async function openFile(canvas,name){
    await page.locator("#file").setInputFiles({name,mimeType:"image/png",buffer:canvas.toBuffer("image/png")});
    await page.waitForFunction(n=>current?.name===n && !imageLoading,name);
  }
  async function drag(from,to){
    const r=await page.locator("#preview").boundingBox();
    const p=([u,v])=>[r.x+u*r.width,r.y+v*r.height];
    const before=await page.evaluate(()=>[grainViewport.panX,grainViewport.panY]);
    await page.mouse.move(...p(from));await page.mouse.down();
    await page.mouse.move(...p(to),{steps:7});await page.mouse.up();
    assert.deepEqual(await page.evaluate(()=>[grainViewport.panX,grainViewport.panY]),before,"drawing must never move the photo");
  }
  const canvas=createCanvas(480,320),ctx=canvas.getContext("2d");
  for(const [color,x,y,w,h] of [["#cc4030",0,0,240,320],["#365934",240,0,240,320],["#77bdea",240,0,240,120]]){
    ctx.fillStyle=color;ctx.fillRect(x,y,w,h);
  }
  await openFile(canvas,"mask-chart.png");await selectTool(page,"masks");
  // The previous release showed Brush on reopen while the saved range still
  // owned the disabled drawing surface. Exercise the visible image itself.
  await page.selectOption("#mask-kind","luminance");await page.click("#mask-add");
  await page.evaluate(()=>flushSaves());await page.reload();
  await page.waitForFunction(()=>!document.querySelector("#btn-export").disabled);
  await selectTool(page,"masks");
  assert.equal(await page.inputValue("#mask-kind"),"brush");
  await drag([.15,.6],[.42,.6]);
  assert.deepEqual(await page.evaluate(()=>edits.masks.map(m=>[m.shape,m.strokes?.length || 0])),[["luminance",0],["brush",1]]);
  await page.evaluate(()=>flushSaves());await page.reload();
  await page.waitForFunction(()=>!document.querySelector("#btn-export").disabled);
  await selectTool(page,"masks");await drag([.24,.49],[.51,.47]);
  assert.deepEqual(await page.evaluate(()=>edits.masks.map(m=>[m.shape,m.strokes?.length || 0])),[["luminance",0],["brush",2]]);
  await setMaskAction(page,"pan");
  const r=await page.locator("#preview").boundingBox();
  await page.mouse.move(r.x+r.width*.2,r.y+r.height*.5);await page.mouse.down();
  await page.mouse.move(r.x+r.width*.4,r.y+r.height*.5,{steps:4});await page.mouse.up();
  assert.ok(await page.evaluate(()=>grainViewport.panX>4),"the explicit pan action remains available");
  await selectTool(page,"retouch");await page.selectOption("#retouch-mode","brush");
  await drag([.15,.17],[.23,.21]);assert.equal(await page.evaluate(()=>edits.retouch.length),1);
  await page.click("#btn-undo");await selectTool(page,"masks");
  assert.equal(await page.locator('[data-mask-mode="paint"]').getAttribute("aria-pressed"),"true");

  const kind=page.locator("#mask-kind");
  await kind.selectOption("hue");await drag([.10,.55],[.4,.55]);
  let mask=await page.evaluate(()=>edits.masks[selectedMask]);
  assert.equal(mask.shape,"hue");assert.ok(mask.center<.09 || mask.center>.9);
  await page.fill("#mask-exposure","1");await page.locator("#mask-exposure").press("Tab");
  async function output(){
    return page.evaluate(()=>exportPhoto({returnFile:true,resolution:"original",readCanvas:c=>{
      const ctx=c.getContext("2d");
      return [.22,.74].map(u=>Array.from(ctx.getImageData(Math.floor(c.width*u),Math.floor(c.height*.7),1,1).data));
    }}));
  }
  const baseline=await output();
  await setMaskAction(page,"paint");await page.fill("#mask-brush-size","12");await page.locator("#mask-brush-size").press("Tab");
  await drag([.70,.70],[.8,.70]);
  const extended=await output();
  assert.deepEqual(extended[0],baseline[0]);assert.ok(extended[1][1]>baseline[1][1]+12);
  await setMaskAction(page,"erase");await drag([.69,.70],[.79,.70]);
  assert.deepEqual(await output(),baseline);
  await page.click("#btn-undo");assert.deepEqual(await output(),extended);
  await kind.selectOption("luminance");await drag([.52,.12],[.84,.24]);
  mask=await page.evaluate(()=>edits.masks[selectedMask]);assert.equal(mask.shape,"luminance");assert.ok(mask.center>.58);
  await kind.selectOption("region");await page.click("#mask-add");await drag([.2,.3],[.45,.7]);
  const alpha=()=>page.evaluate(()=>{const a=decodePeopleAlpha(edits.masks[selectedMask].alpha);return [a[66*96+20],a[66*96+72],a[10*96+72]];});
  assert.deepEqual(await alpha(),[255,0,0]);await drag([.65,.6],[.82,.8]);assert.deepEqual(await alpha(),[0,255,0]);
  const count=await page.evaluate(()=>edits.masks.length);await page.click("#btn-undo");assert.deepEqual(await alpha(),[255,0,0]);
  assert.equal(await page.evaluate(()=>edits.masks.length),count);
  await kind.selectOption("sky-color");await drag([.62,.07],[.86,.25]);assert.deepEqual(await alpha(),[0,0,255]);
  console.log("PASS reopened brush keeps photo still; hue, luminance, connected color and sky drags; exported paint/erase refinements and undo");

  const file=process.env.GRAIN_TEST_PORTRAIT;
  if(file && fs.existsSync(file)){
    const photo=await loadImage(file),pair=createCanvas(640,320),c=pair.getContext("2d");
    c.drawImage(photo,0,0,275,320);c.drawImage(photo,365,0,275,320);
    await openFile(pair,"two-people.png");
    await kind.selectOption("person");await drag([.04,.06],[.40,.87]);
    await page.waitForFunction(()=>edits.masks[0]?.shape==="person",null,{timeout:50000});
    const halves=()=>page.evaluate(()=>{const mask=edits.masks[selectedMask],a=decodePeopleAlpha(mask.alpha),s=[0,0];
      a.forEach((v,i)=>s[i%96>=48?1:0]+=v);return s;});
    const first=await halves();assert.ok(first[0]>1000 && first[1]===0);
    await drag([.60,.05],[.96,.86]);
    await page.waitForFunction(()=>{const a=decodePeopleAlpha(edits.masks[0].alpha);return a.some((v,i)=>v>0 && i%96>=48);});
    const second=await halves();assert.ok(second[1]>1000 && second[0]===0);
    assert.equal(await page.evaluate(()=>edits.masks.length),1);
    await kind.selectOption("person-background");await drag([.03,.04],[.41,.95]);
    await page.waitForFunction(()=>edits.masks.length===2 && edits.masks[1].invert);
    assert.deepEqual(await halves(),first);
    console.log("PASS model-backed people and background box drags on separate subjects");
  }
};
