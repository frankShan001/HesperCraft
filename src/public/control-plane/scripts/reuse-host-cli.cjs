'use strict';

// Local administrator entry point. No HTTP endpoint takes a host path or an archive.
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {pipeline} = require('node:stream/promises');
const {Transform} = require('node:stream');
const {listTools} = require('../src/tools/index.cjs');
const helper = require('./node-helper.cjs');
const maxBytes = 1024 ** 3;

// The operator supplies one login document on stdin. No search of host home directories.
const loginFiles = {
  codebuddy: {native:'.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info',
    auth:'.codebuddy/auth.json', credentials:'.codebuddy/credentials.json',
    'config-auth':'.config/codebuddy/auth.json','config-credentials':'.config/codebuddy/credentials.json'},
  gemini:{oauth:'.gemini/oauth_creds.json'}, qwen:{oauth:'.qwen/oauth_creds.json'},
  codex:{auth:'.codex/auth.json'}, codearts:{env:'secrets/provider-codearts'},
};

function saveLogin(relative, bytes) {
  const flags = fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
  const parts = relative.split('/'), name = parts.pop();
  let fd = fs.openSync('.', flags);
  try {
    for (const part of parts) {
      const at = '/proc/self/fd/' + fd + '/' + part;
      try { fs.mkdirSync(at,{mode:0o700}); } catch (err) { if (err.code !== 'EEXIST') throw err; }
      const child = fs.openSync(at,flags);
      fs.closeSync(fd); fd = child;
      const st = fs.fstatSync(fd);
      if (st.uid !== process.getuid() || (st.mode & 0o022)) throw Error('工作室登录目录权限异常。');
    }
    const dir = '/proc/self/fd/' + fd;
    const temp = dir + '/.login-' + require('node:crypto').randomUUID();
    try {
      fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});
      try { fs.linkSync(temp,dir+'/'+name); }
      catch (err) { if (err.code !== 'EEXIST') throw err; return false; }
      return true;
    } finally { fs.rmSync(temp,{force:true}); }
  } finally { fs.closeSync(fd); }
}

async function attachLogin(c,id,format) {
  const formats = Object.hasOwn(loginFiles,id) && loginFiles[id];
  if (!formats || !Object.hasOwn(formats,format)) throw Error('该工具或登录格式尚未适配。');
  const isCodeArts = id === 'codearts';
  const home = isCodeArts ? c.stateDir : helper.runtimeHome(c,id);
  const st = fs.lstatSync(home), uid = isCodeArts ? c.controlUid : c.aiUid;
  if (!st.isDirectory() || st.uid !== uid || uid <= 0 || (st.mode & 0o077) || fs.realpathSync(home) !== home)
    throw Error('需要工作室专用的私有运行目录。');
  process.chdir(home);
  process.setgroups([]); process.setgid(st.gid); process.setuid(uid);
  let bytes;
  if (isCodeArts) {
    const ak = process.env.CODEARTS_CLI_AK, sk = process.env.CODEARTS_CLI_SK;
    if (!ak || !sk || Buffer.byteLength(ak)>512 || Buffer.byteLength(sk)>8192 || /[\r\n\0]/.test(ak+sk))
      throw Error('当前调用环境没有有效的码道 AK/SK。');
    bytes = Buffer.from(JSON.stringify({ak,sk}));
  } else {
    if (process.stdin.isTTY) throw Error('请让原服务器账号从本机文件重定向标准输入。');
    const chunks = []; let size = 0;
    for await (const chunk of process.stdin) {
      if ((size += chunk.length) > 65536) throw Error('登录文件超过 64 KiB。');
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks);
    if (!bytes.length) throw Error('登录文件为空。');
    if (format !== 'native') {
      let value;
      try { value = JSON.parse(bytes.toString('utf8')); } catch {}
      if (!value || Array.isArray(value) || typeof value !== 'object' || !Object.keys(value).length)
        throw Error('登录文件不是有效的配置对象。');
    }
  }
  const saved = saveLogin(formats[format],bytes);
  if (id === 'gemini' || id === 'qwen') saveLogin('.'+id+'/settings.json',
    JSON.stringify({security:{auth:{selectedType:id==='gemini'?'oauth-personal':'qwen-oauth'}}}));
  console.log(saved ? '已接入指定登录状态。请在管理台验证模型。' : '工作室已保存此登录配置。请先验证现有账号。');
}

