const assert = require('node:assert/strict');
const test = require('node:test');

const { nextStepLines } = require('../scripts/create-snapcrawl');

test('create-snapcrawl prints a valid capture next-step command', () => {
  const lines = nextStepLines({
    outputDir: 'output',
    wantVideo: true,
    wantStorybook: true,
    storybookUrl: 'http://localhost:6006',
  });

  assert.equal(lines.includes('    npx snapcrawl capture --config capture-config.json'), true);
  assert.equal(lines.some((line) => /npx snapcrawl --config/.test(line)), false);
});
