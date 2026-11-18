#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inspectPosix, parseWindowsAcl } = require('./security.cjs');

const ROOT = path.resolve(__dirname, '../../../../..');
// Only the original HesperCraft author (GitCode: shansjl) may change the public catalog location.
const DEFAULT_CENTER = 'https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/apps/catalog.json';
const RUNTIME_KEYS = new Set([
  'FACTORY_PAIRING_FILE', 'FACTORY_TASK_DIR', 'PIPELINE_CONFIG_FILE',
  'FACTORY_RUNTIME_DIR', 'FACTORY_ENV_FILE', 'FACTORY_DELIVERY_ENV_FILE',
  'COURIER_UPDATE_MANIFEST', 'COURIER_UPDATE_RECEIPT',
  'HARMONY_SANDBOX_TRANSPORT', 'HARMONY_EXTERNAL_INSTALL_ENABLED',
  'FACTORY_CATALOG_URL', 'FACTORY_CATALOG_SUBMIT_URL',
]);
const PRIVATE_FILES = [
  'local/config/foreman-runtime.env', 'local/config/factory.env',
  'local/config/foreman-ai.env', 'local/config/pipeline.json',
  'local/config/pairing/foreman.json', 'local/config/relay',
];
const PUBLIC_SOURCE_PROFILES = new Set([
  'courier/entry/build-profile.json5',
  'examples/dice/entry/build-profile.json5',
  'examples/signing-demo/entry/build-profile.json5',
  'foreman/templates/personal-tool/build-profile.json5',
  'foreman/templates/personal-tool/entry/build-profile.json5',
  'courier/tests/fixtures/background_lab/entry/build-profile.json5',
]);
const SOURCE_SIGNING_NAME = /^(?:build-profile\.json5|local\.properties)$/i;
const SOURCE_SIGNING_EXTENSION = /\.(?:p12|pfx|key|pem|p7b|p7|jks|keystore|cer|crt|csr|truststore)$/i;

function sourceSigningMetadataPath(file, root) {
  const relative = path.relative(path.join(root, 'src'), path.resolve(file)).replaceAll('\\', '/');
  if (!relative || relative.startsWith('../') || relative === '..' || path.isAbsolute(relative) ||
      PUBLIC_SOURCE_PROFILES.has(relative)) return false;
  const parts = relative.toLowerCase().split('/');
  if (parts.some(part => ['node_modules', 'build', 'dist', '.hvigor', '.idea', 'oh_modules', '.venv', '__pycache__'].includes(part))) return false;
  return parts.includes('material') || SOURCE_SIGNING_NAME.test(parts.at(-1)) || SOURCE_SIGNING_EXTENSION.test(parts.at(-1));
}

function add(checks, code, severity, status, message, next) {
  checks.push({ code, severity, status, message, next });
}

function run(command, args) {
  const windowsNpm = process.platform === 'win32' && command === 'npm';
  if (windowsNpm) { command = 'cmd.exe'; args = ['/d', '/s', '/c', 'npm --version']; }
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return result.error || result.status !== 0 ? null : (result.stdout || '').trim();
}

function parseEnv(file) {
  const values = new Map();
  for (const raw of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match || values.has(match[1])) throw new Error('format');
    values.set(match[1], match[2].trim());
  }
  return values;
}

