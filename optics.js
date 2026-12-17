"use strict";

const GrainOptics = (() => {
  function normalize(value){
    const read = key => Number.isFinite(value?.[key]) ? Math.max(-1,Math.min(1,value[key])) : 0;
    const optics={distortion:read("distortion"),red:read("red"),blue:read("blue"),horizontal:read("horizontal"),vertical:read("vertical")};
    const profile=typeof GrainProfiles!=="undefined" && GrainProfiles.sanitize(value?.profile);
    if (profile) optics.profile=profile;
    return optics;
  }
  function calibration(value){
    if (!value?.profile || typeof GrainProfiles==="undefined") return null;
    return GrainProfiles.resolve(value.profile,typeof current==="undefined"?null:current);
  }
  function active(value){ return !!(value && (value.distortion || value.red || value.blue || value.horizontal || value.vertical || calibration(value))); }
  function radial(c,r){ return c[0]+r*(c[1]+r*(c[2]+r*(c[3]+r*c[4]))); }
  function lateral(c,r){ return c[0]+r*(c[1]+r*c[2]); }
  function parameters(width,height,settings){
    const k = (settings.distortion || 0)*.28, red = (settings.red || 0)*.008, blue = (settings.blue || 0)*.008;
    let zoom = 1 + Math.max(0,k) + Math.max(0,red,blue);
    const xWeight = width*width/(width*width+height*height);
    const tx=(settings.horizontal || 0)*.48, ty=(settings.vertical || 0)*.48;
    const profile=calibration(settings);
    if (profile) zoom*=profile.fit;
    return {k,red,blue,zoom,xWeight,tx,ty,profile,fit:1-(Math.abs(tx)+Math.abs(ty))*.5};
  }
  function makeSourceMapper(width,height,settings){
    if (!active(settings)) return point=>point;
    const {k,zoom,xWeight,tx,ty,fit,profile} = parameters(width,height,settings);
    return point=>{
      const factor=fit/(1+tx*(point[0]-.5)+ty*(point[1]-.5));
      const x = (point[0]-.5)*factor, y = (point[1]-.5)*factor;
      const r2 = 4*(x*x*xWeight+y*y*(1-xWeight));
      let gain=(1+k*r2)/zoom;
      if (profile) gain*=radial(profile.polynomial,Math.sqrt(r2)*gain*profile.radius);
      return [.5+x*gain,.5+y*gain];
    };
  }
  function sourcePoint(point,width,height,settings){
    return makeSourceMapper(width,height,settings)(point);
  }

  const vertex = `#version 300 es
out vec2 imageUV;
void main(){
  vec2 corner=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  gl_Position=vec4(2.0*corner-1.0,0.0,1.0);
  imageUV=vec2(corner.x,1.0-corner.y);
}`;
  const fragment = `#version 300 es
precision highp float;
uniform sampler2D photo;
uniform vec4 lens;
uniform float horizontalWeight;
uniform vec3 keystone;
uniform vec4 radialTerms;
uniform vec2 radiusAndFourth;
uniform vec3 lateralRed,lateralBlue;
in vec2 imageUV;
out vec4 result;
void main(){
  vec2 p=imageUV-0.5;
  p*=keystone.z/(1.0+dot(keystone.xy,p));
  float r2=4.0*dot(p*p,vec2(horizontalWeight,1.0-horizontalWeight));
  float scale=1.0+lens.x*r2;
  vec2 delta=p/lens.w;
  float rr=sqrt(r2)*scale/lens.w*radiusAndFourth.x;
  float measured=radialTerms.x+rr*(radialTerms.y+rr*(radialTerms.z+rr*(radialTerms.w+rr*radiusAndFourth.y)));
  float mapped=rr*measured;
  vec3 powers=vec3(1.0,mapped,mapped*mapped);
  vec4 center=texture(photo,0.5+delta*scale*measured);
  float r=texture(photo,0.5+delta*(scale*measured*dot(lateralRed,powers)+lens.y)).r;
  float b=texture(photo,0.5+delta*(scale*measured*dot(lateralBlue,powers)+lens.z)).b;
  result=vec4(r,center.g,b,center.a);
}`;
  let gpu, inputSurface, cpuSurface, cached;
  function createGPU(){
    const canvas = document.createElement("canvas");
    let gl;
    try { gl = canvas.getContext("webgl2",{antialias:false,depth:false,stencil:false,preserveDrawingBuffer:true}); }
    catch { return null; }
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [type,text] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
      const shader = gl.createShader(type);
      gl.shaderSource(shader,text);gl.compileShader(shader);
      gl.attachShader(program,shader);gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)){gl.deleteProgram(program);return null;}
    gl.useProgram(program);gl.bindVertexArray(gl.createVertexArray());
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    return {gl,canvas,limit,lens:gl.getUniformLocation(program,"lens"),weight:gl.getUniformLocation(program,"horizontalWeight"),
      keystone:gl.getUniformLocation(program,"keystone"),terms:gl.getUniformLocation(program,"radialTerms"),
      radius:gl.getUniformLocation(program,"radiusAndFourth"),red:gl.getUniformLocation(program,"lateralRed"),blue:gl.getUniformLocation(program,"lateralBlue")};
  }
  function resize(surface,w,h){
    if (surface.width !== w) surface.width = w;
    if (surface.height !== h) surface.height = h;
    return surface;
  }
  function prepareInput(source,w,h,strokes){
    inputSurface ||= document.createElement("canvas");resize(inputSurface,w,h);
    const ctx = inputSurface.getContext("2d",{willReadFrequently:true});
    ctx.clearRect(0,0,w,h);ctx.drawImage(source,0,0,w,h);
    if (strokes?.length){
      ctx.save();ctx.scale(w/source.width,h/source.height);ctx.translate(source.width/2,source.height/2);
      GrainRetouch.draw(ctx,source,strokes,Math.min(1,w/source.width));
      ctx.restore();
    }
    return inputSurface;
  }
  function sample(pixels,w,h,x,y,c){
    x = Math.min(w-1,Math.max(0,x));y = Math.min(h-1,Math.max(0,y));
    const x0=Math.floor(x),y0=Math.floor(y), fx=x-x0,fy=y-y0;
    const a=(y0*w+x0)*4+c, right=x0+1<w?4:0, down=y0+1<h?4*w:0;
    return (1-fy)*(pixels[a]*(1-fx)+pixels[a+right]*fx)+fy*(pixels[a+down]*(1-fx)+pixels[a+down+right]*fx);
  }
  // This fallback also handles a context lost while exporting. Rows are
  // processed in strips, so no second full-size ImageData buffer is required.
  function cpuRender(input,w,h,p){
    const source = input.getContext("2d").getImageData(0,0,w,h).data;
    cpuSurface ||= document.createElement("canvas");resize(cpuSurface,w,h);
    const ctx = cpuSurface.getContext("2d");
    for (let row=0;row<h;row+=64){
      const rows = Math.min(64,h-row), image = ctx.createImageData(w,rows);
      for (let y=0;y<rows;y++){
        const screenY=(row+y+.5)/h-.5;
        for (let x=0;x<w;x++){
          const screenX=(x+.5)/w-.5, factor=p.fit/(1+p.tx*screenX+p.ty*screenY);
          const dx=screenX*factor,dy=screenY*factor,r2=4*(dx*dx*p.xWeight+dy*dy*(1-p.xWeight));
          let gain=1+p.k*r2, gainRed=gain,gainBlue=gain;
          if (p.profile){
            const r=Math.sqrt(r2)*gain/p.zoom*p.profile.radius, measured=radial(p.profile.polynomial,r);
            gain*=measured;gainRed=gain*lateral(p.profile.red,r*measured);gainBlue=gain*lateral(p.profile.blue,r*measured);
          }
          const gx=dx*w/p.zoom,gy=dy*h/p.zoom, i=4*(y*w+x);
          const midX=w*.5-.5+gx*gain,midY=h*.5-.5+gy*gain;
          image.data[i]=sample(source,w,h,w*.5-.5+gx*(gainRed+p.red),h*.5-.5+gy*(gainRed+p.red),0);
          image.data[i+1]=sample(source,w,h,midX,midY,1);
          image.data[i+2]=sample(source,w,h,w*.5-.5+gx*(gainBlue+p.blue),h*.5-.5+gy*(gainBlue+p.blue),2);
          image.data[i+3]=sample(source,w,h,midX,midY,3);
        }
      }
      ctx.putImageData(image,0,row);
    }
    return cpuSurface;
  }
  function surface(source,settings,strokes,scale){
    const w=Math.max(1,Math.round(source.width*scale)),h=Math.max(1,Math.round(source.height*scale));
    const {distortion,red,blue,horizontal,vertical} = settings;
    const profileKey=calibration(settings)?.key;
    if (cached && cached.source === source && cached.w===w && cached.h===h && cached.strokes===strokes &&
        cached.distortion===distortion && cached.red===red && cached.blue===blue &&
        cached.horizontal===horizontal && cached.vertical===vertical && cached.profileKey===profileKey) return cached.result;
    const p = parameters(source.width,source.height,settings);
    if (gpu === undefined) gpu = createGPU();
    let input = source, result;
    if (strokes?.length || w!==source.width || h!==source.height) input=prepareInput(source,w,h,strokes);
    if (gpu && !gpu.gl.isContextLost() && w<=gpu.limit && h<=gpu.limit){
      const gl=gpu.gl;
      resize(gpu.canvas,w,h);
      gl.viewport(0,0,w,h);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,input);
      gl.uniform4f(gpu.lens,p.k,p.red,p.blue,p.zoom);
      gl.uniform1f(gpu.weight,p.xWeight);
      gl.uniform3f(gpu.keystone,p.tx,p.ty,p.fit);
      const poly=p.profile?.polynomial || [1,0,0,0,0];
      gl.uniform4f(gpu.terms,poly[0],poly[1],poly[2],poly[3]);gl.uniform2f(gpu.radius,p.profile?.radius || 0,poly[4]);
      gl.uniform3fv(gpu.red,p.profile?.red || [1,0,0]);gl.uniform3fv(gpu.blue,p.profile?.blue || [1,0,0]);
      gl.drawArrays(gl.TRIANGLES,0,3);
      if (gl.getError()===gl.NO_ERROR && gl.drawingBufferWidth===w && gl.drawingBufferHeight===h) result=gpu.canvas;
    }
    if (!result){
      if (input===source) input=prepareInput(source,w,h,strokes);
      result=cpuRender(input,w,h,p);
    }
    cached={source,w,h,strokes,distortion,red,blue,horizontal,vertical,profileKey,result};return result;
  }
  function invalidate(){ cached=null; }
  function clear(){
    invalidate();
    if (inputSurface) resize(inputSurface,1,1);
    if (cpuSurface) resize(cpuSurface,1,1);
    if (gpu){
      resize(gpu.canvas,1,1);
      if (!gpu.gl.isContextLost()) gpu.gl.texImage2D(gpu.gl.TEXTURE_2D,0,gpu.gl.RGBA,1,1,0,gpu.gl.RGBA,gpu.gl.UNSIGNED_BYTE,null);
    }
  }
  return {normalize,active,makeSourceMapper,sourcePoint,surface,invalidate,clear};
})();

