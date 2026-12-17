"use strict";

// JPEG and PNG are already compressed. Store each encoded Blob directly in
// the archive; only small headers and the current CRC chunk need an array.
const zipCRC = Uint32Array.from({length:256},(_,value) => {
  for (let bit=0; bit<8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

async function catalogZip(files, check = () => {}){
  const bodies = [], directory = [], encoder = new TextEncoder();
  let offset = 0, centralBytes = 0;
  if (!files.length || files.length >= 65535) throw new Error("Select between 1 and 65,534 photos for one archive.");
  for (let index=0; index<files.length; index++){
    check();
    const {blob,filename} = files[index];
    const safe = filename.replace(/[\\/:*?"<>|\u0000-\u001f]/g,"_").slice(0,180);
    const name = encoder.encode(String(index+1).padStart(String(files.length).length,"0") + "-" + safe);
    const entrySize = 30+name.length+blob.size;
    if (offset + entrySize + centralBytes + 46+name.length + 22 >= 0xffffffff)
      throw new Error("This ZIP would exceed 4 GiB. Filter the library to export smaller groups.");
    let crc = 0xffffffff;
    const reader = blob.stream().getReader();
    try {
      for (;;){
        check();
        const {value,done} = await reader.read();
        if (done) break;
        for (const byte of value) crc = (crc >>> 8) ^ zipCRC[(crc ^ byte) & 255];
      }
    } finally { reader.releaseLock(); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const header = new Uint8Array(30), local = new DataView(header.buffer);
    local.setUint32(0,0x04034b50,true); local.setUint16(4,20,true);
    local.setUint16(6,0x800,true); local.setUint16(12,33,true); // UTF-8, 1980-01-01
    local.setUint32(14,crc,true); local.setUint32(18,blob.size,true);
    local.setUint32(22,blob.size,true); local.setUint16(26,name.length,true);
    const record = new Uint8Array(46), central = new DataView(record.buffer);
    central.setUint32(0,0x02014b50,true); central.setUint16(4,20,true);
    record.set(header.subarray(4,28),6);
    central.setUint32(42,offset,true);
    bodies.push(header,name,blob); directory.push(record,name);
    offset += entrySize; centralBytes += record.length+name.length;
  }
  check();
  const end = new Uint8Array(22), view = new DataView(end.buffer);
  view.setUint32(0,0x06054b50,true); view.setUint16(8,files.length,true);
  view.setUint16(10,files.length,true); view.setUint32(12,centralBytes,true); view.setUint32(16,offset,true);
  return new Blob([...bodies,...directory,end],{type:"application/zip"});
}

async function sheetThumbnail(blob,edge=1000){
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1,edge/Math.max(bitmap.width,bitmap.height));
    if (scale === 1) return blob;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1,Math.round(bitmap.width*scale)); canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const ctx = canvas.getContext("2d");
    try {
      ctx.imageSmoothingQuality = "high"; ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      return await encodeExportCanvas(canvas,"image/jpeg");
    } finally { canvas.width = canvas.height = 1; }
  } finally { bitmap.close(); }
}

// This fixed viewer is included in the downloaded file. Its hash permits just this
// script under the file's content security policy. Captions stay in text nodes.
const galleryViewer = `(() => {
  const pictures = [...document.querySelectorAll("main figure")];
  const viewer = document.querySelector("dialog");
  if (!viewer || typeof viewer.showModal !== "function") return;
  const display = viewer.querySelector("img"), caption = viewer.querySelector("figcaption");
  const count = viewer.querySelector("output");
  let selected = 0, opener;
  function show(i) {
    selected = (i + pictures.length) % pictures.length;
    const figure = pictures[selected], image = figure.querySelector("img");
    display.src = image.src; display.alt = image.alt;
    caption.textContent = figure.querySelector("figcaption").textContent;
    count.textContent = (selected + 1) + " / " + pictures.length;
  }
  pictures.forEach((figure, i) => figure.querySelector(".enlarge").addEventListener("click", event => {
    event.preventDefault(); opener = event.currentTarget;
    show(i); viewer.showModal(); viewer.querySelector("[data-close]").focus();
  }));
  viewer.querySelector("[data-close]").addEventListener("click", () => viewer.close());
  viewer.querySelector("[data-prev]").addEventListener("click", () => show(selected - 1));
  viewer.querySelector("[data-next]").addEventListener("click", () => show(selected + 1));
  viewer.addEventListener("keydown", event => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault(); show(selected + (event.key === "ArrowRight" ? 1 : -1));
  });
  viewer.addEventListener("close", () => { display.removeAttribute("src"); opener?.focus(); });
})();`;

const galleryStyle = `
*{box-sizing:border-box}html{color-scheme:dark}body{margin:0;background:#191a19;color:#f3efe8;font:1rem/1.5 system-ui,sans-serif}
header,main{width:min(91vw,86rem);margin:auto}header{display:flex;align-items:baseline;justify-content:space-between;gap:1.2rem;padding:clamp(1.75rem,6vw,5rem) 0 1rem;border-bottom:1px solid #474840}
h1{margin:0;font:500 clamp(2rem,6vw,4.75rem)/1.06 Georgia,serif;letter-spacing:-.045em;overflow-wrap:anywhere}header span{color:#c7c5b8;white-space:nowrap;font-size:.88rem}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:1.6rem 1.1rem;padding:1.4rem 0 3rem}
figure{margin:0;min-width:0}figure img{display:block;width:100%;height:100%;object-fit:contain}.enlarge{display:block;aspect-ratio:4/3;background:#22231f;border-radius:5px;overflow:hidden}
figcaption{font-size:.9rem;color:#d4d1c5;overflow-wrap:anywhere;margin:.45rem 0 0}a{color:#edab72}a:focus-visible,button:focus-visible{outline:2px solid #edab72;outline-offset:3px}
.back{display:none}main figure:target{position:fixed;inset:0;z-index:1;overflow:auto;display:grid;align-content:center;padding:1rem 4vw;background:#191a19}
main figure:target .enlarge{aspect-ratio:auto;height:74vh}main figure:target .back{display:block;width:fit-content;margin-top:.6rem}
dialog{width:100vw;max-width:none;height:100dvh;max-height:none;margin:auto;border:0;padding:clamp(.7rem,2.5vw,2rem);color:#f3efe8;background:#191a19}
dialog[open]{display:grid;grid-template-rows:auto minmax(0,1fr);gap:.75rem}dialog::backdrop{background:#191a19}dialog nav{display:flex;align-items:center;gap:.5rem}
dialog button{min-height:2.5rem;padding:.4rem .8rem;border:1px solid #4b4c44;border-radius:5px;background:#252622;color:#f3efe8;font:inherit;cursor:pointer}
dialog output{color:#c7c5b8;margin-right:auto;font-variant-numeric:tabular-nums}dialog figure{display:grid;grid-template-rows:minmax(0,1fr) auto;min-height:0;text-align:center}dialog img{object-fit:contain}
@media(max-width:500px){header{flex-wrap:wrap;gap:.45rem}main{gap:1rem;padding-top:1rem}dialog button{font-size:.85rem}}
@media print{body{background:#fff;color:#222}header,main{width:100%}.enlarge{background:white}figcaption,header span{color:#333}main{grid-template-columns:repeat(2,minmax(0,1fr))}figure{break-inside:avoid}dialog[open]{display:none}}
`;

async function galleryFile(photos,title,check=()=>{}){
  const escape = text => String(text).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const digest = typeof crypto !== "undefined" && crypto.subtle ?
    await crypto.subtle.digest("SHA-256",new TextEncoder().encode(galleryViewer)) : null;
  const scriptPolicy = digest ? " script-src 'sha256-"+btoa(String.fromCharCode(...new Uint8Array(digest)))+"';" : "";
  const pieces = ['<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\';',scriptPolicy,' base-uri \'none\'; form-action \'none\'">',
    '<title>',escape(title),'</title><style>',galleryStyle,'</style></head><body><header><h1 id="gallery">',escape(title),'</h1><span>',
    String(photos.length),photos.length===1?' photo':' photos','</span></header><main aria-label="Photo gallery">'];
  let estimate=0;
  for(const [i,{blob,caption}] of photos.entries()){
    check();
    if(blob.type!=="image/jpeg") throw new Error("Gallery output requires rendered JPEG photos.");
    estimate+=4*Math.ceil(blob.size/3)+4*String(caption).length+1024;
    if(estimate>128*1024*1024) throw new Error("This gallery exceeds 128 MiB. Export a smaller filtered group.");
    const bytes=new Uint8Array(await blob.arrayBuffer());check();
    const chars=[];
    for(let n=0;n<bytes.length;n+=16384) chars.push(String.fromCharCode(...bytes.subarray(n,n+16384)));
    const id="photo-"+(i+1),description=escape(caption || "Photo "+(i+1));
    pieces.push('<figure id="',id,'"><a class="enlarge" href="#',id,'" aria-label="Enlarge ',description,'"><img loading="lazy" alt="',description,
      '" src="data:image/jpeg;base64,',btoa(chars.join("")),'"></a><figcaption>',escape(caption),
      '</figcaption><a class="back" href="#gallery">Return to gallery</a></figure>');
  }
  pieces.push("</main>");
  if(digest){
    const hidden = photos.length<2 ? " hidden" : "";
    pieces.push('<dialog aria-label="Photo viewer"><nav aria-label="Photo navigation"><output aria-live="polite"></output>',
      '<button data-prev',hidden,'>Previous</button><button data-next',hidden,'>Next</button><button data-close>Close</button></nav>',
      '<figure><img alt=""><figcaption></figcaption></figure></dialog><script>',galleryViewer,'</script>');
  }
  pieces.push("</body></html>");return new Blob(pieces,{type:"text/html;charset=utf-8"});
}

function printBook(figures,title,perPage){
  const book=document.createElement("div"),cover=document.createElement("section"),heading=document.createElement("h1");
  book.className="print-book";cover.className="book-page book-cover";heading.textContent=title;cover.append(heading);book.append(cover);
  if(figures.length)cover.append(figures[0].querySelector("img").cloneNode(true));
  let page;
  for(const [i,figure] of figures.entries()){
    if(i%perPage===0){page=document.createElement("section");page.className="book-page book-"+perPage;book.append(page);}
    const clone=document.createElement("figure"),caption=document.createElement("figcaption");
    caption.textContent=figure.querySelector("input").value;
    clone.append(figure.querySelector("img").cloneNode(true),caption);page.append(clone);
  }
  return book;
}

function initPresentation(){
  const controls = $("#library-output-actions");
  controls.innerHTML = '<button type="button" data-mode="batch">Batch export</button><button type="button" data-mode="slide">Slideshow</button><button type="button" data-mode="sheet">Contact sheet</button><button type="button" data-mode="gallery">Web gallery</button><button type="button" data-mode="book">Photo book</button>';
  const dialog = document.createElement("dialog");
  dialog.id = "presentation-dialog";
  dialog.setAttribute("aria-labelledby","presentation-title");
  dialog.innerHTML = `
    <header class="project-heading"><h2 id="presentation-title"></h2><button type="button" class="project-close" data-close aria-label="Close project">×</button></header>
    <p id="presentation-status" role="status"></p>
    <div class="tool-actions" data-slide role="group" aria-label="Slideshow playback">
      <button type="button" data-prev>Previous</button><button type="button" class="project-primary" data-play>Play</button><button type="button" data-next>Next</button>
      <label>Interval <select data-delay><option value="3">3 s</option><option value="5" selected>5 s</option><option value="10">10 s</option></select></label>
    </div>
    <div class="tool-actions" data-sheet role="group" aria-label="Contact sheet layout">
      <label>Columns <select data-columns><option>2</option><option selected>3</option><option>4</option></select></label>
      <label><input type="checkbox" data-names checked> Filenames</label>
      <button type="button" class="project-primary" data-print disabled>Print or save PDF</button>
    </div>
    <div class="tool-actions" data-publication role="group" aria-label="Publication settings">
      <label>Title <input type="text" data-title maxlength="160"></label>
      <label data-book>Page layout <select data-per-page><option value="1">One photo</option><option value="2">Two photos</option></select></label>
      <button type="button" class="project-primary" data-book-print>Print book or save PDF</button>
      <button type="button" class="project-primary" data-gallery-save>Save HTML gallery</button>
    </div>
    <button type="button" class="project-primary" data-save hidden>Save ZIP</button>
    <div id="presentation-content"></div>`;
  const printRoot = document.createElement("div"); printRoot.id = "grain-print";
  document.body.append(dialog,printRoot);
  const find = selector => dialog.querySelector(selector);
  const content = find("#presentation-content"), message = find("#presentation-status");
  const close = find("[data-close]"), print = find("[data-print]"), save = find("[data-save]");
  const previous = find("[data-prev]"), next = find("[data-next]"), play = find("[data-play]");
  const gallerySave = find("[data-gallery-save]"), bookPrint = find("[data-book-print]"), title = find("[data-title]");
  const delay = find("[data-delay]"), columns = find("[data-columns]"), filenames = find("[data-names]");
  let session = null;

  function owns(s){ return s === session && s.account === db && s.generation === libraryGeneration; }
  function check(s){ if (!owns(s) || s.closed) throw new DOMException("Output cancelled","AbortError"); }
  function stopTimer(s){
    clearTimeout(s.timer); s.timer = null; s.playing = false; play.textContent = "Play";
  }
  function releaseImages(s){
    for (const url of s.urls) URL.revokeObjectURL(url);
    s.urls.clear();
  }
  function imageFor(s,blob,name){
    const img = document.createElement("img"), url = URL.createObjectURL(blob);
    img.src = url; img.alt = name; s.urls.add(url);
    return img;
  }
  async function restore(s){
    if (!owns(s) || !s.start || !images.some(p => p.id === s.start.id)) return;
    try {
      if (s.start.id !== current?.id) await loadImage(s.start);
      if (owns(s) && current?.id === s.start.id){
        Object.assign(grainViewport,s.view);
        drawPreview();
      }
    }
    catch(error){ if (owns(s)) status("Could not reopen the starting photo: " + error.message,"err"); }
  }
  async function end(s){
    if (s !== session) return;
    if (s.closing) return;
    s.closing = s.closed = true; stopTimer(s);
    close.disabled = true; content.replaceChildren(); printRoot.replaceChildren(); releaseImages(s); s.zip = null; s.files = [];
    message.textContent = "Closing…";
    try { await s.work; } catch (_) { /* A cancelled render has no output. */ }
    if (s === session){
      await restore(s);
      if (s === session){ session = null; dialog.close(); }
    }
  }
  function fail(s,error){
    if (!owns(s) || s.closed) return;
    stopTimer(s); message.textContent = "Could not prepare this output. " + error.message;
  }
  async function edited(s,entry,options){
    check(s);
    if (current?.id !== entry.id) await loadImage(entry);
    check(s);
    if (current?.id !== entry.id) throw new Error("The selected photo changed.");
    const result = await exportPhoto({returnFile:true,...options});
    check(s);
    if (!result?.blob || current?.id !== entry.id) throw new Error("The edited photo is unavailable.");
    return result;
  }
  function scheduleSlide(s){
    clearTimeout(s.timer);
    if (s.playing && !s.closed && !s.work){
      s.timer = setTimeout(() => {
        if (s.index+1 >= s.photos.length){ stopTimer(s); return; }
        showSlide(s,s.index+1);
      },Number(delay.value)*1000);
    }
  }
  function showSlide(s,index){
    if (!owns(s) || s.closed || s.work || index<0 || index>=s.photos.length) return;
    clearTimeout(s.timer);
    previous.disabled = next.disabled = true;
    const entry = s.photos[index];
    message.textContent = "Rendering " + entry.name + "…";
    s.work = (async () => {
      const {blob} = await edited(s,entry,{resolution:"working",format:"image/jpeg"});
      const old = [...s.urls], image = imageFor(s,blob,entry.name);
      await image.decode(); check(s);
      content.replaceChildren(image);
      for (const url of old){ URL.revokeObjectURL(url); s.urls.delete(url); }
      s.index = index;
      message.textContent = (index+1) + " / " + s.photos.length + " · " + entry.name;
    })().catch(error => fail(s,error)).finally(() => {
      s.work = null;
      if (!owns(s) || s.closed) return;
      previous.disabled = s.index <= 0; next.disabled = s.index+1 >= s.photos.length;
      scheduleSlide(s);
    });
  }
  function layout(){
    content.style.setProperty("--grain-columns",columns.value);
    content.classList.toggle("no-captions",!filenames.checked);
  }
  async function prepare(s){
    const files = [];
    const options = s.mode === "batch" ? {resolution:$("#export-resolution").value,format:$("#export-format").value,outputSettings:true} :
      {resolution:"working",format:"image/jpeg"};
    for (let i=0; i<s.photos.length; i++){
      const entry = s.photos[i];
      message.textContent = "Rendering " + (i+1) + " / " + s.photos.length + " · " + entry.name;
      const result = await edited(s,entry,options);
      if (s.mode === "batch"){ files.push(result); continue; }
      const small = await sheetThumbnail(result.blob,s.mode==="sheet"?1000:1600); check(s);
      const figure = document.createElement("figure"), caption = document.createElement("figcaption");
      const image = imageFor(s,small,entry.name);
      if(s.mode==="book" || s.mode==="gallery"){
        const input=document.createElement("input");input.type="text";input.value=entry.name;input.maxLength=500;
        input.setAttribute("aria-label","Caption for "+entry.name);caption.append(input);
        if(s.mode==="gallery")s.files.push(small);
      } else caption.textContent = entry.name;
      await image.decode(); check(s); figure.append(image,caption); content.append(figure);
    }
    if (s.mode === "batch"){
      message.textContent = "Packing " + files.length + " edited photos…";
      s.zip = await catalogZip(files,() => check(s)); check(s); save.hidden = false;
    } else if(s.mode==="sheet") print.disabled = false;
    else if(s.mode==="gallery") gallerySave.disabled=false;
    else bookPrint.disabled=false;
    await restore(s); check(s);
    message.textContent = s.photos.length + (s.photos.length === 1 ? " edited photo" : " edited photos");
  }
  function start(mode){
    if (session || !db || imageLoading || exportBusy) return;
    const photos = catalogPhotos(images);
    if (!photos.length){ status("No photos match the library filters.","err"); return; }
    const view = {zoom:grainViewport.zoom,panX:grainViewport.panX,panY:grainViewport.panY};
    const s = {account:db,generation:libraryGeneration,start:current,view,photos,mode,index:-1,urls:new Set(),files:[],work:null,closed:false};
    session = s;
    find("#presentation-title").textContent = {slide:"Slideshow",sheet:"Contact sheet",batch:"Batch export",gallery:"Web gallery",book:"Photo book"}[mode];
    find("[data-slide]").hidden = mode !== "slide"; find("[data-sheet]").hidden = mode !== "sheet";
    find("[data-publication]").hidden = !["book","gallery"].includes(mode);find("[data-book]").hidden=mode!=="book";
    gallerySave.hidden=mode!=="gallery";bookPrint.hidden=mode!=="book";gallerySave.disabled=bookPrint.disabled=true;
    title.value=mode==="book"?"Photo book":"Photo gallery";
    save.hidden = true; print.disabled = true; close.disabled = false;
    play.textContent = "Play"; play.disabled = photos.length < 2;
    content.className = mode; content.replaceChildren(); layout(); dialog.showModal();
    if (mode === "slide"){ showSlide(s,0); return; }
    s.work = prepare(s).catch(async error => { fail(s,error); if (!s.closed) await restore(s); }).finally(() => { s.work = null; });
  }
  controls.addEventListener("click",event => {
    const mode = event.target.dataset.mode;
    if (mode === "batch") openBatchExportDialog(() => start(mode));
    else if (mode) start(mode);
  });
  close.addEventListener("click",() => { if (session) end(session); });
  dialog.addEventListener("cancel",event => { event.preventDefault(); if (session) end(session); });
  previous.addEventListener("click",() => { if (session) showSlide(session,session.index-1); });
  next.addEventListener("click",() => { if (session) showSlide(session,session.index+1); });
  play.addEventListener("click",() => {
    const s = session;
    if (!s || s.closed) return;
    if (s.playing){ stopTimer(s); return; }
    s.playing = true; play.textContent = "Pause";
    if (s.index === s.photos.length-1) showSlide(s,0);
    else scheduleSlide(s);
  });
  dialog.addEventListener("keydown",event => {
    event.stopPropagation();
    if (session?.mode !== "slide" || event.target.matches("input,select")) return;
    if (event.key === "ArrowLeft"){ event.preventDefault(); previous.click(); }
    if (event.key === "ArrowRight"){ event.preventDefault(); next.click(); }
  });
  dialog.addEventListener("keyup",event => event.stopPropagation());
  delay.addEventListener("change",() => { if (session) scheduleSlide(session); });
  columns.addEventListener("change",layout); filenames.addEventListener("change",layout);
  print.addEventListener("click",() => {
    if (!session || !owns(session) || session.closed || print.disabled) return;
    const copy = content.cloneNode(true); copy.removeAttribute("id"); copy.classList.add("print-grid");
    printRoot.replaceChildren(copy); document.body.classList.add("grain-printing"); window.print();
  });
  bookPrint.addEventListener("click",()=>{
    if(!session || session.closed || !owns(session) || bookPrint.disabled)return;
    const book=printBook([...content.children],title.value.trim() || "Photo book",Number(find("[data-per-page]").value));
    printRoot.replaceChildren(book);document.body.classList.add("grain-printing");window.print();
  });
  gallerySave.addEventListener("click",()=>{
    const s=session;
    if(!s || !owns(s) || s.closed || s.work || gallerySave.disabled)return;
    gallerySave.disabled=true;message.textContent="Packing the gallery…";
    const photos=s.files.map((blob,i)=>({blob,caption:content.children[i].querySelector("input").value}));
    s.work=galleryFile(photos,title.value.trim() || "Photo gallery",()=>check(s)).then(blob=>{
      check(s);downloadLocalBlob(blob,"grain-gallery.html");message.textContent="Saved a self-contained gallery with "+photos.length+" photos.";
    }).catch(error=>fail(s,error)).finally(()=>{s.work=null;if(owns(s) && !s.closed)gallerySave.disabled=false;});
  });
  addEventListener("afterprint",() => { document.body.classList.remove("grain-printing"); printRoot.replaceChildren(); });
  save.addEventListener("click",() => {
    if (session && owns(session) && !session.closed && session.zip)
      downloadLocalBlob(session.zip,"grain-photos.zip");
  });
  addEventListener("grain:library-locked",() => {
    const s = session; if (!s) return;
    s.closed = true; stopTimer(s); session = null; s.zip = null; s.files = [];
    content.replaceChildren(); printRoot.replaceChildren(); releaseImages(s);
    message.textContent = ""; document.body.classList.remove("grain-printing");
    if (dialog.open) dialog.close();
  });
}
