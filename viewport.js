"use strict";

/* Geometry is applied to the rendered pixels, leaving the RAW integer texture
   sampled at its native grid. Crop coordinates are relative to the safe,
   centered rectangle after quarter turns and straightening. */
const GrainGeometry = (() => {
  const clamp = (n, low, high, fallback = low) => Number.isFinite(Number(n))
    ? Math.max(low, Math.min(high, Number(n))) : fallback;
  function normalize(value){
    const g = value && typeof value === "object" ? value : {};
    const c = Array.isArray(g.crop) ? g.crop : [0,0,1,1];
    const width = clamp(c[2], .02, 1, 1), height = clamp(c[3], .02, 1, 1);
    const turns=Number(g.quarterTurns);
    return {angle:clamp(g.angle,-15,15,0),
      quarterTurns:(((Number.isFinite(turns)?Math.round(turns):0) % 4) + 4) % 4,
      flipH:g.flipH === true, flipV:g.flipV === true,
      crop:[clamp(c[0],0,1-width),clamp(c[1],0,1-height),width,height]};
  }
  function dimensions(width, height, geometry, uncropped = false){
    const g = normalize(geometry);
    const orientedWidth = g.quarterTurns % 2 ? height : width;
    const orientedHeight = g.quarterTurns % 2 ? width : height;
    const radians = g.angle * Math.PI / 180;
    const cos = Math.cos(radians), sin = Math.abs(Math.sin(radians));
    // A centered rectangle with the oriented image's aspect. Both corner
    // inequalities are enforced, so straightening cannot expose blank wedges.
    const inset = Math.min(1 / (cos + orientedHeight / orientedWidth * sin),
      1 / (cos + orientedWidth / orientedHeight * sin));
    const safeWidth = orientedWidth * inset, safeHeight = orientedHeight * inset;
    const crop = uncropped ? [0,0,1,1] : g.crop;
    return {geometry:g, safeWidth, safeHeight, crop,
      width:Math.max(1,Math.round(safeWidth*crop[2])),
      height:Math.max(1,Math.round(safeHeight*crop[3]))};
  }
  function draw(target, source, geometry, options = {}){
    const d = dimensions(source.width,source.height,geometry,!!options.uncropped);
    const scale = options.maxEdge ? Math.min(1,options.maxEdge/Math.max(d.width,d.height)) : 1;
    const width=Math.max(1,Math.round(d.width*scale)),height=Math.max(1,Math.round(d.height*scale));
    if(target.width!==width)target.width=width;
    if(target.height!==height)target.height=height;
    const ctx = target.getContext("2d");
    if (!ctx) throw new Error("this browser could not allocate the photo canvas");
    ctx.save();
    ctx.clearRect(0,0,target.width,target.height);
    const aligned=n=>Math.abs(n-Math.round(n))<1e-7;
    const pixelAligned=d.geometry.angle===0 && target.width===d.width && target.height===d.height &&
      aligned(d.safeWidth*d.crop[0]) && aligned(d.safeHeight*d.crop[1]) &&
      aligned(d.safeWidth*d.crop[2]) && aligned(d.safeHeight*d.crop[3]);
    ctx.imageSmoothingEnabled = !pixelAligned;
    ctx.imageSmoothingQuality = "high";
    ctx.scale(target.width/(d.safeWidth*d.crop[2]),target.height/(d.safeHeight*d.crop[3]));
    ctx.translate(d.safeWidth*(.5-d.crop[0]),d.safeHeight*(.5-d.crop[1]));
    ctx.rotate(d.geometry.angle*Math.PI/180);
    ctx.scale(d.geometry.flipH?-1:1,d.geometry.flipV?-1:1);
    ctx.rotate(d.geometry.quarterTurns*Math.PI/2);
    const effectScale=Math.min(1,target.width/(d.safeWidth*d.crop[2]));
    if (typeof GrainOptics !== "undefined" && GrainOptics.active(options.optics)){
      const result=GrainOptics.surface(source,options.optics,options.retouch,effectScale);
      ctx.drawImage(result,-source.width/2,-source.height/2,source.width,source.height);
    } else {
      ctx.drawImage(source,-source.width/2,-source.height/2);
      if (options.retouch?.length) GrainRetouch.draw(ctx,source,options.retouch,effectScale);
    }
    ctx.restore();
    return target;
  }
  return {normalize,dimensions,draw};
})();

