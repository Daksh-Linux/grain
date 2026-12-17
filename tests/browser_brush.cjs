"use strict";
const {selectTool,setMaskAction}=require("./browser_ui.cjs");
const assert=require("node:assert/strict");
const {createCanvas,loadImage}=require("@napi-rs/canvas");

module.exports=async function checkPhotoBrush(page){
  await page.selectOption("#mask-kind","brush");
  await page.fill("#mask-brush-size","15");await page.locator("#mask-brush-size").press("Tab");
  const surface=page.locator("#mask-photo-surface");
  await surface.scrollIntoViewIfNeeded();
  const bounds=await surface.boundingBox();
  const x=t=>bounds.x+bounds.width*t,y=t=>bounds.y+bounds.height*t;
  await page.mouse.move(x(.25),y(.5));await page.mouse.down();
  await page.mouse.move(x(.75),y(.5),{steps:12});await page.mouse.up();
  await page.waitForFunction(()=>edits.masks[0]?.strokes?.length===1);
  await page.fill("#mask-exposure","2");await page.locator("#mask-exposure").press("Tab");
  async function samples(){
    const data=await page.evaluate(async()=>{
      const output=await exportPhoto({returnFile:true,resolution:"original",format:"image/png"});
      return Array.from(new Uint8Array(await output.blob.arrayBuffer()));
    });
    const photo=await loadImage(Buffer.from(data)),ctx=createCanvas(photo.width,photo.height).getContext("2d");
    ctx.drawImage(photo,0,0);
    return [[.25,.5],[.5,.5],[.5,.1]].map(([u,v])=>ctx.getImageData(Math.floor(u*photo.width),Math.floor(v*photo.height),1,1).data[0]);
  }
  const painted=await samples();
  assert.ok(painted[1]>painted[2]+20,"the saved PNG contains the drawn exposure adjustment");
  await setMaskAction(page,"erase");await page.mouse.click(x(.5),y(.5));
  await page.waitForFunction(()=>edits.masks[0]?.strokes?.[1]?.erase);
  const erased=await samples();
  assert.ok(erased[0]>erased[1]+20 && Math.abs(erased[1]-erased[2])<=4,"erase removes only the selected area");
  await page.click("#btn-undo");assert.deepEqual(await samples(),painted);
  await page.evaluate(()=>flushSaves());await page.reload();
  await page.waitForFunction(()=>!document.querySelector("#btn-export").disabled);
  assert.deepEqual(await samples(),painted);
  await selectTool(page,"masks");
  await page.click("#mask-remove");
  assert.equal(await page.evaluate(()=>edits.masks.length),0);
  for(const shape of ["linear","radial"]){
    await page.selectOption("#mask-kind",shape);
    const rect=await surface.boundingBox(),point=(u,v)=>[rect.x+u*rect.width,rect.y+v*rect.height];
    await page.mouse.move(...point(.30,.32));await page.mouse.down();
    await page.mouse.move(...point(.71,.69),{steps:9});await page.mouse.up();
    const mask=await page.evaluate(()=>edits.masks[0]);
    assert.equal(mask.shape,shape);
    assert.ok(Math.abs(mask.x-(shape==="linear"?.505:.30))<.03);
    assert.ok(Math.abs(mask.y-(shape==="linear"?.505:.32))<.03);
    if(shape==="radial"){assert.ok(Math.abs(mask.width-.41)<.03);assert.ok(Math.abs(mask.height-.37)<.03);}
    await setMaskAction(page,"move");await page.mouse.move(...point(.4,.5));await page.mouse.down();
    await page.mouse.move(...point(.5,.5),{steps:4});await page.mouse.up();
    const moved=await page.evaluate(()=>edits.masks[0].x);
    assert.ok(Math.abs(moved-mask.x-.1)<.03);
    await page.click("#mask-remove");
  }
  await page.selectOption("#mask-kind","brush");
  await surface.scrollIntoViewIfNeeded();
  const touchRect=await surface.boundingBox(),cdp=await page.context().newCDPSession(page);
  const contact=t=>[{x:touchRect.x+touchRect.width*t,y:touchRect.y+touchRect.height*.35,id:1}];
  try{
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:contact(.25)});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:contact(.6)});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await page.waitForFunction(()=>edits.masks[0]?.strokes?.length===1);
  }finally{await cdp.detach();}
  await page.click("#mask-remove");
  console.log("PASS photograph brush with mouse and touch, local exposure in original export, erase, undo, reload, and gradient drags");
};
