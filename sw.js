/* Bump the shell version after changing any editor asset. Keep the decoder
   version separate, and bump it whenever LibRaw JS or wasm changes. */
const SHELL_CACHE = "grain-shell-v15";
const RAW_CACHE = "grain-decoder-v1";
const PEOPLE_CACHE = "grain-people-v1";
const PEOPLE_ASSETS = new Map([
  ["/vendor/people/ort.wasm.min.mjs","69751720f611e37d1ce2fa3c6ebaa80f949014752636c5f8887a63d40feadcc7"],
  ["/vendor/people/ort-wasm-simd-threaded.mjs","90a557d15c02bac4504d95b67f431d8594635ed2a0a62a7f2cd83d090ff91d3e"],
  ["/vendor/people/ort-wasm-simd-threaded.wasm","45eaee27761ad883742a8d4b8fce1538d60ce43b51adf1726fafccc59b8c1a15"],
  ["/vendor/people/people.onnx","552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24"]
]);
const SHELL = ["/offline.html", "/editor.css", "/retouch.js", "/optics.js", "/editor.js", "/recovery.js", "/sliders.js",
  "/viewport.js", "/export.js", "/tools.js", "/catalog.js", "/masks.js", "/offline.js", "/boot.js", "/manifest.json",
  "/presentation.js", "/presentation.css", "/compare-merge.js", "/photo-map.js", "/map-land.json", "/icons/192.png", "/icons/512.png"];
const RAW = ["/libraw.js", "/libraw.wasm"];
SHELL.push("/workspace.css","/library-ui.css","/masks-ui.css","/workspace.js","/sample-landscape.jpg");
SHELL.push("/vendor/lensfun/profiles.js","/lens-profiles.js");
SHELL.push("/mask-drawing.js","/mask-refinement.js","/mask-range.js","/mask-raster.js");
SHELL.push("/panorama.js","/panorama-worker.js","/panorama-export.js","/photo-scratch.js");
SHELL.push("/selection.js","/region-selection.js","/patch-repair.js","/selection-worker.mjs");
const EDITOR_PATHS = new Set(["/", "/index.html", "/offline.html"]);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL_CACHE)
    .then(cache => cache.addAll(SHELL.map(path => new Request(path, {cache:"reload"}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key =>
      (key.startsWith("grain-shell-") && key !== SHELL_CACHE) ||
      (key.startsWith("grain-people-") && key !== PEOPLE_CACHE) || key === "grain-v1")
      .map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function readiness(){
  const shell = await caches.open(SHELL_CACHE);
  const raw = await caches.open(RAW_CACHE);
  const shellReady = (await Promise.all(SHELL.map(path => shell.match(path)))).every(Boolean);
  const rawReady = (await Promise.all(RAW.map(path => raw.match(path)))).every(Boolean);
  return {shellReady, rawReady};
}

self.addEventListener("message", event => {
  if (!["GRAIN_OFFLINE_STATUS", "GRAIN_CACHE_RAW"].includes(event.data && event.data.type)) return;
  const reply = payload => { if (event.ports[0]) event.ports[0].postMessage(payload); };
  event.waitUntil((async () => {
    try {
      if (event.data.type === "GRAIN_CACHE_RAW") {
        const cache = await caches.open(RAW_CACHE);
        await cache.addAll(RAW.map(path => new Request(path, {cache:"reload"})));
      }
      reply({ok:true, ...await readiness()});
    } catch (error) {
      reply({ok:false, error:"Could not save offline files. Check your connection and available storage."});
    }
  })());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Authentication and account state always come from the server. In
  // particular, never cache '/' because its response varies with the cookie.
  if (url.pathname.startsWith("/api/")) return;

  if (event.request.mode === "navigate") {
    if (!EDITOR_PATHS.has(url.pathname)) return;
    event.respondWith(fetch(event.request).catch(async () => {
      const shell = await caches.open(SHELL_CACHE);
      return await shell.match("/offline.html") || new Response(
        "Open grain online once before using it offline.",
        {status:503, headers:{"Content-Type":"text/plain; charset=utf-8"}});
    }));
    return;
  }

  const isRaw = RAW.includes(url.pathname);
  const peopleHash = PEOPLE_ASSETS.get(url.pathname);
  if (!isRaw && !peopleHash && !SHELL.includes(url.pathname)) return;
  // Explicit allowlists exclude login/signup HTML and any future user data.
  const operation = (async () => {
    const cache = await caches.open(peopleHash ? PEOPLE_CACHE : isRaw ? RAW_CACHE : SHELL_CACHE);
    const hit = await cache.match(url.pathname);
    if (hit) return hit;
    const response = await fetch(event.request);
    if (response.ok){
      if (peopleHash){
        const digest = await crypto.subtle.digest("SHA-256",await response.clone().arrayBuffer());
        const hex = Array.from(new Uint8Array(digest),byte => byte.toString(16).padStart(2,"0")).join("");
        if (hex !== peopleHash) return new Response("Model asset checksum mismatch",{status:502});
      }
      try { await cache.put(url.pathname, response.clone()); }
      catch (error){ if (!peopleHash) throw error; } // Online inference can run with a full offline cache.
    }
    return response;
  })();
  event.respondWith(operation);
  event.waitUntil(operation.then(() => {}, () => {}));
});
