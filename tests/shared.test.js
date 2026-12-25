const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  ensureDir,
  resolveUrl,
  sanitizeSegment,
  slugForUrl,
  compilePatterns,
  matchesFilters,
  isLikelyDocument,
  normalizeHref,
  sleep,
  runStep,
  collectPageLinks,
  buildPageSlug,
  pad,
  deepMerge,
} = require('../lib/shared');

test('resolveUrl expands cwd placeholders and normalises local paths', () => {
  assert.equal(resolveUrl('https://example.com/a', '/tmp/site'), 'https://example.com/a');
  assert.equal(resolveUrl('file:///tmp/site/index.html', '/tmp/site'), 'file:///tmp/site/index.html');
  assert.equal(resolveUrl('${cwd}/index.html', '/tmp/site'), 'file:///tmp/site/index.html');
  assert.equal(resolveUrl('my page.html', '/tmp/site'), 'file:///tmp/site/my%20page.html');
  assert.equal(resolveUrl('', '/tmp/site'), '');
});

test('sanitizeSegment and slugForUrl produce filesystem-safe slugs', () => {
  assert.equal(sanitizeSegment('  Hello, World!!  '), 'hello-world');
  assert.equal(sanitizeSegment('___'), '');
  assert.equal(sanitizeSegment('a'.repeat(120)).length, 80);
  assert.equal(slugForUrl('https://example.com/pricing?plan=pro'), 'pricing-plan-pro');
  assert.equal(slugForUrl('https://example.com/'), 'home');
  assert.equal(slugForUrl('not a url'), 'not-a-url');
});

test('compilePatterns ignores invalid regexes and matchesFilters applies include/exclude', () => {
  const compiled = compilePatterns(['/docs', '[invalid', null, '']);
  assert.equal(compiled.length, 1);
  assert.equal(compiled[0].test('/docs/intro'), true);

  assert.equal(matchesFilters('/docs/intro', compiled, []), true);
  assert.equal(matchesFilters('/blog', compiled, []), false);
  assert.equal(matchesFilters('/docs/intro', compiled, [/intro$/]), false);
  assert.equal(matchesFilters('/anything', [], []), true);
});

test('isLikelyDocument skips static assets and keeps extensionless pages', () => {
  assert.equal(isLikelyDocument(new URL('https://example.com/about')), true);
  assert.equal(isLikelyDocument(new URL('https://example.com/')), true);
  assert.equal(isLikelyDocument(new URL('https://example.com/style.css')), false);
  assert.equal(isLikelyDocument(new URL('https://example.com/photo.PNG')), false);
  assert.equal(isLikelyDocument(new URL('https://example.com/app.pdf')), false);
});

test('normalizeHref resolves, filters, and normalises candidate links', () => {
  const root = new URL('https://example.com/');
  const baseOptions = {
    sameOrigin: true,
    includeQuery: false,
    includePatterns: [],
    excludePatterns: compilePatterns(['/logout']),
  };

  assert.equal(normalizeHref('/about#team', root.href, root, baseOptions), 'https://example.com/about');
  assert.equal(normalizeHref('/search?q=a', root.href, root, baseOptions), 'https://example.com/search');
  assert.equal(
    normalizeHref('/search?q=a', root.href, root, { ...baseOptions, includeQuery: true }),
    'https://example.com/search?q=a'
  );
  assert.equal(normalizeHref('https://other.test/about', root.href, root, baseOptions), null);
  assert.equal(normalizeHref('https://other.test/about', root.href, root, { ...baseOptions, sameOrigin: false }), 'https://other.test/about');
  assert.equal(normalizeHref('/logout', root.href, root, baseOptions), null);
  assert.equal(normalizeHref('#anchor', root.href, root, baseOptions), null);
  assert.equal(normalizeHref('mailto:a@b.test', root.href, root, baseOptions), null);
  assert.equal(normalizeHref('javascript:void(0)', root.href, root, baseOptions), null);
  assert.equal(normalizeHref('/logo.png', root.href, root, baseOptions), null);
  assert.equal(normalizeHref('', root.href, root, baseOptions), null);
  assert.equal(normalizeHref(42, root.href, root, baseOptions), null);
});

