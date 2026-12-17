"use strict";

// Compare the ring outside a painted spot against nearby donor patches.
// Candidates are scored on colour differences after accounting for a modest
// local brightness offset. Source pixels inside the spot never enter the score.
function findRepairPatches(image,width,height,cx,cy,radius){
  const ring = [];
  for (const factor of [1.12,1.35]){
    for (let n=0;n<32;n++){
      const angle = Math.PI*2*n/32;
      const x = Math.round(cx+Math.cos(angle)*radius*factor), y = Math.round(cy+Math.sin(angle)*radius*factor);
      if (x>=0 && x<width && y>=0 && y<height && image[4*(y*width+x)+3] > 240)
        ring.push({x,y,index:4*(y*width+x)});
    }
  }
  if (ring.length<6) return [];
  const choices=[];
  for (const distance of [2.6,3.2,4.0,5.2,6.5]){
    for (let n=0;n<32;n++){
      const angle = Math.PI*2*(n+.21*distance)/32;
      const dx = Math.round(radius*distance*Math.cos(angle)), dy = Math.round(radius*distance*Math.sin(angle));
      const margin=radius*1.4;
      if (cx+dx-margin<0 || cy+dy-margin<0 || cx+dx+margin>=width || cy+dy+margin>=height) continue;
      const offset = 4*(dy*width+dx), sums=[0,0,0], squares=[0,0,0];
      let opaque=true;
      for (const {index} of ring){
        if (image[index+offset+3]<240){opaque=false;break;}
        for (let c=0;c<3;c++){
          const difference=image[index+c]-image[index+offset+c];
          sums[c]+=difference; squares[c]+=difference*difference;
        }
      }
      if (!opaque || image[4*((cy+dy)*width+cx+dx)+3]<240) continue;
      const correction=sums.map(sum => Math.max(-32,Math.min(32,sum/ring.length)));
      let score=distance*.14;
      for(let c=0;c<3;c++){
        const mean=sums[c]/ring.length, bias=correction[c];
        score += [0.25,0.5,0.25][c]*(squares[c]/ring.length-2*bias*mean+bias*bias+.12*bias*bias);
      }
      choices.push({dx,dy,correction,score});
    }
  }
  const distinct=[];
  for (const candidate of choices.sort((a,b)=>a.score-b.score)){
    if (distinct.every(other=>Math.hypot(candidate.dx-other.dx,candidate.dy-other.dy)>=Math.max(2,radius*.8))) distinct.push(candidate);
    if (distinct.length===4) break;
  }
  return distinct;
}

// Operate on the small target rectangle at working resolution so pixels
// outside it remain byte-for-byte unchanged. Alpha belongs to the original.
function fillRepairSpot(target,donor,width,height,cx,cy,radius,correction){
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const distance=Math.hypot(x-cx,y-cy)/radius;
    if (distance>=1) continue;
    const t=Math.max(0,Math.min(1,(1-distance)/.22));
    let coverage=t*t*(3-2*t);
    const i=4*(y*width+x);
    coverage*=donor[i+3]/255;
    for(let c=0;c<3;c++){
      const sampled=Math.max(0,Math.min(255,donor[i+c]+correction[c]));
      target[i+c]+=coverage*(sampled-target[i+c]);
    }
  }
  return target;
}

let repairDialog=null;

