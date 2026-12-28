const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, '..', 'scripts', 'capture-from-config.js');

test('capture-from-config smoke capture renders a local page scenario', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-smoke-'));
  const fixture = path.join(dir, 'site');
  fs.mkdirSync(fixture);
  fs.writeFileSync(
    path.join(fixture, 'index.html'),
    '<!doctype html><html><head><title>Smoke</title></head><body><h1>Snapcrawl smoke</h1></body></html>'
  );

  const config = {
    projectName: 'Smoke',
    browserChannel: 'bundled',
    baseUrl: `file://${path.join(fixture, 'index.html')}`,
    outputDir: 'out',
    waitUntil: 'load',
    scenarios: [
      {
        name: 'smoke-home',
        file: 'smoke-home.png',
        viewport: { width: 640, height: 480 },
        fullPage: false,
        steps: [{ type: 'wait', ms: 25 }],
      },
    ],
  };
  fs.writeFileSync(path.join(dir, 'capture-config.json'), JSON.stringify(config, null, 2));

  const result = spawnSync(
    process.execPath,
    [script, '--config', 'capture-config.json', '--no-workflow', '--no-html-report'],
    { cwd: dir, encoding: 'utf8', timeout: 120000 }
  );

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Mode: scenarios/);
  const png = path.join(dir, 'out', 'smoke-home.png');
  assert.equal(fs.existsSync(png), true);
  const bytes = fs.readFileSync(png);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.match(result.stdout, /1 screenshot\(s\) captured/);
});
