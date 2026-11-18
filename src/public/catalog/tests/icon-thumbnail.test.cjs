'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),zlib=require('node:zlib');
const {thumbnailPng}=require('../src/icon-thumbnail');
function checksum(bytes) {let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=crc&1?(crc>>>1)^0xedb88320:crc>>>1;}return (crc^0xffffffff)>>>0;}
function part(name,body) {const type=Buffer.from(name),out=Buffer.alloc(body.length+12);out.writeUInt32BE(body.length);type.copy(out,4);body.copy(out,8);out.writeUInt32BE(checksum(Buffer.concat([type,body])),out.length-4);return out;}
function fixture(width=2,pixels=[255,0,0,255,0,255,0,0]) {const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;const row=Buffer.alloc(1+width*4);Buffer.from(pixels).copy(row,1);return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),part('IHDR',header),part('IDAT',zlib.deflateSync(row)),part('IEND',Buffer.alloc(0))]);}
test('PNG thumbnail retains source colors and alpha and is a bounded valid PNG',()=>{
  const result=thumbnailPng(fixture());assert(result);assert.equal(result.readUInt32BE(16),2);assert.equal(result.readUInt32BE(20),1);assert(result.length<4500);
  const chunks=[];for(let i=8;i<result.length;){const size=result.readUInt32BE(i),type=result.toString('ascii',i+4,i+8),body=result.subarray(i+8,i+8+size);assert.equal(result.readUInt32BE(i+8+size),checksum(result.subarray(i+4,i+8+size)));if(type==='IDAT')chunks.push(body);i+=size+12;}
  assert.deepEqual([...zlib.inflateSync(Buffer.concat(chunks))],[0,255,0,0,255,0,255,0,0]);
});
test('corrupt, truncated and oversized icons fail closed without generating substitute artwork',()=>{
  const bad=fixture();bad[bad.length-5]^=1;
  assert.equal(thumbnailPng(bad),null);assert.equal(thumbnailPng(fixture().subarray(0,30)),null);assert.equal(thumbnailPng(fixture(1025)),null);assert.equal(thumbnailPng(Buffer.from('not an image')),null);
});
test('declared background is preserved beneath transparent foreground pixels',()=>{
  const output=thumbnailPng(fixture(),fixture(2,[0,0,255,255,0,0,255,255]));assert(output);
  const rows=zlib.inflateSync(output.subarray(41,41+output.readUInt32BE(33)));
  assert.deepEqual([...rows],[0,255,0,0,255,0,0,255,255]);
});

test('source PNG above 130 KB still produces the same bounded thumbnail',()=>{
  const small=fixture(),large=Buffer.concat([small.subarray(0,-12),part('tEXt',Buffer.alloc(146000,65)),small.subarray(-12)]);
  assert(large.length>130000);
  assert.deepEqual(thumbnailPng(large),thumbnailPng(small));
  assert.equal(thumbnailPng(Buffer.alloc(1024*1024+1)),null);
});
