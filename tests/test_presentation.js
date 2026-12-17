"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const {createHash,webcrypto} = require("node:crypto");
const script = fs.readFileSync(path.join(__dirname,"../presentation.js"),"utf8");
const runContext = extra => {
  const context = vm.createContext({Blob,TextEncoder,DOMException,URL,btoa,crypto:webcrypto,setTimeout,clearTimeout,...extra});
  vm.runInContext(script,context); return context;
};

test("ZIP directory points to valid stored UTF-8 entries with matching sizes and CRC",async () => {
  const c = runContext();
  const name = "../côte.png";
  const zip = await c.catalogZip([{filename:name,blob:new Blob(["123456789"])},{filename:name,blob:new Blob([""])}]);
  const bytes = Buffer.from(await zip.arrayBuffer()), end = bytes.length-22;
  assert.equal(bytes.readUInt32LE(end),0x06054b50); assert.equal(bytes.readUInt16LE(end+10),2);
  const cdStart = bytes.readUInt32LE(end+16);
  let offset = cdStart;
  for (const [i,expected] of [[1,"123456789"],[2,""]]){
    assert.equal(bytes.readUInt32LE(offset),0x02014b50);
    const nameLen = bytes.readUInt16LE(offset+28), local = bytes.readUInt32LE(offset+42);
    const filename = bytes.subarray(offset+46,offset+46+nameLen).toString();
    assert.equal(filename,i+"-.._côte.png");
    assert.equal(bytes.readUInt32LE(local),0x04034b50);assert.equal(bytes.readUInt16LE(local+6),0x800);
    assert.equal(bytes.readUInt16LE(local+8),0);assert.equal(bytes.readUInt32LE(local+14),i===1?0xcbf43926:0);
    assert.equal(bytes.readUInt32LE(offset+16),bytes.readUInt32LE(local+14));
    assert.equal(bytes.readUInt32LE(local+18),expected.length);
    assert.equal(bytes.subarray(local+30+nameLen,local+30+nameLen+expected.length).toString(),expected);
    offset += 46+nameLen;
  }
  assert.equal(end-offset,0);assert.equal(bytes.readUInt32LE(end+12),end-cdStart);
});

test("ZIP rejects oversized, empty and cancelled batches before producing a partial archive",async () => {
  const c = runContext();
  await assert.rejects(c.catalogZip([]),/between/);
  await assert.rejects(c.catalogZip([{filename:"large.jpg",blob:{size:0xffffffff}}]),/4 GiB/);
  await assert.rejects(c.catalogZip([{filename:"first.jpg",blob:new Blob(["ok"])}],()=>{throw new Error("cancelled");}),/cancelled/);
});

class Element {
  constructor(tag=""){
    this.tag=tag;this.children=[];this.listeners={};this.attrs={};this.fields=new Map();
    this.style={setProperty(){}};this.classList={toggle(){},add(){},remove(){}};
    this.value="";this.checked=true;this.open=false;this.disabled=false;
  }
  setAttribute(key,value){this.attrs[key]=value;}
  addEventListener(name,fn){this.listeners[name]=fn;}
  emit(name,event={}){return this.listeners[name]?.({target:this,preventDefault(){},stopPropagation(){},...event});}
  querySelector(key){if (!this.fields.has(key)) this.fields.set(key,new Element());return this.fields.get(key);}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=[...items];}
  decode(){return Promise.resolve();}
  cloneNode(){const el=new Element(this.tag);el.attrs={...this.attrs};return el;}
  showModal(){this.open=true;}
  close(){this.open=false;}
}

test("offline gallery preserves image bytes; filenames, captions and titles stay escaped in text and attributes",async()=>{
  const c=runContext(),caption='Summer <bay> & "surf"',title='A & B / <roll>';
  const bytes=Buffer.from([255,216,255,239,21,255,217]);
  const file=await c.galleryFile([{blob:new Blob([bytes],{type:"image/jpeg"}),caption}],title);
  const html=await file.text();
  assert.equal(file.type,"text/html;charset=utf-8");
  assert.ok(html.includes("<title>A &amp; B / &lt;roll&gt;</title>"));
  assert.ok(html.includes('alt="Summer &lt;bay&gt; &amp; &quot;surf&quot;"'));
  assert.ok(html.includes("default-src 'none'"));
  const viewer=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(html.includes("script-src 'sha256-"+createHash("sha256").update(viewer).digest("base64")+"'"));
  const data=html.match(/src="data:image\/jpeg;base64,([^"]+)"/)[1];
  assert.deepEqual(Buffer.from(data,"base64"),bytes);
  await assert.rejects(c.galleryFile([{blob:{type:"image/jpeg",size:128*1024*1024},caption:""}],""),/128 MiB/);
});

