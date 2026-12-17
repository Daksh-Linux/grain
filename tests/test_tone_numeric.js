"use strict";

const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../editor.js"),"utf8");
const context=vm.createContext({document:{querySelector:()=>null}});
vm.runInContext(source.slice(0,source.indexOf("/* ------------------------------------------------------------ gl state")),context);
const raw=vm.runInContext('FRAG("raw")',context);
const jpeg=vm.runInContext('FRAG("ldr")',context);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const srgb=x=>x<=.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-.055;
const mix=(x,y,t)=>x*(1-t)+y*t;

// Translate the source-derived scalar/gray version of displayTransform;
// retain its expressions and constants rather than copying the tone curve.
function transform(shader){
  const match=shader.match(/vec3 displayTransform\(vec3 c\)\{([\s\S]*?)\n\}/);
  assert.ok(match,"displayTransform must be present in the generated shader");
  const body=match[1].replace(/const float/g,"const").replace(/\bvec3\b/g,"let");
  const evaluate=new Function("c","linearToSrgb","mix","clamp","u_rawProfile",body);
  return value=>evaluate(value,srgb,mix,clamp,0);
}
const rawTone=transform(raw),jpegTone=transform(jpeg);
const exposureExpression=raw.match(/c \*= (exp2\(u_exposure\));/)[1];
const highlightExpression=raw.match(/c \*= (exp2\(u_highlights[^;]*\));/)[1];
const exposureFactor=new Function("u_exposure","exp2","return "+exposureExpression);
const highlightFactor=new Function("u_highlights","hm","exp2","return "+highlightExpression);
const exp2=x=>2**x;
const perceptual=x=>Math.pow(Math.max(x,0),1/2.2);
const smoothstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
// The real light-stack expressions, scalarized for a synthetic flat gray
// field whose identity guide has lp = perceptual(source * exposure gain).
const stackBody=raw.slice(raw.indexOf("float sm ="),raw.indexOf("// ---- display-referred"))
  .replace(/\bfloat\b/g,"let").replace(/perceptual\(dot\(c, LUMA\)\)/g,"perceptual(c)");
const lightStack=new Function("c","lp","u_shadows","u_highlights","u_blacks","u_whites",
  "smoothstep","exp2","perceptual","max",stackBody+"\nreturn c;");
function lightPixel(mode,input,exposure,{shadows=0,highlights=0,blacks=0,whites=0}={}){
  const c=input*exposureFactor(exposure,exp2),lp=clamp(perceptual(c),0,4);
  const linear=lightStack(c,lp,shadows,highlights,blacks,whites,smoothstep,exp2,perceptual,Math.max);
  return clamp((mode==="raw"?rawTone:jpegTone)(linear),0,1);
}
function monotonic(values,label){
  for(let i=0;i<values.length;i++){
    assert.ok(Number.isFinite(values[i]) && values[i]>=0 && values[i]<=1,label+" stays finite and bounded");
    if(i)assert.ok(values[i]+1e-12>=values[i-1],label+" must not darken as the adjustment increases");
  }
}

test("RAW exposure stays monotonic over -5 through +5 stops, including bright HDR input",()=>{
  for(const input of [0,.001,.018,.18,.5,1]){
    const output=[];
    for(let step=-500;step<=500;step++)output.push(rawTone(input*exposureFactor(step/100,exp2)));
    monotonic(output,"RAW source "+input);
  }
  assert.equal(rawTone(exposureFactor(3,exp2)),1,"a white RAW pixel at +3 EV stays white, not black");
  assert.equal(rawTone(exposureFactor(5,exp2)),1);
});

test("RAW highlights remain monotonic at exposure and highlight slider extremes",()=>{
  for(const input of [0,.001,.018,.18,.5,1])for(const exposure of [-5,0,5])for(const mask of [0,.25,.75,1]){
    const output=[];
    for(let step=-100;step<=100;step++){
      const linear=input*exposureFactor(exposure,exp2)*highlightFactor(step/100,mask,exp2);
      output.push(rawTone(linear));
    }
    monotonic(output,"RAW highlights at source "+input+", exposure "+exposure+", mask "+mask);
  }
});

