"use strict";

// All frame samples below use linear sRGB with 65535 as scene white.
const bracketDecodeSRGB = Uint16Array.from({length:256},(_,i) => {
  const n = i/255;
  return Math.round(65535*(n<=0.04045 ? n/12.92 : ((n+0.055)/1.055)**2.4));
});
function bracketY(rgb,i){ return (rgb[i]*0.2126+rgb[i+1]*0.7152+rgb[i+2]*0.0722)/65535; }
function bracketLevels(frame){
  let w=frame.w,h=frame.h,values=new Float32Array(w*h);
  for (let i=0;i<values.length;i++) values[i]=Math.log(0.003+bracketY(frame.rgb,3*i));
  const levels = [{w,h,values}];
  while (Math.max(w,h)>100 && Math.min(w,h)>24){
    const nextW=Math.floor(w/2),nextH=Math.floor(h/2),next=new Float32Array(nextW*nextH);
    for(let y=0;y<nextH;y++) for(let x=0;x<nextW;x++){
      const i=2*y*w+2*x;next[y*nextW+x]=(values[i]+values[i+1]+values[i+w]+values[i+w+1])/4;
    }
    levels.push({w:nextW,h:nextH,values:next});w=nextW;h=nextH;values=next;
  }
  return levels;
}
function bracketCorrelation(a,b,dx,dy){
  const step=Math.max(1,Math.floor(Math.max(a.w,a.h)/120));
  let n=0,sx=0,sy=0,sxx=0,syy=0,sxy=0;
  for(let y=Math.max(0,-dy);y<Math.min(a.h,b.h-dy);y+=step){
    for(let x=Math.max(0,-dx);x<Math.min(a.w,b.w-dx);x+=step){
      const u=a.values[y*a.w+x],v=b.values[(y+dy)*b.w+x+dx];
      sx+=u;sy+=v;sxx+=u*u;syy+=v*v;sxy+=u*v;n++;
    }
  }
  const varX=n*sxx-sx*sx,varY=n*syy-sy*sy,minimum=n*n*1e-7;
  if(n<32 || varX<=minimum || varY<=minimum) return -1;
  return (n*sxy-sx*sy)/Math.sqrt(varX*varY);
}
function bracketTranslation(reference,other){
  let dx=0,dy=0,score=-1;
  for(let level=reference.length-1;level>=0;level--){
    const a=reference[level],b=other[level],limit=Math.max(2,Math.ceil(Math.max(a.w,a.h)*0.05));
    dx*=2;dy*=2;
    const cx=dx,cy=dy,range=level===reference.length-1?limit:2;
    let best=-Infinity;
    for(let y=Math.max(-limit,cy-range);y<=Math.min(limit,cy+range);y++){
      for(let x=Math.max(-limit,cx-range);x<=Math.min(limit,cx+range);x++){
        const quality=bracketCorrelation(a,b,x,y),preference=quality-1e-7*(Math.abs(x)+Math.abs(y));
        if(preference>best){best=preference;score=quality;dx=x;dy=y;}
      }
    }
  }
  if(score<0.55) throw new Error("Could not align these frames. Use the same static scene, or disable alignment for tripod shots.");
  return {dx,dy};
}
function estimateBracketEV(ref,frame,shift){
  const ratios=[],step=Math.max(1,Math.round(Math.max(ref.w,ref.h)/90));
  for(let y=Math.max(0,-shift.dy);y<Math.min(ref.h,frame.h-shift.dy);y+=step){
    for(let x=Math.max(0,-shift.dx);x<Math.min(ref.w,frame.w-shift.dx);x+=step){
      const a=bracketY(ref.rgb,3*(y*ref.w+x)),b=bracketY(frame.rgb,3*((y+shift.dy)*frame.w+x+shift.dx));
      if(a>0.004 && b>0.004 && a<0.8 && b<0.8) ratios.push(Math.log2(b/a));
    }
  }
  if(ratios.length<12) throw new Error("Too little shared detail to measure exposure. Enter a relative EV for each source.");
  ratios.sort((a,b)=>a-b);return ratios[Math.floor(ratios.length/2)];
}
function mergeBracket(frames,alignment=true){
  const ref=frames[0];
  if(frames.length<2 || frames.length>5 || !ref || frames.some(f=>f.w!==ref.w || f.h!==ref.h || f.rgb.length!==f.w*f.h*3))
    throw new Error("Choose two to five frames with matching dimensions.");
  const baseLevels=alignment?bracketLevels(ref):null;
  const shifts=frames.map((f,i)=>i && alignment?bracketTranslation(baseLevels,bracketLevels(f)):{dx:0,dy:0});
  const firstKnown=frames.findIndex(f=>Number.isFinite(f.ev));
  const anchor=firstKnown<0?0:firstKnown;
  const evs=frames.map((f,i)=>{
    if(Number.isFinite(f.ev)) return f.ev;
    const relative={dx:shifts[i].dx-shifts[anchor].dx,dy:shifts[i].dy-shifts[anchor].dy};
    return (frames[anchor].ev || 0)+(i===anchor?0:estimateBracketEV(frames[anchor],f,relative));
  });
  if(Math.max(...evs)-Math.min(...evs)<0.25) throw new Error("The exposures differ by less than ¼ EV. Choose a bracket or enter its relative EVs.");
  const gains=bracketGains(evs);
  const left=Math.max(...shifts.map(s=>-s.dx)),top=Math.max(...shifts.map(s=>-s.dy));
  const w=ref.w-left-Math.max(...shifts.map(s=>s.dx)),h=ref.h-top-Math.max(...shifts.map(s=>s.dy));
  if(w<1 || h<1) throw new Error("The aligned frames do not overlap.");
  const rgba=new Uint8ClampedArray(w*h*4);
  const rgbe=fuseBracketRows(frames,shifts,gains,left,top,w,h,rgba);
  return {w,h,rgba,rgbe,shifts,evs};
}

