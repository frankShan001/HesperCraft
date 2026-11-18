'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '../../../..');
const publicProfiles = [
  'src/public/courier/entry/build-profile.json5',
  'src/public/courier/tests/fixtures/background_lab/entry/build-profile.json5',
  'src/public/examples/dice/entry/build-profile.json5',
  'src/public/examples/signing-demo/entry/build-profile.json5',
  'src/public/foreman/templates/personal-tool/build-profile.json5',
  'src/public/foreman/templates/personal-tool/entry/build-profile.json5',
];
const exampleProfiles = [
  'src/public/courier/build-profile.example.json5',
  'src/public/examples/dice/build-profile.example.json5',
  'src/public/examples/signing-demo/build-profile.example.json5',
];
const privatePaths = [
  'local/config/factory.env',
  'promotion/README.md',
  'promotion/overview/index.template.html',
  'promotion/overview/dist/index.html',
  'promotion/overview/diagram.svg',
  'src/public/courier/build-profile.json5',
  'src/public/examples/dice/build-profile.json5',
  'src/public/examples/signing-demo/build-profile.json5',
  'src/public/courier/tests/fixtures/background_lab/build-profile.json5',
  'src/public/examples/signing-demo/certs/factory.p12',
  'src/public/examples/dice/myappfactoryDebug.p7b',
  'src/public/foreman/templates/personal-tool/material/private.p12',
];

test('source archive ignore rules include unsigned module profiles and exclude private inputs', t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-ignore-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  fs.copyFileSync(path.join(root, '.gitignore'), path.join(fixture, '.gitignore'));
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(fixture, 'no-global-config'),
  };
  const run = (args) => {
    const result = spawnSync('git', args, { cwd: fixture, env, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.ok([0, 1].includes(result.status), 'E_GIT_IGNORE_CHECK');
    return result.status;
  };
  assert.equal(run(['init', '-q']), 0);
  for (const relative of [...publicProfiles, ...exampleProfiles]) {
    const content = fs.readFileSync(path.join(root, relative), 'utf8');
    assert.doesNotMatch(content, /(?:[A-Za-z]:\\|\/home\/|\/Users\/|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|\.(?:p12|p7b|cer|pem|key)\b|encryptedpassword|storePassword|keyPassword|material)/i, 'E_PUBLIC_PROFILE_PRIVATE_REFERENCE');
    assert.equal(run(['check-ignore', '--no-index', '-q', '--', relative]), 1, `E_PUBLIC_PROFILE_IGNORED: ${relative}`);
  }
  for (const relative of [...exampleProfiles, 'src/public/foreman/templates/personal-tool/build-profile.json5']) {
    const content = fs.readFileSync(path.join(root, relative), 'utf8');
    assert.match(content, /["']?signingConfigs["']?\s*:\s*\[\s*\]/, 'E_TEMPLATE_SIGNING_CONFIG');
    assert.doesNotMatch(content, /["']?signingConfig["']?\s*:/, 'E_TEMPLATE_PRODUCT_SIGNING_CONFIG');
    assert.match(content, /["']?targetSdkVersion["']?\s*:/, 'E_TEMPLATE_TARGET_SDK');
    assert.match(content, /["']?compatibleSdkVersion["']?\s*:/, 'E_TEMPLATE_COMPATIBLE_SDK');
  }
  for (const relative of privatePaths) {
    assert.equal(run(['check-ignore', '--no-index', '-q', '--', relative]), 0, `E_PRIVATE_PATH_INCLUDED: ${relative}`);
  }
});
