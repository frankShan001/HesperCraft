'use strict';
// Bounded PNG thumbnails for repository icons. Keeps the source artwork and
// alpha; never generates replacement artwork. Other encodings use URL fallback.
const zlib=require('node:zlib');
const MAX_ICON_BYTES=1024*1024;
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const table=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc(bytes) {let n=0xffffffff;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
function chunk(type,data) {
  const body=Buffer.concat([Buffer.from(type),data]),out=Buffer.alloc(data.length+12);
  out.writeUInt32BE(data.length);body.copy(out,4);out.writeUInt32BE(crc(body),out.length-4);return out;
}
function paeth(a,b,c) {const p=a+b-c,da=Math.abs(p-a),db=Math.abs(p-b),dc=Math.abs(p-c);return da<=db&&da<=dc?a:db<=dc?b:c;}
function encode(pixels,width,height) {
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  const rows=Buffer.alloc((width*4+1)*height);
  for(let y=0;y<height;y++)pixels.copy(rows,y*(width*4+1)+1,y*width*4,(y+1)*width*4);
  return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(rows,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
function thumbnailPng(input,background=null) {
  try {
    if(!Buffer.isBuffer(input)||input.length>MAX_ICON_BYTES||!input.subarray(0,8).equals(signature))return null;
    let offset=8,header=null,ended=false;const parts=[];
    while(offset+12<=input.length) {
      const size=input.readUInt32BE(offset),end=offset+12+size;if(end>input.length)return null;
      const type=input.toString('ascii',offset+4,offset+8),data=input.subarray(offset+8,end-4);
      if(crc(input.subarray(offset+4,end-4))!==input.readUInt32BE(end-4))return null;
      if(type==='IHDR'){if(header||size!==13)return null;header=data;}
      if(type==='IDAT')parts.push(data);
      if(type==='IEND'){ended=true;break;}offset=end;
    }
    if(!header||!ended||!parts.length)return null;
    const width=header.readUInt32BE(0),height=header.readUInt32BE(4),type=header[9],channels=type===6?4:type===2?3:0;
    if(width<1||height<1||width>1024||height>1024||!channels||header[8]!==8||header[10]||header[11]||header[12])return null;
    const stride=width*channels,raw=zlib.inflateSync(Buffer.concat(parts),{maxOutputLength:5*1024*1024});
    if(raw.length!==(stride+1)*height)return null;
    const decoded=Buffer.alloc(stride*height);
    for(let y=0;y<height;y++) {
      const filter=raw[y*(stride+1)];if(filter>4)return null;
      for(let x=0;x<stride;x++) {
        const a=x>=channels?decoded[y*stride+x-channels]:0,b=y?decoded[(y-1)*stride+x]:0,c=y&&x>=channels?decoded[(y-1)*stride+x-channels]:0;
        decoded[y*stride+x]=(raw[y*(stride+1)+x+1]+(filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):paeth(a,b,c)))&255;
      }
    }
    let backdrop=null;
    if(background) {
      const png=thumbnailPng(background);
      if(png)backdrop={width:png.readUInt32BE(16),height:png.readUInt32BE(20),
        rows:zlib.inflateSync(png.subarray(41,41+png.readUInt32BE(33)),{maxOutputLength:50000})};
    }
    for(const bound of [72,48]) {
      const scale=Math.min(1,bound/width,bound/height),w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale)),pixels=Buffer.alloc(w*h*4);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
        const source=(Math.min(height-1,Math.floor((y+.5)*height/h))*width+Math.min(width-1,Math.floor((x+.5)*width/w)))*channels,target=(y*w+x)*4;
        pixels[target]=decoded[source];pixels[target+1]=decoded[source+1];pixels[target+2]=decoded[source+2];pixels[target+3]=channels===4?decoded[source+3]:255;
        if(backdrop) {
          const bx=Math.min(backdrop.width-1,Math.floor((x+.5)*backdrop.width/w)),by=Math.min(backdrop.height-1,Math.floor((y+.5)*backdrop.height/h));
          const at=by*(backdrop.width*4+1)+1+bx*4,fa=pixels[target+3]/255,ba=backdrop.rows[at+3]/255,alpha=fa+ba*(1-fa);
          for(let c=0;c<3;c++)pixels[target+c]=alpha?Math.round((pixels[target+c]*fa+backdrop.rows[at+c]*ba*(1-fa))/alpha):0;
          pixels[target+3]=Math.round(alpha*255);
        }
      }
      const result=encode(pixels,w,h);if(result.length<=4500)return result;
    }
    return null;
  }catch{return null;}
}
module.exports={thumbnailPng,MAX_ICON_BYTES,encodePng:encode};
