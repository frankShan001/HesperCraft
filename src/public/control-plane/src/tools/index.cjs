'use strict';

const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const os = require('node:os');
const {installationPolicy}=require('../installation-guide.cjs');

const REGISTRY = 'https://registry.npmjs.org/';
const VERIFIED_AT = '2026-11-04';
const TOOLS = Object.freeze({
  codex: Object.freeze({id: 'codex', name: 'Codex CLI', packageName: '@openai/codex', executable: 'codex', minNode: 20, sources: ['https://learn.chatgpt.com/docs/codex/cli', 'https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex'], auth: 'ChatGPT interactive login or OPENAI_API_KEY for automation', nonInteractive: 'codex exec'}),
  claude: Object.freeze({id: 'claude', name: 'Claude Code', packageName: '@anthropic-ai/claude-code', executable: 'claude', minNode: 22, sources: ['https://code.claude.com/docs/en/setup', 'https://code.claude.com/docs/en/headless'], auth: 'Interactive browser login or approved ANTHROPIC_API_KEY', nonInteractive: 'claude -p'}),
  gemini: Object.freeze({id: 'gemini', name: 'Gemini CLI', packageName: '@google/gemini-cli', executable: 'gemini', minNode: 20, sources: ['https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/installation.mdx', 'https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx'], auth: 'Interactive Google login; headless GEMINI_API_KEY or Vertex AI', nonInteractive: 'gemini -p'}),
  opencode: Object.freeze({id: 'opencode', name: 'OpenCode', packageName: '@opencode/cli', executable: 'opencode', minNode: 22, sources: ['https://opencode.ai/v2/docs', 'https://dev.opencode.ai/v2/docs/cli/commands/'], auth: 'Interactive /connect or provider environment key', nonInteractive: 'opencode run --standalone'}),
  qwen: Object.freeze({id: 'qwen', name: 'Qwen Code', packageName: '@qwen-code/qwen-code', executable: 'qwen', minNode: 22, sources: ['https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/', 'https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/'], auth: 'Interactive /auth or configured provider API key', nonInteractive: 'qwen -p'}),
  deepseek_harness: Object.freeze({id: 'deepseek_harness', name: 'DeepSeek Harness', packageName: '@deepseek-ai/dsh', executable: 'dsh', minNode: 24, minNodeVersion: '24.9.0', sources: ['https://github.com/deepseek-ai/deepseek-harness/blob/master/README.md', 'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md', 'https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/package.json'], auth: 'Owner-configured OpenAI-compatible HTTPS endpoint, model and API key; no account login', nonInteractive: 'dsh --profile headless with task on stdin'}),
  codebuddy: Object.freeze({id: 'codebuddy', name: 'CodeBuddy Code', packageName: '@tencent-ai/codebuddy-code', executable: 'codebuddy', minNode: 18, minNodeVersion: '18.20.8', sources: ['https://www.codebuddy.cn/docs/cli/installation'], auth: 'CodeBuddy Chinese Site login or API key', nonInteractive: 'codebuddy -p --output-format json'}),
  copilot: Object.freeze({id: 'copilot', name: 'GitHub Copilot CLI', packageName: '@github/copilot', executable: 'copilot', minNode: 22, sources: ['https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli'], auth: 'GitHub login or COPILOT_GITHUB_TOKEN', nonInteractive: 'copilot -p'}),
  cline: Object.freeze({id: 'cline', name: 'Cline CLI', packageName: 'cline', executable: 'cline', minNode: 20, sources: ['https://github.com/cline/cline/blob/main/apps/cli/README.md', 'https://github.com/cline/cline/blob/main/apps/cli/DISTRIBUTION.md'], auth: 'cline auth', nonInteractive: 'cline --json'}),
  crush: Object.freeze({id: 'crush', name: 'Crush', packageName: '@charmland/crush', executable: 'crush', minNode: 20, sources: ['https://github.com/charmbracelet/crush'], auth: 'Provider account or API key', nonInteractive: null}),
  iflow: Object.freeze({id: 'iflow', name: 'iFlow CLI', packageName: '@iflow-ai/iflow-cli', executable: 'iflow', minNode: 22, minRamBytes: 4 * 1024 ** 3, sources: ['https://platform.iflow.cn/cli/quickstart'], auth: 'iFlow /auth or API key', nonInteractive: null}),
  kimi: Object.freeze({id: 'kimi', name: 'Kimi Code CLI', packageName: null, executable: 'kimi', minNode: 0, sources: ['https://github.com/MoonshotAI/kimi-code'], auth: 'Interactive /login, Kimi Code OAuth or Moonshot AI key', nonInteractive: null}),
  qoder: Object.freeze({id: 'qoder', name: 'Qoder CLI', packageName: null, executable: 'qoder', minNode: 0, sources: ['https://docs.qoder.com/zh/cli/installation'], auth: 'First-run login', nonInteractive: null}),
  codearts: Object.freeze({id: 'codearts', name: 'CodeArts Agent CLI / 码道', packageName: null, executable: 'codearts', minNode: 0, sources: ['https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0005.html', 'https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0026.html', 'https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0034.html'], auth: 'Huawei Cloud account and CodeArts subscription or seat; Linux headless uses CODEARTS_CLI_AK and CODEARTS_CLI_SK', nonInteractive: 'codearts run'}),
  cursor: Object.freeze({id: 'cursor', name: 'Cursor Agent CLI', packageName: null, executable: 'agent', minNode: 0, sources: ['https://cursor.com/docs/cli/overview'], auth: 'Cursor account', nonInteractive: 'agent -p'}),
  kiro: Object.freeze({id: 'kiro', name: 'Kiro CLI', packageName: null, executable: 'kiro-cli', minNode: 0, sources: ['https://kiro.dev/docs/getting-started/installation/'], auth: 'Browser login', nonInteractive: null}),
  goose: Object.freeze({id: 'goose', name: 'Goose', packageName: null, executable: 'goose', minNode: 0, sources: ['https://github.com/aaif-goose/goose', 'https://github.com/aaif-goose/goose/blob/main/documentation/docs/guides/running-tasks.md'], auth: 'Provider account or API key', nonInteractive: 'goose run -i -'}),
  aider: Object.freeze({id: 'aider', name: 'Aider', packageName: null, executable: 'aider', minNode: 0, sources: ['https://aider.chat/docs/install.html'], auth: 'Provider API key', nonInteractive: null}),
  continue: Object.freeze({id: 'continue', name: 'Continue CLI', packageName: null, executable: 'cn', minNode: 0, sources: ['https://docs.continue.dev/cli/quickstart'], auth: 'Continue account or API key', nonInteractive: 'cn -p'}),
  vibe: Object.freeze({id: 'vibe', name: 'Mistral Vibe', packageName: null, executable: 'vibe', minNode: 0, sources: ['https://docs.mistral.ai/getting-started/quickstarts/vibe-code/install-cli'], auth: 'Mistral account, compatible provider, or local model', nonInteractive: null}),
  openhands: Object.freeze({id: 'openhands', name: 'OpenHands CLI (legacy)', packageName: null, executable: 'openhands', minNode: 0, sources: ['https://github.com/OpenHands/docs/blob/main/openhands/usage/cli/quick-start.mdx'], auth: 'OpenHands or provider account', nonInteractive: 'openhands --headless'}),
});
const MANUAL = new Set(['kimi', 'qoder', 'cursor', 'kiro', 'goose', 'aider', 'continue', 'vibe']);
const OSS = new Set(['codex', 'gemini', 'opencode', 'qwen', 'kimi', 'goose', 'aider', 'continue', 'vibe', 'cline', 'openhands', 'deepseek_harness']);
const CHINA = new Set(['qwen', 'kimi', 'qoder', 'codebuddy', 'iflow', 'codearts', 'deepseek_harness']);
const SOURCE_REPOS = Object.freeze({
  codex: 'https://github.com/openai/codex', gemini: 'https://github.com/google-gemini/gemini-cli',
  opencode: 'https://github.com/anomalyco/opencode', qwen: 'https://github.com/QwenLM/qwen-code',
  kimi: 'https://github.com/MoonshotAI/kimi-code', goose: 'https://github.com/aaif-goose/goose',
  aider: 'https://github.com/Aider-AI/aider', continue: 'https://github.com/continuedev/continue',
  vibe: 'https://github.com/mistralai/mistral-vibe', cline: 'https://github.com/cline/cline',
  openhands: 'https://github.com/OpenHands/OpenHands-CLI', crush: 'https://github.com/charmbracelet/crush',
  deepseek_harness: 'https://github.com/deepseek-ai/deepseek-harness',
});
const AUTH_METHODS = Object.freeze({
  codex: ['official_account', 'provider_configuration'],
  claude: ['official_account', 'provider_configuration'],
  gemini: ['official_account', 'provider_configuration'],
  opencode: ['provider_configuration'],
  qwen: ['provider_configuration'],
  deepseek_harness: ['provider_configuration'],
  codebuddy: ['official_account', 'provider_configuration'],
  copilot: ['official_account', 'provider_configuration'],
  cline: ['provider_configuration'],
  crush: ['provider_configuration'],
  iflow: ['official_account', 'provider_configuration'],
  kimi: ['official_account', 'provider_configuration'],
  qoder: ['official_account'],
  codearts: ['provider_configuration'],
  cursor: ['official_account'],
  kiro: ['official_account'],
  goose: ['provider_configuration'],
  aider: ['provider_configuration'],
  continue: ['official_account', 'provider_configuration'],
  vibe: ['official_account', 'provider_configuration'],
  openhands: ['provider_configuration'],
});
const plans = new Map();
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function supportTier(tool, context = {}) {
  if (tool.id === 'openhands') return 'not_compatible';
  if (tool.minRamBytes && (context.memoryBytes ?? os.totalmem()) < tool.minRamBytes) return 'not_compatible';
  return MANUAL.has(tool.id) ? 'manual_guided' : 'installed_recipe';
}

