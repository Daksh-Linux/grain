"use strict";

function bindWorkspace(){
  initLibraryWorkspace();
  initEditingWorkspace();
}

(async function boot(){
  beginOfflineSupport();
  try { initGL(); }
  catch (e){ status(e.message, "err"); return; }
  buildPanel();
  bind();
  bindWorkspace();
  initViewport();
  initExtraTools();
  initCatalog();
  initCatalogGrid();
  initPresentation();
  initCompareMerge();
  initPanorama();
  initPhotoMap();
  initMaskPanel();
  initRetouch();
  initOptics();
  initPhotoSharing();

  // The one thing still asked of the server: who is signed in. It decides
  // which local database to open, so two accounts on a shared machine get
  // separate libraries.
  let who;
  try {
    who = await resolveLocalSession();
  } catch (e){ status(e.message || "cannot reach the server to sign in", "err"); return; }
  if (!who.authed){ location.href = "/login"; return; }
  $("#whoami").textContent = who.user;

  try {
    db = await openDB(who.user);
    await recoverUnsavedEdits();
    initRecovery();
    initOfflineControls(who);
    $("#btn-add").disabled = false;
    // Ask the browser not to evict this library under storage pressure.
    // It can refuse, and on iOS it can still evict an un-installed site, so
    // this is a request rather than a guarantee.
    let persistent = false;
    try { persistent = await navigator.storage.persist(); } catch (e){}
    $("#storage-info").textContent = (await quotaLine()) + (persistent
      ? " · persistent storage granted; keep a backup too."
      : " · storage can be cleared by your browser; keep a backup.");

    images = (await dbAll("photos")).sort((a, b) => (a.added < b.added ? 1 : -1));
    paintStrip();
    if (images.length) await loadImage(images[0]);
    else status("add a photo to start editing");
  } catch (e){ status(e.message, "err"); }

})();
