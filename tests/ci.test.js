const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { PNG } = require('pngjs');
const { listArtifactFiles, parseCiArgs, runCi } = require('../lib/ci');
const { saveBaseline } = require('../lib/diff');

function writePng(filePath, pixels) {
  const png = new PNG({ width: 2, height: 1 });
  pixels.forEach((pixel, index) => {
    const offset = index * 4;
    png.data[offset] = pixel[0];
    png.data[offset + 1] = pixel[1];
    png.data[offset + 2] = pixel[2];
    png.data[offset + 3] = pixel[3] ?? 255;
  });
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

test('parseCiArgs reads baseline, threshold, output, and flags', () => {
  const args = parseCiArgs([
    '--config', 'capture-config.json',
    '--baseline', 'baseline.json',
    '--dir', 'out',
    '--threshold', '2',
    '--skip-capture',
  ]);

  assert.equal(args.config, 'capture-config.json');
  assert.equal(args.baseline, 'baseline.json');
  assert.equal(args.outputDir, 'out');
  assert.equal(args.threshold, 2);
  assert.equal(args.skipCapture, true);
});

test('parseCiArgs rejects invalid threshold values', () => {
  assert.throws(() => parseCiArgs(['--threshold', 'abc']), /threshold/i);
  assert.throws(() => parseCiArgs(['--threshold', '-1']), /threshold/i);
  assert.throws(() => parseCiArgs(['--threshold']), /threshold/i);
});

test('listArtifactFiles returns screenshot files recursively', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-ci-files-'));
  fs.mkdirSync(path.join(dir, 'nested'));
  fs.writeFileSync(path.join(dir, 'home.png'), 'a');
  fs.writeFileSync(path.join(dir, 'nested', 'about.webp'), 'b');
  fs.writeFileSync(path.join(dir, 'report.html'), 'html');

  const files = listArtifactFiles(dir).map((file) => path.relative(dir, file)).sort();
  assert.deepEqual(files, ['home.png', 'nested/about.webp']);
});

test('runCi compares existing artifacts when capture is skipped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-ci-'));
  const outputDir = path.join(dir, 'out');
  fs.mkdirSync(outputDir);
  fs.writeFileSync(path.join(outputDir, 'home.png'), 'v1');

  saveBaseline({
    baselinePath: path.join(dir, 'baseline.json'),
    rootDir: outputDir,
    captures: [{ file: 'home.png' }],
  });

  assert.equal(runCi([
    '--skip-capture',
    '--baseline', 'baseline.json',
    '--dir', 'out',
  ], { cwd: dir, scriptPath: 'unused.js' }), 0);

  fs.writeFileSync(path.join(outputDir, 'home.png'), 'v2');
  assert.equal(runCi([
    '--skip-capture',
    '--baseline', 'baseline.json',
    '--dir', 'out',
  ], { cwd: dir, scriptPath: 'unused.js' }), 1);
});

test('runCi --visual writes diff overlays and respects the threshold', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-ci-visual-'));
  const outputDir = path.join(dir, 'out');
  fs.mkdirSync(outputDir);
  writePng(path.join(outputDir, 'home.png'), [[255, 255, 255], [0, 0, 0]]);

  saveBaseline({
    baselinePath: path.join(dir, 'baseline.json'),
    rootDir: outputDir,
    captures: [{ file: 'home.png' }],
  });

  writePng(path.join(outputDir, 'home.png'), [[255, 255, 255], [255, 0, 0]]);

  assert.equal(runCi([
    '--skip-capture',
    '--visual',
    '--baseline', 'baseline.json',
    '--dir', 'out',
  ], { cwd: dir, scriptPath: 'unused.js' }), 1);

  assert.equal(fs.existsSync(path.join(outputDir, 'diff', 'home.diff.png')), true);
  const html = fs.readFileSync(path.join(outputDir, 'ci-report.html'), 'utf8');
  assert.match(html, /diff\/home\.diff\.png/);
  assert.match(html, /1 changed pixels/);

  assert.equal(runCi([
    '--skip-capture',
    '--visual',
    '--baseline', 'baseline.json',
    '--dir', 'out',
    '--threshold', '1',
  ], { cwd: dir, scriptPath: 'unused.js' }), 0);
});
