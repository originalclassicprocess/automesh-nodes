// Approved Automesh D mark. Dependency-free, deterministic raster/ICO export.
import {mkdir,writeFile} from 'node:fs/promises';
import {deflateSync,inflateSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
const root=new URL('../assets/brand/',import.meta.url);
const d='M14 40V32A18 18 0 0 1 32 14H39 M47 14H48A18 18 0 0 1 66 32V32 M14 48V48A18 18 0 0 0 32 66H50 M66 42V76';
const svg=node=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 88" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="butt" stroke-linejoin="round"><title>Automesh${node?' Node':''}</title><path d="${d}"/>${node?'<rect x="32" y="32" width="16" height="16" rx="4" fill="currentColor" stroke="none"/>':''}</svg>\n`;
const rect=(x,y,l,t,r,b)=>x>=l&&x<=r&&y>=t&&y<=b;
function mark(x,y,node){
 const arc=(cx,cy,test)=>{const radius=Math.hypot(x-cx,y-cy);return radius>=10&&radius<=26&&test;};
 return rect(x,y,6,32,22,40)||arc(32,32,x<=32&&y<=32)||rect(x,y,32,6,39,22)||
  rect(x,y,47,6,48,22)||arc(48,32,x>=48&&y<=32)||arc(32,48,x<=32&&y>=48)||
  rect(x,y,32,58,50,74)||rect(x,y,58,42,74,76)||
  (node&&Math.hypot(Math.max(Math.abs(x-40)-4,0),Math.max(Math.abs(y-40)-4,0))<=4);
}
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return(crc^0xffffffff)>>>0;}
function chunk(type,data){const tag=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([tag,data])));return Buffer.concat([len,tag,data,crc]);}
function png(size,node){
 const pixels=Buffer.alloc(size*(size*4+1)),scale=size*.78/70;
 for(let iy=0;iy<size;iy++)for(let ix=0;ix<size;ix++){
  const rgba=[0,0,0,0];
  for(let sy=0;sy<4;sy++)for(let sx=0;sx<4;sx++){
   const px=ix+(sx+.5)/4,py=iy+(sy+.5)/4,r=size*.22;
   const inside=Math.hypot(Math.max(Math.abs(px-size/2)-(size/2-r),0),Math.max(Math.abs(py-size/2)-(size/2-r),0))<=r;
   if(!inside)continue;
   const ink=mark((px-size/2)/scale+40,(py-size/2)/scale+41,node),color=ink?[155,224,202]:[25,62,59];
   for(let c=0;c<3;c++)rgba[c]+=color[c];rgba[3]++;
  }
  const at=iy*(size*4+1)+1+ix*4;
  for(let c=0;c<3;c++)pixels[at+c]=rgba[3]?Math.round(rgba[c]/rgba[3]):0;pixels[at+3]=Math.round(rgba[3]*255/16);
 }
 const header=Buffer.alloc(13);header.writeUInt32BE(size,0);header.writeUInt32BE(size,4);header[8]=8;header[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
function ico(images){const header=Buffer.alloc(6+16*images.length);header.writeUInt16LE(1,2);header.writeUInt16LE(images.length,4);let offset=header.length;images.forEach(({size,bytes},i)=>{const at=6+i*16;header[at]=header[at+1]=size===256?0:size;header.writeUInt16LE(1,at+4);header.writeUInt16LE(32,at+6);header.writeUInt32LE(bytes.length,at+8);header.writeUInt32LE(offset,at+12);offset+=bytes.length;});return Buffer.concat([header,...images.map(i=>i.bytes)]);}
// .NET Framework WinForms needs DIB entries for small icons/ToBitmap. Retain
// PNG only for the 256px shell representation; never rely on a PNG-only ICO.
function dib(size,node){
 const encoded=png(size,node),pixels=inflateSync(encoded.subarray(41,41+encoded.readUInt32BE(33)));
 const stride=Math.ceil(size/32)*4,header=Buffer.alloc(40),rgba=Buffer.alloc(size*size*4),mask=Buffer.alloc(stride*size);
 header.writeUInt32LE(40,0);header.writeInt32LE(size,4);header.writeInt32LE(size*2,8);header.writeUInt16LE(1,12);header.writeUInt16LE(32,14);header.writeUInt32LE(rgba.length+mask.length,20);
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const source=y*(size*4+1)+1+x*4,target=((size-1-y)*size+x)*4;
  rgba[target]=pixels[source+2];rgba[target+1]=pixels[source+1];rgba[target+2]=pixels[source];rgba[target+3]=pixels[source+3];
  if(!pixels[source+3])mask[(size-1-y)*stride+(x>>3)]|=1<<(7-(x&7));
 }
 return Buffer.concat([header,rgba,mask]);
}
await mkdir(root,{recursive:true});
for(const node of[false,true]){const name=node?'automesh-node':'automesh';await writeFile(new URL(name+'.svg',root),svg(node));const images=[16,24,32,48,64,256].map(size=>({size,bytes:size===256?png(size,node):dib(size,node)}));await writeFile(new URL(name+'.ico',root),ico(images));await writeFile(new URL(name+'-256.png',root),images.at(-1).bytes);}
console.log('Approved D assets generated: '+fileURLToPath(root));
