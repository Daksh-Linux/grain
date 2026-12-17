"use strict";

const GrainPanorama = (() => {
  const outputLimit=16000000;
  function overlap(a,b,dx,dy){
    const x=Math.max(0,dx),y=Math.max(0,dy);
    const w=Math.max(0,Math.min(a.w,dx+b.w)-x),h=Math.max(0,Math.min(a.h,dy+b.h)-y);
    return {x,y,w,h,ratio:w*h/Math.min(a.w*a.h,b.w*b.h)};
  }
  function cylinderGeometry(width,height,degrees){
    const half=Math.max(10,Math.min(60,degrees/2))*Math.PI/180;
    const focal=width/(2*Math.tan(half));
    // An inscribed vertical interval excludes the empty wedges the inverse
    // mapping would otherwise expose in the two outer columns.
    return {w:Math.max(1,Math.floor(2*focal*half)),h:Math.max(1,Math.floor(height*Math.cos(half))),focal};
  }
  function projectRows(frame,geom,output,start,end){
    const {w,h,focal}=geom,src=frame.data;
    for(let x=0;x<w;x++){
      const theta=(x+.5-w/2)/focal,stretch=1/Math.cos(theta);
      const u=Math.min(frame.w-1,Math.max(0,frame.w/2-.5+focal*Math.tan(theta)));
      const left=Math.floor(u),fx=u-left,right=Math.min(frame.w-1,left+1);
      for(let y=start;y<end;y++){
        const v=Math.min(frame.h-1,Math.max(0,frame.h/2-.5+(y+.5-h/2)*stretch));
        const top=Math.floor(v),fy=v-top,bottom=Math.min(frame.h-1,top+1);
        const a=4*(top*frame.w+left),b=4*(top*frame.w+right),c=4*(bottom*frame.w+left),d=4*(bottom*frame.w+right);
        const out=(y*w+x)*4;
        for(let i=0;i<4;i++)output[out+i]=(1-fy)*((1-fx)*src[a+i]+fx*src[b+i])+fy*((1-fx)*src[c+i]+fx*src[d+i]);
      }
    }
  }
  function luminance(frame,scale){
    const w=Math.max(1,Math.round(frame.w*scale)),h=Math.max(1,Math.round(frame.h*scale)),data=new Uint8Array(w*h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=4*(Math.min(frame.h-1,Math.floor((y+.5)/scale))*frame.w+Math.min(frame.w-1,Math.floor((x+.5)/scale)));
      data[y*w+x]=(54*frame.data[i]+183*frame.data[i+1]+19*frame.data[i+2])/256;
    }
    return {w,h,data};
  }
  function score(a,b,dx,dy){
    const area=overlap(a,b,dx,dy);
    if(area.ratio<.12 || area.w<4 || area.h<4)return -2;
    const step=Math.max(1,Math.floor(Math.sqrt(area.w*area.h/1200)));
    let n=0,sa=0,sb=0,saa=0,sbb=0,sab=0;
    for(let y=area.y+1;y<area.y+area.h-1;y+=step)for(let x=area.x+1;x<area.x+area.w-1;x+=step){
      const va=a.data[y*a.w+x],vb=b.data[(y-dy)*b.w+x-dx];
      n++;sa+=va;sb+=vb;saa+=va*va;sbb+=vb*vb;sab+=va*vb;
    }
    const va=saa-sa*sa/n,vb=sbb-sb*sb/n;
    if(n<20 || va/n<12 || vb/n<12)return -2;
    return (sab-sa*sb/n)/Math.sqrt(va*vb);
  }
  function align(first,next,direction){
    const horizontal=direction==="right" || direction==="left";
    const sign=direction==="left" || direction==="up" ? -1 : 1;
    const extent=Math.max(first.w,first.h,next.w,next.h);
    const coarseScale=Math.min(1,128/extent);
    const a=luminance(first,coarseScale),b=luminance(next,coarseScale);
    const along=horizontal ? (sign>0?a.w:b.w) : (sign>0?a.h:b.h);
    const across=horizontal ? Math.min(a.h,b.h) : Math.min(a.w,b.w);
    const hypotheses=[];
    for(let d=Math.max(1,Math.round(along*.04));d<=along*.88;d+=2){
      for(let off=-Math.round(across*.28);off<=across*.28;off+=2){
        const dx=horizontal?d*sign:off,dy=horizontal?off:d*sign,quality=score(a,b,dx,dy);
        if(quality>-.5)hypotheses.push({dx,dy,quality});
      }
    }
    hypotheses.sort((x,y)=>y.quality-x.quality);
    const candidates=[];
    for(const h of hypotheses){
      if(candidates.every(v=>Math.hypot(v.dx-h.dx,v.dy-h.dy)>4))candidates.push(h);
      if(candidates.length===4)break;
    }
    if(!candidates.length)return {dx:horizontal?Math.round(sign*.6*(sign>0?first.w:next.w)):0,
      dy:horizontal?0:Math.round(sign*.6*(sign>0?first.h:next.h)),quality:0,confident:false};
    let trials=candidates, previous=coarseScale;
    for(const edge of [384,1024,extent]){
      const scale=Math.min(1,edge/extent);
      if(scale<=previous)continue;
      const A=luminance(first,scale),B=luminance(next,scale),ratio=scale/previous;
      const radius=Math.ceil(2*ratio), refined=[];
      for(const h of trials){
        const xx=Math.round(h.dx*ratio),yy=Math.round(h.dy*ratio);
        let best={dx:xx,dy:yy,quality:-2};
        for(let y=yy-radius;y<=yy+radius;y++)for(let x=xx-radius;x<=xx+radius;x++){
          const quality=score(A,B,x,y);
          if(quality>best.quality)best={dx:x,dy:y,quality};
        }
        refined.push(best);
      }
      trials=refined.sort((x,y)=>y.quality-x.quality);previous=scale;
    }
    const best=trials[0];
    const rival=trials.find(h=>Math.hypot(h.dx-best.dx,h.dy-best.dy)>Math.max(4,extent*.026));
    return {...best,confident:best.quality>=.68 && (!rival || best.quality-rival.quality>.035)};
  }
  function layout(frames,offsets,common,direction){
    let x=0,y=0;
    const placed=frames.map((frame,i)=>{
      if(i){x+=Math.round(offsets[i-1].dx);y+=Math.round(offsets[i-1].dy);}
      return {frame,x,y};
    });
    const xs=placed.map(p=>p.x),ys=placed.map(p=>p.y);
    const rights=placed.map(p=>p.x+p.frame.w),bottoms=placed.map(p=>p.y+p.frame.h);
    const horizontal=direction==="left" || direction==="right";
    const left=common && !horizontal?Math.max(...xs):Math.min(...xs);
    const right=common && !horizontal?Math.min(...rights):Math.max(...rights);
    const top=common && horizontal?Math.max(...ys):Math.min(...ys);
    const bottom=common && horizontal?Math.min(...bottoms):Math.max(...bottoms);
    return {placed,left,top,w:Math.max(0,right-left),h:Math.max(0,bottom-top)};
  }
  const linear=Array.from({length:256},(_,i)=>{
    const v=i/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
  });
  const display=Uint8Array.from({length:4097},(_,i)=>{
    const v=i/4096;return Math.round(255*(v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055));
  });
  function stripe(plan,row,count){
    const n=plan.w*count,red=new Float32Array(n),green=new Float32Array(n),blue=new Float32Array(n),
      weights=new Float32Array(n),alpha=new Uint8ClampedArray(n),data=new Uint8ClampedArray(n*4);
    for(const {frame,x,y} of plan.placed){
      const x0=Math.max(plan.left,x),x1=Math.min(plan.left+plan.w,x+frame.w);
      const y0=Math.max(plan.top+row,y),y1=Math.min(plan.top+row+count,y+frame.h);
      const feather=Math.max(1,Math.round(Math.min(frame.w,frame.h)*.16));
      for(let py=y0;py<y1;py++)for(let px=x0;px<x1;px++){
        const fx=px-x,fy=py-y,i=4*((fy-(frame.firstRow || 0))*frame.w+fx),out=(py-plan.top-row)*plan.w+px-plan.left;
        const a=frame.data[i+3];
        if(!a)continue;
        const edge=Math.min(feather,1+fx,1+fy,frame.w-fx,frame.h-fy);
        const weight=(edge/feather)*(a/255);
        red[out]+=weight*linear[frame.data[i]];green[out]+=weight*linear[frame.data[i+1]];
        blue[out]+=weight*linear[frame.data[i+2]];weights[out]+=weight;alpha[out]=Math.max(alpha[out],a);
      }
    }
    for(let i=0;i<n;i++)if(weights[i]){
      const scale=4096/weights[i];
      data[4*i]=display[Math.min(4096,Math.round(red[i]*scale))];
      data[4*i+1]=display[Math.min(4096,Math.round(green[i]*scale))];
      data[4*i+2]=display[Math.min(4096,Math.round(blue[i]*scale))];data[4*i+3]=alpha[i];
    }
    return data;
  }
  return {overlap,align,layout,stripe,outputLimit,cylinderGeometry,projectRows};
})();

