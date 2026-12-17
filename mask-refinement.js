"use strict";

const GrainMaskRefinements = (() => {
  const unit = 7;
  const contexts = new WeakMap();

  function forMask(mask, stroke) {
    // Store the operation on the base so inverting later also inverts past
    // refinements. While painting an inverted selection, swap the operation.
    return {...stroke, erase: Boolean(stroke.erase) !== Boolean(mask.invert)};
  }

  function endpoints(strokes, width, height, interleave) {
    const count = width * height;
    const low = interleave ? null : new Uint8Array(count);
    const high = interleave ? null : new Uint8Array(count);
    const packed = interleave ? new Uint8Array(2 * count) : null;
    const surface = document.createElement("canvas");
    surface.width = width;
    surface.height = height;
    try {
      const ctx = surface.getContext("2d", {willReadFrequently:true});
      for (const stroke of strokes) {
        // White deposits coverage and black removes it. Accumulated opacity
        // records how much of the underlying procedural or AI mask survives.
        GrainBrushMask.stroke(ctx, width, height, {...stroke, erase:false},
          undefined, stroke.erase ? "#000" : "#fff");
      }
      const pixels = ctx.getImageData(0, 0, width, height).data;
      for (let i = 0; i < count; i++) {
        const alpha = pixels[4*i+3];
        const floor = Math.round(pixels[4*i] * alpha / 255);
        const ceiling = floor + 255 - alpha;
        if (interleave) { packed[2*i] = floor; packed[2*i+1] = ceiling; }
        else { low[i] = floor; high[i] = ceiling; }
      }
    } finally { surface.width = surface.height = 1; }
    return interleave ? packed : {low, high};
  }

  function preview(strokes, width, height) {
    if (!strokes?.length) {
      const n = width * height;
      return {low:new Uint8Array(n),high:new Uint8Array(n).fill(255)};
    }
    return endpoints(strokes, width, height, false);
  }

  function release(gl) {
    const state = contexts.get(gl);
    if (state && !gl.isContextLost()) gl.deleteTexture(state.texture);
    contexts.delete(gl);
  }

  function upload(gl, masks, sourceWidth, sourceHeight) {
    const layers = [];
    const indices = masks.map(mask => {
      if (mask.shape === "brush" || !mask.refinements?.length) return -1;
      return layers.push(mask.refinements) - 1;
    });
    const depth = Math.max(1,layers.length);
    const [width,height] = layers.length ? GrainBrushMask.dimensions(sourceWidth,sourceHeight) : [1,1];
    let state = contexts.get(gl);
    const sameSize = state && state.width === width && state.height === height && state.depth === depth;
    if (sameSize && layers.every((strokes,i) => GrainBrushMask.sameStrokes(state.strokes[i],strokes))) return indices;
    const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT);
    gl.activeTexture(gl.TEXTURE0 + unit);
    try {
      if (!sameSize) {
        release(gl);
        state = {texture:gl.createTexture(),width,height,depth,strokes:[]};
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,state.texture);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY,1,gl.RG8,width,height,depth);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        contexts.set(gl,state);
      } else gl.bindTexture(gl.TEXTURE_2D_ARRAY,state.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
      for (let i = 0; i < layers.length; i++) {
        const strokes = layers[i];
        if (GrainBrushMask.sameStrokes(state.strokes[i],strokes)) continue;
        const data = endpoints(strokes,width,height,true);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,i,width,height,1,gl.RG,gl.UNSIGNED_BYTE,data);
        state.strokes[i] = strokes.map(stroke => ({...stroke}));
      }
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT,alignment);
      gl.activeTexture(gl.TEXTURE0);
    }
    return indices;
  }
  return {forMask,preview,upload,release,unit};
})();

if (typeof addEventListener === "function") addEventListener("grain:library-locked",() => {
  if (typeof gl !== "undefined" && gl) GrainMaskRefinements.release(gl);
});
