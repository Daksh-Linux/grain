// A generated 128 × 96 uncompressed RGGB sensor ramp for codec integration tests.
module.exports = function syntheticDng(){
const w=128,h=96,tags=[];
const typeSize={1:1,2:1,3:2,4:4,5:8,10:8};
function tag(id,type,values){
  if(type===2)values=Array.from(Buffer.from(values+"\0"));
  const pair=type===5||type===10;
  const data=Buffer.alloc(typeSize[type]*values.length);
  values.forEach((v,i)=>{
    if(pair){data.writeInt32LE(v[0],i*8);data.writeInt32LE(v[1],i*8+4);}
    else if(type===4)data.writeUInt32LE(v,i*4);
    else if(type===3)data.writeUInt16LE(v,i*2);
    else data[i]=v;
  });
  tags.push({id,type,n:values.length,data});
}
tag(254,4,[0]);tag(256,4,[w]);tag(257,4,[h]);tag(258,3,[16]);tag(259,3,[1]);
tag(262,3,[32803]);tag(271,2,"Grain");tag(272,2,"Test sensor");tag(273,4,[0]);
tag(274,3,[1]);tag(277,3,[1]);tag(278,4,[h]);tag(279,4,[2*w*h]);tag(284,3,[1]);
tag(33421,3,[2,2]);tag(33422,1,[0,1,1,2]);tag(50706,1,[1,4,0,0]);
tag(50707,1,[1,1,0,0]);tag(50708,2,"Grain generated RGGB");tag(50710,1,[0,1,2]);
tag(50711,3,[1]);tag(50714,3,[0]);tag(50717,4,[65535]);
tag(50721,10,[[1,1],[0,1],[0,1],[0,1],[1,1],[0,1],[0,1],[0,1],[1,1]]);
tag(50728,5,[[1,1],[1,1],[1,1]]);tag(50778,3,[21]);
tags.sort((a,b)=>a.id-b.id);
let offset=8+2+12*tags.length+4;
for(const t of tags)if(t.data.length>4){t.offset=offset;offset+=t.data.length+(t.data.length%2);}
tags.find(t=>t.id===273).data.writeUInt32LE(offset);
const file=Buffer.alloc(offset+2*w*h);
file.write("II");file.writeUInt16LE(42,2);file.writeUInt32LE(8,4);file.writeUInt16LE(tags.length,8);
for(let i=0;i<tags.length;i++){
  const t=tags[i],p=10+12*i;
  file.writeUInt16LE(t.id,p);file.writeUInt16LE(t.type,p+2);file.writeUInt32LE(t.n,p+4);
  if(t.offset){file.writeUInt32LE(t.offset,p+8);t.data.copy(file,t.offset);}else t.data.copy(file,p+8);
}
for(let y=0;y<h;y++)for(let x=0;x<w;x++)file.writeUInt16LE(1024+Math.round(42000*x/(w-1)),offset+2*(w*y+x));
return file;
};
