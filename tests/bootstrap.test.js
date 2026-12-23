const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.join(__dirname, '..');
const bootstrap = path.join(root, 'scripts', 'bootstrap-capture-kit.sh');

test('bootstrap copies all lib modules and generated scripts start', { skip: process.platform === 'win32' }, () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-bootstrap-'));
  const result = spawnSync('bash', [bootstrap, target, '--skip-install'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

  for (const file of fs.readdirSync(path.join(root, 'lib'))) {
    if (!file.endsWith('.js')) continue;
    assert.equal(fs.existsSync(path.join(target, 'lib', file)), true, `missing lib/${file}`);
  }

  const captureHelp = spawnSync(process.execPath, ['scripts/capture-from-config.js', '--help'], { cwd: target, encoding: 'utf8' });
  assert.equal(captureHelp.status, 0, captureHelp.stderr);

  const recordHelp = spawnSync(process.execPath, ['scripts/record-workflow.js', '--help'], { cwd: target, encoding: 'utf8' });
  assert.equal(recordHelp.status, 0, recordHelp.stderr);
});
