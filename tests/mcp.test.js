const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { resolveConfigPathForTool } = require('../lib/mcp-utils');
const {
  buildCaptureConfig,
  buildWorkflowConfig,
  dispatchTool,
  handleCapture,
  handleInit,
  handleRecord,
  handleStatus,
  hostnameFrom,
  runScript,
  TOOLS,
} = require('../scripts/mcp-server');

function tempDir(prefix = 'snapcrawl-mcp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withCwd(dir, fn) {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(previous);
  }
}

function textOf(result) {
  return result.content.map((item) => item.text).join('\n');
}

test('resolveConfigPathForTool rejects traversal and absolute config paths', () => {
  assert.match(resolveConfigPathForTool('capture-config.json'), /capture-config\.json$/);
  assert.throws(() => resolveConfigPathForTool('../secret.json'), /unsafe path/i);
  assert.throws(() => resolveConfigPathForTool('/tmp/secret.json'), /unsafe path/i);
});

test('MCP tool list exposes init, capture, record, and status', () => {
  assert.deepEqual(
    TOOLS.map((tool) => tool.name),
    ['snapcrawl_init', 'snapcrawl_capture', 'snapcrawl_record', 'snapcrawl_status']
  );
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description.length > 10);
  }
});

test('hostnameFrom strips www and falls back for invalid URLs', () => {
  assert.equal(hostnameFrom('https://www.example.com/path'), 'example.com');
  assert.equal(hostnameFrom('https://docs.example.com'), 'docs.example.com');
  assert.equal(hostnameFrom('not a url'), 'my-project');
});

test('buildCaptureConfig filters viewports and falls back to all presets', () => {
  const config = buildCaptureConfig({
    projectName: 'demo',
    baseUrl: 'https://example.com',
    outputDir: 'output',
    viewports: ['mobile'],
  });

  assert.equal(config.projectName, 'demo');
  assert.equal(config.browser, 'chromium');
  assert.equal(config.crawl.enabled, true);
  assert.deepEqual(config.crawl.viewports.map((viewport) => viewport.name), ['mobile']);

  const fallback = buildCaptureConfig({
    projectName: 'demo',
    baseUrl: 'https://example.com',
    outputDir: 'output',
    viewports: ['unknown'],
  });
  assert.deepEqual(
    fallback.crawl.viewports.map((viewport) => viewport.name),
    ['desktop-full', 'mobile', 'tablet']
  );
});

test('buildWorkflowConfig nests output dir and sets safe defaults', () => {
  const config = buildWorkflowConfig({
    projectName: 'demo',
    baseUrl: 'https://example.com',
    outputDir: 'out',
  });

  assert.equal(config.outputDir, 'out/workflow-recorder');
  assert.equal(config.recording.width, 1920);
  assert.equal(config.workflow.allowRiskyActions, false);
  assert.deepEqual(config.setupSteps, [{ type: 'wait', ms: 400 }]);
});

test('handleInit writes both config files via dispatchTool and honours flags', async () => {
  const dir = tempDir();
  await withCwd(dir, async () => {
    const result = await dispatchTool({
      params: {
        name: 'snapcrawl_init',
        arguments: {
          baseUrl: 'https://www.example.com',
          viewports: ['desktop'],
        },
      },
    });

    assert.equal(result.isError, undefined);
    const capture = JSON.parse(fs.readFileSync(path.join(dir, 'capture-config.json'), 'utf8'));
    const workflow = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-recorder.config.json'), 'utf8'));
    assert.equal(capture.projectName, 'example.com');
    assert.equal(capture.outputDir, 'output');
    assert.deepEqual(capture.crawl.viewports.map((viewport) => viewport.name), ['desktop-full']);
    assert.equal(workflow.outputDir, 'output/workflow-recorder');
    assert.match(textOf(result), /capture-config\.json/);
  });

  const secondDir = tempDir();
  await withCwd(secondDir, async () => {
    const result = await handleInit({
      baseUrl: 'https://example.com',
      projectName: 'custom',
      includeVideo: false,
    });
    assert.equal(fs.existsSync(path.join(secondDir, 'capture-config.json')), true);
    assert.equal(fs.existsSync(path.join(secondDir, 'workflow-recorder.config.json')), false);
    assert.doesNotMatch(textOf(result), /snapcrawl-record/);
  });
});

test('handleStatus summarises present, missing, and malformed configs', async () => {
  const dir = tempDir();
  await withCwd(dir, async () => {
    const empty = await handleStatus();
    assert.match(textOf(empty), /capture-config\.json\): NOT FOUND/);
    assert.match(textOf(empty), /workflow-recorder\.config\.json\): NOT FOUND/);

    await handleInit({ baseUrl: 'https://example.com', projectName: 'demo' });
    const status = await dispatchTool({ params: { name: 'snapcrawl_status', arguments: {} } });
    const text = textOf(status);
    assert.match(text, /Screenshot Capture \(capture-config\.json\): FOUND/);
    assert.match(text, /Base URL: https:\/\/example\.com/);
    assert.match(text, /Project: demo/);
    assert.match(text, /Viewports: desktop-full, mobile, tablet/);
    assert.match(text, /Workflow: enabled/);
    assert.match(text, /Recording: 1920x1080/);

    fs.writeFileSync(path.join(dir, 'capture-config.json'), '{ broken', 'utf8');
    const broken = await handleStatus();
    assert.match(textOf(broken), /FOUND \(parse error/);
  });
});

