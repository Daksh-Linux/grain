"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {loadImage}=require("@napi-rs/canvas");

module.exports=async function checkWorkspace(page){
  const shots=process.env.GRAIN_UI_SCREENSHOTS;
  async function capture(name){
    if(!shots)return;
    await fs.mkdir(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,name+".png"),animations:"disabled"});
  }
  async function insideScreen(selector){
    const rect=await page.locator(selector).boundingBox(),size=page.viewportSize();
    assert.ok(rect && rect.width>8 && rect.height>8 && rect.x>=-1 && rect.y>=-1 &&
      rect.x+rect.width<=size.width+1 && rect.y+rect.height<=size.height+1,selector+" at "+JSON.stringify(rect));
  }
  await page.waitForSelector("#empty-sample:enabled");
  await capture("Grain-welcome");
  await page.click("#empty-sample");
  await page.waitForFunction(()=>current?.name==="Oconaluftee Valley.jpg" && !imageLoading);
  assert.deepEqual(await page.evaluate(()=>[cv.width,cv.height,images.length]),[1728,1152,1]);
  await page.click("#v-exposure");await page.fill("#v-exposure input","0.75");
  await page.locator("#v-exposure input").press("Enter");
  assert.equal(await page.evaluate(()=>edits.exposure),.75);
  await page.click("#btn-undo");assert.equal(await page.evaluate(()=>edits.exposure),0);
  await capture("Grain-editor");
  await page.click('[data-group="colour"]');
  assert.equal(await page.locator("#g-colour").isVisible(),true);
  await page.click("#btn-100");await page.click('[data-group="masks"]');
  assert.equal(await page.evaluate(()=>grainViewport.zoom),1);
  await page.click("#btn-fit");await page.click("#focus-view");
  assert.equal(await page.locator("#panel").isVisible(),false);
  await page.keyboard.press("Escape");assert.equal(await page.locator("#panel").isVisible(),true);
  await page.click("#toggle-film");assert.equal(await page.locator("#strip").isVisible(),false);
  await page.click("#toggle-film");assert.equal(await page.locator(".thumb").count(),1);
  await page.click("#inspector-help");await page.waitForSelector("#workspace-help[open]");
  await page.keyboard.press("Escape");
  await page.click("#film-browse");await page.waitForSelector("#library-panel[open] .grid-photo");
  await capture("Grain-library");
  await page.click("#library-tab-projects");assert.equal(await page.locator("#pano-open").isVisible(),true);
  await page.click("#library-tab-device");assert.equal(await page.locator("#btn-backup").isVisible(),true);
  await page.click("#library-close");
  await page.click("#btn-export");await page.selectOption("#export-format","image/png");
  await page.fill("#export-edge","240");
  const [download]=await Promise.all([page.waitForEvent("download"),page.click("#export-confirm")]);
  const image=await loadImage(await download.path());assert.deepEqual([image.width,image.height],[240,160]);
  await page.waitForSelector("#export-dialog",{state:"hidden"});
  await page.click("#btn-share-photo");await page.waitForSelector("#share-photo-dialog[open]");
  await page.waitForFunction(()=>document.querySelector("#share-preview").naturalWidth===240);
  await page.keyboard.press("1");assert.equal(await page.evaluate(()=>grainViewport.zoom),"fit");
  await page.click("#share-close");
  // Reopen in a phone viewport so the initial mobile defaults are also exercised.
  await page.setViewportSize({width:390,height:844});await page.reload();
  await page.waitForFunction(()=>current?.name==="Oconaluftee Valley.jpg" && !imageLoading);
  assert.equal(await page.locator("#strip").isVisible(),false);
  await page.click('[data-group="masks"]');await page.selectOption("#mask-kind","brush");
  const touch=await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
  const box=await page.locator("#mask-photo-surface").boundingBox();
  async function stroke(type,u){
    await touch.send("Input.dispatchTouchEvent",{type,touchPoints:u==null?[]:[
      {x:box.x+u*box.width,y:box.y+.6*box.height,radiusX:2,radiusY:2,id:1}]});
  }
  await stroke("touchStart",.24);await stroke("touchMove",.4);await stroke("touchMove",.58);await stroke("touchEnd",null);
  await page.waitForFunction(()=>edits.masks[0]?.strokes?.length===1);
  assert.deepEqual(await page.evaluate(()=>[grainViewport.panX,grainViewport.panY]),[0,0]);
  await capture("Grain-mobile");
  await touch.send("Emulation.setTouchEmulationEnabled",{enabled:false});await touch.detach();
  for(const size of [{width:390,height:844},{width:320,height:640},{width:780,height:400}]){
    await page.setViewportSize(size);
    for(const id of ["#btn-export","#tool-rail","#panel","#btn-fit"])await insideScreen(id);
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth &&
      Array.from(document.querySelectorAll("body *")).filter(el=>el.getBoundingClientRect().right>innerWidth+1)
        .slice(0,12).map(el=>el.id || el.className || el.tagName));
    assert.equal(overflow,false,"Horizontal overflow at "+size.width+": "+JSON.stringify(overflow));
    await page.click("#btn-library");await insideScreen("#library-close");
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize({width:320,height:640});
  const {createCanvas}=require("@napi-rs/canvas");
  const study=createCanvas(72,48);study.getContext("2d").fillRect(0,0,72,48);
  await page.locator("#file").setInputFiles({name:"Study.png",mimeType:"image/png",buffer:study.toBuffer("image/png")});
  await page.waitForFunction(()=>current?.name==="Study.png" && !imageLoading);
  await page.click("#btn-library");await page.click("#library-tab-projects");
  for(const [launch,id] of [["#pano-open","panorama-dialog"],["[data-merge]","compare-merge-dialog"],['[data-mode="book"]',"presentation-dialog"]]){
    await page.click(launch);await insideScreen("#"+id+" [data-close]");
    assert.ok(await page.locator("#"+id).evaluate(el=>el.scrollWidth<=el.clientWidth+1),id+" must fit the phone dialog");
    await page.locator("#"+id+" [data-close]").click();
  }
  await page.click("#library-close");
  console.log("PASS sample import, typed exposure and undo, focus, zoom, filmstrip, library, PNG download and mobile touch painting");
};