function selected(id) {
  const tool = listTools().find(tool => tool.id === id);
  if (!tool?.installationPolicy.hostReuse) throw Error('此安装形式暂不支持直接复用，请在管理台查看该工具的接入方式。');
  return tool;
}

function packageEntry(directory, tool) {
  const manifest = path.join(directory, 'package.json'), st = fs.lstatSync(manifest);
  if (!st.isFile() || st.size > 1024 ** 2) throw Error('程序包缺少有效的 package.json。');
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[tool.executable];
  if (pkg.name !== tool.packageName || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version) || typeof entry !== 'string')
    throw Error('包名、版本或命令入口与所选工具不符。');
  const file = fs.realpathSync(path.resolve(directory, entry));
  if (!file.startsWith(directory + path.sep) || !fs.statSync(file).isFile()) throw Error('工具入口须位于所选程序包内。');
  return {version: pkg.version, file};
}

function packArgs(tool, program) {
  const suffix = '/node_modules/' + tool.packageName;
  let directory = path.dirname(program);
  while (directory !== '/' && !directory.endsWith(suffix)) directory = path.dirname(directory);
  if (directory === '/' || packageEntry(directory, tool).file !== program)
    throw Error('请选择原账号下 npm 全局安装的 CLI 入口。此命令的布局无法直接接入。');
  return ['-cf','-','--exclude=.git','--exclude=.npmrc','--exclude=.env',
    '--exclude=.env.*','-C',path.dirname(directory),'--',path.basename(directory)];
}

async function pack(tool, command) {
  const program = fs.realpathSync(command);
  if (tool.id === 'codearts') {
    await pipeline(fs.createReadStream(program), process.stdout);
    return;
  }
  const result = spawnSync('/usr/bin/tar', packArgs(tool,program), {stdio:['ignore','inherit','inherit']});
  if (result.error || result.status !== 0) throw Error('读取现有程序包失败。');
}

function controlledDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) || fs.realpathSync(directory) !== directory)
    throw Error('需要 root 管理的工作室工具目录。');
}

// Use the same bounded extractor as the node installer. Only files under one package root are accepted.
const unpack = [
  'import importlib.util, pathlib, sys',
  'spec = importlib.util.spec_from_file_location("cli_unpack", sys.argv[1])',
  'module = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(module)',
  'module.MAX_BYTES = 1024**3',
  'module.MAX_ENTRIES = 100000',
  'dest = pathlib.Path(sys.argv[4])',
  'module.unpack(pathlib.Path(sys.argv[2]), sys.argv[3], dest)',
  'for link in dest.rglob("*"):',
  '    if link.is_symlink() and not link.resolve(strict=True).is_relative_to(dest):',
  '        raise ValueError("external dependency")',
].join('\n');

