'use strict';
const chunks=[];
process.stdin.on('data',chunk=>chunks.push(chunk));
process.stdin.on('end',()=>process.stdout.write(JSON.stringify({text:Buffer.concat(chunks).toString('utf8'),args:process.argv.slice(2)})));
