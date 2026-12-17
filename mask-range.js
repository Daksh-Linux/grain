/* The range picker reads the same shader signal as a saved range mask. The
   packed grid is in uncropped source coordinates; only coverage and fit read it. */
"use strict";
const GrainRangeMask = (() => {
  const maxEdge = 1536;
  const maxPixels = 1536 * 1024;
  const tileEdge = 256, maxTiles = 40;
  let cache = null;

  function readGrid(width,height,window){
    const sample = {width,height,packed:new Uint8Array(width*height*4)};
    const drawTarget = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), readTarget = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const renderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING), program = gl.getParameter(gl.CURRENT_PROGRAM);
    const viewport = gl.getParameter(gl.VIEWPORT), dither = gl.isEnabled(gl.DITHER);
    const fb = gl.createFramebuffer(), color = gl.createRenderbuffer();
    try {
      if (!fb || !color) return null;
      gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
      gl.bindRenderbuffer(gl.RENDERBUFFER,color);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.RGBA8,width,height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.RENDERBUFFER,color);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      gl.viewport(0,0,width,height);
      gl.disable(gl.DITHER); // The channels contain bits, not display colours.
      gl.useProgram(active.prog);
      gl.uniform1f(active.uni.rangeSample,1);
      gl.uniform4f(active.uni.rangeWindow,...window);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,sample.packed);
      if (gl.isContextLost()) return null;
      return sample;
    } finally {
      gl.useProgram(active.prog);
      gl.uniform1f(active.uni.rangeSample,0);
      gl.useProgram(program);
      gl.viewport(...viewport);
      if (dither) gl.enable(gl.DITHER);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,drawTarget);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,readTarget);
      gl.bindRenderbuffer(gl.RENDERBUFFER,renderbuffer);
      gl.deleteFramebuffer(fb);
      gl.deleteRenderbuffer(color);
    }
  }

  function ownsSource(){
    return cache && cache.library === db && cache.photo === current && cache.generation === imageLoadGeneration &&
      cache.program === active?.prog && cache.sourceWidth === cv.width && cache.sourceHeight === cv.height;
  }

  function capture(){
    if (!current || !db || !active || imageLoading || exportBusy || gl.isContextLost()) return null;
    if (ownsSource()) return cache.sample;
    cache = null;
    const scale = Math.min(1,maxEdge/Math.max(cv.width,cv.height),Math.sqrt(maxPixels/(cv.width*cv.height)));
    const width = Math.max(1,Math.round(cv.width*scale)), height = Math.max(1,Math.round(cv.height*scale));
    const sample = readGrid(width,height,[0,0,1,1]);
    if (sample) cache = {library:db,photo:current,generation:imageLoadGeneration,sourceWidth:cv.width,
      sourceHeight:cv.height,program:active.prog,sample,tiles:new Map()};
    return sample;
  }

  const clampUV = value => Math.max(0,Math.min(1,value));
  const byteOffset = (s,x,y) => 4*((s.height-1-y)*s.width+x); // WebGL returns rows bottom-up.
  const luminance = (p,i) => ((p[i]<<4)+(p[i+2]>>4))/4095;
  const hue = (p,i) => ((p[i+1]<<4)+(p[i+2]&15))/4095;

  function visitSegment(s,start,end,visit){
    // Step at cell boundaries. Uniformly spaced samples can miss a colour
    // where a diagonal line only clips the corner of its pixel.
    const x0 = Math.min(s.width-1e-8,clampUV(start[0])*s.width), x1 = Math.min(s.width-1e-8,clampUV(end[0])*s.width);
    const y0 = Math.min(s.height-1e-8,clampUV(start[1])*s.height), y1 = Math.min(s.height-1e-8,clampUV(end[1])*s.height);
    let x = Math.floor(x0), y = Math.floor(y0);
    const lastX = Math.floor(x1), lastY = Math.floor(y1), dx = x1-x0, dy = y1-y0;
    const stepX = Math.sign(dx), stepY = Math.sign(dy);
    for (;;) {
      visit(x,y);
      if (x === lastX && y === lastY) break;
      const nextX = x === lastX ? Infinity : (x+Number(stepX>0)-x0)/dx;
      const nextY = y === lastY ? Infinity : (y+Number(stepY>0)-y0)/dy;
      if (nextX <= nextY) x += stepX;
      if (nextY <= nextX) y += stepY;
    }
  }

  function visitSignals(s,start,end,visit){
    if (!cache || cache.sample !== s || !ownsSource() || imageLoading || exportBusy ||
        (s.width === cv.width && s.height === cv.height)){
      visitSegment(s,start,end,(x,y) => visit(s.packed,byteOffset(s,x,y)));
      return;
    }
    // The overview is enough for an overlay. At 100% zoom a one-pixel feature
    // must still be pickable, so read native working-image tiles along the line.
    // Repeated pointer moves share these tiles. A long drag uses bounded memory.
    const source = {width:cache.sourceWidth,height:cache.sourceHeight}, tiles = cache.tiles;
    let left=-1,top=-1,tile=null;
    visitSegment(source,start,end,(x,y) => {
      const tx = Math.floor(x/tileEdge)*tileEdge, ty = Math.floor(y/tileEdge)*tileEdge;
      if (tx !== left || ty !== top){
        left=tx; top=ty;
        const key=ty*source.width+tx;
        if (tiles.has(key)){
          tile=tiles.get(key);
          tiles.delete(key);
        } else {
          const w=Math.min(tileEdge,source.width-tx),h=Math.min(tileEdge,source.height-ty);
          tile=readGrid(w,h,[tx/source.width,ty/source.height,w/source.width,h/source.height]);
        }
        if (tile){
          tiles.set(key,tile);
          if (tiles.size > maxTiles) tiles.delete(tiles.keys().next().value);
        }
      }
      if (tile) visit(tile.packed,byteOffset(tile,x-tx,y-ty));
      else {
        const sx=Math.floor((x+.5)*s.width/source.width), sy=Math.floor((y+.5)*s.height/source.height);
        visit(s.packed,byteOffset(s,sx,sy));
      }
    });
  }

  function fit(shape,s,start,end=start){
    if (!s || !start || !end || ![start[0],start[1],end[0],end[1]].every(Number.isFinite)) return null;
    if (shape === "luminance"){
      let low = 1, high = 0;
      visitSignals(s,start,end,(p,i) => {
        const l = luminance(p,i);
        low = Math.min(low,l); high = Math.max(high,l);
      });
      // Include both endpoints inside the feather, even across black and white.
      return {center:(low+high)/2,width:Math.max(.035,(high-low)*.65+.012)};
    }
    if (shape !== "hue") return null;
    const hues = [];
    visitSignals(s,start,end,(p,i) => {
      // Ambiguous hue on near-neutral pixels must not widen a colour selection.
      if (p[i+3] >= 128) hues.push(hue(p,i));
    });
    if (!hues.length) return null;
    hues.sort((a,b) => a-b);
    // Exclude the largest empty arc; the remaining arc also works across red at 0°.
    let gap = hues[0]+1-hues[hues.length-1], begin = hues[0];
    for (let i=1;i<hues.length;i++){
      const distance = hues[i]-hues[i-1];
      if (distance > gap){gap=distance;begin=hues[i];}
    }
    const arc = 1-gap;
    return {center:(begin+arc/2)%1,width:Math.min(1,Math.max(.045,arc*1.3+.012))};
  }

  function coverage(shape,s,u,v,m){
    if (!s || (shape !== "hue" && shape !== "luminance") || u<0 || u>1 || v<0 || v>1) return 0;
    let x = Math.min(s.width-1,Math.floor(u*s.width)), y = Math.min(s.height-1,Math.floor(v*s.height));
    if (cache && cache.sample === s && cache.tiles.size){
      // Use native detail under the sampled path when the photo is magnified.
      const sx=Math.min(cache.sourceWidth-1,Math.floor(u*cache.sourceWidth));
      const sy=Math.min(cache.sourceHeight-1,Math.floor(v*cache.sourceHeight));
      const tx=sx-sx%tileEdge,ty=sy-sy%tileEdge,tile=cache.tiles.get(ty*cache.sourceWidth+tx);
      if (tile){s=tile;x=sx-tx;y=sy-ty;}
    }
    const i = byteOffset(s,x,y), p = s.packed, isHue = shape === "hue";
    let d = Math.abs((isHue ? hue(p,i) : luminance(p,i))-m.center);
    if (isHue) d = 2*Math.min(d,1-d);
    const inner = m.width*(1-m.feather);
    const t = clampUV((d-inner)/(m.width-inner));
    return (isHue ? p[i+3]/255 : 1)*(1-t*t*(3-2*t));
  }

  globalThis.addEventListener?.("grain:library-locked",() => {cache=null;});
  return {capture,fit,coverage};
})();
