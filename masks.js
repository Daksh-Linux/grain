"use strict";

const maskNames = {brush:"Brush",linear:"Linear gradient", radial:"Radial gradient", luminance:"Luminance range", hue:"Hue range",
  person:"People",region:"Connected color", "sky-color":"Sky color estimate"};
let selectedMask = 0;
let maskPhotoId = null;

// Display percentages while storing normalized coordinates in the edit record.
const maskFields = [
  {key:"x",label:"Horizontal (%)",min:0,max:100,scale:100,shapes:["linear","radial"]},
  {key:"y",label:"Vertical (%)",min:0,max:100,scale:100,shapes:["linear","radial"]},
  {key:"angle",label:"Direction (°)",min:-180,max:180,scale:1,shapes:["linear"]},
  {key:"width",label:"Radius / range (%)",min:1,max:100,scale:100,shapes:["linear","radial","luminance","hue"]},
  {key:"height",label:"Vertical radius (%)",min:1,max:100,scale:100,shapes:["radial"]},
  {key:"center",label:"Range center (%)",min:0,max:100,scale:100,shapes:["luminance","hue"]},
  {key:"feather",label:"Feather (%)",min:1,max:100,scale:100,shapes:["linear","radial","luminance","hue"]},
  {key:"exposure",label:"Exposure (EV)",min:-4,max:4,step:.05,scale:1},
  {key:"saturation",label:"Saturation (%)",min:-100,max:100,scale:100}
];

function maskEditable(){
  return !!(current && db && !imageLoading && !exportBusy);
}

function paintMaskMap(){
  const mask = edits.masks[selectedMask], map = $("#mask-map");
  if (!map || map.hidden || !$("#mask-placement").open || $("#g-masks").hidden || !mask || !current || !cv.width || exportBusy) return;
  const scale = Math.min(1,250/cv.width,160/cv.height);
  map.width = Math.max(1,Math.round(scale*cv.width));
  map.height = Math.max(1,Math.round(scale*cv.height));
  const ctx = map.getContext("2d"), x = mask.x*map.width, y = mask.y*map.height;
  ctx.drawImage(cv,0,0,map.width,map.height);
  if (isRasterMaskShape(mask.shape)){ paintSelectionOverlay(ctx,mask); return; }
  ctx.beginPath();
  if (mask.shape === "radial"){
    ctx.ellipse(x,y,mask.width*map.width,mask.height*map.height,0,0,2*Math.PI);
  } else {
    const angle = mask.angle*Math.PI/180, dx = -Math.sin(angle)*map.width*2, dy = Math.cos(angle)*map.width*2;
    ctx.moveTo(x-dx,y-dy); ctx.lineTo(x+dx,y+dy);
  }
  ctx.moveTo(x-6,y); ctx.lineTo(x+6,y); ctx.moveTo(x,y-6); ctx.lineTo(x,y+6);
  ctx.strokeStyle = "#16161d"; ctx.lineWidth = 3; ctx.stroke();
  ctx.strokeStyle = "#edab72"; ctx.lineWidth = 1; ctx.stroke();
}

function syncMaskStack(pending){
  const row=$("#mask-active-row"),list=$("#mask-list");
  row.hidden=!current || !edits.masks.length;
  if(row.hidden){list.replaceChildren();return;}
  const options=edits.masks.map((m,i)=>{
    const name=m.shape==="person" && m.invert?"Background around people":maskNames[m.shape];
    return new Option((i+1)+" · "+name,String(i));
  });
  if(pending){
    const shape=$("#mask-kind").selectedOptions[0].text;
    const option=new Option("New · "+shape,"");option.disabled=true;options.unshift(option);
  }
  if(list.length!==options.length || options.some((option,i)=>option.text!==list.options[i].text || option.value!==list.options[i].value))
    list.replaceChildren(...options);
  list.value=pending?"":String(selectedMask);
  list.disabled=!maskEditable();
  $("#mask-count").textContent=edits.masks.length+" / 8";
}

function syncMaskPanel(){
  const list = $("#mask-list");
  if (!list) return;
  if (maskPhotoId !== current?.id){ selectedMask = 0; maskPhotoId = current?.id; }
  selectedMask = Math.max(0,Math.min(selectedMask,edits.masks.length-1));
  const enabled = maskEditable();
  $("#repair-copy").disabled = !enabled;
  $("#mask-add").disabled = !enabled || edits.masks.length >= 8 || !!peopleSelection;
  $("#mask-kind").disabled = !enabled;
  if(maskDrawingUI)maskDrawingUI.configure();
  const mask=edits.masks[selectedMask];
  if (!mask || !current) return;
  list.disabled = $("#mask-remove").disabled = $("#mask-invert").disabled = !enabled;
  $("#mask-invert").checked = mask.invert;
  $("#mask-map").hidden = !["linear","radial"].includes(mask.shape) && !isRasterMaskShape(mask.shape);
  $("#mask-placement").hidden=mask.shape==="brush";
  $("#mask-placement-title").textContent=["hue","luminance"].includes(mask.shape)?"Range settings":
    isRasterMaskShape(mask.shape)?"Selection preview":"Placement and feather";
  for (const field of maskFields){
    const input = $("#mask-"+field.key);
    const row=input.closest(".mask-field");
    row.hidden = !!field.shapes && !field.shapes.includes(mask.shape);
    input.value = String(Number((mask[field.key]*field.scale).toFixed(2)));
    input.disabled = !enabled;
    if(field.key==="width")row.querySelector("label").textContent=mask.shape==="radial"?"Horizontal radius (%)":
      mask.shape==="linear"?"Gradient width (%)":"Range width (%)";
    if(!field.shapes){
      const slider=$("#mask-"+field.key+"-slider");slider.disabled=!enabled;syncRangeSlider(slider);
    }
  }
  paintMaskMap();
}

