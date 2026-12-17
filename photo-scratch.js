"use strict";

// The callback owns its intermediate Files. An independent encoded Blob can
// be returned to the caller; scratch File references expire with the callback.
const photoScratchRoot = "grain-output-work";

async function reapPhotoScratch(directory){
  for await(const [name,handle] of directory.entries()){
    if(handle.kind!=="directory" || !/^job-[a-f0-9-]{36}$/.test(name)) continue;
    await navigator.locks.request(photoScratchRoot+"/"+name,{ifAvailable:true},async lock=>{
      if(lock) await directory.removeEntry(name,{recursive:true}).catch(()=>{});
    });
  }
}

async function withLocalPhotoScratch(check,action){
  check();
  let parent;
  if(typeof navigator!=="undefined" && navigator.storage?.getDirectory && navigator.locks?.request){
    try {
      const root=await navigator.storage.getDirectory();
      parent=await root.getDirectoryHandle(photoScratchRoot,{create:true});
    }catch(error){
      if(!["NotAllowedError","SecurityError","NotSupportedError"].includes(error.name)) throw error;
    }
  }
  const used=new Set();
  function validateName(name){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) || used.has(name)) throw new Error("Temporary file name is invalid or in use.");
    used.add(name);
  }
  if(!parent){
    const store={async writeFile(name,write){
      check();validateName(name);
      const parts=[];
      await write({write:async data=>{check();parts.push(new Blob([data]));}});check();
      return new Blob(parts);
    }};
    const value=await action(store);check();return value;
  }
  await reapPhotoScratch(parent);check();
  const name="job-"+crypto.randomUUID();
  return navigator.locks.request(photoScratchRoot+"/"+name,async()=>{
    check();
    const directory=await parent.getDirectoryHandle(name,{create:true});
    try {
      const store={async writeFile(filename,write){
        check();validateName(filename);
        const handle=await directory.getFileHandle(filename,{create:true}), stream=await handle.createWritable();
        try {
          await write({write:async data=>{check();await stream.write(data);}});check();
          await stream.close();
        }catch(error){await stream.abort().catch(()=>{});throw error;}
        check();return handle.getFile();
      }};
      const value=await action(store);check();return value;
    }catch(error){
      if(error.name==="QuotaExceededError")throw new Error("Browser storage is full while preparing original pixels. Free local storage and try again.");
      throw error;
    }finally{
      // A browser crash also drops its lock. The next launch can then reap the directory.
      await parent.removeEntry(name,{recursive:true}).catch(()=>{});
    }
  });
}

if(typeof window!=="undefined"){
  window.addEventListener("load",async()=>{
    if(!navigator.storage?.getDirectory || !navigator.locks?.request) return;
    try {
      const root=await navigator.storage.getDirectory();
      await reapPhotoScratch(await root.getDirectoryHandle(photoScratchRoot));
    }catch(error){ /* No prior job, or origin-private storage is unavailable. */ }
  });
}
