"use strict";

// All geometry is in original-image coordinates, before crop and rotation.
// Compare both with the seed and with the previous pixel so a long chain of
// individually small steps cannot leak far into a differently coloured object.
function connectedSelection(rgba,shape,seedX,seedY,tolerance,drag=null){
  const edge = 96, count = edge*edge;
  if (rgba.length !== count*4) throw new Error("Unexpected selection grid size");
  const selected = new Uint8Array(count), queue = new Uint16Array(count);
  let read = 0, write = 0;
  const coordinate = value => Math.max(0,Math.min(edge-1,Math.round(value)));
  const seed = coordinate(seedY)*edge + coordinate(seedX);
  const distance = (a,b) => {
    const a4 = 4*a, b4 = 4*b;
    const dr = rgba[a4]-rgba[b4], dg = rgba[a4+1]-rgba[b4+1], db = rgba[a4+2]-rgba[b4+2];
    return .25*dr*dr + .5*dg*dg + .25*db*db;
  };
  let broad = (12+105*tolerance)**2, local = (8+45*tolerance)**2;
  // The stroke describes colors the user wants included. Keep the ordinary
  // click tolerance as a floor, then admit seed and neighbor differences
  // actually sampled on the drag. Transparent pixels remain hard barriers.
  if (drag && shape==="region"){
    const x0=coordinate(seedX), y0=coordinate(seedY), steps=Math.max(Math.abs(drag.x-x0),Math.abs(drag.y-y0));
    let previous=seed;
    for(let i=1;i<=steps;i++){
      const x=coordinate(x0+(drag.x-x0)*i/steps),y=coordinate(y0+(drag.y-y0)*i/steps),p=y*edge+x;
      if(rgba[4*p+3]<128)break;
      broad=Math.max(broad,distance(p,seed));
      local=Math.max(local,distance(p,previous));
      previous=p;
    }
  }
  const isSkyColor = index => {
    const i=4*index, r=rgba[i], g=rgba[i+1], b=rgba[i+2];
    const neutral = Math.max(r,g,b)-Math.min(r,g,b);
    const light = .22*r+.69*g+.09*b;
    const blue = b-r > 23-18*tolerance && b >= g-3 && g >= r-4;
    const cloud = neutral < 13+22*tolerance && light > 211-75*tolerance;
    return rgba[i+3] >= 128 && ((blue && light > 90-55*tolerance) || cloud);
  };
  function enqueue(index){
    if (!selected[index]){ selected[index] = 1; queue[write++] = index; }
  }
  if (shape === "sky-color"){
    // A whole-photo estimate starts from the top. A user-drawn box can
    // intentionally identify a sky patch seen through a window or a canopy.
    const area=drag?.area;
    for(let y=area?.top??0;y<=(area?.bottom??0);y++)for(let x=area?.left??0;x<=(area?.right??edge-1);x++){
      const p=y*edge+x;if((!area || area.contains(x,y)) && isSkyColor(p))enqueue(p);
    }
  } else if (rgba[4*seed+3] >= 128) enqueue(seed);

  function visit(index,from){
    if (selected[index] || rgba[4*index+3] < 128) return;
    if (shape === "sky-color" ? isSkyColor(index) :
        distance(index,seed) <= broad && distance(index,from) <= local) enqueue(index);
  }
  while (read < write){
    const p = queue[read++], x = p%edge;
    if (x) visit(p-1,p);
    if (x+1<edge) visit(p+1,p);
    if (p>=edge) visit(p-edge,p);
    if (p+edge<count) visit(p+edge,p);
  }
  // A small separable 3x3 tent kernel softens the contour without connecting
  // isolated regions. Packing matches the model mask and the shared GPU texture.
  const packed = new Uint8Array(count/2), horizontal=new Uint8Array(count);
  for (let y=0;y<edge;y++) for (let x=0;x<edge;x++){
    const p=y*edge+x;
    horizontal[p]=selected[x?p-1:p]+2*selected[p]+selected[x<edge-1?p+1:p];
  }
  for (let y=0;y<edge;y++) for (let x=0;x<edge;x++){
    const index=y*edge+x,weight=horizontal[y?index-edge:index]+2*horizontal[index]+horizontal[y<edge-1?index+edge:index];
    const value=Math.round(15*weight/16);
    if (index%2) packed[index>>1] |= value;
    else packed[index>>1] = value<<4;
  }
  return {alpha:btoa(String.fromCharCode(...packed)),count:write};
}

