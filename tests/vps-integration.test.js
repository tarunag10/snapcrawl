const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { PNG } = require('pngjs');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const exec = promisify(execFile);
const cli = path.join(__dirname, '..', 'dist', 'snapcrawl.js');
const mcp = path.join(__dirname, '..', 'dist', 'mcp-server.js');

test('built CLI and MCP: real screenshot, regression and MP4 on fictional loopback site', { timeout: 180000 }, async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcrawl-vps-'));
  let changed = false;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><html><style>body{margin:0;background:${changed ? '#a23142' : '#135658'};color:white;font:24px sans-serif}</style><body><h1>Fictional Meadow QA</h1><a href="/about">About</a></body></html>`);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  let client;
  t.after(async () => {
    try { if (client) await client.close(); }
    finally {
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/`;
  const write = (name, value) => fs.writeFileSync(path.join(cwd, name), JSON.stringify(value));
  const run = async (args, expected = 0) => {
    let result;
    try { result = await exec(process.execPath, [cli, ...args], { cwd, timeout: 90000 }); }
    catch (error) { assert.equal(error.code, expected, error.stderr || error.message); return error.stdout; }
    assert.equal(expected, 0, result.stdout);
    return result.stdout;
  };
  write('capture-config.json', {
    projectName:'Meadow QA', baseUrl, outputDir:'shots',
    browser:'chromium', browserChannel:'bundled', waitUntil:'load',
    scenarios:[{name:'home',file:'home.png', viewport:{width:640,height:480},fullPage:false,steps:[]}]
  });
  write('workflow-recorder.config.json', {
    projectName:'Meadow QA', baseUrl, outputDir:'videos',
    browser:'chromium', browserChannel:'bundled', viewport:{width:640,height:480},
    recording:{width:640,height:480,keepRawVideo:false}, crawl:{enabled:false},
    workflow:{enabled:false}, setupSteps:[{type:'wait',ms:300}]
  });
  client = new Client({name:'snapcrawl-fixture',version:'1.0.0'});
  // The SDK forwards only its safe default environment. Pass deployment
  // settings explicitly so the child uses the installed browser and sandbox.
  const env = Object.fromEntries(['PLAYWRIGHT_BROWSERS_PATH','SNAPCRAWL_CONTAINER','SNAPCRAWL_CHROMIUM_SANDBOX','FFMPEG_BIN']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const transport = new StdioClientTransport({command:process.execPath,args:[mcp],cwd,stderr:'pipe',env});
  await client.connect(transport);
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map(x=>x.name).sort(), ['snapcrawl_capture','snapcrawl_init','snapcrawl_record','snapcrawl_status']);
  const status = await client.callTool({name:'snapcrawl_status'});
  assert.match(status.content[0].text, /FOUND/);
  const capture = await client.callTool({name:'snapcrawl_capture',arguments:{timeoutMs:90000}});
  assert.notEqual(capture.isError, true, JSON.stringify(capture));
  if (process.env.SNAPCRAWL_CONTAINER === '1') assert.match(capture.content[0].text, /sandbox=enabled/);
  const shot = path.join(cwd,'shots','home.png');
  const png = PNG.sync.read(fs.readFileSync(shot));
  assert.deepEqual([png.width,png.height],[640,480]);
  assert.ok(fs.existsSync(path.join(cwd,'shots','report.html')));
  await run(['baseline','save','--dir','shots']);
  await run(['ci','--dir','shots','--threshold','0']);
  changed = true;
  await run(['ci','--dir','shots','--threshold','0'],1);
  await run(['diff','--dir','shots','--visual'],1);
  assert.ok(fs.existsSync(path.join(cwd,'shots','diff-report.html')));
  const overlays = fs.readdirSync(path.join(cwd,'shots','diff')).filter(x=>x.endsWith('.png'));
  assert.ok(overlays.length > 0);
  changed = false;
  // Generated overlays must not create spurious regressions.
  await run(['ci','--dir','shots','--threshold','0']);
  const record = await client.callTool({name:'snapcrawl_record',arguments:{timeoutMs:90000}});
  assert.notEqual(record.isError,true,JSON.stringify(record));
  const video = fs.readdirSync(path.join(cwd,'videos')).find(x=>x.endsWith('.mp4'));
  assert.ok(video);
  const probe = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',path.join(cwd,'videos',video)],{encoding:'utf8',timeout:10000}));
  const stream = probe.streams.find(x=>x.codec_type==='video');
  assert.equal(stream.codec_name,'h264');
  assert.deepEqual([stream.width,stream.height],[640,480]);
  assert.ok(Number(probe.format.duration)>0);
  assert.ok(fs.existsSync(path.join(cwd,'videos','artifacts','crawl.json')));
  t.diagnostic(`Verified 640x480 PNG, exact baseline pass, real changed-image failure, overlay, and H.264 MP4 (${probe.format.duration}s); Node ${process.version}; Playwright ${require('playwright/package.json').version}`);
});
