'use strict';
const {encodePng}=require('../../catalog/src/icon-thumbnail');
const designPath='entry/src/main/resources/rawfile/launcher_design.json';
const mediaPaths=['AppScope/resources/base/media/app_icon.png','entry/src/main/resources/base/media/app_icon.png'];
const invalid=()=>Object.assign(new Error('请按应用用途设计独立图标，提供背景色及可辨认的前景图形。'),{code:'E_APP_ICON_DESIGN'});

function renderIcon(raw) {
  const design=JSON.parse(raw);
  const validColor=color=>typeof color==='string' && /^#[a-f0-9]{6}$/i.test(color);
  if (!design || !validColor(design.background) || !Array.isArray(design.shapes) ||
      design.shapes.length<1 || design.shapes.length>24) throw invalid();
  const size=216, pixels=Buffer.alloc(size*size*4);
  function rgba(color) { return (parseInt(color.slice(1),16)*256+255)>>>0; }
  const background=rgba(design.background);
  for (let i=0;i<pixels.length;i+=4) pixels.writeUInt32BE(background,i);
  for (const shape of design.shapes) {
    if (!shape || !validColor(shape.color) || !Array.isArray(shape.points) || shape.points.length<3 ||
        shape.points.length>96 || !shape.points.every(p=>Array.isArray(p) && p.length===2 &&
          p.every(n=>Number.isFinite(n) && n>=0 && n<=216))) throw invalid();
    const color=rgba(shape.color), points=shape.points;
    for (let y=0;y<size;y++) {
      const hits=[];
      for (let i=0;i<points.length;i++) {
        const [ax,ay]=points[i],[bx,by]=points[(i+1)%points.length],mid=y+0.5;
        if ((ay>mid)!==(by>mid)) hits.push(ax+(bx-ax)*(mid-ay)/(by-ay));
      }
      hits.sort((a,b)=>a-b);
      for (let i=0;i+1<hits.length;i+=2) {
        for (let x=Math.ceil(hits[i]-0.5);x<hits[i+1]-0.5;x++) pixels.writeUInt32BE(color,(y*size+x)*4);
      }
    }
  }
  let visible=0;
  for (let i=0;i<pixels.length;i+=4) if (pixels.readUInt32BE(i)!==background) visible++;
  if (visible<256 || visible===size*size) throw invalid();
  return encodePng(pixels,size,size);
}
module.exports={designPath,mediaPaths,renderIcon};
