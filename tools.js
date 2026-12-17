"use strict";

const MIXER_BANDS = ["red","orange","yellow","green","aqua","blue","purple","magenta"];
const MIXER_HUES = [0,30,60,120,180,240,270,315];
let mixerBand = 0;
let histogramTimer = null;
let extraToolsReady = false;
const histogramSample = document.createElement("canvas");
let autoLightBusy = false;
const AUTO_LIGHT_LINEAR = Array.from({length:256},(_,value)=>{
  const n=value/255;return n<=.04045?n/12.92:Math.pow((n+.055)/1.055,2.4);
});

// Meter the clean, display-referred source in linear light. A robust upper
// percentile limits exposure without letting one lamp dominate the whole photo.
function calculateAutoLight(pixels){
  const luminance=[],brightest=[];
  for(let i=0;i+3<pixels.length;i+=4){
    if(!pixels[i+3])continue;
    const r=AUTO_LIGHT_LINEAR[pixels[i]],g=AUTO_LIGHT_LINEAR[pixels[i+1]],b=AUTO_LIGHT_LINEAR[pixels[i+2]];
    luminance.push(.2126*r+.7152*g+.0722*b);brightest.push(Math.max(r,g,b));
  }
  if(!luminance.length)throw new Error("the photo has no visible pixels to meter");
  luminance.sort((a,b)=>a-b);brightest.sort((a,b)=>a-b);
  const percentile=(values,p)=>values[Math.floor((values.length-1)*p)];
  const median=percentile(luminance,.5),low=percentile(luminance,.1),high=percentile(brightest,.98);
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  let exposure=clamp(Math.log2(.18/Math.max(.002,median)),-.35,1.5);
  if(exposure>0)exposure=Math.min(exposure,Math.max(.15,Math.log2(.94/Math.max(.002,high))));
  const gain=Math.pow(2,exposure),round=n=>Math.round(n*100)/100;
  return {exposure:round(exposure),contrast:0,
    highlights:round(-clamp((high*gain-.78)*1.2+(high>.96?.05:0),0,.35)),
    shadows:round(clamp((.07-low*gain)/.25,0,.28)),whites:0,blacks:0};
}

function lightToolsEnabled(){
  return !!current && !!db && !imageLoading && !exportBusy && !autoLightBusy;
}
function syncLightTools(){
  const profile=$("#raw-profile"),row=$("#raw-profile-controls"),auto=$("#btn-auto-light");
  if(row)row.hidden=!current || !current.raw;
  if(profile){profile.value=edits.rawProfile==="natural"?"natural":"classic";profile.disabled=!lightToolsEnabled() || !current.raw;}
  if(auto)auto.disabled=!lightToolsEnabled();
}
function setRAWProfile(profile){
  if(!lightToolsEnabled() || !current.raw || !["natural","classic"].includes(profile))return;
  if(edits.rawProfile===profile)return;
  commitEditChange(()=>{edits.rawProfile=profile;});
  syncLightTools();
}
function sampleAutoLight(){
  const owner=current,accountDB=db,generation=imageLoadGeneration,accountGeneration=libraryGeneration;
  const sampleEdits=edits,oldBypass=bypass,oldDebug=debugMask,oldProfile=sampleEdits.rawProfile;
  const hadProfile=Object.prototype.hasOwnProperty.call(sampleEdits,"rawProfile");
  try{
    bypass=true;debugMask=false;
    if(current.raw)sampleEdits.rawProfile="natural";
    renderNow();
    const sample=document.createElement("canvas"),scale=Math.min(1,256/Math.max(cv.width,cv.height));
    sample.width=Math.max(1,Math.round(cv.width*scale));sample.height=Math.max(1,Math.round(cv.height*scale));
    const context=sample.getContext("2d",{willReadFrequently:true});
    if(!context)throw new Error("this browser cannot meter the photo");
    context.drawImage(cv,0,0,sample.width,sample.height);
    return calculateAutoLight(context.getImageData(0,0,sample.width,sample.height).data);
  }finally{
    const sameOwner=current===owner && db===accountDB && imageLoadGeneration===generation && libraryGeneration===accountGeneration;
    bypass=sameOwner?oldBypass:false;debugMask=sameOwner?oldDebug:false;
    if(hadProfile)sampleEdits.rawProfile=oldProfile;else delete sampleEdits.rawProfile;
    renderNow();
  }
}
function applyAutoLight(){
  if(!lightToolsEnabled() || !cv.width || !cv.height)return;
  const entry=current,accountDB=db,generation=imageLoadGeneration,accountGeneration=libraryGeneration;
  autoLightBusy=true;syncLightTools();
  try{
    const suggestion=sampleAutoLight();
    if(current!==entry || db!==accountDB || imageLoadGeneration!==generation || libraryGeneration!==accountGeneration || imageLoading || exportBusy)return;
    commitEditChange(()=>{Object.assign(edits,suggestion);if(entry.raw)edits.rawProfile="natural";});
    status("Auto Light applied · undo to restore your previous light settings", "ok");
  }catch(error){status("Auto Light could not meter this photo: "+error.message,"err");}
  finally{autoLightBusy=false;syncLightTools();}
}