async function importCli(c, tool, input = process.stdin, runtime = helper) {
  controlledDirectory(c.installRoot);
  return runtime.locked(c, async () => {
    const directory = path.join(c.installRoot, tool.id);
    const versions = path.join(directory, 'versions');
    for (const folder of [directory, versions]) {
      fs.mkdirSync(folder, {recursive:true, mode:0o755});
      controlledDirectory(folder);
    }
    const current = path.join(directory, 'current');
    if (fs.lstatSync(current, {throwIfNoEntry:false})) throw Error('此工具已有工作室安装，请在管理台检查并复用当前版本。');
    const scratch = fs.mkdtempSync(path.join(directory, '.reuse-'));
    let published, linked = false;
    try {
      const archive = path.join(scratch, 'input');
      let bytes = 0;
      await pipeline(input, new Transform({transform(chunk, encoding, done) {
        bytes += chunk.length;
        if (bytes > maxBytes) done(Error('工具包超过 1 GiB。')); else done(null,chunk);
      }}), fs.createWriteStream(archive, {flags:'wx', mode:0o600}));
      const stage = path.join(scratch, 'version'), bin = path.join(stage, 'bin');
      fs.mkdirSync(bin, {recursive:true,mode:0o755});
      let version;
      if (tool.id === 'codearts') {
        version = require('./codearts-native.cjs').VERSION;
        const file = path.join(bin, 'codearts');
        fs.renameSync(archive, file);
        fs.chmodSync(file, 0o555);
        require('./codearts-native.cjs').verifyBinary(file);
      } else {
        const pkg = path.join(stage, 'node_modules', tool.packageName);
        fs.mkdirSync(pkg, {recursive:true,mode:0o755});
        const unpacked = spawnSync('/usr/bin/python3', ['-I','-B','-c',unpack,path.join(__dirname,'install-runtime.py'),
          archive,path.basename(pkg),pkg], {stdio:'ignore',timeout:120000});
        if (unpacked.error || unpacked.status !== 0) throw Error('工具包不完整，或依赖引用了包外文件。');
        const entry = packageEntry(pkg, tool);
        version = entry.version;
        fs.symlinkSync(path.relative(bin,entry.file),path.join(bin,tool.executable));
      }
      fs.writeFileSync(path.join(stage,'.host-cli'),version,{flag:'wx',mode:0o444});
      const target = path.join(versions, version);
      if (fs.lstatSync(target,{throwIfNoEntry:false})) throw Error('该版本目录已存在，请先检查原有安装。');
      fs.renameSync(stage,target);
      published = target;
      runtime.verifyToolSandbox(c,tool.id,version);
      fs.symlinkSync('versions/' + version,current);
      linked = true;
      await runtime.enableInstalledTool(c,tool.id,version);
      return {toolId:tool.id,version,status:'installed_not_authorized'};
    } catch (error) {
      if (linked) fs.unlinkSync(current);
      if (published) fs.rmSync(published,{recursive:true});
      throw error;
    } finally {
      fs.rmSync(scratch,{recursive:true,force:true});
    }
  });
}

// Only search system-wide commands. Pack as the isolated AI user, with an empty home.
async function reuseSystemTool(c, id, {dirs=['/usr/local/bin','/usr/bin'], runtime=helper}={}) {
  const tool = selected(id);
  for (const dir of dirs) {
    const command = path.join(dir, tool.executable);
    let program;
    try { program = fs.realpathSync(command); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (!fs.statSync(program).isFile()) continue;
    for (let entry = program; entry !== '/'; entry = path.dirname(entry)) {
      const st = fs.lstatSync(entry);
      if (st.uid !== 0 || (st.mode & 0o022)) throw Object.assign(Error(), {code:'E_HOST_TOOL_LAYOUT'});
    }
    if (!(c.aiUid > 0 && c.aiGid > 0)) throw Error('Missing AI runtime identity');
    async function* packed() {
      const child = spawn('/usr/bin/tar', packArgs(tool,program), {
        uid:c.aiUid, gid:c.aiGid, cwd:'/', env:{PATH:'/usr/bin:/bin', HOME:'/nonexistent'},
        stdio:['ignore','pipe','ignore'],
      });
      const finished = new Promise(resolve => {
        child.once('error', () => resolve(false));
        child.once('close', code => resolve(code === 0));
      });
      try {
        yield* child.stdout;
        if (!await finished) throw Object.assign(Error(), {code:'E_HOST_TOOL_LAYOUT'});
      } finally { child.kill(); }
    }
    try {
      // Opening the fixed, root-owned native file never executes it. importCli verifies its pinned SHA-256.
      const source = tool.id==='codearts' ? fs.createReadStream(program,{flags:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW})
        : require('node:stream').Readable.from(packed());
      try { return await importCli(c, tool, source, runtime); } finally { source.destroy(); }
    }
    catch (e) { if (String(e.code).startsWith('E_')) throw e; throw Object.assign(Error(), {code:'E_HOST_TOOL_VERIFY'}); }
  }
  throw Object.assign(Error(), {code:'E_HOST_TOOL_MISSING'});
}

async function main([action,id,command,...extra]) {
  const tool = selected(id);
  if (action === 'pack' && command && !extra.length) return pack(tool,command);
  if (action === 'attach-login' && process.platform === 'linux' && process.getuid() === 0 && !extra.length)
    return attachLogin(helper.loadConfig(),id,command);
  if (action !== 'import' || command || process.platform !== 'linux' || process.getuid() !== 0)
    throw Error('用法：pack 工具ID 已有命令路径 | sudo ... import 工具ID');
  process.umask(0o022);
  console.log(JSON.stringify(await importCli(helper.loadConfig(),tool)));
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {console.error(error.message);process.exitCode = 1;});
module.exports = {selected, packageEntry, importCli, attachLogin, reuseSystemTool};
