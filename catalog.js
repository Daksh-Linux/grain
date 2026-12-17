"use strict";

const catalogFilter = {query:"", album:"", min:0, flag:"all", label:"", sort:"added"};
let catalogOwner = null;

function initLibraryWorkspace(){
  const library = $("#library-panel"), toggle = $("#btn-library");
  const tabs = [...library.querySelectorAll("[role=tab]")];
  const body = library.querySelector(".library-body");
  const statusLine = $("#library-status");
  function selectTab(tab, focus){
    for (const item of tabs){
      const selected = item === tab;
      item.tabIndex = selected ? 0 : -1;
      item.setAttribute("aria-selected",String(selected));
      document.getElementById(item.getAttribute("aria-controls")).hidden = !selected;
    }
    body.scrollTop = 0;
    if (focus) tab.focus();
    refreshCatalogGrid(catalogPhotos(images));
  }
  for (const [index,tab] of tabs.entries()){
    tab.addEventListener("click",() => selectTab(tab,true));
    tab.addEventListener("keydown",event => {
      const destination = {ArrowRight:(index+1)%tabs.length,ArrowLeft:(index+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1}[event.key];
      if (destination === undefined) return;
      event.preventDefault(); selectTab(tabs[destination],true);
    });
  }
  toggle.setAttribute("aria-haspopup","dialog");
  toggle.addEventListener("click",() => {
    if (library.open) return library.close();
    statusLine.textContent = "";
    library.showModal();
    toggle.setAttribute("aria-expanded","true");
    selectTab(tabs[0],true);
  });
  $("#library-close").addEventListener("click",() => library.close());
  library.addEventListener("close",() => {
    if (library.open) return;
    toggle.setAttribute("aria-expanded","false");
    statusLine.textContent = "";
    releaseCatalogGrid();
  });
  for (const eventName of ["keydown","keyup"])
    library.addEventListener(eventName,event => event.stopPropagation());
  $("#library-export").addEventListener("click",openExportDialog);
  $("#library-share").addEventListener("click",() => $("#btn-share-photo").click());
  $("#library-empty-action").addEventListener("click",() => {
    if (images.length) clearCatalogFilters();
    else {
      library.close();
      $("#btn-add").click();
    }
  });
  new MutationObserver(() => {
    if (library.open) statusLine.textContent = $("#status").textContent;
  }).observe($("#status"),{childList:true,subtree:true,characterData:true});
  // Header controls track image loads, active renders, and account changes.
  const headerExport = $("#btn-export"), headerShare = $("#btn-share-photo");
  function syncActions(){
    $("#library-export").disabled = headerExport.disabled;
    $("#library-share").disabled = headerShare.disabled;
    $("#grid-open").disabled = !db || !gridRows.length || imageLoading || exportBusy;
    $("#library-empty-action").disabled = !images.length && $("#btn-add").disabled;
  }
  const observer = new MutationObserver(syncActions);
  for (const source of [headerExport,headerShare,$("#btn-add")])
    observer.observe(source,{attributes:true,attributeFilter:["disabled"]});
  syncActions();
  addEventListener("grain:library-locked",() => { if (library.open) library.close(); });
}

function catalogPhotos(photos, filter = catalogFilter){
  const words = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const result = photos.filter(photo => {
    const {rating, flag, keywords, albums, label} = cleanCatalog(photo);
    if (rating < filter.min || (filter.flag !== "all" && flag !== filter.flag)) return false;
    if (filter.label && filter.label !== label) return false;
    if (filter.album && !albums.some(album => album.toLowerCase() === filter.album)) return false;
    const fields = {name:photo.name,camera:photo.exif?.camera,lens:photo.exif?.lens,iso:photo.exif?.iso,
      album:albums.join(" "),tag:keywords.join(" "),type:photo.raw?"raw":photo.name.split(".").pop()};
    const searchable = Object.values(fields).join(" ").toLowerCase();
    return words.every(word => {
      const colon = word.indexOf(":");
      if (colon < 1) return searchable.includes(word);
      const key = word.slice(0,colon);
      return Object.hasOwn(fields,key) && String(fields[key] ?? "").toLowerCase().includes(word.slice(colon+1));
    });
  });
  if (filter.sort === "name") result.sort((a,b) => a.name.localeCompare(b.name,undefined,{numeric:true}));
  if (filter.sort === "rating") result.sort((a,b) => (b.rating || 0) - (a.rating || 0));
  return result;
}

function refreshAlbumFilter(){
  const select = $("#catalog-album"), names = new Map();
  for (const photo of images){
    for (const name of photo.albums || []) names.set(name.toLowerCase(),name);
  }
  // Keep the selected album visible even when its final member is removed.
  if (catalogFilter.album && !names.has(catalogFilter.album)) names.set(catalogFilter.album,catalogFilter.album);
  const options = [new Option("All albums","")];
  for (const [key,name] of [...names].sort((a,b) => a[1].localeCompare(b[1]))) options.push(new Option(name,key));
  select.replaceChildren(...options);
  select.value = catalogFilter.album;
}

function readCatalogFilters(){
  catalogFilter.query = $("#catalog-query").value;
  catalogFilter.album = $("#catalog-album").value;
  catalogFilter.min = Number($("#catalog-min").value);
  catalogFilter.flag = $("#catalog-flag").value;
  catalogFilter.label = $("#catalog-label").value;
  catalogFilter.sort = $("#catalog-sort").value;
  stripPage = 0;
  paintStrip();
}

function clearCatalogFilters(){
  $("#catalog-filters").reset();
  $("#catalog-delete-search").disabled = true;
  readCatalogFilters();
}

function syncCatalogEditor(force = false){
  const form = $("#photo-catalog");
  const enabled = !!(db && current && !imageLoading && !exportBusy);
  for (const field of form.elements) field.disabled = !enabled;
  syncVersionControls(enabled);
  if (!force && current === catalogOwner) return;
  catalogOwner = current;
  const details = cleanCatalog(current || {});
  $("#photo-rating").value = String(details.rating);
  $("#photo-flag").value = details.flag;
  $("#photo-label").value = details.label;
  $("#photo-albums").value = details.albums.join(", ");
  $("#photo-keywords").value = details.keywords.join(", ");
}

async function updatePhotoRecord(changes,photo=current){
  const account = db, generation = libraryGeneration;
  let data, failure;
  try {
    await dbAtomic(["photos"], tx => {
      const store = tx.objectStore("photos"), request = store.get(photo.id);
      request.onsuccess = () => {
        if (!request.result) return;
        try { data = changes(request.result); store.put({...request.result,...data}); }
        catch (error){ failure = error; tx.abort(); }
      };
    });
  } catch (error){ throw failure || error; }
  requireCurrentLibrary(account,generation);
  if (!data) throw new Error("This photo is no longer in the library");
  Object.assign(photo,data);
  const row = images.find(entry => entry.id === photo.id);
  if (row) Object.assign(row,data);
  return current === photo;
}

async function saveCatalogDetails(event){
  event.preventDefault();
  if (!db || !current || current !== catalogOwner || imageLoading || exportBusy) return;
  const details = cleanCatalog({rating:Number($("#photo-rating").value), flag:$("#photo-flag").value, label:$("#photo-label").value,
    albums:$("#photo-albums").value.split(","), keywords:$("#photo-keywords").value.split(",")});
  const account = db, photo = current;
  try {
    const stillCurrent = await updatePhotoRecord(() => details);
    paintStrip();
    if (stillCurrent){ syncCatalogEditor(true); status("Photo details saved","ok"); }
  } catch (error){ if (account === db && current === photo) status(error.message,"err"); }
}

function syncVersionControls(enabled){
  const list = $("#version-list"), old = list.value;
  const versions = current?.versions || [];
  list.replaceChildren(...versions.map(v => new Option(v.name,v.id)));
  if (versions.some(v => v.id === old)) list.value = old;
  $("#version-save").disabled = !enabled || versions.length >= 24;
  $("#version-name").disabled = !enabled;
  list.disabled = $("#version-apply").disabled = $("#version-delete").disabled = !enabled || !versions.length;
}

async function writeVersion(remove){
  if (!db || !current || imageLoading || exportBusy) return;
  const account = db, photo = current, list = $("#version-list");
  const id = remove ? list.value : newId(), name = $("#version-name").value.trim();
  if (!remove && !name){ $("#version-name").focus(); return status("Enter a name for this version","err"); }
  if (remove && !confirm("Delete this saved version?")) return;
  const state = freshEdits(edits);
  try {
    const stillCurrent = await updatePhotoRecord(record => {
      const versions = cleanVersions(record.versions);
      if (remove) return {versions:versions.filter(v => v.id !== id)};
      if (versions.length >= 24) throw new Error("This photo already has 24 saved versions");
      return {versions:[...versions,{id,name,state}]};
    });
    if (!stillCurrent) return;
    syncVersionControls(true);
    if (!remove){ list.value = id; $("#version-name").value = ""; }
    status(remove ? "Version deleted" : "Version saved","ok");
  } catch (error){ if (account === db && current === photo) status(error.message,"err"); }
}

function initCatalog(){
  const colors = ["red","yellow","green","blue","purple"];
  for (const id of ["catalog-label","photo-label"]){
    const select = $("#"+id);
    for (const name of colors) select.add(new Option(name,name));
  }
  $("#catalog-filters").addEventListener("submit", event => event.preventDefault());
  $("#catalog-filters").addEventListener("input",readCatalogFilters);
  $("#catalog-clear").addEventListener("click",clearCatalogFilters);
  $("#photo-catalog").addEventListener("submit",saveCatalogDetails);
  $("#version-save").addEventListener("click",() => writeVersion(false));
  $("#version-delete").addEventListener("click",() => writeVersion(true));
  $("#version-apply").addEventListener("click",() => {
    if (!current || imageLoading || exportBusy) return;
    const version = current.versions?.find(v => v.id === $("#version-list").value);
    if (version) commitEditChange(() => { edits = freshEdits(version.state); });
  });
  addEventListener("grain:library-locked",clearCatalogFilters);
  syncCatalogEditor(true);
  initWatchedFolder();
  initSavedSearches();
}

function initSavedSearches(){
  const select = $("#catalog-searches"), save = $("#catalog-save-search"), remove = $("#catalog-delete-search");
  const fieldIds = {query:"query",album:"album",min:"min",flag:"flag",label:"label",sort:"sort"};
  function records(){
    return Object.assign(Object.create(null),db ? readLocalEditRecord("catalogSearches") : {});
  }
  function refresh(name=""){
    select.replaceChildren(new Option("Choose a search",""));
    for (const key of Object.keys(records()).sort()) select.add(new Option(key,key));
    select.value=name; save.disabled=!db; remove.disabled=!db || !select.value;
  }
  save.addEventListener("click",() => {
    if (!db) return;
    const name=prompt("Name this library search")?.trim();
    if (!name) return;
    const all=records();
    if (name.length>80 || (!Object.hasOwn(all,name) && Object.keys(all).length>=100))
      return status("Use up to 80 characters and 100 saved searches","err");
    if (Object.hasOwn(all,name) && !confirm("Replace this saved search?")) return;
    all[name]={...catalogFilter};
    try { localStorage.setItem(accountStorageKey("catalogSearches"),JSON.stringify(all)); refresh(name); }
    catch(error){status("Could not save this search: "+error.message,"err");}
  });
  select.addEventListener("change",() => {
    const values=records()[select.value];
    if (!values){remove.disabled=true;return;}
    for (const [key,suffix] of Object.entries(fieldIds)){
      const control=$("#catalog-"+suffix),value=String(values[key] ?? "");
      if (key==="album" && value && ![...control.options].some(o=>o.value===value)) control.add(new Option(value,value));
      control.value=value;
    }
    readCatalogFilters();remove.disabled=false;
  });
  remove.addEventListener("click",() => {
    const all=records();
    if (!Object.hasOwn(all,select.value) || !confirm("Delete this saved search?")) return;
    delete all[select.value];
    try{localStorage.setItem(accountStorageKey("catalogSearches"),JSON.stringify(all));refresh();}
    catch(error){status("Could not delete this search: "+error.message,"err");}
  });
  $("#btn-library").addEventListener("click",() => refresh(select.value));
  addEventListener("grain:library-locked",() => refresh());
  refresh();
}

// A tethering utility can write into this folder. Read access is granted by
// a user gesture and ends for Grain when the tab closes or the account locks.
function initWatchedFolder(){
  const button = $("#watch-folder"), message = $("#watch-status");
  if (!window.showDirectoryPicker) return;
  button.hidden = false;
  $("#library-camera-folder").hidden = false;
  let watching = null;
  function stop(){
    if (watching) clearTimeout(watching.timer);
    watching = null; message.textContent = ""; message.hidden = true;
    button.textContent = "Watch a camera folder";
  }
  function isCurrent(s){ return watching === s && db === s.account && libraryGeneration === s.generation; }
  async function scan(s,first){
    if (!isCurrent(s)) return;
    try {
      if (!exportBusy && !imageLoading && !document.querySelector("dialog[open]")){
        const present = new Set();
        for await (const handle of s.dir.values()){
          if (!isCurrent(s)) return;
          if (handle.kind !== "file" || !(/\.(jpe?g|png|webp|avif)$/i.test(handle.name) || RAW_RE.test(handle.name))) continue;
          const file = await handle.getFile();
          if (!isCurrent(s)) return;
          const stamp = file.size+":"+file.lastModified;
          present.add(file.name);
          const old = s.files.get(file.name);
          if (!old || old.stamp !== stamp){ s.files.set(file.name,{stamp,seen:first}); continue; }
          if (!old.seen && file.size && !imageLoading && !exportBusy){
            const imported = await importFiles([file]);
            if (!isCurrent(s)) return;
            old.seen = true;
            message.textContent = imported.length ? "Imported "+file.name+" from "+s.dir.name :
              "Could not import "+file.name+". Add it manually to retry.";
          }
        }
        for (const key of s.files.keys()) if (!present.has(key)) s.files.delete(key);
        first = false;
      }
      if (isCurrent(s)) s.timer = setTimeout(() => scan(s,first),3500);
    } catch (error){
      if (isCurrent(s)){ stop();status("Folder import stopped: "+error.message,"err"); }
    }
  }
  button.addEventListener("click",async () => {
    if (watching){stop();return;}
    const account=db, generation=libraryGeneration;
    if (!account) return;
    try {
      const dir=await window.showDirectoryPicker({mode:"read"});
      if (db !== account || generation !== libraryGeneration || watching) return;
      watching={dir,account,generation,files:new Map(),timer:0};
      button.textContent="Stop watching folder";message.hidden=false;
      message.textContent="Watching "+dir.name+" for new photos while this tab is open.";
      await scan(watching,true);
    } catch (error){if (error.name!=="AbortError" && account===db) status(error.message,"err");}
  });
  addEventListener("grain:library-locked",stop);
}

// The grid creates image URLs only for the visible rows plus one row on
// either side. Library metadata stays in memory, original files stay in IDB.
let gridRows = [], gridFrame = 0, gridCursor = 0, gridColumns = 1;
const gridCells = new Map(), gridRowHeight = 134;
function catalogGridVisible(){
  return $("#catalog-grid").open || ($("#library-panel").open && !$("#library-browse").hidden);
}
function refreshCatalogGrid(rows){
  if (!$("#library-panel").open && !$("#catalog-grid").open) return;
  const hiddenFilterCount = [catalogFilter.album,catalogFilter.flag !== "all",catalogFilter.min,catalogFilter.label].filter(Boolean).length;
  $("#library-filter-count").textContent = hiddenFilterCount ? " · "+hiddenFilterCount+" active" : "";
  $("#catalog-clear").hidden = !(hiddenFilterCount || catalogFilter.query || catalogFilter.sort !== "added");
  $("#library-output-scope").textContent = rows.length + (rows.length === 1 ? " photo" : " photos") + " in the current library view.";
  $("#library-empty").hidden = !!rows.length;
  $("#library-grid-slot").hidden = !rows.length;
  $("#grid-open").disabled = !rows.length || !db || imageLoading || exportBusy;
  if (!rows.length){
    $("#library-empty-title").textContent = images.length ? "No matching photos" : "Your library is empty";
    $("#library-empty-action").textContent = images.length ? "Clear filters" : "Add photos";
  }
  const changed = gridRows.length !== rows.length || gridRows.some((photo,i) => photo.id !== rows[i].id);
  if (changed){ gridCursor = 0; $("#grid-scroll").scrollTop = 0; }
  gridRows = rows;
  if (catalogGridVisible()) queueCatalogGrid();
  else clearGridImages();
}
function clearGridImages(){
  for (const {url} of gridCells.values()) if (url) URL.revokeObjectURL(url);
  gridCells.clear();
  $("#grid-items").replaceChildren();
}
function releaseCatalogGrid(){
  clearGridImages(); gridRows = []; gridCursor = 0;
}
function editGridPhoto(id){
  if (!db || exportBusy || imageLoading) return;
  const photo = gridRows.find(row => row.id === id);
  if (!photo) return;
  if ($("#catalog-grid").open) $("#catalog-grid").close();
  if ($("#library-panel").open) $("#library-panel").close();
  if (current?.id !== photo.id) loadImage(photo).catch(error => status(error.message,"err"));
}
function queueCatalogGrid(){
  if (gridFrame) return;
  gridFrame = requestAnimationFrame(() => {
    gridFrame = 0;
    if (!catalogGridVisible()) return;
    const scroll = $("#grid-scroll"), items = $("#grid-items");
    gridColumns = Math.max(1,Math.floor(scroll.clientWidth/134));
    items.style.height = Math.ceil(gridRows.length/gridColumns)*gridRowHeight+"px";
    const first = Math.max(0,Math.floor(scroll.scrollTop/gridRowHeight)-1)*gridColumns;
    const last = Math.min(gridRows.length,(Math.ceil((scroll.scrollTop+scroll.clientHeight)/gridRowHeight)+1)*gridColumns);
    const visible = new Set(gridRows.slice(first,last).map(photo => photo.id));
    const focused = document.activeElement?.closest(".grid-photo");
    for (const [id,cell] of gridCells){
      if (visible.has(id) || (focused === cell.button && gridRows.some(row=>row.id===id))) continue;
      if (cell.url) URL.revokeObjectURL(cell.url);
      cell.button.remove(); gridCells.delete(id);
    }
    if (!focused && (gridCursor < first || gridCursor >= last)) gridCursor = first;
    for (let i = first; i < last; i++){
      const photo = gridRows[i];
      let cell = gridCells.get(photo.id);
      if (!cell){
        const button = document.createElement("button"), img = document.createElement("img"), label = document.createElement("span");
        button.type = "button"; button.className = "grid-photo"; button.dataset.photoId = photo.id;
        img.alt = ""; button.append(img,label); items.append(button);
        cell = {button,img,label,thumb:null,url:null}; gridCells.set(photo.id,cell);
      }
      if (cell.thumb !== photo.thumb){
        if (cell.url) URL.revokeObjectURL(cell.url);
        cell.thumb = photo.thumb; cell.url = photo.thumb ? URL.createObjectURL(photo.thumb) : null;
        if (cell.url) cell.img.src = cell.url; else cell.img.removeAttribute("src");
      }
      cell.button.style.top = Math.floor(i/gridColumns)*gridRowHeight+"px";
      cell.button.style.left = (i%gridColumns)*100/gridColumns+"%"; cell.button.style.width = 100/gridColumns+"%";
      cell.button.tabIndex = i === gridCursor ? 0 : -1;
      cell.button.setAttribute("aria-current",String(photo.id === current?.id));
      cell.button.title = photo.name; cell.label.textContent = photo.name+(photo.rating?" · ★"+photo.rating:"");
    }
  });
}
function initCatalogGrid(){
  const grid = $("#catalog-grid"), scroll = $("#grid-scroll"), slot = $("#library-grid-slot");
  slot.append(scroll);
  scroll.removeAttribute("tabindex");
  scroll.setAttribute("role","group"); scroll.setAttribute("aria-label","Photos. Use arrow keys to move between photos.");
  scroll.addEventListener("click",event => {
    const button = event.target.closest(".grid-photo");
    if (button) editGridPhoto(button.dataset.photoId);
  });
  scroll.addEventListener("keydown",event => {
    const button = event.target.closest(".grid-photo");
    if (!button) return;
    const i = gridRows.findIndex(photo => photo.id === button.dataset.photoId);
    const next = {ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-gridColumns,ArrowDown:i+gridColumns,Home:0,End:gridRows.length-1}[event.key];
    if (next === undefined || i < 0) return;
    event.preventDefault();
    gridCursor = Math.max(0,Math.min(next,gridRows.length-1));
    const top = Math.floor(gridCursor/gridColumns)*gridRowHeight;
    if (top < scroll.scrollTop) scroll.scrollTop = top;
    else if (top+gridRowHeight > scroll.scrollTop+scroll.clientHeight) scroll.scrollTop = top+gridRowHeight-scroll.clientHeight;
    const id = gridRows[gridCursor].id;
    queueCatalogGrid(); requestAnimationFrame(() => gridCells.get(id)?.button.focus({preventScroll:true}));
  });
  $("#grid-open").addEventListener("click",() => {
    if (!db || exportBusy || imageLoading) return;
    grid.append(scroll); grid.showModal(); refreshCatalogGrid(catalogPhotos(images));
  });
  $("#grid-close").addEventListener("click",() => grid.close());
  grid.addEventListener("close",() => {
    if (grid.open) return;
    slot.append(scroll);
    if ($("#library-panel").open) refreshCatalogGrid(catalogPhotos(images)); else releaseCatalogGrid();
  });
  for (const name of ["keydown","keyup"]) grid.addEventListener(name,event => event.stopPropagation());
  scroll.addEventListener("scroll",queueCatalogGrid,{passive:true});
  new ResizeObserver(() => {if(catalogGridVisible())queueCatalogGrid();}).observe(scroll);
  addEventListener("grain:library-locked",() => {releaseCatalogGrid();if(grid.open)grid.close();});
}