function bracketGains(evs){
  const sorted=[...evs].sort((a,b)=>a-b);
  const middle=(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
  return evs.map(value=>2**(value-middle));
}

function fuseBracketRows(frames,shifts,gains,left,top,w,h,rgba){
  const rgbe=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    let red=0,green=0,blue=0,total=0,bestWeight=-1,backupR=0,backupG=0,backupB=0;
    for(let j=0;j<frames.length;j++){
      const f=frames[j],i=3*((top+y+shifts[j].dy)*f.w+left+x+shifts[j].dx);
      const r=f.rgb[i]/65535,g=f.rgb[i+1]/65535,b=f.rgb[i+2]/65535;
      const peak=Math.max(r,g,b),gain=gains[j];
      const tri=1-Math.abs(2*Math.sqrt(peak)-1),weight=peak>=0.995 || peak<=0.001?0:tri*tri;
      total+=weight;red+=weight*r/gain;green+=weight*g/gain;blue+=weight*b/gain;
      // Prefer the shortest exposure when every frame clips, or the longest in black.
      const reserve=peak>0.5?1/gain:gain;
      if(reserve>bestWeight){bestWeight=reserve;backupR=r/gain;backupG=g/gain;backupB=b/gain;}
    }
    const i=4*(y*w+x);
    if(total>0){red/=total;green/=total;blue/=total;}else{red=backupR;green=backupG;blue=backupB;}
    const peak=Math.max(red,green,blue),shoulder=1+peak;
    if(peak>1e-20){
      const exponent=Math.floor(Math.log2(peak))+1,scale=2**(8-exponent);
      rgbe[i]=Math.floor(red*scale);rgbe[i+1]=Math.floor(green*scale);rgbe[i+2]=Math.floor(blue*scale);rgbe[i+3]=exponent+128;
    }
    if(rgba){
      for(let k=0;k<3;k++){
        const n=(k===0?red:k===1?green:blue)/shoulder;
        rgba[i+k]=255*(n<=0.0031308?12.92*n:1.055*n**(1/2.4)-0.055);
      }
      rgba[i+3]=255;
    }
  }
  return rgbe;
}

function radianceHeader(w,h){
  return "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\nPRIMARIES=0.640 0.330 0.300 0.600 0.150 0.060 0.3127 0.3290\n\n-Y "+h+" +X "+w+"\n";
}

function radianceRows(w,h,rgbe){
  // Radiance's planar RLE scanline marker reserves a 15-bit width.
  if(w<8 || w>32767) return rgbe;
  const bytes=new Uint8Array(h*(4+4*(w+Math.ceil(w/128))));
  let i=0;
  for(let y=0;y<h;y++){
    bytes.set([2,2,w>>>8,w&255],i);i+=4;
    for(let c=0;c<4;c++) for(let x=0;x<w;){
      const count=Math.min(128,w-x);bytes[i++]=count;
      for(let k=0;k<count;k++,x++) bytes[i++]=rgbe[4*(y*w+x)+c];
    }
  }
  return bytes;
}

function radianceFile({w,h,rgbe}){
  return new Blob([radianceHeader(w,h),radianceRows(w,h,rgbe)],{type:"application/octet-stream"});
}

if(typeof WorkerGlobalScope!=="undefined" && self instanceof WorkerGlobalScope){
  self.onmessage=async ({data})=>{
    try {
      if(data.original){
        let acknowledged;
        self.onmessage=()=>{acknowledged();};
        const write=(bytes,done,total)=>new Promise(resolve=>{
          acknowledged=resolve;self.postMessage({bytes,done,total},[bytes.buffer]);
        });
        const result=await writeOriginalHDR(data.sources,data.plan,write,()=>{});
        self.postMessage({complete:result});return;
      }
      const result=mergeBracket(data.frames,data.align);
      self.postMessage(result,[result.rgba.buffer,result.rgbe.buffer]);
    }catch(error){self.postMessage({error:error.message});}
  };
}

