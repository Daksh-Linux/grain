"use strict";

// Points are normalized to the upright, uncropped source. The brush radius
// is a fraction of the short edge, so dots stay round on any aspect ratio.
const GrainRetouch = (() => {
  const operationLimit = 64, pointLimit = 256, tileSize = 192;
  const modes = ["clone","heal","brush"];
  const bound = (value,lo,hi,fallback) => Number.isFinite(value) ? Math.max(lo,Math.min(hi,value)) : fallback;
  const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
    ? p.map(v => bound(v,0,1,0)) : null;
  function normalize(raw){
    if (!Array.isArray(raw)) return [];
    const result = [];
    for (const item of raw.slice(0,operationLimit)){
      if (!item || !modes.includes(item.mode) || !Array.isArray(item.points)) continue;
      const points = item.points.slice(0,pointLimit).map(point);
      if (!points.length || points.some(p => !p)) continue;
      const stroke = {mode:item.mode,points,radius:bound(item.radius,.002,.15,.035),
        feather:bound(item.feather,0,1,.65),opacity:bound(item.opacity,0,1,1)};
      if (item.mode === "brush"){
        stroke.exposure = bound(item.exposure,-3,3,0);
        stroke.saturation = bound(item.saturation,-1,1,0);
      } else {
        stroke.source = point(item.source);
        if (!stroke.source) continue;
      }
      result.push(stroke);
    }
    return result;
  }

  function sourcePoint(u,v,width,height,dimensions){
    const {safeWidth,safeHeight,crop,geometry:g} = dimensions;
    let x = safeWidth*(crop[0]+u*crop[2]-.5), y = safeHeight*(crop[1]+v*crop[3]-.5);
    const a = -g.angle*Math.PI/180, q = -g.quarterTurns*Math.PI/2;
    const tx = (x*Math.cos(a)-y*Math.sin(a))*(g.flipH?-1:1);
    const ty = (x*Math.sin(a)+y*Math.cos(a))*(g.flipV?-1:1);
    return point([.5+(tx*Math.cos(q)-ty*Math.sin(q))/width,.5+(tx*Math.sin(q)+ty*Math.cos(q))/height]);
  }

  function maskWeight(distance,radius,feather){
    const t = Math.min(1,Math.max(0,(radius-distance)/Math.max(.5,radius*feather)));
    return t*t*(3-2*t);
  }

  function readRegion(surface,source,x,y,width,height,cols,rows){
    if (surface.width !== cols || surface.height !== rows){ surface.width = cols; surface.height = rows; }
    const ctx = surface.getContext("2d",{willReadFrequently:true});
    ctx.clearRect(0,0,cols,rows);
    ctx.drawImage(source,x,y,width,height,0,0,cols,rows);
    return ctx.getImageData(0,0,cols,rows);
  }

  // Match the colour surrounding the blemish to the donor's surroundings.
  // The donor's high-frequency detail survives the low-frequency correction.
  function healingOffset(surface,source,stroke){
    const size = 24, radius = stroke.radius*Math.min(source.width,source.height);
    const ring = center => readRegion(surface,source,center[0]*source.width-radius,center[1]*source.height-radius,
      2*radius,2*radius,size,size).data;
    const donor = ring(stroke.source), target = ring(stroke.points[0]);
    const delta = [0,0,0];
    let samples = 0;
    for (let y=0;y<size;y++) for (let x=0;x<size;x++){
      const distance = Math.hypot(x+.5-size/2,y+.5-size/2)/(size/2);
      const i = 4*(y*size+x);
      if (distance < .73 || distance > .97 || donor[i+3] < 250 || target[i+3] < 250) continue;
      for (let c=0;c<3;c++) delta[c] += target[i+c]-donor[i+c];
      samples++;
    }
    return delta.map(v => samples ? v/samples : 0);
  }

  // Only tiles intersecting the stroke need readback, even for a long thin
  // stroke across a large RAW. Each tile tracks just its nearby segments.
  function strokeTiles(points,radius,width,height){
    const tiles = new Map();
    function addSpan(ax,ay,bx,by){
      const left = Math.max(0,Math.floor((Math.min(ax,bx)-radius)/tileSize));
      const top = Math.max(0,Math.floor((Math.min(ay,by)-radius)/tileSize));
      const right = Math.min(Math.ceil(width/tileSize)-1,Math.floor((Math.max(ax,bx)+radius)/tileSize));
      const bottom = Math.min(Math.ceil(height/tileSize)-1,Math.floor((Math.max(ay,by)+radius)/tileSize));
      const dx = bx-ax, dy = by-ay, inverseLength = 1/(dx*dx+dy*dy || 1);
      const line = {ax,ay,dx,dy,inverseLength};
      for (let y=top;y<=bottom;y++) for (let x=left;x<=right;x++){
        const key = y*Math.ceil(width/tileSize)+x;
        if (!tiles.has(key)) tiles.set(key,{x:x*tileSize,y:y*tileSize,segments:[]});
        tiles.get(key).segments.push(line);
      }
    }
    for (let i=0;i<points.length;i++){
      const [ax,ay] = i ? points[i-1] : points[0];
      const [bx,by] = points[i];
      // Splitting long diagonal spans keeps their enclosing tile groups tight.
      const splits = Math.max(1,Math.ceil(Math.hypot(bx-ax,by-ay)/tileSize));
      for (let j=0;j<splits;j++){
        addSpan(ax+(bx-ax)*j/splits,ay+(by-ay)*j/splits,ax+(bx-ax)*(j+1)/splits,ay+(by-ay)*(j+1)/splits);
      }
    }
    return tiles;
  }

  const toLinear = Array.from({length:256},(_,i) => {
    const s = i/255;
    return s <= .04045 ? s/12.92 : ((s+.055)/1.055)**2.4;
  });
  function encode(n){ return 255*(n <= .0031308 ? 12.92*n : 1.055*n**(1/2.4)-.055); }

  function draw(ctx,source,operations,scale){
    if (!operations?.length || !source.width || !source.height) return;
    const width = Math.max(1,Math.round(source.width*scale)), height = Math.max(1,Math.round(source.height*scale));
    const sx = source.width/width, sy = source.height/height;
    const surface = document.createElement("canvas");
    ctx.save();
    ctx.translate(-source.width/2,-source.height/2);
    try {
      for (const stroke of operations){
        if (!stroke.opacity || (stroke.mode === "brush" && !stroke.exposure && !stroke.saturation)) continue;
        const points = stroke.points.map(([x,y]) => [x*width,y*height]);
        const radius = stroke.radius*Math.min(width,height);
        const fromX = stroke.source ? (stroke.source[0]-stroke.points[0][0])*source.width : 0;
        const fromY = stroke.source ? (stroke.source[1]-stroke.points[0][1])*source.height : 0;
        const delta = stroke.mode === "heal" ? healingOffset(surface,source,stroke) : [0,0,0];
        const gain = 2**(stroke.exposure || 0);
        for (const tile of strokeTiles(points,radius,width,height).values()){
          const w = Math.min(tileSize,width-tile.x), h = Math.min(tileSize,height-tile.y);
          const pixels = readRegion(surface,source,tile.x*sx+fromX,tile.y*sy+fromY,w*sx,h*sy,w,h);
          const bytes = pixels.data;
          for (let y=0;y<h;y++) for (let x=0;x<w;x++){
            const i = (y*w+x)*4;
            if (!bytes[i+3]) continue;
            const px = tile.x+x+.5, py = tile.y+y+.5;
            let nearest = radius*radius;
            for (const line of tile.segments){
              const ax = px-line.ax, ay = py-line.ay;
              const t = bound((ax*line.dx+ay*line.dy)*line.inverseLength,0,1,0);
              nearest = Math.min(nearest,(ax-t*line.dx)**2+(ay-t*line.dy)**2);
            }
            const weight = stroke.opacity*maskWeight(Math.sqrt(nearest),radius,stroke.feather);
            bytes[i+3] *= weight;
            if (!bytes[i+3]) continue;
            if (stroke.mode === "brush"){
              const r = toLinear[bytes[i]], g = toLinear[bytes[i+1]], b = toLinear[bytes[i+2]];
              const gray = .2126*r + .7152*g + .0722*b, sat = 1+stroke.saturation;
              bytes[i] = encode(Math.max(0,(gray+(r-gray)*sat)*gain));
              bytes[i+1] = encode(Math.max(0,(gray+(g-gray)*sat)*gain));
              bytes[i+2] = encode(Math.max(0,(gray+(b-gray)*sat)*gain));
            } else if (stroke.mode === "heal"){
              for (let c=0;c<3;c++) bytes[i+c] += delta[c];
            }
          }
          surface.getContext("2d").putImageData(pixels,0,0);
          ctx.drawImage(surface,tile.x*sx,tile.y*sy,w*sx,h*sy);
        }
      }
    } finally { ctx.restore(); surface.width = surface.height = 1; }
  }

  return {normalize,sourcePoint,draw,operationLimit,pointLimit};
})();

