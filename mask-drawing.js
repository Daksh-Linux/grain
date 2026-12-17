"use strict";

// Brush paths use 16-bit coordinates in the upright, uncropped image. The
// immutable packed strings can be shared across undo records and backups.
const GrainBrushMask = (() => {
  const strokeLimit=96, pointLimit=2048;
  const clamp=(v,min,max,dflt)=>Number.isFinite(v)?Math.max(min,Math.min(max,v)):dflt;
  function pack(points){
    const bytes=new Uint8Array(points.length*4),view=new DataView(bytes.buffer);
    points.forEach(([x,y],i)=>{
      view.setUint16(i*4,Math.round(clamp(x,0,1,0)*65535));
      view.setUint16(i*4+2,Math.round(clamp(y,0,1,0)*65535));
    });
    return btoa(String.fromCharCode(...bytes));
  }
  function unpack(path){
    const s=atob(path),points=[];
    for(let i=0;i<s.length;i+=4)points.push([((s.charCodeAt(i)<<8)|s.charCodeAt(i+1))/65535,
      ((s.charCodeAt(i+2)<<8)|s.charCodeAt(i+3))/65535]);
    return points;
  }
  function normalize(strokes){
    const result=[];
    for(const s of (Array.isArray(strokes)?strokes:[]).slice(0,strokeLimit)){
      if(!s || typeof s.path!=="string" || s.path.length<8 || s.path.length>Math.ceil(4*pointLimit/3)*4 ||
          s.path.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s.path))continue;
      const n=s.path.length/4*3-(s.path.endsWith("==")?2:s.path.endsWith("=")?1:0);
      if(n%4 || n<4 || n>4*pointLimit)continue;
      result.push({path:s.path,erase:s.erase===true,radius:clamp(s.radius,.001,.3,.04),
        feather:clamp(s.feather,0,1,.65),strength:clamp(s.strength,.01,1,1)});
    }
    return result;
  }
  function dimensions(w,h,edge=2048){
    const scale=Math.min(1,edge/Math.max(1,w,h));
    return [Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale))];
  }
  function stroke(target,w,h,s,points=unpack(s.path),color="#fff"){
    if(!points.length)return;
    const radius=s.radius*Math.min(w,h),steps=s.feather>0?Math.min(32,Math.max(2,Math.ceil(radius*s.feather))):1;
    const xs=points.map(p=>p[0]*w),ys=points.map(p=>p[1]*h);
    const left=Math.max(0,Math.floor(Math.min(...xs)-radius-1)),top=Math.max(0,Math.floor(Math.min(...ys)-radius-1));
    const patch=document.createElement("canvas");
    patch.width=Math.max(1,Math.min(w,Math.ceil(Math.max(...xs)+radius+1))-left);
    patch.height=Math.max(1,Math.min(h,Math.ceil(Math.max(...ys)+radius+1))-top);
    const ctx=patch.getContext("2d");ctx.translate(-left,-top);
    ctx.lineCap="round";ctx.lineJoin="round";ctx.strokeStyle=ctx.fillStyle=color;
    const single=points.length===1;
    if(!single){
      ctx.beginPath();ctx.moveTo(points[0][0]*w,points[0][1]*h);
      for(let i=1;i<points.length;i++)ctx.lineTo(points[i][0]*w,points[i][1]*h);
    }
    let previous=0;
    for(let i=0;i<steps;i++){
      const t=(i+1)/steps,weight=t*t*(3-2*t);
      const r=Math.max(.05,radius*(1-s.feather*(i+.5)/steps));
      ctx.globalAlpha=(weight-previous)/(1-previous);previous=weight;
      if(single){
        ctx.beginPath();ctx.arc(points[0][0]*w,points[0][1]*h,r,0,2*Math.PI);ctx.fill();
      }else{ctx.lineWidth=2*r;ctx.stroke();}
    }
    // Apply strength once to the complete stroke. Repeatedly quantizing a
    // one-percent contribution for each feather shell would round it to zero.
    target.save();target.globalAlpha=s.strength;target.globalCompositeOperation=s.erase?"destination-out":"source-over";
    target.drawImage(patch,left,top);target.restore();patch.width=patch.height=1;
  }
  function canvas(strokes,w,h){
    const c=document.createElement("canvas");c.width=w;c.height=h;
    const ctx=c.getContext("2d",{willReadFrequently:true});
    for(const s of strokes)stroke(ctx,w,h,s);
    return c;
  }
  function alpha(surface){
    const rgba=surface.getContext("2d").getImageData(0,0,surface.width,surface.height).data;
    const bytes=new Uint8Array(rgba.length/4);
    for(let i=0;i<bytes.length;i++)bytes[i]=rgba[4*i+3];
    return bytes;
  }
  function sameStrokes(a,b){
    return !!a && a.length===b.length && a.every((s,i)=>{
      const t=b[i];
      return s.path===t.path && s.erase===t.erase && s.radius===t.radius && s.feather===t.feather && s.strength===t.strength;
    });
  }
  return {strokeLimit,pointLimit,pack,unpack,normalize,dimensions,stroke,canvas,alpha,sameStrokes};
})();