async function bracketFrame(photo,limit,ev,check){
  const source=await dbGet("sources",photo.id); check();
  if(!source?.blob) throw new Error("The original for "+photo.name+" is unavailable.");
  function frame(width,height){
    const scale=Math.min(1,limit/Math.max(width,height)),w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
    return {w,h,ev,rgb:new Uint16Array(w*h*3)};
  }
  if(photo.raw){
    return withRAW(source.blob,async ({M,w,h,colors})=>{
      check();
      const out=frame(w,h),heap=M.HEAPU16,start=M._grain_data()>>>1;
      for(let y=0;y<out.h;y++){
        if(y%128===0){await new Promise(resolve=>setTimeout(resolve,0));check();}
        const y0=Math.floor(y*h/out.h),y1=Math.max(y0+1,Math.floor((y+1)*h/out.h));
        for(let x=0;x<out.w;x++){
          const x0=Math.floor(x*w/out.w),x1=Math.max(x0+1,Math.floor((x+1)*w/out.w));
          let r=0,g=0,b=0;const count=(x1-x0)*(y1-y0);
          for(let sy=y0;sy<y1;sy++) for(let sx=x0;sx<x1;sx++){
            const i=start+(sy*w+sx)*colors;r+=heap[i];g+=heap[i+Math.min(1,colors-1)];b+=heap[i+Math.min(2,colors-1)];
          }
          const j=(y*out.w+x)*3;out.rgb[j]=r/count;out.rgb[j+1]=g/count;out.rgb[j+2]=b/count;
        }
      }
      return out;
    });
  }
  const bm=await decodeLDR(source.blob);
  try{
    check();const out=frame(bm.width,bm.height),canvas=new OffscreenCanvas(out.w,out.h);
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(bm,0,0,out.w,out.h);
    const bytes=ctx.getImageData(0,0,out.w,out.h).data;
    for(let src=0,dst=0;src<bytes.length;src+=4){
      if(bytes[src+3]!==255) throw new Error("Bracket merge requires opaque photos.");
      out.rgb[dst++]=bracketDecodeSRGB[bytes[src]];out.rgb[dst++]=bracketDecodeSRGB[bytes[src+1]];out.rgb[dst++]=bracketDecodeSRGB[bytes[src+2]];
    }
    return out;
  }finally{bm.close();}
}

async function withOriginalLinearPixels(photo,check,consume){
  check();
  const source=await dbGet("sources",photo.id);check();
  if(!source?.blob) throw new Error("The original for "+photo.name+" is unavailable.");
  function reader(width,height,read){
    if(!Number.isSafeInteger(width*height*6) || width<1 || height<1) throw new Error("The original has invalid pixel dimensions.");
    return {width,height,readRect(x,y,w,h){
      check();
      if(![x,y,w,h].every(Number.isSafeInteger) || x<0 || y<0 || w<1 || h<1 || x+w>width || y+h>height)
        throw new Error("The requested rectangle is outside the original.");
      return read(x,y,w,h);
    }};
  }
  try{
    if(photo.raw){
      return await withRAW(source.blob,async ({M,w,h,colors})=>{
        check();
        const heap=M.HEAPU16,start=M._grain_data()/2;
        if(M._grain_bits()!==16 || !Number.isInteger(start) || start<0 ||
           !Number.isInteger(colors) || colors<1 || start+w*h*colors>heap.length)
          throw new Error("The RAW decoder did not return a complete 16-bit original.");
        return consume(reader(w,h,(x,y,width,height)=>{
          const rows=new Uint16Array(width*height*3);
          for(let row=0;row<height;row++){
            const src=start+((y+row)*w+x)*colors,dst=row*width*3;
            if(colors===3) rows.set(heap.subarray(src,src+width*3),dst);
            else for(let px=0;px<width;px++) for(let c=0;c<3;c++)
              rows[dst+px*3+c]=heap[src+px*colors+Math.min(c,colors-1)];
          }
          return rows;
        }));
      },{full:true});
    }
    const bitmap=await decodeLDR(source.blob,{full:true});
    try{
      check();
      return await consume(reader(bitmap.width,bitmap.height,(x,y,w,h)=>{
        const out=new Uint16Array(w*h*3);
        // Read native pixels 1:1, even on browsers with narrower maximum canvas sizes.
        for(let top=0;top<h;top+=512) for(let left=0;left<w;left+=2048){
          const tw=Math.min(2048,w-left),th=Math.min(512,h-top),tile=new OffscreenCanvas(tw,th);
          try{
            const ctx=tile.getContext("2d",{willReadFrequently:true});
            if(!ctx) throw new Error("The browser could not allocate the original-image tile.");
            ctx.drawImage(bitmap,x+left,y+top,tw,th,0,0,tw,th);
            const data=ctx.getImageData(0,0,tw,th).data;
            for(let row=0;row<th;row++){
              let dst=3*((top+row)*w+left);
              for(let i=4*row*tw,end=i+4*tw;i<end;i+=4){
                if(data[i+3]!==255) throw new Error("Bracket merge requires opaque photos.");
                out[dst++]=bracketDecodeSRGB[data[i]];out[dst++]=bracketDecodeSRGB[data[i+1]];out[dst++]=bracketDecodeSRGB[data[i+2]];
              }
            }
          }finally{tile.width=tile.height=1;}
        }
        return out;
      }));
    }finally{bitmap.close();}
  }catch(error){
    if(error instanceof RangeError || error.name==="RuntimeError")
      throw new Error("This browser could not allocate the full original for "+photo.name+". Use a device with more memory, or explicitly save the preview-size HDR.");
    throw error;
  }
}

