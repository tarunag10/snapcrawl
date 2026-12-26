const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  parseArgs,
  requireFields,
  resolveConfigPath,
  defaultViewportSet,
  workflowContent,
  sitemapUrls,
} = require('../scripts/capture-from-config');

test('capture parseArgs reads every supported flag with defaults', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.config, 'capture-config.json');
  assert.equal(defaults.workflow, true);
  assert.equal(defaults.htmlReport, true);
  assert.equal(defaults.parallel, 1);
  assert.equal(defaults.aiAnalyze, false);
  assert.equal(defaults.aiModel, 'gpt-4.1-mini');
  assert.equal(defaults.allowScriptSteps, false);

  const parsed = parseArgs([
    '--config', 'custom.json',
    '--timeout', '3000',
    '--output', 'shots',
    '--parallel', '4',
    '--ai-analyze',
    '--ai-model', 'gpt-4o',
    '--ai-limit', '12',
    '--allow-script-steps',
    '--no-workflow',
    '--no-html-report',
    '--unknown',
  ]);
  assert.equal(parsed.config, 'custom.json');
  assert.equal(parsed.timeout, 3000);
  assert.equal(parsed.outputDir, 'shots');
  assert.equal(parsed.parallel, 4);
  assert.equal(parsed.aiAnalyze, true);
  assert.equal(parsed.aiModel, 'gpt-4o');
  assert.equal(parsed.aiLimit, 12);
  assert.equal(parsed.allowScriptSteps, true);
  assert.equal(parsed.workflow, false);
  assert.equal(parsed.htmlReport, false);
});

test('requireFields demands baseUrl and crawl or scenarios', () => {
  assert.throws(() => requireFields({ crawl: { enabled: true } }), /baseUrl/);
  assert.throws(() => requireFields({ baseUrl: 'https://example.com' }), /at least one scenario/);
  assert.throws(
    () => requireFields({ baseUrl: 'https://example.com', crawl: { enabled: false }, scenarios: [] }),
    /at least one scenario/
  );
  assert.doesNotThrow(() => requireFields({ baseUrl: 'https://example.com', crawl: { enabled: true } }));
  assert.doesNotThrow(() => requireFields({
    baseUrl: 'https://example.com',
    scenarios: [{ file: 'home.png', viewport: { width: 800, height: 600 } }],
  }));
});

test('resolveConfigPath resolves relative paths and rejects invalid input', () => {
  assert.equal(resolveConfigPath('capture.json', '/tmp/project'), '/tmp/project/capture.json');
  assert.equal(resolveConfigPath('nested/capture.json', '/tmp/project'), '/tmp/project/nested/capture.json');
  assert.throws(() => resolveConfigPath('', '/tmp/project'), /Invalid config path/);
  assert.throws(() => resolveConfigPath(null, '/tmp/project'), /Invalid config path/);
  assert.throws(() => resolveConfigPath('a\0b', '/tmp/project'), /Invalid config path/);
});

test('defaultViewportSet provides desktop, social, and mobile captures', () => {
  const viewports = defaultViewportSet();
  assert.deepEqual(viewports.map((viewport) => viewport.name), ['desktop-full', 'social-1200x627', 'mobile']);
  assert.equal(viewports[0].fullPage, true);
  assert.equal(viewports[1].fullPage, false);
});

test('workflowContent renders generated files, sequence, and recreate command', () => {
  const content = workflowContent(
    { projectName: 'Demo', _configFile: 'configs/capture.json' },
    [
      { name: 'https://example.com/ [desktop-full]', file: '001-home-desktop-full.png', size: '1440x1800', url: 'https://example.com/' },
      { name: 'https://example.com/about [mobile]', file: '002-about-mobile.png', size: '430x932', url: 'https://example.com/about' },
    ],
    'crawl'
  );

  assert.match(content, /^# Demo Workflow/);
  assert.match(content, /Mode: crawl/);
  assert.match(content, /- `001-home-desktop-full\.png` \(1440x1800\)/);
  assert.match(content, /1\. https:\/\/example\.com\/ \[desktop-full\] — https:\/\/example\.com\//);
  assert.match(content, /node scripts\/capture-from-config\.js --config configs\/capture\.json/);
  assert.match(content, /## Notes/);
});

test('sitemapUrls reads loc entries from a local sitemap file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-sitemap-'));
  const sitemapPath = path.join(dir, 'sitemap.xml');
  fs.writeFileSync(sitemapPath, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset>',
    '<url><loc> https://example.com/ </loc></url>',
    '<url><loc>https://example.com/about</loc></url>',
    '</urlset>',
  ].join('\n'));

  const urls = await sitemapUrls(`file://${sitemapPath}`, new URL('https://example.com/'), dir);
  assert.deepEqual(urls, ['https://example.com/', 'https://example.com/about']);
});

test('capture rejects excessive parallelism and invalid action timeout before browser launch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-guard-'));
  try {
    fs.writeFileSync(path.join(dir, 'capture-config.json'), JSON.stringify({
      baseUrl: 'http://127.0.0.1:9/', crawl: { enabled: true }
    }));
    const script = path.join(__dirname, '..', 'scripts', 'capture-from-config.js');
    for (const [flag, value] of [['--parallel','5'],['--parallel','0'],['--parallel','1.5'],['--timeout','0'],['--timeout','120001'],['--timeout','NaN']]) {
      const result = require('node:child_process').spawnSync(process.execPath,[script,flag,value],{cwd:dir,encoding:'utf8',timeout:5000});
      assert.equal(result.status,1);
      assert.match(result.stderr,new RegExp(flag));
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