function listTools(context = {}) {
  return Object.values(TOOLS).map(tool => ({
    ...tool, sources: [...tool.sources], verifiedAt: tool.id === 'codearts' ? '2026-11-05' : VERIFIED_AT,
    checkedAt: tool.id === 'codearts' ? '2026-11-05' : VERIFIED_AT,
    installMethod: tool.id === 'codearts' ? 'offline_native' : tool.packageName ? 'npm' : 'guide',
    distribution: tool.packageName ? 'npm' : ['aider', 'vibe', 'openhands'].includes(tool.id) ? 'python' : tool.id === 'continue' ? 'guide' : 'native',
    supportTier: supportTier(tool, context),
    installationPolicy: installationPolicy({...tool,supportTier:supportTier(tool,context)}),
    classification: OSS.has(tool.id) ? 'open_source' : tool.id === 'crush' ? 'source_available' : 'commercial',
    commercial: !OSS.has(tool.id) && tool.id !== 'crush', openSource: OSS.has(tool.id),
    classificationSource: SOURCE_REPOS[tool.id] ?? tool.sources[0],
    authMethods: AUTH_METHODS[tool.id] ?? ['manual_guide'],
    mobileSetup: false,
    authSchema: tool.id === 'codearts' ? {
      method: 'provider_configuration', required: [
        {name: 'CODEARTS_CLI_AK', kind: 'secret'}, {name: 'CODEARTS_CLI_SK', kind: 'secret'},
      ],
    } : tool.id === 'deepseek_harness' ? {
      profile: 'headless', method: 'provider_configuration',
      providerOptions: ['Owner-configured OpenAI-compatible HTTPS endpoint'],
      required: [{name:'model',kind:'model'}, {name:'baseUrl',kind:'https'}, {name:'apiKey',kind:'secret'}],
      optional: [],
    } : null,
    region: CHINA.has(tool.id) ? 'China-oriented official service; verify account and network availability' : 'Provider availability and account eligibility vary by region',
    supportReason: tool.id === 'openhands' ? 'Official docs say the legacy CLI is no longer actively maintained' :
      tool.minRamBytes && (context.memoryBytes ?? os.totalmem()) < tool.minRamBytes ? 'Requires at least 4 GiB RAM' :
      tool.id === 'codearts' ? 'Fixed official native Linux bundle requires a locally verified offline archive and isolated runtime validation; managed login is not available' :
      tool.id === 'deepseek_harness' ? 'Developer preview; Node.js 24.9+ and lifecycle behavior require a verified adapter' :
      MANUAL.has(tool.id) ? 'Official native/Python path needs a separate verified installer adapter' : null,
  }));
}

