#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const {
  launchBrowser,
  ensureDir,
  resolveUrl,
  sanitizeSegment,
  slugForUrl,
  compilePatterns,
  normalizeHref,
  sleep,
  runStep,
  collectPageLinks,
  deepMerge,
} = require('../lib/shared');
const { loadJsonConfig, validateRecordConfig } = require('../lib/config');
const { safeJoin } = require('../lib/safety');
const { writeHtmlReport } = require('../lib/report');
const { applyAuth, buildContextOptions, describeAuthConfig } = require('../lib/auth');

const DEFAULT_CONFIG = {
  projectName: 'Universal Workflow Recorder',
  baseUrl: 'http://localhost:3000/',
  outputDir: 'output/workflow-recorder',
  browser: 'chromium',
  headless: true,
  waitUntil: 'domcontentloaded',
  viewport: {
    width: 1512,
    height: 982,
  },
  recording: {
    width: 1920,
    height: 1080,
    keepRawVideo: false,
  },
  crawl: {
    enabled: true,
    maxPages: 35,
    maxDepth: 4,
    sameOrigin: true,
    includeQuery: false,
    waitAfterLoadMs: 500,
    includePatterns: [],
    excludePatterns: ['/logout', '/signout', '/sign-out', '/delete', '/remove', '/destroy'],
  },
  workflow: {
    enabled: true,
    includeHoverSweep: true,
    scrollPerPage: true,
    scrollSteps: 4,
    perPagePauseMs: 500,
    actionPauseMs: 450,
    allowClicks: false,
    interactionLimitPerPage: 0,
    allowRiskyActions: false,
  },
  setupSteps: [],
};

const RISKY_WORDS = [
  'delete',
  'remove',
  'logout',
  'log out',
  'sign out',
  'signout',
  'destroy',
  'pay',
  'purchase',
  'buy',
  'checkout',
  'confirm',
  'submit',
  'publish',
  'transfer',
  'send',
  'upgrade',
  'unsubscribe',
  'cancel subscription',
  'reset',
  'drop database',
  'erase',
];

/* ------------------------------------------------------------------ */
/*  CLI                                                                */
/* ------------------------------------------------------------------ */

function printHelp() {
  console.log(`
Usage: node record-workflow.js [options]

Record a polished MP4 demo video by crawling a website, performing smart
interactions (hover, scroll, click exploration), and capturing everything
via Playwright's video recording.

Options:
  --config <path>      Config file path (default: workflow-recorder.config.json)
  --output <dir>       Override outputDir from config
  --base-url <url>     Override baseUrl from config
  --timeout <ms>       Default timeout for browser actions
  --allow-clicks       Allow automatic click exploration
  --allow-script-steps Allow evaluate/call setup steps from trusted configs
  --no-html-report     Skip generating report.html
  --headful            Show the browser window during recording
  --keep-raw-video     Keep the raw .webm file alongside the .mp4
  --help, -h           Show this help message
  `.trim());
}

function parseArgs(argv) {
  const args = {
    config: 'workflow-recorder.config.json',
    output: null,
    baseUrl: null,
    headful: false,
    keepRawVideo: false,
    timeout: null,
    allowClicks: false,
    allowScriptSteps: false,
    htmlReport: true,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }

    if (arg === '--config' && argv[i + 1]) {
      args.config = argv[i + 1];
      i += 1;
      continue;
    }

    if (arg === '--output' && argv[i + 1]) {
      args.output = argv[i + 1];
      i += 1;
      continue;
    }

    if (arg === '--base-url' && argv[i + 1]) {
      args.baseUrl = argv[i + 1];
      i += 1;
      continue;
    }

    if (arg === '--headful') {
      args.headful = true;
      continue;
    }

    if (arg === '--keep-raw-video') {
      args.keepRawVideo = true;
      continue;
    }

    if (arg === '--allow-clicks') {
      args.allowClicks = true;
      continue;
    }

    if (arg === '--allow-script-steps') {
      args.allowScriptSteps = true;
      continue;
    }

    if (arg === '--no-html-report') {
      args.htmlReport = false;
      continue;
    }

    if (arg === '--timeout' && argv[i + 1]) {
      args.timeout = Number(argv[i + 1]);
      i += 1;
      continue;
    }
  }

  return args;
}

/* ------------------------------------------------------------------ */
/*  Risky-action filter                                                */
/* ------------------------------------------------------------------ */

function looksRisky(label) {
  const normalized = String(label || '').toLowerCase();
  return RISKY_WORDS.some((word) => normalized.includes(word));
}

/* ------------------------------------------------------------------ */
/*  Workflow interactions                                               */
/* ------------------------------------------------------------------ */

