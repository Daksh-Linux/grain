"use strict";
importScripts("/panorama.js");
self.onmessage = event => {
  try { self.postMessage({result:GrainPanorama.align(event.data.a,event.data.b,event.data.direction)}); }
  catch (error){ self.postMessage({error:error.message}); }
};
