const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const scriptPath = path.join(__dirname, '..', 'scripts', 'create-snapcrawl.js');
const {
  detectProjectDefaults,
  hostnameFrom,
  buildCaptureConfig,
  buildWorkflowConfig,
  VIEWPORT_PRESETS,
} = require('../scripts/create-snapcrawl');

function tempDir(prefix = 'snapcrawl-init-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runInteractiveInit(cwd, answers) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let sent = 0;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`init timed out. stdout=${stdout} stderr=${stderr}`));
    }, 15000);

    const maybeAnswer = () => {
      const prompts = (stdout.match(/: /g) || []).length;
      while (sent < prompts && sent < answers.length) {
        child.stdin.write(`${answers[sent]}\n`);
        sent += 1;
      }
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      maybeAnswer();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, sent });
    });
  });
}

test('hostnameFrom normalises hostnames and falls back', () => {
  assert.equal(hostnameFrom('https://www.example.com/app'), 'example.com');
  assert.equal(hostnameFrom('https://localhost:3000'), 'localhost');
  assert.equal(hostnameFrom('bad'), 'my-project');
});

test('detectProjectDefaults reads package.json scripts and storybook hints', () => {
  const empty = tempDir();
  const emptyDefaults = detectProjectDefaults(empty);
  assert.equal(emptyDefaults.baseUrl, 'http://localhost:3000');
  assert.equal(emptyDefaults.hasPackageJson, false);
  assert.equal(emptyDefaults.hasStorybook, false);
  assert.equal(emptyDefaults.devScript, '');

  const viteDir = tempDir();
  fs.writeFileSync(path.join(viteDir, 'package.json'), JSON.stringify({
    name: 'vite-app',
    scripts: { dev: 'vite', build: 'vite build' },
  }));
  const viteDefaults = detectProjectDefaults(viteDir);
  assert.equal(viteDefaults.baseUrl, 'http://localhost:5173');
  assert.equal(viteDefaults.projectName, 'vite-app');
  assert.equal(viteDefaults.hasPackageJson, true);
  assert.equal(viteDefaults.devScript, 'npm run dev');

  const storybookDir = tempDir();
  fs.writeFileSync(path.join(storybookDir, 'package.json'), JSON.stringify({
    name: 'sb-app',
    scripts: { 'dev': 'next dev', 'storybook:dev': 'start-storybook' },
  }));
  fs.mkdirSync(path.join(storybookDir, '.storybook'));
  fs.writeFileSync(path.join(storybookDir, '.storybook', 'main.ts'), 'module.exports = {};');
  const sbDefaults = detectProjectDefaults(storybookDir);
  assert.equal(sbDefaults.baseUrl, 'http://localhost:3000');
  assert.equal(sbDefaults.hasStorybook, true);

  const badPkgDir = tempDir();
  fs.writeFileSync(path.join(badPkgDir, 'package.json'), '{ broken');
  assert.equal(detectProjectDefaults(badPkgDir).hasPackageJson, false);
});

test('config builders map viewport presets and produce valid crawl/workflow defaults', () => {
  assert.deepEqual(Object.keys(VIEWPORT_PRESETS), ['desktop', 'mobile', 'tablet']);

  const capture = buildCaptureConfig({
    projectName: 'demo',
    baseUrl: 'https://example.com',
    outputDir: 'out',
    viewports: ['desktop', 'tablet'],
  });
  assert.equal(capture.baseUrl, 'https://example.com');
  assert.equal(capture.waitUntil, 'load');
  assert.deepEqual(capture.crawl.viewports.map((viewport) => viewport.name), ['desktop-full', 'tablet']);
  assert.deepEqual(capture.crawl.excludePatterns, ['/logout', '/signout']);

  const workflow = buildWorkflowConfig({
    projectName: 'demo',
    baseUrl: 'https://example.com',
    outputDir: 'out',
  });
  assert.equal(workflow.outputDir, 'out/workflow-recorder');
  assert.equal(workflow.workflow.enabled, true);
  assert.equal(workflow.recording.keepRawVideo, false);
  assert.equal(workflow.crawl.maxPages, 35);
  assert.equal(workflow.waitUntil, 'domcontentloaded');
});

test('interactive init scaffolds capture and workflow configs in a temp dir', async () => {
  const dir = tempDir();
  const result = await runInteractiveInit(dir, [
    'https://www.example.com',
    'demo-site',
    'out',
    'desktop,mobile,bogus',
    'yes',
  ]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.sent, 5);

  const capture = JSON.parse(fs.readFileSync(path.join(dir, 'capture-config.json'), 'utf8'));
  assert.equal(capture.projectName, 'demo-site');
  assert.equal(capture.baseUrl, 'https://www.example.com');
  assert.equal(capture.outputDir, 'out');
  assert.deepEqual(capture.crawl.viewports.map((viewport) => viewport.name), ['desktop-full', 'mobile']);

  const workflow = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-recorder.config.json'), 'utf8'));
  assert.equal(workflow.outputDir, 'out/workflow-recorder');
  assert.match(result.stdout, /npx snapcrawl --config capture-config\.json/);
  assert.match(result.stdout, /npx snapcrawl-record --config workflow-recorder\.config\.json/);
});

test('interactive init falls back to all viewports and skips video when declined', async () => {
  const dir = tempDir();
  const result = await runInteractiveInit(dir, [
    'http://localhost:8080',
    'proj',
    'shots',
    'nope',
    'no',
  ]);

  assert.equal(result.code, 0, result.stderr);
  const capture = JSON.parse(fs.readFileSync(path.join(dir, 'capture-config.json'), 'utf8'));
  assert.deepEqual(
    capture.crawl.viewports.map((viewport) => viewport.name),
    ['desktop-full', 'mobile', 'tablet']
  );
  assert.equal(fs.existsSync(path.join(dir, 'workflow-recorder.config.json')), false);
  assert.doesNotMatch(result.stdout, /snapcrawl-record/);
});

test('interactive init handles existing files: skip keeps content, overwrite replaces', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'capture-config.json'), '{"old":true}\n');
  fs.writeFileSync(path.join(dir, 'workflow-recorder.config.json'), '{"oldWorkflow":true}\n');

  const skipped = await runInteractiveInit(dir, [
    'https://example.com',
    'demo',
    'out',
    'desktop',
    'yes',
    'no',
    'no',
  ]);
  assert.equal(skipped.code, 0, skipped.stderr);
  assert.match(skipped.stdout, /Skipped capture-config\.json/);
  assert.match(skipped.stdout, /Skipped workflow-recorder\.config\.json/);
  assert.equal(fs.readFileSync(path.join(dir, 'capture-config.json'), 'utf8'), '{"old":true}\n');
  assert.equal(fs.readFileSync(path.join(dir, 'workflow-recorder.config.json'), 'utf8'), '{"oldWorkflow":true}\n');

  const overwritten = await runInteractiveInit(dir, [
    'https://example.com',
    'demo',
    'out',
    'tablet',
    'yes',
    'yes',
    'yes',
  ]);
  assert.equal(overwritten.code, 0, overwritten.stderr);
  assert.match(overwritten.stdout, /Created capture-config\.json/);
  assert.match(overwritten.stdout, /Created workflow-recorder\.config\.json/);
  const capture = JSON.parse(fs.readFileSync(path.join(dir, 'capture-config.json'), 'utf8'));
  assert.equal(capture.projectName, 'demo');
  assert.deepEqual(capture.crawl.viewports.map((viewport) => viewport.name), ['tablet']);
});