test('normalizeHref keeps file URLs inside the root only', () => {
  const root = new URL('file:///tmp/site/index.html');
  const options = {
    sameOrigin: true,
    includeQuery: false,
    includePatterns: [],
    excludePatterns: [],
  };

  assert.equal(normalizeHref('about.html', root.href, root, options), 'file:///tmp/site/about.html');
  assert.equal(normalizeHref('../other/page.html', root.href, root, options), null);
  assert.equal(normalizeHref('https://example.com/about', root.href, root, options), null);
});

test('buildPageSlug and pad build deterministic capture filenames', () => {
  assert.equal(buildPageSlug(new URL('https://example.com/')), 'home');
  assert.equal(buildPageSlug(new URL('https://example.com/docs/getting-started/')), 'docs-getting-started');
  assert.equal(buildPageSlug(new URL('https://example.com/search?q=hello%20world&page=2')), 'search-q-hello-20world-page-2');
  assert.equal(pad(7, 3), '007');
  assert.equal(pad(1234, 3), '1234');
});

test('deepMerge merges nested objects and replaces arrays', () => {
  const base = { a: 1, nested: { x: 1, y: 2 }, list: [1, 2] };
  const merged = deepMerge(base, { nested: { y: 3 }, list: [9] });

  assert.deepEqual(merged, { a: 1, nested: { x: 1, y: 3 }, list: [9] });
  assert.deepEqual(base, { a: 1, nested: { x: 1, y: 2 }, list: [1, 2] });
  assert.deepEqual(deepMerge({ a: 1 }, {}), { a: 1 });
});

test('ensureDir creates nested directories and sleep resolves immediately for 0', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-shared-'));
  const nested = path.join(dir, 'a', 'b');
  ensureDir(nested);
  assert.equal(fs.statSync(nested).isDirectory(), true);
  await sleep(0);
  await sleep(-5);
});

function createMockPage() {
  const calls = [];
  const record = (name) => (...args) => {
    calls.push({ name, args });
    return Promise.resolve();
  };
  return {
    calls,
    goto: record('goto'),
    fill: record('fill'),
    click: record('click'),
    press: record('press'),
    check: record('check'),
    uncheck: record('uncheck'),
    evaluate: record('evaluate'),
    waitForTimeout: record('waitForTimeout'),
    waitForSelector: record('waitForSelector'),
    setViewportSize: record('setViewportSize'),
    context: () => ({ newPage: async () => createMockPage() }),
    $$eval: async (selector, fn) => fn([{ getAttribute: () => '/a' }, { getAttribute: () => null }]),
  };
}

test('runStep executes every supported step type against a page', async () => {
  const page = createMockPage();

  await runStep(page, { type: 'goto', url: 'https://example.com' });
  await runStep(page, { type: 'fill', selector: '#email', value: 'a@b.test' });
  await runStep(page, { type: 'click', selector: '#submit' });
  await runStep(page, { type: 'press', selector: '#email', key: 'Tab' });
  await runStep(page, { type: 'check', selector: '#agree' });
  await runStep(page, { type: 'check', selector: '#agree', value: false });
  await runStep(page, { type: 'scroll', y: 300 });
  await runStep(page, { type: 'wait', ms: 10 });
  await runStep(page, { type: 'waitForSelector', selector: '.ready', timeoutMs: 500 });
  await runStep(page, { type: 'evaluate', script: 'window.ready = true' });
  await runStep(page, { type: 'call', fn: 'run', args: [1] });
  await runStep(page, { type: 'setById', id: 'email', value: 'x' });
  await runStep(page, null);

  assert.deepEqual(
    page.calls.map((call) => call.name),
    [
      'goto',
      'fill',
      'click',
      'press',
      'check',
      'uncheck',
      'evaluate',
      'waitForTimeout',
      'waitForSelector',
      'evaluate',
      'evaluate',
      'evaluate',
    ]
  );
  assert.deepEqual(page.calls[0].args[1], { waitUntil: 'domcontentloaded' });
  assert.equal(page.calls[1].args[1], 'a@b.test');
  assert.equal(page.calls[3].args[1], 'Tab');
  assert.deepEqual(page.calls[6].args[1], { sx: 0, sy: 300 });
  assert.equal(page.calls[7].args[0], 10);
  assert.deepEqual(page.calls[8].args[1], { timeout: 500 });
});

test('runStep rejects unsupported step types', async () => {
  await assert.rejects(() => runStep(createMockPage(), { type: 'tap' }), /Unsupported step type: tap/);
});

test('collectPageLinks extracts non-empty anchor hrefs', async () => {
  assert.deepEqual(await collectPageLinks(createMockPage()), ['/a']);
});
