"use strict";

/* ------------------------------------------------------------ controls --- */
/* Every value is stored as it goes into the shader. Exposure is in stops;
   everything else is -1..1 and shown to the reader as -100..100.            */
const CONTROLS = [
  // exposure is in real stops and now spans Lightroom's own -5..+5
  {k:"exposure",     g:"light",  label:"exposure",   min:-5, max:5, step:.01, ev:true},
  {k:"contrast",     g:"light",  label:"contrast",   min:-1, max:1, step:.01},
  {k:"highlights",   g:"light",  label:"highlights", min:-1, max:1, step:.01},
  {k:"shadows",      g:"light",  label:"shadows",    min:-1, max:1, step:.01},
  {k:"whites",       g:"light",  label:"whites",     min:-1, max:1, step:.01},
  {k:"blacks",       g:"light",  label:"blacks",     min:-1, max:1, step:.01},

  {k:"temp",         g:"colour", label:"temp",       min:-1, max:1, step:.01},
  {k:"tint",         g:"colour", label:"tint",       min:-1, max:1, step:.01},
  {k:"vibrance",     g:"colour", label:"vibrance",   min:-1, max:1, step:.01},
  {k:"saturation",   g:"colour", label:"saturation", min:-1, max:1, step:.01},

  {k:"clarity",      g:"detail", label:"clarity",    min:-1, max:1, step:.01},
  {k:"texture",      g:"detail", label:"texture",    min:-1, max:1, step:.01},
  {k:"sharpen",      g:"detail", label:"sharpen",    min:0,  max:1, step:.01, uni:true},
  {k:"lumanoise",    g:"detail", label:"luminance noise reduction", min:0, max:1, step:.01, uni:true},
  {k:"chromanoise",  g:"detail", label:"colour noise reduction", min:0, max:1, step:.01, uni:true},
  {k:"grain",        g:"detail", label:"grain",      min:0,  max:1, step:.01, uni:true},
  {k:"vignette",     g:"detail", label:"vignette",   min:-1, max:1, step:.01},

  // hues are 0..1 turns around the wheel; the swatch shows which one
  {k:"shadowhue",    g:"grade",  label:"shadow hue", min:0, max:1, step:.005, hue:true},
  {k:"shadowsat",    g:"grade",  label:"shadow tint",    min:0, max:1, step:.01, uni:true},
  {k:"midhue",       g:"grade",  label:"midtone hue",    min:0, max:1, step:.005, hue:true},
  {k:"midsat",       g:"grade",  label:"midtone tint",   min:0, max:1, step:.01, uni:true},
  {k:"highlighthue", g:"grade",  label:"highlight hue",  min:0, max:1, step:.005, hue:true},
  {k:"highlightsat", g:"grade",  label:"highlight tint", min:0, max:1, step:.01, uni:true},
];
// Controls whose neutral position is not zero. Everything else defaults to 0.
const NEUTRAL = {shadowhue: 0.58, highlighthue: 0.11};
const DEFAULTS = Object.fromEntries(CONTROLS.map(c => [c.k, NEUTRAL[c.k] ?? 0]));

/* The tone curve is the one edit that is not a number, so it needs its own
   fresh copy every time - spreading DEFAULTS would share one array between
   every photo and editing one would edit them all. */
const BASE_CURVE = () => [[0, 0], [1, 1]];
function cleanPhotoLocation(value){
  if(!value || !Number.isFinite(value.lat) || !Number.isFinite(value.lon) ||
     Math.abs(value.lat)>90 || Math.abs(value.lon)>180) return null;
  return {lat:Number(value.lat.toFixed(6)),lon:Number(value.lon.toFixed(6)),
    place:typeof value.place==="string"?value.place.trim().slice(0,120):""};
}

function cleanCatalog(photo){
  function names(values){
    const result = new Map();
    for (const value of Array.isArray(values) ? values : []){
      if (typeof value !== "string") continue;
      const name = value.trim().slice(0,80), key = name.toLowerCase();
      if (name && !result.has(key)) result.set(key,name);
      if (result.size === 40) break;
    }
    return [...result.values()];
  }
  return {
    rating:Number.isInteger(photo.rating) && photo.rating >= 0 && photo.rating <= 5 ? photo.rating : 0,
    flag:["pick","reject"].includes(photo.flag) ? photo.flag : "",
    label:["red","yellow","green","blue","purple"].includes(photo.label) ? photo.label : "",
    albums:names(photo.albums), keywords:names(photo.keywords)
  };
}

function isRasterMaskShape(shape){
  return shape === "person" || shape === "region" || shape === "sky-color";
}

function maskRefinementFields(mask){
  if(mask.shape==="brush" || !Array.isArray(mask.refinements) || !mask.refinements.length) return {};
  const refinements=GrainBrushMask.normalize(mask.refinements);
  return refinements.length ? {refinements} : {};
}

function freshEdits(saved){
  const s = saved && typeof saved === "object" ? saved : {};
  const clamp = (value, min, max, fallback = 0) => Number.isFinite(Number(value))
    ? Math.max(min, Math.min(max, Number(value))) : fallback;
  const e = Object.fromEntries(CONTROLS.map(c =>
    [c.k, s[c.k] == null ? DEFAULTS[c.k] : clamp(s[c.k], c.min, c.max, DEFAULTS[c.k])]));
  // New photos start with the natural RAW interpretation. Existing edit
  // records keep their established look unless a profile was chosen explicitly.
  e.rawProfile = saved == null ? "natural" : s.rawProfile === "natural" ? "natural" : "classic";
  function cleanCurve(input){
    const points = Array.isArray(input) ? input.filter(p => Array.isArray(p) && p.length >= 2 &&
    Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map(p => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)]).sort((a,b) => a[0] - b[0]) : [];
    const clean = points.filter((p,i) => !i || p[0] - points[i-1][0] > 0.0001).slice(0,32);
    return clean.length < 2 ? BASE_CURVE() : clean;
  }
  e.curve = cleanCurve(s.curve);
  e.channelCurves = Array.from({length:3},(_,i) => cleanCurve(s.channelCurves?.[i]));
  e.hsl = Array.from({length:8}, (_,i) => Array.from({length:3}, (_,j) =>
    clamp(Array.isArray(s.hsl) && Array.isArray(s.hsl[i]) ? s.hsl[i][j] : 0, -1, 1)));
  e.masks = (Array.isArray(s.masks) ? s.masks : []).filter(m =>
    m && (["brush","linear","radial","luminance","hue"].includes(m.shape) ||
      (isRasterMaskShape(m.shape) && typeof m.alpha === "string" && m.alpha.length === 6144 &&
       /^[A-Za-z0-9+/]+$/.test(m.alpha)))).slice(0,8).map(m => ({
      shape:m.shape, ...(isRasterMaskShape(m.shape) ? {alpha:m.alpha} : {}), x:clamp(m.x,0,1,.5), y:clamp(m.y,0,1,.5),
      ...(m.shape==="brush" ? {strokes:GrainBrushMask.normalize(m.strokes)} : {}),
      ...maskRefinementFields(m),
      width:clamp(m.width,.01,1,.35), height:clamp(m.height,.01,1,.35),
      angle:clamp(m.angle,-180,180), feather:clamp(m.feather,.01,1,.6),
      center:clamp(m.center,0,1,.5), invert:m.invert === true,
      exposure:clamp(m.exposure,-4,4), saturation:clamp(m.saturation,-1,1)
    }));
  const g = s.geometry && typeof s.geometry === "object" ? s.geometry : {};
  const crop = Array.isArray(g.crop) ? g.crop : [0,0,1,1];
  const w = clamp(crop[2],0.02,1,1), h = clamp(crop[3],0.02,1,1);
  e.geometry = {quarterTurns: ((Math.round(Number.isFinite(Number(g.quarterTurns)) ? Number(g.quarterTurns) : 0) % 4) + 4) % 4,
    flipH:g.flipH === true, flipV:g.flipV === true, angle:clamp(g.angle,-15,15),
    crop:[clamp(crop[0],0,1-w),clamp(crop[1],0,1-h),w,h]};
  e.retouch = typeof GrainRetouch === "undefined" ? [] : GrainRetouch.normalize(s.retouch);
  if (typeof GrainOptics !== "undefined") e.optics = GrainOptics.normalize(s.optics);
  return e;
}

/* ---------------------------------------------------------------- state --- */
let images = [];        // manifest entries, newest first
let current = null;     // the entry being edited
let edits = freshEdits(null);
let saveTimer = null;
const pendingSaves = new Map();
let saveWork = null;
let saveRetryDelay = 1000;
let imageLoading = false;
let imageLoadGeneration = 0;
let loadingPhotoId = null;
// Detail edits use the loaded working grid even while export temporarily
// uploads original pixels. Ownership prevents a prior photo's scale leaking.
let workingDetailReference = null;
let rawOperation = Promise.resolve();
let importOperation = Promise.resolve();
let libraryGeneration = 0;
let bypass = false;

const $ = s => document.querySelector(s);
const cv = $("#cv");

