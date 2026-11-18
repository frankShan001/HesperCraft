'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { workspaceRoot } = require('./config');
const { createProvider } = require('./providers');
const { TaskStore } = require('./tasks');
const { SessionService } = require('./session-service');
const { ForemanClient, validProfile } = require('./client');
const { createNotificationService } = require('./notifications/notification-service');

function start({ env = process.env, providerFactory = createProvider, pipelineFactory = null, workspaceApiFactory = null, clientFactory = options => new ForemanClient(options), storeFactory = dir => new TaskStore(dir), log = code => console.error(code), onFatal = () => { process.exitCode = 1; } } = {}) {
  let profile;
  try { profile = JSON.parse(fs.readFileSync(env.FACTORY_PAIRING_FILE, 'utf8')); }
  catch { throw Object.assign(new Error('E_CONFIG_PAIRING'), { code:'E_CONFIG_PAIRING' }); }
  if (!validProfile(profile)) throw Object.assign(new Error('E_CONFIG_PAIRING'), { code:'E_CONFIG_PAIRING' });
  // Load local tool and identity paths only for an actual create task.
  function getPipeline() {
    if (workspaceApi && !pipelineFactory) return workspaceApi.getPipeline();
    const { loadPipelineConfig, createPipeline } = require('./pipeline-adapters');
    const configPath = env.PIPELINE_CONFIG_FILE || path.join(workspaceRoot, 'local/config/pipeline.json');
    return (pipelineFactory || createPipeline)(loadPipelineConfig(configPath));
  }
  const pipeline = { run(task, options) { return getPipeline().run(task, options); },
    resume(task, options) { return getPipeline().resume(task, options); } };

  const provider = providerFactory();
  const store = storeFactory(env.FACTORY_TASK_DIR || env.FACTORY_TASKS_DIR || path.join(workspaceRoot, 'local/jobs'));
  let workspaceApi, notifications;
  try {
    const sessionService = new SessionService({directory:store.directory,store,
      appRegistry:{get(appId,scope) {
        if (!workspaceApi || typeof workspaceApi.getRegistry !== 'function') throw Object.assign(new Error(),{code:'E_APP_NOT_FOUND'});
        return workspaceApi.getRegistry().get(appId,scope);
      }}});
    notifications = createNotificationService({directory:path.join(store.directory,'notifications'),
      configPath:env.FACTORY_PUSH_CONFIG || undefined,
      isHidden: task => sessionService.isHiddenTask?.(task) === true,
      getTasks: () => store.list(profile.ownerId,profile.deviceId),
      getTaskSequence: () => { store.check(); return store.data.seq; }});
    workspaceApi = workspaceApiFactory ? workspaceApiFactory({store,profile,sessionService,notifications}) :
      require('./workspace-api').createWorkspaceApi({store,profile,sessionService,notifications,provider,env});
    const client = clientFactory({ profile, store, provider, pipeline, workspaceApi, sessionService, notifications, log, onFatal });
    notifications.start();
    client.start();
    return { client, store, sessionService, notifications, async close() { notifications.stop(); await client.stop(); store.close(); } };
  } catch (e) { notifications?.stop(); store.close(); throw e; }
}
if (require.main === module) {
  try {
    const service = start();
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, async () => {
      try {await service.close();process.exitCode=0;}
      catch {process.exitCode=1;}
    });
  } catch (e) { console.error(/^E_[A-Z0-9_]+$/.test(e.code || '') ? e.code : 'E_FOREMAN_START'); process.exitCode = 1; }
}
module.exports = { start };


