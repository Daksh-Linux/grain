"use strict";

// History stays in memory; originals and saved edits remain in IndexedDB.
const editHistories = new Map();
const HISTORY_LIMIT = 100;
let editGesture = null;
let replayingHistory = false;
let recoveryBound = false;
let recoveryBusy = false;

function historyKey(id = current && current.id){
  return db && id ? db.name + ":" + id : null;
}

function resetHistory(id, state){
  const key = historyKey(id), clean = freshEdits(state);
  if (!key) return;
  const prior = editHistories.get(key);
  if (!prior || JSON.stringify(prior.states[prior.index]) !== JSON.stringify(clean))
    editHistories.set(key, {states:[clean], index:0});
  updateHistoryButtons();
}

function activeHistory(){
  const key = historyKey();
  if (!key) return null;
  if (!editHistories.has(key)) resetHistory(current.id, edits);
  return editHistories.get(key);
}

function appendHistory(state){
  const history = activeHistory();
  if (!history) return;
  const clean = freshEdits(state);
  if (JSON.stringify(history.states[history.index]) === JSON.stringify(clean)) return;
  history.states.splice(history.index + 1);
  history.states.push(clean);
  if (history.states.length > HISTORY_LIMIT) history.states.shift();
  history.index = history.states.length - 1;
}

function beginEditGesture(){
  if (!current || imageLoading || !db) return;
  if (editGesture && editGesture.key === historyKey()) return;
  endEditGesture();
  activeHistory();
  editGesture = {key:historyKey(), state:freshEdits(edits)};
}

function recordEditHistory(){
  if (replayingHistory || !current || imageLoading || !db) return;
  if (editGesture && editGesture.key === historyKey()) editGesture.state = freshEdits(edits);
  else appendHistory(edits);
  updateHistoryButtons();
}

function endEditGesture(){
  const gesture = editGesture;
  editGesture = null;
  if (gesture && gesture.key === historyKey()) appendHistory(gesture.state);
  updateHistoryButtons();
}

function refreshEditUI(){
  syncPanel();
  uploadCurve(edits.curve);
  paintCurve();
  render();
  dispatchEvent(new CustomEvent("grain:edits-changed", {detail:{id:current && current.id}}));
}

function commitEditChange(change){
  if (!current || imageLoading || !db) return;
  endEditGesture();
  // Snapshot before the callback, including a first change on a newly loaded photo.
  activeHistory();
  try { change(); }
  finally {
    edits = freshEdits(edits);
    // Saving must still happen if an optional view control fails to repaint.
    try { refreshEditUI(); }
    finally { queueSave(); updateHistoryButtons(); }
  }
}

function moveEditHistory(delta){
  if (!current || imageLoading || !db) return;
  endEditGesture();
  const history = activeHistory(), next = history.index + delta;
  if (next < 0 || next >= history.states.length) return;
  history.index = next;
  replayingHistory = true;
  try {
    edits = freshEdits(history.states[next]);
    try { refreshEditUI(); }
    finally { queueSave(); }
  } finally { replayingHistory = false; updateHistoryButtons(); }
}

