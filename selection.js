"use strict";

const peopleMaskEdge = 96;
let peopleTexture = null;
let loadedPeopleLayers = [];
let peopleSelection = null;

function decodePeopleAlpha(encoded){
  const packed = atob(encoded), values = new Uint8Array(peopleMaskEdge*peopleMaskEdge);
  for (let i=0;i<packed.length;i++){
    const byte = packed.charCodeAt(i);
    values[2*i] = (byte>>4)*17;
    values[2*i+1] = (byte&15)*17;
  }
  return values;
}

function initPeopleTexture(){
  peopleTexture = gl.createTexture();
  loadedPeopleLayers = [];
  gl.activeTexture(gl.TEXTURE5);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY,peopleTexture);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY,1,gl.R8,peopleMaskEdge,peopleMaskEdge,8);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
}

function updatePeopleTexture(masks){
  for (let i=0;i<masks.length;i++){
    const mask = masks[i];
    if (!isRasterMaskShape(mask.shape) || loadedPeopleLayers[i] === mask.alpha) continue;
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY,peopleTexture);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,i,peopleMaskEdge,peopleMaskEdge,1,gl.RED,gl.UNSIGNED_BYTE,decodePeopleAlpha(mask.alpha));
    gl.activeTexture(gl.TEXTURE0);
    loadedPeopleLayers[i] = mask.alpha;
  }
}

function paintSelectionOverlay(ctx,mask){
  const alpha = decodePeopleAlpha(mask.alpha);
  const tile = document.createElement("canvas");
  tile.width = tile.height = peopleMaskEdge;
  const target = tile.getContext("2d"), image = target.createImageData(peopleMaskEdge,peopleMaskEdge);
  for (let i=0;i<alpha.length;i++){
    image.data.set([230,165,75,Math.round((mask.invert ? 255-alpha[i] : alpha[i])*.60)],4*i);
  }
  target.putImageData(image,0,0);
  ctx.drawImage(tile,0,0,ctx.canvas.width,ctx.canvas.height);
}

function captureSelectionImage(width,height){
  const sample = document.createElement("canvas");
  sample.width = width; sample.height = height;
  const context = sample.getContext("2d",{willReadFrequently:true});
  const previousBypass = bypass, previousDebug = debugMask;
  try {
    bypass = true; debugMask = false; renderNow();
    context.drawImage(cv,0,0,width,height);
    return sample;
  } finally { bypass = previousBypass; debugMask = previousDebug; renderNow(); }
}

function cancelPeopleSelection(){
  peopleSelection?.cancel();
}

let cachedPeopleFrame=null;
function ownsPeopleFrame(frame){
  return frame.photo===current && frame.generation===imageLoadGeneration && frame.library===db;
}
function clearPeopleFrame(){
  if(cachedPeopleFrame)cachedPeopleFrame.bytes.fill(0);
  cachedPeopleFrame=null;
}

// One original-photo inference can serve any number of box selections. Never
// retain source pixels, model output or a pending worker across library locks.
function requestPeopleMask({start,end,corners,guard,onResult,onDone}){
  if(!maskEditable() || peopleSelection || (guard && !guard())){
    onDone?.();return false;
  }
  const photo = current, generation = imageLoadGeneration, library = db;
  const ownsPhoto = () => current === photo && generation === imageLoadGeneration && db === library;
  const live=()=>ownsPhoto() && maskEditable() && (!guard || guard());
  let worker=null,finished=false;
  function finish(deliver){
    if(finished)return;
    finished=true;
    worker?.terminate();
    if(peopleSelection===job)peopleSelection=null;
    try{if(deliver && live())deliver();}
    finally{try{onDone?.();}finally{syncMaskPanel();}}
  }
  const job={ownsPhoto,cancel:()=>finish()};
  peopleSelection=job;
  function complete(frame){
    finish(()=>{
      if(frame?.error){status(frame.error,"err");return;}
      if(frame?.bytes?.length!==peopleMaskEdge*peopleMaskEdge/2 || !Number.isInteger(frame.count)){
        status("People selection returned an unreadable mask.","err");return;
      }
      if(frame!==cachedPeopleFrame){
        clearPeopleFrame();cachedPeopleFrame={bytes:frame.bytes,count:frame.count,photo,generation,library};
      }
      if(!frame.count){status("No people were detected in this photo.");return;}
      const result=start && end?GrainRasterMask.peopleInArea(frame.bytes,start,end,corners):
        {alpha:btoa(String.fromCharCode(...frame.bytes)),count:frame.count};
      if(!result.count){status("No detected person overlaps this selection.");return;}
      onResult(result);
    });
  }
  if(cachedPeopleFrame && !ownsPeopleFrame(cachedPeopleFrame))clearPeopleFrame();
  syncMaskPanel();
  if(finished)return false;
  if(!live()){finish();return false;}
  if(cachedPeopleFrame){
    const frame=cachedPeopleFrame;
    queueMicrotask(()=>complete(frame));
    return true;
  }
  try {
    const sample = captureSelectionImage(192,192);
    let pixels;
    try{pixels=sample.getContext("2d").getImageData(0,0,192,192).data;}
    finally{sample.width=sample.height=1;}
    worker = new Worker("/selection-worker.mjs",{type:"module"});
    status("Selecting people on this device. First use loads an 18 MB model and runtime.");
    worker.onmessage=({data})=>complete(data);
    worker.onerror=worker.onmessageerror=()=>finish(()=>status("Could not load people selection. Open Grain online for the first use.","err"));
    worker.postMessage(pixels,[pixels.buffer]);
    return true;
  } catch (error){
    finish(()=>status("Could not start people selection on this device.","err"));return false;
  }
}

function addPeopleMask(invert){
  const owner=edits,index=selectedMask,kind=invert?"person-background":"person";
  return requestPeopleMask({guard:()=>edits===owner && selectedMask===index && edits.masks.length<8 &&
      $("#mask-kind").value===kind && !$("#g-masks").hidden,
    onResult:({alpha})=>{
      selectedMask=edits.masks.length;
      if(typeof maskDrawingUI!=="undefined")maskDrawingUI?.adoptNew();
      commitEditChange(()=>edits.masks.push({shape:"person",alpha,invert}));
      status(invert?"Background selected. Adjust exposure or saturation.":"People selected. Adjust exposure or saturation.","ok");
    }});
}

addEventListener("grain:image-loaded",() => {
  if(cachedPeopleFrame && !ownsPeopleFrame(cachedPeopleFrame))clearPeopleFrame();
  if(peopleSelection && !peopleSelection.ownsPhoto())cancelPeopleSelection();
});
addEventListener("grain:library-locked",() => {
  clearPeopleFrame();cancelPeopleSelection();
  loadedPeopleLayers = [];
  // Retire photo-derived texture contents at the same point as the editor's preview.
  if (peopleTexture && gl && !gl.isContextLost()){ gl.deleteTexture(peopleTexture); initPeopleTexture(); }
});