test('unknown MCP tool returns an error result', async () => {
  const result = await dispatchTool({ params: { name: 'nope', arguments: {} } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Unknown tool: nope/);
});

test('handleCapture reports missing config and missing bundled script', async () => {
  const dir = tempDir();
  await withCwd(dir, async () => {
    const missing = await handleCapture({});
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /Config file not found/);

    fs.writeFileSync(path.join(dir, 'capture-config.json'), '{}', 'utf8');
    const noScript = await handleCapture({}, { distDir: () => dir });
    assert.equal(noScript.isError, true);
    assert.match(textOf(noScript), /Bundled script not found/);
  });
});

test('handleCapture runs the bundled script and surfaces success or failure', async () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'capture-from-config.js'), '// stub', 'utf8');
  fs.writeFileSync(path.join(dir, 'capture-config.json'), '{}', 'utf8');

  await withCwd(dir, async () => {
    const calls = [];
    const success = await handleCapture(
      { configPath: 'capture-config.json', timeoutMs: 1234 },
      {
        distDir: () => dir,
        runScript: async (script, args, options) => {
          calls.push({ script, args, options });
          return { code: 0, stdout: 'captured 3 pages\n', stderr: '' };
        },
      }
    );

    assert.equal(success.isError, undefined);
    assert.match(textOf(success), /captured 3 pages/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].script, path.join(dir, 'dist', 'capture-from-config.js'));
    assert.deepEqual(calls[0].args, ['--config', path.join(fs.realpathSync(dir), 'capture-config.json')]);
    assert.deepEqual(calls[0].options, { timeoutMs: 1234 });

    const emptyOutput = await handleCapture({}, {
      distDir: () => dir,
      runScript: async () => ({ code: 0, stdout: '', stderr: '' }),
    });
    assert.match(textOf(emptyOutput), /Capture completed successfully/);

    const failed = await handleCapture({}, {
      distDir: () => dir,
      runScript: async () => ({ code: 2, stdout: 'partial', stderr: 'boom' }),
    });
    assert.equal(failed.isError, true);
    assert.match(textOf(failed), /Capture failed \(exit code 2\):\nboom/);
  });
});

test('handleRecord reports missing config and runs the bundled script', async () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'record-workflow.js'), '// stub', 'utf8');

  await withCwd(dir, async () => {
    const missing = await handleRecord({});
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /Config file not found/);

    fs.writeFileSync(path.join(dir, 'workflow-recorder.config.json'), '{}', 'utf8');
    const noDist = await handleRecord({}, { distDir: () => dir });
    assert.match(textOf(noDist), /Recording completed successfully|Recording failed/);

    const success = await handleRecord({}, {
      distDir: () => dir,
      runScript: async () => ({ code: 0, stdout: 'video saved', stderr: '' }),
    });
    assert.equal(success.isError, undefined);
    assert.match(textOf(success), /video saved/);

    const failed = await handleRecord({}, {
      distDir: () => dir,
      runScript: async () => ({ code: 1, stdout: '', stderr: 'no ffmpeg' }),
    });
    assert.equal(failed.isError, true);
    assert.match(textOf(failed), /Recording failed \(exit code 1\):\nno ffmpeg/);
  });
});

test('runScript captures stdout/stderr, exit codes, and timeouts', async () => {
  const dir = tempDir();
  const okScript = path.join(dir, 'ok.js');
  fs.writeFileSync(
    okScript,
    'process.stdout.write("out:" + process.argv[2]); process.stderr.write("err"); process.exit(3);',
    'utf8'
  );

  const result = await runScript(okScript, ['value'], { timeoutMs: 5000 });
  assert.equal(result.code, 3);
  assert.equal(result.stdout, 'out:value');
  assert.equal(result.stderr, 'err');

  const slowScript = path.join(dir, 'slow.js');
  fs.writeFileSync(slowScript, 'setTimeout(() => process.stdout.write("late"), 500);', 'utf8');
  const timedOut = await runScript(slowScript, [], { timeoutMs: 50 });
  assert.equal(timedOut.code, 124);
  assert.match(timedOut.stderr, /Timed out after 50ms/);
});

test('MCP dispatch accepts only one mutating job at a time and releases its slot', async () => {
  const dir = tempDir();
  try {
    await withCwd(dir, async () => {
      const request = { params: { name: 'snapcrawl_capture', arguments: {} } };
      const first = dispatchTool(request);
      const concurrent = await dispatchTool(request);
      assert.equal(concurrent.isError, true);
      assert.match(textOf(concurrent), /busy/);
      assert.match(textOf(await first), /Config file not found/);
      const next = await dispatchTool(request);
      assert.match(textOf(next), /Config file not found/);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('MCP rejects invalid or unbounded job deadlines before spawning', async () => {
  for (const timeoutMs of [0, 300001, -1, Infinity, NaN, 1.5]) {
    const result = await runScript('not-a-real-script.js', [], { timeoutMs });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /timeoutMs/);
  }
});
