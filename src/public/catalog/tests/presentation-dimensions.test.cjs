'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {imageDimensions}=require('../src/presentation');
test('preview dimensions use only bounded headers and reject invalid geometry',()=>{
 const png=Buffer.alloc(24);Buffer.from('89504e470d0a1a0a','hex').copy(png);png.writeUInt32BE(1920,16);png.writeUInt32BE(1080,20);
 assert.deepEqual(imageDimensions(png),{width:1920,height:1080});png.writeUInt32BE(0xffffffff,16);assert.deepEqual(imageDimensions(png),{});
 const jpeg=Buffer.from('ffd8ffe000040000ffc000070801e00320ffd9','hex');assert.deepEqual(imageDimensions(jpeg),{width:800,height:480});
 const gif=Buffer.from('47494638396100018002','hex');assert.deepEqual(imageDimensions(gif),{width:256,height:640});
 for(const malformed of [Buffer.alloc(0),Buffer.from('ffd8ffc00000','hex'),Buffer.from('ffd8ff','hex')])assert.deepEqual(imageDimensions(malformed),{});
});