function changeMask(changes){
  if (!maskEditable() || !edits.masks[selectedMask]) return;
  commitEditChange(() => Object.assign(edits.masks[selectedMask],changes));
}

function initMaskPanel(){
  $("#repair-copy").addEventListener("click",openPatchRepair);
  const fields = $("#mask-fields");
  for (const field of maskFields){
    const row=document.createElement("div"),label = document.createElement("label"), input = document.createElement("input");
    row.className=field.shapes?"mask-field mask-coordinate":"mask-field mask-value-row";
    input.id = "mask-"+field.key; input.type = "number";
    input.min = field.min; input.max = field.max; input.step = field.step || 1;
    input.setAttribute("aria-label",field.label);label.htmlFor=input.id;label.textContent=field.label;
    input.addEventListener("change",() => {
      const value = input.valueAsNumber;
      if (Number.isFinite(value)) changeMask({[field.key]:Math.max(field.min,Math.min(field.max,value))/field.scale});
      else syncMaskPanel();
    });
    if(field.shapes){
      row.append(label,input);fields.append(row);
    }else{
      const slider=document.createElement("input"),number=document.createElement("span"),unit=document.createElement("span");
      slider.type="range";slider.id=input.id+"-slider";slider.min=input.min;slider.max=input.max;slider.step=input.step;
      const exposure=field.key==="exposure";unit.textContent=exposure?"EV":"%";
      label.htmlFor=slider.id;label.textContent=exposure?"Exposure":"Saturation";
      number.className="mask-number";number.append(input,unit);row.append(label,slider,number);$("#mask-adjustment-fields").append(row);
      bindRangeSlider(slider,{
        getValue:()=>Number(((edits.masks[selectedMask]?.[field.key] || 0)*field.scale).toFixed(2)),
        setValue:(value,frame)=>{
          edits.masks[selectedMask][field.key]=value/field.scale;input.value=String(value);render(frame);queueSave();
        },
        isEnabled:()=>maskEditable() && !$("#mask-controls").hidden && !$("#g-masks").hidden,
        identity:()=>edits.masks[selectedMask],neutral:0,formatValue:value=>value+(exposure?" EV":"%"),
        beginGesture:beginEditGesture,endGesture:endEditGesture
      });
    }
  }
  $("#mask-placement").addEventListener("toggle",paintMaskMap);
  $("#mask-add").addEventListener("click",() => {
    if (!maskEditable() || edits.masks.length >= 8) return;
    const kind = $("#mask-kind").value;
    if (kind === "person" || kind === "person-background"){ addPeopleMask(kind === "person-background"); return; }
    if (kind === "region" || kind === "sky-color"){ maskDrawingUI.armNew();$("#mask-photo-surface").focus({preventScroll:true});return; }
    maskDrawingUI.adoptNew();
    selectedMask = edits.masks.length;
    commitEditChange(() => edits.masks.push({shape:$("#mask-kind").value}));
  });
  $("#mask-region-options").addEventListener("click",()=>{if(maskEditable() && edits.masks.length<8)openRegionSelection($("#mask-kind").value);});
  $("#mask-remove").addEventListener("click",() => {
    if (maskEditable()) commitEditChange(() => {
      edits.masks.splice(selectedMask,1);selectedMask=Math.max(0,Math.min(selectedMask,edits.masks.length-1));
      const next=edits.masks[selectedMask];
      if(next)$("#mask-kind").value=next.shape==="person" && next.invert?"person-background":next.shape;
      maskDrawingUI.adoptNew();
    });
  });
  $("#mask-list").addEventListener("change",event => { selectedMask = Number(event.target.value);maskDrawingUI.selectExisting();syncMaskPanel(); });
  $("#mask-invert").addEventListener("change",event => {
    if(edits.masks[selectedMask]?.shape==="person")$("#mask-kind").value=event.target.checked?"person-background":"person";
    changeMask({invert:event.target.checked});
  });
  $("#mask-map").addEventListener("click",event => {
    if (isRasterMaskShape(edits.masks[selectedMask]?.shape)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width && rect.height) changeMask({x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height});
  });
  addEventListener("grain:edits-changed",syncMaskPanel);
  addEventListener("grain:tool-changed",event => { if (event.detail === "masks") syncMaskPanel(); });
  initMaskDrawing();
  syncMaskPanel();
}
