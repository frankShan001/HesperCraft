'use strict';

const fs = require('node:fs');
const countFile = process.env.SUPERVISOR_FIXTURE_COUNT;
const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0;
fs.writeFileSync(countFile, String(count + 1));
if (count === 0) process.exit(23);
process.stdout.write('fixture ready\n');
setInterval(() => {}, 1000);