function initLightTools(){
  const light=$("#g-light"),controls=document.createElement("div");controls.className="light-tools";
  const profileRow=document.createElement("div");profileRow.id="raw-profile-controls";profileRow.hidden=true;
  const label=document.createElement("label");label.htmlFor="raw-profile";label.textContent="RAW rendering";
  const profile=document.createElement("select");profile.id="raw-profile";profile.disabled=true;
  for(const [value,name] of [["natural","Natural"],["classic","Classic"]]){
    const option=document.createElement("option");option.value=value;option.textContent=name;profile.append(option);
  }
  profile.addEventListener("change",()=>{setRAWProfile(profile.value);syncLightTools();});
  profileRow.append(label,profile);
  const auto=document.createElement("button");auto.id="btn-auto-light";auto.type="button";auto.textContent="Auto Light";auto.disabled=true;
  auto.title="Meter this photo and gently balance light; one undo restores your settings";
  auto.addEventListener("click",applyAutoLight);
  controls.append(profileRow,auto);light.insertBefore(controls,light.querySelector(".row"));
}

function syncExtraTools(){
  if (!extraToolsReady) return;
  syncLightTools();
  for(let channel=0;channel<3;channel++){
    const input=$("#mixer-"+channel), value=$("#mixer-value-"+channel);
    if(document.activeElement!==input) input.value=Math.round(edits.hsl[mixerBand][channel]*100);
    if(document.activeElement!==value) value.value=Math.round(edits.hsl[mixerBand][channel]*100);
    input.disabled=value.disabled=!current || imageLoading;
    if(typeof syncRangeSlider==="function") syncRangeSlider(input);
    const reset=$("#mixer-reset-"+channel);
    if(reset) reset.disabled=!current || imageLoading || Math.abs(edits.hsl[mixerBand][channel])<1e-6;
  }
}

function bindMixerValue(value,slider,channel){
  const enabled=()=>!!current && !imageLoading && !value.disabled;
  const number=()=>{
    const text=String(value.value).trim();
    return text!=="" && Number.isFinite(Number(text))?Number(text):null;
  };
  const apply=amount=>{
    if(!enabled())return;
    beginEditGesture();
    const next=Math.max(-100,Math.min(100,amount))/100;
    slider.value=next*100;
    if(edits.hsl[mixerBand][channel]===next)return;
    edits.hsl[mixerBand][channel]=next;
    render();queueSave();syncExtraTools();
  };
  value.addEventListener("focus",()=>{if(enabled())beginEditGesture();});
  value.addEventListener("input",()=>{
    const amount=number();
    if(amount!==null && amount>=-100 && amount<=100)apply(amount);
  });
  const finish=()=>{
    if(!enabled())return;
    const amount=number();if(amount!==null)apply(amount);
    endEditGesture();
    value.value=edits.hsl[mixerBand][channel]*100;
    slider.value=value.value;
    syncExtraTools();
  };
  value.addEventListener("change",finish);
  value.addEventListener("blur",finish);
  value.addEventListener("keydown",event=>{
    if(event.key==="Enter"){event.preventDefault();event.stopPropagation();finish();}
    else if(event.key==="Escape" && enabled()){
      event.preventDefault();event.stopPropagation();value.value=edits.hsl[mixerBand][channel]*100;
      endEditGesture();syncExtraTools();
    }
  });
}

