// A small uncompressed Bayer frame. Vary only the DNG camera metadata while
// keeping every input photosite identical between decoder tests.
module.exports=function profileFixture(model="Canon EOS 5D Mark III", matrix=null, opticsChart=false){
  const w=opticsChart?384:64,h=opticsChart?256:48,tags=[];
  const add=(id,type,values)=>{
    const data=type===2?Buffer.from(values+"\0"):Buffer.alloc(({1:1,3:2,4:4,5:8,10:8})[type]*values.length);
    if(type!==2)values.forEach((v,i)=>{
      if(type===1)data[i]=v;
      if(type===3)data.writeUInt16LE(v,2*i);
      if(type===4)data.writeUInt32LE(v,4*i);
      if(type===5 || type===10){data.writeInt32LE(v[0],8*i);data.writeInt32LE(v[1],8*i+4);}
    });
    tags.push({id,type,data,n:type===2?data.length:values.length});
  };
  for(const [id,type,v] of [[254,4,[0]],[256,4,[w]],[257,4,[h]],[258,3,[16]],[259,3,[1]],[262,3,[32803]],
    [271,2,"Canon"],[272,2,model],[273,4,[0]],[274,3,[1]],[277,3,[1]],[278,4,[h]],[279,4,[2*w*h]],[284,3,[1]],
    [33421,3,[2,2]],[33422,1,[0,1,1,2]],[50706,1,[1,4,0,0]],[50707,1,[1,1,0,0]],
    [50708,2,model],[50710,1,[0,1,2]],[50711,3,[1]],[50714,3,[0]],[50717,4,[65535]],
    [50728,5,[[1,1],[1,1],[1,1]]],[50778,3,[21]],[42036,2,opticsChart?"EF24-105mm f/4L IS USM":"EF50mm f/1.8 II"],
    [37386,5,[[opticsChart?240:500,10]]]])add(id,type,v);
  if(matrix)add(50721,10,matrix.map(n=>[n,10000]));
  tags.sort((a,b)=>a.id-b.id);
  let offset=8+2+12*tags.length+4;
  for(const t of tags)if(t.data.length>4){t.offset=offset;offset+=t.data.length+(t.data.length%2);}
  tags.find(t=>t.id===273).data.writeUInt32LE(offset);
  const buf=Buffer.alloc(offset+2*w*h);
  buf.write("II");buf.writeUInt16LE(42,2);buf.writeUInt32LE(8,4);buf.writeUInt16LE(tags.length,8);
  tags.forEach((t,i)=>{
    const p=10+12*i;buf.writeUInt16LE(t.id,p);buf.writeUInt16LE(t.type,p+2);buf.writeUInt32LE(t.n,p+4);
    if(t.offset){buf.writeUInt32LE(t.offset,p+8);t.data.copy(buf,t.offset);}else t.data.copy(buf,p+8);
  });
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const color=(y%2)*2+(x%2);
    const level=opticsChart ? ((Math.floor(x/16)+Math.floor(y/16))%2 ? 16000:2300) :
      [8600,6300,6300,5400][color]+90*x;
    buf.writeUInt16LE(level,offset+2*(w*y+x));
  }
  return buf;
};
