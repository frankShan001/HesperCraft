'use strict';
// A delayed Echo provider exposes interruption windows without AI or device work.
const { start } = require('../../foreman/src/index');
const fs = require('node:fs');
const path = require('node:path');
// Explicit injected environment and API keep local production configuration,
// push credentials, pipelines and app registries outside this fixture.
const service = start({
  env: {FACTORY_PAIRING_FILE:process.env.FACTORY_PAIRING_FILE,FACTORY_TASK_DIR:process.env.FACTORY_TASK_DIR},
  workspaceApiFactory: () => ({
    assertTaskAdmission(request) { if(request.kind!=='chat') throw Object.assign(new Error(),{code:'E_SOAK_CHAT_ONLY'}); },
    assistantState() { return {newAppSigningConfigured:false}; },
    handle() { throw Object.assign(new Error(),{code:'E_SOAK_CHAT_ONLY'}); }
  }),
  pipelineFactory: () => { throw Object.assign(new Error(),{code:'E_SOAK_CHAT_ONLY'}); },
  providerFactory: () => ({ name: 'delayed-soak-fixture', call(text, callback) {
  // The controller deliberately kills every seventeenth accepted request. Use
  // the committed fixture request number to keep that operation in flight even
  // when an older controller process uses the generic test prompt.
  const state = JSON.parse(fs.readFileSync(path.join(process.env.FACTORY_TASK_DIR, 'tasks.json'), 'utf8'));
  const number = Number(state.tasks.at(-1).requestId.split('-').at(-1));
  const delay = number % 17 === 0 || text.includes('interruption') ? 60000 : 2000;
  console.log(JSON.stringify({ event: 'fixture_call', plannedDelayMs: delay }));
  setTimeout(() => callback(null, 'soak-response'), delay);
} }) });
const metrics = setInterval(() => console.log(JSON.stringify({ event: 'memory', rss: process.memoryUsage().rss })), 30000);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  clearInterval(metrics); service.close(); process.exitCode = 0;
});
