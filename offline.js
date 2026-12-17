/* Offline permission is a local preference for one trusted-device account,
   never a cached password, token, or substitute for a server-authenticated
   request. An explicit unauthenticated response always locks the library. */
const OFFLINE_PROFILE_KEY = "grain:offline-profile:v1";
const OFFLINE_LOGOUT_KEY = "grain:logout-pending:v1";
let offlineRegistration = null;
let offlineAccount = null;
let offlineChecking = false;
let offlineReadiness = {shellReady:false, rawReady:false};

function offlineProfile(){
  try {
    const profile = JSON.parse(localStorage.getItem(OFFLINE_PROFILE_KEY));
    return profile && profile.enabled === true && /^[a-z0-9_-]{3,20}$/.test(profile.user)
      ? profile : null;
  } catch (error) { return null; }
}

function beginOfflineSupport(){
  if (!offlineRegistration) {
    offlineRegistration = "serviceWorker" in navigator
      ? navigator.serviceWorker.register("/sw.js", {updateViaCache:"none"}).catch(() => null)
      : Promise.resolve(null);
  }
  return offlineRegistration;
}

async function offlineWorkerMessage(type){
  const registration = await beginOfflineSupport();
  if (!registration) throw new Error("Offline access is unavailable in this browser.");
  const ready = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Offline files are not ready yet.")), 12000))
  ]);
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error("Offline preparation timed out.")); }, 20000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      if (event.data && event.data.ok) resolve(event.data);
      else reject(new Error(event.data && event.data.error || "Offline preparation failed."));
    };
    ready.active.postMessage({type}, [channel.port2]);
  });
}

async function requestVerifiedSession(){
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetch("/api/session", {cache:"no-store", signal:controller.signal});
  } catch (error) {
    const unavailable = new Error("Cannot reach the server. Enable offline access while signed in to use this device offline.");
    unavailable.networkFailure = true;
    throw unavailable;
  } finally { clearTimeout(timer); }
  if (response.status === 401 || response.status === 403)
    return {authed:false, user:null, offline:false};
  if (!response.ok) throw new Error("The server could not check your account. Try again when it recovers.");
  const who = await response.json();
  if (!who || typeof who.authed !== "boolean" ||
      (who.authed && !/^[a-z0-9_-]{3,20}$/.test(who.user)))
    throw new Error("The server returned an invalid account response.");
  return {...who, offline:false};
}

function removeOfflineProfile(){
  try { localStorage.removeItem(OFFLINE_PROFILE_KEY); } catch (error) {}
}

function closeLocalLibrary(){
  ++libraryGeneration; ++imageLoadGeneration; loadingPhotoId = null; imageLoading = false;
  // Start any pending write before closing; IndexedDB lets already-created
  // transactions finish, while rejecting new operations after close().
  if (typeof db !== "undefined" && db) {
    if (typeof save === "function") save().catch(() => {});
    db.close();
    db = null;
  }
  if (typeof current !== "undefined") current = null;
  if (typeof images !== "undefined") images = [];
  if (typeof paintStrip === "function") paintStrip();
  const canvas = document.querySelector("#cv");
  if (canvas) canvas.hidden = true;
  for (const id of ["btn-add", "btn-export", "btn-cmp", "btn-reset"]){
    const button = document.getElementById(id);
    if (button) button.disabled = true;
  }
  const filename = document.getElementById("fname");
  if (filename) filename.textContent = "";
  if (typeof setPhotoActionsEnabled === "function") setPhotoActionsEnabled(false);
  const preview = document.getElementById("preview");
  if (preview) preview.width = preview.height = 1;
  const frame = document.getElementById("image-frame"); if(frame) frame.hidden = true;
  const source = document.getElementById("cv"); if(source) source.width = source.height = 1;
  for(const id of ["btn-backup","btn-restore","btn-edits-export","btn-undo","btn-redo","btn-copy","btn-paste","btn-preset-save","btn-preset-apply","btn-preset-delete","offline-enable","btn-offline-raw"]){const button=document.getElementById(id);if(button)button.disabled=true;}
  dispatchEvent(new CustomEvent("grain:library-locked"));
}

function clearOfflineAccess(){
  removeOfflineProfile();
  offlineAccount = null;
  closeLocalLibrary();
  const checkbox = document.getElementById("offline-enable");
  if (checkbox) checkbox.checked = false;
}

function markOfflineLogoutPending(){
  try { localStorage.setItem(OFFLINE_LOGOUT_KEY, "1"); } catch (error) {}
}

async function finishPendingLogout(){
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("/api/auth/logout", {method:"POST", signal:controller.signal});
    if (!response.ok && response.status !== 401 && response.status !== 403) return false;
    try { localStorage.removeItem(OFFLINE_LOGOUT_KEY); } catch (error) {}
    return true;
  } catch (error) { return false; }
  finally { clearTimeout(timer); }
}

async function logoutLocalSession(){
  clearOfflineAccess();
  markOfflineLogoutPending();
  return finishPendingLogout();
}

async function resolveLocalSession(){
  beginOfflineSupport();
  let pendingLogout = false;
  try { pendingLogout = localStorage.getItem(OFFLINE_LOGOUT_KEY) === "1"; } catch (error) {}
  if (pendingLogout && !await finishPendingLogout())
    return {authed:false, user:null, offline:false, pendingLogout:true};
  try {
    const who = await requestVerifiedSession();
    const profile = offlineProfile();
    if (!who.authed || (profile && profile.user !== who.user)) removeOfflineProfile();
    return who;
  } catch (error) {
    const profile = offlineProfile();
    if (error.networkFailure && profile)
      return {authed:true, user:profile.user, offline:true};
    throw error;
  }
}

