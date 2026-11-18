'use strict';
// Fixed privileged bridge to the existing Podman-backed remote worker.
const {spawn} = require('node:child_process');
const WORKER = '/var/lib/harmony-catalog-sandbox/worker/remote_worker.js';
// The Python launcher validates the root-owned Node executable in its fixed
// executor configuration; use that same runtime for the worker on fresh nodes.
const NODE = process.execPath;
const INPUT_MAX = 8192, OUTPUT_MAX = 65536;
let input = Buffer.alloc(0), child, failed = false;
const die = () => {failed = true; if (child) child.kill('SIGKILL'); process.exitCode = 1;};
process.stdin.on('data', block => {
  if (failed) return;
  input = Buffer.concat([input, block]);
  if (input.length > INPUT_MAX) die();
});
process.stdin.on('end', () => {
  if (failed) return;
  let request;
  try {request = JSON.parse(input.toString('utf8'));} catch {die(); return;}
  if (!request || typeof request !== 'object' || Array.isArray(request)) {die(); return;}
  const streaming = request.operation === 'streamArtifact';
  try {
    child = spawn(NODE, [WORKER], {cwd:'/', shell:false,
      env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:'/root'}, stdio:['pipe','pipe','ignore']});
  } catch {die(); return;}
  let total = 0, frame = 0;
  const timer = setTimeout(die, 730000);
  for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.once(signal, die);
  child.on('error', die);
  child.stdout.on('data', block => {
    total += block.length;
    // Streams stay bounded per frame and by the deadline; the receiver checks
    // the declared artifact length and digest without buffering the whole HAP.
    if (!streaming && total > OUTPUT_MAX) {die(); return;}
    if (streaming) for (const byte of block) {
      frame = byte === 10 ? 0 : frame + 1;
      if (frame > OUTPUT_MAX) {die(); return;}
    }
    if (!failed && !process.stdout.write(block)) child.stdout.pause();
  });
  process.stdout.on('drain', () => child.stdout.resume());
  child.on('close', code => {clearTimeout(timer); if (code !== 0 || (streaming && frame)) process.exitCode = 1;});
  child.stdin.on('error', die);
  child.stdin.end(input);
});