function readLocalEditRecord(suffix){
  try {
    const value = JSON.parse(localStorage.getItem(accountStorageKey(suffix)) || "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch (error){ return null; }
}

function localPresets(){
  const values = readLocalEditRecord("presets") || {};
  const presets = Object.create(null);
  for (const [name, state] of Object.entries(values).slice(0,100)){
    if (name && name.length <= 80 && state && typeof state === "object" && !Array.isArray(state))
      presets[name] = freshEdits(state);
  }
  return presets;
}

// Values were authored for Grain's own ranges. A built-in look changes only
// the named controls and leaves framing, masks and unrelated edits intact.
const grainLooks = new Map([
  ["Quiet morning",{contrast:-.12,highlights:-.18,shadows:.12,vibrance:-.09,midhue:.11,midsat:.07}],
  ["Night platform",{contrast:.18,blacks:-.14,shadowhue:.61,shadowsat:.24,highlighthue:.10,highlightsat:.12}],
  ["Matte silver",{saturation:-1,contrast:-.06,blacks:.20,texture:.12,grain:.12}],
  ["Hard silver",{saturation:-1,contrast:.32,shadows:-.12,clarity:.18,grain:.08}],
  ["Warm paper",{saturation:-.35,shadowhue:.09,shadowsat:.15,highlighthue:.13,highlightsat:.18,grain:.11}],
  ["Blue hour",{temp:-.13,contrast:.09,shadowhue:.64,shadowsat:.14,midhue:.61,midsat:.05}],
  ["Late sun",{temp:.12,highlights:-.10,shadows:.15,highlighthue:.10,highlightsat:.19}],
  ["Soft window",{contrast:-.14,highlights:-.15,shadows:.09,clarity:-.10,vibrance:.05}],
  ["Fine etching",{texture:.24,sharpen:.22,clarity:.12,saturation:-.14}],
  ["Dark spruce",{blacks:-.20,highlights:-.12,shadowhue:.42,shadowsat:.11,vibrance:-.14}],
  ["Rose dusk",{midhue:.95,midsat:.11,highlighthue:.08,highlightsat:.14,contrast:-.07}],
  ["Coastal haze",{contrast:-.16,blacks:.14,shadowhue:.53,shadowsat:.09,vibrance:-.12}],
  ["Brick and slate",{shadowhue:.57,shadowsat:.20,highlighthue:.06,highlightsat:.14,texture:.10}],
  ["Open shade",{shadows:.22,highlights:-.16,vibrance:.13,temp:.04}],
  ["Clear ridge",{contrast:.14,clarity:.17,texture:.12,vibrance:.14}],
  ["Faded indigo",{shadowhue:.68,shadowsat:.18,blacks:.14,saturation:-.16,grain:.08}],
  ["Amber grain",{temp:.09,midhue:.105,midsat:.10,grain:.22,highlights:-.15}],
  ["Soft graphite",{saturation:-1,clarity:-.10,blacks:.10,grain:.18}]
]);

function updateHistoryButtons(){
  const usable = !!(current && !imageLoading && db);
  const history = usable ? editHistories.get(historyKey()) : null;
  const set = (id, enabled) => { const el = $("#" + id); if (el) el.disabled = !enabled; };
  const gestureChanged = usable && editGesture && editGesture.key === historyKey() && history &&
    JSON.stringify(editGesture.state) !== JSON.stringify(history.states[history.index]);
  set("btn-undo", usable && history && (history.index > 0 || gestureChanged));
  set("btn-redo", usable && history && !gestureChanged && history.index < history.states.length - 1);
  set("btn-copy", usable);
  set("btn-paste", usable && readLocalEditRecord("copiedEdits"));
  set("btn-preset-save", usable);
  set("btn-grain-look", usable && !!$("#grain-look")?.value);
  const selection = $("#preset-list"), selected = selection && selection.value;
  const exists = !!(db && selected && Object.hasOwn(localPresets(), selected));
  set("btn-preset-apply", usable && exists);
  set("btn-preset-delete", exists);
}

function refreshPresetList(selected = ""){
  const select = $("#preset-list");
  if (!select) return;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = ""; placeholder.textContent = "choose a preset";
  select.appendChild(placeholder);
  for (const name of Object.keys(localPresets()).sort()){
    const option = document.createElement("option");
    option.value = name; option.textContent = name;
    select.appendChild(option);
  }
  select.value = selected;
  updateHistoryButtons();
}

function copyEdits(){
  if (!current || imageLoading || !db) return;
  localStorage.setItem(accountStorageKey("copiedEdits"), JSON.stringify(freshEdits(edits)));
  updateHistoryButtons();
  status("edits copied for this account on this device", "ok");
}

function pasteEdits(){
  const copied = readLocalEditRecord("copiedEdits");
  if (!copied) return status("copy edits from a photo first", "err");
  commitEditChange(() => { edits = freshEdits(copied); });
}

function savePreset(){
  if (!current || imageLoading || !db) return;
  const supplied = prompt("Name this preset (stored on this device):");
  if (supplied === null) return;
  const name = supplied.trim();
  if (!name || name.length > 80) return status("use a preset name of 1–80 characters", "err");
  const presets = localPresets();
  if (Object.hasOwn(presets, name) && !confirm("Replace the preset “" + name + "”?")) return;
  if (!Object.hasOwn(presets, name) && Object.keys(presets).length >= 100)
    return status("remove a preset before saving another (100 maximum)", "err");
  presets[name] = freshEdits(edits);
  localStorage.setItem(accountStorageKey("presets"), JSON.stringify(presets));
  refreshPresetList(name);
  status("preset saved", "ok");
}

function applyPreset(){
  const select = $("#preset-list"), presets = localPresets();
  if (select && Object.hasOwn(presets, select.value))
    commitEditChange(() => { edits = freshEdits(presets[select.value]); });
}

function deletePreset(){
  const select = $("#preset-list"), presets = localPresets();
  if (!select || !Object.hasOwn(presets, select.value)) return;
  if (!confirm("Delete the preset “" + select.value + "”?")) return;
  delete presets[select.value];
  localStorage.setItem(accountStorageKey("presets"), JSON.stringify(presets));
  refreshPresetList();
  status("preset deleted", "ok");
}

// .grain v1: 8-byte magic, big-endian uint32 JSON byte length, JSON manifest,
// then each photo's original and thumbnail bytes. Blobs are concatenated/sliced
// directly; neither backup nor restore base64-encodes full-resolution originals.
const BACKUP_MAGIC = "GRAIN01\n";
const BACKUP_HEADER_MAX = 16 * 1024 * 1024;
const BACKUP_PHOTO_MAX = 10000;

function readLibrarySnapshot(accountDB){
  return new Promise((resolve, reject) => {
    const transaction = accountDB.transaction(["photos", "sources", "edits"], "readonly");
    const requests = Object.fromEntries(["photos", "sources", "edits"].map(store =>
      [store, transaction.objectStore(store).getAll()]));
    transaction.oncomplete = () => resolve(Object.fromEntries(Object.entries(requests).map(([s,r]) => [s,r.result])));
    transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error("could not read the local library"));
  });
}

function cleanPhotoMetadata(photo){
  if (!photo || typeof photo.name !== "string" || !photo.name || photo.name.length > 1024 ||
      !Number.isInteger(photo.w) || !Number.isInteger(photo.h) || photo.w < 1 || photo.h < 1 ||
      photo.w > 65536 || photo.h > 65536 || typeof photo.raw !== "boolean")
    throw new Error("backup contains invalid photo metadata");
  const exif = {};
  for (const key of ["camera", "lens", "aperture", "shutter", "iso", "focal", "focalMm", "dngColorMatrices", "taken"]){
    const value = photo.exif && photo.exif[key];
    if (typeof value === "string" && value.length <= 512) exif[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) exif[key] = value;
  }
  return {name:photo.name, w:photo.w, h:photo.h, raw:photo.raw, exif, ...cleanCatalog(photo), versions:cleanVersions(photo.versions),
    location:cleanPhotoLocation(photo.location),
    added:typeof photo.added === "string" && Number.isFinite(Date.parse(photo.added))
      ? new Date(photo.added).toISOString() : new Date().toISOString()};
}

function cleanVersions(value){
  if (!Array.isArray(value)) return [];
  return value.filter(v => v && typeof v.id === "string" && v.id.length <= 64 &&
    typeof v.name === "string" && v.name.trim() && v.name.length <= 80 &&
    v.state && typeof v.state === "object").slice(0,24)
    .map(v => ({id:v.id,name:v.name,state:freshEdits(v.state)}));
}

function buildLibraryBackup(snapshot){
  if (!Array.isArray(snapshot.photos) || snapshot.photos.length > BACKUP_PHOTO_MAX)
    throw new Error("a backup can contain at most " + BACKUP_PHOTO_MAX + " photos");
  const sources = new Map(snapshot.sources.map(row => [row.id, row.blob]));
  const saved = new Map(snapshot.edits.map(row => [row.id, row]));
  const chunks = [], photos = [];
  for (const photo of snapshot.photos){
    const original = sources.get(photo.id);
    if (!(original instanceof Blob) || !original.size) throw new Error("original missing for " + photo.name + "; backup stopped");
    const thumbnail = photo.thumb instanceof Blob ? photo.thumb : new Blob();
    photos.push({...cleanPhotoMetadata(photo), edits:freshEdits(saved.get(photo.id)),
      source:{bytes:original.size, type:original.type || "application/octet-stream"},
      thumbnail:{bytes:thumbnail.size, type:thumbnail.type || "image/jpeg"}});
    chunks.push(original, thumbnail);
  }
  const header = new TextEncoder().encode(JSON.stringify({format:"grain-library", version:1,
    created:new Date().toISOString(), photos}));
  if (header.byteLength > BACKUP_HEADER_MAX) throw new Error("backup metadata is too large");
  const prefix = new Uint8Array(12);
  prefix.set(new TextEncoder().encode(BACKUP_MAGIC));
  new DataView(prefix.buffer).setUint32(8, header.byteLength);
  return new Blob([prefix, header, ...chunks], {type:"application/octet-stream"});
}

async function parseLibraryBackup(file){
  if (!(file instanceof Blob) || file.size < 12) throw new Error("this is not a grain library backup");
  const prefix = new Uint8Array(await file.slice(0,12).arrayBuffer());
  if (new TextDecoder().decode(prefix.slice(0,8)) !== BACKUP_MAGIC)
    throw new Error("this is not a supported grain library backup");
  const headerSize = new DataView(prefix.buffer).getUint32(8);
  if (!headerSize || headerSize > BACKUP_HEADER_MAX || 12 + headerSize > file.size)
    throw new Error("backup header is invalid or incomplete");
  let header;
  try { header = JSON.parse(await file.slice(12,12 + headerSize).text()); }
  catch (error){ throw new Error("backup metadata is not readable JSON"); }
  if (header.format !== "grain-library" || header.version !== 1 || !Array.isArray(header.photos) ||
      header.photos.length > BACKUP_PHOTO_MAX) throw new Error("unsupported backup format or version");
  let offset = 12 + headerSize;
  const entries = [];
  for (const photo of header.photos){
    const metadata = cleanPhotoMetadata(photo);
    const bytes = part => {
      if (!part || !Number.isSafeInteger(part.bytes) || part.bytes < 0 ||
          typeof part.type !== "string" || part.type.length > 128 || part.bytes > file.size - offset)
        throw new Error("backup photo data is invalid or incomplete");
      const blob = file.slice(offset, offset + part.bytes, part.type);
      offset += part.bytes;
      return blob;
    };
    const original = bytes(photo.source);
    if (!original.size) throw new Error("backup contains an empty original");
    const thumbnail = bytes(photo.thumbnail);
    entries.push({photo:{...metadata, thumb:thumbnail}, original, edits:freshEdits(photo.edits)});
  }
  if (offset !== file.size) throw new Error("backup has unexpected trailing data");
  return entries;
}

function downloadLocalBlob(blob, filename){
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function backupLibrary(){
  const accountDB = db, generation = libraryGeneration;
  if (!accountDB) throw new Error("sign in before backing up photos");
  status("preparing library backup…");
  await flushSaves();
  requireCurrentLibrary(accountDB, generation);
  const snapshot = await readLibrarySnapshot(accountDB);
  requireCurrentLibrary(accountDB, generation);
  const blob = buildLibraryBackup(snapshot);
  downloadLocalBlob(blob, "grain-library-" + new Date().toISOString().slice(0,10) + ".grain");
  status("backup prepared: " + snapshot.photos.length + " photos with originals and edits", "ok");
  return blob;
}

async function restoreLibrary(file){
  const accountDB = db, generation = libraryGeneration;
  if (!accountDB) throw new Error("sign in before restoring photos");
  status("checking backup…");
  await flushSaves();
  requireCurrentLibrary(accountDB, generation);
  const entries = await parseLibraryBackup(file);
  requireCurrentLibrary(accountDB, generation);
  if (!entries.length){ status("backup contains no photos", "ok"); return; }
  const known = new Set((await dbAll("photos")).map(photo => photo.id));
  requireCurrentLibrary(accountDB, generation);
  for (const entry of entries){
    let id;
    do { id = newId(); } while (known.has(id));
    known.add(id); entry.photo.id = id;
  }
  status("restoring " + entries.length + " photos…");
  // One transaction means quota/corruption/collision failures leave the entire
  // existing library untouched; add() also protects against concurrent IDs.
  await dbAtomic(["sources", "photos", "edits"], transaction => {
    for (const entry of entries){
      transaction.objectStore("sources").add({id:entry.photo.id, blob:entry.original});
      transaction.objectStore("photos").add(entry.photo);
      transaction.objectStore("edits").add({id:entry.photo.id, ...freshEdits(entry.edits)});
    }
  });
  requireCurrentLibrary(accountDB, generation);
  images = (await dbAll("photos")).sort((a,b) => a.added < b.added ? 1 : -1);
  requireCurrentLibrary(accountDB, generation);
  paintStrip();
  if (!current && !imageLoading){
    try { await loadImage(entries[0].photo); }
    catch (error){ status("backup restored; preview could not open: " + error.message, "err"); return; }
  }
  status("restored " + entries.length + " photos; existing photos kept", "ok");
}

async function exportEditSet(){
  const accountDB = db, generation = libraryGeneration;
  if (!accountDB) throw new Error("sign in before exporting edits");
  await flushSaves();
  requireCurrentLibrary(accountDB, generation);
  const snapshot = await readLibrarySnapshot(accountDB);
  requireCurrentLibrary(accountDB, generation);
  const saved = new Map(snapshot.edits.map(row => [row.id,row]));
  const set = Object.create(null);
  for (const photo of snapshot.photos){
    if (Object.hasOwn(set, photo.name)) throw new Error("duplicate filename “" + photo.name + "”; use a library backup to keep both edit sets");
    set[photo.name] = freshEdits(saved.get(photo.id));
  }
  const blob = new Blob([JSON.stringify({version:1, edits:set}, null, 2)], {type:"application/json"});
  downloadLocalBlob(blob, "grain-edits-" + new Date().toISOString().slice(0,10) + ".json");
  status("edit set prepared; originals are in the library backup", "ok");
  return blob;
}

function initRecovery(){
  refreshPresetList();
  updateHistoryButtons();
  if (recoveryBound) return;
  recoveryBound = true;
  const action = fn => async () => {
    try { await fn(); }
    catch (error){ status(error.name === "QuotaExceededError" ? "not enough storage; the library was kept intact" : error.message, "err"); }
  };
  const wire = (id, fn) => { const el = $("#" + id); if (el) el.addEventListener("click", action(fn)); };
  wire("btn-undo", () => moveEditHistory(-1));
  wire("btn-redo", () => moveEditHistory(1));
  wire("btn-copy", copyEdits); wire("btn-paste", pasteEdits);
  const grainLook = $("#grain-look");
  if (grainLook){
    for (const name of grainLooks.keys()) grainLook.append(new Option(name,name));
    grainLook.addEventListener("change",updateHistoryButtons);
    wire("btn-grain-look",() => {
      const settings = grainLooks.get(grainLook.value);
      if (settings) commitEditChange(() => Object.assign(edits,settings));
    });
  }
  wire("btn-preset-save", savePreset); wire("btn-preset-apply", applyPreset); wire("btn-preset-delete", deletePreset);
  const select = $("#preset-list");
  if (select) select.addEventListener("change", updateHistoryButtons);
  const busyAction = fn => async () => {
    if (recoveryBusy) return;
    recoveryBusy = true;
    for (const id of ["btn-backup", "btn-restore", "btn-edits-export"]){ const el = $("#" + id); if (el) el.disabled = true; }
    try { await fn(); }
    finally {
      recoveryBusy = false;
      for (const id of ["btn-backup", "btn-restore", "btn-edits-export"]){ const el = $("#" + id); if (el) el.disabled = !db; }
    }
  };
  wire("btn-backup", busyAction(backupLibrary)); wire("btn-edits-export", busyAction(exportEditSet));
  wire("btn-restore", () => $("#restore-file").click());
  const restore = $("#restore-file");
  if (restore) restore.addEventListener("change", action(busyAction(async () => {
    const files = [...restore.files]; restore.value = "";
    if (files.length) await importFiles(files);
  })));
  addEventListener("pointerup", endEditGesture);
  addEventListener("pointercancel", endEditGesture);
  addEventListener("blur", endEditGesture);
  addEventListener("grain:image-loaded", updateHistoryButtons);
  addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]")) return;
    const target = event.target;
    if (target && (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT" ||
        (target.tagName === "INPUT" && target.type !== "range"))) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "z" || (key === "y" && !event.metaKey)){
      if (!current || imageLoading) return;
      event.preventDefault(); moveEditHistory(key === "y" || event.shiftKey ? 1 : -1);
    }
  });
}
