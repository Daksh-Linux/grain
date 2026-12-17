"use strict";

const GrainRasterMask = (() => {
  const edge=96, cells=edge*edge;
  const clamp=value=>Math.max(0,Math.min(1,value));
  const pixel=value=>Math.min(edge-1,Math.floor(clamp(value)*edge));
  const valid=point=>point?.length===2 && Number.isFinite(point[0]) && Number.isFinite(point[1]);

  function focusArea(start,end,corners){
    if(!valid(start) || !valid(end))throw new Error("Invalid selection coordinates");
    const polygon=Array.isArray(corners) && corners.length===4 && corners.every(valid);
    const points=polygon?corners:[start,end];
    const xs=points.map(p=>pixel(p[0])),ys=points.map(p=>pixel(p[1]));
    const bounds={left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys)};
    if(!polygon)return {...bounds,contains:()=>true};

    // The upright source coordinates of a rectangle on a rotated photo form
    // a quadrilateral. Include its boundary at selection-grid precision so a
    // very short or horizontal keyboard drag still samples the touched cells.
    const vertices=points.map(p=>p.map(v=>clamp(v)*edge-.5));
    function contains(x,y){
      let inside=false;
      for(let i=0;i<4;i++){
        const [ax,ay]=vertices[i],[bx,by]=vertices[(i+1)%4],dx=bx-ax,dy=by-ay;
        const t=clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy || 1));
        if((x-ax-t*dx)**2+(y-ay-t*dy)**2<=.51)return true;
        if((ay>y)!==(by>y) && x<ax+dx*(y-ay)/dy)inside=!inside;
      }
      return inside;
    }
    return {...bounds,contains};
  }

  function capture(shape){
    if(shape!=="region" && shape!=="sky-color")throw new Error("This mask has no color sample");
    const canvas=captureSelectionImage(edge,edge);
    try{return canvas.getContext("2d").getImageData(0,0,edge,edge).data;}
    finally{canvas.width=canvas.height=1;}
  }

  function fit(shape,sample,start,end,tolerance=.35,corners){
    if(shape!=="region" && shape!=="sky-color")throw new Error("Unknown color mask");
    const area=focusArea(start,end,corners);
    return connectedSelection(sample,shape,pixel(start[0]),pixel(start[1]),clamp(Number.isFinite(tolerance)?tolerance:.35),
      {x:pixel(end[0]),y:pixel(end[1]),area});
  }

  function peopleInArea(bytes,start,end,corners){
    if(bytes?.length!==cells/2)throw new Error("Invalid people mask");
    const area=focusArea(start,end,corners);
    const confidence=new Uint8Array(cells),labels=new Uint16Array(cells),queue=new Uint16Array(cells);
    for(let p=0;p<cells;p++)confidence[p]=(p%2?bytes[p>>1]:bytes[p>>1]>>4)&15;
    const sizes=[0];
    let read=0,write=0;
    // Segment confident (at least 8/15) pixels. A low-confidence halo between
    // two people does not join their cores; a shared confident silhouette does.
    function expand(minimum){
      while(read<write){
        const p=queue[read++],x=p%edge,y=Math.floor(p/edge);
        for(let yy=Math.max(0,y-1);yy<=Math.min(edge-1,y+1);yy++)
          for(let xx=Math.max(0,x-1);xx<=Math.min(edge-1,x+1);xx++){
            const n=yy*edge+xx;
            if(!labels[n] && confidence[n]>=minimum){labels[n]=labels[p];queue[write++]=n;}
          }
      }
    }
    for(let p=0;p<cells;p++){
      if(labels[p] || confidence[p]<8)continue;
      const first=write;
      labels[p]=sizes.length;queue[write++]=p;expand(8);sizes.push(write-first);
    }
    // Attach surviving soft probabilities to their nearest labeled core.
    read=0;expand(1);
    const hits=new Uint16Array(sizes.length);
    let areaSize=0,softHit=0,best=0;
    for(let y=area.top;y<=area.bottom;y++)for(let x=area.left;x<=area.right;x++){
      if(!area.contains(x,y))continue;
      const p=y*edge+x,id=labels[p];areaSize++;
      if(id && confidence[p]>=8)hits[id]++;
      if(id && confidence[p]>best){best=confidence[p];softHit=id;}
    }
    const keep=sizes.map((size,id)=>id>0 && hits[id]>=Math.max(1,Math.min(6,Math.ceil(.05*Math.min(areaSize,size)))));
    if(areaSize<=4 && best>=3)keep[softHit]=true;
    const packed=new Uint8Array(bytes.length);
    let count=0;
    for(let p=0;p<cells;p++){
      if(!keep[labels[p]])continue;
      packed[p>>1]|=confidence[p]<<(p%2?0:4);
      if(confidence[p]>=8)count++;
    }
    return {alpha:btoa(String.fromCharCode(...packed)),count};
  }
  return {capture,fit,peopleInArea};
})();
