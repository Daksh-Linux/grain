"use strict";

// Stage one rendered original at a time and stitch horizontal bands. Neither
// the interactive preview dimensions nor the maximum canvas width limits the PNG.
const GrainPanoramaExport = (() => {
  const bandBytes = 2 * 1024 * 1024;
  const yieldUI = () => new Promise(resolve => setTimeout(resolve,0));
  const rowsPerBand = width => Math.max(1,Math.min(64,Math.floor(bandBytes/(4*width))));

  function proxy(canvas,limit){
    const scale=Math.min(1,limit/Math.max(canvas.width,canvas.height));
    const small=document.createElement("canvas");
    small.width=Math.max(1,Math.round(canvas.width*scale));small.height=Math.max(1,Math.round(canvas.height*scale));
    const ctx=small.getContext("2d");ctx.imageSmoothingQuality="high";ctx.drawImage(canvas,0,0,small.width,small.height);
    return {small,width:canvas.width,height:canvas.height};
  }

  function cylinderBand(ctx,sourceWidth,sourceHeight,geom,row,count){
    const data=new Uint8ClampedArray(4*geom.w*count);
    const {w,h,focal}=geom;
    const theta=x=>(x+.5-w/2)/focal;
    const sourceX=x=>Math.max(0,Math.min(sourceWidth-1,sourceWidth/2-.5+focal*Math.tan(theta(x))));
    const sourceY=(y,stretch)=>Math.max(0,Math.min(sourceHeight-1,sourceHeight/2-.5+(y+.5-h/2)*stretch));
    for(let tile=0;tile<w;tile+=256){
      const last=Math.min(tile+255,w-1),t0=theta(tile),t1=theta(last);
      const far=1/Math.cos(Math.max(Math.abs(t0),Math.abs(t1)));
      const near=t0*t1<=0?1:1/Math.cos(Math.min(Math.abs(t0),Math.abs(t1)));
      const left=Math.floor(sourceX(tile)),right=Math.min(sourceWidth-1,Math.floor(sourceX(last))+1);
      const top=Math.floor(Math.min(sourceY(row,near),sourceY(row,far)));
      const end=row+count-1;
      const bottom=Math.min(sourceHeight-1,Math.floor(Math.max(sourceY(end,near),sourceY(end,far)))+1);
      const pixels=ctx.getImageData(left,top,right-left+1,bottom-top+1);
      for(let x=tile;x<=last;x++){
        const u=sourceX(x)-left,x0=Math.floor(u),fx=u-x0,x1=Math.min(pixels.width-1,x0+1);
        const stretch=1/Math.cos(theta(x));
        for(let y=0;y<count;y++){
          const v=sourceY(row+y,stretch)-top,y0=Math.floor(v),fy=v-y0,y1=Math.min(pixels.height-1,y0+1);
          const a=4*(y0*pixels.width+x0),b=4*(y0*pixels.width+x1);
          const c=4*(y1*pixels.width+x0),d=4*(y1*pixels.width+x1);
          const out=4*(y*w+x);
          for(let k=0;k<4;k++)data[out+k]=(1-fy)*((1-fx)*pixels.data[a+k]+fx*pixels.data[b+k])+
            fy*((1-fx)*pixels.data[c+k]+fx*pixels.data[d+k]);
        }
      }
    }
    return data;
  }

  async function stage(canvas,store,index,projection,fov,check){
    const geom=projection==="cylinder"?GrainPanorama.cylinderGeometry(canvas.width,canvas.height,fov):null;
    const w=geom?.w ?? canvas.width,h=geom?.h ?? canvas.height;
    const ctx=canvas.getContext("2d"),step=rowsPerBand(w);
    const pixels=await store.writeFile("panorama-"+index,async writer=>{
      for(let row=0;row<h;row+=step){
        check();
        const count=Math.min(step,h-row);
        const bytes=geom?cylinderBand(ctx,canvas.width,canvas.height,geom,row,count):ctx.getImageData(0,row,w,count).data;
        await writer.write(bytes);await yieldUI();
      }
    });
    if(pixels.size!==4*w*h)throw new Error("The staged frame is incomplete. Reopen the panorama and try again.");
    return {w,h,pixels};
  }

  function pngChunk(type,data){
    const header=new Uint8Array(8),tail=new Uint8Array(4);
    new DataView(header.buffer).setUint32(0,data.length);
    let crc=0xffffffff;
    for(let i=0;i<4;i++){header[4+i]=type.charCodeAt(i);crc=(crc>>>8)^zipCRC[(crc^header[4+i])&255];}
    for(const byte of data)crc=(crc>>>8)^zipCRC[(crc^byte)&255];
    new DataView(tail.buffer).setUint32(0,(crc^0xffffffff)>>>0);
    return new Blob([header,data,tail]);
  }

  async function png(plan,check,progress){
    if(typeof CompressionStream!=="function")throw new Error("This browser needs streaming compression support to export an original-size PNG.");
    if(!Number.isSafeInteger(plan.w*plan.h*4) || plan.w<1 || plan.h<1 || plan.w>0x7fffffff || plan.h>0x7fffffff)
      throw new Error("These dimensions exceed the PNG format or browser address range.");
    const header=new Uint8Array(13),fields=new DataView(header.buffer);
    fields.setUint32(0,plan.w);fields.setUint32(4,plan.h);header.set([8,6,0,0,0],8);
    const chunks=[new Uint8Array([137,80,78,71,13,10,26,10]),pngChunk("IHDR",header)];
    let row=0;
    const stream=new ReadableStream({
      async pull(controller){
        check();
        if(row===plan.h){controller.close();return;}
        const count=Math.min(rowsPerBand(plan.w),plan.h-row);
        const placed=[];
        for(const item of plan.placed){
          const frame=item.frame;
          const first=Math.max(0,plan.top+row-item.y),last=Math.min(frame.h,plan.top+row+count-item.y);
          if(last<=first || item.x>=plan.left+plan.w || item.x+frame.w<=plan.left)continue;
          const bytes=await frame.pixels.slice(first*frame.w*4,last*frame.w*4).arrayBuffer();
          if(bytes.byteLength!==(last-first)*frame.w*4)throw new Error("A panorama input band is incomplete.");
          placed.push({...item,frame:{w:frame.w,h:frame.h,firstRow:first,data:new Uint8Array(bytes)}});
          check();
        }
        const rgba=GrainPanorama.stripe({...plan,placed},row,count),stride=plan.w*4;
        const filtered=new Uint8Array((stride+1)*count);
        for(let y=0;y<count;y++){
          const base=y*(stride+1),src=y*stride;
          filtered[base]=1;
          for(let x=0;x<stride;x++)filtered[base+1+x]=rgba[src+x]-(x>=4?rgba[src+x-4]:0);
        }
        row+=count;
        controller.enqueue(filtered);progress(row/plan.h);await yieldUI();
      }
    });
    const reader=stream.pipeThrough(new CompressionStream("deflate")).getReader();
    try {
      while(true){
        const {done,value}=await reader.read();if(done)break;check();
        chunks.push(pngChunk("IDAT",value));
      }
    } finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
    check();chunks.push(pngChunk("IEND",new Uint8Array()));
    return new Blob(chunks,{type:"image/png"});
  }
  return {proxy,stage,png,cylinderBand};
})();