test("downloaded gallery viewer opens, navigates by keyboard and restores thumbnail focus",async()=>{
  const c=runContext(),photos=["Bay","Jetty"].map(caption=>({caption,blob:new Blob([caption],{type:"image/jpeg"})}));
  const html=await (await c.galleryFile(photos,"Coast")).text();
  const code=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const figures=photos.map((photo,i)=>{
    const figure=new Element("figure"),image=figure.querySelector("img"),link=figure.querySelector(".enlarge");
    image.src="local:"+i;image.alt=photo.caption;figure.querySelector("figcaption").textContent=photo.caption;
    link.focus=()=>{link.focused=true;};return figure;
  });
  const dialog=new Element("dialog"),display=dialog.querySelector("img");
  dialog.querySelector("[data-close]").focus=()=>{};
  display.removeAttribute=name=>{delete display[name];};
  vm.runInNewContext(code,{document:{querySelectorAll:()=>figures,querySelector:()=>dialog}});
  const opener=figures[0].querySelector(".enlarge");opener.emit("click",{currentTarget:opener});
  assert.equal(dialog.open,true);assert.equal(display.src,"local:0");
  dialog.emit("keydown",{key:"ArrowRight"});assert.equal(display.alt,"Jetty");
  assert.equal(dialog.querySelector("output").textContent,"2 / 2");
  dialog.querySelector("[data-next]").emit("click");assert.equal(display.src,"local:0");
  dialog.querySelector("[data-close]").emit("click");dialog.emit("close");
  assert.equal(opener.focused,true);assert.equal(display.src,undefined);
});

test("photo book places cover, paired pages and a final single photo in source order",()=>{
  const c=runContext({document:{createElement:tag=>new Element(tag)}});
  const figures=["one","two","three"].map(text=>{
    const el=new Element("figure");el.querySelector("input").value=text;el.querySelector("img").attrs.alt=text;return el;
  });
  const book=c.printBook(figures,"Our <book>",2);
  assert.equal(book.children.length,3);assert.equal(book.children[0].children[0].textContent,"Our <book>");
  assert.equal(book.children[0].children[1].attrs.alt,"one");
  assert.deepEqual(book.children.slice(1).map(p=>p.children.map(fig=>fig.children[1].textContent)),[["one","two"],["three"]]);
  assert.equal(book.children[1].children[0].children[0].attrs.alt,"one");
});
const settle = () => new Promise(resolve=>setImmediate(resolve));
async function until(fn){for(let i=0;i<50;i++){if(fn())return;await settle();}assert.fail("Expected output did not become ready");}
function harness(){
  const panel=new Element(),body=new Element(),events={},downloads=[],renders=[],loads=[];
  const photos=["a","b","c"].map(id=>({id,name:id+".jpg"})),account={};
  const context=runContext({
    document:{createElement:tag=>new Element(tag),body},
    $:selector=>selector==="#library-output-actions"?panel:{value:selector==="#export-format"?"image/png":"original"},
    openBatchExportDialog:confirm=>confirm(),
    catalogPhotos:()=>[photos[1],photos[2]],
    addEventListener:(name,fn)=>{events[name]=fn;},db:account,libraryGeneration:0,images:photos,
    current:photos[0],imageLoading:false,exportBusy:false,grainViewport:{zoom:2,panX:15,panY:20},drawPreview(){},
    status(){},downloadLocalBlob:(blob,name)=>downloads.push({blob,name}),
    loadImage:async photo=>{loads.push(photo.id);context.current=photo;context.grainViewport.zoom="fit";},
    exportPhoto:async options=>{renders.push({...options,id:context.current.id});return {filename:context.current.name,blob:new Blob(["edited:"+context.current.id])};}
  });
  context.initPresentation();
  const dialog=body.children[0],field=key=>dialog.querySelector(key);
  return {context,dialog,field,events,loads,renders,downloads,
    open:mode=>panel.emit("click",{target:{dataset:{mode}}})};
}
test("batch uses only the filtered catalog, selected format and resolution, and restores zoom and selection",async () => {
  const h=harness();h.open("batch");
  await until(()=>h.field("[data-save]").hidden===false && h.context.current.id==="a");
  assert.deepEqual(h.renders.map(x=>[x.id,x.format,x.resolution,x.returnFile]),[["b","image/png","original",true],["c","image/png","original",true]]);
  assert.deepEqual(h.loads,["b","c","a"]);assert.equal(h.context.grainViewport.zoom,2);
  h.field("[data-save]").emit("click");assert.equal(h.downloads[0].name,"grain-photos.zip");
  const zip=Buffer.from(await h.downloads[0].blob.arrayBuffer());assert.ok(zip.includes("edited:b"));assert.ok(zip.includes("edited:c"));
});
test("closing an in-flight slideshow waits for export and restores the original photo; locking clears it immediately",async () => {
  for (const lock of [false,true]){
    const h=harness();let finish;
    h.context.exportPhoto=()=>new Promise(resolve=>{finish=resolve;});h.open("slide");
    await until(()=>!!finish);assert.equal(h.context.current.id,"b");
    if(lock){h.context.db=null;h.context.current=null;h.context.libraryGeneration++;h.events["grain:library-locked"]();}
    else h.field("[data-close]").emit("click");
    finish({filename:"b.jpg",blob:new Blob(["pixels"])});
    await until(()=>!h.dialog.open);await settle();
    assert.equal(h.field("#presentation-content").children.length,0);
    assert.equal(h.context.current?.id,lock?undefined:"a");
    assert.deepEqual(h.loads,lock?["b"]:["b","a"]);
  }
});