function openPatchRepair(){
  if (!maskEditable() || repairDialog) return;
  const photo=current, account=db, generation=libraryGeneration;
  const ownsSource=()=>db===account && libraryGeneration===generation && current===photo;
  const dialog=document.createElement("dialog"); dialog.className="region-selection mask-dialog";
  dialog.setAttribute("aria-labelledby","repair-title");
  dialog.innerHTML=`
    <div class="mask-dialog-body">
      <div class="mask-dialog-intro"><h2 id="repair-title">Repair a copy</h2><p id="repair-instruction">Tap a small object or drag the spot over it. Grain fills it with nearby texture.</p></div>
      <div class="mask-dialog-image"><canvas tabindex="0" aria-label="Place the repair spot. Arrow keys move it." aria-describedby="repair-instruction" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"></canvas></div>
      <div class="mask-dialog-tools">
        <div class="mask-dialog-range"><label for="repair-radius">Spot radius</label><input id="repair-radius" type="range" min="1" max="60" value="20"><output for="repair-radius"></output></div>
        <div class="mask-dialog-line"><button data-repair="next">Try next patch</button><button data-repair="view" aria-pressed="false">Show original</button></div>
        <p class="repair-info mask-dialog-status" role="status"></p>
      </div>
    </div>
    <div class="mask-dialog-footer"><button data-repair="cancel">Cancel</button><button data-repair="save" class="mask-dialog-primary">Add repaired PNG</button></div>`;
  const map=dialog.querySelector("canvas"), radiusControl=dialog.querySelector("input"), info=dialog.querySelector(".repair-info");
  const next=dialog.querySelector('[data-repair="next"]'), view=dialog.querySelector('[data-repair="view"]');
  const save=dialog.querySelector('[data-repair="save"]'), cancel=dialog.querySelector('[data-repair="cancel"]');
  let source;
  const oldBypass=bypass,oldDebug=debugMask;
  try {
    bypass=false;debugMask=false;renderNow();
    source=getOutputCanvas(edits.geometry);
  } catch(error){ status("Could not prepare the working image: "+error.message,"err");return; }
  finally { bypass=oldBypass;debugMask=oldDebug;renderNow(); }
  const scale=Math.min(1,600/source.width,400/source.height);
  map.width=Math.max(1,Math.round(source.width*scale));map.height=Math.max(1,Math.round(source.height*scale));
  const ctx=map.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(source,0,0,map.width,map.height);
  const analysis=ctx.getImageData(0,0,map.width,map.height);
  let x=Math.floor(map.width/2), y=Math.floor(map.height/2), radius, choices=[], index=0, original=false, busy=false;
  const cropCanvas=document.createElement("canvas");
  let patchX,patchY;
  function samplePatch(){
    const match=choices[index];
    const sx=source.width/map.width,sy=source.height/map.height;
    const centerX=Math.round(x*sx),centerY=Math.round(y*sy),r=radius*Math.min(sx,sy);
    patchX=Math.max(0,Math.floor(centerX-r));patchY=Math.max(0,Math.floor(centerY-r));
    const w=Math.min(source.width-1,Math.ceil(centerX+r))-patchX+1;
    const h=Math.min(source.height-1,Math.ceil(centerY+r))-patchY+1;
    cropCanvas.width=w;cropCanvas.height=h;
    const sourceCtx=source.getContext("2d"), target=sourceCtx.getImageData(patchX,patchY,w,h);
    const donor=sourceCtx.getImageData(patchX+Math.round(match.dx*sx),patchY+Math.round(match.dy*sy),w,h);
    fillRepairSpot(target.data,donor.data,w,h,centerX-patchX,centerY-patchY,r,match.correction);
    cropCanvas.getContext("2d").putImageData(target,0,0);
  }
  let draft=null;
  function paint(){
    ctx.putImageData(analysis,0,0);
    if(!draft && choices.length && !original)ctx.drawImage(cropCanvas,patchX*map.width/source.width,patchY*map.height/source.height,cropCanvas.width*map.width/source.width,cropCanvas.height*map.height/source.height);
    const [px,py]=draft || [x,y];
    ctx.beginPath();ctx.arc(px,py,radius,0,2*Math.PI);ctx.strokeStyle="#191a19";ctx.lineWidth=3;ctx.stroke();
    ctx.strokeStyle="#edab72";ctx.lineWidth=1;ctx.stroke();
    const canCompare=!!choices.length && !busy && !draft;
    info.textContent=busy?"Adding the repaired copy…":draft?"Release to find a matching patch.":choices.length?
      "Patch "+(index+1)+" of "+choices.length+" · "+source.width+" × "+source.height+" PNG":"No nearby patch fits. Move the spot or reduce its radius.";
    next.disabled=!canCompare || choices.length<2;save.disabled=!canCompare;view.disabled=!canCompare;
    view.setAttribute("aria-pressed",String(original));
  }
  function update(){
    radius=Math.max(1,Math.round(Number(radiusControl.value)*.001*Math.min(map.width,map.height)));
    const output=dialog.querySelector("output");
    output.textContent=Math.round(radius*Math.min(source.width/map.width,source.height/map.height))+" px";
    radiusControl.setAttribute("aria-valuetext",output.textContent);radiusControl.style.setProperty("--mask-range-fill",(Number(radiusControl.value)-1)/59*100+"%");
    choices=findRepairPatches(analysis.data,map.width,map.height,x,y,radius);
    index=0; original=false;
    if (choices.length) samplePatch();
    paint();
  }
  function close(){
    if (repairDialog?.dialog !== dialog) return;
    repairDialog=null;release();if(dialog.open)dialog.close();dialog.remove();source.width=map.width=cropCanvas.width=1;analysis.data.fill(0);
  }
  const release=bindMaskDialogPointer(map,(start,end,phase)=>{
    if(phase==="cancel"){draft=null;paint();return;}
    const position=[Math.min(map.width-1,Math.floor(end[0]*map.width)),Math.min(map.height-1,Math.floor(end[1]*map.height))];
    if(phase==="draft"){draft=position;paint();return;}
    [x,y]=position;draft=null;update();
  },()=>!busy && ownsSource());
  map.addEventListener("keydown",event=>{
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (!delta || busy) return;
    event.preventDefault();event.stopPropagation();
    release();draft=null;x=Math.max(0,Math.min(map.width-1,x+delta[0]*(event.shiftKey?8:1)));
    y=Math.max(0,Math.min(map.height-1,y+delta[1]*(event.shiftKey?8:1)));update();
  });
  radiusControl.addEventListener("input",update);
  next.addEventListener("click",()=>{ index=(index+1)%choices.length;original=false;samplePatch();paint(); });
  view.addEventListener("click",()=>{original=!original;paint();});
  cancel.addEventListener("click",close);dialog.addEventListener("close",close);
  save.addEventListener("click",async ()=>{
    if (busy || !choices.length || !ownsSource()) return;
    busy=true;radiusControl.disabled=true;paint();
    let previous;
    try {
      const sourceCtx=source.getContext("2d");
      previous=sourceCtx.getImageData(patchX,patchY,cropCanvas.width,cropCanvas.height);
      sourceCtx.putImageData(cropCanvas.getContext("2d").getImageData(0,0,cropCanvas.width,cropCanvas.height),patchX,patchY);
      const blob=await encodeExportCanvas(source,"image/png");
      if (repairDialog?.dialog!==dialog || !ownsSource()) return;
      const name=photo.name.replace(/\.[^.]+$/,"").slice(0,76)+"-repair-"+newId()+".png";
      cancel.disabled=true;
      const result=await importFiles([new File([blob],name,{type:"image/png"})]);
      if (!result?.length) throw new Error("The repaired copy could not be added. Check the available storage and try again.");
      if (result?.length && db===account && libraryGeneration===generation) status("Repaired PNG added to the library","ok");
      close();
    } catch(error){
      if (repairDialog?.dialog===dialog && ownsSource()){
        if (previous) source.getContext("2d").putImageData(previous,patchX,patchY);
        busy=false;radiusControl.disabled=false;cancel.disabled=false;paint();info.textContent=error.message;
      }
    }
  });
  dialog.addEventListener("cancel",event=>{if (cancel.disabled) event.preventDefault();});
  repairDialog={dialog,close,ownsSource};document.body.append(dialog);update();dialog.showModal();
}

addEventListener("grain:library-locked",()=>repairDialog?.close());
addEventListener("grain:image-loaded",()=>{if (repairDialog && !repairDialog.ownsSource()) repairDialog.close();});
