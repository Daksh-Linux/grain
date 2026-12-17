const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const base=path.resolve(__dirname,'..')+path.sep;
const fields=new Map();
const document={activeElement:null,querySelectorAll:()=>[]};
let renderCount=0,saveCount=0;
let context;
context=vm.createContext({console,document,$:selector=>fields.get(selector),
  current:{id:'photo'},imageLoading:false,db:{name:'grain-test'},edits:null,
  render:()=>renderCount++,queueSave:()=>{saveCount++;vm.runInContext('recordEditHistory()',context);},
  updateHistoryButtons(){}});
// Exercise the actual editor normalization and recovery history, not substitutes.
vm.runInContext(fs.readFileSync(base+'editor.js','utf8').split('/* ---------------------------------------------------------------- state')[0],context);
vm.runInContext(fs.readFileSync(base+'recovery.js','utf8').split('function refreshEditUI')[0],context);
vm.runInContext(fs.readFileSync(base+'viewport.js','utf8'),context);
vm.runInContext('edits=freshEdits(null);resetHistory(current.id,edits)',context);

function numberField(id){
  const callbacks=new Map();
  const input={value:'',addEventListener:(name,callback)=>{
    if(!callbacks.has(name))callbacks.set(name,[]);callbacks.get(name).push(callback);
  },dispatch(name,key){
    if(name==='focus')document.activeElement=input;
    if(name==='blur')document.activeElement=null;
    for(const callback of callbacks.get(name)||[])callback({key,preventDefault(){},stopPropagation(){}});
  }};
  fields.set('#'+id,input);return input;
}
const width=numberField('crop-value-2');context.width=width;
vm.runInContext(`bindGeometryNumber(width,()=>GrainGeometry.normalize(edits.geometry).crop[2]*100,
  value=>setCropField(2,value,true),()=>2,()=>100*(1-GrainGeometry.normalize(edits.geometry).crop[0]));`,context);
const crop=()=>JSON.parse(vm.runInContext('JSON.stringify(edits.geometry.crop)',context));
const history=()=>JSON.parse(vm.runInContext('JSON.stringify(activeHistory())',context));

width.dispatch('focus');width.value='50';width.dispatch('input');
assert.equal(crop()[2],.5,'live input applies crop without waiting for a native change event');
assert.equal(history().index,0,'intermediate input stays in its focus gesture');
width.value='60';width.dispatch('input');width.dispatch('blur');
assert.equal(crop()[2],.6);assert.equal(history().index,1,'focus-to-blur crop is one undo step');
assert.equal(history().states[1].geometry.crop[2],.6);

width.dispatch('focus');width.value='';width.dispatch('input');
assert.equal(crop()[2],.6,'empty typing does not become a zero/minimum crop');
width.dispatch('keydown','Enter');assert.equal(Number(width.value),60);
assert.equal(history().index,1);
width.value='999';width.dispatch('input');
assert.equal(crop()[2],.6,'out-of-range typing waits for commit');
width.dispatch('keydown','Enter');assert.equal(crop()[2],1);assert.equal(Number(width.value),100);
assert.equal(history().index,2);

width.value='50';width.dispatch('input');width.dispatch('keydown','Enter');
assert.equal(crop()[2],.5);assert.equal(history().index,3);
const outputWidth=vm.runInContext('GrainGeometry.dimensions(6000,4000,edits.geometry).width',context);
assert.equal(outputWidth,3000,'numeric crop changes exported dimensions');

const angle=numberField('straighten-value');context.angle=angle;
vm.runInContext(`bindGeometryNumber(angle,()=>GrainGeometry.normalize(edits.geometry).angle,
  value=>continuousGeometryChange(g=>{g.angle=value;}),()=>-15,()=>15);`,context);
angle.dispatch('focus');angle.value='-';angle.dispatch('input');
assert.equal(vm.runInContext('edits.geometry.angle',context),0);
angle.value='-7.5';angle.dispatch('input');
assert.equal(vm.runInContext('edits.geometry.angle',context),-7.5);
angle.value='20';angle.dispatch('input');
assert.equal(vm.runInContext('edits.geometry.angle',context),-7.5);
angle.dispatch('keydown','Enter');assert.equal(vm.runInContext('edits.geometry.angle',context),15);
assert.equal(Number(angle.value),15);assert.equal(history().index,4);
context.imageLoading=true;width.value='25';width.dispatch('input');
assert.equal(crop()[2],.5,'export/load lock blocks numeric changes');
assert.ok(renderCount>0 && saveCount>0);
console.log('numeric geometry: live input, empty/incomplete typing, Enter/blur clamp, one-step history, export size and load locks passed');
