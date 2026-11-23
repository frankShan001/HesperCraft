'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const {pathToFileURL}=require('node:url');
const sourceRoot = path.resolve(__dirname, '../..');
const python = process.platform === 'win32' ? 'py' : 'python3';
const env = { ...process.env, PYTHONDONTWRITEBYTECODE:'1', PYTHONUTF8:'1',
  PYTHONPATH:[path.join(sourceRoot,'delivery'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env, stdio:'inherit' });
  if (result.error) console.error('E_TEST_RUNNER: 无法启动测试执行程序，请检查 Node 和 Python。');
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status);
}
run(python, ['-m','unittest','discover','-s','tests','-t','.','-p','test_*.py','-v'], path.join(sourceRoot,'devtools'));
run(python, ['-m','unittest','discover','-s','tests','-p','test_*.py','-v'], path.join(sourceRoot,'delivery'));
run(python, ['-m','unittest','discover','-s','tests','-p','test_*.py','-v'], path.join(sourceRoot,'courier'));
run(python, ['-m','unittest','discover','-s','tests','-p','test_*.py','-v'], path.join(sourceRoot,'control-plane'));
run(python, [path.join(sourceRoot,'relay/tests/pairing_test.py')], sourceRoot);
run(python, [path.join(sourceRoot,'relay/tests/registry_mutate_test.py')], sourceRoot);
const testFiles = ['courier','foreman','relay','catalog','control-plane','devtools'].flatMap(module => {
  const dir = path.join(sourceRoot, module, 'tests');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /\.test\.(?:cjs|mjs|js)$/.test(name)).sort().map(name => path.join(dir,name));
});
if (!testFiles.length) { console.error('E_TEST_RUNNER: 未发现模块测试'); process.exit(1); }
run(process.execPath, ['--import', pathToFileURL(path.join(sourceRoot,'courier/tests/ts-module-loader.mjs')).href, '--test', ...testFiles], sourceRoot);
