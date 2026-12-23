const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const actionYml = fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8');

test('action builds dist and installs a browser before running the CLI', () => {
  assert.match(actionYml, /npm ci --include=dev/);
  assert.match(actionYml, /npm run build/);
  assert.match(actionYml, /npx playwright install chromium/);
  assert.match(actionYml, /node "\$SNAPCRAWL_CLI"/);
});

test('action passes inputs through env and wires diff and capture outputs correctly', () => {
  assert.match(actionYml, /SNAPCRAWL_ARGS: \$\{\{ inputs\.args \}\}/);
  assert.doesNotMatch(actionYml, /--baseline "\$SNAPCRAWL_CONFIG"/);
  assert.doesNotMatch(actionYml, /--baseline "\$config"/);
  assert.match(actionYml, /diff --dir "\$SNAPCRAWL_OUTPUT"/);
  assert.match(actionYml, /capture --config "\$SNAPCRAWL_CONFIG" --output "\$SNAPCRAWL_OUTPUT"/);
});
