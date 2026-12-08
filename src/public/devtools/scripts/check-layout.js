const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '../../../..');
const source = path.join(root, 'src');
const rootNames = new Set(['src', 'apps', 'reports', 'planning', 'docs', 'promotion', 'local', 'README.md', 'README.en.md', 'LICENSE', 'PUBLIC-MANIFEST.json', 'AGENTS.md', '.gitignore', '.git', '.gitcode', '.github', '.codegraph']);
const modules = new Set(['courier', 'relay', 'foreman', 'delivery', 'devtools', 'examples', 'catalog', 'control-plane']);
const generated = new Set(['build', 'dist', '.hvigor', '.idea', 'oh_modules', 'node_modules', '__pycache__', '.venv']);
const code = new Set(['.js', '.cjs', '.mjs', '.ts', '.ets', '.py', '.ps1', '.sh', '.bat', '.html', '.css', '.scss', '.jsx', '.tsx', '.vue', '.svelte', '.c', '.h', '.cpp', '.rs']);
const files = [];

function walk(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    // User-approved private promotion materials are outside the maintained
    // product source tree and excluded from public Git/source archives.
    if (generated.has(item.name) || ['local', '.git', '.codegraph'].includes(item.name) ||
        (directory === root && item.name === 'promotion')) continue;
    const file = path.join(directory, item.name);
    if (item.isDirectory()) walk(file);
    else if (item.isFile()) files.push(file);
  }
}

for (const name of fs.readdirSync(root)) assert(rootNames.has(name), `E_ROOT_LAYOUT: unexpected root entry ${name}`);
for (const metaDir of ['.gitcode', '.github']) {
  const templates = path.join(root, metaDir);
  if (fs.existsSync(templates)) {
    assert(!fs.lstatSync(templates).isSymbolicLink() && fs.lstatSync(templates).isDirectory(),'E_REPOSITORY_METADATA');
    assert.deepEqual(fs.readdirSync(templates),['ISSUE_TEMPLATE'],'E_REPOSITORY_METADATA');
    const forms=path.join(templates,'ISSUE_TEMPLATE');
    assert(fs.lstatSync(forms).isDirectory() && !fs.lstatSync(forms).isSymbolicLink(),'E_REPOSITORY_METADATA');
    const names=new Set(['app-create.yml','app-withdraw.yml','config.yml','feedback.yml']);
    for(const file of fs.readdirSync(forms,{withFileTypes:true}))assert(file.isFile() && names.has(file.name),'E_REPOSITORY_METADATA');
  }
}
// These two management directories hold metadata (reports remain private), never maintained code,
// build configuration, hooks, nested workspaces or symbolic links.
for (const name of ['apps', 'reports']) {
  const directory = path.join(root, name);
  if (!fs.existsSync(directory)) continue;
  assert(fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink(), `E_REGISTRY_LAYOUT: ${name}`);
  if(name==='reports'){require('./registry-layout.cjs').checkReports(directory);continue;}
  const pattern = name === 'apps' ? /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*\.json$/ : /^[a-f0-9]{64}\.json$/;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if(name==='apps'&&entry.name==='content'){
      const manifest=JSON.parse(fs.readFileSync(path.join(root,'src/public/devtools/release/public-files.json'),'utf8'));
      require('./registry-layout.cjs').checkContent(root,manifest.files);continue;
    }
    const feed = name === 'apps' && entry.name === 'catalog.json';
    assert(entry.isFile() && (entry.name === 'README.md' || feed || pattern.test(entry.name)), `E_REGISTRY_LAYOUT: ${name}/${entry.name}`);
    if (entry.name.endsWith('.json')) {
      const content = fs.readFileSync(path.join(directory, entry.name));
      assert(content.length <= (feed ? 4 * 1024 * 1024 : 131072), `E_REGISTRY_SIZE: ${name}/${entry.name}`);
      const metadata = JSON.parse(content.toString('utf8'));
      assert(metadata && typeof metadata === 'object' && !Array.isArray(metadata), `E_REGISTRY_DATA: ${name}/${entry.name}`);
      if (feed) {
        require('./registry-layout.cjs').checkFeed(metadata);
      }
    }
  }
}
for (const item of fs.readdirSync(source, { withFileTypes: true })) {
  assert(item.isDirectory() && ['public', 'private'].includes(item.name), `E_SOURCE_ZONE: ${item.name}`);
}
for (const item of fs.readdirSync(path.join(source, 'public'), { withFileTypes: true })) {
  if (generated.has(item.name)) continue;
  if (item.isDirectory()) assert(modules.has(item.name), `E_MODULE: unregistered source module ${item.name}`);
  else assert(['package.json', 'package-lock.json', 'AGENTS.md'].includes(item.name), `E_SOURCE_OWNER: source root file has no module ${item.name}`);
}
if (fs.existsSync(path.join(source, 'private'))) {
  for (const item of fs.readdirSync(path.join(source, 'private'), { withFileTypes: true }))
    assert(item.isDirectory() && ['center', 'devtools'].includes(item.name), `E_PRIVATE_MODULE: ${item.name}`);
}
walk(root);
let scripts = 0;
let links = 0;
for (const file of files) {
  const relative = path.relative(root, file);
  if (file.startsWith(source + path.sep)) assert(/^[\x20-\x7e]+$/.test(relative), `E_SOURCE_PATH: non-ASCII path ${relative}`);
  if (file.startsWith(path.join(source, 'public') + path.sep) && code.has(path.extname(file))) {
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(/(?:require\s*\(|import\s*(?:[^'"\n]*?from\s*)?|from\s+)[\s]*['"]([^'"]+)['"]/g)) {
      const specifier = match[1];
      const target = specifier.startsWith('.') ? path.resolve(path.dirname(file), specifier) : path.resolve(root, specifier);
      assert(!target.startsWith(path.join(source, 'private') + path.sep) && target !== path.join(source, 'private'), `E_PUBLIC_PRIVATE_IMPORT: ${relative} -> ${specifier}`);
    }
  }
  if (code.has(path.extname(file))) assert(file.startsWith(source + path.sep), `E_SOURCE_OUTSIDE: ${relative}`);
  if (['.js', '.mjs', '.cjs'].includes(path.extname(file))) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    scripts++;
  }
  if (path.extname(file) === '.md') {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const link = match[1];
      if (link.includes('://') || link.startsWith('#')) continue;
      const target = decodeURIComponent(link.split('#')[0].replace(/^<|>$/g, ''));
      const resolved=path.resolve(path.dirname(file),target);
      assert(fs.existsSync(resolved)||require('./registry-layout.cjs').archivedEvidence(root,resolved), `E_DOC_LINK: ${relative} -> ${link}`);
      links++;
    }
  }
}
console.log(`LAYOUT_OK: all maintained code belongs to src modules; source paths use ASCII; ${scripts} JS syntax checks; ${links} local document links`);
