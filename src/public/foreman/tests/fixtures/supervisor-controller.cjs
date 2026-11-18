'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { createSupervisor } = require('../../src/supervisor');

const worker = path.join(__dirname, 'supervisor-long-worker.cjs');
const supervisor = createSupervisor({
  controlPollMs: 20,
  spawnWorker: () => spawn(process.execPath, [worker], { stdio: ['ignore', 'ignore', 'ignore'] }),
}).start();

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => supervisor.stop());
supervisor.completion.then(() => { process.exitCode = 0; });