async function stageOriginalBracket(photos,store,check,progress){
  const sources=[];
  for(const [index,photo] of photos.entries()){
    check();progress("Decoding original "+(index+1)+" / "+photos.length+" · "+photo.name);
    await withOriginalLinearPixels(photo,check,async pixels=>{
      const {width:w,height:h}=pixels;
      if(sources.length && (w!==sources[0].w || h!==sources[0].h))
        throw new Error("Original bracket dimensions differ ("+sources[0].w+" × "+sources[0].h+" and "+w+" × "+h+"). Choose matching camera frames.");
      const rows=Math.max(1,Math.floor(2*1024*1024/(6*w)));
      const blob=await store.writeFile("source-"+index,async writer=>{
        for(let y=0;y<h;y+=rows){
          check();await writer.write(pixels.readRect(0,y,w,Math.min(rows,h-y)));
          // Browser memory-backed scratch can return immediately; let cancellation run.
          if((Math.floor(y/rows)&3)===0)await new Promise(resolve=>setTimeout(resolve,0));
        }
      });
      if(blob.size!==w*h*6) throw new Error("Incomplete temporary original for "+photo.name+".");
      sources.push({w,h,blob});
    });
  }
  return sources;
}

async function sourceRows(source,y,count,check){
  check();
  const bytes=await source.blob.slice(6*y*source.w,6*(y+count)*source.w).arrayBuffer();check();
  if(bytes.byteLength!==6*count*source.w) throw new Error("An original-image strip was incomplete.");
  return new Uint16Array(bytes);
}

// A preview translation can represent several native pixels. Refine around
// its mapped position using three native-resolution texture strips.
async function refineOriginalShift(ref,other,dx,dy,rx,ry,check){
  if(!rx && !ry) return {dx,dy};
  const x0=Math.max(0,-dx+rx),x1=Math.min(ref.w,other.w-dx-rx);
  const y0=Math.max(0,-dy+ry),y1=Math.min(ref.h,other.h-dy-ry),height=Math.min(8,y1-y0);
  if(height<1 || x1-x0<8) return {dx,dy};
  const step=Math.max(1,Math.floor((x1-x0)/120)),bands=[];
  for(const f of [0.18,0.5,0.82]){
    const y=y0+Math.round((y1-y0-height)*f);
    const [a,b]=await Promise.all([sourceRows(ref,y,height,check),sourceRows(other,y+dy-ry,height+2*ry,check)]);
    const la=new Float32Array(a.length/3),lb=new Float32Array(b.length/3);
    for(let i=0;i<la.length;i++)la[i]=Math.log(0.003+bracketY(a,3*i));
    for(let i=0;i<lb.length;i++)lb[i]=Math.log(0.003+bracketY(b,3*i));
    bands.push({a:la,b:lb});
  }
  let best=-Infinity,shift={dx,dy};
  for(let iy=-ry;iy<=ry;iy++) for(let ix=-rx;ix<=rx;ix++){
    check();
    let n=0,sx=0,sy=0,sxx=0,syy=0,sxy=0;
    for(const {a,b} of bands) for(let y=0;y<height;y++) for(let x=x0;x<x1;x+=step){
      const u=a[y*ref.w+x],v=b[(y+ry+iy)*other.w+x+dx+ix];
      n++;sx+=u;sy+=v;sxx+=u*u;syy+=v*v;sxy+=u*v;
    }
    const vx=n*sxx-sx*sx,vy=n*syy-sy*sy;
    if(n<32 || vx<=1e-7*n*n || vy<=1e-7*n*n)continue;
    const score=(n*sxy-sx*sy)/Math.sqrt(vx*vy)-1e-7*(Math.abs(ix)+Math.abs(iy));
    if(score>best && score>=0.55){best=score;shift={dx:dx+ix,dy:dy+iy};}
  }
  return shift;
}

