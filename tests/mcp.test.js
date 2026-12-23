const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { resolveConfigPathForTool } = require('../lib/mcp-utils');

test('resolveConfigPathForTool rejects traversal and absolute config paths', () => {
  assert.match(resolveConfigPathForTool('capture-config.json'), /capture-config\.json$/);
  assert.throws(() => resolveConfigPathForTool('../secret.json'), /unsafe path/i);
  assert.throws(() => resolveConfigPathForTool('/tmp/secret.json'), /unsafe path/i);
});

test('snapcrawl_init next-step command uses the capture subcommand', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-mcp-init-'));
  const server = path.join(__dirname, '..', 'scripts', 'mcp-server.js');
  const code = `
    const { dispatchTool } = require(${JSON.stringify(server)});
    dispatchTool({ params: { name: 'snapcrawl_init', arguments: { baseUrl: 'https://example.com' } } })
      .then((result) => { process.stdout.write(result.content[0].text); })
      .catch((error) => { console.error(error); process.exit(1); });
  `;
  const result = spawnSync(process.execPath, ['-e', code], { cwd: dir, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /npx snapcrawl capture --config capture-config\.json/);
  assert.doesNotMatch(result.stdout, /npx snapcrawl --config/);
  assert.equal(fs.existsSync(path.join(dir, 'capture-config.json')), true);
});