let updateOpticsPanel;
function syncOptics(){ if (updateOpticsPanel) updateOpticsPanel(); }
function initOptics(){
  const panel=$("#g-optics"), rows=[];
  const updateMatched=initMatchedProfiles(panel);
  const heading=document.createElement("h2");
  heading.textContent="Manual lens correction";panel.append(heading);
  for (const [key,name] of [["distortion","Radial distortion"],["red","Red channel alignment"],["blue","Blue channel alignment"],
    ["vertical","Vertical perspective"],["horizontal","Horizontal perspective"]]){
    const row=document.createElement("div");row.className="row";
    const label=document.createElement("label");label.textContent=name;label.htmlFor="optics-"+key;
    const exact=document.createElement("input"); exact.type="number";exact.className="valedit";
    exact.min=-100;exact.max=100;exact.step=1;exact.setAttribute("aria-label",name+" value");exact.id="optics-value-"+key;
    const slider=document.createElement("input");slider.type="range";slider.id=label.htmlFor;
    slider.min=-100;slider.max=100;slider.step=1;slider.value=0;
    const reset=document.createElement("button");reset.type="button";reset.className="slider-reset";
    reset.setAttribute("aria-label","Reset "+name);reset.textContent="↺";
    const values=document.createElement("div");values.className="slider-values";values.append(exact,reset);
    const top=document.createElement("div");top.className="head";top.append(label,values);
    row.append(top,slider);panel.append(row);
    const read=()=>Math.round(100*(edits.optics?.[key] || 0));
    const setValue=(amount,frame={})=>{
      edits.optics={...edits.optics,[key]:amount/100};
      render(frame);queueSave();syncOptics();
    };
    bindRangeSlider(slider,{getValue:read,setValue,neutral:0,isEnabled:sliderEditingEnabled,
      identity:sliderTargetIdentity,beginGesture:beginEditGesture,endGesture:endEditGesture,
      formatValue:v=>String(v)});
    exact.addEventListener("change",()=>{
      const amount=exact.valueAsNumber;
      if (sliderEditingEnabled() && exact.validity.valid && Number.isFinite(amount))
        commitEditChange(()=>{edits.optics[key]=amount/100;});
      else syncOptics();
    });
    reset.addEventListener("click",()=>{if(sliderEditingEnabled())commitEditChange(()=>{edits.optics[key]=0;});});
    rows.push({slider,exact,reset,read});
  }
  const hint=document.createElement("p");hint.className="hint";
  hint.textContent="Adjust distortion to straighten curved lines. Align the red and blue channels at a high-contrast edge. The frame trims slightly when needed to fill the corners.";panel.append(hint);
  updateOpticsPanel=()=>{
    updateMatched();
    const enabled=sliderEditingEnabled();
    for (const {slider,exact,reset,read} of rows){
      const value=current ? read() : 0;
      exact.value=slider.value=String(value);exact.disabled=slider.disabled=!enabled;
      reset.disabled=!enabled || value===0;syncRangeSlider(slider);
    }
  };
  addEventListener("grain:edits-changed",syncOptics);
  addEventListener("grain:library-locked",()=>{GrainOptics.clear();syncOptics();});
  syncOptics();
}