async function writeOriginalHDR(sources,plan,write,check){
  const source=sources[0];
  if(!source || sources.length!==plan.shifts.length || sources.length!==plan.evs.length ||
     sources.some(f=>f.w!==source.w || f.h!==source.h)) throw new Error("Original dimensions or exposure plan do not match.");
  const sx=source.w/plan.previewW,sy=source.h/plan.previewH,shifts=[];
  for(let i=0;i<sources.length;i++){
    const dx=Math.round(plan.shifts[i].dx*sx),dy=Math.round(plan.shifts[i].dy*sy);
    const rx=sx>1?Math.ceil(sx/2):0,ry=sy>1?Math.ceil(sy/2):0;
    shifts.push(plan.align && i?await refineOriginalShift(source,sources[i],dx,dy,rx,ry,check):{dx,dy});
  }
  const left=Math.max(...shifts.map(s=>-s.dx)),top=Math.max(...shifts.map(s=>-s.dy));
  const w=source.w-left-Math.max(...shifts.map(s=>s.dx)),h=source.h-top-Math.max(...shifts.map(s=>s.dy));
  if(w<1 || h<1)throw new Error("The original frames have no common overlap.");
  const gains=bracketGains(plan.evs),local=shifts.map(s=>({dx:s.dx,dy:0}));
  // Bound the number of simultaneously decoded rows across the whole bracket.
  const rows=Math.max(1,Math.min(128,Math.floor(8*1024*1024/(source.w*6*sources.length+w*9))));
  check();await write(new TextEncoder().encode(radianceHeader(w,h)),0,h);
  for(let y=0;y<h;y+=rows){
    check();const count=Math.min(rows,h-y),frames=[];
    for(let j=0;j<sources.length;j++)
      frames.push({w:source.w,rgb:await sourceRows(sources[j],top+y+shifts[j].dy,count,check)});
    const pixels=fuseBracketRows(frames,local,gains,left,0,w,count);
    check();await write(radianceRows(w,count,pixels),y+count,h);
  }
  check();return {w,h,shifts};
}

function runOriginalHDRWorker(sources,plan,writer,signal,check,progress){
  return new Promise((resolve,reject)=>{
    const worker=new Worker("/compare-merge.js");
    let finished=false;
    function stop(error,value){
      if(finished)return;
      finished=true;worker.terminate();signal.removeEventListener("abort",cancel);
      if(error) reject(error);else resolve(value);
    }
    const cancel=()=>stop(new DOMException("HDR export cancelled","AbortError"));
    if(signal.aborted){cancel();return;}
    signal.addEventListener("abort",cancel,{once:true});
    worker.onmessage=async ({data})=>{
      try{
        check();
        if(data.error)throw new Error(data.error);
        if(data.complete){stop(null,data.complete);return;}
        await writer.write(data.bytes);check();
        if(finished)return;
        progress("Writing original HDR · "+Math.round(100*data.done/data.total)+"%");
        worker.postMessage({next:true});
      }catch(error){stop(error);}
    };
    worker.onerror=event=>stop(new Error(event.message || "The original HDR renderer stopped."));
    worker.onmessageerror=()=>stop(new Error("The browser could not read the temporary original frames."));
    try{worker.postMessage({original:true,sources,plan});}catch(error){stop(error);}
  });
}

async function exportOriginalBracket(photos,plan,fileHandle,signal,check,progress){
  const verify=()=>{check();if(signal.aborted)throw new DOMException("HDR export cancelled","AbortError");};
  return withLocalPhotoScratch(verify,async store=>{
    const sources=await stageOriginalBracket(photos,store,verify,progress);verify();
    progress("Refining alignment at original resolution…");
    // File-system saves commit at close(). Other browsers collect the output
    // stream into their own downloadable Blob, without a full-frame JS allocation.
    const channel=fileHandle?null:new TransformStream();
    const resultBlob=channel?new Response(channel.readable,{headers:{"Content-Type":"application/octet-stream"}}).blob():null;
    if(resultBlob)resultBlob.catch(()=>{});
    const writer=fileHandle?await fileHandle.createWritable():channel.writable.getWriter();
    try{
      verify();
      const result=await runOriginalHDRWorker(sources,plan,writer,signal,verify,progress);
      verify();await writer.close();
      const blob=resultBlob?await resultBlob:null;verify();
      return {...result,blob};
    }catch(error){
      await writer.abort().catch(()=>{});throw error;
    }finally{if(channel)writer.releaseLock();}
  });
}

async function saveDerivedPNG({blob,name,w,h},check){
  const account=db,generation=libraryGeneration;
  check();requireCurrentLibrary(account,generation);
  if(blob.type!=="image/png" || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w<1 || h<1)
    throw new Error("The derived PNG is invalid.");
  const bitmap=await createImageBitmap(blob);
  let thumb;
  try{
    if(bitmap.width!==w || bitmap.height!==h) throw new Error("The derived PNG dimensions changed.");
    thumb=await thumbFromBitmap(bitmap);
  }finally{bitmap.close();}
  check();requireCurrentLibrary(account,generation);
  const id=newId(),entry={id,name,w,h,raw:false,exif:{},added:new Date().toISOString(),thumb};
  // add() turns a duplicate key into a transaction-wide failure. Catalog
  // metadata, original PNG and initial edit record must arrive together.
  await dbAtomic(["sources","photos","edits"],tx=>{
    tx.objectStore("sources").add({id,blob:new File([blob],name,{type:"image/png"})});
    tx.objectStore("photos").add(entry);
    tx.objectStore("edits").add({id,...freshEdits(null)});
  });
  requireCurrentLibrary(account,generation);
  if(!images.some(photo=>photo.id===id)) images.unshift(entry);
  paintStrip();check();return entry;
}

