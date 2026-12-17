const {selectTool}=require("./browser_ui.cjs");
const assert=require('node:assert/strict');
module.exports=async function checkCameraProfile(page){
  const matched={name:"calibrated.dng",mimeType:"image/x-adobe-dng",buffer:require("./profile-fixture.cjs")("Canon EOS 5D Mark III",null,true)};
  await page.locator("#file").setInputFiles(matched);
  await page.waitForFunction(()=>current?.name==="calibrated.dng" && !imageLoading);
  await selectTool(page,"optics");
  const mode=page.locator("#calibration-mode");
  assert.equal(await mode.inputValue(),"auto");
  const match=await page.evaluate(()=>GrainProfiles.resolve(edits.optics.profile,current));
  assert.ok(match?.polynomial);assert.equal(match.focal,24);
  const exportHash=()=>page.evaluate(()=>exportPhoto({returnFile:true,resolution:"original",readCanvas:async canvas=>{
    const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
    let low=255,high=0;for(let i=1;i<data.length;i+=4){low=Math.min(low,data[i]);high=Math.max(high,data[i]);}
    return {hash:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data))),low,high};
  }}));
  const calibrated=await exportHash();assert.ok(calibrated.high-calibrated.low>30,"chart must have visible contrast");await mode.selectOption("off");
  assert.equal(await page.evaluate(()=>GrainOptics.active(edits.optics)),false);
  const off=await exportHash();assert.ok(off.high-off.low>30);assert.notDeepEqual(off.hash,calibrated.hash);
  await page.click("#btn-undo");assert.deepEqual(await exportHash(),calibrated);
  console.log("PASS automatic Canon camera and lens match, corrected original pixels and reversible override");
};