let regionDialog = null;

// Previews use the canvas's rendered bounds on both desktop and touch screens.
// Only the initiating pointer can move a selection. Throttle drafts, but always
// deliver the final position even when release arrives before the next frame.
function bindMaskDialogPointer(canvas,update,isEnabled){
  let active=null,frame=0;
  function point(event){
    const rect=canvas.getBoundingClientRect(),clamp=n=>Math.max(0,Math.min(1,n));
    return [clamp((event.clientX-rect.left)/Math.max(1,rect.width)),clamp((event.clientY-rect.top)/Math.max(1,rect.height))];
  }
  function clear(){
    if(!active)return;
    const id=active.id;active=null;
    if(frame){cancelAnimationFrame(frame);frame=0;}
    window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",up);
    window.removeEventListener("pointercancel",cancel);window.removeEventListener("blur",cancel);
    if(canvas.hasPointerCapture?.(id)){try{canvas.releasePointerCapture(id);}catch{}}
  }
  function cancel(event){
    if(!active || (event.pointerId!==undefined && event.pointerId!==active.id))return;
    clear();update(null,null,"cancel");
  }
  function move(event){
    if(event.pointerId!==active?.id)return;
    active.end=point(event);
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(active && isEnabled())update(active.start,active.end,"draft");});
  }
  function up(event){
    if(event.pointerId!==active?.id)return;
    const start=active.start,end=point(event);clear();
    if(isEnabled())update(start,end,"commit");
  }
  canvas.addEventListener("pointerdown",event=>{
    if(active || event.isPrimary===false || event.button!==0 || !isEnabled())return;
    const start=point(event);active={id:event.pointerId,start,end:start};
    event.preventDefault();canvas.focus({preventScroll:true});
    try{canvas.setPointerCapture(event.pointerId);}catch{}
    window.addEventListener("pointermove",move);window.addEventListener("pointerup",up);
    window.addEventListener("pointercancel",cancel);window.addEventListener("blur",cancel);
    update(start,start,"draft");
  });
  canvas.addEventListener("lostpointercapture",cancel);
  return clear;
}

