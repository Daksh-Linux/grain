"use strict";

function mapLongitude(lon){ return ((lon+180)%360+360)%360-180; }
function mapPoint(view,lon,lat,width,height){
  return {x:width*(0.5+mapLongitude(lon-view.lon)*view.zoom/360),
    y:height*(0.5-(lat-view.lat)*view.zoom/180)};
}
function pointLocation(view,x,y,width,height){
  return {lon:mapLongitude(view.lon+(x/width-0.5)*360/view.zoom),
    lat:Math.max(-90,Math.min(90,view.lat-(y/height-0.5)*180/view.zoom))};
}
function mapPhotos(photos,search){
  const words=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return photos.filter(photo=>{
    const text=[photo.name,photo.location?.place,...(photo.keywords||[])].join(" ").toLowerCase();
    return words.every(word=>text.includes(word));
  });
}

function initPhotoMap(){
  const button=document.createElement("button");button.type="button";button.id="btn-photo-map";button.textContent="Photo map";
  $("#library-panel .library-actions").append(button);
  const dialog=document.createElement("dialog");dialog.id="photo-map-dialog";dialog.setAttribute("aria-labelledby","photo-map-title");
  dialog.innerHTML=`
    <header class="project-heading"><h2 id="photo-map-title">Photo map</h2><button class="project-close" data-close type="button" aria-label="Close photo map">×</button></header>
    <div class="project-fields map-lookup">
      <label>Find photo or place<input data-query type="search" placeholder="Search by name or place"></label>
      <label>Photo<select data-photo></select></label>
    </div>
    <canvas data-map tabindex="0" aria-label="Offline world map. Select a photo using the Photo list. Arrow keys pan the map."></canvas>
    <div class="tool-actions" role="group" aria-label="Map controls">
      <button type="button" data-out aria-label="Zoom out">−</button><button type="button" data-in aria-label="Zoom in">+</button>
      <button type="button" data-world>World</button><button type="button" data-center>Center on photo</button>
      <button type="button" data-place-pin aria-pressed="false">Place pin</button>
    </div>
    <form class="project-group" aria-labelledby="map-location-title">
      <h3 id="map-location-title">Photo location</h3>
      <div class="project-fields">
        <label>Place name<input type="text" data-place maxlength="120"></label>
        <label>Latitude<input type="number" data-lat min="-90" max="90" step="any" required></label>
        <label>Longitude<input type="number" data-lon min="-180" max="180" step="any" required></label>
      </div>
      <div class="tool-actions"><button type="submit" class="project-primary" data-save>Save location</button><button type="button" data-remove>Clear location</button></div>
    </form>
    <p data-status role="status"></p><small>Offline coastline from Natural Earth · public domain</small>`;
  document.body.append(dialog);
  const find=s=>dialog.querySelector(s),canvas=find("[data-map]"),select=find("[data-photo]"),query=find("[data-query]");
  const lat=find("[data-lat]"),lon=find("[data-lon]"),place=find("[data-place]"),pin=find("[data-place-pin]"),notice=find("[data-status]");
  const view={lon:0,lat:0,zoom:1},limits=[1,2,4,8,16,32,64,128];
  let session=null,lands=null,loadingLand=null,placing=false,drag=null;
  const matches=()=>session?mapPhotos(catalogPhotos(images),query.value):[];
  const selected=()=>session && images.find(p=>p.id===select.value);
  function active(s=session){return !!s && session===s && s.db===db && s.generation===libraryGeneration;}
  function clampView(){
    const edge=90-90/view.zoom;
    view.lat=Math.max(-edge,Math.min(edge,view.lat));view.lon=mapLongitude(view.lon);
  }
  function togglePlace(value){placing=value;pin.setAttribute("aria-pressed",String(value));canvas.classList.toggle("placing",value);}
  function draw(){
    if(!session || !dialog.open)return;
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w || !h)return;
    const ratio=Math.min(2,window.devicePixelRatio || 1);
    if(canvas.width!==Math.round(w*ratio) || canvas.height!==Math.round(h*ratio)){
      canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
    }
    const ctx=canvas.getContext("2d");ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.fillStyle="#202d2d";ctx.fillRect(0,0,w,h);
    const x=value=>w*(0.5+(value-view.lon)*view.zoom/360),y=value=>h*(0.5-(value-view.lat)*view.zoom/180);
    if(lands){
      ctx.fillStyle="#556557";ctx.beginPath();
      for(const shift of [-360,0,360]){
        if(x(180+shift)<0 || x(-180+shift)>w)continue;
        for(const ring of lands){
          ctx.moveTo(x(ring[0][0]+shift),y(ring[0][1]));
          for(let i=1;i<ring.length;i++)ctx.lineTo(x(ring[i][0]+shift),y(ring[i][1]));
          ctx.closePath();
        }
      }
      ctx.fill("evenodd");
    }
    const grid=[30,15,10,5,2,1,0.5,0.25][limits.indexOf(view.zoom)];
    const west=view.lon-180/view.zoom,east=view.lon+180/view.zoom;
    const north=view.lat+90/view.zoom,south=view.lat-90/view.zoom;
    ctx.strokeStyle="#a2b7b44a";ctx.lineWidth=1;ctx.beginPath();
    for(let n=Math.ceil(west/grid)*grid;n<=east;n+=grid){ctx.moveTo(x(n),0);ctx.lineTo(x(n),h);}
    for(let n=Math.ceil(south/grid)*grid;n<=north;n+=grid){ctx.moveTo(0,y(n));ctx.lineTo(w,y(n));}
    ctx.stroke();ctx.fillStyle="#d2dedb";ctx.font="10px system-ui";
    for(let n=Math.ceil(west/grid)*grid;n<east;n+=grid*2)ctx.fillText(mapLongitude(n)+"°",x(n)+3,h-4);
    for(let n=Math.ceil(south/grid)*grid;n<north;n+=grid*2)ctx.fillText(n+"°",3,y(n)-3);
    const photos=matches(),photo=selected();
    function dot(location,color,r){
      const p=mapPoint(view,location.lon,location.lat,w,h);
      ctx.beginPath();ctx.arc(p.x,p.y,r,0,2*Math.PI);ctx.fillStyle=color;ctx.fill();
      ctx.strokeStyle="#191a19";ctx.lineWidth=1.5;ctx.stroke();
    }
    for(const p of photos)if(p.id!==photo?.id && cleanPhotoLocation(p.location))dot(p.location,"#a0cbe5",4);
    if(photo && cleanPhotoLocation(photo.location))dot(photo.location,"#edab72",6);
    if(photo && lat.value!=="" && lon.value!==""){
      const draft=cleanPhotoLocation({lat:lat.valueAsNumber,lon:lon.valueAsNumber});
      if(draft && (draft.lat!==photo.location?.lat || draft.lon!==photo.location?.lon))dot(draft,"#f1a3ab",5);
    }
  }
  function sync(){
    const photo=selected(),location=cleanPhotoLocation(photo?.location);
    lat.value=location?.lat??"";lon.value=location?.lon??"";place.value=location?.place??"";togglePlace(false);
    const disabled=!photo || session?.busy;
    for(const el of [lat,lon,place,find("[data-save]"),pin])el.disabled=!!disabled;
    find("[data-remove]").disabled=!!disabled || !location;find("[data-center]").disabled=!location;
    const list=matches();notice.textContent=list.filter(p=>cleanPhotoLocation(p.location)).length+" mapped / "+list.length+" matching photos";
    draw();
  }
  function refresh(prefer=select.value){
    const list=matches();
    select.replaceChildren(...list.map((p,i)=>new Option((i+1)+". "+p.name+(p.location?.place?" · "+p.location.place:""),p.id)));
    if(list.some(p=>p.id===prefer))select.value=prefer;
    select.disabled=!list.length || !!session?.busy;sync();
  }
  function zoom(delta){
    const i=Math.max(0,Math.min(limits.length-1,limits.indexOf(view.zoom)+delta));
    view.zoom=limits[i];clampView();draw();
  }
  async function update(location){
    const s=session,photo=selected();if(!active(s)||!photo||s.busy)return;
    s.busy=true;select.disabled=query.disabled=true;
    for(const el of [lat,lon,place,find("[data-save]"),find("[data-remove]"),pin])el.disabled=true;
    try{
      await updatePhotoRecord(()=>({location}),photo);if(!active(s))return;
      s.busy=false;refresh(photo.id);notice.textContent=location?"Photo location saved.":"Photo location cleared.";
    }catch(error){if(active(s))notice.textContent=error.message;}
    finally{if(active(s)){s.busy=false;query.disabled=false;select.disabled=!matches().length;for(const el of [lat,lon,place,find("[data-save]"),pin])el.disabled=!selected();find("[data-remove]").disabled=!selected()?.location;}}
  }
  function reset(){session=null;drag=null;togglePlace(false);select.replaceChildren();query.value=place.value=lat.value=lon.value="";
    notice.textContent="";canvas.width=canvas.height=1;dialog.close();}
  button.addEventListener("click",()=>{
    if(!db || session)return;
    session={db,generation:libraryGeneration,busy:false};Object.assign(view,{lon:0,lat:0,zoom:1});
    query.disabled=false;dialog.showModal();refresh(current?.id);
    if(!lands && !loadingLand){
      loadingLand=fetch("/map-land.json").then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
        lands=data.rings;draw();
      }).catch(()=>{if(session)notice.textContent="Coastline unavailable. Coordinates and photo pins are still available.";}).finally(()=>{loadingLand=null;});
    }
  });
  find("[data-close]").onclick=reset;dialog.addEventListener("cancel",e=>{e.preventDefault();reset();});
  addEventListener("grain:library-locked",()=>{if(session)reset();});
  query.addEventListener("input",()=>refresh());select.addEventListener("change",sync);
  find("[data-in]").onclick=()=>zoom(1);find("[data-out]").onclick=()=>zoom(-1);
  find("[data-world]").onclick=()=>{Object.assign(view,{lon:0,lat:0,zoom:1});draw();};
  find("[data-center]").onclick=()=>{const p=selected()?.location;if(p){view.lon=p.lon;view.lat=p.lat;view.zoom=Math.max(8,view.zoom);clampView();draw();}};
  pin.onclick=()=>{togglePlace(!placing);if(placing)notice.textContent="Select a point on the map, then save its coordinates.";};
  const pos=e=>{const box=canvas.getBoundingClientRect();return {x:e.clientX-box.left,y:e.clientY-box.top};};
  canvas.addEventListener("pointerdown",e=>{if(drag || e.button!==0)return;
    const p=pos(e);drag={id:e.pointerId,...p,view:{...view},moved:false};canvas.setPointerCapture(e.pointerId);});
  canvas.addEventListener("pointermove",e=>{if(drag?.id!==e.pointerId)return;
    const p=pos(e),dx=p.x-drag.x,dy=p.y-drag.y;if(!drag.moved && Math.hypot(dx,dy)<4)return;drag.moved=true;
    view.lon=drag.view.lon-dx*360/(canvas.clientWidth*view.zoom);view.lat=drag.view.lat+dy*180/(canvas.clientHeight*view.zoom);clampView();draw();});
  canvas.addEventListener("pointerup",e=>{if(drag?.id!==e.pointerId)return;const clicked=!drag.moved;drag=null;
    if(!clicked || session?.busy)return;
    const p=pos(e),w=canvas.clientWidth,h=canvas.clientHeight;
    if(placing){const loc=pointLocation(view,p.x,p.y,w,h);lat.value=loc.lat.toFixed(6);lon.value=loc.lon.toFixed(6);togglePlace(false);draw();return;}
    let near=null,distance=13;
    for(const photo of matches()){if(!cleanPhotoLocation(photo.location))continue;
      const dot=mapPoint(view,photo.location.lon,photo.location.lat,w,h),d=Math.hypot(p.x-dot.x,p.y-dot.y);if(d<distance){near=photo;distance=d;}}
    if(near){select.value=near.id;sync();}
  });
  for(const name of ["pointercancel","lostpointercapture"])canvas.addEventListener(name,()=>{drag=null;});
  canvas.addEventListener("keydown",e=>{
    const steps={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]},step=steps[e.key];
    if(step){e.preventDefault();view.lon+=step[0]*30/view.zoom;view.lat+=step[1]*15/view.zoom;clampView();draw();}
    if(e.key==="+" || e.key==="=")zoom(1);if(e.key==="-")zoom(-1);
  });
  for(const name of ["keydown","keyup"])dialog.addEventListener(name,e=>e.stopPropagation());
  lat.addEventListener("input",draw);lon.addEventListener("input",draw);
  find("form").addEventListener("submit",e=>{e.preventDefault();const location=cleanPhotoLocation({lat:lat.valueAsNumber,lon:lon.valueAsNumber,place:place.value});if(location)update(location);});
  find("[data-remove]").onclick=()=>update(null);
  new ResizeObserver(draw).observe(canvas);
}