function safeLocalPath(value, root = ROOT) {
  if (!/^local[\\/][A-Za-z0-9._\\/-]+$/.test(value)) return null;
  const segments = value.split(/[\\/]/);
  if (segments.some(part => !part || part === '.' || part === '..')) return null;
  const absolute = path.resolve(root, value);
  const relative = path.relative(path.join(root, 'local'), absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  let cursor = path.join(root, 'local');
  for (const segment of relative.split(path.sep)) {
    cursor = path.join(cursor, segment);
    try { if (fs.lstatSync(cursor).isSymbolicLink()) return null; }
    catch (error) { if (error.code !== 'ENOENT') return null; }
  }
  return absolute;
}

function windowsAclMany(files) {
  if (!files.length) return [];
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$results = @()
try {
  Import-Module Microsoft.PowerShell.Security -ErrorAction SilentlyContinue
  if (-not (Get-Command Get-Acl -ErrorAction SilentlyContinue)) { throw 'acl_api' }
  $broad = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')
  $targets = @([Console]::In.ReadToEnd() | ConvertFrom-Json)
  for ($index = 0; $index -lt $targets.Count; $index++) {
    $stage = 'target'
    try {
      $target = [string]$targets[$index]
      $reparse = $false
      $cursor = [IO.Path]::GetFullPath($target)
      while ($cursor) {
        $item = Get-Item -LiteralPath $cursor -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $reparse = $true }
        $parent = [IO.Directory]::GetParent($cursor)
        if ($null -eq $parent) { break }
        $cursor = $parent.FullName
      }
      $broadRead = $false
      $broadWrite = $false
      $stage = 'acl'
      $acl = Get-Acl -LiteralPath $target
      $stage = 'rules'
      $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
      $stage = 'rights'
      foreach ($rule in $rules) {
        if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or $broad -notcontains $rule.IdentityReference.Value) { continue }
        $rights = [System.Security.AccessControl.FileSystemRights]$rule.FileSystemRights
        if (($rights -band [System.Security.AccessControl.FileSystemRights]::ReadData) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::ListDirectory) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::ReadExtendedAttributes) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::ExecuteFile) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::Traverse) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::ReadAttributes) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::ReadPermissions) -ne 0 -or
            (([int64]$rights -band 0xB0000000L) -ne 0)) { $broadRead = $true }
        if (($rights -band [System.Security.AccessControl.FileSystemRights]::WriteData) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::AppendData) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::WriteAttributes) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::Delete) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::ChangePermissions) -ne 0 -or
            ($rights -band [System.Security.AccessControl.FileSystemRights]::TakeOwnership) -ne 0 -or
            (([int64]$rights -band 0x50000000L) -ne 0)) { $broadWrite = $true }
      }
      $results += [pscustomobject]@{ available = $true; broadRead = $broadRead; broadWrite = $broadWrite; reparse = $reparse }
    } catch {
      $results += [pscustomobject]@{ available = $false; broadRead = $false; broadWrite = $false; reparse = $false; stage = $stage }
    }
  }
} catch { $results = @(); foreach ($unused in $targets) { $results += [pscustomobject]@{ available = $false; broadRead = $false; broadWrite = $false; reparse = $false; stage = 'module' } } }
ConvertTo-Json -Compress -InputObject @($results)
`;
  let last = files.map(() => ({ status: 'unknown' }));
  for (const command of ['pwsh.exe', 'powershell.exe']) {
    const result = spawnSync(command, ['-NoProfile', '-NonInteractive', '-Command', script], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 20000, input: JSON.stringify(files),
    });
    if (result.error || result.status !== 0) continue;
    try {
      const rows = JSON.parse(result.stdout);
      const values = Array.isArray(rows) ? rows : [rows];
      if (values.length !== files.length) continue;
      const parsed = values.map(value => parseWindowsAcl(JSON.stringify(value)));
      if (parsed.every(value => value.status === 'checked')) return parsed;
      last = parsed;
    } catch { /* try the other installed PowerShell host */ }
  }
  return last;
}

function windowsAcl(file) { return windowsAclMany([file])[0] || { status: 'unknown' }; }

function auditPrivatePath(file, { root = ROOT, sourceMetadata = false, platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : undefined, windowsAclCheck = windowsAcl, lstat = fs.lstatSync } = {}) {
  try {
    const boundaryRoot = path.join(root, sourceMetadata ? 'src' : 'local');
    if (sourceMetadata && !sourceSigningMetadataPath(file, root)) return 'unknown';
    const relative = path.relative(boundaryRoot, path.resolve(file));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return 'unknown';
    const absolute = path.resolve(file);
    const components = path.relative(path.parse(absolute).root, absolute).split(path.sep).filter(Boolean);
    let cursor = path.parse(absolute).root;
    let boundarySeen = false;
    const posixResults = [];
    for (const component of components) {
      cursor = path.join(cursor, component);
      let stat;
      try { stat = lstat(cursor); }
      catch (error) { return error.code === 'ENOENT' ? 'missing' : 'unknown'; }
      if (stat.isSymbolicLink()) return 'reparse';
      if (path.resolve(cursor).toLowerCase() === path.resolve(boundaryRoot).toLowerCase()) boundarySeen = true;
      if (platform !== 'win32' && boundarySeen) {
        const kind = stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other';
        if (kind === 'other') return 'unknown';
        const result = inspectPosix(stat, uid, kind);
        if (path.resolve(cursor).toLowerCase() !== path.resolve(file).toLowerCase()) result.broadRead = false;
        posixResults.push(result);
      }
    }
    const last = lstat(file);
    if (last.isFile() && last.nlink > 1) return 'hardlink';
    if (platform === 'win32') {
      const acl = windowsAclCheck(file);
      if (acl.status !== 'checked') return 'unknown';
      if (acl.reparse) return 'reparse';
      if (last.isFile() && last.nlink > 1) return 'hardlink';
      return acl.broadRead || acl.broadWrite ? 'broad' : 'private';
    }
    if (!posixResults.length || posixResults.some(item => item.status !== 'checked')) return 'unknown';
    if (posixResults.some(item => !item.owned)) return 'owner';
    if (posixResults.some(item => item.hardLinked)) return 'hardlink';
    return posixResults.some(item => item.broadRead || item.broadWrite) ? 'broad' : 'private';
  } catch { return 'unknown'; }
}

function collectPrivatePaths(directory, { maxEntries = 4000 } = {}) {
  const found = [];
  let reparseCount = 0;
  let truncated = false;
  function walk(current, depth) {
    if (found.length >= maxEntries) { truncated = true; return; }
    if (depth > 12) { truncated = true; return; }
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); }
    catch (error) { if (error.code !== 'ENOENT') found.push(current); return; }
    for (const entry of entries) {
      if (found.length >= maxEntries) { truncated = true; return; }
      const file = path.join(current, entry.name);
      let stat;
      try { stat = fs.lstatSync(file); } catch { found.push(file); continue; }
      if (stat.isSymbolicLink()) { reparseCount++; found.push(file); continue; }
      if (stat.isDirectory()) { found.push(file); walk(file, depth + 1); }
      else if (stat.isFile()) found.push(file);
    }
  }
  try { if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) return { paths: [directory], reparseCount: 1, truncated: false }; }
  catch (error) { return { paths: [], reparseCount: 0, truncated: error.code !== 'ENOENT' }; }
  walk(directory, 0);
  return { paths: found, reparseCount, truncated };
}

function collectSigningMetadataPaths(directory, { maxEntries = 4000 } = {}) {
  const found = [];
  let truncated = false;
  const generated = new Set(['node_modules', 'build', 'dist', '.hvigor', '.idea', 'oh_modules', '.venv', '__pycache__']);
  function walk(current, depth) {
    if (found.length >= maxEntries || depth > 20) { truncated = true; return; }
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); }
    catch (error) { if (error.code !== 'ENOENT') truncated = true; return; }
    for (const entry of entries) {
      if (found.length >= maxEntries) { truncated = true; return; }
      if (generated.has(entry.name.toLowerCase())) continue;
      const file = path.join(current, entry.name);
      let stat;
      try { stat = fs.lstatSync(file); } catch { truncated = true; continue; }
      const candidate = sourceSigningMetadataPath(file, path.dirname(directory));
      if (stat.isSymbolicLink()) { if (candidate) found.push(file); continue; }
      if (stat.isDirectory()) {
        if (candidate) found.push(file);
        walk(file, depth + 1);
      } else if (stat.isFile() && candidate) found.push(file);
    }
  }
  walk(directory, 0);
  return { paths: found, truncated };
}

function ownNodePathCheck(values, { root = ROOT, audit = file => auditPrivatePath(file, { root }) } = {}) {
  const required = ['FACTORY_PAIRING_FILE', 'FACTORY_TASK_DIR', 'PIPELINE_CONFIG_FILE', 'FACTORY_RUNTIME_DIR', 'FACTORY_ENV_FILE', 'FACTORY_DELIVERY_ENV_FILE'];
  let missing = 0;
  let unsafe = 0;
  const externalInstall = values?.get('HARMONY_EXTERNAL_INSTALL_ENABLED');
  const invalid = (values?.get('HARMONY_SANDBOX_TRANSPORT') !== 'ssh' ||
    (externalInstall !== undefined && !['0', '1'].includes(externalInstall))) ? 1 : 0;
  for (const key of required) {
    const value = values?.get(key);
    const absolute = value && safeLocalPath(value, root);
    if (!absolute) { missing++; continue; }
    const status = audit(absolute);
    if (status === 'missing') missing++;
    else if (status !== 'private') unsafe++;
  }
  return { status: unsafe ? 'review' : missing ? 'missing' : invalid ? 'invalid' : 'ready', missing, unsafe, invalid };
}

function nodeVersion() {
  const match = /^v?(\d+)\./.exec(process.version);
  return match ? Number(match[1]) : 0;
}

function pythonInfo() {
  const candidates = process.platform === 'win32' ? [['py', ['-3', '--version']], ['python', ['--version']]] : [['python3', ['--version']], ['python', ['--version']]];
  for (const [command, args] of candidates) {
    const output = run(command, args);
    const match = output && /Python\s+(\d+)\.(\d+)/.exec(output);
    if (match) return { command, major: Number(match[1]), minor: Number(match[2]) };
  }
  return null;
}

function dependenciesInstalled() {
  const missing = [];
  const modules = ['relay', 'foreman', 'catalog'];
  for (const name of modules) {
    const file = path.join(ROOT, 'src', name, 'package.json');
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { missing.push(`${name}:package`); continue; }
    const deps = { ...pkg.dependencies, ...pkg.optionalDependencies };
    for (const dependency of Object.keys(deps)) {
      const candidates = [
        path.join(ROOT, 'src', 'node_modules', dependency),
        path.join(ROOT, 'src', name, 'node_modules', dependency),
      ];
      if (!candidates.some(candidate => fs.existsSync(candidate))) missing.push(`${name}:${dependency}`);
    }
  }
  return missing;
}

function profileFiles(profile) {
  if (!['local', 'own-node'].includes(profile)) throw new Error('E_ONBOARDING_PROFILE');
  const transport = profile === 'own-node' ? 'ssh' : 'local';
  const dir = `local/onboarding/${profile}`;
  const files = {
    'README.md': `# ${profile === 'local' ? 'Local' : 'Own node'} setup placeholders\n\nThis generated bundle contains no credentials and does not make services runnable by itself. Review docs/development.md before copying files. It does not create or replace pairing, TLS, AI, SSH, or signing identities.\n\n1. Copy foreman-runtime.env to local/config/foreman-runtime.env only if that target does not already exist.\n2. Copy foreman-ai.env to local/config/foreman-ai.env and replace the echo provider only when you have configured a private provider.\n3. Keep delivery.env empty until you set up a private Delivery environment.\n4. Review pipeline.json.example, assign a project identity locally, and copy it to local/config/pipeline.json only when you are ready to build.\n5. Keep local/config/pairing/foreman.json device-specific; initialize it only through the authorized pairing flow.\n${profile === 'own-node' ? '6. Fill relay.env.example with paths to existing TLS material and state. Relay requires TLS certificate, key, and pairing state before it can start; this bundle does not generate or install them.\n' : ''}\nAll edits and copying are manual. The generated files are templates, not validated service configuration.\n`,
    'foreman-runtime.env': [
      '# Path-only runtime template. No credentials are included.',
      'FACTORY_PAIRING_FILE=local/config/pairing/foreman.json',
      'FACTORY_TASK_DIR=local/jobs',
      'PIPELINE_CONFIG_FILE=local/config/pipeline.json',
      'FACTORY_RUNTIME_DIR=local/runtime/foreman',
      'FACTORY_ENV_FILE=local/config/foreman-ai.env',
      'FACTORY_DELIVERY_ENV_FILE=local/config/factory.env',
      'HARMONY_SANDBOX_TRANSPORT=' + transport,
      'HARMONY_EXTERNAL_INSTALL_ENABLED=0',
      ...(profile === 'own-node' ? [`FACTORY_CATALOG_URL=${DEFAULT_CENTER}`] : []),
      '',
    ].join('\n'),
    'foreman-ai.env': '# Safe mock provider only; this does not call an AI service.\nAI_PROVIDER=echo\n',
    'delivery.env': '# Intentionally empty: configure only for your own authorized node.\n# Never place signing credentials here.\n',
    'pipeline.json.example': JSON.stringify({
      version: 1,
      workspaceRoot: 'local/workspaces/tasks',
      versionLedger: 'local/state/pipeline-versions.json',
      defaultAppId: '',
      devEcoHome: 'C:/Program Files/Huawei/DevEco Studio',
      pythonExecutable: 'py',
      deviceTransport: 'ssh',
      hdcTarget: '127.0.0.1:7101',
      identities: {},
    }, null, 2) + '\n',
  };
  if (profile === 'own-node') files['relay.env.example'] = [
    '# Template only; Relay will fail closed until real TLS and pairing state exist.',
    'TLS_CERT_FILE=local/config/relay/server-cert.pem',
    'TLS_KEY_FILE=local/config/relay/server-key.pem',
    'RELAY_STATE_FILE=local/config/relay/relay-state.json',
    'REG_HOST=0.0.0.0',
    'REG_PORT=9100',
    'PROXY_PORT=7101',
    '',
  ].join('\n');
  return { dir, files };
}