function environment(context) {
  const platform = context.platform ?? process.platform;
  const arch = context.arch ?? process.arch;
  const nodeVersion = context.nodeVersion ?? process.versions.node;
  if (platform !== 'linux' || !['x64', 'arm64'].includes(arch)) throw fail('UNSUPPORTED_PLATFORM', 'Only Linux x64/arm64 is supported');
  return {platform, arch, nodeVersion};
}

function checkNode(tool, nodeVersion) {
  const actual = String(nodeVersion).replace(/^v/, '').split('.').map(Number);
  const minimum = (tool.minNodeVersion ?? `${tool.minNode}.0.0`).split('.').map(Number);
  if (actual.length < 3 || actual.some(number => !Number.isInteger(number)) ||
      actual[0] < minimum[0] || (actual[0] === minimum[0] && actual[1] < minimum[1]) ||
      (actual[0] === minimum[0] && actual[1] === minimum[1] && actual[2] < minimum[2]))
    throw fail('NODE_VERSION', `Node.js ${tool.minNodeVersion ?? `${tool.minNode}.0.0`}+ is required for ${tool.id}`);
}

function run(command, args, context = {}, options = {}) {
  const spawn = context.spawn ?? childProcess.spawn;
  const timeoutMs = options.timeoutMs ?? context.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw fail('INVALID_TIMEOUT', 'Invalid timeout');
  return new Promise((resolve, reject) => {
    if (context.signal?.aborted) return reject(fail('CANCELLED', 'Operation cancelled'));
    let child;
    try {
      child = spawn(command, args, {shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd: options.cwd ?? '/', env: options.env ?? minimalEnv(context), uid: options.uid, gid: options.gid});
    } catch (error) { return reject(fail('SPAWN_FAILED', error.message)); }
    let stdout = '', stderr = '', settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(value);
    };
    const cancel = () => { child.kill('SIGTERM'); finish(fail('CANCELLED', 'Operation cancelled')); };
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish(fail('TIMEOUT', 'Command timed out')); }, timeoutMs);
    context.signal?.addEventListener('abort', cancel, {once: true});
    const append = (part, target) => {
      const value = target + part.toString('utf8');
      if (value.length > 64_000) { child.kill('SIGTERM'); finish(fail('OUTPUT_LIMIT', 'Command output exceeded limit')); }
      return value;
    };
    child.stdout?.on('data', data => { stdout = append(data, stdout); });
    child.stderr?.on('data', data => { stderr = append(data, stderr); });
    child.on('error', error => finish(fail('SPAWN_FAILED', error.message)));
    child.on('close', code => code === 0 ? finish(null, {stdout, stderr}) : finish(fail('COMMAND_FAILED', `Command exited ${code}`)));
  });
}

