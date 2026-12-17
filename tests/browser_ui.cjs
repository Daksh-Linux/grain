"use strict";

async function selectTool(page,name){
  const adjustment=page.locator('#adjust-sections [data-group="'+name+'"]');
  if(await adjustment.count()){
    const edit=page.locator('#tool-rail [data-tool="edit"]');
    if(await edit.getAttribute("aria-pressed")!=="true")await edit.click();
    if(await adjustment.getAttribute("aria-expanded")!=="true")await adjustment.click();
  }else{
    await page.locator('#tool-rail [data-group="'+name+'"]').click();
  }
  await page.locator("#g-"+name).waitFor({state:"visible"});
}

async function openLibrary(page,tab){
  if(!await page.locator("#library-panel").isVisible())await page.locator("#btn-library").click();
  const button=page.locator("#library-tab-"+tab);
  if(await button.getAttribute("aria-selected")!=="true")await button.click();
  await page.locator("#library-"+tab).waitFor({state:"visible"});
}

async function setMaskAction(page,action){
  await page.locator('#mask-mode-buttons [data-mask-mode="'+action+'"]').click();
}

module.exports={selectTool,openLibrary,setMaskAction};
