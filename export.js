"use strict";

let exportBusy = false;
let exportDetailReference = null;

function clearDetailSamplingReferences(){
  exportDetailReference=null;
  if(typeof workingDetailReference!=="undefined")workingDetailReference=null;
}
if(typeof addEventListener==="function")addEventListener("grain:library-locked",clearDetailSamplingReferences);

function usableDetailReference(reference){
  return !!(reference && db && reference.accountDB===db && reference.generation===libraryGeneration &&
    reference.photoId===current?.id && Number.isFinite(reference.width) && reference.width>0 &&
    Number.isFinite(reference.height) && reference.height>0);
}

function detailSamplingTexel(){
  const working=typeof workingDetailReference!=="undefined"?workingDetailReference:null;
  const reference=usableDetailReference(exportDetailReference)?exportDetailReference:
    usableDetailReference(working)?working:null;
  const safeDimension=value=>Number.isFinite(value) && value>0?value:1;
  return [1/safeDimension(reference?reference.width:cv.width),
    1/safeDimension(reference?reference.height:cv.height)];
}

function snapshotDetailReference(entry,accountDB,generation){
  const working=typeof workingDetailReference!=="undefined"?workingDetailReference:null;
  const source=usableDetailReference(working)?working:cv;
  return {accountDB,generation,photoId:entry.id,width:source.width,height:source.height};
}

let exportDialogSession = null;

function openExportDialog(){ showExportOptions(null); }
function openBatchExportDialog(prepareBatch){ showExportOptions(prepareBatch); }
function showExportOptions(prepareBatch){
  if (!db || (!prepareBatch && !current) || imageLoading || exportBusy) return;
  const dialog = $("#export-dialog");
  if (dialog.open) return;
  const count = prepareBatch ? catalogPhotos(images).length : 1;
  if (!count) return status("No photos match the current library filters","err");
  exportDialogSession = {account:db,generation:libraryGeneration,id:current?.id,prepareBatch};
  $("#export-title").textContent = prepareBatch ? "Batch export" : "Export photo";
  $("#export-subject").textContent = prepareBatch ? count+(count===1 ? " photo" : " photos")+" in the current library view" : current.name;
  $("#export-confirm").textContent = prepareBatch ? "Prepare ZIP" : "Download photo";
  $("#export-share").hidden = !!prepareBatch;
  $("#export-feedback").textContent = "";
  $("#export-options").disabled = false;
  $("#export-confirm").disabled = $("#export-share").disabled = false;
  updateExportFields();
  dialog.showModal();
  $("#export-format").focus();
}

function updateExportFields(){
  $("#export-quality").disabled = $("#export-format").value === "image/png";
  $("#export-corner").disabled = !$("#export-mark").value.trim();
  $("#export-size-hint").textContent = $("#export-resolution").value === "working"
    ? "Uses the pixels loaded in the editor." : "Reopens the original on this device and applies your edits.";
}

