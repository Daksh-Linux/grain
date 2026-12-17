"use strict";

function initEditingWorkspace(){
  const icons={
    aperture:"m16 2.7 11.5 6.6v13.4L16 29.3 4.5 22.7V9.3Zm0 0 7.65 13.25M27.5 9.3l-7.65 13.25M27.5 22.7H12.2M16 29.3 8.35 16.05M4.5 22.7l7.65-13.25M4.5 9.3h15.3",
    edit:"M4 7h6m5 0h5M4 17h9m4 0h3M10 4v6m6 4v6",crop:"M7 3v14h14M3 7h14v14",
    masks:"M19.4 16.9a8.8 8.8 0 0 1-13.9 1.3M3.6 15a9 9 0 0 1 .1-6M6 5.3a9 9 0 0 1 5.1-2.2M14.8 3.5a9 9 0 0 1 5.1 3.8M21 11a9 9 0 0 1-.3 3M8.3 12a3.7 3.7 0 1 0 7.4 0 3.7 3.7 0 0 0-7.4 0Z",
    retouch:"m8 13 8-9a2.2 2.2 0 0 1 3.3 3l-9 8M9 14c-2-2-5-.5-5 2 0 1.7-1 2.7-2 3 4.5 1.4 8.7-.4 8-3.1",
    looks:"m3 8 9-5 9 5-9 5-9-5Zm0 4.6 9 5 9-5M3 17l9 5 9-5",
    organize:"M3 5h8l2.5 3H21v11H3V5Zm4 9h7",library:"M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z",
    import:"M12 4v11m-4-4 4 4 4-4M4 15v5h16v-5",export:"M12 16V4m-4 4 4-4 4 4M4 14v6h16v-6",
    share:"M6 12 17 6M6 12l11 6M3 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Zm12-7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Zm0 14a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Z",
    signout:"M10 4H4v16h6m1-8h10m-4-4 4 4-4 4",image:"M3 4h18v16H3zM4 17l5-5 4 4 3-3 4 4M14 9h.1",
    undo:"m8 5-5 5 5 5M4 10h10a6 6 0 0 1 6 6v2",redo:"m16 5 5 5-5 5m4-5h-10a6 6 0 0 0-6 6v2",
    focus:"M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",film:"M3 4h18v16H3zM7 4v16m10-16v16M3 9h4m-4 6h4m10-6h4m-4 6h4",
    compare:"M3 5h18v14H3zM12 3v18",reset:"M4 5v5h5m-5 0a8 8 0 1 1 .7 7",
    play:"m8 5 10 7-10 7V5Z",help:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9.8 9a2.5 2.5 0 1 1 4.4 1.7c-.9.9-2.2 1.1-2.2 2.9M12 17h.01"
  };
  for(const el of document.querySelectorAll("[data-icon]")){
    const path=icons[el.dataset.icon];if(!path)continue;
    const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),line=document.createElementNS(ns,"path");
    svg.setAttribute("viewBox",el.dataset.icon==="aperture"?"0 0 32 32":"0 0 24 24");svg.setAttribute("aria-hidden","true");svg.setAttribute("focusable","false");
    line.setAttribute("d",path);svg.append(line);el.prepend(svg);
  }
  const app=$("#app"),rail=$("#tool-rail"),sections=$("#adjust-sections"),scroll=$("#panel-scroll");
  const groups={light:"Light",colour:"Color",curve:"Tone curve",hsl:"Color mixer",grade:"Color grading",detail:"Detail",optics:"Optics"};
  const tools={edit:"Adjustments",crop:"Crop & rotate",masks:"Masks",retouch:"Retouch",looks:"Looks",organize:"Organize"};
  const buttons=new Map();let lastGroup="light",tool="edit",expanded="light";
  for(const [id,label] of Object.entries(groups)){
    const button=document.createElement("button"),panel=$("#g-"+id);
    button.type="button";button.dataset.group=id;button.className="adjust-heading";button.textContent=label;
    button.setAttribute("aria-controls",panel.id);buttons.set(id,button);sections.append(button,panel);
    button.addEventListener("click",()=>{
      const close=tool==="edit" && expanded===id;
      selectTool("edit",id,close);
      const top=button.getBoundingClientRect().top-scroll.getBoundingClientRect().top;
      if(!close && (top<0 || top>scroll.clientHeight*.5))scroll.scrollTop+=top;
    });
  }
  function selectTool(next,group=lastGroup,collapse=false){
    tool=next;lastGroup=group;expanded=collapse?null:group;
    const isEdit=next==="edit",active=isEdit?expanded:next;
    $("#inspector-title").textContent=tools[next];sections.hidden=!isEdit;
    for(const btn of rail.querySelectorAll("button"))btn.setAttribute("aria-pressed",String((btn.dataset.tool || btn.dataset.group)===next));
    for(const [id,btn] of buttons)btn.setAttribute("aria-expanded",String(isEdit && id===active));
    for(const id of [...Object.keys(groups),...Object.keys(tools).filter(k=>k!=="edit")]){
      const panel=$("#g-"+id);panel.hidden=id!==active;panel.classList.toggle("active",id===active);
    }
    if(active==="curve")paintCurve();
    dispatchEvent(new CustomEvent("grain:tool-changed",{detail:active || "edit"}));
  }
  for(const btn of rail.querySelectorAll("button")){
    btn.addEventListener("click",()=>{selectTool(btn.dataset.tool || btn.dataset.group);scroll.scrollTop=0;});
  }
  $("#histogram-disclosure").open=matchMedia("(min-width:821px) and (min-height:680px)").matches;
  for(const [id,btn] of buttons)btn.setAttribute("aria-expanded",String(id==="light"));
  const focus=$("#focus-view"),film=$("#toggle-film");
  if(matchMedia("(max-width:820px)").matches){
    $("#strip").hidden=true;film.setAttribute("aria-expanded","false");
  }
  function focusView(on){
    app.classList.toggle("focus-view",on);focus.setAttribute("aria-pressed",String(on));
    const label=on?"Exit focus view":"Enter focus view";focus.title=label;focus.setAttribute("aria-label",label);
  }
  focus.addEventListener("click",()=>focusView(!app.classList.contains("focus-view")));
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape" && app.classList.contains("focus-view") && !document.querySelector("dialog[open]")){
      focusView(false);focus.focus();
    }
  });
  film.addEventListener("click",()=>{
    const strip=$("#strip");strip.hidden=!strip.hidden;film.setAttribute("aria-expanded",String(!strip.hidden));
  });
  $("#film-browse").addEventListener("click",()=>$("#btn-library").click());
  $("#inspector-help").addEventListener("click",()=>$("#workspace-help").showModal());
  const add=$("#btn-add"),sample=$("#empty-sample"),welcomeImport=$("#empty-import");let importing=false;
  function syncImport(){welcomeImport.disabled=add.disabled || importing;sample.disabled=welcomeImport.disabled;}
  new MutationObserver(syncImport).observe(add,{attributes:true,attributeFilter:["disabled"]});syncImport();
  welcomeImport.addEventListener("click",()=>add.click());
  sample.addEventListener("click",async()=>{
    const account=db,generation=libraryGeneration;if(!account || sample.disabled)return;
    importing=true;syncImport();
    try{
      const response=await fetch("/sample-landscape.jpg");if(!response.ok)throw new Error("Sample photo unavailable");
      const blob=await response.blob();requireCurrentLibrary(account,generation);
      await importFiles([new File([blob],"Oconaluftee Valley.jpg",{type:"image/jpeg"})]);
    }catch(error){if(account===db && generation===libraryGeneration)status(error.message,"err");}
    finally{importing=false;syncImport();}
  });
  function refreshPhoto(){
    app.classList.toggle("empty-workspace",!current);
    $("#empty").hidden=!!current;
    $("#frame-meta").textContent=current?cv.width+" × "+cv.height:"";
    $("#frame-meta").title=current?"Working image dimensions":"";
    if(!current)focusView(false);
  }
  addEventListener("grain:image-loaded",refreshPhoto);addEventListener("grain:library-locked",refreshPhoto);
}