async function scrollShowcase(page, config) {
  if (!config.workflow.scrollPerPage) return;

  const steps = Math.max(1, Number(config.workflow.scrollSteps || 4));
  const pause = Number(config.workflow.actionPauseMs || 400);

  const totalHeight = await page.evaluate(() =>
    Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)
  );
  const viewportHeight = page.viewportSize() ? page.viewportSize().height : 900;
  const maxY = Math.max(0, totalHeight - viewportHeight);

  for (let i = 1; i <= steps; i += 1) {
    const y = Math.round((i / steps) * maxY);
    await page.evaluate(
      (value) => window.scrollTo({ top: value, left: 0, behavior: 'smooth' }),
      y
    );
    await sleep(pause);
  }

  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'smooth' }));
  await sleep(pause);
}

async function hoverSweep(page, config) {
  if (!config.workflow.includeHoverSweep) return;

  const points = await page.evaluate(() => {
    const nodes = Array.from(
      document.querySelectorAll('a, button, [role="button"], input, textarea, [role="tab"]')
    );

    return nodes
      .slice(0, 18)
      .map((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) return null;
        return {
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          inView:
            r.bottom > 0 &&
            r.right > 0 &&
            r.left < window.innerWidth &&
            r.top < window.innerHeight,
        };
      })
      .filter(Boolean)
      .filter((item) => item.inView);
  });

  for (const point of points) {
    await page.mouse.move(point.x, point.y, { steps: 8 });
    await sleep(110);
  }
}

async function candidateInteractions(page) {
  return page.evaluate(() => {
    const selectors =
      'button, [role="button"], [role="tab"], [aria-expanded], details summary, [data-testid], [data-test]';
    const nodes = Array.from(document.querySelectorAll(selectors));

    const values = [];

    for (let idx = 0; idx < nodes.length; idx += 1) {
      const node = nodes[idx];
      const rect = node.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) continue;
      if (rect.bottom <= 0 || rect.right <= 0) continue;
      if (rect.left >= window.innerWidth || rect.top >= window.innerHeight) continue;

      const text = (
        node.innerText ||
        node.getAttribute('aria-label') ||
        node.getAttribute('title') ||
        ''
      ).trim();

      values.push({
        index: idx,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        text,
      });

      if (values.length >= 40) break;
    }

    return values;
  });
}

async function clickByPoint(page, point, actionPauseMs) {
  await page.mouse.move(point.x, point.y, { steps: 10 });
  await sleep(120);
  await page.mouse.click(point.x, point.y, { delay: 50 });
  await sleep(actionPauseMs);
}

async function exploreInteractionsOnPage(page, config, pageUrl) {
  if (!config.workflow.enabled) return [];
  if (!config.workflow.allowClicks) return [];

  const visitedActions = [];
  const cap = Math.max(0, Number(config.workflow.interactionLimitPerPage || 6));
  if (cap === 0) return visitedActions;

  const actionPauseMs = Number(config.workflow.actionPauseMs || 400);
  const allowRisky = Boolean(config.workflow.allowRiskyActions);
  const beforeUrl = page.url();

  let candidates = [];

  try {
    candidates = await candidateInteractions(page);
  } catch {
    return visitedActions;
  }

  for (const point of candidates) {
    if (visitedActions.length >= cap) break;

    const label = (point.text || '').slice(0, 160);
    if (!allowRisky && looksRisky(label)) {
      continue;
    }

    try {
      await clickByPoint(page, point, actionPauseMs);

      const afterUrl = page.url();
      const changedUrl = afterUrl !== beforeUrl;

      visitedActions.push({
        action: 'click',
        label,
        page: pageUrl,
        navigated: changedUrl,
      });

      if (changedUrl) {
        await page.goBack({ waitUntil: config.waitUntil || 'domcontentloaded' }).catch(() => null);
        await sleep(actionPauseMs);
      }
    } catch {
      // Continue exploring; workflow discovery should be resilient.
    }
  }

  return visitedActions;
}

/* ------------------------------------------------------------------ */
/*  Crawler                                                            */
/* ------------------------------------------------------------------ */

