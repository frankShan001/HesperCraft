'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { Pipeline } = require('./pipeline');

const REPO = path.resolve(__dirname, '../../../..');
const DEFAULT_CONFIG = path.join(REPO, 'local/config/pipeline.json');
const MAX_OUTPUT = 64 * 1024;

function fail(code, message) { const error = new Error(message); error.code = code; return error; }
function configuredPath(value) { return path.isAbsolute(value) ? value : path.resolve(REPO, value); }
function requireUniqueBundles(identities) {
  if (!identities || typeof identities !== 'object' || Array.isArray(identities)) {
    throw fail('E_CONFIG_PIPELINE', '应用身份映射无效。');
  }
  const bundles = new Set();
  for (const definition of Object.values(identities)) {
    const bundle = definition?.bundleName;
    if (typeof bundle !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(bundle)) {
      throw fail('E_CONFIG_PIPELINE', '应用身份映射中的包名无效。');
    }
    if (bundles.has(bundle)) {
      throw fail('E_CONFIG_PIPELINE', '同一包名只能绑定一个应用身份映射，请为每个包保留唯一 appId。');
    }
    bundles.add(bundle);
  }
}

function loadPipelineConfig(filePath = process.env.PIPELINE_CONFIG_FILE || DEFAULT_CONFIG) {
  let config;
  try { config = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch { throw fail('E_CONFIG_PIPELINE', '流水线配置缺失或 JSON 无效，请检查本机配置文件。'); }
  if (!config || typeof config !== 'object' || Array.isArray(config) || config.version !== 1 ||
      typeof config.workspaceRoot !== 'string' || typeof config.defaultAppId !== 'string' ||
      !config.identities || typeof config.identities !== 'object' || Array.isArray(config.identities) ||
      typeof config.devEcoHome !== 'string' || typeof config.hdcTarget !== 'string') {
    throw fail('E_CONFIG_PIPELINE', '流水线配置字段不完整，请检查本机配置文件。');
  }
  requireUniqueBundles(config.identities);
  return config;
}

function execute(executable, args, { cwd, env, timeout = 600000, logPath, signal } = {}) {
  if (signal?.aborted) return Promise.reject(fail('E_TASK_CANCELLED','任务已按请求停止。'));
  if (typeof executable !== 'string' || !executable || /\.(?:cmd|bat)$/i.test(executable) ||
      !Array.isArray(args) || args.some(item => typeof item !== 'string')) {
    return Promise.reject(fail('E_COMMAND_CONFIG', '工具路径或参数无效，请使用可执行文件和参数数组。'));
  }
  if (logPath && (!cwd || !path.isAbsolute(logPath) ||
      path.relative(cwd, logPath).startsWith('..') || path.isAbsolute(path.relative(cwd, logPath)))) {
    return Promise.reject(fail('E_COMMAND_CONFIG', '工具日志路径无效。'));
  }
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { reject(fail('E_COMMAND_START', '无法启动本机工具，请检查工具路径。')); return; }
    let bytes = 0;
    let stdout = '';
    const stdoutDecoder = new StringDecoder('utf8');
    let stderr = '';
    let finished = false;
    let abortRequested = false;
    const onAbort=()=>{abortRequested=true;child.kill();};
    const done = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);
      Promise.resolve().then(async () => {
        if (logPath) {
          try {
            await fsp.mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 });
            await fsp.writeFile(logPath, 'stdout:\n' + stdout + '\nstderr:\n' + stderr,
              { mode: 0o600 });
          } catch { throw fail('E_COMMAND_LOG', '无法保存本机工具日志。'); }
        }
        if (error) reject(error); else resolve(value);
      }).catch(reject);
    };
    const timer = setTimeout(() => { child.kill(); done(fail('E_COMMAND_TIMEOUT', '本机工具执行超时。')); }, timeout);
    signal?.addEventListener('abort',onAbort,{once:true});
    if (signal?.aborted) onAbort();
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) { child.kill(); done(fail('E_COMMAND_OUTPUT', '本机工具输出超过限制。')); }
      else stdout += stdoutDecoder.write(chunk);
    });
    // Keep private diagnostics only in the task workspace; never surface them in errors.
    child.stderr.on('data', chunk => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk.toString('utf8').slice(0, MAX_OUTPUT - stderr.length);
    });
    child.on('error', () => {if(!abortRequested) done(fail('E_COMMAND_START',
      '无法启动本机工具，请检查工具路径。'));});
    child.on('close', code => {
      stdout += stdoutDecoder.end();
      if (abortRequested) done(fail('E_TASK_CANCELLED','任务已按请求停止。'));
      else if (code === 0) done(null, { stdout });
      else done(fail('E_COMMAND_FAILED', '本机工具执行失败，请检查本机诊断。'));
    });
  });
}

