const assert = require('node:assert/strict');
const test = require('node:test');

const {
  DEFAULT_CONFIG,
  parseArgs,
  looksRisky,
  reportMarkdown,
  resolveFfmpegBinary,
} = require('../scripts/record-workflow');

test('record parseArgs reads defaults and every supported flag', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.config, 'workflow-recorder.config.json');
  assert.equal(defaults.output, null);
  assert.equal(defaults.baseUrl, null);
  assert.equal(defaults.headful, false);
  assert.equal(defaults.keepRawVideo, false);
  assert.equal(defaults.allowClicks, false);
  assert.equal(defaults.allowScriptSteps, false);
  assert.equal(defaults.htmlReport, true);
  assert.equal(defaults.timeout, null);

  const parsed = parseArgs([
    '--config', 'wf.json',
    '--output', 'videos',
    '--base-url', 'https://example.com',
    '--timeout', '2500',
    '--headful',
    '--keep-raw-video',
    '--allow-clicks',
    '--allow-script-steps',
    '--no-html-report',
  ]);
  assert.deepEqual(parsed, {
    config: 'wf.json',
    output: 'videos',
    baseUrl: 'https://example.com',
    headful: true,
    keepRawVideo: true,
    timeout: 2500,
    allowClicks: true,
    allowScriptSteps: true,
    htmlReport: false,
  });
});

test('looksRisky matches destructive labels regardless of case', () => {
  assert.equal(looksRisky('Delete account'), true);
  assert.equal(looksRisky('CHECKOUT'), true);
  assert.equal(looksRisky('Sign Out'), true);
  assert.equal(looksRisky('Submit order'), true);
  assert.equal(looksRisky('Learn more'), false);
  assert.equal(looksRisky(''), false);
  assert.equal(looksRisky(undefined), false);
});

test('DEFAULT_CONFIG keeps conservative crawl and workflow settings', () => {
  assert.equal(DEFAULT_CONFIG.crawl.maxPages, 35);
  assert.equal(DEFAULT_CONFIG.crawl.excludePatterns.includes('/logout'), true);
  assert.equal(DEFAULT_CONFIG.workflow.allowClicks, false);
  assert.equal(DEFAULT_CONFIG.workflow.interactionLimitPerPage, 0);
  assert.equal(DEFAULT_CONFIG.recording.keepRawVideo, false);
  assert.deepEqual(DEFAULT_CONFIG.setupSteps, []);
});

test('reportMarkdown summarises visited pages, interactions, and re-run command', () => {
  const startedAt = new Date('2026-01-01T00:00:00.000Z');
  const endedAt = new Date('2026-01-01T00:01:00.000Z');
  const content = reportMarkdown(
    { projectName: 'Demo Recorder' },
    {
      visited: [
        { url: 'https://example.com/', depth: 0 },
        { url: 'https://example.com/about', depth: 1 },
      ],
      actionLog: [
        { action: 'click', label: 'Open menu', page: 'https://example.com/' },
      ],
    },
    'output/workflow-recorder/demo.mp4',
    startedAt,
    endedAt,
    'https://example.com/'
  );

  assert.match(content, /^# Demo Recorder Run/);
  assert.match(content, /Started: 2026-01-01T00:00:00\.000Z/);
  assert.match(content, /Finished: 2026-01-01T00:01:00\.000Z/);
  assert.match(content, /Pages visited: 2/);
  assert.match(content, /Smart interactions: 1/);
  assert.match(content, /MP4 output: `output\/workflow-recorder\/demo\.mp4`/);
  assert.match(content, /1\. https:\/\/example\.com\//);
  assert.match(content, /2\. https:\/\/example\.com\/about/);
  assert.match(content, /- https:\/\/example\.com\/ :: Open menu/);
  assert.match(content, /npm run workflow:record/);

  const empty = reportMarkdown(
    {},
    { visited: [], actionLog: [] },
    'out.mp4',
    startedAt,
    endedAt,
    'https://example.com/'
  );
  assert.match(empty, /No clickable candidates were safely executed/);
  assert.match(empty, /^# Workflow Recorder Run/);
});

test('resolveFfmpegBinary validates FFMPEG_BIN overrides', () => {
  const previous = process.env.FFMPEG_BIN;
  try {
    process.env.FFMPEG_BIN = '/usr/local/bin/ffmpeg';
    assert.equal(resolveFfmpegBinary(), '/usr/local/bin/ffmpeg');

    process.env.FFMPEG_BIN = 'ffmpeg';
    assert.throws(() => resolveFfmpegBinary(), /absolute path/);

    delete process.env.FFMPEG_BIN;
    const resolved = resolveFfmpegBinary();
    assert.equal(typeof resolved, 'string');
    assert.ok(resolved.length > 0);
  } finally {
    if (previous === undefined) delete process.env.FFMPEG_BIN;
    else process.env.FFMPEG_BIN = previous;
  }
});