async function crawlSite(page, config, rootHref) {
  const crawl = config.crawl || {};
  const maxPages = Math.max(1, Number(crawl.maxPages || 30));
  const maxDepth = Math.max(0, Number(crawl.maxDepth || 4));
  const sameOrigin = crawl.sameOrigin !== false;
  const includeQuery = Boolean(crawl.includeQuery);
  const waitAfterLoadMs = Number(crawl.waitAfterLoadMs || 400);

  const includePatterns = compilePatterns(crawl.includePatterns);
  const excludePatterns = compilePatterns(crawl.excludePatterns);

  await page.goto(rootHref, { waitUntil: config.waitUntil || 'domcontentloaded' });
  if (waitAfterLoadMs > 0) {
    await page.waitForTimeout(waitAfterLoadMs);
  }

  const rootUrl = new URL(page.url());
  const queue = [{ href: rootUrl.href, depth: 0 }];
  const enqueued = new Set([rootUrl.href]);
  const visited = [];
  const visitedSet = new Set();
  const actionLog = [];

  while (queue.length > 0 && visited.length < maxPages) {
    const current = queue.shift();
    if (!current || visitedSet.has(current.href)) continue;

    try {
      await page.goto(current.href, { waitUntil: config.waitUntil || 'domcontentloaded' });
      await sleep(waitAfterLoadMs);
    } catch {
      continue;
    }

    visitedSet.add(current.href);
    visited.push({ url: current.href, depth: current.depth });
    console.log(`  [visit] ${current.href}`);

    await hoverSweep(page, config);
    await scrollShowcase(page, config);

    const pageActions = await exploreInteractionsOnPage(page, config, current.href);
    actionLog.push(...pageActions);

    await sleep(Number(config.workflow.perPagePauseMs || 450));

    if (current.depth >= maxDepth) {
      continue;
    }

    let hrefs = [];
    try {
      hrefs = await collectPageLinks(page);
    } catch {
      hrefs = [];
    }

    for (const href of hrefs) {
      const normalized = normalizeHref(href, current.href, rootUrl, {
        sameOrigin,
        includeQuery,
        includePatterns,
        excludePatterns,
      });

      if (!normalized) continue;
      if (visitedSet.has(normalized) || enqueued.has(normalized)) continue;

      enqueued.add(normalized);
      queue.push({ href: normalized, depth: current.depth + 1 });
    }
  }

  return { visited, actionLog };
}

/* ------------------------------------------------------------------ */
/*  FFmpeg conversion                                                  */
/* ------------------------------------------------------------------ */

function resolveFfmpegBinary() {
  if (process.env.FFMPEG_BIN) {
    if (process.env.FFMPEG_BIN.includes('\0') || !path.isAbsolute(process.env.FFMPEG_BIN)) {
      throw new Error('FFMPEG_BIN must be an absolute path to an executable');
    }
    return process.env.FFMPEG_BIN;
  }

  const check = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 10000 });
  if (check.status === 0) {
    return 'ffmpeg';
  }

  throw new Error('FFmpeg not found. Install FFmpeg with libx264 support or set FFMPEG_BIN.');
}

function convertWebmToMp4(sourceWebmPath, targetMp4Path) {
  const ffmpegBinary = resolveFfmpegBinary();

  const result = spawnSync(
    ffmpegBinary,
    [
      '-nostdin', '-y',
      '-i', sourceWebmPath,
      '-map', '0:v:0',
      '-map', '0:a?',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-threads', '2',
      '-crf', '22',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-c:a', 'aac',
      '-b:a', '160k',
      targetMp4Path,
    ],
    { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 }
  );

  if (result.status !== 0) {
    throw new Error(`FFmpeg conversion failed: ${result.stderr || result.stdout || 'unknown error'}`);
  }
}

/* ------------------------------------------------------------------ */
/*  Report                                                             */
/* ------------------------------------------------------------------ */

