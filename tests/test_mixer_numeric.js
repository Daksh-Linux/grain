"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const sourceRoot=path.resolve(__dirname,"..");
const elements=new Map(),document={activeElement:null,createElement:()=>({}),querySelectorAll:()=>[]};
let context,rendered=0,saved=0;
context=vm.createContext({console,document,$:key=>elements.get(key),current:{id:"photo"},db:{name:"grain-test"},imageLoading:false,edits:null,
  render:()=>rendered++,queueSave:()=>{saved++;vm.runInContext("recordEditHistory()",context);},updateHistoryButtons(){}});
vm.runInContext(fs.readFileSync(path.join(sourceRoot,"editor.js"),"utf8").split("/* ---------------------------------------------------------------- state")[0],context);
vm.runInContext(fs.readFileSync(path.join(sourceRoot,"recovery.js"),"utf8").split("function refreshEditUI")[0],context);
vm.runInContext(fs.readFileSync(path.join(sourceRoot,"tools.js"),"utf8"),context);
vm.runInContext("edits=freshEdits(null);resetHistory(current.id,edits);extraToolsReady=true",context);
function input(id){
  const callbacks=new Map(),element={value:"0",disabled:false,addEventListener:(name,callback)=>{
    if(!callbacks.has(name))callbacks.set(name,[]);callbacks.get(name).push(callback);
  },dispatch(name,key){
    if(name==="focus")document.activeElement=element;
    if(name==="blur")document.activeElement=null;
    for(const callback of callbacks.get(name)||[])callback({key,preventDefault(){},stopPropagation(){}});
  }};elements.set("#"+id,element);return element;
}
for(let channel=0;channel<3;channel++){
  const slider=input("mixer-"+channel),value=input("mixer-value-"+channel);
  context.slider=slider;context.value=value;context.channel=channel;
  vm.runInContext("bindMixerValue(value,slider,channel)",context);
}
const hue=elements.get("#mixer-value-0"),slider=elements.get("#mixer-0");
const currentValue=()=>vm.runInContext("edits.hsl[mixerBand][0]",context);
const history=()=>JSON.parse(vm.runInContext("JSON.stringify(activeHistory())",context));
hue.dispatch("focus");hue.value="-50";hue.dispatch("input");
assert.equal(currentValue(),-.5,"numeric fill updates HSL before change or blur");
assert.equal(Number(slider.value),-50);assert.equal(history().index,0);
hue.value="-60";hue.dispatch("input");hue.dispatch("keydown","Enter");
assert.equal(currentValue(),-.6);assert.equal(history().index,1,"input-to-Enter is one undo gesture");
assert.equal(history().states[1].hsl[0][0],-.6);
hue.value="";hue.dispatch("input");assert.equal(currentValue(),-.6);
hue.value="-";hue.dispatch("input");assert.equal(currentValue(),-.6);
hue.dispatch("blur");assert.equal(Number(hue.value),-60);assert.equal(history().index,1);
hue.dispatch("focus");hue.value="999";hue.dispatch("input");assert.equal(currentValue(),-.6);
hue.dispatch("keydown","Enter");assert.equal(currentValue(),1);assert.equal(Number(hue.value),100);assert.equal(Number(slider.value),100);
assert.equal(history().index,2);
hue.value="-20";hue.dispatch("input");hue.value="-30";hue.dispatch("input");hue.dispatch("change");hue.dispatch("blur");
assert.equal(currentValue(),-.3);assert.equal(history().index,3,"change+blur does not create duplicate history");
context.imageLoading=true;hue.value="80";hue.dispatch("input");hue.dispatch("keydown","Enter");assert.equal(currentValue(),-.3);
context.imageLoading=false;hue.disabled=true;hue.value="80";hue.dispatch("input");hue.dispatch("blur");assert.equal(currentValue(),-.3);
assert.ok(rendered>0 && saved>0);
console.log("mixer numeric: live input, Enter/change/blur, grouped history, incomplete typing, commit clamp, slider sync and disabled/load guards passed");