function trustedPath(context) {
  const nodeBin = context.trustedNodeBin;
  if (nodeBin !== undefined && (typeof nodeBin !== 'string' || !path.isAbsolute(nodeBin) || nodeBin.includes(':'))) throw fail('INVALID_NODE_BIN', 'trustedNodeBin must be an absolute directory');
  return nodeBin ? `${nodeBin}:/usr/bin:/bin` : '/usr/local/bin:/usr/bin:/bin';
}

function minimalEnv(context, home = '/nonexistent', cache = path.join(os.tmpdir(), 'harmony-cli-npm-cache')) {
  return {
    PATH: trustedPath(context), HOME: home, TMPDIR: os.tmpdir(),
    npm_config_registry: REGISTRY,
    npm_config_userconfig: '/dev/null', npm_config_globalconfig: '/nonexistent/harmony-npm-global.conf',
    npm_config_cache: cache, npm_config_update_notifier: 'false',
    npm_config_audit: 'false', npm_config_fund: 'false',
  };
}

function installerIdentity(context) {
  const uid = context.installerUid;
  const gid = context.installerGid;
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid <= 0) throw fail('ISOLATION_REQUIRED', 'Dedicated non-root installer UID and GID required');
  if (typeof process.getuid === 'function' && process.getuid() !== 0) throw fail('ISOLATION_REQUIRED', 'Installation requires a separate privileged helper that switches to the installer UID');
  return {uid, gid};
}

function metadataIdentity(context) {
  // The web service is already unprivileged. Only the root helper must drop
  // identity before running npm's registry metadata commands.
  return typeof process.getuid === 'function' && process.getuid() === 0
    ? installerIdentity(context) : {};
}

