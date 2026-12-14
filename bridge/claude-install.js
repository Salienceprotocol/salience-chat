// Installs Claude Code the same way Anthropic's official install.cmd does
// (downloads.claude.ai -> SHA-256 check -> `claude.exe install`), but in Node, with
// progress, and without PowerShell or the very slow line-by-line findstr parsing.
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const BASE = 'https://downloads.claude.ai/claude-code-releases';

const status = { state: 'idle', percent: 0, message: '', version: null, error: null };
let running = null;

function get(url, { stream, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'LocalAIData-installer' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), { stream, redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Download failed (${res.statusCode}) for ${url}`)); }
      if (stream) return resolve(res);
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { body += d; }); res.on('end', () => resolve(body)); res.on('error', reject);
    }).on('error', reject);
  });
}

function set(state, message, extra = {}) {
  Object.assign(status, { state, message }, extra);
}

async function doInstall() {
  const platform = process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64';
  set('checking', 'Checking latest Claude Code version...', { percent: 0, error: null });

  const version = (await get(`${BASE}/latest`)).trim();
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error('Could not get a valid version from downloads.claude.ai. The service may be unreachable or not available in your region.');
  }
  const manifest = JSON.parse(await get(`${BASE}/${version}/manifest.json`));
  const entry = manifest.platforms && manifest.platforms[platform];
  if (!entry || !/^[a-f0-9]{64}$/i.test(entry.checksum)) throw new Error(`No Claude Code build for ${platform}.`);

  const dir = path.join(os.homedir(), '.claude', 'downloads');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `claude-${version}-${platform}.exe`);

  set('downloading', `Downloading Claude Code ${version}...`, { version });
  const res = await get(`${BASE}/${version}/${platform}/claude.exe`, { stream: true });
  const total = Number(res.headers['content-length']) || entry.size || 0;
  const hash = crypto.createHash('sha256');
  let got = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    res.on('data', chunk => {
      hash.update(chunk); got += chunk.length;
      if (total) status.percent = Math.floor((got / total) * 100);
      status.message = `Downloading Claude Code ${version}... ${(got / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB`;
    });
    res.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  });

  set('verifying', 'Verifying download (SHA-256)...', { percent: 100 });
  if (hash.digest('hex').toLowerCase() !== entry.checksum.toLowerCase()) {
    fs.rmSync(file, { force: true });
    throw new Error('Checksum verification failed. The download was corrupted; please try again.');
  }

  set('installing', 'Setting up Claude Code...');
  if (process.env.LOCALAIDATA_CLAUDE_DRYRUN) {   // tests: verify the download, don't install
    fs.rmSync(file, { force: true });
    return set('done', `Dry run: Claude Code ${version} downloaded and verified.`);
  }
  const log = [];
  const code = await new Promise((resolve, reject) => {
    const p = spawn(file, ['install', 'latest'], { windowsHide: true });
    p.stdout.on('data', d => log.push(String(d)));
    p.stderr.on('data', d => log.push(String(d)));
    p.on('error', reject);
    p.on('close', resolve);
  });
  setTimeout(() => fs.rm(file, { force: true }, () => {}), 1500);
  if (code !== 0) throw new Error('Claude Code setup failed: ' + log.join('').trim().slice(-400));
  set('done', `Claude Code ${version} installed.`);
}

// Starts the install once; later calls return the same run.
function installClaude() {
  if (!running) {
    running = doInstall()
      .catch(err => set('error', err.message, { error: err.message }))
      .finally(() => { running = null; });
  }
  return running;
}

module.exports = { installClaude, status };