/* ----------------------------------------------------------------- gl ---- */
/* The edit shader needs to know how bright the REGION around a pixel is, not
 * just the pixel. A Gaussian blur answers that badly: it smears a dark subject
 * into a bright background, so pulling Shadows down produced a huge soft
 * spotlight shaped like the blur kernel rather than anything to do with the
 * photograph. That is the textbook halo artifact of naive local tone mapping.
 *
 * The guide is now an edge-aware SELF-GUIDED FILTER (He & Sun). With guidance
 * equal to input equal to perceptual luminance P, the general equations
 * collapse to:
 *
 *     var = mean(P*P) - mean(P)^2
 *     a   = var / (var + eps)
 *     b   = (1 - a) * mean
 *     q   = mean_a * P + mean_b          <- the guide the edit shader reads
 *
 * Near an edge var is large, a -> 1, and q tracks the pixel itself, so nothing
 * bleeds across the boundary. In a flat region var is small, a -> 0, and
 * q -> mean, so the mask stays regional. RawTherapee's Shadows/Highlights uses
 * the same filter for the same reason.
 *
 *   P1  source (full res, per-mode)  -> P                     [guide res]
 *   P2  H box, squaring per tap      -> (m_H, v_H)
 *   P3  V box, law of total variance -> (mean, var)
 *   P4  H box, a and b per tap       -> (a_H, b_H)
 *   P5  V box                        -> (mean_a, mean_b)  <- all render() sees
 *
 * Only P1 touches the source, so only P1 is built per-mode. Only the final
 * texture is ever sampled with filtering; every intra-chain pass uses
 * texelFetch, which is also why a nonlinearity may be applied inside a tap
 * loop without smearing it across texel boundaries.
 */

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main(){
  // flip Y here rather than on upload, so the texture matches the file
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// Shared by every fragment shader that reads the source. `mode` is the only
// thing that differs between the JPEG and RAW builds, and it differs in
// exactly one function.
const COMMON = mode => `
precision highp float;
${mode === "raw" ? "precision highp usampler2D;\nuniform usampler2D u_img;"
                 : "uniform sampler2D u_img;"}
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 srgbToLinear(vec3 c){
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 c){
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
             step(vec3(0.0031308), c));
}
vec3 fetchLinear(vec2 uv){
${mode === "raw" ? "  return vec3(texture(u_img, uv).rgb) / 65535.0;"
                 : "  return srgbToLinear(texture(u_img, uv).rgb);"}
}
// Linear luminance is far too skewed to describe brightness the way an eye
// does - most of a photo sits below 0.2 there.
float perceptual(float x){ return pow(max(x, 0.0), 1.0 / 2.2); }
`;

const GUIDE_MAX = 128;   // long edge of the guide texture
const BOX_R = 12;        // box radius in guide texels; 25x25 window

/* P1 - average the source down to guide scale.
   perceptual() is applied INSIDE the loop, not to the average. It is concave,
   so by Jensen taking it afterwards biases every high-contrast texel upward -
   and the guided filter's identity requires these statistics to describe the
   very same signal the final combine uses. 8x8 taps because var is now
   computed straight from these samples, where the old Gaussian chain would
   have hidden the aliasing. */
const GUIDE_FRAG = mode => `#version 300 es
${COMMON(mode)}
uniform vec2 u_span;        // how much source uv one guide texel covers
in vec2 v_uv;
out vec4 fragColor;
void main(){
  vec2 step = u_span / 8.0;
  float sum = 0.0;
  for (int y = 0; y < 8; y++){
    for (int x = 0; x < 8; x++){
      vec2 uv = clamp(v_uv + (vec2(float(x), float(y)) - 3.5) * step, 0.0, 1.0);
      sum += perceptual(dot(fetchLinear(uv), LUMA));
    }
  }
  fragColor = vec4(sum / 64.0, 0.0, 0.0, 1.0);
}`;

/* P2-P5. One template, four programs.

   texelFetch ignores CLAMP_TO_EDGE - wrap mode simply does not apply - so the
   coordinate is clamped by hand while still dividing by the full window. That
   replicates the edge texel, which is the correct clamp-to-edge normalisation;
   without it the box mean biases dark at the frame edges and a Shadows pull
   paints a bright border ring.

   Coordinates come from gl_FragCoord, not v_uv. VERT flips Y, so using v_uv
   would make each pass a mirror and the finished mask would be upside down. */
const BOX_FRAG = (axis, stage) => {
  const at = axis === "x"
    ? "ivec2(clamp(p.x + i, 0, sz.x - 1), p.y)"
    : "ivec2(p.x, clamp(p.y + i, 0, sz.y - 1))";
  const bodies = {
    // row mean and row variance, both differences taken in fp32 registers
    stats1: `
  float s = 0.0, s2 = 0.0;
  for (int i = -R; i <= R; i++){
    float v = texelFetch(u_src, ${at}, 0).r;
    s += v; s2 += v * v;
  }
  float m = s / N;
  fragColor = vec4(m, max(s2 / N - m * m, 0.0), 0.0, 1.0);`,
    // law of total variance: var2D = mean(v_H) + var(m_H). The ill-conditioned
    // subtraction never round-trips through a texture, which is what makes
    // half-float sufficient here - see the note in CLAUDE.md.
    stats2: `
  float sm = 0.0, sm2 = 0.0, sv = 0.0;
  for (int i = -R; i <= R; i++){
    vec2 t = texelFetch(u_src, ${at}, 0).rg;
    sm += t.x; sm2 += t.x * t.x; sv += t.y;
  }
  float M = sm / N;
  fragColor = vec4(M, max(sv / N + (sm2 / N - M * M), 0.0), 0.0, 1.0);`,
    // a and b computed per tap, then boxed - the separate "compute a,b" pass
    // folds in here for free, saving a pass and a precision round-trip.
    ab1: `
  float sa = 0.0, sb = 0.0;
  for (int i = -R; i <= R; i++){
    vec2 t = texelFetch(u_src, ${at}, 0).rg;       // (mean, var)
    float a = t.y / (t.y + u_eps * t.x * t.x + 1e-8);
    sa += a; sb += (1.0 - a) * t.x;
  }
  fragColor = vec4(sa / N, sb / N, 0.0, 1.0);`,
    ab2: `
  vec2 s = vec2(0.0);
  for (int i = -R; i <= R; i++) s += texelFetch(u_src, ${at}, 0).rg;
  fragColor = vec4(s / N, 0.0, 1.0);`,
  };
  return `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform float u_eps;
out vec4 fragColor;
const int R = ${BOX_R};
const float N = ${(2 * BOX_R + 1).toFixed(1)};
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(u_src, 0);
${bodies[stage]}
}`;
};

/* The no-float-render fallback. The precision requirement lives entirely in
   the separable intermediates, not in the signal, so removing separability
   from the one pass that needs it lets the real filter run in RGBA8: a single
   2D box computes var, a and b wholly inside fp32 registers and emits only the
   well-conditioned (a, b). Expensive on paper, trivial in practice - the
   texture is a couple of hundred pixels across and it runs once per photo. */
const BOX2D_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform float u_eps;
out vec4 fragColor;
const int R = ${BOX_R};
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(u_src, 0);
  float s = 0.0, s2 = 0.0, n = 0.0;
  for (int y = -R; y <= R; y++){
    for (int x = -R; x <= R; x++){
      float v = texelFetch(u_src, ivec2(clamp(p.x + x, 0, sz.x - 1),
                                        clamp(p.y + y, 0, sz.y - 1)), 0).r;
      s += v; s2 += v * v; n += 1.0;
    }
  }
  float m = s / n;
  float var = max(s2 / n - m * m, 0.0);
  float a = var / (var + u_eps * m * m + 1e-8);
  fragColor = vec4(a, (1.0 - a) * m, 0.0, 1.0);
}`;

const RAW_NATURAL_KNEE = 0.75;

// CPU equivalent of the RAW display transforms for unedited import thumbnails.
// Keep the knee shared with GLSL; numeric/GPU fixtures check their consistency.
function rawDisplayColor(rgb, profile = "natural"){
  const clamp = value => Math.max(0,Math.min(1,value));
  const encode = value => value <= 0.0031308 ? value*12.92
    : 1.055*Math.pow(value,1/2.4)-0.055;
  const c = rgb.map(value => Math.max(0,value));
  if (profile !== "natural") return c.map(value => {
    const t=value*(1+value/(1.06*1.06))/(1+value),d=clamp(encode(t));
    return d*0.78+d*d*(3-2*d)*0.22;
  });
  const luminance=c[0]*0.2126+c[1]*0.7152+c[2]*0.0722;
  let mapped=luminance;
  if(luminance>RAW_NATURAL_KNEE){
    const above=luminance-RAW_NATURAL_KNEE,headroom=1-RAW_NATURAL_KNEE;
    mapped=RAW_NATURAL_KNEE+headroom*above/(above+headroom);
  }
  const scale=luminance>0?mapped/luminance:1;
  let linear=c.map(value=>value*scale);
  const peak=Math.max(...linear);
  if(peak>1){
    const chroma=clamp((1-mapped)/Math.max(peak-mapped,1e-6));
    linear=linear.map(value=>mapped+(value-mapped)*chroma);
  }
  return linear.map(value=>encode(clamp(value)));
}

/* pass 3 - the edit stack. */
const FRAG = mode => `#version 300 es
${COMMON(mode)}
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_guide;
uniform sampler2D u_curve;
uniform mat3 u_wb;                  // full chromatic adaptation, not channel gains
uniform float u_exposure, u_contrast, u_highlights, u_shadows,
              u_whites, u_blacks, u_vibrance, u_saturation,
              u_clarity, u_texture, u_sharpen, u_grain, u_vignette, u_lumanoise, u_chromanoise,
              u_shadowhue, u_shadowsat, u_midhue, u_midsat, u_highlighthue, u_highlightsat;
uniform float u_bypass, u_aspect, u_curveOn, u_debug, u_rawProfile;
uniform float u_rangeSample;
uniform vec4 u_rangeWindow;
uniform vec2 u_texel;
uniform vec3 u_hsl[8];
uniform int u_maskCount;
uniform highp sampler2DArray u_peopleMasks;
uniform highp sampler2DArray u_brushMasks;
uniform highp sampler2DArray u_maskRefinements;
uniform vec4 u_maskBounds[8], u_maskShape[8], u_maskValue[8];
uniform float u_hslOn;

// Unsharp mask on the source, before anything else touches it.
vec3 fetchSharpened(vec2 uv){
  vec3 c = fetchLinear(uv);
  if (u_lumanoise > 0.0 || u_chromanoise > 0.0){
    float centerY=dot(c,LUMA), centerP=perceptual(centerY);
    vec3 sum=c;
    float total=1.0;
    // Filter along support with similar brightness; chroma differences can
    // then be reduced independently without flattening luminance detail.
    for (int dy=-1; dy<=1; dy++) for (int dx=-1; dx<=1; dx++){
      if (dx==0 && dy==0) continue;
      vec2 offset=vec2(float(dx),float(dy));
      vec3 nearby=fetchLinear(uv+u_texel*offset);
      float diff=perceptual(dot(nearby,LUMA))-centerP;
      float weight=exp(-diff*diff*180.0)/(1.0+0.45*dot(offset,offset));
      sum+=weight*nearby;total+=weight;
    }
    vec3 mean=sum/total;
    float meanY=dot(mean,LUMA);
    c=max(vec3(0.0),vec3(mix(centerY,meanY,u_lumanoise))+
          mix(c-vec3(centerY),mean-vec3(meanY),u_chromanoise));
  }
  if (u_sharpen <= 0.0) return c;
  vec3 blur = (fetchLinear(uv + vec2(u_texel.x, 0.0))
             + fetchLinear(uv - vec2(u_texel.x, 0.0))
             + fetchLinear(uv + vec2(0.0, u_texel.y))
             + fetchLinear(uv - vec2(0.0, u_texel.y))) * 0.25;
  return max(c + (c - blur) * u_sharpen * 2.5, 0.0);
}

${mode === "raw" ? `
// Natural keeps neutral low/mid tones free of a fixed RGB contrast curve.
// The luminance shoulder has a continuous slope at its knee and approaches
// display white smoothly. Scaling RGB preserves its chromatic direction;
// only out-of-gamut highlights compress toward the mapped neutral luminance.
vec3 naturalRawDisplay(vec3 source){
  vec3 c = max(source, 0.0);
  float luminance = dot(c, LUMA);
  const float knee = ${RAW_NATURAL_KNEE.toFixed(2)};
  float mapped = luminance;
  if (luminance > knee){
    float above = luminance - knee;
    float headroom = 1.0 - knee;
    mapped = knee + headroom * above / (above + headroom);
  }
  vec3 linear = c * (luminance > 0.0 ? mapped / luminance : 1.0);
  float peak = max(linear.r, max(linear.g, linear.b));
  if (peak > 1.0){
    float chroma = clamp((1.0 - mapped) / max(peak - mapped, 1e-6), 0.0, 1.0);
    linear = vec3(mapped) + (linear - vec3(mapped)) * chroma;
  }
  // This guard handles floating-point error after gamut compression.
  return linearToSrgb(clamp(linear, 0.0, 1.0));
}

// RAW starts scene-linear. Grain uses its established extended Reinhard
// mapping and a gentle fixed S-curve for display. The extended mapping can
// exceed display white; bound that domain before the S-curve. A JPEG already
// contains a camera display curve and does not receive this RAW transform.
vec3 displayTransform(vec3 c){
  if (u_rawProfile > 0.5) return naturalRawDisplay(c);
  const float W = 1.06;
  vec3 t = (c * (1.0 + c / (W * W))) / (1.0 + c);
  // The fixed S-curve is defined on display values from 0 to 1. Feeding it
  // HDR values makes its cubic turn downward, then negative, so adding
  // exposure can turn RAW highlights black. Bound it before that curve.
  vec3 d = clamp(linearToSrgb(t), 0.0, 1.0);
  return mix(d, d * d * (3.0 - 2.0 * d), 0.22);
}` : `
vec3 displayTransform(vec3 c){
  return linearToSrgb(c);
}`}

// A true contrast: an S-curve pinning 0, 0.5 and 1 exactly.
vec3 applyContrast(vec3 x, float k){
  x = clamp(x, 0.0, 1.0);
  if (k >= 0.0) return mix(x, x * x * (3.0 - 2.0 * x), k);
  vec3 inv = 0.5 - sin(asin(clamp(1.0 - 2.0 * x, -1.0, 1.0)) / 3.0);
  return mix(x, inv, -k);
}

vec3 hueToRgb(float h){
  return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
}

vec3 rgbToHsl(vec3 c){
  float hi = max(c.r,max(c.g,c.b)), lo = min(c.r,min(c.g,c.b));
  float delta = hi-lo, lightness = (hi+lo)*0.5;
  if(delta < 1e-6) return vec3(0.0,0.0,lightness);
  float h = hi == c.r ? mod((c.g-c.b)/delta,6.0)
    : hi == c.g ? (c.b-c.r)/delta+2.0 : (c.r-c.g)/delta+4.0;
  float s = delta/max(1.0-abs(2.0*lightness-1.0),1e-6);
  return vec3(fract(h/6.0),clamp(s,0.0,1.0),lightness);
}
vec3 applyHsl(vec3 c){
  vec3 hsl = rgbToHsl(clamp(c,0.0,1.0));
  // Piecewise interpolation between neighboring colour bands avoids gaps and
  // keeps red continuous across the end of the hue circle.
  const float centers[9] = float[9](0.0,0.0833333,0.1666667,0.3333333,
    0.5,0.6666667,0.75,0.875,1.0);
  vec3 adjustment = vec3(0.0);
  for(int i=0;i<8;i++){
    if(hsl.x >= centers[i] && hsl.x <= centers[i+1]){
      float t = smoothstep(centers[i],centers[i+1],hsl.x);
      adjustment = mix(u_hsl[i],u_hsl[(i+1)%8],t);
    }
  }
  float chroma = smoothstep(0.0,0.08,hsl.y);
  hsl.x = fract(hsl.x + adjustment.x/12.0*chroma);
  hsl.y = clamp(hsl.y*(1.0+adjustment.y),0.0,1.0);
  hsl.z = clamp(hsl.z + adjustment.z*0.25*chroma,0.0,1.0);
  return (hueToRgb(hsl.x)-0.5)*(1.0-abs(2.0*hsl.z-1.0))*hsl.y+hsl.z;
}