function initPanorama(){
  const launch=$("#pano-open"),dialog=document.createElement("dialog");dialog.id="panorama-dialog";
  dialog.setAttribute("aria-labelledby","pano-title");
  dialog.innerHTML=`<header class="project-heading"><h2 id="pano-title">Stitch panorama</h2><button class="project-close" type="button" data-close aria-label="Close panorama">×</button></header>
    <section data-inputs>
      <div class="project-group"><h3>Source frames</h3><p>Choose overlapping photos in shooting order.</p>
        <div data-sources></div><button type="button" data-add>Add frame</button>
      </div>
      <div class="project-group"><h3>Alignment</h3>
        <div class="project-fields">
          <label>Sweep <select data-direction><option value="right">Left to right</option><option value="left">Right to left</option><option value="down">Top to bottom</option><option value="up">Bottom to top</option></select></label>
          <label>Projection <select data-projection><option value="flat">Planar translation</option><option value="cylinder">Cylindrical (horizontal sweep)</option></select></label>
          <label data-fov-label hidden>Horizontal angle of view (°) <input data-fov type="number" min="20" max="120" step="1" value="60"></label>
          <label>Output pixels <select data-size><option value="original" selected>Original resolution</option><option value="1200">1200 px per frame</option><option value="1800">1800 px per frame</option><option value="2400">2400 px per frame</option></select></label>
        </div>
        <p>Use cylindrical projection for a level sweep with a rotating camera.</p>
      </div>
      <button class="project-primary" type="button" data-prepare>Align frames</button></section>
    <section data-adjust hidden><h3>Refine alignment</h3><canvas data-preview aria-label="Alignment preview. Drag to reposition the selected frame, or enter its offsets below."></canvas>
      <div class="tool-actions"><label>Align <select data-pair></select></label>
        <label>Horizontal offset (px) <input data-x type="number" step="1"></label>
        <label>Vertical offset (px) <input data-y type="number" step="1"></label></div>
      <p data-overlap></p><label><input data-trim type="checkbox" checked> Trim uneven outer edges</label>
      <div class="tool-actions project-results"><button class="project-primary" type="button" data-save>Save panorama to library</button><button type="button" data-download>Download PNG</button><button type="button" data-back>Change frames</button></div></section>
    <p data-status role="status"></p>`;
  document.body.append(dialog);
  const el=name=>dialog.querySelector("[data-"+name+"]"),preview=el("preview");
  let session=null,drag=null;
  const owns=s=>s===session && db===s.account && libraryGeneration===s.generation;
  const check=s=>{ if(!owns(s) || s.closed)throw new DOMException("Panorama closed","AbortError"); };
  const yieldUI=()=>new Promise(resolve=>setTimeout(resolve,0));
  function resetFrames(s){
    for(const frame of s.frames){frame.preview.width=frame.preview.height=1;}
    s.frames=[];s.offsets=[];s.output=null;drag=null;
    preview.width=preview.height=1;el("pair").replaceChildren();
  }
  function addRow(s,selected){
    const area=el("sources"),row=document.createElement("div"),select=document.createElement("select");
    for(const entry of s.photos)select.add(new Option(entry.name,entry.id));
    select.value=selected || s.photos.find(entry=>![...area.querySelectorAll("select")].some(v=>v.value===entry.id))?.id || "";
    const remove=document.createElement("button");remove.type="button";remove.textContent="Remove";
    remove.addEventListener("click",()=>{row.remove();numberRows();});
    const label=document.createElement("label"),caption=document.createElement("span");
    label.className="source-choice";caption.className="source-caption";label.append(caption,select);
    row.append(label,remove);area.append(row);numberRows();
  }
  function numberRows(){
    const rows=[...el("sources").children];
    rows.forEach((row,i)=>{
      row.querySelector("select").setAttribute("aria-label","Panorama frame "+(i+1));
      row.querySelector(".source-caption").textContent="Frame "+(i+1);
      row.querySelector("button").setAttribute("aria-label","Remove frame "+(i+1));
      row.querySelector("button").disabled=rows.length<=2;
    });
    el("add").disabled=rows.length>=Math.min(6,session.photos.length);
  }
  function mode(s,adjust){
    el("inputs").hidden=adjust;el("adjust").hidden=!adjust;
    for(const control of el("inputs").querySelectorAll("input,select,button"))control.disabled=s.busy;
    if(!s.busy && !adjust)numberRows();
    for(const control of el("adjust").querySelectorAll("input,select,button"))control.disabled=s.busy;
  }
  async function matching(s,a,b){
    if(typeof Worker==="undefined"){await yieldUI();check(s);return GrainPanorama.align(a,b,s.direction);}
    let worker;
    try { worker=new Worker("/panorama-worker.js"); }
    catch { await yieldUI();check(s);return GrainPanorama.align(a,b,s.direction); }
    try {
      return await new Promise((resolve,reject)=>{
        s.cancelMatch=()=>reject(new DOMException("Panorama closed","AbortError"));
        worker.onmessage=event=>event.data.error?reject(new Error(event.data.error)):resolve(event.data.result);
        worker.onerror=()=>reject(new Error("Alignment worker is unavailable. Reopen Grain or use manual positioning."));
        worker.postMessage({a:{w:a.w,h:a.h,data:a.data},b:{w:b.w,h:b.h,data:b.data},direction:s.direction});
      });
    } finally { worker.terminate();s.cancelMatch=null; }
  }
  async function readFrame(s,item,scale){
    const bitmap=item.small || await createImageBitmap(item.blob);
    const raster=document.createElement("canvas"),view=document.createElement("canvas");
    try {
      check(s);raster.width=Math.max(1,Math.round(item.width*scale));raster.height=Math.max(1,Math.round(item.height*scale));
      const ctx=raster.getContext("2d",{willReadFrequently:true});
      ctx.drawImage(bitmap,0,0,raster.width,raster.height);
      let image=ctx.getImageData(0,0,raster.width,raster.height);
      if(s.projection==="cylinder"){
        const g=GrainPanorama.cylinderGeometry(image.width,image.height,s.fov);
        const out=ctx.createImageData(g.w,g.h),frame={w:image.width,h:image.height,data:image.data};
        for(let y=0;y<g.h;y+=96){
          check(s);GrainPanorama.projectRows(frame,g,out.data,y,Math.min(y+96,g.h));await yieldUI();
        }
        raster.width=g.w;raster.height=g.h;ctx.putImageData(out,0,0);image=out;
      }
      const down=Math.min(1,640/Math.max(image.width,image.height));
      view.width=Math.max(1,Math.round(image.width*down));view.height=Math.max(1,Math.round(image.height*down));
      view.getContext("2d").drawImage(raster,0,0,view.width,view.height);
      return {w:image.width,h:image.height,data:image.data,preview:view,name:item.name};
    } finally { bitmap.close?.();if(item.small)bitmap.width=bitmap.height=1;raster.width=raster.height=1; }
  }
  async function restore(s){
    if(owns(s) && current?.id===s.lastId && s.start && images.some(p=>p.id===s.start.id)){
      if(current.id!==s.start.id)await loadImage(s.start);
      if(owns(s) && current?.id===s.start.id){Object.assign(grainViewport,s.view);drawPreview();}
    }
  }
  async function prepare(s){
    const ids=[...el("sources").querySelectorAll("select")].map(field=>field.value);
    if(new Set(ids).size!==ids.length || ids.some(id=>!id))throw new Error("Choose a different photo for each frame.");
    s.direction=el("direction").value;
    s.projection=el("projection").value;s.fov=el("fov").valueAsNumber;
    if(s.projection==="cylinder" && (!Number.isFinite(s.fov) || !el("fov").validity.valid))
      throw new Error("Enter the lens’s horizontal angle of view between 20° and 120°.");
    if(s.projection==="cylinder" && !["left","right"].includes(s.direction))
      throw new Error("Select a horizontal sweep for cylindrical projection.");
    s.original=el("size").value==="original";
    const blobs=[],limit=s.original?1600:Number(el("size").value);
    try {
      for(let i=0;i<ids.length;i++){
        check(s);const photo=images.find(p=>p.id===ids[i]);
        if(!photo)throw new Error("A selected source is no longer in the library.");
        el("status").textContent="Preparing edited frame "+(i+1)+" of "+ids.length+"…";
        s.lastId=photo.id;
        if(current?.id!==photo.id)await loadImage(photo);
        check(s);
        if(current?.id!==photo.id)throw new Error("The active photo changed.");
        const snapshot=JSON.stringify(freshEdits(edits));
        const result=await exportPhoto({returnFile:true,resolution:s.original?"original":"working",format:"image/png",outputSettings:false,
          readCanvas:s.original?canvas=>GrainPanoramaExport.proxy(canvas,limit):undefined});
        check(s);if(current?.id!==photo.id)throw new Error("The active photo changed.");
        blobs.push({...result,name:photo.name,id:photo.id,snapshot});
      }
    } finally {await restore(s);}
    check(s);
    const scale=Math.min(1,limit/Math.max(...blobs.map(b=>Math.max(b.width,b.height))));
    for(const item of blobs){s.frames.push(await readFrame(s,item,scale));item.blob=null;check(s);}
    for(let i=1;i<s.frames.length;i++){
      el("status").textContent="Finding overlap between frames "+i+" and "+(i+1)+"…";
      try{s.offsets.push(await matching(s,s.frames[i-1],s.frames[i]));}
      catch(error){
        if(error.name==="AbortError")throw error;
        const a=s.frames[i-1],b=s.frames[i];
        s.offsets.push({dx:s.direction==="right"?Math.round(a.w*.6):s.direction==="left"?-Math.round(b.w*.6):0,
          dy:s.direction==="down"?Math.round(a.h*.6):s.direction==="up"?-Math.round(b.h*.6):0,quality:0,confident:false});
      }
      check(s);
    }
    if(s.original){
      // Every proxy uses one common scale even if RAW previews or camera
      // resolutions differ. Numeric positioning remains in original pixels.
      for(const offset of s.offsets){offset.dx=Math.round(offset.dx/scale);offset.dy=Math.round(offset.dy/scale);}
      s.frames=s.frames.map((frame,i)=>{
        const item=blobs[i];
        const size=s.projection==="cylinder"?GrainPanorama.cylinderGeometry(item.width,item.height,s.fov):{w:item.width,h:item.height};
        return {w:size.w,h:size.h,preview:frame.preview,name:frame.name,id:item.id,snapshot:item.snapshot};
      });
    }
    el("pair").replaceChildren(...s.frames.slice(1).map((f,i)=>new Option("Frame "+(i+2)+" · "+f.name,String(i))));
    el("status").textContent="Drag the selected frame until features in the overlap line up.";
    el("adjust").hidden=false;
  }
  const planFor=s=>GrainPanorama.layout(s.frames,s.offsets,el("trim").checked,s.direction);
  function canSave(s,plan){
    return plan.w>0 && plan.h>0 && (s.original || plan.w*plan.h<=GrainPanorama.outputLimit) && s.offsets.every((offset,i)=>
      GrainPanorama.overlap(s.frames[i],s.frames[i+1],offset.dx,offset.dy).ratio>=.04);
  }
  function draw(s,fixedBounds){
    if(!s.frames.length || !s.offsets.length)return;
    const pair=Number(el("pair").value),selected=pair+1;
    const all=GrainPanorama.layout(s.frames,s.offsets,false,s.direction),plan=planFor(s);
    const bounds=fixedBounds || all;
    const scale=Math.min(1,840/Math.max(1,bounds.w),380/Math.max(1,bounds.h));
    if(!fixedBounds){preview.width=Math.max(1,Math.round(bounds.w*scale));preview.height=Math.max(1,Math.round(bounds.h*scale));}
    const ctx=preview.getContext("2d");ctx.clearRect(0,0,preview.width,preview.height);
    for(const [i,p] of all.placed.entries()){
      const left=(p.x-bounds.left)*scale,top=(p.y-bounds.top)*scale;
      ctx.globalAlpha=i===selected?.58:.88;
      ctx.drawImage(p.frame.preview,left,top,p.frame.w*scale,p.frame.h*scale);
    }
    const item=all.placed[selected];ctx.globalAlpha=1;ctx.strokeStyle="#e6c384";ctx.lineWidth=2;
    ctx.strokeRect((item.x-bounds.left)*scale,(item.y-bounds.top)*scale,item.frame.w*scale,item.frame.h*scale);
    s.bounds=bounds;s.scale=scale;
    const offset=s.offsets[pair],ratio=GrainPanorama.overlap(s.frames[pair],s.frames[selected],offset.dx,offset.dy).ratio;
    el("x").value=offset.dx;el("y").value=offset.dy;
    const confidence=offset.manual?"Manual alignment":offset.confident?"Automatic match":"Weak automatic match · check alignment";
    const tooLarge=!s.original && plan.w*plan.h>GrainPanorama.outputLimit;
    el("overlap").textContent=confidence+" · "+Math.round(100*ratio)+"% overlap · "+plan.w+" × "+plan.h+" px"+
      (tooLarge?" · choose smaller frames to fit the 16 MP output limit":"");
    el("download").disabled=el("save").disabled=s.busy || !canSave(s,plan);
  }
  async function originalPNG(s,plan){
    return withLocalPhotoScratch(()=>check(s),async store=>{
      const placed=[];
      try {
        for(let i=0;i<plan.placed.length;i++){
          check(s);const item=plan.placed[i],photo=images.find(p=>p.id===item.frame.id);
          if(!photo)throw new Error("A panorama source is no longer in the library.");
          el("status").textContent="Rendering original frame "+(i+1)+" of "+plan.placed.length+"…";
          s.lastId=photo.id;if(current?.id!==photo.id)await loadImage(photo);
          check(s);
          if(current?.id!==photo.id || JSON.stringify(freshEdits(edits))!==item.frame.snapshot)
            throw new Error("A source photo changed. Choose Change frames and align it again.");
          const frame=await exportPhoto({returnFile:true,resolution:"original",outputSettings:false,
            readCanvas:canvas=>GrainPanoramaExport.stage(canvas,store,i,s.projection,s.fov,()=>check(s))});
          check(s);
          if(frame.w!==item.frame.w || frame.h!==item.frame.h)throw new Error("Source dimensions changed during export.");
          placed.push({...item,frame});
        }
      } finally {await restore(s);}
      check(s);
      return GrainPanoramaExport.png({...plan,placed},()=>check(s),fraction=>{
        el("status").textContent="Writing original-resolution PNG · "+Math.round(100*fraction)+"%";
      });
    });
  }
  async function reducedPNG(s,plan){
    const result=document.createElement("canvas");result.width=plan.w;result.height=plan.h;
    try{
      const ctx=result.getContext("2d");
      for(let row=0;row<plan.h;row+=48){
        check(s);const count=Math.min(48,plan.h-row);
        const image=ctx.createImageData(plan.w,count);
        image.data.set(GrainPanorama.stripe(plan,row,count));ctx.putImageData(image,0,row);
        el("status").textContent="Blending panorama · "+Math.round(100*(row+count)/plan.h)+"%";
        await yieldUI();
      }
      check(s);return await encodeExportCanvas(result,"image/png");
    } finally{result.width=result.height=1;}
  }
  async function save(s,downloadOnly){
    const plan=planFor(s);
    if(!canSave(s,plan))throw new Error("Check the overlap, output dimensions and trim settings for this panorama.");
    if(!s.output){
      const blob=s.original?await originalPNG(s,plan):await reducedPNG(s,plan);
      check(s);
      const name=s.frames[0].name.replace(/\.[^.]+$/,"").slice(0,90)+"-panorama-"+newId()+".png";
      s.output={blob,name,w:plan.w,h:plan.h};
    }
    check(s);
    if(downloadOnly){
      downloadLocalBlob(s.output.blob,s.output.name);
      el("status").textContent="PNG ready · "+plan.w+" × "+plan.h+" px";
      return;
    }
    const entry=await saveDerivedPNG(s.output,()=>check(s));
    check(s);
    try{await loadImage(entry);check(s);status("Panorama added to the library","ok");}
    catch(error){check(s);status("Panorama saved; the preview could not open: "+error.message,"err");}
    dialog.close();
  }
  async function run(s,job,adjust){
    if(!owns(s) || s.busy)return;
    s.busy=true;mode(s,adjust);
    try{await job(s);}
    catch(error){if(owns(s) && !s.closed){el("status").textContent=error.message;if(!adjust)resetFrames(s);}}
    finally{
      s.busy=false;
      if(owns(s) && !s.closed){const ready=s.offsets.length>0;mode(s,ready);if(ready)draw(s);}
    }
  }
  function cancel(){
    const s=session;
    if(!s)return;
    s.closed=true;
    if(s.cancelMatch)s.cancelMatch();
    if(dialog.open)dialog.close();
  }
  dialog.addEventListener("cancel",e=>{e.preventDefault();cancel();});
  dialog.addEventListener("close",async()=>{
    const s=session;if(!s)return;
    s.closed=true;if(s.cancelMatch)s.cancelMatch();
    if(s.work)await s.work;
    if(session===s){
      resetFrames(s);s.photos=[];el("sources").replaceChildren();el("status").textContent="";el("overlap").textContent="";session=null;
    }
  });
  el("close").addEventListener("click",cancel);
  for (const name of ["keydown","keyup"]) dialog.addEventListener(name,event=>event.stopPropagation());
  el("projection").addEventListener("change",()=>{el("fov-label").hidden=el("projection").value!=="cylinder";});
  el("add").addEventListener("click",()=>{if(session && !session.busy)addRow(session);});
  el("prepare").addEventListener("click",()=>{if(session && !session.busy)session.work=run(session,prepare,false);});
  for(const action of ["save","download"])el(action).addEventListener("click",()=>{
    if(session && !session.busy)session.work=run(session,s=>save(s,action==="download"),true);
  });
  el("back").addEventListener("click",()=>{if(session && !session.busy){resetFrames(session);mode(session,false);el("status").textContent="";}});
  el("pair").addEventListener("change",()=>draw(session));
  el("trim").addEventListener("change",()=>{session.output=null;draw(session);});
  function setOffset(dx,dy,bounds){
    const s=session;
    if(!s || s.busy)return;
    const pair=Number(el("pair").value),a=s.frames[pair],b=s.frames[pair+1];
    if(!Number.isFinite(dx)||!Number.isFinite(dy))return;
    s.output=null;
    Object.assign(s.offsets[pair],{dx:Math.round(Math.max(-b.w+1,Math.min(a.w-1,dx))),
      dy:Math.round(Math.max(-b.h+1,Math.min(a.h-1,dy))),manual:true});
    draw(s,bounds);
  }
  for(const n of ["x","y"])el(n).addEventListener("change",()=>setOffset(el("x").valueAsNumber,el("y").valueAsNumber));
  preview.addEventListener("pointerdown",event=>{
    if(!session || session.busy || !event.isPrimary || event.button!==0)return;
    const rect=preview.getBoundingClientRect(),o=session.offsets[Number(el("pair").value)];
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,dx:o.dx,dy:o.dy,
      px:preview.width/(rect.width*session.scale),py:preview.height/(rect.height*session.scale),bounds:session.bounds};
    preview.setPointerCapture(event.pointerId);
  });
  preview.addEventListener("pointermove",e=>{
    if(drag?.id===e.pointerId)setOffset(drag.dx+(e.clientX-drag.x)*drag.px,drag.dy+(e.clientY-drag.y)*drag.py,drag.bounds);
  });
  for(const event of ["pointerup","pointercancel","lostpointercapture"])preview.addEventListener(event,e=>{
    if(drag?.id===e.pointerId){drag=null;if(session && !session.closed)draw(session);}
  });
  launch.addEventListener("click",()=>{
    if(session)return;
    if(!db || imageLoading || exportBusy || images.length<2)return status("Import two overlapping photos first.","err");
    session={account:db,generation:libraryGeneration,start:current,photos:[...images],offsets:[],frames:[],busy:false,closed:false,
      view:{zoom:grainViewport.zoom,panX:grainViewport.panX,panY:grainViewport.panY}};
    el("sources").replaceChildren();addRow(session,current?.id || images[0].id);addRow(session);
    el("status").textContent="";el("trim").checked=true;mode(session,false);dialog.showModal();
  });
  addEventListener("grain:library-locked",cancel);
}