const grainViewport = {zoom:"fit",panX:0,panY:0,cropMode:false,space:false,pointers:new Map(),drag:null,width:1,height:1};
let grainPreviewReady = false;
let grainCropOverlay = null;

function getOutputCanvas(geometry = edits.geometry, source = cv, maxEdge = 0){
  return GrainGeometry.draw(document.createElement("canvas"),source,geometry,{retouch:edits.retouch,optics:edits.optics,maxEdge});
}

function viewportArea(){
  const stage = $("#stage"), style = getComputedStyle(stage), rect = stage.getBoundingClientRect();
  const left = parseFloat(style.paddingLeft)||0, right = parseFloat(style.paddingRight)||0;
  const top = parseFloat(style.paddingTop)||0, bottom = parseFloat(style.paddingBottom)||0;
  return {width:Math.max(1,stage.clientWidth-left-right),height:Math.max(1,stage.clientHeight-top-bottom),
    x:rect.left+(stage.clientWidth+left-right)/2,y:rect.top+(stage.clientHeight+top-bottom)/2};
}
function viewportFit(area = viewportArea()){
  return Math.min(1,area.width/Math.max(1,grainViewport.width),area.height/Math.max(1,grainViewport.height));
}
function viewportScale(area){ return grainViewport.zoom === "fit" ? viewportFit(area) : grainViewport.zoom; }
function layoutViewport(area = viewportArea(), scale = viewportScale(area)){
  const frame = $("#image-frame");
  frame.style.width = grainViewport.width*scale+"px";
  frame.style.height = grainViewport.height*scale+"px";
  // Keep at least 32px of the image accessible after a window resize.
  const maxX = (area.width+grainViewport.width*scale)/2-32;
  const maxY = (area.height+grainViewport.height*scale)/2-32;
  grainViewport.panX = Math.max(-maxX,Math.min(maxX,grainViewport.panX));
  grainViewport.panY = Math.max(-maxY,Math.min(maxY,grainViewport.panY));
  frame.style.transform = `translate(${grainViewport.panX}px,${grainViewport.panY}px)`;
  if(typeof scheduleDrawingOverlay==="function")scheduleDrawingOverlay();
  const label = $("#zoom-label");
  if (label) label.textContent = Math.round(scale*100)+"%";
  const fit = $("#btn-fit");
  if (fit) fit.setAttribute("aria-pressed",String(grainViewport.zoom === "fit"));
  const hundred = $("#btn-100");
  if (hundred) hundred.setAttribute("aria-pressed",String(grainViewport.zoom === 1));
  if (grainCropOverlay){
    const crop = GrainGeometry.normalize(edits.geometry).crop;
    grainCropOverlay.hidden = !current || !grainViewport.cropMode;
    grainCropOverlay.style.left = crop[0]*100+"%";
    grainCropOverlay.style.top = crop[1]*100+"%";
    grainCropOverlay.style.width = crop[2]*100+"%";
    grainCropOverlay.style.height = crop[3]*100+"%";
  }
}
function setViewportZoom(value, anchor){
  const before = viewportScale();
  const next = value === "fit" ? "fit" : Math.max(.02,Math.min(8,value));
  if (next === "fit") { grainViewport.panX=0;grainViewport.panY=0; }
  else if (anchor){
    grainViewport.panX=anchor.x-(anchor.x-grainViewport.panX)*next/before;
    grainViewport.panY=anchor.y-(anchor.y-grainViewport.panY)*next/before;
  }
  grainViewport.zoom=next;
  if(grainPreviewReady)drawPreview();else layoutViewport();
}
function drawPreview(){
  if (typeof exportBusy !== "undefined" && exportBusy) return;
  const frame = $("#image-frame");
  if (!frame) return;
  if (!current || !cv.width || !cv.height){ frame.hidden=true;grainPreviewReady=false;return; }
  const geometry = bypass ? null : edits.geometry;
  const uncropped=grainViewport.cropMode && !bypass;
  const dimensions=GrainGeometry.dimensions(cv.width,cv.height,geometry,uncropped);
  grainViewport.width=dimensions.width;grainViewport.height=dimensions.height;
  const area=viewportArea(),scale=viewportScale(area);
  // Fit does not need a full-resolution second backing store. Rasterize at
  // the displayed CSS size and device density, and upgrade when zooming.
  const maxEdge=Math.max(1,Math.ceil(Math.max(dimensions.width,dimensions.height)*
    Math.min(1,scale*(globalThis.devicePixelRatio || 1))));
  GrainGeometry.draw($("#preview"),cv,geometry,{uncropped,maxEdge,retouch:bypass ? [] : edits.retouch,optics:bypass ? null : edits.optics});
  frame.hidden=false;
  grainPreviewReady=true;
  layoutViewport(area,scale);
  syncGeometryControls();
  if(typeof scheduleDrawingOverlay==="function")scheduleDrawingOverlay();
}
function changeGeometry(mutator){
  if (!current || imageLoading) return;
  const apply = () => {
    const g=GrainGeometry.normalize(edits.geometry);
    mutator(g);
    edits.geometry=GrainGeometry.normalize(g);
  };
  if (typeof commitEditChange === "function") commitEditChange(apply);
  else { apply();render();queueSave(); }
  syncGeometryControls();
}
function geometryGestureStart(){
  if (typeof beginEditGesture === "function") beginEditGesture("geometry");
}
function geometryGestureEnd(){
  if (typeof endEditGesture === "function") endEditGesture();
}
function setCropMode(enabled){
  grainViewport.cropMode=!!enabled;
  grainViewport.zoom="fit";grainViewport.panX=0;grainViewport.panY=0;
  const button=$("#btn-crop");
  if (button) button.setAttribute("aria-pressed",String(grainViewport.cropMode));
  render();
}
function rotatePhoto(turn){
  changeGeometry(g=>{g.quarterTurns+=turn;g.crop=[0,0,1,1];});
  setViewportZoom("fit");
}
function flipPhoto(axis){
  changeGeometry(g=>{
    if (axis === "h") {g.flipH=!g.flipH;g.crop[0]=1-g.crop[0]-g.crop[2];}
    else {g.flipV=!g.flipV;g.crop[1]=1-g.crop[1]-g.crop[3];}
  });
}
function continuousGeometryChange(mutator){
  if(!current || imageLoading)return;
  geometryGestureStart();
  const geometry=GrainGeometry.normalize(edits.geometry);
  mutator(geometry);
  const next=GrainGeometry.normalize(geometry);
  if(JSON.stringify(next)===JSON.stringify(edits.geometry))return;
  edits.geometry=next;render();queueSave();syncGeometryControls();
}
function geometryNumber(text){
  const raw=String(text).trim();
  return raw!=="" && Number.isFinite(Number(raw))?Number(raw):null;
}
function setCropField(index,percent,continuous=false){
  const numeric=geometryNumber(percent);
  if(numeric===null)return;
  const apply=g=>{
    const value=numeric/100;
    if (index<2) g.crop[index]=Math.max(0,Math.min(1-g.crop[index+2],value));
    else g.crop[index]=Math.max(.02,Math.min(1-g.crop[index-2],value));
  };
  if(continuous)continuousGeometryChange(apply);else changeGeometry(apply);
}
function bindGeometryNumber(input,read,write,min,max){
  input.addEventListener("focus",geometryGestureStart);
  input.addEventListener("input",()=>{
    const value=geometryNumber(input.value);
    if(value!==null && value>=min() && value<=max())write(value);
  });
  const finish=()=>{
    if(!current || imageLoading)return;
    const value=geometryNumber(input.value);
    if(value!==null)write(Math.max(min(),Math.min(max(),value)));
    geometryGestureEnd();
    input.value=read();
    syncGeometryControls();
  };
  input.addEventListener("change",finish);
  input.addEventListener("blur",finish);
  input.addEventListener("keydown",event=>{
    if(event.key==="Enter"){event.preventDefault();event.stopPropagation();finish();}
    else if(event.key==="Escape"){
      event.preventDefault();event.stopPropagation();input.value=read();geometryGestureEnd();
    }
  });
}
function syncGeometryControls(){
  const g=GrainGeometry.normalize(edits.geometry), focused=document.activeElement;
  for(const id of ["straighten-range","straighten-value"]){
    const el=$("#"+id);if(el && el!==focused) el.value=g.angle;
  }
  for(let i=0;i<4;i++){
    const el=$("#crop-value-"+i);if(el && el!==focused) el.value=+(g.crop[i]*100).toFixed(2);
  }
  for(const [id,pressed] of [["btn-flip-h",g.flipH],["btn-flip-v",g.flipV]]){
    const el=$("#"+id);if(el) el.setAttribute("aria-pressed",String(pressed));
  }
  for(const el of document.querySelectorAll("#crop-panel button,#crop-panel input,#crop-panel select")) el.disabled=!current || imageLoading;
  if(typeof syncRangeSlider==="function") syncRangeSlider($("#straighten-range"));
  const reset=$("#straighten-reset");if(reset) reset.disabled=!current || imageLoading || Math.abs(g.angle)<1e-6;
}
function adjustedCrop(initial,handle,dx,dy){
  let [x,y,w,h]=initial;let right=x+w,bottom=y+h;
  if(handle==="move") return [Math.max(0,Math.min(1-w,x+dx)),Math.max(0,Math.min(1-h,y+dy)),w,h];
  if(handle.includes("w")) x=Math.max(0,Math.min(right-.02,x+dx));
  if(handle.includes("e")) right=Math.max(x+.02,Math.min(1,right+dx));
  if(handle.includes("n")) y=Math.max(0,Math.min(bottom-.02,y+dy));
  if(handle.includes("s")) bottom=Math.max(y+.02,Math.min(1,bottom+dy));
  return [x,y,right-x,bottom-y];
}
function bindCropHandle(element,handle){
  let drag=null;
  element.addEventListener("pointerdown",event=>{
    if(!current || imageLoading || !grainViewport.cropMode || grainViewport.space) return;
    geometryGestureStart();
    drag={x:event.clientX,y:event.clientY,crop:GrainGeometry.normalize(edits.geometry).crop,
      rect:$("#image-frame").getBoundingClientRect()};
    element.setPointerCapture(event.pointerId);
    event.stopPropagation();event.preventDefault();
  });
  element.addEventListener("pointermove",event=>{
    if(!drag || imageLoading) return;
    const crop=adjustedCrop(drag.crop,handle,(event.clientX-drag.x)/drag.rect.width,(event.clientY-drag.y)/drag.rect.height);
    edits.geometry=GrainGeometry.normalize({...edits.geometry,crop});
    render();queueSave();syncGeometryControls();
    event.stopPropagation();event.preventDefault();
  });
  const end=event=>{
    if(!drag)return;drag=null;geometryGestureEnd();
    try{element.releasePointerCapture(event.pointerId);}catch(error){}
    event.stopPropagation();
  };
  element.addEventListener("pointerup",end);element.addEventListener("pointercancel",end);
  element.addEventListener("keydown",event=>{
    if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key))return;
    const step=event.shiftKey?.025:.005;
    const dx=event.key==="ArrowLeft"?-step:event.key==="ArrowRight"?step:0;
    const dy=event.key==="ArrowUp"?-step:event.key==="ArrowDown"?step:0;
    changeGeometry(g=>{g.crop=adjustedCrop(g.crop,handle,dx,dy);});
    event.stopPropagation();event.preventDefault();
  });
}
function makeViewportButton(id,text,label,callback){
  const button=document.createElement("button");button.id=id;button.textContent=text;
  if(label){button.title=label;button.setAttribute("aria-label",label);}
  button.addEventListener("click",callback);return button;
}
function initViewport(){
  const tools=$("#viewport-tools");
  tools.append(makeViewportButton("btn-fit","fit","Fit photo (F or 0)",()=>setViewportZoom("fit")),
    makeViewportButton("btn-100","100%","Show working pixels at 100% (1)",()=>setViewportZoom(1)),
    makeViewportButton("btn-zoom-out","−","Zoom out (-)",()=>setViewportZoom(viewportScale()/1.25)));
  const zoom=document.createElement("span");zoom.id="zoom-label";zoom.className="zoom-label";zoom.setAttribute("aria-live","polite");tools.append(zoom);
  tools.append(makeViewportButton("btn-zoom-in","+","Zoom in (+)",()=>setViewportZoom(viewportScale()*1.25)));
  const panel=$("#crop-panel");
  const actions=document.createElement("div");actions.className="tool-actions";
  actions.append(makeViewportButton("btn-rotate-left","↶ 90°","Rotate left 90 degrees",()=>rotatePhoto(-1)),
    makeViewportButton("btn-rotate-right","↷ 90°","Rotate right 90 degrees",()=>rotatePhoto(1)),
    makeViewportButton("btn-flip-h","flip ↔","Flip horizontally",()=>flipPhoto("h")),
    makeViewportButton("btn-flip-v","flip ↕","Flip vertically",()=>flipPhoto("v")));
  panel.append(actions);
  const angleLabel=document.createElement("label");angleLabel.htmlFor="straighten-range";angleLabel.textContent="straighten (degrees)";angleLabel.style.display="block";angleLabel.style.marginTop="16px";
  const angle=document.createElement("input");angle.id="straighten-range";angle.type="range";angle.min=-15;angle.max=15;angle.step=.1;angle.value=0;
  const exactAngle=document.createElement("input");exactAngle.id="straighten-value";exactAngle.type="number";exactAngle.min=-15;exactAngle.max=15;exactAngle.step=.1;exactAngle.value=0;exactAngle.setAttribute("aria-label","Straighten degrees");exactAngle.className="valedit";
  bindRangeSlider(angle,{
    getValue:()=>GrainGeometry.normalize(edits.geometry).angle,
    setValue:(value,frame={})=>{
      edits.geometry=GrainGeometry.normalize({...edits.geometry,angle:value});
      render(frame);queueSave();syncGeometryControls();
    },
    neutral:0,
    formatValue:value=>value.toFixed(1)+" degrees",
    isEnabled:sliderEditingEnabled,
    identity:sliderTargetIdentity,
    beginGesture:geometryGestureStart,
    endGesture:geometryGestureEnd
  });
  bindGeometryNumber(exactAngle,()=>GrainGeometry.normalize(edits.geometry).angle,
    value=>continuousGeometryChange(g=>{g.angle=value;}),()=>-15,()=>15);
  const angleReset=makeViewportButton("straighten-reset","↺","Reset straighten",()=>changeGeometry(g=>{g.angle=0;}));angleReset.className="slider-reset";
  const angleValues=document.createElement("div");angleValues.className="slider-values";angleValues.append(exactAngle,angleReset);
  const angleHead=document.createElement("div");angleHead.className="head";angleHead.append(angleLabel,angleValues);
  const angleRow=document.createElement("div");angleRow.className="row";angleRow.style.marginTop="16px";angleLabel.style.marginTop="0";angleRow.append(angleHead,angle);panel.append(angleRow);
  const cropActions=document.createElement("div");cropActions.className="tool-actions";cropActions.style.marginTop="14px";
  cropActions.append(makeViewportButton("btn-crop","adjust crop","Show crop handles (C)",()=>setCropMode(!grainViewport.cropMode)),
    makeViewportButton("btn-crop-reset","reset framing","Reset crop, rotation and flips",()=>{changeGeometry(g=>Object.assign(g,GrainGeometry.normalize(null)));setViewportZoom("fit");}));
  panel.append(cropActions);
  const aspectLabel=document.createElement("label");aspectLabel.htmlFor="crop-aspect";aspectLabel.textContent="crop aspect";
  const aspect=document.createElement("select");aspect.id="crop-aspect";
  for(const [value,name] of [["free","free"],["1","square"],["1.5","3:2"],["1.333333333","4:3"],["1.777777778","16:9"],["0.666666667","2:3 portrait"]]){
    const option=document.createElement("option");option.value=value;option.textContent=name;aspect.append(option);
  }
  aspect.addEventListener("change",()=>{
    if(aspect.value==="free")return;
    changeGeometry(g=>{
      const d=GrainGeometry.dimensions(cv.width,cv.height,g,true),ratio=Number(aspect.value),c=g.crop;
      const centerX=c[0]+c[2]/2,centerY=c[1]+c[3]/2;
      let w=c[2],h=w*d.safeWidth/(ratio*d.safeHeight);
      if(h>c[3]){h=c[3];w=h*d.safeHeight*ratio/d.safeWidth;}
      g.crop=[centerX-w/2,centerY-h/2,w,h];
    });setCropMode(true);
  });
  panel.append(aspectLabel,aspect);
  const grid=document.createElement("div");grid.style.display="grid";grid.style.gridTemplateColumns="1fr 1fr";grid.style.gap="10px";
  for(const [index,name] of ["left %","top %","width %","height %"].entries()){
    const label=document.createElement("label");label.textContent=name;
    const input=document.createElement("input");input.id="crop-value-"+index;input.type="number";input.min=index<2?0:2;input.max=100;input.step=.1;input.style.width="100%";input.setAttribute("aria-label","Crop "+name);
    bindGeometryNumber(input,()=>+(GrainGeometry.normalize(edits.geometry).crop[index]*100).toFixed(2),
      value=>setCropField(index,value,true),()=>index<2?0:2,
      ()=>100*(1-GrainGeometry.normalize(edits.geometry).crop[index<2?index+2:index-2]));
    label.append(input);grid.append(label);
  }
  const bounds=document.createElement("details"),summary=document.createElement("summary");
  summary.textContent="Precise crop bounds";bounds.append(summary,grid);panel.append(bounds);
  const hint=document.createElement("p");hint.className="hint";hint.textContent="Drag the crop handles on the photo. Use arrow keys on a focused handle for fine adjustments.";panel.append(hint);
  const frame=$("#image-frame");
  grainCropOverlay=document.createElement("div");grainCropOverlay.className="crop-overlay";grainCropOverlay.hidden=true;
  const move=document.createElement("button");move.type="button";move.className="crop-move";move.setAttribute("aria-label","Move crop with drag or arrow keys");move.style.cssText="position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;cursor:move;";bindCropHandle(move,"move");grainCropOverlay.append(move);
  for(const [handle,x,y] of [["nw",0,0],["n",50,0],["ne",100,0],["e",100,50],["se",100,100],["s",50,100],["sw",0,100],["w",0,50]]){
    const button=document.createElement("button");button.type="button";button.className="crop-handle";button.style.left=x+"%";button.style.top=y+"%";button.setAttribute("aria-label","Resize crop "+handle.toUpperCase()+" with drag or arrow keys");bindCropHandle(button,handle);grainCropOverlay.append(button);
  }
  frame.append(grainCropOverlay);
  const stage=$("#stage");
  stage.addEventListener("wheel",event=>{
    if(!current || imageLoading || event.target.closest("#viewport-tools"))return;
    const area=viewportArea();setViewportZoom(viewportScale()*Math.exp(-event.deltaY*.002),{x:event.clientX-area.x,y:event.clientY-area.y});event.preventDefault();
  },{passive:false});
  stage.addEventListener("pointerdown",event=>{
    if(event.defaultPrevented || !current || imageLoading || event.target.closest("#viewport-tools") || (event.button!==0 && event.button!==1))return;
    grainViewport.pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    stage.setPointerCapture(event.pointerId);
    grainViewport.drag={x:event.clientX,y:event.clientY,panX:grainViewport.panX,panY:grainViewport.panY};
    if(grainViewport.pointers.size===2){
      const [a,b]=[...grainViewport.pointers.values()];grainViewport.pinch={distance:Math.hypot(a.x-b.x,a.y-b.y),scale:viewportScale()};
    }
    event.preventDefault();
  });
  stage.addEventListener("pointermove",event=>{
    if(!grainViewport.pointers.has(event.pointerId))return;
    grainViewport.pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if(grainViewport.pointers.size===2 && grainViewport.pinch){
      const [a,b]=[...grainViewport.pointers.values()],area=viewportArea();
      setViewportZoom(grainViewport.pinch.scale*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,grainViewport.pinch.distance),{x:(a.x+b.x)/2-area.x,y:(a.y+b.y)/2-area.y});
    }else if(grainViewport.drag){
      grainViewport.panX=grainViewport.drag.panX+event.clientX-grainViewport.drag.x;
      grainViewport.panY=grainViewport.drag.panY+event.clientY-grainViewport.drag.y;layoutViewport();
    }
    event.preventDefault();
  });
  const stopPan=event=>{
    grainViewport.pointers.delete(event.pointerId);grainViewport.pinch=null;
    const remaining=[...grainViewport.pointers.values()][0];
    grainViewport.drag=remaining?{...remaining,panX:grainViewport.panX,panY:grainViewport.panY}:null;
    try{stage.releasePointerCapture(event.pointerId);}catch(error){}
  };
  stage.addEventListener("pointerup",stopPan);stage.addEventListener("pointercancel",stopPan);
  frame.addEventListener("dblclick",event=>{if(event.target.closest(".crop-overlay"))return;setViewportZoom(grainViewport.zoom===1?"fit":1);});
  addEventListener("keydown",event=>{
    const target=event.target;
    if(document.querySelector("dialog[open]"))return;
    if(event.ctrlKey || event.metaKey || event.altKey)return;
    if(target && (target.matches("input,select,textarea,[contenteditable=true]") || target.closest(".crop-overlay")))return;
    if(event.key===" " && target?.closest("button,a"))return;
    if(!current || imageLoading)return;
    let handled=true;
    if(event.key===" ")grainViewport.space=true;
    else if(event.key==="f" || event.key==="F" || event.key==="0")setViewportZoom("fit");
    else if(event.key==="1")setViewportZoom(1);
    else if(event.key==="+" || event.key==="=")setViewportZoom(viewportScale()*1.25);
    else if(event.key==="-")setViewportZoom(viewportScale()/1.25);
    else if(event.key.toLowerCase()==="c")document.querySelector(grainViewport.cropMode?"#rail-edit":'#tool-rail [data-group="crop"]').click();
    else if(event.key==="Escape" && grainViewport.cropMode)setCropMode(false);
    else if(event.key.startsWith("Arrow")){
      const step=event.shiftKey?100:40;
      if(event.key==="ArrowLeft")grainViewport.panX+=step;
      else if(event.key==="ArrowRight")grainViewport.panX-=step;
      else if(event.key==="ArrowUp")grainViewport.panY+=step;
      else grainViewport.panY-=step;layoutViewport();
    }else handled=false;
    if(handled)event.preventDefault();
  });
  addEventListener("keyup",event=>{if(event.key===" ")grainViewport.space=false;});
  addEventListener("blur",()=>{grainViewport.space=false;grainViewport.pointers.clear();grainViewport.drag=null;});
  addEventListener("resize",()=>{if(grainPreviewReady)drawPreview();});
  if(typeof ResizeObserver!=="undefined")new ResizeObserver(()=>{if(grainPreviewReady)drawPreview();}).observe(stage);
  addEventListener("grain:image-loaded",()=>{grainViewport.zoom="fit";grainViewport.panX=0;grainViewport.panY=0;syncGeometryControls();});
  addEventListener("grain:library-locked",()=>{
    grainPreviewReady=false;grainViewport.pointers.clear();grainViewport.drag=null;grainViewport.pinch=null;
    grainViewport.space=false;grainViewport.panX=0;grainViewport.panY=0;grainViewport.zoom="fit";
    $("#image-frame").hidden=true;if(grainCropOverlay)grainCropOverlay.hidden=true;
  });
  addEventListener("grain:tool-changed",event=>{
    const crop=event.detail==="crop";
    if(crop!==grainViewport.cropMode)setCropMode(crop);
  });
  if(typeof initExportControls==="function")initExportControls();
  syncGeometryControls();
}