function openRegionSelection(shape){
  if (!maskEditable() || regionDialog) return;
  const photo = current, generation = imageLoadGeneration, account = db;
  const live = () => current === photo && generation === imageLoadGeneration && db === account && maskEditable();
  const dialog=document.createElement("dialog"),sky=shape==="sky-color";
  dialog.className="region-selection mask-dialog";dialog.setAttribute("aria-labelledby","region-selection-title");
  dialog.innerHTML=`
    <div class="mask-dialog-body">
      <div class="mask-dialog-intro"><h2 id="region-selection-title"></h2><p id="region-instruction"></p></div>
      <div class="mask-dialog-image"><canvas tabindex="0" aria-describedby="region-instruction" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"></canvas></div>
      <div class="mask-dialog-tools">
        <div class="mask-dialog-range"><label for="region-tolerance">Color tolerance</label><input id="region-tolerance" type="range" min="0" max="100" value="35"><output for="region-tolerance"></output></div>
        <div class="mask-dialog-line"><p class="mask-dialog-status" role="status"></p><button data-region="reset" hidden>Use top edge</button></div>
      </div>
    </div>
    <div class="mask-dialog-footer"><button data-region="cancel">Cancel</button><button data-region="accept" class="mask-dialog-primary">Use selection</button></div>`;
  const find=selector=>dialog.querySelector(selector),map=find("canvas"),tolerance=find("input"),output=find("output");
  const accept=find("[data-region=accept]"),cancel=find("[data-region=cancel]"),reset=find("[data-region=reset]"),info=find("[role=status]");
  find("h2").textContent=sky?"Sky color selection":"Connected color selection";
  find("#region-instruction").textContent=sky?"Drag over a sky area to select it. The initial selection starts at the top edge.":
    "Tap a color to select its connected area. Drag across a color variation to include it.";
  map.setAttribute("aria-label",sky?"Choose a sky area. Arrow keys move the selection.":"Choose a starting color. Arrow keys move the selection.");
  const ratio = Math.min(1,600/cv.width,400/cv.height);
  let source;
  try{source=captureSelectionImage(Math.max(1,Math.round(cv.width*ratio)),Math.max(1,Math.round(cv.height*ratio)));}
  catch(error){status("Could not prepare the selection preview. "+error.message,"err");return;}
  map.width=source.width; map.height=source.height;
  const tile = document.createElement("canvas"); tile.width=tile.height=96;
  const sample = tile.getContext("2d",{willReadFrequently:true});
  sample.drawImage(source,0,0,96,96);
  const pixels = sample.getImageData(0,0,96,96).data;
  let choice=sky?null:{start:[47.5/96,47.5/96],end:[47.5/96,47.5/96]},draft=null,result;
  function preview(){
    const area=draft || choice,t=Number(tolerance.value)/100;
    result=area?GrainRasterMask.fit(shape,pixels,area.start,area.end,t):connectedSelection(pixels,shape,0,0,t);
    const ctx = map.getContext("2d"); ctx.drawImage(source,0,0);
    paintSelectionOverlay(ctx,result);
    if(area){
      const [x,y]=area.start,[xx,yy]=area.end,px=x*map.width,py=y*map.height;
      ctx.beginPath();
      if(sky && Math.abs(x-xx)*map.width+Math.abs(y-yy)*map.height>3)ctx.rect(px,py,(xx-x)*map.width,(yy-y)*map.height);
      else{ctx.arc(px,py,4,0,Math.PI*2);if(!sky){ctx.moveTo(px,py);ctx.lineTo(xx*map.width,yy*map.height);}}
      ctx.strokeStyle="#191a19";ctx.lineWidth=3;ctx.stroke();ctx.lineWidth=1;ctx.strokeStyle="#f3efe8";ctx.stroke();
    }
    const amount=result.count/96**2*100;
    info.textContent=result.count?(amount<1?"Less than 1%":Math.round(amount)+"%")+" of the photo selected":
      sky?"No sky found here. Try a different area or a wider tolerance.":"No connected color here. Choose another point.";
    output.textContent=tolerance.value+"%";tolerance.setAttribute("aria-valuetext",output.textContent);
    tolerance.style.setProperty("--mask-range-fill",output.textContent);
    accept.disabled=!result.count || !live() || edits.masks.length>=8;reset.hidden=!sky || !area;
  }
  tolerance.addEventListener("input",preview);
  const release=bindMaskDialogPointer(map,(start,end,phase)=>{
    draft=phase==="draft"?{start,end}:null;
    if(phase==="commit")choice={start,end};preview();
  },live);
  reset.addEventListener("click",()=>{release();choice=draft=null;preview();});
  map.addEventListener("keydown",event => {
    const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (!delta) return;
    event.preventDefault();event.stopPropagation();
    const old=choice || {start:[.5,.5],end:[.5,.5]};
    const step=(event.shiftKey?8:1)/96;
    const shift=delta.map((d,i)=>Math.max(-Math.min(old.start[i],old.end[i]),Math.min(1-Math.max(old.start[i],old.end[i]),d*step)));
    const moved=p=>p.map((v,i)=>v+shift[i]);release();draft=null;choice={start:moved(old.start),end:moved(old.end)};
    preview();
  });
  const end = () => {
    if (regionDialog?.dialog !== dialog) return;
    regionDialog=null;release();
    if(dialog.open)dialog.close();dialog.remove();
    source.width=map.width=tile.width=1;
    pixels.fill(0);
  };
  accept.addEventListener("click",() => {
    if (live() && edits.masks.length<8 && result.count){
      selectedMask=edits.masks.length;
      maskDrawingUI?.adoptNew();
      commitEditChange(() => edits.masks.push({shape,alpha:result.alpha}));
    }
    end();
  });
  cancel.addEventListener("click",end);
  dialog.addEventListener("close",end);
  regionDialog={dialog,end,live}; document.body.append(dialog); preview(); dialog.showModal();
}

addEventListener("grain:library-locked",() => regionDialog?.end());
addEventListener("grain:image-loaded",() => { if (regionDialog && !regionDialog.live()) regionDialog.end(); });