function reportMarkdown(config, crawlResult, outputMp4Path, startedAt, endedAt, rootHref) {
  const lines = [];
  lines.push(`# ${config.projectName || 'Workflow Recorder'} Run`);
  lines.push('');
  lines.push(`- Started: ${startedAt.toISOString()}`);
  lines.push(`- Finished: ${endedAt.toISOString()}`);
  lines.push(`- Base URL: ${rootHref}`);
  lines.push(`- Pages visited: ${crawlResult.visited.length}`);
  lines.push(`- Smart interactions: ${crawlResult.actionLog.length}`);
  lines.push(`- MP4 output: \`${outputMp4Path}\``);
  lines.push('');
  lines.push('## Visited Pages');

  crawlResult.visited.forEach((item, idx) => {
    lines.push(`${idx + 1}. ${item.url}`);
  });

  lines.push('');
  lines.push('## Interaction Highlights');
  if (crawlResult.actionLog.length === 0) {
    lines.push('- No clickable candidates were safely executed on this run.');
  } else {
    for (const entry of crawlResult.actionLog.slice(0, 80)) {
      const label = entry.label ? ` :: ${entry.label}` : '';
      lines.push(`- ${entry.page}${label}`);
    }
  }

  lines.push('');
  lines.push('## Re-run');
  lines.push('```bash');
  lines.push('npm run workflow:record');
  lines.push('```');
  lines.push('');

  return `${lines.join('\n')}\n`;
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  const startedAt = new Date();
  const args = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();

  const configPath = path.resolve(cwd, args.config);
  if (!fs.existsSync(configPath)) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  const loadedConfig = loadJsonConfig(configPath, { cwd });
  const config = deepMerge(DEFAULT_CONFIG, loadedConfig);

  if (args.baseUrl) config.baseUrl = args.baseUrl;
  if (args.output) config.outputDir = args.output;
  if (args.headful) config.headless = false;
  if (args.keepRawVideo) config.recording.keepRawVideo = true;
  if (args.allowClicks) {
    config.workflow.allowClicks = true;
    if (!config.workflow.interactionLimitPerPage) config.workflow.interactionLimitPerPage = 6;
  }

  if (!config.baseUrl) {
    throw new Error('Config requires `baseUrl`.');
  }
  validateRecordConfig(config, { cwd, allowScriptSteps: args.allowScriptSteps });

  const outputDir = config.outputDir
    ? safeJoin(cwd, config.outputDir, 'outputDir')
    : path.resolve(cwd, DEFAULT_CONFIG.outputDir);
  const artifactsDir = path.join(outputDir, 'artifacts');
  ensureDir(outputDir);
  ensureDir(artifactsDir);

  const recordingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-recorder-'));

  const timeout = args.timeout ?? 30000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000) {
    throw new Error('--timeout must be an integer from 1 to 120000 ms');
  }
  const browser = await launchBrowser(config);
  let context;
  let rawVideoPath;
  let crawlResult;
  let rootHref;

  try {
    context = await browser.newContext({
      ...buildContextOptions(config, { cwd }),
      viewport: {
        width: Number(config.viewport.width || 1512),
        height: Number(config.viewport.height || 982),
      },
      recordVideo: {
        dir: recordingDir,
        size: {
          width: Number(config.recording.width || 1920),
          height: Number(config.recording.height || 1080),
        },
      },
    });
    context.setDefaultTimeout(timeout);
    context.setDefaultNavigationTimeout(timeout);
    await applyAuth(context, config, { cwd });

    const page = await context.newPage();

    rootHref = resolveUrl(config.baseUrl, cwd);

    console.log(`\nRecording: ${config.projectName || 'workflow'}`);
    console.log(`  URL: ${rootHref}`);
    console.log('');

    await page.goto(rootHref, { waitUntil: config.waitUntil || 'domcontentloaded' });

    for (const step of config.setupSteps || []) {
      await runStep(page, step);
    }

    crawlResult =
      config.crawl && config.crawl.enabled !== false
        ? await crawlSite(page, config, page.url())
        : { visited: [{ url: page.url(), depth: 0 }], actionLog: [] };

    await sleep(600);

    // Playwright finalises the video file on context close, but the path
    // must be read while the page object is still alive.
    rawVideoPath = await page.video().path();
  } finally {
    if (context) await context.close().catch(() => null);
    await browser.close().catch(() => null);
  }

  const baseName = `${sanitizeSegment(config.projectName || 'workflow') || 'workflow'}-${slugForUrl(rootHref)}`;
  const mp4Path = path.join(outputDir, `${baseName}.mp4`);

  console.log('\nConverting to MP4...');
  try {
    convertWebmToMp4(rawVideoPath, mp4Path);
    if (config.recording.keepRawVideo) {
      const rawTarget = path.join(outputDir, `${baseName}.webm`);
      fs.copyFileSync(rawVideoPath, rawTarget);
    }
  } finally {
    fs.rmSync(recordingDir, { recursive: true, force: true });
  }

  const endedAt = new Date();
  const reportPath = path.join(artifactsDir, 'WORKFLOW_REPORT.md');
  fs.writeFileSync(
    reportPath,
    reportMarkdown(config, crawlResult, path.relative(cwd, mp4Path), startedAt, endedAt, rootHref),
    'utf8'
  );

  const crawlJsonPath = path.join(artifactsDir, 'crawl.json');
  fs.writeFileSync(crawlJsonPath, JSON.stringify(crawlResult, null, 2) + '\n', 'utf8');

  if (args.htmlReport) {
    const reportHtmlPath = path.join(outputDir, 'report.html');
    writeHtmlReport(reportHtmlPath, {
      projectName: config.projectName || 'Workflow Recorder',
      mode: 'record',
      captures: crawlResult.visited.map((item, index) => ({
        file: '',
        name: `${index + 1}. ${item.url}`,
        url: item.url,
        size: `depth ${item.depth}`,
      })),
      video: path.relative(outputDir, mp4Path),
      summary: {
        pages: crawlResult.visited.length,
        interactions: crawlResult.actionLog.length,
      },
      auth: describeAuthConfig(config),
    });
  }

  console.log(`\nDone! Output files:`);
  console.log(`  Video:    ${path.relative(cwd, mp4Path)}`);
  console.log(`  Report:   ${path.relative(cwd, reportPath)}`);
  console.log(`  Crawl:    ${path.relative(cwd, crawlJsonPath)}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_CONFIG,
  parseArgs,
  looksRisky,
  reportMarkdown,
  resolveFfmpegBinary,
  convertWebmToMp4,
};