function paintOfflineControls(){
  const profile = offlineProfile();
  const enabled = !!(offlineAccount && profile && profile.user === offlineAccount.user);
  const network = document.getElementById("network-status");
  if (network) {
    network.textContent = offlineAccount && offlineAccount.offline ? "offline · local library" : "online";
    network.dataset.offline = String(!!(offlineAccount && offlineAccount.offline));
  }
  const checkbox = document.getElementById("offline-enable");
  if (checkbox) checkbox.checked = enabled;
  const info = document.getElementById("offline-info");
  if (info) info.textContent = enabled
    ? "Offline access is enabled for " + offlineAccount.user + " on this device. " +
      (offlineReadiness.rawReady ? "RAW decoder is ready offline." : "Prepare RAW once while online to open RAW files offline.")
    : "Enable only on your own device. Anyone using this browser can open this account’s local library offline.";
  const raw = document.getElementById("btn-offline-raw");
  if (raw) {
    raw.disabled = !offlineAccount || offlineAccount.offline || offlineReadiness.rawReady;
    raw.textContent = offlineReadiness.rawReady ? "RAW ready offline" : "Prepare RAW for offline";
  }
}

async function checkOfflineReadiness(){
  try { offlineReadiness = await offlineWorkerMessage("GRAIN_OFFLINE_STATUS"); }
  catch (error) {
    const info = document.getElementById("offline-info");
    if (info) info.textContent = error.message;
    return;
  }
  paintOfflineControls();
}

async function revalidateLocalSession(){
  if (!offlineAccount || offlineChecking) return;
  offlineChecking = true;
  try {
    const who = await requestVerifiedSession();
    if (!offlineAccount) return;
    if (!who.authed || who.user !== offlineAccount.user) {
      clearOfflineAccess();
      location.href = "/login";
      return;
    }
    offlineAccount = who;
    paintOfflineControls();
  } catch (error) {
    if (error.networkFailure && offlineAccount) {
      offlineAccount.offline = true;
      paintOfflineControls();
    }
  } finally { offlineChecking = false; }
}

function initOfflineControls(who){
  offlineAccount = who;
  const checkbox = document.getElementById("offline-enable");
  if (checkbox) checkbox.addEventListener("change", async () => {
    if (!checkbox.checked) {
      removeOfflineProfile();
      if (offlineAccount && offlineAccount.offline) {
        clearOfflineAccess();
        location.href = "/login";
      } else paintOfflineControls();
      return;
    }
    const accountDB = db, generation = libraryGeneration, user = offlineAccount && offlineAccount.user;
    const stillCurrent = () => !!(accountDB && db === accountDB && libraryGeneration === generation &&
      offlineAccount && offlineAccount.user === user);
    if (!stillCurrent()) { checkbox.checked = false; return; }
    checkbox.disabled = true;
    try {
      const verified = await requestVerifiedSession();
      requireCurrentLibrary(accountDB, generation);
      if (!stillCurrent() || !verified.authed || verified.user !== user)
        throw new Error("Sign in again before enabling offline access.");
      const readiness = await offlineWorkerMessage("GRAIN_OFFLINE_STATUS");
      requireCurrentLibrary(accountDB, generation);
      if (!stillCurrent()) throw new Error("Sign in again before enabling offline access.");
      if (!readiness.shellReady) throw new Error("Offline files are still preparing. Try again in a moment.");
      offlineReadiness = readiness;
      localStorage.setItem(OFFLINE_PROFILE_KEY, JSON.stringify({user:verified.user, enabled:true}));
      offlineAccount = verified;
      paintOfflineControls();
    } catch (error) {
      checkbox.checked = false;
      if (stillCurrent()) {
        const info = document.getElementById("offline-info");
        if (info) info.textContent = error.message;
      }
    } finally { checkbox.disabled = !stillCurrent(); }
  });
  const raw = document.getElementById("btn-offline-raw");
  if (raw) raw.addEventListener("click", async () => {
    const accountDB = db, generation = libraryGeneration, user = offlineAccount && offlineAccount.user;
    const stillCurrent = () => !!(accountDB && db === accountDB && libraryGeneration === generation &&
      offlineAccount && offlineAccount.user === user);
    if (!stillCurrent()) return;
    raw.disabled = true;
    raw.textContent = "Preparing RAW…";
    try {
      const readiness = await offlineWorkerMessage("GRAIN_CACHE_RAW");
      requireCurrentLibrary(accountDB, generation);
      if (!stillCurrent()) return;
      offlineReadiness = readiness;
      paintOfflineControls();
    } catch (error) {
      if (!stillCurrent()) return;
      paintOfflineControls();
      const info = document.getElementById("offline-info");
      if (info) info.textContent = error.message;
    }
  });
  addEventListener("online", revalidateLocalSession);
  addEventListener("offline", () => {
    if (offlineAccount) { offlineAccount.offline = true; paintOfflineControls(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) revalidateLocalSession();
  });
  setInterval(() => { if (navigator.onLine) revalidateLocalSession(); }, 60000);
  paintOfflineControls();
  checkOfflineReadiness();
}