let brushMaskTexture=null, brushLayerState=[];
let brushTextureSize="";
function resetBrushTexture(){
  if(brushMaskTexture && !gl.isContextLost())gl.deleteTexture(brushMaskTexture);
  brushMaskTexture=null;brushLayerState=[];brushTextureSize="";
}
function resizeBrushTexture(w,h,count){
  const size=[w,h,count].join("/");
  if(brushTextureSize===size)return;
  resetBrushTexture();brushMaskTexture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY,brushMaskTexture);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY,1,gl.R8,w,h,count);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  brushTextureSize=size;
}
function updateBrushTexture(masks,w,h){
  const layers=masks.filter(m=>m.shape==="brush");
  const [width,height]=layers.length?GrainBrushMask.dimensions(w,h):[1,1];
  if(brushTextureSize===[width,height,Math.max(1,layers.length)].join("/") &&
      layers.every((m,i)=>GrainBrushMask.sameStrokes(brushLayerState[i],m.strokes)))return;
  gl.activeTexture(gl.TEXTURE6);
  const alignment=gl.getParameter(gl.UNPACK_ALIGNMENT);
  try{
    resizeBrushTexture(width,height,Math.max(1,layers.length));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    layers.forEach((mask,i)=>{
      if(GrainBrushMask.sameStrokes(brushLayerState[i],mask.strokes))return;
      const surface=GrainBrushMask.canvas(mask.strokes,width,height);
      const values=GrainBrushMask.alpha(surface);surface.width=surface.height=1;
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,i,width,height,1,gl.RED,gl.UNSIGNED_BYTE,values);
      brushLayerState[i]=mask.strokes.map(stroke=>({...stroke}));
    });
  }finally{gl.pixelStorei(gl.UNPACK_ALIGNMENT,alignment);gl.activeTexture(gl.TEXTURE0);}
}

function maskSourceMapper(w,h,geometry,optics){
  const d=GrainGeometry.dimensions(w,h,geometry);
  const o=GrainRetouch.sourcePoint(0,0,w,h,d),x=GrainRetouch.sourcePoint(1,0,w,h,d),y=GrainRetouch.sourcePoint(0,1,w,h,d);
  const map=GrainOptics.makeSourceMapper ? GrainOptics.makeSourceMapper(w,h,optics) : p=>GrainOptics.sourcePoint(p,w,h,optics);
  return (u,v)=>map([o[0]+u*(x[0]-o[0])+v*(y[0]-o[0]),o[1]+u*(x[1]-o[1])+v*(y[1]-o[1])]);
}

// A source-pixel circle can be an ellipse on a framed, optically corrected
// photo. Measure the local inverse mapping in screen pixels for the cursor.
function maskBrushFootprint(map,uv,screenW,screenH,sourceW,sourceH,radius){
  if(!screenW || !screenH)return null;
  const dx=.5/screenW,dy=.5/screenH,[u,v]=uv;
  const left=map(u-dx,v),right=map(u+dx,v),top=map(u,v-dy),bottom=map(u,v+dy);
  const a=(right[0]-left[0])*sourceW,b=(right[1]-left[1])*sourceH;
  const c=(bottom[0]-top[0])*sourceW,d=(bottom[1]-top[1])*sourceH;
  const xx=a*a+b*b,xy=a*c+b*d,yy=c*c+d*d;
  const high=(xx+yy+Math.hypot(xx-yy,2*xy))/2,det=a*d-b*c;
  if(!(high>1e-10) || Math.abs(det)<1e-10)return null;
  const diameter=2*radius*Math.min(sourceW,sourceH),stretch=Math.sqrt(high);
  return {width:diameter/stretch,height:diameter*stretch/Math.abs(det),angle:Math.atan2(2*xy,xx-yy)/2};
}

function draggedMask(shape,start,p,last,mode,aspect){
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  if(mode==="move")return {x:clamp(last.x+p[0]-start[0],0,1),y:clamp(last.y+p[1]-start[1],0,1)};
  if(shape==="radial")return {x:start[0],y:start[1],width:clamp(Math.abs(p[0]-start[0]),.01,1),height:clamp(Math.abs(p[1]-start[1]),.01,1)};
  const dx=(p[0]-start[0])*aspect,dy=p[1]-start[1];
  // The first endpoint has zero coverage, the second full coverage.
  return {x:(start[0]+p[0])/2,y:(start[1]+p[1])/2,angle:Math.atan2(dy,dx)*180/Math.PI,
    width:clamp(Math.hypot(dx,dy)/(2*last.feather),.01,1)};
}

let maskDrawingUI;
function scheduleDrawingOverlay(){ if(maskDrawingUI)maskDrawingUI.schedule(); }