async function metadataCache(context, identity) {
  if (!Number.isInteger(identity.uid)) return path.join(os.tmpdir(), 'harmony-cli-npm-cache');
  const root = await assertRoot(context.installRoot);
  if (!root) throw fail('INVALID_ROOT', 'Root helper needs an initialized install root');
  const cache = path.join(root, '.metadata-cache');
  try { await fs.mkdir(cache, {mode: 0o700}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await fs.lstat(cache);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('UNSAFE_PATH', 'Unsafe metadata cache');
  await fs.chown(cache, identity.uid, identity.gid);
  await fs.chmod(cache, 0o700);
  return cache;
}

async function planInstall({toolId, version} = {}, context = {}) {
  if (typeof toolId !== 'string' || !Object.hasOwn(TOOLS, toolId)) throw fail('UNKNOWN_TOOL', 'Unknown CLI');
  const tool = TOOLS[toolId];
  if (tool.minRamBytes && (context.memoryBytes ?? os.totalmem()) < tool.minRamBytes) throw fail('E_RESOURCE_INSUFFICIENT', 'This CLI requires at least 4 GiB RAM');
  if (supportTier(tool, context) !== 'installed_recipe') throw fail('E_MANUAL_INSTALL_REQUIRED', 'Use the linked official installation guide');
  if (toolId === 'codearts') throw fail('E_OFFLINE_UNAVAILABLE', 'A hash-pinned official CodeArts native bundle is required');
  const env = environment(context);
  checkNode(tool, env.nodeVersion);
  if (version !== undefined && (typeof version !== 'string' || !VERSION.test(version))) throw fail('INVALID_VERSION', 'Expected an exact npm semver version');
  const spec = `${tool.packageName}${version ? `@${version}` : ''}`;
  const identity = metadataIdentity(context);
  const cache = await metadataCache(context, identity);
  const result = await run('npm', ['view', spec, 'version', '--json', `--registry=${REGISTRY}`], context, {env: minimalEnv(context, '/nonexistent', cache), ...identity});
  let resolved;
  try { resolved = JSON.parse(result.stdout.trim()); } catch { throw fail('REGISTRY_RESPONSE', 'Invalid npm registry response'); }
  if (typeof resolved !== 'string' || !VERSION.test(resolved) || (version && resolved !== version)) throw fail('REGISTRY_RESPONSE', 'Registry did not return the requested exact version');
  const integrityResult = await run('npm', ['view', `${tool.packageName}@${resolved}`, 'dist.integrity', '--json', `--registry=${REGISTRY}`], context, {env: minimalEnv(context, '/nonexistent', cache), ...identity});
  let integrity;
  try { integrity = JSON.parse(integrityResult.stdout.trim()); } catch { throw fail('REGISTRY_RESPONSE', 'Invalid npm integrity response'); }
  if (typeof integrity !== 'string' || !INTEGRITY.test(integrity)) throw fail('REGISTRY_RESPONSE', 'Registry did not return SHA-512 integrity');
  const plan = Object.freeze({planId: crypto.randomUUID(), toolId, version: resolved, integrity, packageName: tool.packageName, executable: tool.executable, platform: env.platform, arch: env.arch, verifiedAt: VERIFIED_AT, sources: [...tool.sources], command: ['npm', 'install', '--global', `${tool.packageName}@${resolved}`]});
  plans.set(plan.planId, plan);
  return plan;
}

async function assertRoot(installRoot, create = false) {
  if (typeof installRoot !== 'string' || !path.isAbsolute(installRoot)) throw fail('INVALID_ROOT', 'Absolute installRoot required');
  const root = path.resolve(installRoot);
  if (create) await fs.mkdir(root, {recursive: true, mode: 0o711});
  let stat;
  try { stat = await fs.lstat(root); }
  catch (error) { if (!create && error.code === 'ENOENT') return null; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('INVALID_ROOT', 'Install root must be a directory');
  return root;
}

async function assertDirectoryOrMissing(directory) {
  try {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('UNSAFE_PATH', 'Unsafe install directory');
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function sealSnapshot(directory) {
  // Work only on a new root-owned snapshot under a private (0700) parent.
  // The npm child can still hold descriptors to its staging tree, but it can
  // never mutate this snapshot or the active root-owned version directory.
  const links = [];
  const tally = {entries: 0, bytes: 0};
  async function visit(current) {
    if (++tally.entries > 100_000) throw fail('UNSAFE_PATH', 'Installed dependency tree has too many entries');
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink()) {
      const target = await fs.readlink(current);
      if (path.isAbsolute(target) || !target || target.includes('\\')) throw fail('UNSAFE_PATH', 'Installed dependency link escapes tree');
      links.push(current);
      await fs.lchown(current, 0, 0);
      return;
    }
    if (stat.nlink < 1) throw fail('UNSAFE_PATH', 'Invalid installed dependency link count');
    await fs.chown(current, 0, 0);
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(current)) await visit(path.join(current, name));
      await fs.chmod(current, 0o755);
    } else if (stat.isFile() && stat.nlink === 1) {
      tally.bytes += stat.size;
      if (tally.bytes > 1024 ** 3) throw fail('UNSAFE_PATH', 'Installed dependency tree exceeds size limit');
      await fs.chmod(current, stat.mode & 0o111 ? 0o555 : 0o444);
    } else {
      throw fail('UNSAFE_PATH', 'Unsupported installed dependency file type');
    }
  }
  await visit(directory);
  const realRoot = await fs.realpath(directory);
  for (const link of links) {
    const real = await fs.realpath(link);
    const relative = path.relative(realRoot, real);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      throw fail('UNSAFE_PATH', 'Installed dependency link escapes tree');
  }
}

async function assertInstallerQuiescent(uid) {
  if (process.platform !== 'linux') throw fail('ISOLATION_REQUIRED', 'Linux process accounting required');
  for (const name of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    let status;
    try { status = await fs.readFile(`/proc/${name}/status`, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') continue; throw error; }
    const match = status.match(/^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m);
    if (match && match.slice(1).some(value => Number(value) === uid))
      throw fail('INSTALLER_BUSY', 'Installer subprocess remains active; source cannot be sealed');
  }
}

function installedVersion(output) {
  const match = String(output).match(/(?:^|\s|v)(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)(?:\s|$|\()/);
  return match?.[1] ?? null;
}

async function probeTool({toolId, installRoot} = {}, context = {}) {
  if (typeof toolId !== 'string' || !Object.hasOwn(TOOLS, toolId)) throw fail('UNKNOWN_TOOL', 'Unknown CLI');
  try {
  const root = await assertRoot(installRoot);
  if (root === null) return {toolId, status: 'absent'};
  const toolDir = path.join(root, toolId);
  if (!await assertDirectoryOrMissing(toolDir)) return {toolId, status: 'absent'};
  const current = path.join(toolDir, 'current');
  let target;
  try { target = await fs.readlink(current); } catch (error) {
    if (error.code === 'ENOENT') return {toolId, status: 'absent'};
    return {toolId, status: 'check_failed', code: 'CURRENT_INVALID'};
  }
  if (!/^versions\/[0-9A-Za-z.-]+$/.test(target)) return {toolId, status: 'check_failed', code: 'CURRENT_INVALID'};
  const version = target.slice('versions/'.length);
  if (!VERSION.test(version)) return {toolId, status: 'check_failed', code: 'CURRENT_INVALID'};
  const binary = path.join(toolDir, target, 'bin', TOOLS[toolId].executable);
  if (supportTier(TOOLS[toolId], context) !== 'installed_recipe') {
    const versionDir=path.join(toolDir,'versions',version), binDir=path.join(versionDir,'bin');
    for(const dir of [path.join(toolDir,'versions'),versionDir,binDir]) {
      const st=await fs.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw fail('UNSAFE_PATH','Invalid managed installation');
    }
    const rootReal=await fs.realpath(versionDir), binaryReal=await fs.realpath(binary);
    const rel=path.relative(rootReal,binaryReal), st=await fs.stat(binaryReal);
    if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||!st.isFile()||(st.mode&0o111)===0)
      throw fail('UNSAFE_PATH','Invalid managed executable');
    return {toolId,status:'installed_unverified',version,code:'LOCAL_INSTALL_UNVERIFIED'};
  }
  if (toolId === 'codearts') {
    if (typeof context.verifyNativeProbe !== 'function') return {toolId,status:'check_failed',code:'E_LOCAL_VALIDATION_REQUIRED'};
    try { await context.verifyNativeProbe(toolId,version); return {toolId,status:'installed_not_authorized',version}; }
    catch (error) { return {toolId,status:'check_failed',code:/^[A-Z][A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'PROBE_FAILED'}; }
  }
  const imported = await fs.lstat(path.join(toolDir,target,'.host-cli')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (imported && (!imported.isFile() || imported.uid !== 0 || imported.mode & 0o022 || typeof context.verifyNativeProbe !== 'function'))
    return {toolId,status:'check_failed',code:'E_LOCAL_VALIDATION_REQUIRED'};
  if (imported || toolId === 'claude' && typeof context.verifyNativeProbe === 'function') {
    try { await context.verifyNativeProbe(toolId,version); return {toolId,status:'installed_not_authorized',version}; }
    catch (error) { return {toolId,status:'check_failed',code:/^[A-Z][A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'PROBE_FAILED'}; }
  }
  try {
    const identity = installerIdentity(context);
    const result = await run(binary, ['--version'], context, {timeoutMs: 10_000, cwd: path.join(toolDir, target), env: minimalEnv(context), ...identity});
    if (installedVersion(result.stdout) !== version) return {toolId, status: 'check_failed', code: 'VERSION_MISMATCH'};
    return {toolId, status: 'installed_not_authorized', version};
  } catch (error) { return {toolId, status: 'check_failed', code: /^[A-Z][A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'PROBE_FAILED'}; }
  } catch (error) { return {toolId,status:'check_failed',code:/^[A-Z][A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'PROBE_FAILED'}; }
}

async function installTool(plan, context = {}) {
  if (!plan || !plans.has(plan.planId) || plans.get(plan.planId) !== plan) throw fail('INVALID_PLAN', 'Unknown or altered install plan');
  const tool = TOOLS[plan.toolId];
  const env = environment(context);
  checkNode(tool, env.nodeVersion);
  if (env.arch !== plan.arch || env.platform !== plan.platform) throw fail('PLAN_ENV_CHANGED', 'Install environment changed after planning');
  const identity = installerIdentity(context);
  const root = await assertRoot(context.installRoot, true);
  await fs.chmod(root, 0o755);
  const toolDir = path.join(root, tool.id);
  await assertDirectoryOrMissing(toolDir);
  await fs.mkdir(toolDir, {recursive: true, mode: 0o755});
  await fs.chmod(toolDir, 0o755);
  const versionsDir = path.join(toolDir, 'versions');
  await assertDirectoryOrMissing(versionsDir);
  await fs.mkdir(versionsDir, {recursive: true, mode: 0o755});
  await fs.chmod(versionsDir, 0o755);
  const current = await probeTool({toolId: tool.id, installRoot: root}, context);
  if (current.status === 'installed_not_authorized' && current.version === plan.version) return current;
  const stage = path.join(toolDir, `.staging-${crypto.randomUUID()}`);
  await fs.mkdir(stage, {mode: 0o700});
  const home = path.join(stage, '.home');
  const cache = path.join(stage, '.cache');
  await fs.mkdir(home, {mode: 0o700});
  await fs.mkdir(cache, {mode: 0o700});
  const chown = context.chown ?? fs.chown;
  await chown(stage, identity.uid, identity.gid);
  await chown(home, identity.uid, identity.gid);
  await chown(cache, identity.uid, identity.gid);
  const npmArgs = ['install', '--global', '--prefix', stage, '--no-audit', '--no-fund', '--no-update-notifier', '--include=optional', `--registry=${REGISTRY}`, `${tool.packageName}@${plan.version}`];
  try {
    const commandEnv = minimalEnv(context, home, cache);
    if (tool.id === 'claude') {
      const npmVersion = await run('npm', ['--version'], context, {timeoutMs: 10_000, cwd: stage, env: commandEnv, ...identity});
      if (/^12(?:\.|$)/.test(npmVersion.stdout.trim())) throw fail('NPM_VERSION', 'Claude Code npm install requires the official npm 12 workaround; this adapter does not apply it');
    }
    const integrityResult = await run('npm', ['view', `${tool.packageName}@${plan.version}`, 'dist.integrity', '--json', `--registry=${REGISTRY}`], context, {timeoutMs: 30_000, cwd: stage, env: commandEnv, ...identity});
    let currentIntegrity;
    try { currentIntegrity = JSON.parse(integrityResult.stdout.trim()); } catch { throw fail('REGISTRY_RESPONSE', 'Invalid npm integrity response'); }
    if (currentIntegrity !== plan.integrity) throw fail('INTEGRITY_CHANGED', 'Package integrity changed after planning');
    await run('npm', npmArgs, context, {timeoutMs: context.installTimeoutMs ?? 300_000, cwd: stage, env: commandEnv, ...identity});
    const result = await run(path.join(stage, 'bin', tool.executable), ['--version'], context, {timeoutMs: 10_000, cwd: stage, env: commandEnv, ...identity});
    if (installedVersion(result.stdout) !== plan.version) throw fail('VERSION_MISMATCH', 'Installed CLI version does not match plan');
    const versionDir = path.join(versionsDir, plan.version);
    if (await assertDirectoryOrMissing(versionDir)) throw fail('VERSION_EXISTS', 'Version directory already exists');
    // Take away the installer's path access before inspecting or copying any
    // untrusted tree. A detached npm child with an open directory descriptor
    // is caught by the process check; its staging data stays unactivated.
    await fs.chown(stage, 0, 0);
    await fs.chmod(stage, 0o700);
    await assertInstallerQuiescent(identity.uid);
    const quarantine = path.join(toolDir, `.sealed-${crypto.randomUUID()}`);
    await fs.mkdir(quarantine, {mode: 0o700});
    const snapshot = path.join(quarantine, 'contents');
    await fs.cp(stage, snapshot, {recursive: true, dereference: false, verbatimSymlinks: true,
      force: false, errorOnExist: true,
      filter: source => source === stage || !['.home', '.cache'].includes(path.relative(stage, source).split(path.sep)[0])});
    await sealSnapshot(snapshot);
    await fs.rename(snapshot, versionDir);
    await fs.rmdir(quarantine);
    const next = path.join(toolDir, `.current-${crypto.randomUUID()}`);
    await fs.symlink(`versions/${plan.version}`, next, 'dir');
    try { await fs.rename(next, path.join(toolDir, 'current')); }
    catch (error) { await fs.unlink(next).catch(() => {}); throw error; }
    plans.delete(plan.planId);
    await fs.rm(stage, {recursive: true, force: true}).catch(() => {});
    return {toolId: tool.id, status: 'installed_not_authorized', version: plan.version};
  } catch (error) {
    // Keep unknown partial staging data for diagnosis; it is never activated.
    throw error;
  }
}

// Receipts bind a root-owned, immutable snapshot to the exact offline archive.
async function offlineTreeDigest(directory) {
  const root=await fs.realpath(directory),hash=crypto.createHash('sha256');let count=0,total=0;
  async function visit(current,relative) {
    if(++count>100000)throw fail('UNSAFE_PATH','Offline snapshot exceeds entry limit');
    const st=await fs.lstat(current),mode=st.mode&0o777;
    if(st.uid!==0||(!st.isSymbolicLink()&&(mode&0o022)))throw fail('UNSAFE_PATH','Offline snapshot ownership changed');
    let type,detail='';
    if(st.isSymbolicLink()) {
      type='link';detail=await fs.readlink(current);
      if(!detail||path.isAbsolute(detail)||detail.includes('\\'))throw fail('UNSAFE_PATH','Offline link changed');
      const real=await fs.realpath(current),rel=path.relative(root,real);
      if(rel==='..'||rel.startsWith(`..${path.sep}`)||path.isAbsolute(rel))throw fail('UNSAFE_PATH','Offline link escapes snapshot');
    } else if(st.isDirectory())type='dir';
    else if(st.isFile()&&st.nlink===1) {
      if(mode&0o222)throw fail('UNSAFE_PATH','Offline snapshot is writable');
      total+=st.size;if(total>1024**3)throw fail('UNSAFE_PATH','Offline snapshot exceeds size limit');
      type='file';const content=crypto.createHash('sha256');for await(const chunk of createReadStream(current))content.update(chunk);detail=content.digest('hex');
    } else throw fail('UNSAFE_PATH','Offline snapshot contains unsupported entry');
    hash.update(JSON.stringify([relative,type,mode,detail])+'\n');
    if(type==='dir')for(const name of (await fs.readdir(current)).sort())await visit(path.join(current,name),relative?`${relative}/${name}`:name);
  }
  await visit(directory,'');return hash.digest('hex');
}
async function readOfflineReceipt(file,toolId,version,integrity,versionDir) {
  let st,receipt;
  try {st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0||st.nlink!==1||(st.mode&0o077)||st.size>4096)throw Error();receipt=JSON.parse(await fs.readFile(file,'utf8'));}
  catch {throw fail('VERSION_EXISTS','Existing version lacks a trusted offline receipt');}
  if(!receipt||Object.keys(receipt).sort().join(',')!=='integrity,toolId,treeSha256,version' ||
    receipt.toolId!==toolId||receipt.version!==version||receipt.integrity!==integrity||!/^[a-f0-9]{64}$/.test(receipt.treeSha256||''))
    throw fail('VERSION_EXISTS','Offline receipt does not match this bundle');
  if(await offlineTreeDigest(versionDir)!==receipt.treeSha256)throw fail('VERSION_EXISTS','Existing offline snapshot has changed');
}
// Called only after the root-owned offline archive and lock have been authenticated.
async function installOfflineTool({toolId,version,bundleDir,integrity}={},context={}) {
  const supported=new Set(['codex','claude','gemini','qwen','codebuddy','deepseek_harness']);
  if(!supported.has(toolId)||!VERSION.test(version||'')||!/^sha256-[A-Za-z0-9+/]{43}=$/.test(integrity||'')||typeof bundleDir!=='string'||!path.isAbsolute(bundleDir))throw fail('INVALID_PLAN','Invalid offline tool');
  const tool=TOOLS[toolId], env=environment(context);checkNode(tool,env.nodeVersion);
  if(env.arch!=='x64')throw fail('UNSUPPORTED_PLATFORM','Offline bundle requires Linux x64');
  const identity=installerIdentity(context),root=await assertRoot(context.installRoot,true);
  const pkg=JSON.parse(await fs.readFile(path.join(bundleDir,'package.json'),'utf8'));
  const lock=JSON.parse(await fs.readFile(path.join(bundleDir,'package-lock.json'),'utf8'));
  const deps=pkg?.dependencies,lockDeps=lock?.packages?.['']?.dependencies;
  if(!deps||Object.keys(deps).length!==1||deps[tool.packageName]!==version||
     !lockDeps||Object.keys(lockDeps).length!==1||lockDeps[tool.packageName]!==version||lock.lockfileVersion!==3||
     lock.packages?.['node_modules/'+tool.packageName]?.version!==version)throw fail('INVALID_PLAN','Offline lock mismatch');
  const toolDir=path.join(root,toolId),versionsDir=path.join(toolDir,'versions');
  if(!await assertDirectoryOrMissing(toolDir))await fs.mkdir(toolDir,{mode:0o755});
  if(!await assertDirectoryOrMissing(versionsDir))await fs.mkdir(versionsDir,{mode:0o755});
  const versionDir=path.join(versionsDir,version);
  const receiptFile=path.join(toolDir,`.offline-${version}.json`);
  for(const dir of [root,toolDir,versionsDir]){const st=await fs.lstat(dir);if(st.uid!==0||(st.mode&0o022))throw fail('UNSAFE_PATH','Offline install directory is not root controlled');}
  const existing=await assertDirectoryOrMissing(versionDir);
  let stage;
  if(existing) await readOfflineReceipt(receiptFile,toolId,version,integrity,versionDir);
  else {
  try{await fs.lstat(receiptFile);throw fail('VERSION_EXISTS','Orphan offline receipt requires inspection');}catch(e){if(e.code!=='ENOENT')throw e;}
  stage=path.join(toolDir,`.staging-${crypto.randomUUID()}`);await fs.mkdir(stage,{mode:0o700});
  const home=path.join(stage,'.home'),cache=path.join(stage,'.cache');await fs.mkdir(home,{mode:0o700});
  await fs.cp(path.join(bundleDir,'cache'),cache,{recursive:true,dereference:false,verbatimSymlinks:true});
  await fs.copyFile(path.join(bundleDir,'package.json'),path.join(stage,'package.json'));
  await fs.copyFile(path.join(bundleDir,'package-lock.json'),path.join(stage,'package-lock.json'));
  async function give(current){const stat=await fs.lstat(current);if(stat.isSymbolicLink())throw fail('UNSAFE_PATH','Unexpected offline bundle link');
    await fs.chown(current,identity.uid,identity.gid);if(stat.isDirectory())for(const name of await fs.readdir(current))await give(path.join(current,name));}
  await give(stage);
  await run('npm',['ci','--offline','--ignore-scripts','--no-audit','--no-fund','--no-update-notifier','--include=optional'],context,
    {timeoutMs:context.installTimeoutMs??300000,cwd:stage,env:minimalEnv(context,home,cache),...identity});
  await fs.chown(stage,0,0);await fs.chmod(stage,0o700);await assertInstallerQuiescent(identity.uid);
  await fs.mkdir(path.join(stage,'bin'));await fs.symlink(`../node_modules/.bin/${tool.executable}`,path.join(stage,'bin',tool.executable));
  const quarantine=path.join(toolDir,`.sealed-${crypto.randomUUID()}`);await fs.mkdir(quarantine,{mode:0o700});
  const snapshot=path.join(quarantine,'contents');
  await fs.cp(stage,snapshot,{recursive:true,dereference:false,verbatimSymlinks:true,force:false,errorOnExist:true,
    filter:source=>source===stage||!['.home','.cache'].includes(path.relative(stage,source).split(path.sep)[0])});
  await sealSnapshot(snapshot);
  const receipt={toolId,version,integrity,treeSha256:await offlineTreeDigest(snapshot)};
  const receiptHandle=await fs.open(receiptFile,'wx',0o600);
  try{await receiptHandle.writeFile(JSON.stringify(receipt));await receiptHandle.sync();}finally{await receiptHandle.close();}
  const receiptParent=await fs.open(toolDir,'r');try{await receiptParent.sync();}finally{await receiptParent.close();}
  await fs.rename(snapshot,versionDir);
  const versionParent=await fs.open(versionsDir,'r');try{await versionParent.sync();}finally{await versionParent.close();}
  await fs.rmdir(quarantine);
  }

  if(typeof context.verifyCandidate!=='function')throw fail('E_LOCAL_VALIDATION_REQUIRED','Sandbox validation is required');
  await context.verifyCandidate(toolId,version);
  const current=path.join(toolDir,'current'),next=path.join(toolDir,`.current-${crypto.randomUUID()}`);
  await fs.symlink(`versions/${version}`,next,'dir');try{await fs.rename(next,current);}catch(error){await fs.unlink(next).catch(()=>{});throw error;}
  if(stage)await fs.rm(stage,{recursive:true,force:true}).catch(()=>{});
  return {toolId,status:'installed_not_authorized',version};
}

module.exports = {listTools, planInstall, installTool, probeTool, installOfflineTool};