function initExtraTools(){
  initLightTools();
  initGradingWheels();
  const mixer=$("#g-hsl");
  const title=document.createElement("h2"); title.textContent="colour mixer"; mixer.append(title);
  const bands=document.createElement("div"); bands.className="hsl-bands";
  MIXER_BANDS.forEach((name,index)=>{
    const button=document.createElement("button"); button.textContent=name;
    button.style.setProperty("--band-colour",`hsl(${MIXER_HUES[index]} 65% 60%)`);
    button.setAttribute("aria-pressed",String(index===mixerBand));
    button.addEventListener("click",()=>{endEditGesture();mixerBand=index;for(const b of bands.children)b.setAttribute("aria-pressed",String(b===button));syncExtraTools();});
    bands.append(button);
  });
  mixer.append(bands);
  ["hue","saturation","luminance"].forEach((name,channel)=>{
    const row=document.createElement("div");row.className="row";
    const head=document.createElement("div");head.className="head";
    const label=document.createElement("label");label.htmlFor="mixer-"+channel;label.textContent=name;
    const value=document.createElement("input");value.type="number";value.min=-100;value.max=100;value.step=1;
    value.id="mixer-value-"+channel;value.setAttribute("aria-label","Mixer "+name+" value");value.className="valedit";
    const slider=document.createElement("input");slider.type="range";slider.min=-100;slider.max=100;slider.step=1;slider.id="mixer-"+channel;
    bindRangeSlider(slider,{
      getValue:()=>edits.hsl[mixerBand][channel]*100,
      setValue:(amount,frame={})=>{
        edits.hsl[mixerBand][channel]=amount/100;value.value=amount;
        render(frame);queueSave();syncExtraTools();
      },
      neutral:0,
      formatValue:amount=>amount+" percent",
      isEnabled:sliderEditingEnabled,
      identity:()=>sliderTargetIdentity()+":"+mixerBand,
      beginGesture:beginEditGesture,
      endGesture:endEditGesture
    });
    bindMixerValue(value,slider,channel);
    const reset=document.createElement("button");reset.type="button";reset.className="slider-reset";reset.id="mixer-reset-"+channel;reset.textContent="↺";
    reset.setAttribute("aria-label","Reset mixer "+name);reset.title="Reset mixer "+name;reset.disabled=true;
    reset.addEventListener("click",()=>{if(sliderEditingEnabled())commitEditChange(()=>{edits.hsl[mixerBand][channel]=0;});});
    const values=document.createElement("div");values.className="slider-values";values.append(value,reset);
    head.append(label,values);row.append(head,slider);mixer.append(row);
  });
  const reset=document.createElement("button");reset.textContent="reset this colour";
  reset.addEventListener("click",()=>commitEditChange(()=>{edits.hsl[mixerBand]=[0,0,0];}));mixer.append(reset);

  const histogram=$("#g-histogram");
  histogram.innerHTML='<h2>histogram</h2><canvas id="histogram" width="256" height="90" aria-label="RGB photo histogram"></canvas><div class="histogram-options"><label><input id="clip-shadows" type="checkbox">shadow clipping</label><label><input id="clip-highlights" type="checkbox">highlight clipping</label></div>';
  const overlay=document.createElement("canvas");overlay.id="clip-overlay";overlay.setAttribute("aria-hidden","true");$("#image-frame").append(overlay);
  for(const id of ["clip-shadows","clip-highlights"])$("#"+id).addEventListener("change",scheduleHistogram);
  extraToolsReady=true;syncExtraTools();
  addEventListener("grain:image-loaded",()=>{syncExtraTools();scheduleHistogram();});
  addEventListener("grain:edits-changed",()=>{syncExtraTools();scheduleHistogram();});
  addEventListener("grain:library-locked",()=>{syncExtraTools();scheduleHistogram();});
}