test("the established low-range RAW curve is preserved exactly",()=>{
  // Recorded from the released curve before its HDR-domain repair.
  for(const [input,expected] of [[0,0],[.002,.020583680213568045],[.018,.12343449892217888],
    [.18,.45311139167013403],[.5,.7428072283739328],[1,.9804374822524798]]){
    assert.ok(Math.abs(rawTone(input)-expected)<1e-12,"unchanged curve at "+input);
  }
});

test("neutral white balance and both display transforms stay finite",()=>{
  const matrix=vm.runInContext("wbMatrix(0,0)",context);
  for(let i=0;i<matrix.length;i++){
    assert.ok(Number.isFinite(matrix[i]));assert.ok(Math.abs(matrix[i]-(i%4===0?1:0))<1e-6);
  }
  for(const input of [0,.001,.018,.18,.5,1]){
    assert.ok(Number.isFinite(rawTone(input)));assert.ok(Number.isFinite(jpegTone(input)));
    assert.ok(Math.abs(jpegTone(input)-srgb(input))<1e-12,"JPEG transfer function is preserved");
  }
});

test("pulling whites down no longer reverses the recorded 2.03 to 2.04 EV adjustment",()=>{
  for(const mode of ["raw","jpeg"]){
    const before=lightPixel(mode,.18,2.03,{whites:-1});
    const after=lightPixel(mode,.18,2.04,{whites:-1});
    assert.ok(after>before,mode+" must brighten with exposure while whites are at -100");
  }
});

test("white transition has a positive exposure derivative and preserves endpoint strength",()=>{
  const parameters=raw.match(/u_whites \* ([\d.]+) \* smoothstep\(([\d.]+), ([\d.]+), own\)/);
  assert.ok(parameters);
  const [,strength,low,high]=parameters.map(Number);
  let minimumDerivative=Infinity;
  for(let i=0;i<=10000;i++){
    const t=i/10000,own=low+(high-low)*t;
    const maskDerivative=6*t*(1-t)/(high-low);
    // d(final log2 intensity)/d(exposure), at the worst white setting -1.
    minimumDerivative=Math.min(minimumDerivative,1-strength*Math.LN2/2.2*own*maskDerivative);
  }
  assert.ok(minimumDerivative>0,"negative whites must not overcome increasing exposure");
  for(const whites of [-1,0,1]){
    assert.equal(exp2(whites*strength*smoothstep(low,high,.3)),1,"dark-region pixels remain untouched");
    assert.equal(exp2(whites*strength*smoothstep(low,high,1)),exp2(whites*.9),"white-endpoint strength is preserved");
  }
});

test("JPEG and RAW exposure remains monotonic across the full range at light-control bounds",()=>{
  for(const mode of ["raw","jpeg"])for(const input of [0,.001,.018,.18,.5,1])
    for(const highlights of [-1,0,1])for(const whites of [-1,0,1])
      for(const shadows of [-1,1])for(const blacks of [-1,1]){
        const values=[];
        for(let step=-500;step<=500;step++)values.push(lightPixel(mode,input,step/100,{shadows,highlights,blacks,whites}));
        monotonic(values,`${mode} exposure, input ${input}, highlights ${highlights}, whites ${whites}, shadows ${shadows}, blacks ${blacks}`);
      }
});

test("highlight and white slider increases stay monotonic at exposure and other control bounds",()=>{
  for(const mode of ["raw","jpeg"])for(const input of [0,.001,.018,.18,.5,1])for(const exposure of [-5,0,5])
    for(const shadows of [-1,1])for(const blacks of [-1,1])for(const other of [-1,0,1]){
      const highlights=[],whites=[];
      for(let step=-100;step<=100;step++){
        highlights.push(lightPixel(mode,input,exposure,{shadows,blacks,highlights:step/100,whites:other}));
        whites.push(lightPixel(mode,input,exposure,{shadows,blacks,whites:step/100,highlights:other}));
      }
      monotonic(highlights,`${mode} highlights at exposure ${exposure}, whites ${other}`);
      monotonic(whites,`${mode} whites at exposure ${exposure}, highlights ${other}`);
    }
});
