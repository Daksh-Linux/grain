"use strict";

// The separately licensed measurements are immutable. Only their stable IDs,
// or the instruction to match this photo's metadata, go into an edit record.
const GrainProfiles = (() => {
  const data=GRAIN_PROFILE_DATA, cameraKeys=new Map(), lensKeys=new Map();
  function key(text){ return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g,""); }
  function index(target,entries){
    for (const [id,[maker,names]] of Object.entries(entries)){
      for (const name of names){
        const brand=key(maker), plain=key(name);
        const base=plain.startsWith(brand) ? plain.slice(brand.length) : plain;
        for (const alias of new Set([plain,base,brand+base])){
          if (!alias) continue;
          if (!target.has(alias)) target.set(alias,new Set());
          target.get(alias).add(id);
        }
      }
    }
  }
  index(cameraKeys,data.cameras);index(lensKeys,data.lenses);
  function cameraFor(exif){
    const name=key(exif?.camera).replace(/^nikoncorporation/,"nikon").replace(/^(canon|nikon|sony|fujifilm|panasonic|pentax|olympus)\1/,"$1");
    const ids=cameraKeys.get(name);
    return ids?.size===1 ? [...ids][0] : "";
  }
  function focalFor(exif){
    if (Number.isFinite(exif?.focalMm)) return exif.focalMm;
    const match=/^(\d+(?:\.\d+)?)\s*mm$/i.exec(exif?.focal || "");
    return match ? Number(match[1]) : 0;
  }
  function atFocal(samples,focal){
    if (!(focal>0)) return null;
    const exact=samples.find(row=>Math.abs(row[0]-focal)<.001);
    if (exact) return exact.slice(1);
    const end=samples.findIndex(row=>row[0]>focal);
    if (end<=0) return null;
    const a=samples[end-1],b=samples[end];
    if (a[1]!==b[1] || a.length!==b.length) return null;
    const t=(focal-a[0])/(b[0]-a[0]);
    return [a[1],...a.slice(2).map((v,i)=>v+(b[i+2]-v)*t)];
  }
  function compatible(camera,lens){
    // A calibration measured on a larger sensor also covers a smaller sensor.
    // The 2% tolerance accounts for nominal crop-factor rounding in the source.
    return lens[3]<=camera[3]*1.02 && lens[2].some(m=>m===camera[2] || data.mounts[camera[2]]?.includes(m));
  }
  function lensFor(exif,body,focal){
    const camera=data.cameras[body], ids=lensKeys.get(key(exif?.lens));
    if (!camera || !ids) return "";
    const choices=[...ids].filter(id=>compatible(camera,data.lenses[id]) && atFocal(data.lenses[id][5],focal));
    choices.sort((a,b)=>Math.abs(Math.log(data.lenses[a][3]/camera[3]))-Math.abs(Math.log(data.lenses[b][3]/camera[3])));
    // Different measurements for the same lens and format may have the same
    // label. Prefer no match over an arbitrary resolution of that ambiguity.
    if (choices.length>1 && data.lenses[choices[0]][3]===data.lenses[choices[1]][3]) return "";
    return choices[0] || "";
  }
  function sanitize(value){
    if (value?.mode==="auto") return {mode:"auto"};
    if (value?.mode!=="manual") return null;
    return {mode:"manual",body:Object.hasOwn(data.cameras,value.body)?value.body:"",
      lens:Object.hasOwn(data.lenses,value.lens)?value.lens:"",focal:Number.isFinite(value.focal)&&value.focal>0&&value.focal<=3000?value.focal:0};
  }
  // Describe matrix tags on the input. LibRaw selects the illuminant and
  // performs the actual camera-space conversion before Grain receives pixels.
  function dngColorMatrices(bytes){
    if (!bytes || bytes.byteLength<12) return 0;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const little=view.getUint16(0)===0x4949;
    if ((!little && view.getUint16(0)!==0x4d4d) || view.getUint16(2,little)!==42) return 0;
    const u32=p=>view.getUint32(p,little), u16=p=>view.getUint16(p,little);
    const dirs=[u32(4)], visited=new Set(), matrixTags=new Set();let isDng=false;
    while(dirs.length && visited.size<32){
      const p=dirs.shift();if(visited.has(p) || p<8 || p>view.byteLength-2)continue;visited.add(p);
      const n=u16(p);if(n>4096 || p+2+12*n+4>view.byteLength)continue;
      for(let i=0;i<n;i++){
        const pos=p+2+12*i, id=u16(pos), type=u16(pos+2), size=u32(pos+4), offset=u32(pos+8);
        if(id===50706 && type===1 && size===4 && view.getUint8(pos+8)===1)isDng=true;
        if(id===330 && type===4 && size>0 && size<=16){
          if(size===1)dirs.push(offset);
          else if(offset+size*4<=view.byteLength) for(let j=0;j<size;j++)dirs.push(u32(offset+j*4));
        }
        if((id===50721 || id===50722) && type===10 && (size===9 || size===12) && offset+8*size<=view.byteLength){
          let valid=true,nonzero=false;
          for(let j=0;j<size;j++){ valid &&=view.getInt32(offset+j*8+4,little)!==0;nonzero ||=view.getInt32(offset+j*8,little)!==0; }
          if(valid && nonzero)matrixTags.add(id);
        }
      }
    }
    return isDng?matrixTags.size:0;
  }
  let last;
  function resolve(choice,photo){
    const exif=photo?.exif;
    if (last && last.choice===choice && last.exif===exif) return last.result;
    let result=null;
    if (choice){
      const manual=choice.mode==="manual";
      const body=manual?choice.body:cameraFor(exif), focal=manual?choice.focal:focalFor(exif);
      const lensId=manual?choice.lens:lensFor(exif,body,focal);
      const lens=data.lenses[lensId], camera=data.cameras[body];
      const distortion=lens && camera && compatible(camera,lens) && atFocal(lens[5],focal);
      if (distortion){
        const [type,a,b,c]=distortion;
        const polynomial=type==="ptlens" ? [1-a-b-c,c,b,a,0] : type==="poly3" ? [1-a,0,a,0,0] : [1,0,a,0,b];
        const tca=atFocal(lens[6],focal);
        const red=tca?tca.slice(1,4):[1,0,0],blue=tca?tca.slice(4,7):[1,0,0];
        const radius=Math.hypot(1,lens[4])*lens[3]/camera[3];
        let fit=1;
        for(let i=0;i<=128;i++){
          const r=radius*i/128, g=polynomial.reduceRight((acc,v)=>v+r*acc,0), mapped=r*g;
          fit=Math.max(fit,g,g*(red[0]+mapped*(red[1]+mapped*red[2])),g*(blue[0]+mapped*(blue[1]+mapped*blue[2])));
        }
        result={body,lens:lensId,focal,radius,polynomial,red,blue,fit,hasTca:!!tca,
          key:body+"/"+lensId+"/"+focal};
      }
    }
    last={choice,exif,result};return result;
  }
  return {sanitize,resolve,cameraFor,lensFor,focalFor,compatible,dngColorMatrices,data};
})();