function initMaskDrawing(){
  const frame=$("#image-frame"),stage=$("#stage"),group=$("#g-masks"),kind=$("#mask-kind");
  const controls=$("#mask-drawing-controls"),brushControls=$("#mask-brush-controls"),strokeList=$("#mask-stroke");
  const action=$("#mask-action"),show=$("#mask-show-overlay"),hint=$("#mask-draw-hint");
  const fieldKeys={radius:$("#mask-brush-size"),feather:$("#mask-brush-feather"),strength:$("#mask-brush-strength")};
  const layer=document.createElement("div"),overlay=document.createElement("canvas");
  const cursor=document.createElement("span"),innerRing=document.createElement("i"),modeButtons=$("#mask-mode-buttons");
  cursor.id="mask-brush-cursor";cursor.hidden=true;cursor.setAttribute("aria-hidden","true");cursor.append(innerRing);
  layer.id="mask-photo-surface";layer.hidden=true;layer.tabIndex=0;
  layer.setAttribute("role","group");layer.setAttribute("aria-label","Paint or position the selected mask on the photo");
  layer.setAttribute("aria-describedby","mask-draw-hint mask-key-hint");
  layer.setAttribute("aria-keyshortcuts","ArrowLeft ArrowRight ArrowUp ArrowDown Enter Escape [ ]");
  overlay.setAttribute("aria-hidden","true");layer.append(overlay,cursor);frame.append(layer);
  const rangeShape=s=>s==="hue" || s==="luminance";
  const regionShape=s=>s==="region" || s==="sky-color";
  const gradient=s=>s==="linear" || s==="radial";
  const drawable=s=>s==="brush" || gradient(s) || rangeShape(s) || regionShape(s) || s==="person" || s==="person-background";
  const painting=()=>action.value==="paint" || action.value==="erase";
  const strokeField=m=>m.shape==="brush"?"strokes":"refinements";
  const strokeListFor=m=>m?.[strokeField(m)] || [];
  const kindFor=m=>m?.shape==="person" && m.invert?"person-background":m?.shape;
  const defaults={radius:.04,feather:.65,strength:1};
  let wantsNew=false, gesture=null,scheduled=0,lookup=null,base=null,ownerKey="",modeShape="",actionOptions="";
  let keyboard=[.5,.5], chooser=-1,composing=false,epoch=0,rasterInput=null,decoded=null,refined=null,inFlight=null;
  let hover=null,lastHover=null,cursorFrame=0,cursorMap=null,cursorKey="",settingsPreview=false;
  const enabled=()=>maskEditable() && !bypass && !grainViewport.cropMode;
  function target(){
    if(wantsNew || !edits.masks[selectedMask]){
      const shape=kind.value==="person-background"?"person":kind.value;
      return drawable(shape) && edits.masks.length<8 ? {shape,strokes:[],x:.5,y:.5,center:.5,width:.35,height:.35,angle:0,feather:.6,invert:kind.value==="person-background"} : null;
    }
    return edits.masks[selectedMask];
  }
  function newMask(){return wantsNew || !edits.masks[selectedMask];}
  function sameOwner(g){
    return !!g && !group.hidden && enabled() && g.photo===current && g.account===db && g.generation===imageLoadGeneration &&
      g.library===libraryGeneration && g.index===selectedMask && g.creating===newMask() &&
      g.epoch===epoch && (g.creating ? kind.value===g.kind : edits.masks[g.index]===g.mask);
  }
  function schedule(){
    if(!scheduled && (!group.hidden || gesture))scheduled=requestAnimationFrame(()=>{scheduled=0;paint();});
  }
  function scheduleCursor(){
    if(!cursorFrame)cursorFrame=requestAnimationFrame(()=>{cursorFrame=0;paintCursor();});
  }
  function paintCursor(){
    const keyboardFocus=document.activeElement===layer && layer.matches(":focus-visible");
    $("#mask-key-hint").hidden=!keyboardFocus || layer.hidden || group.hidden || action.value==="pan";
    frame.setAttribute("data-mask-navigation",!group.hidden && enabled() && (action.value==="pan" || grainViewport.space)?"on":"off");
    const pos=gesture?.paint?gesture.displayEnd:hover || (settingsPreview?lastHover || [.5,.5]:keyboardFocus?keyboard:null);
    const m=target();
    cursor.hidden=true;layer.setAttribute("data-brush-cursor","off");
    if(!pos || !m || !painting() || group.hidden || layer.hidden || !enabled() || grainViewport.space)return;
    const f=frame.getBoundingClientRect(),key=JSON.stringify([cv.width,cv.height,edits.geometry,edits.optics]);
    if(cursorKey!==key){cursorKey=key;cursorMap=maskSourceMapper(cv.width,cv.height,edits.geometry,edits.optics);}
    const settings=gesture?.stroke || strokeListFor(m)[chooser] || defaults;
    const size=maskBrushFootprint(cursorMap,pos,f.width,f.height,cv.width,cv.height,settings.radius);
    if(!size)return;
    const feather=100*(1-settings.feather);
    Object.assign(cursor.style,{left:pos[0]*100+"%",top:pos[1]*100+"%",width:Math.max(3,size.width)+"px",
      height:Math.max(3,size.height)+"px",transform:"translate(-50%,-50%) rotate("+size.angle+"rad)"});
    innerRing.style.width=innerRing.style.height=feather+"%";
    innerRing.hidden=feather>96 || Math.min(size.width,size.height)*feather/100<7;
    cursor.setAttribute("data-mode",action.value);cursor.hidden=false;layer.setAttribute("data-brush-cursor","on");
  }
  function clearGesture(){
    const g=gesture;gesture=null;
    if(g && !g.keyboard && layer.hasPointerCapture?.(g.id)){
      try{layer.releasePointerCapture(g.id);}catch{}
    }
    if(g){schedule();scheduleCursor();}
  }
  function abandon(){
    epoch++;clearGesture();
    inFlight=null;
    if(typeof peopleSelection!=="undefined" && peopleSelection)cancelPeopleSelection();
  }
  function clear(){
    abandon();lookup=null;rasterInput=null;decoded=null;refined=null;
    hover=lastHover=cursorMap=null;cursorKey="";settingsPreview=false;cursor.hidden=true;
    if(base){base.surface.width=base.surface.height=1;base=null;}
    overlay.width=overlay.height=1;
  }
  function configure(){
    const photoKey=(db?.name || "")+"/"+libraryGeneration+"/"+(current?.id || "");
    if(photoKey!==ownerKey){
      clear();ownerKey=photoKey;chooser=-1;keyboard=[.5,.5];modeShape="";
      const match=edits.masks.map(kindFor).lastIndexOf(kind.value);
      if(match>=0)selectedMask=match;
      wantsNew=match<0 && edits.masks.length<8;
    }
    // A photo may finish loading its saved edits after the picker was first drawn.
    // Keep the tool shown in the picker and the tool receiving the drag in sync.
    if(!wantsNew && !composing && edits.masks[selectedMask] && kind.value!==kindFor(edits.masks[selectedMask])){
      if(edits.masks.length<8)wantsNew=true;
      else kind.value=kindFor(edits.masks[selectedMask]);
    }
    if(gesture && !sameOwner(gesture))clearGesture();
    const m=target(),shape=m?.shape,brush=shape==="brush";
    const isVisible=!group.hidden && !!current && drawable(shape);
    controls.hidden=!isVisible;
    const optionsButton=$("#mask-region-options");
    optionsButton.hidden=!regionShape(kind.value);
    optionsButton.disabled=!enabled() || edits.masks.length>=8;
    const pendingExisting=wantsNew && !!edits.masks[selectedMask];
    $("#mask-return-active").hidden=!pendingExisting;
    $("#mask-controls").hidden=pendingExisting || !current || !edits.masks[selectedMask];
    if(typeof syncMaskStack==="function")syncMaskStack(pendingExisting);
    $("#mask-mode-title").textContent=newMask()?"Draw new mask":"On photo";
    const labels={linear:"Draw gradient",radial:"Draw ellipse",luminance:"Sample brightness",hue:"Sample color",
      region:"Select connected color","sky-color":"Select sky in an area",person:"Select people in an area"};
    const actions=brush?[["paint","Paint"],["erase","Erase"]]:[["draw",labels[shape] || "Select area"]];
    if(!brush && !newMask()){
      if(gradient(shape))actions.push(["move","Move mask"]);
      actions.push(["paint","Paint into mask"],["erase","Erase from mask"]);
    }
    actions.push(["pan","Pan and zoom"]);
    const optionsKey=actions.map(item=>item[0]).join(",");
    if(optionsKey!==actionOptions || modeShape!==shape){
      const old=action.value;
      action.replaceChildren(...actions.map(([v,n])=>new Option(n,v)));
      action.value=modeShape===shape && actions.some(([v])=>v===old)?old:actions[0][0];
      modeButtons.replaceChildren(...actions.map(([value,label])=>{
        const button=document.createElement("button");button.type="button";
        button.setAttribute("data-mask-mode",value);button.setAttribute("aria-label",label);
        button.textContent=value==="draw"?(gradient(shape)?"Draw":rangeShape(shape)?"Sample":"Select"):
          {paint:"Paint",erase:"Erase",pan:"Pan",move:"Move"}[value];
        button.addEventListener("click",()=>{if(action.value!==value){action.value=value;abandon();configure();}});
        return button;
      }));
      actionOptions=optionsKey;modeShape=shape;chooser=-1;
    }
    for(const control of controls.querySelectorAll("input,select,button"))control.disabled=!enabled();
    for(const button of modeButtons.querySelectorAll("button"))button.setAttribute("aria-pressed",String(button.getAttribute("data-mask-mode")===action.value));
    brushControls.hidden=!painting();
    if(m && painting()){
      const strokes=strokeListFor(m);
      if(chooser>=strokes.length)chooser=-1;
      const choices=["Next stroke",...strokes.map((s,i)=>(i+1)+" · "+((s.erase!==!!m.invert)?"Erase":"Paint"))];
      if(strokeList.length!==choices.length || choices.some((text,i)=>strokeList.options[i]?.text!==text))
        strokeList.replaceChildren(...choices.map((text,i)=>new Option(text,String(i-1))));
      strokeList.value=String(chooser);
      const values=strokes[chooser] || defaults;
      for(const [k,el] of Object.entries(fieldKeys)){
        el.value=String(Number((100*values[k]).toFixed(2)));
        if(typeof syncRangeSlider==="function")syncRangeSlider($("#"+el.id+"-slider"));
      }
      $("#mask-stroke-options").hidden=!strokes.length;
      $("#mask-stroke-title").textContent=chooser<0?"Stroke settings":"Editing stroke "+(chooser+1);
      $("#mask-delete-stroke").disabled=!enabled() || chooser<0;
    }
    const canDraw=isVisible && enabled() && action.value!=="pan";
    layer.hidden=!isVisible || !enabled();
    layer.style.pointerEvents=canDraw?"auto":"none";
    hint.textContent=action.value==="pan"?"Drag or pinch the photo to navigate.":
      painting()?(action.value==="erase"?"Brush over the area to remove.":newMask()?"Brush on the photo to create a mask.":"Brush on the photo to add to this mask.") :
      action.value==="move"?"Drag the selected mask to a new position.":
      rangeShape(shape)?"Drag across the brightness or colors to include. A click samples one point.":
      shape==="region"?"Start on the color to select and drag across similar colors to include them.":
      shape==="sky-color"?"Drag a box over the sky to select connected sky-colored areas.":
      shape==="person"?"Drag a box over the people to include. Background selects the area around them.":
      shape==="linear"?"Drag on the photo from the unaffected side to the fully selected side.":
      "Drag from the center of the ellipse toward its outer edge.";
    if(!layer.hidden)schedule();else clearGesture();
    scheduleCursor();
  }
  function displayAt(e){
    const rect=frame.getBoundingClientRect();
    return [(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height].map(v=>Math.max(0,Math.min(1,v)));
  }
  const toSource=(map,uv)=>map(...uv).map(v=>Math.max(0,Math.min(1,v)));
  function corners(g){
    const [x,y]=g.displayStart,[xx,yy]=g.displayEnd;
    return [[x,y],[xx,y],[xx,yy],[x,yy]].map(uv=>toSource(g.map,uv));
  }
  function sampleFor(shape){
    if(rangeShape(shape))return GrainRangeMask.capture();
    if(!rasterInput)rasterInput=GrainRasterMask.capture(shape);
    return rasterInput;
  }
  function fit(g){
    if(!g.fitCurrent){
      g.result=rangeShape(g.shape)?GrainRangeMask.fit(g.shape,g.sample,g.start,g.end):
        GrainRasterMask.fit(g.shape,g.sample,g.start,g.end,.35,corners(g));
      g.fitCurrent=true;
    }
    return g.result;
  }
  function append(g,uv,force){
    const p=toSource(g.map,uv);
    g.end=p;g.displayEnd=uv;g.fitCurrent=false;
    if(!g.paint){
      if(gradient(g.shape))g.geometry=draggedMask(g.shape,g.start,p,g.mask,g.action,cv.width/cv.height);
      return;
    }
    const prev=g.points.at(-1);
    if(prev && prev[0]===p[0] && prev[1]===p[1])return;
    const distance=prev?Math.hypot((p[0]-prev[0])*cv.width,(p[1]-prev[1])*cv.height):Infinity;
    if(!force && distance<Math.max(.35,g.stroke.radius*Math.min(cv.width,cv.height)*.07))return;
    if(g.points.length>=GrainBrushMask.pointLimit)g.points=g.points.filter((_,i)=>i%2===0);
    g.points.push(p);
  }
  function start(uv,id,isKeyboard){
    const m=target();
    if(!m || !drawable(m.shape) || !enabled() || group.hidden || action.value==="pan" || gesture)return false;
    if(inFlight || (typeof peopleSelection!=="undefined" && peopleSelection))abandon();
    const strokes=strokeListFor(m);
    if(painting() && (strokes.length>=GrainBrushMask.strokeLimit || (m.shape==="brush" && (action.value==="erase")!==!!m.invert && !strokes.length))){
      status(strokes.length?"Remove a stroke before painting another.":m.invert?"This inverted mask covers the photo. Erase an area first.":"Paint a selection before erasing it.");return false;
    }
    const map=maskSourceMapper(cv.width,cv.height,edits.geometry,edits.optics),settings=strokes[chooser] || defaults;
    let sample=null;
    if(!painting() && (rangeShape(m.shape) || regionShape(m.shape))){
      try{sample=sampleFor(m.shape);if(!sample)throw new Error("Reopen the photo and try again.");}
      catch(error){status("Could not sample this photo. "+error.message,"err");return false;}
    }
    gesture={start:toSource(map,uv),displayStart:uv,map,sample,paint:painting(),kind:kind.value,action:action.value,
      id,keyboard:isKeyboard,photo:current,account:db,generation:imageLoadGeneration,library:libraryGeneration,epoch:++epoch,
      mask:m,index:selectedMask,creating:newMask(),shape:m.shape,points:[],stroke:{radius:settings.radius,
        feather:settings.feather,strength:settings.strength,erase:action.value==="erase"}};
    append(gesture,uv,true);schedule();return true;
  }
  function applyGesture(g,changes){
    if(!sameOwner(g))return;
    composing=true;
    try{
      if(g.creating){selectedMask=edits.masks.length;wantsNew=false;}
      commitEditChange(()=>{
        if(g.creating)edits.masks.push({...g.mask});
        const m=edits.masks[selectedMask];
        if(g.paint){
          const field=strokeField(m),stroke={...g.stroke,path:GrainBrushMask.pack(g.points)};
          (m[field] ||= []).push(m.shape==="brush"?{...stroke,erase:stroke.erase!==!!m.invert}:GrainMaskRefinements.forMask(m,stroke));
        }else Object.assign(m,changes);
      });
    }finally{composing=false;}
    configure();
  }
  function finish(uv){
    const g=gesture;
    if(!sameOwner(g)){clearGesture();return;}
    append(g,uv,true);clearGesture();
    if(g.paint){applyGesture(g);return;}
    if(gradient(g.shape)){
      if(Math.hypot((g.end[0]-g.start[0])*cv.width,(g.end[1]-g.start[1])*cv.height)>=1)applyGesture(g,g.geometry);
    }else if(g.shape==="person"){
      inFlight=g;
      requestPeopleMask({start:g.start,end:g.end,corners:corners(g),guard:()=>sameOwner(g),
        onResult:result=>applyGesture(g,{alpha:result.alpha}),onDone:()=>{if(inFlight===g)inFlight=null;}});
    }else{
      const result=fit(g);
      if(!result || result.count===0){status(rangeShape(g.shape)?"Sample a colored area for a hue mask.":"No matching area. Drag over a different part of the photo.");return;}
      applyGesture(g,regionShape(g.shape)?{alpha:result.alpha}:result);
    }
  }
  function onDown(e){
    if(grainViewport.space || action.value==="pan" || e.button!==0)return;
    e.stopPropagation();
    if(e.isPrimary===false || gesture)return;
    e.preventDefault();layer.focus({preventScroll:true});
    const uv=displayAt(e);settingsPreview=false;lastHover=uv;hover=e.pointerType==="touch"?null:uv;
    if(start(uv,e.pointerId,false)){try{layer.setPointerCapture(e.pointerId);}catch{}}
    scheduleCursor();
  }
  layer.addEventListener("pointerdown",onDown);
  layer.addEventListener("pointermove",e=>{
    if(e.isPrimary===false || gesture || e.pointerType==="touch")return;
    lastHover=hover=displayAt(e);settingsPreview=false;scheduleCursor();
  });
  layer.addEventListener("pointerleave",()=>{hover=null;scheduleCursor();});
  // Claim the actual photo hit before the stage's pan handler captures the
  // pointer. Overlays can change stacking during a tool switch or a redraw.
  stage.addEventListener("pointerdown",e=>{
    if(group.hidden || !current || e.button!==0 || grainViewport.space || action.value==="pan" ||
       e.target.closest?.("#viewport-tools,button,input,select"))return;
    if(!enabled())return;
    const r=frame.getBoundingClientRect();
    if(e.clientX>=r.left && e.clientX<r.right && e.clientY>=r.top && e.clientY<r.bottom)onDown(e);
    else {e.stopPropagation();e.preventDefault();}
  },true);
  stage.addEventListener("wheel",e=>{if(gesture){e.stopImmediatePropagation();e.preventDefault();}},{capture:true,passive:false});
  // Window listeners also finish a stroke outside the photo when a browser
  // declines pointer capture. A secondary touch cannot own the first path.
  addEventListener("pointermove",e=>{
    const g=gesture;if(!g || g.id!==e.pointerId || g.keyboard)return;
    if(!sameOwner(g)){clearGesture();return;}
    const samples=e.getCoalescedEvents?.() || [];
    if(g.paint)for(const sample of samples)append(g,displayAt(sample),false);
    const uv=displayAt(e);append(g,uv,false);lastHover=uv;schedule();scheduleCursor();
  });
  addEventListener("pointerup",e=>{
    if(!gesture || gesture.keyboard || gesture.id!==e.pointerId)return;
    const r=frame.getBoundingClientRect(),inside=e.clientX>=r.left && e.clientX<r.right && e.clientY>=r.top && e.clientY<r.bottom;
    const uv=displayAt(e);hover=e.pointerType!=="touch" && inside?uv:null;finish(uv);scheduleCursor();
  });
  for(const type of ["pointercancel","lostpointercapture"])addEventListener(type,e=>{
    if(gesture && !gesture.keyboard && gesture.id===e.pointerId){hover=null;clearGesture();}
  });
  layer.addEventListener("dblclick",e=>e.stopPropagation());
  layer.addEventListener("keydown",e=>{
    if(action.value==="pan" || !enabled())return;
    if(painting() && !gesture && (e.key==="[" || e.key==="]") && !e.ctrlKey && !e.metaKey && !e.altKey){
      const field=fieldKeys.radius,prior=field.valueAsNumber,shrink=e.key==="[";
      const value=Math.round(10*prior*(shrink?.8:1.25))/10;
      field.value=String(Math.max(.1,Math.min(30,value===prior?prior+(shrink?-.1:.1):value)).toFixed(1));
      field.dispatchEvent(new Event("change"));e.preventDefault();e.stopPropagation();return;
    }
    const step=e.shiftKey?.05:.01;
    const d={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key];
    if(d){
      keyboard=keyboard.map((v,i)=>Math.max(0,Math.min(1,v+d[i])));
      hover=null;if(gesture?.keyboard)append(gesture,keyboard,true);
      e.preventDefault();e.stopPropagation();schedule();
    }else if(e.key==="Enter"){
      e.preventDefault();e.stopPropagation();if(e.repeat)return;
      if(gesture?.keyboard)finish(keyboard);else start(keyboard,-1,true);
    }else if(e.key==="Escape"){abandon();e.stopPropagation();}
  });
  layer.addEventListener("focus",schedule);layer.addEventListener("blur",()=>{if(gesture?.keyboard)clearGesture();schedule();});
  for(const type of ["keydown","keyup"])addEventListener(type,e=>{if(e.key===" ")scheduleCursor();});
  addEventListener("blur",()=>{hover=null;settingsPreview=false;clearGesture();scheduleCursor();});
  addEventListener("grain:tool-changed",()=>{abandon();modeShape="";action.value="";configure();});
  addEventListener("grain:edits-changed",()=>{rasterInput=null;if(!composing)abandon();configure();});
  addEventListener("grain:library-locked",()=>{clear();if(gl && !gl.isContextLost())updateBrushTexture([],1,1);configure();});
  function armNew(){
    if(grainViewport.cropMode && !group.hidden)setCropMode(false);
    abandon();wantsNew=drawable(kind.value) && edits.masks.length<8;chooser=-1;modeShape="";configure();
  }
  function selectExisting(){
    abandon();wantsNew=false;chooser=-1;modeShape="";
    const active=edits.masks[selectedMask];if(active)kind.value=kindFor(active);
    configure();
  }
  kind.addEventListener("change",armNew);
  $("#mask-return-active").addEventListener("click",()=>{selectExisting();syncMaskPanel();});
  action.addEventListener("change",()=>{abandon();configure();});
  show.addEventListener("change",schedule);
  strokeList.addEventListener("change",()=>{chooser=Number(strokeList.value);configure();});
  for(const [key,field] of Object.entries(fieldKeys)){
    const slider=$("#"+field.id+"-slider");
    const selectedStroke=()=>{const m=target();return m?strokeListFor(m)[chooser]:null;};
    const write=value=>{
      const m=target(),strokes=m && strokeListFor(m);
      if(strokes?.[chooser])strokes[chooser]={...strokes[chooser],[key]:value};
      else defaults[key]=value;
    };
    field.addEventListener("change",()=>{
      const value=field.valueAsNumber/100;
      if(!field.validity.valid || !Number.isFinite(value) || !enabled()){configure();return;}
      if(selectedStroke())commitEditChange(()=>write(value));else write(value);
      configure();
    });
    for(const input of [field,slider]){
      input.addEventListener("focus",()=>{settingsPreview=true;scheduleCursor();});
      input.addEventListener("blur",()=>{settingsPreview=false;scheduleCursor();});
    }
    let recording=false;
    if(typeof bindRangeSlider==="function")bindRangeSlider(slider,{
      getValue:()=>Number((100*(selectedStroke() || defaults)[key]).toFixed(2)),
      setValue:(value,frame)=>{
        const saved=!!selectedStroke();write(value/100);field.value=String(value);
        if(saved){render(frame);queueSave();schedule();}
        scheduleCursor();
      },
      isEnabled:()=>enabled() && !group.hidden && painting(),
      identity:()=>ownerKey+"/"+selectedMask+"/"+chooser+"/"+epoch,
      neutral:Number(slider.min),formatValue:value=>value+"%",
      beginGesture:()=>{recording=!!selectedStroke();if(recording)beginEditGesture();},
      endGesture:()=>{if(recording)endEditGesture();recording=false;}
    });
  }
  $("#mask-delete-stroke").addEventListener("click",()=>{
    const m=target(),strokes=m && strokeListFor(m);if(!enabled() || !strokes?.[chooser])return;
    commitEditChange(()=>strokes.splice(chooser,1));chooser=-1;configure();
  });

  function getGrid(w,h,visible,frameRect){
    const u=(visible.left-frameRect.left)/frameRect.width,v=(visible.top-frameRect.top)/frameRect.height;
    const du=visible.width/frameRect.width,dv=visible.height/frameRect.height;
    const key=JSON.stringify([w,h,u,v,du,dv,cv.width,cv.height,edits.geometry,edits.optics]);
    if(lookup?.key===key)return lookup.coords;
    const map=maskSourceMapper(cv.width,cv.height,edits.geometry,edits.optics),coords=new Float32Array(w*h*2);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=2*(y*w+x),point=map(u+du*(x+.5)/w,v+dv*(y+.5)/h);coords[i]=point[0];coords[i+1]=point[1];
    }
    lookup={key,coords};return coords;
  }
  function brushPreview(mask,g){
    const [w,h]=GrainBrushMask.dimensions(cv.width,cv.height,768);
    if(!base || base.w!==w || base.h!==h || !GrainBrushMask.sameStrokes(base.strokes,mask.strokes)){
      if(base)base.surface.width=base.surface.height=1;
      const surface=GrainBrushMask.canvas(mask.strokes,w,h);
      base={w,h,strokes:mask.strokes.map(stroke=>({...stroke})),surface,alpha:GrainBrushMask.alpha(surface)};
    }
    if(!g)return base;
    const draft=document.createElement("canvas");draft.width=w;draft.height=h;
    const ctx=draft.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(base.surface,0,0);GrainBrushMask.stroke(ctx,w,h,{...g.stroke,erase:g.stroke.erase!==!!mask.invert},g.points);
    const alpha=GrainBrushMask.alpha(draft);draft.width=draft.height=1;return {w,h,alpha};
  }
  function refinementsFor(mask,g){
    const strokes=mask.refinements || [],[w,h]=GrainBrushMask.dimensions(cv.width,cv.height,640);
    if(g?.paint){
      const draft=GrainMaskRefinements.forMask(mask,{...g.stroke,path:GrainBrushMask.pack(g.points)});
      return {w,h,...GrainMaskRefinements.preview([...strokes,draft],w,h)};
    }
    if(!strokes.length)return null;
    if(!refined || refined.w!==w || refined.h!==h || !GrainBrushMask.sameStrokes(refined.strokes,strokes))
      refined={w,h,strokes:strokes.slice(),...GrainMaskRefinements.preview(strokes,w,h)};
    return refined;
  }
  function alphaAtGrid(w,h,u,v){
    return Math.min(h-1,Math.max(0,Math.floor(v*h)))*w+Math.min(w-1,Math.max(0,Math.floor(u*w)));
  }
  function paint(){
    const m=target(),visibleMask=!!(m && drawable(m.shape) && !group.hidden && enabled());
    layer.hidden=!visibleMask;paintCursor();if(!visibleMask)return;
    layer.style.pointerEvents=action.value==="pan"?"none":"auto";
    const f=frame.getBoundingClientRect(),s=stage.getBoundingClientRect();
    const visible={left:Math.max(f.left,s.left),top:Math.max(f.top,s.top)};
    visible.width=Math.min(f.right,s.right)-visible.left;visible.height=Math.min(f.bottom,s.bottom)-visible.top;
    if(visible.width<=0 || visible.height<=0)return;
    Object.assign(overlay.style,{left:(visible.left-f.left)+"px",top:(visible.top-f.top)+"px",
      width:visible.width+"px",height:visible.height+"px"});
    const [w,h]=GrainBrushMask.dimensions(visible.width,visible.height,640);
    if(overlay.width!==w)overlay.width=w;if(overlay.height!==h)overlay.height=h;
    const ctx=overlay.getContext("2d");ctx.clearRect(0,0,w,h);
    const g=sameOwner(gesture)?gesture:null;
    const sampling=g && !g.paint && (rangeShape(g.shape) || regionShape(g.shape));
    const selection=sampling?fit(g):null;
    if((show.checked || g) && (!newMask() || g) && (!sampling || (selection && selection.count!==0)) &&
       !(newMask() && m.shape==="person")){
      const coords=getGrid(w,h,visible,f), image=ctx.createImageData(w,h);
      const mask={...m,...g?.geometry,...selection};
      const brush=mask.shape==="brush"?brushPreview(mask,g):null,aspect=cv.width/cv.height;
      const range=rangeShape(mask.shape)?(g?.sample || GrainRangeMask.capture()):null;
      if(mask.alpha && decoded?.alpha!==mask.alpha)decoded={alpha:mask.alpha,data:decodePeopleAlpha(mask.alpha)};
      const adjustments=brush?null:refinementsFor(mask,g);
      const angle=mask.angle*Math.PI/180,c=Math.cos(angle),sn=Math.sin(angle);
      const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
      for(let i=0;i<w*h;i++){
        const u=coords[2*i],v=coords[2*i+1],dx=u-mask.x,dy=v-mask.y;
        let weight;
        if(brush){
          const x=Math.max(0,Math.min(brush.w-1,Math.floor(u*brush.w))),y=Math.max(0,Math.min(brush.h-1,Math.floor(v*brush.h)));
          weight=brush.alpha[y*brush.w+x]/255;
        }else if(rangeShape(mask.shape)){
          weight=GrainRangeMask.coverage(mask.shape,range,u,v,mask);
        }else if(mask.alpha){
          weight=decoded.data[alphaAtGrid(96,96,u,v)]/255;
        }else if(mask.shape==="radial"){
          weight=smooth((1-Math.hypot(dx/mask.width,dy/mask.height))/mask.feather);
        }else{
          weight=smooth(.5+.5*(dx*aspect*c+dy*sn)/(mask.width*mask.feather));
        }
        if(adjustments){
          const idx=alphaAtGrid(adjustments.w,adjustments.h,u,v);
          weight=(adjustments.low[idx]+weight*(adjustments.high[idx]-adjustments.low[idx]))/255;
        }
        if(mask.invert)weight=1-weight;
        const j=4*i;image.data[j]=255;image.data[j+1]=89;image.data[j+2]=45;image.data[j+3]=Math.round(weight*138);
      }
      ctx.putImageData(image,0,0);
    }
    if(g && !g.paint && !gradient(g.shape)){
      const point=uv=>[(uv[0]*f.width+f.left-visible.left)*w/visible.width,(uv[1]*f.height+f.top-visible.top)*h/visible.height];
      const [x,y]=point(g.displayStart),[xx,yy]=point(g.displayEnd);
      ctx.save();ctx.beginPath();
      if(g.shape==="sky-color" || g.shape==="person")ctx.rect(x,y,xx-x,yy-y);
      else{ctx.moveTo(x,y);ctx.lineTo(xx,yy);}
      ctx.strokeStyle="#181818";ctx.lineWidth=3;ctx.stroke();ctx.setLineDash([5,3]);ctx.strokeStyle="white";ctx.lineWidth=1;ctx.stroke();ctx.restore();
    }
    if(document.activeElement===layer && layer.matches(":focus-visible")){
      const x=(keyboard[0]*f.width+f.left-visible.left)*w/visible.width;
      const y=(keyboard[1]*f.height+f.top-visible.top)*h/visible.height;
      ctx.beginPath();ctx.moveTo(x-6,y);ctx.lineTo(x+6,y);ctx.moveTo(x,y-6);ctx.lineTo(x,y+6);
      ctx.lineWidth=3;ctx.strokeStyle="#16161d";ctx.stroke();ctx.lineWidth=1;ctx.strokeStyle="#fff";ctx.stroke();
    }
  }
  maskDrawingUI={schedule,configure,selectExisting,armNew,adoptNew(){wantsNew=false;chooser=-1;modeShape="";}};
  configure();
}
