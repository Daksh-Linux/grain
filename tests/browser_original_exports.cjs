"use strict";
const {openLibrary}=require("./browser_ui.cjs");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const {createCanvas,loadImage}=require("@napi-rs/canvas");

module.exports=async function checkOriginalExports(page){
  const w=4608,h=2112,offset=3456;
  // Overlapping landscape with coarse alignment landmarks and single-pixel bars.
  function source(start){
    const c=createCanvas(w,h),ctx=c.getContext("2d");
    ctx.fillStyle="#777";ctx.fillRect(0,0,w,h);
    for(let y=0;y<h;y+=90)for(let x=0;x<w+offset;x+=120){
      const shade=(Math.imul(x+1,1459)^Math.imul(y+23,11369))>>>7&255;
      ctx.fillStyle="rgb("+shade+",90,120)";ctx.fillRect(x-start,y,86,68);
    }
    for(let x=0;x<w;x++){
      ctx.fillStyle=x%2?"#dddddd":"#333333";ctx.fillRect(x,63,1,18);
    }
    return {name:"scene-"+start+".png",mimeType:"image/png",buffer:c.toBuffer("image/png")};
  }
  for(const start of [0,offset]){
    const file=source(start);await page.locator("#file").setInputFiles(file);
    await page.waitForFunction(name=>current?.name===name && !imageLoading,file.name,{timeout:120000});
  }
  await page.evaluate(()=>setViewportZoom(1));await openLibrary(page,"projects");await page.click("#pano-open");
  const pano=page.locator("#panorama-dialog");
  const selectors=pano.locator("[data-sources] select");
  await selectors.nth(0).selectOption({label:"scene-0.png"});
  await selectors.nth(1).selectOption({label:"scene-"+offset+".png"});
  assert.equal(await pano.locator("[data-size]").inputValue(),"original");
  await pano.locator("[data-prepare]").click();
  await pano.locator("[data-x]").waitFor({state:"visible",timeout:180000});
  await pano.locator("[data-x]").fill(String(offset));await pano.locator("[data-x]").press("Tab");
  await pano.locator("[data-y]").fill("0");await pano.locator("[data-y]").press("Tab");
  const [download]=await Promise.all([page.waitForEvent("download",{timeout:240000}),pano.locator("[data-download]").click()]);
  const image=await loadImage(await download.path());
  assert.deepEqual([image.width,image.height],[w+offset,h]);
  const pixels=createCanvas(4,1).getContext("2d");
  for(const left of [16,w+offset-20]){
    pixels.drawImage(image,left,70,4,1,0,0,4,1);
    const row=pixels.getImageData(0,0,4,1).data;
    assert.ok(row[4]-row[0]>120 && row[12]-row[8]>120,"original single-pixel detail at x="+left);
  }
  assert.equal(await page.evaluate(()=>current.name),"scene-"+offset+".png");
  assert.equal(await page.evaluate(()=>grainViewport.zoom),1);
  await pano.locator("[data-close]").click();
  console.log("PASS 8064 × 2112 panorama with one-pixel bars from both original inputs");
  await page.click("[data-merge]");
  const hdr=page.locator("#compare-merge-dialog");
  await hdr.locator("[data-selectors] select").nth(0).selectOption({index:1});
  await hdr.locator("[data-selectors] select").nth(1).selectOption({index:2});
  await hdr.locator("[data-selectors] input").nth(0).fill("0");
  await hdr.locator("[data-selectors] input").nth(1).fill("1");
  await hdr.locator("[data-align]").uncheck();await hdr.locator("[data-run]").click();
  await hdr.locator("[data-hdr-original]").waitFor({state:"visible",timeout:90000});
  await page.evaluate(()=>{window.showSaveFilePicker=undefined;});
  const [hdrFile]=await Promise.all([page.waitForEvent("download",{timeout:240000}),hdr.locator("[data-hdr-original]").click()]);
  const result=await fs.readFile(await hdrFile.path());
  assert.match(result.subarray(0,180).toString("latin1"),/-Y 2112 \+X 4608/);
  assert.ok(result.length>2112*4);
  await hdr.locator("[data-close]").click();
  assert.equal(await page.evaluate(()=>images.length),2);
  console.log("PASS 4608 × 2112 Radiance HDR export through the browser library");
};