function initMatchedProfiles(panel){
  const box=document.createElement("div");box.className="catalog-fields";
  const status=document.createElement("p");status.className="hint";status.setAttribute("aria-live","polite");
  function field(title,el){
    const label=document.createElement("label");label.textContent=title;label.append(el);box.append(label);return el;
  }
  const mode=field("Lens calibration",document.createElement("select"));mode.id="calibration-mode";
  for(const [value,name] of [["off","Off"],["auto","Match photo metadata"],["manual","Choose calibration"]]) mode.append(new Option(name,value));
  const body=field("Camera body",document.createElement("select")),lens=field("Lens measurement",document.createElement("select"));
  const focal=field("Focal length (mm)",document.createElement("input"));focal.type="number";focal.min=".1";focal.max="3000";focal.step=".1";
  function title(record){ return record[1].at(-1)+" · "+record[3]+"×"; }
  body.append(new Option("Choose a camera",""));
  for(const [id,record] of Object.entries(GrainProfiles.data.cameras).sort((a,b)=>title(a[1]).localeCompare(title(b[1])))) body.append(new Option(title(record),id));
  box.append(status);panel.append(box);
  let lastBody=null;
  function update(){
    const choice=edits.optics?.profile,meta=current?.exif;
    mode.value=choice?.mode || "off";
    const manual=mode.value==="manual";
    const cameraId=manual?choice.body:GrainProfiles.cameraFor(meta), camera=GrainProfiles.data.cameras[cameraId];
    mode.disabled=!sliderEditingEnabled();body.value=cameraId;
    if (lastBody!==cameraId){
      lastBody=cameraId;lens.replaceChildren(new Option("Choose a lens",""));
      if (camera){
        const options=Object.entries(GrainProfiles.data.lenses).filter(([,r])=>GrainProfiles.compatible(camera,r));
        for(const [id,r] of options.sort((a,b)=>title(a[1]).localeCompare(title(b[1])))) lens.append(new Option(title(r),id));
      }
    }
    lens.value=manual?choice.lens:"";focal.value=(manual?choice.focal:GrainProfiles.focalFor(meta)) || "";
    for(const el of [body,lens,focal]){ el.parentElement.hidden=!manual;el.disabled=mode.disabled; }
    const result=GrainProfiles.resolve(choice,current), bodyName=meta?.camera || "unidentified camera";
    const inputColor=current?.raw ? ("LibRaw camera conversion to linear sRGB · "+bodyName+
      (meta?.dngColorMatrices ? " · DNG declares "+meta.dngColorMatrices+" color matrix record(s). " : ". ")) : "Rendered image color. ";
    status.textContent=!current?"":inputColor+(result ? ("Lensfun · "+title(GrainProfiles.data.lenses[result.lens])+" at "+result.focal+" mm · distortion"+(result.hasTca?" and lateral color":"")+".") :
      mode.value==="off" ? "Lens calibration off." : "No matching camera, lens and measured focal length.");
  }
  function change(){
    if (!sliderEditingEnabled()) return;
    const autoBody=GrainProfiles.cameraFor(current.exif),autoFocal=GrainProfiles.focalFor(current.exif);
    const old=edits.optics?.profile, alreadyManual=old?.mode==="manual";
    const value=mode.value==="manual"?{mode:"manual",
      body:alreadyManual?body.value:autoBody,
      lens:alreadyManual?(body.value===old.body?lens.value:""):GrainProfiles.lensFor(current.exif,autoBody,autoFocal),
      focal:alreadyManual?focal.valueAsNumber:autoFocal}:mode.value==="auto"?{mode:"auto"}:null;
    commitEditChange(()=>{edits.optics.profile=GrainProfiles.sanitize(value);});
    update();
  }
  for(const el of [mode,body,lens,focal]) el.addEventListener("change",change);
  return update;
}