let retouchPanel = null;

function syncRetouch(){
  if (retouchPanel) retouchPanel.sync();
}

function initRetouch(){
  const panel = $("#g-retouch"), frame = $("#image-frame");
  if (!panel || retouchPanel) return;
  const fields = document.createElement("div"); fields.className = "catalog-fields";
  const control = (labelText,type,id,options) => {
    const label = document.createElement("label");
    label.textContent = labelText;
    const field = document.createElement(type === "select" ? "select" : "input");
    field.id = "retouch-"+id;
    if (type === "select"){
      for (const [value,name] of options) field.add(new Option(name,value));
    } else {
      field.type = "number";
      [field.min,field.max,field.step,field.value] = options;
    }
    label.append(field); fields.append(label);
    return field;
  };
  const tool = control("Tool","select","mode",[["heal","Heal"],["clone","Clone"],["brush","Adjustment brush"]]);
  const radius = control("Radius (%)","number","radius",[.2,15,.1,3.5]);
  const feather = control("Feather (%)","number","feather",[0,100,1,65]);
  const opacity = control("Opacity (%)","number","opacity",[1,100,1,100]);
  const exposure = control("Brush exposure (EV)","number","exposure",[-3,3,.05,.5]);
  const saturation = control("Brush saturation (%)","number","saturation",[-100,100,1,0]);
  const sourceX = control("Source X (%)","number","sx",[0,100,.01,45]);
  const sourceY = control("Source Y (%)","number","sy",[0,100,.01,50]);
  const targetX = control("Target X (%)","number","x",[0,100,.01,55]);
  const targetY = control("Target Y (%)","number","y",[0,100,.01,50]);
  const actions = document.createElement("div"); actions.className = "tool-actions";
  const button = (label,id) => {
    const b = document.createElement("button"); b.type = "button"; b.id = "retouch-"+id;
    b.textContent = label; actions.append(b); return b;
  };
  const pick = button("Choose source on photo","pick");
  const stamp = button("Apply at coordinates","apply");
  const previous = document.createElement("select"); previous.id = "retouch-strokes"; previous.setAttribute("aria-label","Saved retouch strokes");
  actions.append(previous);
  const remove = button("Remove stroke","remove");
  const note = document.createElement("p"); note.className = "hint"; note.setAttribute("aria-live","polite");
  const position = document.createElement("details"); position.id = "retouch-position";
  const positionTitle = document.createElement("summary"); positionTitle.textContent = "Precise placement";
  const coords = document.createElement("div"); coords.className = "retouch-controls";
  coords.append(sourceX.parentElement,sourceY.parentElement,targetX.parentElement,targetY.parentElement);
  position.append(positionTitle,coords,stamp);
  const brushFields = document.createElement("div"); brushFields.className = "retouch-controls";
  brushFields.append(radius.parentElement,feather.parentElement,opacity.parentElement,exposure.parentElement,saturation.parentElement);
  const strokesTitle = document.createElement("label"); strokesTitle.htmlFor=previous.id;
  strokesTitle.textContent="Saved strokes"; actions.prepend(strokesTitle);
  fields.append(pick,note,brushFields,position);
  panel.append(fields,actions);

  const overlay = document.createElement("canvas");
  overlay.id = "retouch-overlay"; overlay.setAttribute("aria-hidden","true");
  overlay.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair";
  overlay.hidden = true; frame.append(overlay);
  let picking = false, drag = null, owner = null, active = false;
  const enabled = () => !!(db && current && !imageLoading && !exportBusy && !bypass);
  const cleanPoint = (x,y) => [x,y].map(v => Math.max(0,Math.min(1,v)));
  const fieldPoint = (x,y) => cleanPoint(x.valueAsNumber/100,y.valueAsNumber/100);
  const readOwner = () => [db,libraryGeneration,current?.id,imageLoadGeneration];
  const sameOwner = (a,b) => !!a && a.every((v,i) => v === b[i]);
  function showPoint(x,y,[u,v]){ x.value = +(u*100).toFixed(2); y.value = +(v*100).toFixed(2); }
  function resetOverlay(){
    if (drag && overlay.hasPointerCapture(drag.id)) overlay.releasePointerCapture(drag.id);
    drag = null;
    overlay.getContext("2d").clearRect(0,0,overlay.width,overlay.height);
  }
  function sync(){
    const next = readOwner();
    if (!sameOwner(owner,next)){
      owner = next; resetOverlay(); picking = false; previous.replaceChildren();
      showPoint(sourceX,sourceY,[.45,.5]); showPoint(targetX,targetY,[.55,.5]);
    }
    const usable = enabled(), brush = tool.value === "brush";
    const strokes = current ? edits.retouch || [] : [];
    const full = strokes.length >= GrainRetouch.operationLimit;
    overlay.hidden = !(active && usable && !full && !grainViewport.cropMode);
    for (const input of fields.querySelectorAll("input, select")) input.disabled = !usable;
    for (const field of [sourceX,sourceY]) field.parentElement.hidden = brush;
    for (const field of [exposure,saturation]) field.parentElement.hidden = !brush;
    pick.hidden = brush; pick.disabled = stamp.disabled = !usable || full;
    pick.setAttribute("aria-pressed",String(picking));
    previous.disabled = remove.disabled = !usable || !strokes.length;
    actions.hidden = !strokes.length;
    const prev = previous.selectedIndex;
    previous.replaceChildren(...strokes.map((stroke,i) => new Option((i+1)+" · "+stroke.mode,String(i))));
    previous.selectedIndex = prev < 0 ? strokes.length-1 : Math.min(prev,strokes.length-1);
    note.textContent = !current ? "Open a photo to retouch it." : full ? "Remove a stroke to add another (64 per photo)." :
      picking ? "Tap a clean area to use as the source." :
      brush ? "Paint on the photo, or enter target coordinates and apply a dab." :
      "Choose a source, then tap or paint over the area to repair. Coordinates use the uncropped original.";
  }
  function settings(points){
    const brush = tool.value === "brush";
    const relevant = [radius,feather,opacity,...(brush ? [exposure,saturation] : [sourceX,sourceY])];
    if (!relevant.every(input => Number.isFinite(input.valueAsNumber) && input.validity.valid)){
      status("Enter values within the displayed field limits.","err"); return null;
    }
    const stroke = {mode:tool.value,radius:radius.valueAsNumber/100,feather:feather.valueAsNumber/100,
      opacity:opacity.valueAsNumber/100,points};
    if (brush){ stroke.exposure = exposure.valueAsNumber; stroke.saturation = saturation.valueAsNumber/100; }
    else stroke.source = fieldPoint(sourceX,sourceY);
    return stroke;
  }
  function commit(stroke){
    if (!stroke || !enabled() || !sameOwner(owner,readOwner()) || edits.retouch.length >= GrainRetouch.operationLimit) return;
    commitEditChange(() => edits.retouch.push(stroke));
    previous.selectedIndex = edits.retouch.length-1;
  }
  const asSourcePoint = ([u,v]) => {
    const p=GrainRetouch.sourcePoint(u,v,cv.width,cv.height,
      GrainGeometry.dimensions(cv.width,cv.height,edits.geometry,grainViewport.cropMode));
    return GrainOptics.sourcePoint(p,cv.width,cv.height,edits.optics);
  };
  const displayPoint = event => {
    const rect = overlay.getBoundingClientRect();
    return cleanPoint((event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height);
  };
  function trace(display){
    const [u,v] = display, ctx = overlay.getContext("2d");
    const x = u*overlay.width,y = v*overlay.height;
    if (!drag.last) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    ctx.strokeStyle = "#f8e6a8"; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x,y);
    drag.last = display;
  }
  function append(event,force){
    const display = displayPoint(event), point = asSourcePoint(display);
    if (!point) return;
    const last = drag.stroke.points.at(-1);
    if (last && last[0] === point[0] && last[1] === point[1]) return;
    if (!force && last && Math.hypot((last[0]-point[0])*cv.width,(last[1]-point[1])*cv.height)
        < Math.max(1,drag.stroke.radius*Math.min(cv.width,cv.height)*.12)) return;
    // Preserve the whole gesture if it crosses the sample budget. Uniformly
    // thinning the earlier part is preferable to silently losing its tail.
    if (drag.stroke.points.length >= GrainRetouch.pointLimit)
      drag.stroke.points = drag.stroke.points.filter((_,i) => i%2 === 0);
    drag.stroke.points.push(point); trace(display);
  }
  overlay.addEventListener("pointerdown",event => {
    if (!active || !enabled() || drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    if (picking){
      const p = asSourcePoint(displayPoint(event));
      if (p){ showPoint(sourceX,sourceY,p); picking = false; sync(); }
      return;
    }
    const stroke = settings([]);
    if (!stroke) return;
    const rect = overlay.getBoundingClientRect();
    overlay.width = Math.max(1,Math.round(rect.width)); overlay.height = Math.max(1,Math.round(rect.height));
    drag = {id:event.pointerId,owner:readOwner(),stroke,last:null};
    overlay.setPointerCapture(event.pointerId);
    append(event,true);
  });
  overlay.addEventListener("pointermove",event => {
    if (!drag || drag.id !== event.pointerId) return;
    event.stopPropagation();
    if (!enabled() || !sameOwner(drag.owner,readOwner())){ resetOverlay(); return; }
    append(event,false);
  });
  overlay.addEventListener("pointerup",event => {
    if (!drag || drag.id !== event.pointerId) return;
    event.preventDefault(); event.stopPropagation();
    if (!enabled() || !sameOwner(drag.owner,readOwner())){ resetOverlay(); return; }
    append(event,true);
    const {stroke} = drag;
    resetOverlay();
    if (stroke.points.length){ showPoint(targetX,targetY,stroke.points[0]); commit(stroke); }
  });
  for (const name of ["pointercancel","lostpointercapture"]) overlay.addEventListener(name,event => {
    if (drag?.id === event.pointerId) resetOverlay();
  });
  overlay.addEventListener("dblclick",event => event.stopPropagation());
  pick.addEventListener("click",() => { picking = !picking; sync(); });
  tool.addEventListener("change",() => { picking = false; resetOverlay(); sync(); });
  stamp.addEventListener("click",() => {
    if (![targetX,targetY].every(field => Number.isFinite(field.valueAsNumber) && field.validity.valid))
      return status("Enter target coordinates between 0 and 100.","err");
    commit(settings([fieldPoint(targetX,targetY)]));
  });
  remove.addEventListener("click",() => {
    if (enabled() && previous.selectedIndex >= 0) commitEditChange(() => edits.retouch.splice(previous.selectedIndex,1));
  });
  addEventListener("grain:tool-changed",event => { active = event.detail === "retouch"; picking = false; resetOverlay(); sync(); });
  addEventListener("grain:edits-changed",sync);
  addEventListener("grain:image-loaded",sync);
  addEventListener("grain:library-locked",sync);
  addEventListener("blur",resetOverlay);
  retouchPanel = {sync}; sync();
}