// The sampler and the edit use exactly the same pre-local signal, including
// on RAW where the display profile can change the visible hue and brightness.
vec3 rangeSignal(vec3 linear){
  vec3 base = clamp(linearToSrgb(max(linear,0.0)), 0.0, 1.0);
  float hi = max(max(base.r,base.g),base.b), lo = min(min(base.r,base.g),base.b);
  float span = max(hi-lo,0.00001);
  float hue = hi == base.r ? (base.g-base.b)/span :
              hi == base.g ? 2.0+(base.b-base.r)/span : 4.0+(base.r-base.g)/span;
  return vec3(dot(base,LUMA),fract(hue/6.0),smoothstep(0.005,0.04,hi-lo));
}

void main(){
  if (u_rangeSample > 0.5){
    vec3 signal = rangeSignal(fetchLinear(u_rangeWindow.xy+v_uv*u_rangeWindow.zw));
    // Two 12-bit values and 8-bit chromatic confidence fit a portable RGBA8 target.
    vec2 codes = round(signal.xy*4095.0);
    vec2 lowBits = mod(codes,16.0);
    fragColor = vec4(floor(codes/16.0),lowBits.x*16.0+lowBits.y,round(signal.z*255.0))/255.0;
    return;
  }
  // The I in q = a*I + b must be the SAME signal whose statistics produced a
  // and b: unsharpened and un-white-balanced. Feeding unsharp ringing into the
  // mask would put a halo back around every edge, and mixing a white-balanced
  // I with a non-white-balanced b lets q overshoot the local range, which is a
  // halo of the opposite sign.
  vec3 c0 = fetchLinear(v_uv);
  if (u_bypass > 0.5){ fragColor = vec4(displayTransform(c0), 1.0); return; }
  vec3 c = fetchSharpened(v_uv);

  // ---- scene-referred ----

  // Chromatic adaptation, as a matrix. Per-channel gains cannot hold a hue
  // stable across the range; this can, and it leaves neutrals neutral.
  c = max(u_wb * c, 0.0);
  c *= exp2(u_exposure);
  // Masks are anchored to original-image coordinates. The later crop and
  // rotation transform the adjustment together with the underlying pixels.
  vec2 localEdit = vec2(0.0);
  for (int i = 0; i < u_maskCount; ++i){
    vec4 b = u_maskBounds[i], s = u_maskShape[i], v = u_maskValue[i];
    vec2 p = v_uv - b.xy;
    float coverage;
    if (s.x < 0.5){
      vec2 axis = vec2(cos(s.y), sin(s.y));
      float distanceAlong = dot(p * vec2(u_aspect,1.0), axis);
      coverage = smoothstep(-b.z * s.z, b.z * s.z, distanceAlong);
    } else if (s.x < 1.5){
      float radius = length(p / b.zw);
      coverage = 1.0 - smoothstep(1.0 - s.z, 1.0, radius);
    } else if (s.x == 4.0){
      coverage = texture(u_peopleMasks,vec3(v_uv,float(i))).r;
    } else if (s.x == 5.0){
      coverage = texture(u_brushMasks,vec3(v_uv,v.w)).r;
    } else {
      vec3 signal = rangeSignal(c0);
      float distanceToRange = abs(signal.x - v.z);
      float chromatic = 1.0;
      if (s.x > 2.5){
        distanceToRange = abs(fract(signal.y-v.z+0.5)-0.5)*2.0;
        chromatic = signal.z;
      }
      coverage = chromatic * (1.0 - smoothstep(b.z * (1.0-s.z), b.z, distanceToRange));
    }
    if (s.x != 5.0 && v.w >= 0.0){
      vec2 endpoints = texture(u_maskRefinements,vec3(v_uv,v.w)).rg;
      coverage = mix(endpoints.x,endpoints.y,coverage);
    }
    if (s.w > 0.5) coverage = 1.0 - coverage;
    localEdit += coverage * v.xy;
  }
  if (u_maskCount > 0) c *= exp2(clamp(localEdit.x,-12.0,12.0));

  // The REGION's brightness. Exposure is folded in analytically rather than by
  // rebuilding the guide: in perceptual space a linear gain g becomes a
  // multiply by g^(1/2.2). That stays exact only because eps is RELATIVE
  // (var + eps*mean*mean), which makes a invariant under the gain and b scale
  // with it - an absolute eps would make the mask's shape morph as exposure
  // moves, and the halo would come back at the top of the slider.
  // The guide is stored upside down relative to this shader's v_uv, and it
  // must be flipped back on the way in.
  //
  // VERT flips Y, so the fragment at gl_FragCoord.y = 0 carries v_uv.y = 1 but
  // writes guide texel ROW 0. Sampling that texture later at v = 1 reads the
  // opposite row. Reading with a bare v_uv therefore mirrors the mask
  // vertically - the mask lands on the wrong half of the frame, and Shadows
  // darkens the sky while leaving the ground alone.
  //
  // This was invisible for a long time because every test image happened to be
  // left/right asymmetric or radially symmetric. A vertical flip shows up in
  // neither. Test tonal controls with a TOP/BOTTOM asymmetric image.
  vec2 ab = texture(u_guide, vec2(v_uv.x, 1.0 - v_uv.y)).rg;
  if (u_debug > 0.5){ fragColor = vec4(vec3(ab.x), 1.0); return; }
  float lp = clamp(pow(exp2(u_exposure), 1.0 / 2.2)
                   * (ab.x * perceptual(dot(c0, LUMA)) + ab.y), 0.0, 4.0);

  // ---- local contrast ----
  // The guided filter has already produced a piecewise-smooth BASE layer, so
  // detail = P / base comes for free: no extra passes, and edge-aware, which
  // is exactly why clarity at this radius does not halo the way an unsharp
  // mask would.
  //
  // Both work in STOPS - the log of a ratio, not a difference - and that is
  // what makes them exposure-invariant. P and base scale together under a
  // gain, so their ratio does not move.
  //
  // The three detail controls sit at three scales: sharpen at one pixel,
  // texture at a few (the mid-frequency band Lightroom's Texture works on),
  // clarity at the guide's own regional radius.
  float pOwn = perceptual(dot(c0, LUMA));
  if (u_clarity != 0.0){
    float base = max(ab.x * pOwn + ab.y, 1e-3);
    c *= exp2(u_clarity * 1.30 * log2(max(pOwn, 1e-3) / base));
  }
  if (u_texture != 0.0){
    vec2 t3 = u_texel * 3.0;
    vec3 midBlur = (fetchLinear(v_uv + vec2(t3.x, 0.0))
                  + fetchLinear(v_uv - vec2(t3.x, 0.0))
                  + fetchLinear(v_uv + vec2(0.0, t3.y))
                  + fetchLinear(v_uv - vec2(0.0, t3.y))) * 0.25;
    float midBase = max(perceptual(dot(midBlur, LUMA)), 1e-3);
    c *= exp2(u_texture * 0.90 * log2(max(pOwn, 1e-3) / midBase));
  }
  c = max(c, 0.0);

  float sm = 1.0 - smoothstep(0.0, 0.62, lp);
  float hm = smoothstep(0.38, 1.0, lp);

  // In STOPS, via exp2 - never as a linear 1.0 + s * gain * mask.
  //
  // That linear form goes NEGATIVE the moment s is negative and gain*mask
  // passes 1, and the max(c, 0.0) below then turns it into flat black shaped
  // like the blur kernel. exp2 cannot cross zero however hard a slider is
  // pushed, and stops are the unit these controls have always meant.
  // (And no backticks in here: this whole shader is a JS template literal.)
  c *= exp2(u_shadows    * 2.00 * sm);
  c *= exp2(u_highlights * 1.20 * hm);

  // Blacks and whites are endpoint controls, so they stay on the pixel's own
  // value - they are meant to clip, not to respect regions.
  float own = perceptual(dot(c, LUMA));
  c *= exp2(u_blacks * 1.00 * (1.0 - smoothstep(0.0, 0.28, own)));
  // A narrow white transition can outweigh an exposure increase when whites
  // are pulled down. This bright-region roll-on keeps the response monotonic
  // through that transition while retaining the same white-endpoint gain.
  c *= exp2(u_whites * 0.90 * smoothstep(0.60, 1.0, own));
  c = max(c, 0.0);

  // ---- display-referred ----
  vec3 d = displayTransform(c);
  d = applyContrast(d, u_contrast);

  if (u_curveOn > 0.5){
    d = vec3(texture(u_curve, vec2(d.r, 0.5)).r,
             texture(u_curve, vec2(d.g, 0.5)).g,
             texture(u_curve, vec2(d.b, 0.5)).b);
  }

  if(u_hslOn > 0.5) d = applyHsl(d);
  float l = dot(d, LUMA);
  d += (hueToRgb(u_shadowhue)    - 0.5) * u_shadowsat    * 0.45
       * (1.0 - smoothstep(0.0, 0.65, l));
  d += (hueToRgb(u_highlighthue) - 0.5) * u_highlightsat * 0.45
       * smoothstep(0.35, 1.0, l);
  if (u_midsat > 0.0){
    vec3 tint = hueToRgb(u_midhue);
    float midWeight = smoothstep(0.08,0.48,l) * (1.0-smoothstep(0.52,0.92,l));
    d += (tint - dot(tint,LUMA)) * (0.45*u_midsat*midWeight);
  }

  // vibrance leans on already-dull colours; saturation treats them alike
  l = dot(d, LUMA);
  float mx = max(d.r, max(d.g, d.b));
  float mn = min(d.r, min(d.g, d.b));
  float sat = (mx - mn) / max(mx, 1e-4);
  // Lightroom protects skin: oranges get roughly half the push. Without this
  // vibrance turns faces orange long before it does anything for a sky.
  float hue = 0.0;
  if (mx > mn){
    if (mx == d.r)      hue = mod((d.g - d.b) / (mx - mn), 6.0);
    else if (mx == d.g) hue = (d.b - d.r) / (mx - mn) + 2.0;
    else                hue = (d.r - d.g) / (mx - mn) + 4.0;
    hue /= 6.0;
  }
  float skin = 1.0 - 0.55 * exp(-pow((hue - 0.055) / 0.055, 2.0));
  d = mix(vec3(l), d, 1.0 + u_vibrance * (1.0 - sat) * 1.5 * skin);
  l = dot(d, LUMA);
  d = mix(vec3(l), d, 1.0 + u_saturation);
  if (localEdit.y != 0.0) d = mix(vec3(dot(d,LUMA)), d, max(0.0,1.0+localEdit.y));

  if (u_vignette != 0.0){
    vec2 q = (v_uv - 0.5) * vec2(max(u_aspect, 1.0), max(1.0 / u_aspect, 1.0));
    d *= 1.0 - u_vignette * smoothstep(0.22, 0.78, length(q));
  }

  if (u_grain > 0.0){
    vec2 p = v_uv / max(u_texel.x, 1e-6) * 0.5;
    float n = fract(sin(dot(floor(p), vec2(127.1, 311.7))) * 43758.5453) - 0.5;
    d += n * u_grain * 0.14 * (1.0 - abs(dot(d, LUMA) * 2.0 - 1.0));
  }

  fragColor = vec4(clamp(d, 0.0, 1.0), 1.0);
}`;

/* ------------------------------------------------- white balance maths --- */
/* A real chromatic adaptation. The slider names a colour temperature for the
   light the scene was under; adapting from that to the 5500K reference is what
   warms or cools the picture, and it keeps neutrals neutral at every setting -
   which ad-hoc RGB gains cannot do.

   For a RAW, LibRaw has already applied the camera's own white balance, so
   5500 here means "as shot" rather than an absolute measurement. The
   behaviour is right even though the number is relative.                    */

const REF_K = 5500;

function kelvinToXY(T){
  const t = Math.max(1667, Math.min(25000, T));
  const t2 = t * t, t3 = t2 * t;
  const x = t <= 4000
    ? -0.2661239e9 / t3 - 0.2343589e6 / t2 + 0.8776956e3 / t + 0.179910
    : -3.0258469e9 / t3 + 2.1070379e6 / t2 + 0.2226347e3 / t + 0.240390;
  const x2 = x * x, x3 = x2 * x;
  const y = t <= 2222
    ? -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683
    : t <= 4000
    ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
    :  3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

const M_BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const M_BRADFORD_INV = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
const M_XYZ2RGB = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252];
const M_RGB2XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.0721750, 0.0193339, 0.1191920, 0.9503041];

const mat3mul = (A, B) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let col = 0; col < 3; col++)
    o[r * 3 + col] = A[r * 3] * B[col] + A[r * 3 + 1] * B[3 + col] + A[r * 3 + 2] * B[6 + col];
  return o;
};
const mat3vec = (A, v) => [
  A[0] * v[0] + A[1] * v[1] + A[2] * v[2],
  A[3] * v[0] + A[4] * v[1] + A[5] * v[2],
  A[6] * v[0] + A[7] * v[1] + A[8] * v[2],
];

// The endpoints are deliberately narrower than Lightroom prints (it goes to
// 2000K/50000K). grain adapts inside sRGB primaries, and past roughly this
// range a bright neutral falls outside the gamut and a channel clips to 0 or
// 255 - which reads as a broken render rather than a warm photograph.
const TEMP_MIN_K = 2800, TEMP_MAX_K = 10000;

// slider -1..1 -> kelvin, interpolated in mired because that is the scale on
// which equal steps look like equal changes
function tempToKelvin(t){
  const refM = 1e6 / REF_K;
  const m = t <= 0 ? refM + (-t) * (1e6 / TEMP_MIN_K - refM)
                   : refM - t * (refM - 1e6 / TEMP_MAX_K);
  return 1e6 / m;
}

function kelvinToTemp(K){
  const k = Math.max(TEMP_MIN_K, Math.min(TEMP_MAX_K, K || REF_K));
  const m = 1e6 / k, refM = 1e6 / REF_K;
  const t = m >= refM ? -(m - refM) / (1e6 / TEMP_MIN_K - refM)
                      :  (refM - m) / (refM - 1e6 / TEMP_MAX_K);
  return Math.max(-1, Math.min(1, t));
}

function wbMatrix(temp, tint){
  const [sx, sy0] = kelvinToXY(tempToKelvin(temp));
  // tint runs green-magenta, across the locus rather than along it
  const sy = Math.max(0.05, sy0 + tint * 0.035);
  const src = [sx / sy, 1, (1 - sx - sy) / sy];
  const [dx, dy] = kelvinToXY(REF_K);
  const dst = [dx / dy, 1, (1 - dx - dy) / dy];

  const s = mat3vec(M_BRADFORD, src), d = mat3vec(M_BRADFORD, dst);
  const diag = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
  const adapt = mat3mul(M_BRADFORD_INV, mat3mul(diag, M_BRADFORD));
  const m = mat3mul(M_XYZ2RGB, mat3mul(adapt, M_RGB2XYZ));
  // WebGL wants column-major
  return new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
}

/* ------------------------------------------------------------ gl state --- */

let gl, tex, guideTex = [], guideFB = [], curveTex;
let programs = {}, active = null;
let guideW = 0, guideH = 0, guideFinal = 0;
let guideFloat = true;          // false -> the RGBA8 two-dimensional fallback
let debugMask = false;          // paints mean_a instead of the photo

// sqrt(EPS) is a RELATIVE local-contrast threshold: 0.01 means "stop smoothing
// where local contrast exceeds about 10%". Relative rather than absolute is
// what keeps the mask invariant under exposure - see the note in FRAG.
const GUIDE_EPS = 0.01;

const BOX_UNIT = 3;             // the guide chain ping-pongs here, so units 0
                                // (source), 1 (guide) and 2 (curve) are never
                                // disturbed and render() can keep assuming them

function initGL(){
  gl = cv.getContext("webgl2", {
    alpha:false, antialias:false, premultipliedAlpha:false,
    preserveDrawingBuffer:true,     // so toBlob() can read the frame back
  });
  if (!gl) throw new Error("this browser has no WebGL2");

  guideFloat = !!(gl.getExtension("EXT_color_buffer_float")
               || gl.getExtension("EXT_color_buffer_half_float"));

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const build = (fragSrc, names) => {
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fragSrc));
    // pin a_pos to 0 everywhere, so one buffer setup serves every program
    gl.bindAttribLocation(prog, 0, "a_pos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const uni = {};
    for (const n of names) uni[n] = gl.getUniformLocation(prog, "u_" + n);
    return {prog, uni};
  };

  const editUniforms = CONTROLS.map(c => c.k)
    .concat(["bypass", "rangeSample", "rangeWindow", "aspect", "texel", "img", "guide", "curve", "wb", "rawProfile",
             "curveOn", "debug", "hsl[0]", "hslOn", "maskCount", "maskBounds[0]", "maskShape[0]", "maskValue[0]", "peopleMasks", "brushMasks", "maskRefinements"]);
  programs.ldr = build(FRAG("ldr"), editUniforms);
  programs.raw = build(FRAG("raw"), editUniforms);
  programs.guideLdr = build(GUIDE_FRAG("ldr"), ["img", "span"]);
  programs.guideRaw = build(GUIDE_FRAG("raw"), ["img", "span"]);
  programs.stats1 = build(BOX_FRAG("x", "stats1"), ["src", "eps"]);
  programs.stats2 = build(BOX_FRAG("y", "stats2"), ["src", "eps"]);
  programs.ab1    = build(BOX_FRAG("x", "ab1"),    ["src", "eps"]);
  programs.ab2    = build(BOX_FRAG("y", "ab2"),    ["src", "eps"]);
  // A plain HORIZONTAL box over (a, b). The float chain never needs it - ab1
  // already boxes horizontally while computing a and b per tap - but the 8-bit
  // fallback does, because box2d has emitted (a, b) already and feeding that to
  // ab1 would have it read a as a mean and b as a variance.
  programs.abX    = build(BOX_FRAG("x", "ab2"),    ["src", "eps"]);
  programs.box2d  = build(BOX2D_FRAG,              ["src", "eps"]);

  for (const p of [programs.ldr, programs.raw]){
    gl.useProgram(p.prog);
    gl.uniform1i(p.uni.img, 0);
    gl.uniform1i(p.uni.guide, 1);
    gl.uniform1i(p.uni.curve, 2);
    gl.uniform1i(p.uni.peopleMasks, 5);
    gl.uniform1i(p.uni.brushMasks, 6);
    gl.uniform1i(p.uni.maskRefinements, GrainMaskRefinements.unit);
  }
  initPeopleTexture();
  updateBrushTexture([],1,1);
  GrainMaskRefinements.release(gl);
  GrainMaskRefinements.upload(gl,[],1,1);
  for (const p of [programs.guideLdr, programs.guideRaw]) {
    gl.useProgram(p.prog); gl.uniform1i(p.uni.img, 0);
  }
  for (const n of ["stats1", "stats2", "ab1", "ab2", "abX", "box2d"]){
    gl.useProgram(programs[n].prog);
    gl.uniform1i(programs[n].uni.src, BOX_UNIT);
    gl.uniform1f(programs[n].uni.eps, GUIDE_EPS);
  }

  active = programs.ldr;
  gl.useProgram(active.prog);

  // one fullscreen triangle - cheaper than a quad and has no seam
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  gl.activeTexture(gl.TEXTURE0);
  tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  // two guide targets, ping-ponged through the chain
  for (let i = 0; i < 2; i++){
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    // Only the final texture is ever sampled with filtering; the chain uses
    // texelFetch. LINEAR on a non-filterable float target would make it
    // INCOMPLETE and sample as (0,0,0,1) with no error at all - half-float is
    // filterable in core WebGL2, so this is safe, but it is why the chain does
    // not rely on it.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    guideTex.push(t);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    guideFB.push(fb);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  curveTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, curveTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
  uploadCurve(null);
}

function useProgram(mode){
  active = programs[mode];
  gl.useProgram(active.prog);
}

// The canvas is the image's own size, and CSS scales it down to fit. Export is
// then just toBlob() on the same canvas - preview and file come out of one
// shader chain, so they can never drift apart.
function sizeTo(w, h){
  cv.width = w; cv.height = h;
  const s = Math.min(1, GUIDE_MAX / Math.max(w, h));
  guideW = Math.max(1, Math.round(w * s));
  guideH = Math.max(1, Math.round(h * s));

  gl.activeTexture(gl.TEXTURE0);
  for (const t of guideTex){
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (guideFloat)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, guideW, guideH, 0,
                    gl.RG, gl.HALF_FLOAT, null);
    else
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, guideW, guideH, 0,
                    gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  // There was no completeness check anywhere in this file, and with float
  // formats the failure mode is silent: a non-renderable target turns every
  // draw into a no-op and the guide reads back as zeros.
  for (let i = 0; i < guideFB.length; i++){
    gl.bindFramebuffer(gl.FRAMEBUFFER, guideFB[i]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && guideFloat){
      guideFloat = false;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return sizeTo(w, h);                       // retry once in the 8-bit tier
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, tex);
}

function uploadLDR(bitmap){
  sizeTo(bitmap.width, bitmap.height);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
}

function uploadRAWFromHeap(M, w, h, colors){
  sizeTo(w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // An integer texture can never be filtered - NEAREST is the only legal
  // choice, and costs nothing because the canvas is 1:1 with the texture.
  // Framing and view transforms sample the rendered Canvas2D output instead.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  // Rows are w*colors*2 bytes and w is often odd, so the default 4-byte
  // unpack alignment would shear the image.
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  // A view straight onto the wasm heap. LibRaw hands back 3 channels; taking
  // them as RGB16UI avoids materialising a second ~90MB RGBA copy in JS.
  const view = new Uint16Array(M.HEAPU16.buffer, M._grain_data(), w * h * colors);
  const [internal, format] = colors === 3
    ? [gl.RGB16UI, gl.RGB_INTEGER] : [gl.RGBA16UI, gl.RGBA_INTEGER];
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format,
                gl.UNSIGNED_SHORT, view);
}

/* Built once per photo. Everything after P1 runs on a texture a couple of
   hundred pixels across, so the whole chain costs a fraction of a frame. */
function buildGuide(mode){
  // render() leaves the finished guide bound on unit 1 and this writes to that
  // same texture. Legal today only because no program in the chain declares a
  // sampler there - one added uniform away from a feedback loop that silently
  // turns every draw into a no-op.
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);

  gl.viewport(0, 0, guideW, guideH);

  // P1: the only pass that reads the source, so the only one built per mode.
  const g = mode === "raw" ? programs.guideRaw : programs.guideLdr;
  gl.useProgram(g.prog);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform2f(g.uni.span, 1 / guideW, 1 / guideH);
  gl.bindFramebuffer(gl.FRAMEBUFFER, guideFB[0]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const chain = guideFloat
    ? ["stats1", "stats2", "ab1", "ab2"]
    : ["box2d", "abX", "ab2"];   // box2d already emits (a, b), so what follows
                                 // it must be PLAIN boxes, not ab1
  let src = 0;
  for (const name of chain){
    const p = programs[name];
    gl.useProgram(p.prog);
    gl.activeTexture(gl.TEXTURE0 + BOX_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, guideTex[src]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, guideFB[1 - src]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    src = 1 - src;
  }
  guideFinal = src;

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, cv.width, cv.height);
  gl.activeTexture(gl.TEXTURE0 + BOX_UNIT);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, guideTex[guideFinal]);
  gl.activeTexture(gl.TEXTURE0);
  gl.useProgram(active.prog);
}

/* A 256-entry lookup built from the curve's control points. Sampling a texture
   beats evaluating a spline per pixel, and it keeps the shader indifferent to
   how the curve is defined. */
function uploadCurve(points){
  const N = 256;
  const data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++){
    const x = i / (N - 1);
    const y = points ? curveAt(points, x) : x;
    for (let channel = 0; channel < 3; channel++){
      const curve = points && edits.channelCurves?.[channel];
      const value = curve && !curveIsIdentity(curve) ? curveAt(curve,y) : y;
      data[i*4+channel] = Math.max(0,Math.min(255,Math.round(value*255)));
    }
    data[i * 4 + 3] = 255;
  }
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, curveTex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.activeTexture(gl.TEXTURE0);
}

/* Monotonic cubic (Fritsch-Carlson). A plain Catmull-Rom overshoots between
   close points, which on a tone curve shows up as a curve that dips the wrong
   way between two points you dragged next to each other. */
function curveAt(pts, x){
  const p = pts.slice().sort((a, b) => a[0] - b[0]);
  const n = p.length;
  if (n === 0) return x;
  if (n === 1) return p[0][1];
  if (x <= p[0][0]) return p[0][1];
  if (x >= p[n - 1][0]) return p[n - 1][1];

  const d = [], m = [];
  for (let i = 0; i < n - 1; i++)
    d.push((p[i + 1][1] - p[i][1]) / Math.max(1e-6, p[i + 1][0] - p[i][0]));
  m.push(d[0]);
  for (let i = 1; i < n - 1; i++)
    m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++){
    if (d[i] === 0){ m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9){ const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let i = 0;
  while (i < n - 2 && x > p[i + 1][0]) i++;
  const h = p[i + 1][0] - p[i][0], t = (x - p[i][0]) / h;
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p[i][1] + (t3 - 2 * t2 + t) * h * m[i]
       + (-2 * t3 + 3 * t2) * p[i + 1][1] + (t3 - t2) * h * m[i + 1];
}

let pending = false;
let renderFrame = null;
function uploadMaskUniforms(masks){
  gl.uniform1i(active.uni.maskCount,masks.length);
  if(typeof updateBrushTexture==="function")updateBrushTexture(masks,cv.width,cv.height);
  const refinementIndices=typeof GrainMaskRefinements!=="undefined" ?
    GrainMaskRefinements.upload(gl,masks,cv.width,cv.height) : [];
  if (!masks.length) return;
  updatePeopleTexture(masks);
  const bounds = [], shapes = [], adjustments = [];
  let brushLayer=0;
  for (const [maskIndex,mask] of masks.entries()){
    bounds.push(mask.x,mask.y,mask.width,mask.height);
    shapes.push(mask.shape==="brush" ? 5 : isRasterMaskShape(mask.shape) ? 4 : ["linear","radial","luminance","hue"].indexOf(mask.shape),
      mask.angle * Math.PI / 180,mask.feather,Number(mask.invert));
    const index=mask.shape==="brush"?brushLayer++:(refinementIndices[maskIndex]??-1);
    adjustments.push(mask.exposure,mask.saturation,mask.center,index);
  }
  gl.uniform4fv(active.uni["maskBounds[0]"],bounds);
  gl.uniform4fv(active.uni["maskShape[0]"],shapes);
  gl.uniform4fv(active.uni["maskValue[0]"],adjustments);
}
function renderNow(){
  if (!current || !active) return;
  gl.useProgram(active.prog);
  for (const c of CONTROLS) gl.uniform1f(active.uni[c.k], edits[c.k]);
  gl.uniform1f(active.uni.bypass, bypass ? 1 : 0);
  gl.uniform1f(active.uni.rawProfile, edits.rawProfile === "natural" ? 1 : 0);
  const detailTexel = typeof detailSamplingTexel === "function" ? detailSamplingTexel() : [1 / cv.width, 1 / cv.height];
  gl.uniform2f(active.uni.texel, detailTexel[0], detailTexel[1]);
  gl.uniform1f(active.uni.aspect, cv.width / cv.height);
  gl.uniformMatrix3fv(active.uni.wb, false, wbMatrix(edits.temp, edits.tint));
  const curveOn = !curveIsIdentity(edits.curve) || edits.channelCurves?.some(points => !curveIsIdentity(points));
  gl.uniform1f(active.uni.curveOn, curveOn ? 1 : 0);
  gl.uniform1f(active.uni.debug, debugMask ? 1 : 0);
  gl.uniform3fv(active.uni["hsl[0]"], new Float32Array(edits.hsl.flat()));
  gl.uniform1f(active.uni.hslOn, edits.hsl.some(b => b.some(v => v !== 0)) ? 1 : 0);
  uploadMaskUniforms(edits.masks || []);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (typeof GrainOptics !== "undefined") GrainOptics.invalidate();
  if (typeof drawPreview === "function") drawPreview();
  if (typeof scheduleHistogram === "function" && !exportBusy) scheduleHistogram();
}
function render({inAnimationFrame = false} = {}){
  // A slider already batches its updates in RAF. Draw in that same frame so
  // the photo and handle reach the screen together rather than one frame apart.
  if (inAnimationFrame){
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    renderFrame = null;pending = false;
    if (!exportBusy) renderNow();
    return;
  }
  if (pending) return;
  pending = true;
  renderFrame = requestAnimationFrame(() => {
    pending = false;renderFrame = null;
    if (!exportBusy) renderNow();
  });
}

const curveIsIdentity = pts =>
  !pts || pts.length < 2 ||
  (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 &&
   pts[1][0] === 1 && pts[1][1] === 1);

/* -------------------------------------------------------------- panel ---- */
/* Each control shows its value in its own units - stops, kelvin, degrees,
   -100..100 - so the number you read and the number you may type are the same
   thing, and both have to convert back to what the shader wants. */

const neutralOf = c => NEUTRAL[c.k] ?? 0;

function displayNumber(c, v){
  if (c.ev)  return (+v).toFixed(2);
  if (c.k === "temp") return String(Math.round(tempToKelvin(v) / 10) * 10);
  if (c.hue) return String(Math.round(v * 360));
  return String(Math.round(v * 100));
}

function displayText(c, v){
  const n = displayNumber(c, v);
  if (c.ev)  return (v > 0 ? "+" : "") + n + " EV";
  if (c.k === "temp") return n + "K";
  if (c.hue) return n + "°";
  if (c.uni) return n;
  return (v > 0 ? "+" : "") + n;
}

function parseDisplay(c, text){
  const n = parseFloat(String(text).replace(/[^0-9.eE+-]/g, ""));
  if (!Number.isFinite(n)) return null;
  let v;
  if (c.ev)  v = n;
  else if (c.k === "temp") v = kelvinToTemp(n);
  else if (c.hue) v = (((n % 360) + 360) % 360) / 360;
  else v = n / 100;
  return Math.max(c.min, Math.min(c.max, v));
}

function setControl(c, v){
  if (!current || imageLoading) return;
  commitEditChange(() => { edits[c.k] = v; });
}

const resetControl = c => setControl(c, neutralOf(c));

function sliderEditingEnabled(){
  return !!current && !imageLoading && !exportBusy;
}
function sliderTargetIdentity(){
  return current && db ? db.name + ":" + current.id + ":" + imageLoadGeneration + ":" + libraryGeneration : null;
}

/* Click the number to type one. Escape cancels, Enter or losing focus
   commits, and whatever you type is clamped to the slider's own range. */
function editValue(c){
  const el = $("#v-" + c.k);
  if (!el || el.querySelector("input")) return;
  el.textContent = "";
  const inp = document.createElement("input");
  inp.className = "valedit";
  inp.type = "text";
  inp.inputMode = "decimal";
  inp.value = displayNumber(c, edits[c.k]);
  el.appendChild(inp);
  inp.focus();
  inp.select();

  let done = false;
  const finish = commit => {
    if (done) return;
    done = true;
    const v = commit ? parseDisplay(c, inp.value) : null;
    if (v === null) paintRow(c); else setControl(c, v);
  };
  inp.addEventListener("keydown", e => {
    e.stopPropagation();                  // don't let \ reach the compare key
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  inp.addEventListener("blur", () => finish(true));
}

function buildPanel(){
  for (const c of CONTROLS){
    const row = document.createElement("div");
    row.className = "row";
    row.dataset.k = c.k;
    row.innerHTML =
      '<div class="head"><label for="s-' + c.k + '">' + c.label + '</label>' +
      '<div class="slider-values"><span class="val" tabindex="0" role="button" aria-label="Edit ' + c.label + ' value" id="v-' + c.k + '" title="click to type a value">0</span>' +
      '<button type="button" class="slider-reset" id="reset-' + c.k + '" aria-label="Reset ' + c.label + '" title="Reset ' + c.label + '" disabled>↺</button></div></div>' +
      '<input type="range" id="s-' + c.k + '" min="' + c.min + '" max="' + c.max +
      '" step="' + c.step + '" value="' + neutralOf(c) + '">';
    $("#g-" + c.g).appendChild(row);

    const input = row.querySelector("input");
    bindRangeSlider(input, {
      getValue: () => edits[c.k],
      setValue: (value, frame = {}) => {
        edits[c.k] = value;
        paintRow(c);render(frame);queueSave();
      },
      neutral: neutralOf(c),
      formatValue: value => displayNumber(c, value) + (c.ev ? " EV" : c.k === "temp" ? " kelvin" : c.hue ? " degrees" : " percent"),
      isEnabled: sliderEditingEnabled,
      identity: sliderTargetIdentity,
      beginGesture: beginEditGesture,
      endGesture: endEditGesture
    });
    row.querySelector(".slider-reset").addEventListener("click", () => { if(sliderEditingEnabled()) resetControl(c); });
    const val = row.querySelector(".val");
    val.addEventListener("click", () => { if(current && !imageLoading) editValue(c); });
    val.addEventListener("keydown", e => { if(["Enter"," "].includes(e.key) && current && !imageLoading){e.preventDefault();editValue(c);} });
  }
}

function paintRow(c){
  const v = edits[c.k];
  const el = $("#v-" + c.k);
  el.textContent = displayText(c, v);
  // a hue reads as a number but means a colour, so show the colour
  if (c.hue) el.style.color = "hsl(" + Math.round(v * 360) + " 70% 62%)";
  document.querySelector('.row[data-k="' + c.k + '"]')
    .classList.toggle("touched", Math.abs(v - neutralOf(c)) > 1e-6);
  if (typeof syncRangeSlider === "function") syncRangeSlider($("#s-" + c.k));
  const reset = $("#reset-" + c.k);
  if (reset) reset.disabled = !sliderEditingEnabled() || Math.abs(v - neutralOf(c)) <= 1e-6;
  el.setAttribute("aria-disabled", String(!sliderEditingEnabled()));
}

function syncPanel(){
  for (const c of CONTROLS){
    $("#s-" + c.k).value = edits[c.k];
    paintRow(c);
  }
  if (typeof syncExtraTools === "function") syncExtraTools();
}

/* --------------------------------------------------------- tone curve --- */
/* A point curve over the display-referred image, the last thing before colour.
   Drag to shape, click empty space to add a point, double-click one to remove
   it. The two endpoints can slide along their edges but cannot be deleted. */

const curveEl = () => $("#curve");
const CURVE_PAD = 10;
let curveChannel = -1;
function activeCurve(){return curveChannel < 0 ? edits.curve : edits.channelCurves[curveChannel];}
let dragPoint = -1;
let selectedCurvePoint = -1;

function updateCurveSelection(){
  const button = $("#btn-curve-remove");
  if (button) button.disabled = !current || imageLoading || selectedCurvePoint <= 0 || selectedCurvePoint >= activeCurve().length - 1;
}

function removeSelectedCurvePoint(){
  if (!current || imageLoading || selectedCurvePoint <= 0 || selectedCurvePoint >= activeCurve().length - 1) return;
  commitEditChange(() => { activeCurve().splice(selectedCurvePoint, 1); });
  selectedCurvePoint = -1;
  updateCurveSelection();
}

function curveToPx(p, w, h){
  return [CURVE_PAD + p[0] * (w - 2 * CURVE_PAD),
          h - CURVE_PAD - p[1] * (h - 2 * CURVE_PAD)];
}
function pxToCurve(x, y, w, h){
  return [Math.max(0, Math.min(1, (x - CURVE_PAD) / (w - 2 * CURVE_PAD))),
          Math.max(0, Math.min(1, (h - CURVE_PAD - y) / (h - 2 * CURVE_PAD)))];
}

function paintCurve(){
  const cvs = curveEl();
  if (!cvs) return;
  const ctx = cvs.getContext("2d");
  const w = cvs.width, h = cvs.height;
  const css = getComputedStyle(document.documentElement);
  const col = n => css.getPropertyValue(n).trim() || "#888";
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = col("--panel");
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = col("--border");
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++){
    const t = i / 4;
    ctx.beginPath();
    ctx.moveTo(CURVE_PAD + t * (w - 2 * CURVE_PAD), CURVE_PAD);
    ctx.lineTo(CURVE_PAD + t * (w - 2 * CURVE_PAD), h - CURVE_PAD);
    ctx.moveTo(CURVE_PAD, CURVE_PAD + t * (h - 2 * CURVE_PAD));
    ctx.lineTo(w - CURVE_PAD, CURVE_PAD + t * (h - 2 * CURVE_PAD));
    ctx.stroke();
  }
  // the identity line, so a departure from it is visible
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(...curveToPx([0, 0], w, h));
  ctx.lineTo(...curveToPx([1, 1], w, h));
  ctx.stroke();
  ctx.setLineDash([]);

  const pts = activeCurve();
  ctx.strokeStyle = col(["--red","--green","--blue"][curveChannel] || "--yellow");
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i <= 64; i++){
    const x = i / 64;
    const [px, py] = curveToPx([x, Math.max(0, Math.min(1, curveAt(pts, x)))], w, h);
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();

  ctx.fillStyle = col("--text");
  for (const [index, p] of pts.entries()){
    const [px, py] = curveToPx(p, w, h);
    ctx.beginPath();
    ctx.arc(px, py, index === selectedCurvePoint ? 5 : 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  updateCurveSelection();
}

function curveHit(x, y, w, h){
  const pts = activeCurve();
  for (let i = 0; i < pts.length; i++){
    const [px, py] = curveToPx(pts[i], w, h);
    if ((px - x) ** 2 + (py - y) ** 2 < 100) return i;
  }
  return -1;
}

function curveChanged(){
  activeCurve().sort((a, b) => a[0] - b[0]);
  uploadCurve(edits.curve);
  paintCurve();
  render();
  queueSave();
}

function bindCurve(){
  const cvs = curveEl();
  if (!cvs) return;
  $("#curve-channel").addEventListener("change",event => {
    endEditGesture();
    dragPoint = selectedCurvePoint = -1;
    curveChannel = Number(event.target.value);
    paintCurve();
  });
  const local = e => {
    const r = cvs.getBoundingClientRect();
    return [(e.clientX - r.left) * cvs.width / r.width,
            (e.clientY - r.top) * cvs.height / r.height];
  };

  cvs.addEventListener("pointerdown", e => {
    if (!current || imageLoading) return;
    beginEditGesture();
    const [x, y] = local(e);
    const hit = curveHit(x, y, cvs.width, cvs.height);
    if (hit >= 0){ dragPoint = hit; }
    else {
      activeCurve().push(pxToCurve(x, y, cvs.width, cvs.height));
      activeCurve().sort((a, b) => a[0] - b[0]);
      dragPoint = curveHit(x, y, cvs.width, cvs.height);
      curveChanged();
    }
    selectedCurvePoint = dragPoint;
    paintCurve();
    cvs.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  cvs.addEventListener("pointermove", e => {
    if (dragPoint < 0 || imageLoading) return;
    const [x, y] = local(e);
    const p = pxToCurve(x, y, cvs.width, cvs.height);
    const pts = activeCurve();
    // endpoints keep their x pinned; interior points stay between neighbours
    if (dragPoint === 0) p[0] = 0;
    else if (dragPoint === pts.length - 1) p[0] = 1;
    else p[0] = Math.max(pts[dragPoint - 1][0] + 0.01,
                         Math.min(pts[dragPoint + 1][0] - 0.01, p[0]));
    pts[dragPoint] = p;
    uploadCurve(edits.curve);
    paintCurve();
    render();
    queueSave();
    e.preventDefault();
  });

  const end = e => {
    if (dragPoint < 0) return;
    dragPoint = -1;
    queueSave();
    endEditGesture();
    try { cvs.releasePointerCapture(e.pointerId); } catch (err){}
  };
  cvs.addEventListener("pointerup", end);
  cvs.addEventListener("pointercancel", end);

  cvs.addEventListener("dblclick", e => {
    if (!current || imageLoading) return;
    const [x, y] = local(e);
    const hit = curveHit(x, y, cvs.width, cvs.height);
    if (hit > 0 && hit < activeCurve().length - 1){
      selectedCurvePoint = hit;
      removeSelectedCurvePoint();
    }
    e.preventDefault();
  });
  const remove = $("#btn-curve-remove");
  if (remove) remove.addEventListener("click", removeSelectedCurvePoint);
  cvs.tabIndex = 0;
  cvs.setAttribute("aria-label", "Tone curve. Left and right select a point; up and down change its brightness. Press Insert to add a point, Delete to remove it.");
  cvs.addEventListener("keydown", e => {
    if (!current || imageLoading) return;
    if (["ArrowLeft","ArrowRight"].includes(e.key)){
      selectedCurvePoint = Math.max(0,Math.min(activeCurve().length-1,(selectedCurvePoint<0?0:selectedCurvePoint)+(e.key==="ArrowRight"?1:-1)));
      paintCurve(); e.preventDefault(); return;
    }
    if (["ArrowUp","ArrowDown"].includes(e.key)){
      if(selectedCurvePoint<0) selectedCurvePoint=0;
      commitEditChange(() => { const p=activeCurve()[selectedCurvePoint]; p[1]=Math.max(0,Math.min(1,p[1]+(e.key==="ArrowUp"?1:-1)*(e.shiftKey?.1:.01))); });
      e.preventDefault(); return;
    }
    if (e.key==="Insert" && activeCurve().length<32){
      let gap=0,index=0; for(let i=0;i<activeCurve().length-1;i++){const d=activeCurve()[i+1][0]-activeCurve()[i][0]; if(d>gap){gap=d;index=i;}}
      const x=(activeCurve()[index][0]+activeCurve()[index+1][0])/2;
      commitEditChange(() => {activeCurve().splice(index+1,0,[x,curveAt(activeCurve(),x)]);});selectedCurvePoint=index+1;paintCurve();e.preventDefault();return;
    }
    if (e.key === "Delete" || e.key === "Backspace"){
      removeSelectedCurvePoint();
      e.preventDefault();
    }
  });
}

/* ------------------------------------------------------- local storage --- */
/* Nothing on this page is ever uploaded. Photos live in this browser, in
   IndexedDB, in a database named for the account - so two people sharing a
   laptop never see each other's pictures, and the server holds nothing to
   leak in the first place.

   Three stores rather than one, deliberately. `photos` is the small record
   plus its thumbnail, `sources` is the original file, `edits` is the slider
   positions. Put the source in the photo record and listing the filmstrip
   drags every original into memory; put the edits there too and every
   slider-drag rewrites a 40MB row.                                          */

const WORK_MAX = 4096;   // working long edge; a 45MP R5 half-decodes to 4095

let db = null;

function openDB(user){
  return new Promise((res, rej) => {
    const rq = indexedDB.open("grain-" + user, 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      for (const s of ["photos", "sources", "edits"])
        if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, {keyPath:"id"});
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror  = () => rej(rq.error);
  });
}
const idb = (store, mode, fn) => new Promise((res, rej) => {
  const t = db.transaction(store, mode);
  const r = fn(t.objectStore(store));
  t.oncomplete = () => res(r && r.result);
  t.onerror = () => rej(t.error);
  t.onabort = () => rej(t.error);
});
const dbGet = (s, id) => idb(s, "readonly",  o => o.get(id));
const dbAll = (s)     => idb(s, "readonly",  o => o.getAll());
const dbPut = (s, v)  => idb(s, "readwrite", o => o.put(v));
const dbDel = (s, id) => idb(s, "readwrite", o => o.delete(id));

// Enqueue every request before returning: no asynchronous work may run inside
// an IndexedDB transaction, which would otherwise become inactive mid-import.
function dbAtomic(stores, write){
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error("local storage transaction failed"));
    try { write(transaction); }
    catch (error){ transaction.abort(); reject(error); }
  });
}

function accountStorageKey(suffix){
  if (!db || !db.name) throw new Error("sign in before using local storage");
  return db.name + ":" + suffix;
}

function requireCurrentLibrary(expectedDB, generation){
  if (!db || db !== expectedDB || libraryGeneration !== generation) throw new Error("the local account was closed; sign in again");
}

async function quotaLine(){
  try {
    const e = await navigator.storage.estimate();
    return (e.usage / 1073741824).toFixed(2) + " of " +
           (e.quota / 1073741824).toFixed(1) + " GB used on this device";
  } catch (e){ return ""; }
}

/* ---------------------------------------------------------------- exif --- */
/* A deliberately narrow reader: camera, lens, aperture, shutter, ISO, focal
   length, month. GPS tags are not in this table and must not be added - the
   site says out loud that they are never read.                              */
const EXIF_TAGS = {
  0x010F:"make", 0x0110:"model", 0xA434:"lens",
  0x829A:"shutter", 0x829D:"aperture", 0x8827:"iso",
  0x920A:"focal", 0x9003:"taken",
};

function readExifJPEG(buf){
  try {
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xFFD8) return {};
    let p = 2;
    while (p < v.byteLength - 4){
      if (v.getUint8(p) !== 0xFF) break;
      const marker = v.getUint8(p + 1), size = v.getUint16(p + 2);
      if (marker === 0xE1 && v.getUint32(p + 4) === 0x45786966)
        return readTiff(v, p + 10);
      if (marker === 0xDA) break;                  // start of scan: no more
      p += 2 + size;
    }
  } catch (e){ /* a malformed header costs the caption, never the photo */ }
  return {};
}

function readTiff(v, base){
  const le = v.getUint16(base) === 0x4949;
  const u16 = o => v.getUint16(base + o, le);
  const u32 = o => v.getUint32(base + o, le);
  const SIZES = {1:1, 2:1, 3:2, 4:4, 5:8, 7:1, 9:4, 10:8};
  const out = {};
  let depth = 0;
  (function ifd(off){
    if (depth++ > 4 || off <= 0 || base + off > v.byteLength - 2) return;
    const n = u16(off);
    for (let i = 0; i < n; i++){
      const e = off + 2 + i * 12;
      if (base + e + 12 > v.byteLength) return;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      if (tag === 0x8769){ ifd(u32(e + 8)); continue; }    // Exif sub-IFD
      const name = EXIF_TAGS[tag];
      if (!name) continue;
      const len = (SIZES[type] || 1) * count;
      const at = len <= 4 ? e + 8 : u32(e + 8);
      if (base + at + len > v.byteLength) continue;
      if (type === 2){
        let s = "";
        for (let k = 0; k < count - 1; k++) s += String.fromCharCode(v.getUint8(base + at + k));
        out[name] = s.trim();
      } else if (type === 5 || type === 10){
        const a = u32(at), b = u32(at + 4);
        out[name] = b ? a / b : 0;
      } else if (type === 3) out[name] = u16(at);
      else if (type === 4) out[name] = u32(at);
    }
  })(u32(4));
  return out;
}

const oneDp = n => +(+n).toFixed(1);

function captionFrom(m){
  const e = {};
  const make = (m.make || "").trim(), model = (m.model || m.camera || "").trim();
  if (model){
    // "Canon" + "Canon EOS R5" must not become "Canon Canon EOS R5"
    e.camera = (make && !model.toUpperCase().startsWith(make.split(/\s+/)[0].toUpperCase()))
      ? (make + " " + model) : model;
  }
  if (m.lens) e.lens = String(m.lens).trim();
  if (m.iso) e.iso = "ISO " + Math.round(m.iso);
  if (m.aperture) e.aperture = "f/" + oneDp(m.aperture);
  if (m.shutter) e.shutter = m.shutter >= 1 ? oneDp(m.shutter) + "s"
                                            : "1/" + Math.round(1 / m.shutter);
  if (Number.isFinite(m.focal) && m.focal>0){ e.focal = Math.round(m.focal) + "mm";e.focalMm=m.focal; }
  if (m.dngColorMatrices) e.dngColorMatrices=m.dngColorMatrices;
  if (typeof m.taken === "string" && m.taken) e.taken = m.taken.slice(0, 7).replace(/:/g, "-");
  else if (m.timestamp){
    const d = new Date(m.timestamp * 1000);
    if (!isNaN(d)) e.taken = d.toISOString().slice(0, 7);
  }
  return e;
}

/* -------------------------------------------------------------- decode --- */
/* JPEG and PNG go through the browser's own decoder, which also does the
   downscale at high quality and honours EXIF orientation for free. RAW goes
   through LibRaw compiled to WebAssembly - loaded lazily, so someone who only
   edits JPEGs never pays for the 281KB.                                     */

let rawModP = null;
function rawModule(){
  if (!rawModP){
    rawModP = new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "/libraw.js";
      s.onload = () => createLibRaw().then(res, rej);
      s.onerror = () => rej(new Error("could not load the raw decoder"));
      document.head.appendChild(s);
    }).catch(error => { rawModP = null; throw error; });
  }
  return rawModP;
}

async function decodeLDR(blob, {full = false} = {}){
  const probe = await createImageBitmap(blob, {imageOrientation:"from-image"});
  const scale = full ? 1 : Math.min(1, WORK_MAX / Math.max(probe.width, probe.height));
  if (scale === 1) return probe;
  const w = Math.round(probe.width * scale), h = Math.round(probe.height * scale);
  probe.close();
  return createImageBitmap(blob, {
    resizeWidth:w, resizeHeight:h, resizeQuality:"high",
    imageOrientation:"from-image",
  });
}

/* Decodes and leaves the pixels sitting in the wasm heap. The caller uploads
   straight from there and then calls release() - copying 11M pixels out first
   would cost ~90MB and a few hundred ms for nothing. */
async function decodeRAW(blob, {full = false} = {}){
  const M = await rawModule();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let ptr = 0, rc;
  try {
    ptr = M._malloc(bytes.length);
    if (!ptr) throw new RangeError("not enough memory to decode this RAW; try working resolution or a device with more memory");
    M.HEAPU8.set(bytes, ptr);
    rc = M._grain_decode(ptr, bytes.length, full ? 0 : 1);
    if (!full && rc === 0 && Math.max(M._grain_width(), M._grain_height()) < 2560)
      rc = M._grain_decode(ptr, bytes.length, 0);
    if (rc !== 0) throw new Error("LibRaw could not decode this file: " + M.UTF8ToString(M._grain_error()));
  } catch (error){
    try { M._grain_release(); } catch (ignored) {}
    if (error instanceof RangeError || (typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError)) rawModP = null;
    throw error;
  } finally { if (ptr) { try { M._free(ptr); } catch (ignored) { rawModP = null; } } }
  let meta = {};
  try { meta = JSON.parse(M.UTF8ToString(M._grain_meta()) || "{}"); } catch (e){}
  if (typeof GrainProfiles!=="undefined") meta.dngColorMatrices=GrainProfiles.dngColorMatrices(bytes);
  return {M, w:M._grain_width(), h:M._grain_height(),
          colors:M._grain_colors(), meta};
}

/* ----------------------------------------------------------- thumbnails --- */
const THUMB = 320;

async function thumbFromBitmap(bm){
  const s = Math.min(1, THUMB / Math.max(bm.width, bm.height));
  const w = Math.max(1, Math.round(bm.width * s)), h = Math.max(1, Math.round(bm.height * s));
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d").drawImage(bm, 0, 0, w, h);
  return c.convertToBlob({type:"image/jpeg", quality:0.82});
}

/* Sampled straight out of the wasm heap at thumbnail size, so the per-pixel
   gamma runs over ~70k pixels rather than 11M. */
async function thumbFromRaw(M, w, h, colors, rawProfile = "natural"){
  const s = Math.min(1, THUMB / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(h * s));
  const c = new OffscreenCanvas(tw, th);
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(tw, th);
  const base = M._grain_data() >> 1;
  const src = M.HEAPU16;
  for (let y = 0; y < th; y++){
    const sy = Math.floor(y * h / th);
    for (let x = 0; x < tw; x++){
      const sx = Math.floor(x * w / tw);
      const si = base + (sy * w + sx) * colors;
      const di = (y * tw + x) * 4;
      const rgb = Array.from({length:3},(_,k)=>src[si+Math.min(k,colors-1)]/65535);
      const display = rawDisplayColor(rgb,rawProfile);
      for (let k = 0; k < 3; k++){
        img.data[di + k] = Math.max(0, Math.min(255, Math.round(display[k] * 255)));
      }
      img.data[di + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c.convertToBlob({type:"image/jpeg", quality:0.82});
}

let statusTimer = null;
function status(msg, kind){
  const el = $("#status");
  el.textContent = msg;
  el.className = kind || "";
  clearTimeout(statusTimer);
  if (kind === "ok") statusTimer = setTimeout(() => { el.textContent = ""; }, 2200);
}

function queueSave(){
  if (!current || imageLoading || !db) return;
  clearTimeout(saveTimer);
  const snapshot = {id:current.id, ...freshEdits(edits)};
  pendingSaves.set(current.id, snapshot);
  if (typeof recordEditHistory === "function") recordEditHistory();
  persistSaveJournal();
  status("editing…");
  saveTimer = setTimeout(() => { save().catch(() => {}); }, 500);
}

function persistSaveJournal(){
  if (!db) return;
  try {
    const key = accountStorageKey("unsavedEdits");
    if (pendingSaves.size) localStorage.setItem(key, JSON.stringify([...pendingSaves.values()]));
    else localStorage.removeItem(key);
  } catch (error){ /* IndexedDB still saves when localStorage is full. */ }
}

function save(){
  clearTimeout(saveTimer);
  saveTimer = null;
  if (saveWork) return saveWork;
  saveWork = (async () => {
    while (pendingSaves.size){
      const [id, snapshot] = pendingSaves.entries().next().value;
      await dbPut("edits", snapshot);
      // A newer drag event may have queued another snapshot while this wrote.
      if (pendingSaves.get(id) === snapshot) pendingSaves.delete(id);
      persistSaveJournal();
    }
    saveRetryDelay = 1000;
    if (current && !imageLoading) status("saved", "ok");
  })().catch(error => {
    persistSaveJournal();
    status("save failed; edits kept for retry: " + error.message, "err");
    saveTimer = setTimeout(() => { save().catch(() => {}); }, saveRetryDelay);
    saveRetryDelay = Math.min(saveRetryDelay * 2, 30000);
    throw error;
  }).finally(() => { saveWork = null; });
  return saveWork;
}

async function flushSaves(){
  if (typeof endEditGesture === "function") endEditGesture();
  await save();
  // Cover a snapshot queued between the previous writer's last iteration and
  // its promise settling (e.g. a pointer event concurrent with a transaction).
  if (pendingSaves.size) await save();
}

async function recoverUnsavedEdits(){
  let snapshots;
  try { snapshots = JSON.parse(localStorage.getItem(accountStorageKey("unsavedEdits")) || "[]"); }
  catch (error){ return; }
  if (!Array.isArray(snapshots)) return;
  for (const snapshot of snapshots){
    if (!snapshot || typeof snapshot.id !== "string") continue;
    if (await dbGet("photos", snapshot.id)) pendingSaves.set(snapshot.id, {id:snapshot.id, ...freshEdits(snapshot)});
  }
  if (pendingSaves.size) await flushSaves();
}

function withRAW(blob, useDecoded, options = {}){
  const operation = rawOperation.catch(() => {}).then(async () => {
    const decoded = await decodeRAW(blob, options);
    try { return await useDecoded(decoded); }
    finally { decoded.M._grain_release(); }
  });
  rawOperation = operation.catch(() => {});
  return operation;
}

function setPhotoActionsEnabled(enabled){
  for (const el of document.querySelectorAll('input[type="range"], .valedit, .slider-reset')) el.disabled = !enabled;
  for (const c of CONTROLS) paintRow(c);
  for (const id of ["btn-export", "btn-share-photo", "btn-cmp", "btn-reset", "btn-copy", "btn-paste", "btn-preset-save", "btn-preset-apply", "btn-rotate-left", "btn-rotate-right", "btn-flip-h", "btn-flip-v", "btn-crop", "btn-crop-reset"]){
    const el = $("#" + id);
    if (el) el.disabled = !enabled;
  }
  const curve = curveEl();
  if (curve) curve.style.pointerEvents = enabled ? "" : "none";
  updateCurveSelection();
  if (typeof updateHistoryButtons === "function") updateHistoryButtons();
  if (typeof syncExtraTools === "function") syncExtraTools();
  if (typeof syncCatalogEditor === "function") syncCatalogEditor();
  if (typeof syncMaskPanel === "function") syncMaskPanel();
  if (typeof syncRetouch === "function") syncRetouch();
  if (typeof syncOptics === "function") syncOptics();
}

/* -------------------------------------------------------------- images --- */
/* The original file is what is kept, and it is decoded fresh each time you
   open it. That costs ~1.1s for a 45MP raw, and buys back the alternative:
   storing the decoded 16-bit master would be ~90MB per photo against ~40MB
   for the file it came from, and would pin the working size forever. */

async function loadImage(entry){
  if (exportBusy) throw new Error("finish exporting before switching photos");
  // Finish the active gesture while the old photo still owns the edit state.
  if (typeof endEditGesture === "function") endEditGesture();
  const generation = ++imageLoadGeneration;
  loadingPhotoId = entry.id;
  imageLoading = true;
  setPhotoActionsEnabled(false);
  status(entry.raw ? "decoding raw…" : "opening…");
  try {
    await flushSaves();
    if (generation !== imageLoadGeneration) return;
    const [saved, src] = await Promise.all([dbGet("edits", entry.id), dbGet("sources", entry.id)]);
    if (generation !== imageLoadGeneration) return;
    if (!src) throw new Error("the file for this photo is missing from this device");
    const nextEdits = freshEdits(saved);
    const upload = (mode, decoded) => {
      if (generation !== imageLoadGeneration) return false;
      useProgram(mode);
      if (mode === "raw") uploadRAWFromHeap(decoded.M, decoded.w, decoded.h, decoded.colors);
      else uploadLDR(decoded);
      buildGuide(mode);
      workingDetailReference = {accountDB:db, generation:libraryGeneration, photoId:entry.id,
        width:mode === "raw" ? decoded.w : decoded.width,
        height:mode === "raw" ? decoded.h : decoded.height};
      return true;
    };
    let uploaded;
    if (entry.raw) uploaded = await withRAW(src.blob, decoded => upload("raw", decoded));
    else {
      const bitmap = await decodeLDR(src.blob);
      try { uploaded = upload("ldr", bitmap); }
      finally { bitmap.close(); }
    }
    if (!uploaded || generation !== imageLoadGeneration) return;
    current = entry;
    edits = nextEdits;
    dragPoint = selectedCurvePoint = -1;
    bypass = false;
    $("#fname").textContent = (entry.raw ? "[raw] " : "") + entry.name +
      (entry.exif && entry.exif.camera ? "  ·  " + entry.exif.camera : "");
    uploadCurve(edits.curve);
    paintCurve();
    syncPanel();
    cv.hidden = false;
    $("#empty").hidden = true;
    if (typeof resetHistory === "function") resetHistory(entry.id, edits);
    imageLoading = false;
    setPhotoActionsEnabled(true);
    render();
    paintStrip();
    dispatchEvent(new CustomEvent("grain:image-loaded", {detail:{id:entry.id}}));
    status("");
  } catch (error){
    if (generation !== imageLoadGeneration) return;
    throw error;
  } finally {
    if (generation === imageLoadGeneration){
      loadingPhotoId = null;
      imageLoading = false;
      setPhotoActionsEnabled(!!current);
    }
  }
}

// Object URLs for the strip are revoked on every repaint - a filmstrip that
// leaks one per thumbnail per redraw is a slow memory leak on a long session.
let stripUrls = [];
let stripPage = 0;
let lastStripPhoto = null;

function paintStrip(){
  const strip = $("#strip");
  for (const u of stripUrls) URL.revokeObjectURL(u);
  stripUrls = [];
  strip.replaceChildren();
  refreshAlbumFilter();
  const visible = catalogPhotos(images);
  const total=images.length+(images.length===1?" photo":" photos");
  const count=visible.length===images.length?total:visible.length+" of "+total;
  $("#film-count").textContent=count;
  if (typeof refreshCatalogGrid === "function") refreshCatalogGrid(visible);
  $("#catalog-count").textContent=count;
  if (!visible.length && images.length){
    const clear = document.createElement("button");
    clear.textContent = "No matching photos · clear filters";
    clear.addEventListener("click", clearCatalogFilters);
    strip.append(clear);
  }
  const perPage = 80, pageCount = Math.ceil(visible.length/perPage);
  if (lastStripPhoto !== current?.id){
    const index = visible.findIndex(photo => photo.id === current?.id);
    if (index >= 0) stripPage = Math.floor(index/perPage);
    lastStripPhoto = current?.id;
  }
  stripPage = Math.max(0,Math.min(stripPage,pageCount-1));
  function pageButton(label,offset){
    const button = document.createElement("button"); button.textContent = label;
    button.addEventListener("click",() => {stripPage+=offset;paintStrip();strip.scrollLeft=0;});
    strip.append(button);
  }
  if (stripPage > 0) pageButton("Previous "+perPage,-1);
  for (const e of visible.slice(stripPage*perPage,(stripPage+1)*perPage)){
    const item = document.createElement("div");
    item.className = "thumb" + (current && e.id === current.id ? " sel" : "");
    const select = document.createElement("button");
    select.className = "thumb-select";
    select.title=e.name;
    select.setAttribute("aria-label", "Open " + e.name);
    select.setAttribute("aria-pressed", String(!!current && e.id === current.id));
    const img = document.createElement("img"); img.alt = ""; img.loading = "lazy";
    if (e.thumb){ img.src = URL.createObjectURL(e.thumb); stripUrls.push(img.src); }
    select.appendChild(img);
    const marks = [e.flag === "pick" ? "Pick" : e.flag === "reject" ? "Reject" : "", e.rating ? "★" + e.rating : ""].filter(Boolean).join(" ");
    if (marks){
      const caption = document.createElement("span");
      caption.className = "thumb-marks";
      caption.textContent = marks;
      select.append(caption);
      select.setAttribute("aria-label", "Open " + e.name + ", " + marks);
    }
    select.addEventListener("click", () => { if(!current || e.id !== current.id) loadImage(e).catch(err => status(err.message,"err")); });
    const remove = document.createElement("button"); remove.className = "x"; remove.textContent = "×";
    remove.setAttribute("aria-label", "Remove " + e.name);
    remove.addEventListener("click", () => removeImage(e));
    item.append(select,remove); strip.appendChild(item);
  }
  if (stripPage+1 < pageCount) pageButton("Next "+Math.min(perPage,visible.length-(stripPage+1)*perPage),1);
}

async function removeImage(entry){
  if (exportBusy) return status("finish exporting before removing photos", "err");
  if (!confirm("Remove " + entry.name + " from this device? The file and its edits go with it.")) return;
  try {
    await flushSaves();
    if (loadingPhotoId === entry.id){
      ++imageLoadGeneration;
      loadingPhotoId = null;
      imageLoading = false;
    }
    await dbAtomic(["photos", "sources", "edits"], transaction => {
      for (const name of ["photos", "sources", "edits"]) transaction.objectStore(name).delete(entry.id);
    });
    pendingSaves.delete(entry.id);
    persistSaveJournal();
    if (typeof forgetHistory === "function") forgetHistory(entry.id);
    images = images.filter(i => i.id !== entry.id);
    if (current && current.id === entry.id){
      current = null;
      cv.hidden = true;
      $("#empty").hidden = false;
      $("#fname").textContent = "";
      setPhotoActionsEnabled(false);
      dispatchEvent(new CustomEvent("grain:image-loaded", {detail:{id:null}}));
    }
    if (!current && images.length) await loadImage(images[0]);
    else paintStrip();
    setPhotoActionsEnabled(!!current);
    if (typeof syncExtraTools === "function") syncExtraTools();
    if (typeof syncGeometryControls === "function") syncGeometryControls();
    status("removed", "ok");
  } catch (e){ status(e.message, "err"); }
}

/* Browsers give most raw files an empty type - Chrome reports "" for .CR3 -
   so the extension is the only signal available before decoding. The decoder
   is what decides for real; this only keeps obvious mistakes out. */
const RAW_RE = /\.(cr3|cr2|crw|nef|nrw|arw|srf|sr2|raf|dng|orf|rw2|pef|srw|rwl|iiq|3fr|fff|mef|mos|erf|kdc|dcr|x3f)$/i;

const newId = () => crypto.getRandomValues(new Uint8Array(6))
  .reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");

/* ------------------------------------------------------------ edit sets -- */
/* A dropped .json of {"edits": {"IMG_0003.CR3": {...}}} parks slider positions
   against filenames. The next time a file with that name is imported, they are
   applied instead of the defaults and the entry is consumed.

   This is how edits survive moving between devices now that nothing syncs -
   the photo travels as the original file, its edits travel as a few hundred
   bytes of JSON. It is also what carried edits off the old server build. */
function pendingEdits(){
  try {
    const parsed = JSON.parse(localStorage.getItem(accountStorageKey("pendingEdits")) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.assign(Object.create(null), parsed) : Object.create(null);
  } catch (e){ return Object.create(null); }
}
function setPending(o){
  localStorage.setItem(accountStorageKey("pendingEdits"), JSON.stringify(o));
}

async function applyEditSet(file){
  if (exportBusy) throw new Error("finish exporting before importing edits");
  const accountDB = db, accountGeneration = libraryGeneration;
  let doc;
  try { doc = JSON.parse(await file.text()); }
  catch (e){ return status(file.name + " is not readable JSON", "err"); }
  const set = doc && doc.edits;
  if (!set || typeof set !== "object" || Array.isArray(set))
    return status(file.name + ' has no "edits" object in it', "err");

  await flushSaves();
  requireCurrentLibrary(accountDB, accountGeneration);
  const pend = pendingEdits();
  let n = 0, applied = 0;
  const updates = [];
  for (const [name, vals] of Object.entries(set)){
    if (!vals || typeof vals !== "object") continue;
    const clean = freshEdits(vals);
    // a photo already imported under that name gets them straight away
    const hit = images.find(i => i.name === name);
    if (hit){
      updates.push({id:hit.id, ...clean});
      applied++;
    } else {
      pend[name] = clean; n++;
    }
  }
  requireCurrentLibrary(accountDB, accountGeneration);
  if (updates.length) await dbAtomic(["edits"], transaction => {
    const store = transaction.objectStore("edits");
    for (const row of updates) store.put(row);
  });
  requireCurrentLibrary(accountDB, accountGeneration);
  const activeUpdate = current && updates.find(row => row.id === current.id);
  if (activeUpdate && !imageLoading) commitEditChange(() => { edits = freshEdits(activeUpdate); });
  setPending(pend);
  status("edit set: " + applied + " applied now, " + n + " waiting for their photo", "ok");
}

/* Import: decode once to learn the size and make a thumbnail, then keep the
   ORIGINAL file. Nothing leaves the device at any point. */
function importFiles(files){
  if (exportBusy) return Promise.reject(new Error("finish exporting before importing photos"));
  const batch = [...files];
  const accountDB = db, accountGeneration = libraryGeneration;
  const operation = importOperation.catch(() => {}).then(() => {
    requireCurrentLibrary(accountDB, accountGeneration);
    return importFileBatch(batch, accountDB, accountGeneration);
  });
  importOperation = operation.catch(() => {});
  return operation;
}

async function importFileBatch(files, accountDB = db, accountGeneration = libraryGeneration){
  const savedIds = [];
  for (const f of files){
    requireCurrentLibrary(accountDB, accountGeneration);
    if (/\.grain$/i.test(f.name)){
      await restoreLibrary(f);
      continue;
    }
    if (/\.json$/i.test(f.name)){ await applyEditSet(f); continue; }
    const isRaw = RAW_RE.test(f.name);
    if (!isRaw && !f.type.startsWith("image/")){
      status(f.name + " is not an image", "err"); continue;
    }
    status("reading " + f.name + (isRaw ? "… (raw, a moment)" : "…"));
    try {
      const id = newId();
      let entry, thumb;

      if (isRaw){
        entry = await withRAW(f, async ({M, w, h, colors, meta}) => {
          thumb = await thumbFromRaw(M, w, h, colors, freshEdits(pendingEdits()[f.name]).rawProfile);
          return {id, name:f.name.slice(0, 120), w, h, raw:true,
                  exif:captionFrom(meta), added:new Date().toISOString(), thumb};
        });
      } else {
        const bm = await decodeLDR(f);
        try {
          thumb = await thumbFromBitmap(bm);
          const exif = captionFrom(readExifJPEG(await f.slice(0, 256 * 1024).arrayBuffer()));
          entry = {id, name:f.name.slice(0, 120), w:bm.width, h:bm.height, raw:false,
                   exif, added:new Date().toISOString(), thumb};
        } finally { bm.close(); }
      }

      // an edit set dropped earlier claims this filename
      const pend = pendingEdits();
      const waiting = pend[f.name];
      const initial=freshEdits(waiting);
      // Camera JPEGs may already contain lens corrections. Offer a metadata
      // match there explicitly; automatically correct newly decoded originals.
      if (isRaw && !waiting && initial.optics) initial.optics.profile={mode:"auto"};
      requireCurrentLibrary(accountDB, accountGeneration);
      await dbAtomic(["sources", "photos", "edits"], transaction => {
        transaction.objectStore("sources").put({id, blob:f});
        transaction.objectStore("photos").put(entry);
        transaction.objectStore("edits").put({id, ...initial});
      });
      requireCurrentLibrary(accountDB, accountGeneration);
      if (waiting){
        delete pend[f.name];
        try { setPending(pend); }
        catch (error){ status("photo saved; pending edit set could not be cleared", "err"); }
      }
      images.unshift(entry);
      savedIds.push(entry.id);
      await loadImage(entry);
    } catch (e){
      // QuotaExceededError is the one worth naming: it means this device is
      // full, not that the file is bad.
      const msg = e.name === "QuotaExceededError"
        ? "this device is out of storage for grain" : e.message;
      status(f.name + ": " + msg, "err");
    }
  }
  return savedIds;
}

/* -------------------------------------------------------------- export --- */
function exportJpeg(){ return exportPhoto().catch(error => status(error.message, "err")); }

/* ---------------------------------------------------------------- wire --- */
function bind(){
  bindCurve();
  $("#btn-add").addEventListener("click", () => $("#file").click());
  $("#file").addEventListener("change", e => {
    importFiles(e.target.files).catch(error => status(error.message, "err"));
    e.target.value = "";
  });
  $("#btn-export").addEventListener("click", openExportDialog);
  $("#btn-reset").addEventListener("click", () => {
    if (!current || imageLoading) return;
    commitEditChange(() => { edits = freshEdits(null); });
  });
  $("#btn-out").addEventListener("click", async () => {
    if (exportBusy) return status("finish exporting before signing out", "err");
    try {
      await flushSaves();
      await logoutLocalSession();
      location.href = "/login";
    } catch (error){ status("sign out paused: " + error.message, "err"); }
  });

  const cmp = $("#btn-cmp");
  const on  = e => { if(imageLoading || exportBusy) return; e.preventDefault(); bypass = true;  render(); };
  const off = () => { if(imageLoading || exportBusy) return; bypass = false; render(); };
  cmp.addEventListener("pointerdown", on);
  cmp.addEventListener("pointerup", off);
  cmp.addEventListener("pointerleave", off);
  cmp.addEventListener("pointercancel", off);

  // hold \ anywhere to compare, same as the button - but not while someone is
  // typing a value into a field, where a backslash is just a character
  const typing = e => {
    const t = e.target;
    return !!t && t.tagName === "INPUT" && t.type !== "range";
  };
  addEventListener("keydown", e => {
    if (typing(e) || document.querySelector("dialog[open]")) return;
    if (e.key === "\\" && !e.repeat && current && !imageLoading && !exportBusy){ bypass = true; render(); }
  });
  addEventListener("keyup", e => { if (e.key === "\\" && !exportBusy){ bypass = false; render(); } });

  const stage = $("#stage"), empty = $("#empty");
  stage.addEventListener("dragover", e => { e.preventDefault(); empty.classList.add("drag"); });
  stage.addEventListener("dragleave", () => empty.classList.remove("drag"));
  stage.addEventListener("drop", e => {
    e.preventDefault();
    empty.classList.remove("drag");
    if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files).catch(error => status(error.message, "err"));
  });
}