function initCompareMerge(){
  const actions=$("#presentation-actions"),buttons=document.createElement("span");
  buttons.className="tool-actions";
  buttons.innerHTML='<button type="button" data-compare>Compare photos</button><button type="button" data-merge>Merge to HDR</button>';
  actions.append(buttons);
  const dialog=document.createElement("dialog");dialog.id="compare-merge-dialog";dialog.setAttribute("aria-labelledby","cm-title");
  dialog.innerHTML=`
    <header class="project-heading"><h2 id="cm-title"></h2><button class="project-close" type="button" data-close aria-label="Close comparison or HDR merge">×</button></header>
    <section class="project-group" aria-labelledby="cm-input-title">
      <h3 id="cm-input-title">Source photos</h3>
      <p data-help></p>
      <div data-selectors></div>
      <div class="tool-actions" data-settings><button type="button" data-add>Add source</button>
        <label>Preview long edge (px)<select data-size><option>1024</option><option selected>1600</option><option>2048</option></select></label>
        <label><input type="checkbox" data-align checked> Align translation</label>
      </div>
      <button class="project-primary" type="button" data-run></button>
    </section>
    <p data-message role="status"></p>
    <div class="tool-actions" data-inspect hidden role="group" aria-label="Linked comparison view">
      <label>Linked zoom <select data-zoom><option value="1">Fit</option><option value="2">2×</option><option value="4">4×</option></select></label>
      <label>Horizontal <input data-pan-x type="range" min="0" max="100" value="50"></label>
      <label>Vertical <input data-pan-y type="range" min="0" max="100" value="50"></label>
    </div>
    <div data-result></div>
    <div class="tool-actions project-results" data-output hidden role="group" aria-label="Save HDR output"><button type="button" class="project-primary" data-hdr-original>Save original-size HDR</button><button type="button" data-hdr>Save preview-size HDR</button><button type="button" data-store>Add preview PNG to library</button><button type="button" data-cancel-hdr hidden>Cancel HDR export</button></div>`;
  document.body.append(dialog);
  const find=s=>dialog.querySelector(s),selectors=find("[data-selectors]"),result=find("[data-result]");
  const run=find("[data-run]"),close=find("[data-close]"),message=find("[data-message]");
  const add=find("[data-add]"),store=find("[data-store]"),output=find("[data-output]"),inspect=find("[data-inspect]");
  let session=null;
  function owns(s){return session===s && db===s.db && libraryGeneration===s.generation;}
  function check(s){if(!owns(s)||s.closed) throw new DOMException("Cancelled","AbortError");}
  function clearResult(s){
    for(const url of s.urls) URL.revokeObjectURL(url);
    s.urls=[];s.png=s.hdr=s.plan=null;s.saved=false;
    result.replaceChildren();output.hidden=inspect.hidden=true;message.textContent="";
  }
  function addImage(s,blob,name){
    const figure=document.createElement("figure"),box=document.createElement("div"),img=document.createElement("img"),caption=document.createElement("figcaption");
    const url=URL.createObjectURL(blob);s.urls.push(url);box.className="cm-photo";
    img.src=url;img.alt=name;caption.textContent=name;box.append(img);figure.append(box,caption);result.append(figure);
    return img.decode();
  }
  function addSource(s){
    const row=document.createElement("div");row.className="cm-source";
    const no=selectors.children.length+1,select=document.createElement("select");
    select.setAttribute("aria-label","Source photo "+no);select.append(new Option("Choose source "+no,""));
    for(const [i,photo] of s.photos.entries()) select.append(new Option((i+1)+". "+photo.name,photo.id));
    const sourceLabel=document.createElement("label"),caption=document.createElement("span");
    sourceLabel.className="source-choice";caption.className="source-caption";
    sourceLabel.append(caption,select);row.append(sourceLabel);
    if(s.merge){
      const label=document.createElement("label"),input=document.createElement("input");
      label.textContent="Relative EV ";input.type="number";input.placeholder="Auto";input.min="-12";input.max="12";input.step="0.1";
      label.append(input);row.append(label);
      if(no>2){const remove=document.createElement("button");remove.textContent="Remove";remove.type="button";
        remove.onclick=()=>{row.remove();clearResult(s);sync(s);};row.append(remove);}
    }
    selectors.append(row);clearResult(s);sync(s);
  }
  function sync(s){
    const busy=!!s.work || s.closed,rows=[...selectors.children];
    rows.forEach((row,index)=>{
      const name="Source "+(index+1),select=row.querySelector("select");
      row.querySelector(".source-caption").textContent=name;
      select.setAttribute("aria-label",name+" photo");select.options[0].textContent="Choose a photo";
      const ev=row.querySelector("input"),remove=row.querySelector("button");
      if(ev)ev.setAttribute("aria-label",name+" relative EV");
      if(remove)remove.setAttribute("aria-label","Remove "+name.toLowerCase());
    });
    const ids=rows.map(row=>row.querySelector("select").value);
    run.disabled=busy || ids.some(id=>!id) || new Set(ids).size!==ids.length;
    add.disabled=busy || rows.length>=Math.min(5,s.photos.length);
    for(const field of dialog.querySelectorAll("[data-selectors] input,[data-selectors] select,[data-selectors] button,[data-size],[data-align]")) field.disabled=busy;
    store.disabled=busy || s.saved || !s.png;
    find("[data-hdr]").disabled=busy || !s.hdr;
    find("[data-hdr-original]").disabled=busy || !s.plan;
    find("[data-cancel-hdr]").hidden=!s.originalAbort;
  }
  function selectRows(s){
    return [...selectors.children].map(row=>{
      const id=row.querySelector("select").value,input=row.querySelector("input"),ev=input?.value?Number(input.value):null;
      if(ev!==null && (!Number.isFinite(ev) || Math.abs(ev)>12)) throw new Error("Relative EV must be between −12 and +12.");
      const photo=s.photos.find(p=>p.id===id);if(!photo) throw new Error("Choose a source photo in each row.");
      return {photo,ev};
    });
  }
  function restoreView(s){
    if(!owns(s) || !s.start || current?.id!==s.start.id) return;
    Object.assign(grainViewport,s.view);drawPreview();
  }
  async function compare(s,rows){
    const frames=[];
    try{
      for(const {photo} of rows){
        message.textContent="Rendering "+photo.name+"…";
        if(current?.id!==photo.id) await loadImage(photo);
        check(s);if(current?.id!==photo.id) throw new Error("The source changed during comparison.");
        const {blob}=await exportPhoto({returnFile:true,resolution:"working",format:"image/png"});
        check(s);frames.push([photo,blob]);
      }
    }finally{
      if(owns(s) && s.start && images.some(p=>p.id===s.start.id)){
        if(current?.id!==s.start.id) await loadImage(s.start);
        restoreView(s);
      }
    }
    check(s);
    await Promise.all(frames.map(([photo,blob])=>addImage(s,blob,photo.name)));check(s);
    inspect.hidden=false;message.textContent="Edited working previews";
  }
  async function bracket(s,rows){
    const frames=[];
    for(const {photo,ev} of rows){
      message.textContent="Reading "+photo.name+"…";
      frames.push(await bracketFrame(photo,Number(find("[data-size]").value),ev,()=>check(s))); check(s);
    }
    const previewW=frames[0].w,previewH=frames[0].h,align=find("[data-align]").checked;
    message.textContent="Aligning and merging exposures…";
    const worker=new Worker("/compare-merge.js");
    const merged=await new Promise((resolve,reject)=>{
      s.cancelWorker=()=>{worker.terminate();reject(new DOMException("Cancelled","AbortError"));};
      worker.onmessage=({data})=>{worker.terminate();s.cancelWorker=null;data.error?reject(new Error(data.error)):resolve(data);};
      worker.onerror=event=>{worker.terminate();s.cancelWorker=null;reject(new Error(event.message || "Merge worker failed."));};
      worker.postMessage({frames,align},frames.map(f=>f.rgb.buffer));
    });
    check(s);const canvas=document.createElement("canvas");canvas.width=merged.w;canvas.height=merged.h;
    try{
      const ctx=canvas.getContext("2d");ctx.putImageData(new ImageData(merged.rgba,merged.w,merged.h),0,0);
      const png=await encodeExportCanvas(canvas,"image/png");check(s);
      s.hdr=radianceFile(merged);s.png=png;s.w=merged.w;s.h=merged.h;
      s.plan={previewW,previewH,align,shifts:merged.shifts,evs:merged.evs,photos:rows.map(row=>row.photo)};
      s.name=rows[0].photo.name.replace(/\.[^.]+$/,"").slice(0,70)+"-bracket";
      await addImage(s,png,"Tone-mapped preview");check(s);
      output.hidden=false;
      message.textContent=merged.w+" × "+merged.h+" px · relative EV "+merged.evs.map(n=>n.toFixed(2)).join(", ")+" · shifts "+merged.shifts.map(v=>v.dx+","+v.dy).join(" / ");
    }finally{canvas.width=canvas.height=1;}
  }
  async function saveMerged(s){
    const entry=await saveDerivedPNG({blob:s.png,name:s.name+".png",w:s.w,h:s.h},()=>check(s));
    s.saved=true;message.textContent="Added "+entry.name+" to the library.";
  }
  function execute(s,fn){
    if(s.work || s.closed) return;
    s.work=Promise.resolve().then(fn).catch(error=>{
      if(owns(s) && !s.closed) message.textContent=error.message;
    }).finally(()=>{s.work=null;if(owns(s))sync(s);});sync(s);
  }
  async function finish(s){
    if(s.closed) return;
    s.closed=true;close.disabled=true;s.originalAbort?.abort();s.cancelWorker?.();clearResult(s);sync(s);
    await s.work;
    if(session===s){session=null;dialog.close();}
  }
  function start(merge){
    if(session || !db || imageLoading || exportBusy) return;
    const photos=catalogPhotos(images);
    if(photos.length<2){status("At least two photos must match the library filters.","err");return;}
    const view={zoom:grainViewport.zoom,panX:grainViewport.panX,panY:grainViewport.panY};
    const s={merge,photos,view,start:current,db,generation:libraryGeneration,closed:false,urls:[],work:null};session=s;
    selectors.replaceChildren();find("#cm-title").textContent=merge?"Merge to HDR":"Compare photos";
    find("[data-settings]").hidden=!merge;
    find("[data-help]").textContent=merge?"Choose 2–5 original exposures of the same static scene. Translation alignment trims borders. Auto estimates relative EV from shared detail. Save a tone-mapped 8-bit PNG or a scene-linear RGBE HDR file.":"Choose two photos to compare their saved edits. Zoom and position move together.";
    run.textContent=merge?"Preview merge":"Compare";result.className=merge?"cm-merged":"cm-pair";
    close.disabled=false;find("[data-zoom]").value="1";find("[data-pan-x]").value=find("[data-pan-y]").value="50";
    position();addSource(s);addSource(s);dialog.showModal();
  }
  function position(){
    result.style.setProperty("--cm-zoom",find("[data-zoom]").value);
    result.style.setProperty("--cm-x",find("[data-pan-x]").value+"%");result.style.setProperty("--cm-y",find("[data-pan-y]").value+"%");
  }
  selectors.addEventListener("input",()=>{if(session){clearResult(session);sync(session);}});
  for(const el of [find("[data-align]"),find("[data-size]")]) el.addEventListener("change",()=>{if(session){clearResult(session);sync(session);}});
  inspect.addEventListener("input",position);add.onclick=()=>{if(session)addSource(session);};
  run.onclick=()=>{const s=session;if(!s || run.disabled)return;clearResult(s);
    execute(s,()=>s.merge?bracket(s,selectRows(s)):compare(s,selectRows(s)));};
  store.onclick=()=>{const s=session;if(s && !store.disabled)execute(s,()=>saveMerged(s));};
  find("[data-hdr]").onclick=()=>{const s=session;if(s && owns(s) && !s.closed && s.hdr) downloadLocalBlob(s.hdr,s.name+".hdr");};
  find("[data-hdr-original]").onclick=()=>{
    const s=session;
    if(!s || !owns(s) || s.closed || s.work || !s.plan)return;
    const {photos,...plan}=s.plan,filename=s.name+"-original.hdr";
    const controller=new AbortController();s.originalAbort=controller;
    execute(s,async()=>{
      try{
        const handle=typeof window.showSaveFilePicker==="function"?await window.showSaveFilePicker({
          suggestedName:filename,types:[{description:"Radiance HDR image",accept:{"application/octet-stream":[".hdr"]}}]
        }):null;
        const progress=text=>{if(owns(s) && !s.closed)message.textContent=text;};
        const result=await exportOriginalBracket(photos,plan,handle,controller.signal,()=>check(s),progress);
        check(s);if(result.blob)downloadLocalBlob(result.blob,filename);
        progress("Saved original HDR · "+result.w+" × "+result.h+" source pixels.");
      }catch(error){
        if(error.name==="AbortError"){
          if(owns(s) && !s.closed)message.textContent="Original HDR export cancelled.";
        }else throw error;
      }finally{s.originalAbort=null;}
    });
  };
  find("[data-cancel-hdr]").onclick=()=>{session?.originalAbort?.abort();};
  close.onclick=()=>{if(session)finish(session);};
  dialog.addEventListener("cancel",event=>{event.preventDefault();if(session)finish(session);});
  for(const name of ["keydown","keyup"]) dialog.addEventListener(name,event=>event.stopPropagation());
  buttons.querySelector("[data-compare]").onclick=()=>start(false);buttons.querySelector("[data-merge]").onclick=()=>start(true);
  addEventListener("grain:library-locked",()=>{
    const s=session;if(!s)return;s.closed=true;s.originalAbort?.abort();s.cancelWorker?.();clearResult(s);session=null;selectors.replaceChildren();if(dialog.open)dialog.close();
  });
}