function acquireVersionLock(lockPath) {
  const gate=lockPath+'.recovery';
  const locked=()=>fail('E_VERSION_LOCKED','应用版本台账正被使用或锁状态不明确。');
  for (let attempt=0; attempt<2; attempt++) {
    if (fs.existsSync(gate)) throw locked();
    const token=crypto.randomBytes(24).toString('hex');
    try {
      const fd=fs.openSync(lockPath,'wx',0o600);
      try { fs.writeFileSync(fd,JSON.stringify({pid:process.pid,token})); fs.fsyncSync(fd); }
      catch (error) { try { fs.unlinkSync(lockPath); } catch {} throw error; }
      finally { fs.closeSync(fd); }
      const release=()=>{
        try { const saved=JSON.parse(fs.readFileSync(lockPath,'utf8')); if (saved.token===token) fs.unlinkSync(lockPath); } catch {}
      };
      // A contender may briefly hold the recovery gate while inspecting this live owner.
      // Wait for that inspection, then verify that our own lock survived before proceeding.
      for(let wait=0;fs.existsSync(gate)&&wait<20;wait++)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
      if (fs.existsSync(gate)) { release(); throw locked(); }
      let owned=false;
      try {owned=JSON.parse(fs.readFileSync(lockPath,'utf8')).token===token;} catch {}
      if(!owned) throw locked();
      return release;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Do not create a recovery gate for a live lock: otherwise the owner can
      // observe our gate and both allocators fail without assigning a version.
      let observed;
      try {observed=JSON.parse(fs.readFileSync(lockPath,'utf8'));}
      catch (cause) {if(cause.code==='ENOENT') continue;throw locked();}
      if(!Number.isInteger(observed.pid)||observed.pid<=0||!/^[a-f0-9]{48}$/.test(observed.token||'')) throw locked();
      try {process.kill(observed.pid,0);throw locked();}
      catch(cause) {if(cause.code!=='ESRCH') throw locked();}
      let recoveryFd;
      try { recoveryFd=fs.openSync(gate,'wx',0o600); } catch { throw locked(); }
      try {
        let current;
        try { current=JSON.parse(fs.readFileSync(lockPath,'utf8')); }
        catch (cause) { if (cause.code === 'ENOENT') continue; throw locked(); }
        if (!Number.isInteger(current.pid) || current.pid<=0 || !/^[a-f0-9]{48}$/.test(current.token || '')) throw locked();
        try { process.kill(current.pid,0); throw locked(); }
        catch (cause) { if (cause.code !== 'ESRCH') throw locked(); }
        fs.unlinkSync(lockPath);
      } finally { fs.closeSync(recoveryFd); try { fs.unlinkSync(gate); } catch {} }
    }
  }
  throw locked();
}