function initGradingWheels(){
  const row=document.createElement("div");row.className="grading-wheels";
  for (const [zone,title] of [["shadow","Shadows"],["mid","Midtones"],["highlight","Highlights"]]){
    const wrap=document.createElement("label"),wheel=document.createElement("div"),pin=document.createElement("span");
    wheel.className="grading-wheel";wheel.setAttribute("aria-label",title+" colour wheel");
    wheel.title="Choose hue around the circle and tint strength toward the edge";
    wheel.append(pin);wrap.append(wheel,document.createTextNode(title));row.append(wrap);
    const hue=zone+"hue",sat=zone+"sat";
    let owner=null;
    function paint(){
      const angle=2*Math.PI*edits[hue],radius=47*edits[sat];
      pin.style.left=(50+radius*Math.cos(angle))+"%";pin.style.top=(50+radius*Math.sin(angle))+"%";
    }
    function point(event){
      if(!owner || owner.pointer!==event.pointerId || owner.photo!==current || owner.db!==db || !sliderEditingEnabled())return;
      const rect=wheel.getBoundingClientRect();
      const dx=(event.clientX-rect.left)/rect.width-.5,dy=(event.clientY-rect.top)/rect.height-.5;
      const strength=Math.min(1,Math.hypot(dx,dy)*2);
      if(strength>.02)edits[hue]=(Math.atan2(dy,dx)/(2*Math.PI)+1)%1;
      edits[sat]=strength>.02?strength:0;
      syncPanel();render();queueSave();paint();
    }
    function end(event){
      if(!owner || owner.pointer!==event.pointerId)return;
      owner=null;endEditGesture();
    }
    wheel.addEventListener("pointerdown",event=>{
      if(!sliderEditingEnabled() || !event.isPrimary || event.button!==0)return;
      event.preventDefault();owner={pointer:event.pointerId,photo:current,db};
      wheel.setPointerCapture(event.pointerId);beginEditGesture();point(event);
    });
    wheel.addEventListener("pointermove",point);
    wheel.addEventListener("pointerup",event=>{point(event);end(event);});
    wheel.addEventListener("pointercancel",end);wheel.addEventListener("lostpointercapture",end);
    for(const key of [hue,sat])$("#s-"+key).addEventListener("input",()=>requestAnimationFrame(paint));
    for(const event of ["grain:edits-changed","grain:image-loaded","grain:library-locked","grain:tool-changed"])
      addEventListener(event,()=>{owner=null;paint();});
    paint();
  }
  $("#g-grade h2").after(row);
}

function histogramBins(pixels){
  const bins=Array.from({length:3},()=>new Uint32Array(256));
  for(let i=0;i<pixels.length;i+=4){if(!pixels[i+3])continue;for(let c=0;c<3;c++)bins[c][pixels[i+c]]++;}
  return bins;
}

function scheduleHistogram(){
  if(!extraToolsReady)return;
  clearTimeout(histogramTimer);histogramTimer=setTimeout(paintHistogram,120);
}

function paintHistogram(){
  if(exportBusy)return;
  const histogram=$("#histogram"),ctx=histogram.getContext("2d"),overlay=$("#clip-overlay");
  ctx.clearRect(0,0,histogram.width,histogram.height);
  if(!current){overlay.width=overlay.height=1;return;}
  const preview=$("#preview");
  if(!preview.width || !preview.height)return;
  const scale=Math.min(1,512/Math.max(preview.width,preview.height));
  histogramSample.width=Math.max(1,Math.round(preview.width*scale));histogramSample.height=Math.max(1,Math.round(preview.height*scale));
  const sample=histogramSample.getContext("2d",{willReadFrequently:true});sample.drawImage(preview,0,0,histogramSample.width,histogramSample.height);
  const pixels=sample.getImageData(0,0,histogramSample.width,histogramSample.height),bins=histogramBins(pixels.data);
  const max=Math.max(1,...bins.flatMap(b=>Array.from(b)));
  for(let channel=0;channel<3;channel++){
    ctx.beginPath();ctx.moveTo(0,90);
    for(let i=0;i<256;i++)ctx.lineTo(i,90-85*Math.sqrt(bins[channel][i]/max));
    ctx.lineTo(255,90);ctx.closePath();ctx.fillStyle=["#e4687670","#98bb6c70","#7e9cd870"][channel];ctx.fill();
  }
  const shadow=$("#clip-shadows").checked, highlight=$("#clip-highlights").checked;
  overlay.width=histogramSample.width;overlay.height=histogramSample.height;
  for(let i=0;i<pixels.data.length;i+=4){
    const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2];
    const dark=shadow && Math.max(r,g,b)<=1, light=highlight && Math.max(r,g,b)>=254;
    pixels.data[i]=dark?60:255;pixels.data[i+1]=dark?100:40;pixels.data[i+2]=dark?255:50;pixels.data[i+3]=dark||light?150:0;
  }
  overlay.getContext("2d").putImageData(pixels,0,0);
}