function createExample(profile, target, root = ROOT) {
  const output = path.resolve(root, target);
  const localRoot = path.join(root, 'local');
  const relative = path.relative(localRoot, output);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('E_ONBOARDING_TARGET');
  if (fs.existsSync(output)) throw new Error('E_ONBOARDING_EXISTS');
  try { if (fs.lstatSync(localRoot).isSymbolicLink()) throw new Error('E_ONBOARDING_TARGET'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; throw new Error('E_ONBOARDING_TARGET'); }
  let cursor = localRoot;
  for (const segment of relative.split(path.sep).slice(0, -1)) {
    cursor = path.join(cursor, segment);
    try { if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('E_ONBOARDING_TARGET'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const bundle = profileFiles(profile);
  const parent = path.dirname(output);
  if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  let created = false;
  try {
    fs.mkdirSync(output, { recursive: false, mode: 0o700 });
    created = true;
    for (const [name, content] of Object.entries(bundle.files)) {
      fs.writeFileSync(path.join(output, name), content, { flag: 'wx', mode: 0o600 });
    }
  } catch (error) {
    if (created) { try { fs.rmSync(output, { recursive: true, force: true }); } catch { /* keep original safe error */ } }
    throw error;
  }
  return { path: path.relative(root, output).replaceAll('\\', '/'), profile, files: Object.keys(bundle.files) };
}

function doctor(profile = 'local') {
  const checks = [];
  add(checks, 'E_ONBOARDING_NODE_VERSION', nodeVersion() >= 24 ? 'info' : 'blocker', nodeVersion() >= 24 ? 'pass' : 'fail',
    `Node.js ${process.version}; this workspace requires Node.js 24 or newer.`, 'Install/select Node.js 24, then reopen PowerShell.');
  add(checks, 'E_ONBOARDING_NPM', run('npm', ['--version']) ? 'info' : 'blocker', run('npm', ['--version']) ? 'pass' : 'fail',
    'npm command availability checked.', 'Install the npm version bundled with Node.js 24.');

  const py = pythonInfo();
  const pyOk = Boolean(py && (py.major > 3 || (py.major === 3 && py.minor >= 10)));
  add(checks, 'E_ONBOARDING_PYTHON', pyOk ? 'info' : 'blocker', pyOk ? 'pass' : 'fail',
    py ? `Python ${py.major}.${py.minor}; Delivery requires Python 3.10 or newer.` : 'Python 3 was not found.',
    'Install Python 3.10 or newer; create a project-local virtual environment only when using Delivery.');

  const missing = dependenciesInstalled();
  add(checks, 'E_ONBOARDING_NODE_DEPS', missing.length ? 'warning' : 'info', missing.length ? 'missing' : 'pass',
    missing.length ? `Some Node dependencies are not installed (${missing.length} missing; names omitted).` : 'Declared Node dependencies are present.',
    missing.length ? 'When ready to run local checks, use npm --prefix src install; doctor itself never installs packages.' : 'Run npm --prefix src test and npm --prefix src run check when ready.');

  const pythonModules = py ? run(py.command, [...(py.command === 'py' ? ['-3'] : []), '-c',
    'import importlib.util,sys; print(" ".join(x for x in ("paramiko","json5","cryptography") if importlib.util.find_spec(x)))']) : null;
  const availablePy = String(pythonModules || '').split(/\s+/);
  const missingPy = py ? ['paramiko', 'json5'].filter(name => !availablePy.includes(name)) : [];
  add(checks, 'E_ONBOARDING_DELIVERY_DEPS', missingPy.length ? 'warning' : 'info',
    !py ? 'deferred' : missingPy.length ? 'missing' : 'pass',
    !py ? 'Delivery dependency check deferred because Python is unavailable.' : missingPy.length ? 'Delivery Python dependencies are not all available in the selected interpreter.' : 'Delivery Python dependencies are available in the selected interpreter.',
    missingPy.length ? 'Use a private virtual environment and install the requirements from src/public/delivery/pyproject.toml; Relay TLS pairing tests additionally use src/public/relay/scripts/requirements.txt.' : 'DevEco is not required for Node tests or the Catalog web directory.');
  const missingCrypto = py && !availablePy.includes('cryptography');
  add(checks, 'E_ONBOARDING_RELAY_TEST_DEPS', 'optional', !py ? 'deferred' : missingCrypto ? 'missing' : 'available',
    !py ? 'Relay TLS pairing test dependency check deferred because Python is unavailable.' : missingCrypto ? 'The optional cryptography dependency for Relay TLS pairing tests is not available.' : 'The optional cryptography dependency for Relay TLS pairing tests is available.',
    missingCrypto ? 'Install src/public/relay/scripts/requirements.txt only when running TLS pairing tests.' : 'This dependency is not needed for the regular Node workspace checks.');

  const runtime = path.join(ROOT, 'local/config/foreman-runtime.env');
  const runtimeSafety = auditPrivatePath(runtime);
  let runtimeValues = null;
  let runtimeStructureValid = false;
  if (runtimeSafety === 'missing') {
    add(checks, 'E_ONBOARDING_RUNTIME_CONFIG', 'warning', 'missing', 'Private Foreman runtime configuration is not present.',
      'Generate a no-credential bundle with --profile local or --profile own-node; review docs/development.md before manually copying any file.');
  } else if (runtimeSafety !== 'private') {
    add(checks, 'E_ONBOARDING_RUNTIME_CONFIG', 'warning', 'review', 'Runtime configuration metadata failed the private-file safety check; contents were not read.',
      'Review broad ACL/mode grants, owner where supported, reparse ancestors, and hard links. The doctor did not read or change this file.');
  } else {
    try {
      const values = parseEnv(runtime);
      runtimeValues = values;
      const unknown = [...values.keys()].some(key => !RUNTIME_KEYS.has(key));
      const paths = [...values].filter(([key]) => !key.startsWith('FACTORY_CATALOG_') && key !== 'HARMONY_SANDBOX_TRANSPORT' && key !== 'HARMONY_EXTERNAL_INSTALL_ENABLED');
      const unsafe = paths.some(([, value]) => !safeLocalPath(value));
      const urls = [...values].filter(([key]) => key.startsWith('FACTORY_CATALOG_'));
      const externalInstall = values.get('HARMONY_EXTERNAL_INSTALL_ENABLED');
      const badExternalInstall = externalInstall !== undefined && !['0', '1'].includes(externalInstall);
      const catalogApi = require(path.join(ROOT, 'src/public/catalog/src/index.js'));
      const badUrl = urls.some(([, value]) => { try { catalogApi.httpsUrl(value); return false; } catch { return true; } });
      runtimeStructureValid = !unknown && !unsafe && !badUrl && !badExternalInstall;
      add(checks, 'E_ONBOARDING_RUNTIME_CONFIG', unknown || unsafe || badUrl || badExternalInstall ? 'warning' : 'info', unknown || unsafe || badUrl || badExternalInstall ? 'invalid' : 'pass',
        unknown || unsafe || badUrl || badExternalInstall ? 'Runtime configuration has unsupported keys or paths/URLs/switches that failed safe structural checks; values are withheld.' : 'Runtime configuration keys, local path boundaries, HTTPS URL shape, and optional switch values passed; values are withheld.',
        'Review src/public/foreman/config/foreman-runtime.example.env and run the configured launcher with -ValidateOnly only when you intend to validate its module state.');
    } catch {
      add(checks, 'E_ONBOARDING_RUNTIME_CONFIG', 'warning', 'invalid', 'Runtime configuration format could not be checked; its contents are withheld.',
        'Compare its key names and format with src/public/foreman/config/foreman-runtime.example.env; do not paste the file into diagnostics.');
    }
  }

  const collected = ['local/config', 'local/signing', 'local/jobs', 'local/runtime'].map(item => collectPrivatePaths(path.join(ROOT, item)));
  const signedMetadata = collectSigningMetadataPaths(path.join(ROOT, 'src'));
  const sourceKeys = new Set(signedMetadata.paths.map(file => path.resolve(file).toLowerCase()));
  const paths = new Set([...PRIVATE_FILES.map(item => path.join(ROOT, item)), ...collected.flatMap(item => item.paths), ...signedMetadata.paths]);
  const pathList = [...paths];
  const aclResults = process.platform === 'win32' ? windowsAclMany(pathList) : [];
  const aclByPath = new Map(pathList.map((file, index) => [path.resolve(file).toLowerCase(), aclResults[index] || { status: 'unknown' }]));
  const auditCache = new Map();
  const audit = pathList.map(file => {
    const key = path.resolve(file).toLowerCase();
    if (!auditCache.has(key)) auditCache.set(key, auditPrivatePath(file, {
      sourceMetadata: sourceKeys.has(key),
      windowsAclCheck: target => aclByPath.get(path.resolve(target).toLowerCase()) || { status: 'unknown' },
    }));
    return [file, auditCache.get(key)];
  }).filter(([, status]) => status !== 'missing');
  if (profile === 'own-node') {
    const readiness = runtimeSafety === 'private' && runtimeStructureValid && runtimeValues ? ownNodePathCheck(runtimeValues, {
      audit: file => auditCache.get(path.resolve(file).toLowerCase()) || auditPrivatePath(file),
    }) : { status: runtimeSafety === 'missing' ? 'missing' : 'review', missing: 1, unsafe: runtimeSafety === 'missing' ? 0 : 1 };
    const readinessNext = readiness.status === 'ready'
      ? 'Before starting services, follow docs/development.md and validate each provider, node, and authorized device separately.'
      : readiness.unsafe > 0
        ? 'Review the existing required paths and their ACL metadata. On Windows, preview the exact local path with src/public/devtools/scripts/onboarding/harden-private.ps1 -Paths <local/path>; apply only after reviewing service-account access. Existing credentials do not need reinitialization.'
        : readiness.missing > 0
          ? 'Check which required local path is absent before creating a replacement. Use the own-node example only for a genuinely new setup; pairing must use the authorized device flow.'
          : 'Correct the own-node transport or optional external-install switch in the existing runtime configuration; do not recreate credentials.';
    add(checks, 'E_ONBOARDING_OWN_NODE_PATHS', readiness.status === 'ready' ? 'info' : 'warning', readiness.status,
      readiness.status === 'ready' ? 'Required pairing, pipeline, Foreman, AI, Delivery, task and runtime paths exist and passed metadata checks. Contents, provider authorization, TLS validity, SSH access, and network reachability were not checked.' : `Own-node prerequisites need attention (${readiness.missing} required paths missing, ${readiness.unsafe} metadata checks failed, ${readiness.invalid || 0} profile settings invalid). No secret or signing content was read.`,
      readinessNext);
  }
  const counts = Object.groupBy ? Object.groupBy(audit, row => row[1]) : audit.reduce((out, row) => ((out[row[1]] ||= []).push(row), out), {});
  const broadCount = (counts.broad || []).length;
  const sourceBroadCount = audit.filter(([file, result]) => result === 'broad' && sourceKeys.has(path.resolve(file).toLowerCase())).length;
  const localBroadCount = broadCount - sourceBroadCount;
  const reparseCount = (counts.reparse || []).length;
  const hardlinkCount = (counts.hardlink || []).length;
  const ownerCount = (counts.owner || []).length;
  const unsafeCount = reparseCount + hardlinkCount + ownerCount;
  const unknownCount = (counts.unknown || []).length + collected.filter(item => item.truncated).length + (signedMetadata.truncated ? 1 : 0);
  const aclReview = broadCount + unsafeCount + unknownCount > 0;
  const status = unsafeCount ? 'review' : unknownCount ? 'unknown' : broadCount ? 'broad' : 'pass';
  const privateNext = [];
  if (localBroadCount) privateNext.push('For local paths on Windows, preview the exact path with src/public/devtools/scripts/onboarding/harden-private.ps1 -Paths <exact-local-path>; apply only after reviewing service-account access. On POSIX, inspect owner/mode and adjust only the exact path.');
  if (sourceBroadCount) privateNext.push('Review actual signing inputs or private build profiles under src. Move them to local/ where the SDK permits; for SDK-required source files, restrict the exact file or supported material/profile scope after reviewing build access. Do not treat signing implementation code or known public templates as private.');
  if (reparseCount || hardlinkCount || unknownCount) privateNext.push('Inspect reparse, hard-link, or unavailable metadata separately; no link target is followed or changed.');
  if (aclReview) privateNext.push('The doctor changes no permissions or ownership.');
  add(checks, 'E_ONBOARDING_PRIVATE_CONFIG', aclReview ? 'warning' : 'info', status,
    `Private configuration and signing metadata checked (${audit.length} paths); signing file contents and identities are not read/reported.${broadCount ? ` Broad read/write access affects ${broadCount} paths (${sourceBroadCount} source signing metadata, ${localBroadCount} local).` : ''}${unsafeCount ? process.platform === 'win32' ? ` Reparse ancestors affect ${reparseCount} paths and hard links affect ${hardlinkCount} paths.` : ` Reparse ancestors affect ${reparseCount} paths, hard links affect ${hardlinkCount} paths, and owner mismatch affects ${ownerCount} paths.` : ''}${unknownCount ? ' Some metadata checks were unavailable or reached the scan limit.' : ''}`,
    aclReview ? privateNext.join(' ') : 'Keep credentials and signing material under local/ with account-restricted permissions.');

  const centerFile = path.join(ROOT, 'src/public/catalog/data/center.json');
  try {
    const center = JSON.parse(fs.readFileSync(centerFile, 'utf8'));
    const catalogApi = require(path.join(ROOT, 'src/public/catalog/src/index.js'));
    const valid = center.version === 1 && Array.isArray(center.entries) && catalogApi.checkedCenter(center).length === center.entries.length;
    add(checks, 'E_ONBOARDING_CATALOG_SCHEMA', valid ? 'info' : 'blocker', valid ? 'pass' : 'fail',
      valid ? 'Local Catalog seed matches the supported top-level schema (integer version and entries array).' : 'Local Catalog seed schema is invalid.',
      'Check the Catalog module schema and repair the local seed before using it.');
  } catch {
    add(checks, 'E_ONBOARDING_CATALOG_SCHEMA', 'blocker', 'fail', 'Local Catalog seed is missing or unreadable.', 'Restore the tracked src/public/catalog/data/center.json file.');
  }
  add(checks, 'E_ONBOARDING_CENTER_URL', 'info', 'pass',
    `Project public center endpoint is configured as HTTPS (${new URL(DEFAULT_CENTER).host}); network reachability was not tested.`,
    'Use docs/development.md to choose local-only or the project public center; doctor is offline.');

  const devEco = Boolean(process.env.DEVECO_HOME || process.env.DEVECO_PATH);
  add(checks, 'E_ONBOARDING_DEVECO', 'optional', devEco ? 'configured' : 'not-needed',
    devEco ? 'A DevEco path variable is present; its value is withheld.' : 'DevEco Studio/CLI is not required for basic workspace checks or browsing the public Catalog.',
    'Install and configure DevEco only when building/signing HarmonyOS applications. Keep signing inputs private.');
  add(checks, 'E_ONBOARDING_HDC', 'optional', run('hdc', ['version']) ? 'available' : 'not-needed',
    'HDC availability checked; no device was queried.', 'For phone pairing, install the supported HDC tool and authorize a separate USB/device-debugging session first.');
  return { schemaVersion: 1, profile, readOnly: true, network: 'not-used', checks };
}

function main(args, root = ROOT) {
  try {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    process.stdout.write('Usage: node src/public/devtools/scripts/onboarding/doctor.cjs [--profile local|own-node] [--json] [--write-example local/onboarding/<new-directory>]\nRead-only unless --write-example is supplied.\n');
    return;
  }
  let profile = 'local';
  let target = null;
  let json = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--profile' && ['local', 'own-node'].includes(args[index + 1])) { profile = args[++index]; continue; }
    if (args[index] === '--write-example' && args[index + 1]) { target = args[++index]; continue; }
    if (args[index] === '--json') { json = true; continue; }
    throw new Error('E_ONBOARDING_USAGE');
  }
  if (target) {
    const created = createExample(profile, target, root);
    const summary = { profile: created.profile, files: created.files };
    process.stdout.write(JSON.stringify({ code: 'I_ONBOARDING_EXAMPLE_CREATED', status: 'created', ...summary, credentialsIncluded: false }) + '\n');
  } else {
    if (!['local', 'own-node'].includes(profile)) throw new Error('E_ONBOARDING_PROFILE');
    const result = doctor(profile);
    process.stdout.write(JSON.stringify(result, null, json ? 0 : 2) + '\n');
    if (result.checks.some(item => item.severity === 'blocker' && item.status === 'fail')) process.exitCode = 1;
  }
  } catch (error) {
    const code = /^E_ONBOARDING_/.test(error.message) ? error.message : 'E_ONBOARDING_DOCTOR';
    process.stderr.write(JSON.stringify({ code, status: 'error', next: 'Use node src/public/devtools/scripts/onboarding/doctor.cjs [--json] or --profile local|own-node --write-example local/onboarding/<new-directory>.' }) + '\n');
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { auditPrivatePath, collectSigningMetadataPaths, createExample, doctor, main, ownNodePathCheck, profileFiles, windowsAcl, windowsAclMany };