function initExportControls(){
  if ($("#export-dialog")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "export-dialog"; dialog.setAttribute("aria-labelledby","export-title");
  dialog.innerHTML = `
    <div class="library-heading"><h2 id="export-title">Export photo</h2>
      <button type="button" id="export-close" class="lib-close" aria-label="Close export settings">×</button></div>
    <p id="export-subject"></p>
    <form id="export-form">
      <fieldset id="export-options" aria-label="Export settings">
        <div class="export-fields">
          <label>File format<select id="export-format"><option value="image/jpeg">JPEG</option><option value="image/png">PNG</option><option value="image/webp">WebP</option></select></label>
          <label>Quality (%)<input id="export-quality" type="number" min="1" max="100" value="95"></label>
          <label>Resolution<select id="export-resolution"><option value="original">Original resolution</option><option value="working">Working resolution</option></select></label>
          <label>Long edge (px)<input id="export-edge" type="number" min="1" max="65536" placeholder="Full size"></label>
        </div>
        <p id="export-size-hint"></p>
        <div class="export-fields export-watermark">
          <label>Watermark text<input id="export-mark" maxlength="120" placeholder="Optional"></label>
          <label>Position<select id="export-corner"><option value="br">Bottom right</option><option value="bl">Bottom left</option><option value="tr">Top right</option><option value="tl">Top left</option></select></label>
        </div>
      </fieldset>
      <p id="export-feedback" role="status"></p>
      <div class="export-footer">
        <button type="submit" id="export-confirm" class="primary">Download photo</button>
        <button type="submit" id="export-share">Share edited copy</button>
      </div>
    </form>`;
  document.body.append(dialog);
  const header = $("#btn-export");
  header.title = "Export format, size and watermark";
  header.setAttribute("aria-haspopup","dialog"); header.setAttribute("aria-controls",dialog.id);
  $("#export-close").addEventListener("click",() => dialog.close());
  $("#export-form").addEventListener("input",updateExportFields);
  $("#export-form").addEventListener("submit",async event => {
    event.preventDefault();
    const session = exportDialogSession;
    if (!session || !dialog.open || $("#export-confirm").disabled) return;
    if (session.prepareBatch){ dialog.close(); session.prepareBatch(); return; }
    const active = () => dialog.open && exportDialogSession === session && db === session.account &&
      libraryGeneration === session.generation && current?.id === session.id;
    if (!active()) return;
    const share = event.submitter === $("#export-share");
    $("#export-options").disabled = $("#export-confirm").disabled = $("#export-share").disabled = true;
    $("#export-feedback").textContent = "Rendering your edited photo…";
    try {
      const {blob,filename,width,height} = await exportPhoto({returnFile:true,outputSettings:true});
      if (!active()) return;
      if (share){
        const file = new File([blob],filename,{type:blob.type});
        dialog.close(); openPhotoShare(file,width,height);
      } else {
        downloadLocalBlob(blob,filename);
        dialog.close(); status(`Exported ${filename} · ${width} × ${height}`,"ok");
      }
    } catch (error){
      if (active()) $("#export-feedback").textContent = error.message;
    } finally {
      if (active()) $("#export-options").disabled = $("#export-confirm").disabled = $("#export-share").disabled = false;
    }
  });
  for (const name of ["keydown","keyup"]) dialog.addEventListener(name,event => event.stopPropagation());
  dialog.addEventListener("close",() => {
    if (dialog.open) return;
    exportDialogSession = null;
    $("#export-subject").textContent = $("#export-feedback").textContent = "";
  });
  addEventListener("grain:library-locked",() => {
    exportDialogSession = null;
    if (dialog.open) dialog.close();
    $("#export-form").reset(); updateExportFields();
    $("#export-subject").textContent = $("#export-feedback").textContent = "";
  });
}

function checkExportDimensions(width,height){
  if(!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1)
    throw new Error("the original has invalid pixel dimensions");
  const texture=gl.getParameter(gl.MAX_TEXTURE_SIZE),renderbuffer=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  const viewport=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  if(width>Math.min(texture,renderbuffer,viewport[0]) || height>Math.min(texture,renderbuffer,viewport[1]))
    throw new Error(`This device cannot render the original ${width}×${height} pixels (GPU limit ${Math.min(texture,renderbuffer,viewport[0])}×${Math.min(texture,renderbuffer,viewport[1])}). Choose working resolution in Export or use a device with a larger GPU limit.`);
}

function checkExportCanvas(canvas){
  // Probe the actual output backing store, not a second full-size canvas.
  // Preserve the tested pixel, including transparent PNG content.
  const width=canvas.width,height=canvas.height,context=canvas.getContext("2d");
  try {
    if(!context)throw new Error("canvas allocation failed");
    const pixel=context.getImageData(width-1,height-1,1,1);
    context.save();context.globalCompositeOperation="source-over";
    context.fillStyle="#fff";context.fillRect(width-1,height-1,1,1);
    const allocated=context.getImageData(width-1,height-1,1,1).data[3]===255;
    context.restore();context.putImageData(pixel,width-1,height-1);
    if(!allocated)throw new Error("canvas allocation failed");
  }catch(error){throw new Error(`This browser cannot allocate an original-resolution ${width}×${height} export. Choose working resolution in Export or use a device with more available memory.`);}
}

function assertExportGL(width,height){
  if(gl.isContextLost())throw new Error("the GPU ran out of resources while exporting; reload this photo and try working resolution");
  const error=gl.getError();
  if(error!==gl.NO_ERROR || gl.drawingBufferWidth!==width || gl.drawingBufferHeight!==height)
    throw new Error(`This device could not render ${width}×${height} original pixels. Choose working resolution in Export or close other tabs to free memory.`);
}

async function renderExportSource(source,entry,full,isCurrent = () => true){
  const upload=decoded=>{
    if(!isCurrent())throw new Error("the library changed while exporting");
    const width=entry.raw?decoded.w:decoded.width,height=entry.raw?decoded.h:decoded.height;
    checkExportDimensions(width,height);
    // Drain an old error before attributing an allocation failure to this file.
    for(let i=0;i<16 && gl.getError()!==gl.NO_ERROR;i++){}
    useProgram(entry.raw?"raw":"ldr");
    if(entry.raw)uploadRAWFromHeap(decoded.M,width,height,decoded.colors);
    else uploadLDR(decoded);
    buildGuide(entry.raw?"raw":"ldr");
    uploadCurve(edits.curve);
    renderNow();
    assertExportGL(width,height);
  };
  if(entry.raw)await withRAW(source.blob,upload,{full});
  else{
    const bitmap=await decodeLDR(source.blob,{full});
    try{upload(bitmap);}finally{bitmap.close();}
  }
}

function encodeExportCanvas(canvas,type,quality=.95){
  return new Promise((resolve,reject)=>{
    try{canvas.toBlob(blob=>{
      if(!blob || (blob.type && blob.type!==type))reject(new Error("this browser cannot encode the selected format"));
      else resolve(blob);
    },type,quality);}
    catch(error){reject(new Error("the browser could not encode this photo: "+error.message));}
  });
}

function watermarkOutput(canvas,text,corner){
  if(!text)return;
  const ctx=canvas.getContext("2d"), size=Math.max(1,Math.round(Math.min(canvas.width,canvas.height)*.035));
  const pad=Math.max(1,Math.round(size*.7)), right=corner.endsWith("r"), top=corner.startsWith("t");
  ctx.save();
  ctx.font="600 "+size+"px sans-serif";ctx.textAlign=right?"right":"left";ctx.textBaseline=top?"top":"bottom";
  ctx.lineWidth=Math.max(1,size/10);ctx.strokeStyle="rgba(0,0,0,.65)";ctx.fillStyle="rgba(255,255,255,.92)";
  const x=right?canvas.width-pad:pad,y=top?pad:canvas.height-pad,maxWidth=Math.max(1,canvas.width-2*pad);
  ctx.strokeText(text,x,y,maxWidth);ctx.fillText(text,x,y,maxWidth);ctx.restore();
}

async function exportPhoto({share = false, returnFile = false, resolution, format: requestedFormat, outputSettings = !returnFile, readCanvas} = {}){
  if(!current || imageLoading || exportBusy){
    if(returnFile)throw new Error("The photo is busy or unavailable");
    return;
  }
  const entry=current,accountDB=db,generation=libraryGeneration;
  const isCurrent=()=>db===accountDB && libraryGeneration===generation && current?.id===entry.id;
  const chosenFormat=requestedFormat ?? $("#export-format")?.value;
  const format=["image/png","image/webp"].includes(chosenFormat)?chosenFormat:"image/jpeg";
  const full=(resolution ?? $("#export-resolution")?.value)!=="working";
  const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp"}[format];
  const qualityInput=outputSettings?$("#export-quality")?.value:null;
  const quality=qualityInput ? Math.max(.01,Math.min(1,Number(qualityInput)/100)) : .95;
  const maxEdge=outputSettings ? Math.max(0,Math.min(65536,Number($("#export-edge")?.value)||0)) : 0;
  const watermark=outputSettings ? ($("#export-mark")?.value || "").trim() : "";
  const corner=$("#export-corner")?.value || "br";
  let source,output,encoded,canvasResult,error,width,height;
  const previewEdits=edits,exportEdits=freshEdits(edits);
  const oldBypass=bypass,oldDebug=debugMask;
  const oldDetailReference=exportDetailReference;
  exportDetailReference=snapshotDetailReference(entry,accountDB,generation);
  exportBusy=true;imageLoading=true;
  setPhotoActionsEnabled(false);
  if(typeof syncGeometryControls==="function")syncGeometryControls();
  const add=$("#btn-add");if(add)add.disabled=true;
  try{
    status(full?"rendering original pixels on this device…":"rendering working pixels…");
    await flushSaves();
    requireCurrentLibrary(accountDB,generation);
    source=await dbGet("sources",entry.id);
    if(!source)throw new Error("the original file is missing from this device");
    if(!isCurrent())throw new Error("the library changed while exporting");
    edits=exportEdits;
    bypass=false;debugMask=false;
    if(full)await renderExportSource(source,entry,true,isCurrent);
    else{renderNow();assertExportGL(cv.width,cv.height);}
    try{output=getOutputCanvas(edits.geometry,cv,maxEdge);}
    catch(allocationError){throw new Error("this browser could not allocate the export pixels. Choose working resolution in Export or close other tabs to free memory.");}
    width=output.width;height=output.height;
    checkExportCanvas(output);
    watermarkOutput(output,watermark,corner);
    if (readCanvas) canvasResult=await readCanvas(output);
    else encoded=await encodeExportCanvas(output,format,quality);
    requireCurrentLibrary(accountDB,generation);
  }catch(failure){error=failure;}
  finally{
    if(output)output.width=output.height=1;
    try{
      if(isCurrent() && source && full && !gl.isContextLost())await renderExportSource(source,entry,false,isCurrent);
    }catch(restoreError){
      error=error || new Error("the file was rendered, but the working preview could not be restored: "+restoreError.message);
    }
    const sameAccount=isCurrent();
    exportDetailReference=sameAccount && usableDetailReference(oldDetailReference)?oldDetailReference:null;
    if(sameAccount)edits=previewEdits;else if(!current)edits=freshEdits(null);
    bypass=sameAccount?oldBypass:false;debugMask=sameAccount?oldDebug:false;exportBusy=false;imageLoading=false;
    setPhotoActionsEnabled(!!current);
    if(typeof syncGeometryControls==="function")syncGeometryControls();
    if(add)add.disabled=!db;
    render();
  }
  if(!isCurrent()){
    if(returnFile)throw new Error("The library changed while rendering");
    return;
  }
  if(error){if(returnFile)throw error;status("export failed: "+error.message,"err");return;}
  if(readCanvas)return canvasResult;
  const filename=entry.name.replace(/\.[^.]+$/,"")+"-grain."+extension;
  if(returnFile)return {blob:encoded,filename,width,height};
  if(share){
    openPhotoShare(new File([encoded],filename,{type:encoded.type}),width,height);
    return;
  }
  const link=document.createElement("a");
  link.href=URL.createObjectURL(encoded);
  link.download=filename;
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  status(`exported ${width}×${height} ${extension.toUpperCase()} (${full?"original":"working"} pixels)`,"ok");
}

let preparedShare = null;
let sharePreviewUrl = null;

function openPhotoShare(file,width,height){
  const dialog = $("#share-photo-dialog");
  preparedShare = file;
  if (sharePreviewUrl) URL.revokeObjectURL(sharePreviewUrl);
  sharePreviewUrl = URL.createObjectURL(file);
  $("#share-preview").src = sharePreviewUrl;
  const nativeShare = !!(navigator.share && navigator.canShare?.({files:[file]}));
  $("#share-photo-name").textContent = file.name + " · " + width + " × " + height;
  $("#share-choose").hidden = !nativeShare;
  $("#share-photo-help").textContent = nativeShare
    ? "Choose where to send this edited copy."
    : "Save this edited copy and attach it in your messaging app.";
  dialog.showModal();
  status("Edited copy ready to share","ok");
}

function initPhotoSharing(){
  const dialog = $("#share-photo-dialog");
  $("#btn-share-photo").addEventListener("click",() => exportPhoto({share:true}).catch(error => status(error.message,"err")));
  $("#share-close").addEventListener("click",() => dialog.close());
  $("#share-download").addEventListener("click",() => {
    if (preparedShare){ downloadLocalBlob(preparedShare,preparedShare.name); dialog.close(); }
  });
  // This second click keeps user activation valid after a slow original-size RAW render.
  $("#share-choose").addEventListener("click",async () => {
    const file = preparedShare;
    if (!file) return;
    try {
      await navigator.share({files:[file]});
      if (preparedShare === file && dialog.open) dialog.close();
    } catch (error){
      if (preparedShare === file && error.name !== "AbortError")
        $("#share-photo-help").textContent = "The sharing app could not open. Save a copy to attach instead.";
    }
  });
  const clear = () => {
    preparedShare = null; $("#share-photo-name").textContent = "";
    $("#share-preview").removeAttribute("src");
    if (sharePreviewUrl) URL.revokeObjectURL(sharePreviewUrl);
    sharePreviewUrl = null;
  };
  dialog.addEventListener("close",() => { if (!dialog.open) clear(); });
  addEventListener("grain:library-locked",() => { clear(); if (dialog.open) dialog.close(); });
}
