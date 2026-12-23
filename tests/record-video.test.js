const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('record-workflow reads the video path after closing the browser context', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'record-workflow.js'), 'utf8');
  const closeContext = source.indexOf('if (context) await context.close()');
  const readPath = source.indexOf('rawVideoPath = await video.path()');

  assert.notEqual(closeContext, -1);
  assert.notEqual(readPath, -1);
  assert.ok(readPath > closeContext, 'video.path() must run after context.close()');
});