class VersionAllocator {
  constructor(filename) { this.filename = configuredPath(filename); this.queue = Promise.resolve(); }
  async lookup(appId, taskId) {
    let data;
    try { data = JSON.parse(await fsp.readFile(this.filename, 'utf8')); }
    catch { throw fail('E_VERSION_LEDGER', '无法读取既有任务版本记录。'); }
    const previous = data?.version === 1 && data.tasks && Object.hasOwn(data.tasks, taskId) && data.tasks[taskId];
    if (!previous || previous.appId !== appId || !Number.isSafeInteger(previous.versionCode) || previous.versionCode < 1 || typeof previous.versionName !== 'string') {
      throw fail('E_VERSION_LEDGER', '缺少匹配的既有任务版本记录。');
    }
    return previous;
  }
  allocate(appId, taskId, definition) {
    const action = async () => {
      await fsp.mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      const release=acquireVersionLock(this.filename + '.lock');
      try {
      let data = { version: 1, apps: {}, tasks: {} };
      try { data = JSON.parse(await fsp.readFile(this.filename, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw fail('E_VERSION_LEDGER', '应用版本台账无法读取。'); }
      if (data.version !== 1 || !data.apps || !data.tasks || typeof data.apps !== 'object' ||
          typeof data.tasks !== 'object') throw fail('E_VERSION_LEDGER', '应用版本台账无效。');
      for (const value of Object.values(data.apps)) {
        if (!value || !Number.isSafeInteger(value.versionCode) || value.versionCode < 1 ||
            typeof value.versionName !== 'string') throw fail('E_VERSION_LEDGER', '应用版本台账无效。');
      }
      const previous = Object.hasOwn(data.tasks,taskId) ? data.tasks[taskId] : null;
      if (previous) {
        if (previous.appId !== appId) throw fail('E_VERSION_LEDGER', '任务与应用身份映射冲突。');
        return previous;
      }
      if (!Number.isSafeInteger(definition.versionCode) || definition.versionCode < 1 ||
          typeof definition.versionName !== 'string' || !/^\d+(?:\.\d+)*$/.test(definition.versionName)) {
        throw fail('E_CONFIG_PIPELINE', '应用版本基线无效。');
      }
      const last = data.apps[appId];
      const code = Math.max(definition.versionCode, (last?.versionCode || 0) + 1);
      const parts = definition.versionName.split('.').map(Number);
      parts[parts.length - 1] += code - definition.versionCode;
      const allocation = { appId, versionCode: code, versionName: parts.join('.') };
      data.apps[appId] = allocation;
      data.tasks[taskId] = allocation;
      const temp = this.filename + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
      try {
        const output=await fsp.open(temp,'wx',0o600);
        try { await output.writeFile(JSON.stringify(data)); await output.sync(); }
        finally { await output.close(); }
        await fsp.rename(temp, this.filename);
        try { const dir=await fsp.open(path.dirname(this.filename),'r'); try { await dir.sync(); } finally { await dir.close(); } } catch {}
      } catch {
        try { await fsp.unlink(temp); } catch {}
        throw fail('E_VERSION_LEDGER', '无法保存应用版本，请检查本机台账。');
      }
      return allocation;
      } finally { release(); }
    };
    const pending = this.queue.then(action, action);
    this.queue = pending.catch(() => {});
    return pending;
  }
}

class LocalBuildRunner {
  constructor(config, command = execute) {
    this.command = command;
    this.devEcoHome = configuredPath(config.devEcoHome);
    const commandLineTools = fs.existsSync(path.join(this.devEcoHome, 'hvigor/bin/hvigorw.js'));
    if (commandLineTools && !config.javaExecutable && (!process.env.JAVA_HOME || !path.isAbsolute(process.env.JAVA_HOME)))
      throw fail('E_CONFIG_PIPELINE', 'Linux 命令行工具需要绝对 JAVA_HOME 或 javaExecutable。');
    this.node = config.nodeExecutable ? configuredPath(config.nodeExecutable) : process.execPath;
    this.java = config.javaExecutable ? configuredPath(config.javaExecutable) :
      commandLineTools ? (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java') : null) :
      path.join(this.devEcoHome, 'jbr/bin', process.platform === 'win32' ? 'java.exe' : 'java');
    this.hvigor = config.hvigorScript ? configuredPath(config.hvigorScript) :
      path.join(this.devEcoHome, commandLineTools ? 'hvigor/bin/hvigorw.js' : 'tools/hvigor/bin/hvigorw.js');
    this.signTool = config.signTool ? configuredPath(config.signTool) :
      path.join(this.devEcoHome, 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar');
    this.unpackTool = config.unpackTool ? configuredPath(config.unpackTool) :
      path.join(this.devEcoHome, 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar');
  }
  async build({ workspace, signal }) {
    const env = { ...process.env, DEVECO_SDK_HOME: path.join(this.devEcoHome, 'sdk'),
      PATH: path.dirname(this.java) + path.delimiter + (process.env.PATH || '') };
    await this.command(this.node, [this.hvigor, 'assembleHap', '--mode', 'module', '-p',
      'product=default', '--no-daemon'], { cwd: workspace, env, timeout: 600000,
      logPath: path.join(workspace, '.tool-logs/build.log'),signal });
    return { hapPath: path.join(workspace, 'entry/build/default/outputs/default/entry-default-signed.hap') };
  }
  async verifySignedHap({ hapPath, identity, workspace, signal }) {
    const directory = await fsp.mkdtemp(path.join(workspace, '.verification-'));
    try {
    const certPath = path.join(directory, 'cert.cer');
    const profilePath = path.join(directory, 'profile.p7b');
    await this.command(this.java, ['-jar', this.signTool, 'verify-app', '-inFile', hapPath,
      '-outCertChain', certPath, '-outProfile', profilePath], { cwd: workspace, timeout: 120000,
      logPath: path.join(workspace, '.tool-logs/verify-app.log'),signal });
    for (const file of [certPath, profilePath]) {
      const stat = await fsp.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) {
        throw fail('E_SIGNING_VERIFY', '签名工具未产生可核对的证书与 profile。');
      }
    }
    const certificate = await fsp.readFile(certPath);
    const certSha256 = crypto.createHash('sha256').update(certificate).digest('hex');
    if (identity.certSha256) {
      if (certSha256 !== identity.certSha256) {
        throw fail('E_SIGNING_VERIFY', '签名证书与已授权身份不一致。');
      }
    }
    const profileResultPath = path.join(directory, 'profile-verified.json');
    await this.command(this.java, ['-jar', this.signTool, 'verify-profile', '-inFile', profilePath,
      '-outFile', profileResultPath], { cwd: workspace, timeout: 120000,
      logPath: path.join(workspace, '.tool-logs/verify-profile.log'),signal });
    let profile;
    try { profile = JSON.parse(await fsp.readFile(profileResultPath, 'utf8')); }
    catch { throw fail('E_SIGNING_VERIFY', '无法核对已签名 profile 的应用身份。'); }
    const profileBundles = new Set(), profileAppIds = new Set(),deviceUdidHashes=new Set();let profileValidUntil;
    const inspect = (value, depth = 0) => {
      if (depth > 8 || value === null || value === undefined) return;
      if (typeof value === 'string' && value.trimStart().startsWith('{')) {
        try { inspect(JSON.parse(value), depth + 1); } catch {}
      } else if (Array.isArray(value)) value.forEach(item => inspect(item, depth + 1));
      else if (typeof value === 'object') {
        if(Array.isArray(value['debug-info']?.['device-ids']))for(const udid of value['debug-info']['device-ids'])if(typeof udid==='string')deviceUdidHashes.add(crypto.createHash('sha256').update(udid.toLowerCase()).digest('hex'));
        if(Number.isSafeInteger(value.validity?.['not-after']))profileValidUntil=value.validity['not-after'];
        if (value['bundle-info']?.['bundle-name']) profileBundles.add(value['bundle-info']['bundle-name']);
        if (value['bundle-info']?.['app-identifier']) profileAppIds.add(value['bundle-info']['app-identifier']);
        if (value.bundleInfo?.bundleName) profileBundles.add(value.bundleInfo.bundleName);
        if (value.bundleInfo?.appIdentifier) profileAppIds.add(value.bundleInfo.appIdentifier);
        Object.values(value).forEach(item => inspect(item, depth + 1));
      }
    };
    inspect(profile);
    if (profileBundles.size !== 1 || !profileBundles.has(identity.bundleName)) {
      throw fail('E_SIGNING_VERIFY', '签名 profile 与应用包名不一致。');
    }
    const unpacked = path.join(directory, 'unpacked');
    await this.command(this.java, ['-jar', this.unpackTool, '--mode', 'hap',
      '--hap-path', hapPath, '--out-path', unpacked], { cwd: workspace, timeout: 120000,
      logPath: path.join(workspace, '.tool-logs/unpack.log'),signal });
    let pack;
    try { pack = JSON.parse(await fsp.readFile(path.join(unpacked, 'pack.info'), 'utf8')); }
    catch { throw fail('E_SIGNING_VERIFY', '无法读取 HAP 的应用包元数据。'); }
    const app = pack?.summary?.app;
    const version = app?.version;
    const modules=pack?.summary?.modules||[],nativeAbis=new Set();
    const nativeRoot=path.join(unpacked,'libs');
    try{for(const entry of await fsp.readdir(nativeRoot,{withFileTypes:true}))if(entry.isDirectory()&&/^[A-Za-z0-9_-]{1,40}$/.test(entry.name))nativeAbis.add(entry.name);}catch(error){if(error.code!=='ENOENT')throw error;}
    const apiLevels=modules.map(m=>m.apiVersion?.compatible),deviceTypes=modules.reduce((types,m)=>types===null?m.deviceType:types?.filter(t=>m.deviceType?.includes(t)),null);
    const compatibility={minApi:apiLevels.length&&apiLevels.every(n=>Number.isSafeInteger(n)&&n>0)?Math.max(...apiLevels):null,deviceTypes:Array.isArray(deviceTypes)?deviceTypes:[],nativeAbis:[...nativeAbis]};
    let bundleType;
    if(identity.bundleType) {
      let metadata;try{metadata=JSON.parse(await fsp.readFile(path.join(unpacked,'module.json'),'utf8'));}catch{throw fail('E_SIGNING_VERIFY','无法核对应用类型。');}
      bundleType=metadata?.app?.bundleType||'app';
      if(bundleType!==identity.bundleType||metadata?.module?.installationFree!== (bundleType==='atomicService'))throw fail('E_SIGNING_VERIFY','软件包类型与注册身份不一致。');
    }
    const proof={ verified: app?.bundleName === identity.bundleName &&
      version?.code === identity.versionCode && version?.name === identity.versionName,
      bundleName: app?.bundleName, versionCode: version?.code, versionName: version?.name, certSha256,
      compatibility,deviceUdidHashes:[...deviceUdidHashes],profileValidUntil,profileSha256:crypto.createHash('sha256').update(await fsp.readFile(profilePath)).digest('hex'),
      ...(profileAppIds.size===1 ? {appIdentifierSha256:crypto.createHash('sha256').update([...profileAppIds][0]).digest('hex')} : {}),...(bundleType?{bundleType}:{}) };
    require('./device-context').assertCompatible(proof);return proof;
    } finally { await fsp.rm(directory, { recursive:true, force:true }); }
  }
}

class PythonHdcDevice {
  constructor(config, spawnProcess = spawn) {
    this.deviceConfig=config;this.spawnProcess = spawnProcess;
    this.transport = config.deviceTransport || 'local';
    if (!['local', 'ssh'].includes(this.transport)) throw fail('E_CONFIG_PIPELINE', '设备传输配置无效。');
    this.python = config.pythonExecutable || (process.platform === 'win32' ? 'py' : 'python3');
    this.hdc = config.hdcExecutable ? configuredPath(config.hdcExecutable) :
      path.join(configuredPath(config.devEcoHome), 'sdk/default/openharmony/toolchains', process.platform === 'win32' ? 'hdc.exe' : 'hdc');
    this.target = config.hdcTarget;
    if (typeof this.target !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(this.target)) {
      throw fail('E_CONFIG_PIPELINE', '必须显式配置一个 HDC 目标。');
    }
  }
  async install(input) {
    const devices=require('./device-context'),config=devices.current()?await devices.resolve(this.deviceConfig):this.deviceConfig;
    if(devices.current())await devices.access('devices.resolve',devices.current());
    return config&&config!==this.deviceConfig?new PythonHdcDevice(config,this.spawnProcess)._install(input):this._install(input);
  }
  _install({ hapPath, sha256, bundleName, versionCode, versionName, emit,phoneHapPath,phoneSizeBytes }) {
    const args = this.transport === 'ssh'
      ? ['-m', 'harmony_delivery.ssh_install', '--hap', hapPath,
        '--bundle', bundleName, '--version-code', String(versionCode), '--version-name', versionName,
        '--sha256', sha256, '--require-ack',...(this.deviceConfig.deviceTarget?['--target',this.deviceConfig.deviceTarget]:[])]
      : ['-m', 'harmony_delivery.secure_install', '--hap', hapPath, '--hdc', this.hdc,
        '--target', this.target, '--bundle', bundleName, '--version-code', String(versionCode),
        '--version-name', versionName, '--sha256', sha256, '--require-ack',
        ...(/^127\.(?:\d{1,3}\.){2}\d{1,3}:\d{1,5}$/.test(this.target) ? ['--connect-target', this.target] : [])];
    if(phoneHapPath!==undefined){if(typeof phoneHapPath!=='string'||!/^\.\/data\/storage\/el2\/base\/haps\/entry\/files\/install-packages\/[a-f0-9]{64}\.hap$/.test(phoneHapPath)||!Number.isSafeInteger(phoneSizeBytes)||phoneSizeBytes<1)throw fail('E_PACKAGE_RECEIPT','下载凭据无效。');if(this.transport==='local'){const index=args.indexOf('--hap');if(index<0)throw fail('E_PACKAGE_RECEIPT','下载凭据无效。');args.splice(index,2);}args.push('--phone-hap',phoneHapPath,'--phone-bytes',String(phoneSizeBytes));}
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(this.python, args, { shell: false, windowsHide: true,
        cwd: path.join(REPO, 'src/public/delivery'),
        env: { ...process.env, PYTHONPATH: [path.join(REPO, 'src/public/delivery'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
        stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let bytes = 0;
      let result;
      let errorCode;
      let queue = Promise.resolve();
      let settled = false;
      const settle = (error, value) => { if (settled) return; settled = true; clearTimeout(timer);
        if (error) reject(error); else resolve(value); };
      const consume = line => {
        let data;
        try { data = JSON.parse(line); }
        catch { throw fail('E_DEVICE_RESPONSE', '设备适配器返回了无效结果。'); }
        if (data.stage === 'installing' || data.stage === 'verifying') {
          return Promise.resolve(emit({ stage: data.stage, evidence: data.evidence }))
            .then(() => child.stdin.write('OK\n'));
        }
        if (data.result && typeof data.result === 'object') { result = data.result; return; }
        if (typeof data.errorCode === 'string' && /^E_[A-Z0-9_]+$/.test(data.errorCode)) {
          errorCode = data.errorCode; return;
        }
        throw fail('E_DEVICE_RESPONSE', '设备适配器返回了无效结果。');
      };
      child.stdout.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT) { child.kill(); settle(fail('E_DEVICE_RESPONSE', '设备适配器输出超过限制。')); return; }
        output += chunk.toString('utf8');
        let newline;
        while ((newline = output.indexOf('\n')) >= 0) {
          const line = output.slice(0, newline).trim(); output = output.slice(newline + 1);
          if (line) queue = queue.then(() => consume(line));
        }
        queue.catch(() => child.kill());
      });
      child.stderr.on('data', () => {});
      child.on('error', () => settle(fail('E_DEVICE_START', '无法启动设备适配器。')));
      child.on('close', code => { queue.then(() => {
        if (output.trim()) consume(output.trim());
        if (code !== 0) settle(fail(errorCode || 'E_DEVICE_COMMAND', '设备交付失败，请检查目标设备。'));
        else if (!result) settle(fail('E_DEVICE_RESPONSE', '设备适配器未返回安装结果。'));
        else settle(null, result);
      }).catch(() => settle(fail('E_DEVICE_RESPONSE', '无法保存或解析设备交付进度。'))); });
      const timer = setTimeout(() => { child.kill(); settle(fail('E_DEVICE_TIMEOUT', '设备交付超时，请检查设备状态。')); }, 20 * 60 * 1000);
    });
  }
}

function createPipeline(config, dependencies = {}) {
  if (!config || config.version !== 1 || !config.identities || typeof config.identities !== 'object' || Array.isArray(config.identities)) {
    throw fail('E_CONFIG_PIPELINE', '流水线配置无效。');
  }
  requireUniqueBundles(config.identities);
  if (dependencies.registry) return createDynamicPipeline(config, dependencies.registry, dependencies);
  const allocator = dependencies.allocator || new VersionAllocator(config.versionLedger || 'local/state/pipeline-versions.json');
  const identityResolver = async (appId, task) => {
    const definition = config.identities[appId];
    if (!definition || !Object.hasOwn(config.identities, appId)) {
      throw fail('E_IDENTITY_UNAVAILABLE', '应用未绑定已授权身份。');
    }
    const allocation = task.resume === true
      ? await allocator.lookup(appId, task.taskId)
      : await allocator.allocate(appId, task.taskId, definition);
    return { templateDir: configuredPath(definition.templateDir || config.templateDir),
      buildProfilePath: configuredPath(definition.buildProfilePath), bundleName: definition.bundleName,
      versionCode: allocation.versionCode, versionName: allocation.versionName,
      certSha256: definition.certSha256 };
  };
  return new Pipeline({ workspaceRoot: configuredPath(config.workspaceRoot),
    defaultAppId: config.defaultAppId, identityResolver,
    runner: dependencies.runner || new LocalBuildRunner(config, dependencies.command),
    device: dependencies.device || new PythonHdcDevice(config, dependencies.spawnProcess) });
}

function createDynamicPipeline(config, registry, dependencies = {}) {
  if (!registry || typeof registry.ensureIdentity !== 'function' || typeof registry.recordInstalled !== 'function' ||
      !config || !config.identities || typeof config.identities !== 'object') {
    throw fail('E_CONFIG_PIPELINE', '动态应用注册表未配置。');
  }
  requireUniqueBundles(config.identities);
  const legacyAllocator=dependencies.allocator || new VersionAllocator(config.versionLedger || 'local/state/pipeline-versions.json');
  const dynamicAllocators=new Map();
  const identityResolver=async (appId,task,onStage) => {
    if (typeof appId==='string' && /^app-[a-f0-9]{16}$/.test(appId)) {
      const scope={ownerId:task.ownerId,deviceId:task.deviceId};
      if(task.resume===true&&typeof registry.scoped==='function'){const record=registry.scoped(appId,scope);if(!record.legacy&&record.status!=='ready')throw fail('E_RESUME_IDENTITY','恢复时原应用身份尚未就绪。');}
      const definition=await registry.ensureIdentity(appId,scope,onStage);
      let allocator=dynamicAllocators.get(appId);
      if (!allocator) {allocator=new VersionAllocator(path.join(registry.appsRoot,appId,'version-ledger.json'));
        dynamicAllocators.set(appId,allocator);}
      const allocation=task.resume===true
        ? await allocator.lookup(appId,task.taskId)
        : await allocator.allocate(appId,task.taskId,definition);
      return {...definition,versionCode:allocation.versionCode,versionName:allocation.versionName};
    }
    const definition=Object.hasOwn(config.identities,appId) ? config.identities[appId] : null;
    if (!definition) throw fail('E_IDENTITY_UNAVAILABLE','应用未绑定已授权身份。');
    const allocation=task.resume===true
      ? await legacyAllocator.lookup(appId,task.taskId)
      : await legacyAllocator.allocate(appId,task.taskId,definition);
    return {templateDir:configuredPath(definition.templateDir || config.templateDir),
      buildProfilePath:configuredPath(definition.buildProfilePath),bundleName:definition.bundleName,
      versionCode:allocation.versionCode,versionName:allocation.versionName,certSha256:definition.certSha256};
  };
  const pipeline=new Pipeline({workspaceRoot:configuredPath(config.workspaceRoot),defaultAppId:config.defaultAppId,
    identityResolver,runner:dependencies.runner || new LocalBuildRunner(config,dependencies.command),
    device:dependencies.device || new PythonHdcDevice(config,dependencies.spawnProcess)});
  const originalRun=pipeline.run.bind(pipeline),originalResume=pipeline.resume.bind(pipeline);
  pipeline.run=async (task,options) => {
    const result=await originalRun(task,options);
    if(/^app-[a-f0-9]{16}$/.test(task.appId||'')) registry.recordInstalled(task,result);
    return result;
  };
  pipeline.resume=async (task,options) => {
    const result=await originalResume(task,options);
    if(/^app-[a-f0-9]{16}$/.test(task.artifact?.appId||''))
      registry.recordInstalled({...task,appId:task.artifact.appId},result);
    return result;
  };
  return pipeline;
}

module.exports = { loadPipelineConfig, createPipeline, createDynamicPipeline, execute, VersionAllocator,
  LocalBuildRunner, PythonHdcDevice };
