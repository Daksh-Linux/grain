const {selectTool,openLibrary}=require("./browser_ui.cjs");
const {chromium} = require("playwright");
const {createCanvas,loadImage} = require("@napi-rs/canvas");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const root = path.resolve(__dirname,"..");
const rawBinary = process.env.GRAIN_TEST_WASM || path.join(root,"libraw.wasm");
const server = http.createServer((req,res) => {
  const pathname = new URL(req.url,"http://localhost").pathname;
  if (pathname === "/api/session"){
    res.setHeader("Content-Type","application/json");
    return res.end(JSON.stringify({authed:true,user:"grain_test"}));
  }
  const name = pathname === "/" || pathname === "/offline.html" ? "index.html" : pathname.slice(1);
  const file = name === "libraw.wasm" ? rawBinary : path.resolve(root,name);
  if ((name !== "libraw.wasm" && !file.startsWith(root+path.sep)) || !fs.existsSync(file) || !fs.statSync(file).isFile()){
    res.writeHead(404); return res.end();
  }
  res.setHeader("Content-Type",({".html":"text/html",".js":"text/javascript",".mjs":"text/javascript",".css":"text/css",".json":"application/json",".png":"image/png",".jpg":"image/jpeg",".wasm":"application/wasm"})[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});

async function check(){
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const browser = await chromium.launch({executablePath:process.env.GRAIN_TEST_BROWSER || undefined,
    headless:true,args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  const page = await browser.newPage({serviceWorkers:"allow",viewport:{width:1280,height:800}});
  const errors = [];
  const requests = [];
  page.on("pageerror",error => errors.push(error.message));
  page.on("request",request => requests.push([request.method(),request.url()]));
  try {
    await page.goto("http://127.0.0.1:"+server.address().port);
    await page.waitForFunction(() => !document.querySelector("#btn-add").disabled);
    if(process.env.GRAIN_TEST_WORKSPACE==="1"){
      await require("./browser_workspace.cjs")(page);
      assert.deepEqual(errors,[]);assert.equal(requests.some(([method])=>method==="POST"),false);return;
    }
    if(process.env.GRAIN_TEST_MASK_DRAGS==="1"){
      await require("./browser_mask_drags.cjs")(page);
      assert.deepEqual(errors,[]);assert.equal(requests.some(([method])=>method==="POST"),false);return;
    }
    if(process.env.GRAIN_TEST_PROFILES_ONLY==="1"){await require("./browser_profiles.cjs")(page);assert.deepEqual(errors,[]);return;}
    if(process.env.GRAIN_TEST_LARGE_EXPORTS==="1"){
      await require("./browser_original_exports.cjs")(page);
      assert.deepEqual(errors,[]);assert.equal(requests.some(([method])=>method==="POST"),false);
      return;
    }
    const source = createCanvas(144,96), ctx = source.getContext("2d");
    ctx.fillStyle = "#686868"; ctx.fillRect(0,0,144,96);
    const file = {name:"coast.png",mimeType:"image/png",buffer:source.toBuffer("image/png")};
    await page.locator("#file").setInputFiles(file);
    await page.waitForFunction(() => !document.querySelector("#btn-export").disabled);
    await selectTool(page,"organize");
    await page.selectOption("#photo-rating","5");
    await page.selectOption("#photo-flag","pick");
    await page.fill("#photo-albums","Coast, Travel");
    await page.fill("#photo-keywords","fog, coast");
    await page.click("#photo-catalog button");
    await page.waitForFunction(() => document.querySelector(".thumb-marks")?.innerText.includes("★5"));
    await openLibrary(page,"device");
    await page.locator("#offline-enable").check();
    await page.waitForFunction(()=>!!offlineProfile(),{},{timeout:20000});
    if (fs.existsSync(rawBinary)) await page.click("#btn-offline-raw");
    if (fs.existsSync(rawBinary)) await page.waitForFunction(()=>offlineReadiness.rawReady,{},{timeout:20000});
    await openLibrary(page,"browse");
    await page.locator("#library-filters > summary").click();
    await page.selectOption("#catalog-album","coast");
    await page.selectOption("#catalog-min","5");
    await page.fill("#catalog-query","fog");
    await page.waitForFunction(()=>document.querySelectorAll("#library-grid-slot .grid-photo").length===1);
    assert.equal(await page.locator(".thumb").count(),1);
    await page.fill("#catalog-query","mountain");
    await page.waitForSelector("#library-empty:visible");
    assert.equal(await page.locator(".thumb").count(),0);
    await page.click("#catalog-clear");
    await page.click("#library-close");
    await selectTool(page,"masks");
    await require("./browser_brush.cjs")(page);
    await page.selectOption("#mask-kind","radial");
    await page.click("#mask-add");
    await page.fill("#mask-exposure","1");
    await page.locator("#mask-exposure").press("Tab");
    const pixels = () => page.evaluate(() => {
      renderNow();
      const copy=document.createElement("canvas"); copy.width=cv.width;copy.height=cv.height;
      const ctx=copy.getContext("2d");ctx.drawImage(cv,0,0);
      return [ctx.getImageData(72,48,1,1).data[0],ctx.getImageData(2,2,1,1).data[0]];
    });
    let [inside,outside] = await pixels();
    assert.ok(inside > outside+15,JSON.stringify({inside,outside}));
    await page.click("#mask-invert");
    [inside,outside] = await pixels();
    assert.ok(outside > inside+15);
    await page.click("#btn-undo");
    [inside,outside] = await pixels(); assert.ok(inside > outside+15);
    await page.evaluate(() => flushSaves()); await page.reload();
    await page.waitForFunction(() => !document.querySelector("#btn-export").disabled);
    assert.match(await page.locator(".thumb-marks").innerText(),/Pick ★5/);
    [inside,outside] = await pixels(); assert.ok(inside > outside+15);
    await page.click("#btn-export");
    await page.selectOption("#export-format","image/png"); await page.click("#export-close");
    await page.click("#btn-share-photo"); await page.waitForSelector("#share-photo-dialog[open]");
    const [download] = await Promise.all([page.waitForEvent("download"),page.click("#share-download")]);
    assert.equal(download.suggestedFilename(),"coast-grain.png");
    const photo = await loadImage(await download.path());
    ctx.drawImage(photo,0,0);assert.ok(ctx.getImageData(72,48,1,1).data[0] > ctx.getImageData(2,2,1,1).data[0]+15);
    const archive = await page.evaluate(async () => {
      const [entry] = await parseLibraryBackup(buildLibraryBackup(await readLibrarySnapshot(db)));
      return {rating:entry.photo.rating,albums:entry.photo.albums,keywords:entry.photo.keywords,masks:entry.edits.masks};
    });
    assert.equal(archive.rating,5);assert.deepEqual(archive.albums,["Coast","Travel"]);
    assert.deepEqual(archive.keywords,["fog","coast"]);assert.equal(archive.masks[0].exposure,1);
    await selectTool(page,"looks");
    await page.fill("#version-name","Quiet water");await page.click("#version-save");
    await page.waitForFunction(()=>document.querySelector("#version-list").options.length===1);
    await page.selectOption("#grain-look","Hard silver");await page.click("#btn-grain-look");
    assert.equal(await page.evaluate(()=>edits.saturation),-1);
    await page.click("#version-apply");assert.equal(await page.evaluate(()=>edits.saturation),0);
    await selectTool(page,"curve");await page.selectOption("#curve-channel","0");
    await page.locator("#curve").focus();await page.locator("#curve").press("Insert");
    await page.locator("#curve").press("ArrowUp");
    assert.equal(await page.evaluate(()=>edits.channelCurves[0].length),3);
    assert.equal(await page.evaluate(()=>edits.curve.length),2);
    await selectTool(page,"retouch");
    await page.selectOption("#retouch-mode","brush");
    if(!await page.locator("#retouch-apply").isVisible())await page.locator("#retouch-position > summary").click();
    await page.click("#retouch-apply");
    await page.waitForFunction(()=>edits.retouch.length===1);
    await page.click("#btn-undo");assert.equal(await page.evaluate(()=>edits.retouch.length),0);
    await openLibrary(page,"browse");await page.click("#grid-open");
    await page.waitForSelector(".grid-photo");await page.click("#grid-close");
    await openLibrary(page,"projects");
    await page.click('[data-mode="slide"]');await page.waitForSelector("#presentation-content img");
    await page.click("#presentation-dialog [data-close]");
    await page.click('[data-mode="sheet"]');await page.waitForFunction(()=>!document.querySelector("[data-print]").disabled);
    await page.click("#presentation-dialog [data-close]");
    await page.click('[data-mode="batch"]');await page.click("#export-confirm");await page.waitForSelector("#presentation-dialog [data-save]");
    const [zipDownload] = await Promise.all([page.waitForEvent("download"),page.click("#presentation-dialog [data-save]")]);
    assert.equal(zipDownload.suggestedFilename(),"grain-photos.zip");
    await page.click("#presentation-dialog [data-close]");
    await page.click("#library-close");await page.click("#btn-export");
    await page.fill("#export-edge","64");await page.fill("#export-mark","Grain");await page.selectOption("#export-format","image/webp");
    await page.click("#export-close");await page.click("#btn-share-photo");
    await page.waitForSelector("#share-photo-dialog[open]");
    assert.match(await page.locator("#share-photo-name").textContent(),/webp.*64 × 43/);await page.click("#share-close");
    const astronaut = process.env.GRAIN_TEST_PORTRAIT;
    if (astronaut && fs.existsSync(astronaut)){
      await page.locator("#file").setInputFiles(astronaut);
      await page.waitForFunction(name=>current?.name===name && !imageLoading,path.basename(astronaut));
      await selectTool(page,"masks");await page.selectOption("#mask-kind","person");await page.click("#mask-add");
      await page.waitForFunction(()=>edits.masks.some(m=>m.shape==="person"),{},{timeout:40000});
      console.log("PASS real on-device person model and mask creation in browser");
      await page.selectOption("#mask-kind","region");await page.click("#mask-region-options");
      await page.getByRole("button",{name:"Use selection"}).click();
      assert.equal(await page.evaluate(()=>edits.masks.length),2);
      await selectTool(page,"optics");
      await page.fill("#optics-value-distortion","-30");await page.locator("#optics-value-distortion").press("Tab");
      const optics = await page.evaluate(async()=>{
        const result=await exportPhoto({returnFile:true,format:"image/png",resolution:"working"});
        return {width:result.width,height:result.height,bytes:result.blob.size,state:edits.optics.distortion};
      });
      assert.ok(optics.bytes>1000 && optics.state !== 0);
      await selectTool(page,"masks");await page.click("#repair-copy");
      await page.click('[data-repair="save"]');
      await page.waitForFunction(()=>current?.name.includes("-repair-") && !imageLoading);
      await openLibrary(page,"projects"); await page.click("[data-compare]");
      const dialog = page.locator("#compare-merge-dialog");
      let choices=dialog.locator("[data-selectors] select");
      await choices.nth(0).selectOption({index:1});await choices.nth(1).selectOption({index:2});
      await dialog.locator("[data-run]").click();
      await page.waitForFunction(()=>document.querySelectorAll("#compare-merge-dialog [data-result] img").length===2);
      await dialog.locator("[data-close]").click(); await page.click("[data-merge]");
      choices=dialog.locator("[data-selectors] select");
      await choices.nth(0).selectOption({index:1});await choices.nth(1).selectOption({index:2});
      await dialog.locator("[data-selectors] input").nth(0).fill("0");
      await dialog.locator("[data-selectors] input").nth(1).fill("1");
      await dialog.locator("[data-align]").uncheck();
      await dialog.locator("[data-run]").click();
      await dialog.locator("[data-store]").waitFor({state:"visible"});
      const [hdrFile]=await Promise.all([page.waitForEvent("download"),dialog.locator("[data-hdr]").click()]);
      assert.match(hdrFile.suggestedFilename(),/\.hdr$/i);
      await dialog.locator("[data-close]").click();
      await page.click('[data-mode="gallery"]');
      const gallery=page.locator("#presentation-dialog");
      const [htmlFile]=await Promise.all([page.waitForEvent("download"),gallery.locator("[data-gallery-save]").click()]);
      assert.match(htmlFile.suggestedFilename(),/\.html$/i);
      await gallery.locator("[data-close]").click();await page.click('[data-mode="book"]');
      await page.waitForFunction(()=>!document.querySelector("[data-book-print]").disabled);
      await gallery.locator("[data-close]").click();
      console.log("PASS local region/repair, manual optics, side-by-side compare, RGBE merge, gallery and book");
      await openLibrary(page,"browse");await page.click("#btn-photo-map");
      const map=page.locator("#photo-map-dialog");
      await map.locator("[data-lat]").fill("37.2");await map.locator("[data-lon]").fill("-121.5");
      await map.locator("[data-place]").fill("Test park");await map.locator("[data-save]").click();
      await page.waitForFunction(()=>images.some(photo=>photo.location?.place==="Test park" || photo.location?.name==="Test park"));
      await map.locator("[data-close]").click();await openLibrary(page,"projects");await page.click("#pano-open");
      const pano=page.locator("#panorama-dialog");
      await pano.locator("[data-prepare]").click();await pano.locator("[data-adjust]").waitFor({state:"visible"});
      await pano.locator("[data-x]").fill("100");await pano.locator("[data-x]").press("Tab");
      await pano.locator("[data-y]").fill("0");await pano.locator("[data-y]").press("Tab");
      await pano.locator("[data-save]").click();
      await page.waitForFunction(()=>images.some(entry=>entry.name.includes("-panorama-")));
      await pano.waitFor({state:"hidden"});
      await page.click("#library-close");console.log("PASS manual map pin and panorama copy");
    }
    const raw = {name:"grain-test.dng",mimeType:"image/x-adobe-dng",buffer:require("./synthetic_dng.cjs")()};
    if (fs.existsSync(rawBinary)){
      await page.locator("#file").setInputFiles(raw);
      await page.waitForFunction(()=>current?.name==="grain-test.dng" && !imageLoading,{},{timeout:15000});
      const rawExport = await page.evaluate(async()=>{
        const out=await exportPhoto({returnFile:true,format:"image/png",resolution:"original"});
        return {width:out.width,height:out.height,bytes:out.blob.size,raw:current.raw};
      });
      assert.equal(rawExport.raw,true);assert.equal(rawExport.width,128);assert.equal(rawExport.height,96);
      assert.ok(rawExport.bytes>100);
      console.log("PASS LibRaw WASM sensor DNG import and original-resolution PNG export");
      await require("./browser_profiles.cjs")(page);
    }
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),"mobile overflow");
    await page.context().setOffline(true);await page.reload();
    await page.waitForFunction(()=>!document.querySelector("#btn-export").disabled);
    assert.ok(await page.evaluate(()=>offlineAccount.offline));
    assert.ok(await page.evaluate(()=>images.length>0));
    console.log("PASS trusted-device offline reopen with cached editor and RAW decoder");
    assert.deepEqual(errors,[]);assert.equal(requests.some(([method])=>method==="POST"),false);
    console.log("PASS browser import, library, versions, RGB curves, retouch, mask pixels, undo, reload, edited sharing, batch ZIP, slideshow, contact sheet, resize/watermark, backup and phone viewport");
  } catch(error){
    console.error("Status:",await page.locator("#status").textContent().catch(()=>""),"page errors:",errors);
    throw error;
  } finally {await browser.close();}
}
check().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
