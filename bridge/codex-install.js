// Installs the official OpenAI Codex CLI for this user, without npm.
// The Codex CLI is published by OpenAI on the npm registry as @openai/codex, with one package per platform
// (dist-tags win32-x64 / win32-arm64). We read that tag's metadata from registry.npmjs.org, download its
// tarball, check it against the registry's SHA-512 integrity value, and unpack it with Windows' own tar.exe
// into %LOCALAPPDATA%\SalienceScore\codex\<version>. codex.js finds it there (see managedCodex()).
// Nothing runs during the install: the files are only unpacked.
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REGISTRY = 'https://registry.npmjs.org/@openai/codex';
const TARBALL_PREFIX = 'https://registry.npmjs.org/@openai/codex/-/';
const SYS = path.join(process.env.WINDIR || 'C:\\Windows', 'System32');

const status = { state: 'idle', percent: 0, message: '', version: null, error: null };
let running = null;

function root() {
  const lad = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.resolve(process.env.LOCALAIDATA_CODEX_DIR || path.join(lad, 'SalienceScore', 'codex'));
}

// The codex.exe of the last completed install, or null.
function managedCodex() {
  try {
    const r = root();
    const cur = JSON.parse(fs.readFileSync(path.join(r, 'current.json'), 'utf8'));
    const exe = path.resolve(r, String(cur.exe || ''));
    if (!exe.startsWith(r + path.sep) || !/\.exe$/i.test(exe)) return null;
    return fs.existsSync(exe) ? exe : null;
  } catch (_) { return null; }
}

function get(url, { stream, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'SalienceChat-bridge', Accept: stream ? '*/*' : 'application/json' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        const next = new URL(res.headers.location, url);
        if (next.protocol !== 'https:') return reject(new Error('Refusing a non-HTTPS redirect.'));
        return resolve(get(next.toString(), { stream, redirects: redirects - 1 }));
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

function findExe(dir) {
  const vendor = path.join(dir, 'package', 'vendor');
  for (const triple of fs.existsSync(vendor) ? fs.readdirSync(vendor) : []) {
    for (const sub of ['bin', 'codex']) {               // current layout: vendor/<triple>/bin; older: vendor/<triple>/codex
      const exe = path.join(vendor, triple, sub, 'codex.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

async function doInstall() {
  if (process.platform !== 'win32') throw new Error('One-click Codex install is for Windows. Install it with "npm i -g @openai/codex".');
  const tag = process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64';
  set('checking', 'Checking the latest Codex CLI version...', { percent: 0, error: null, version: null });

  const meta = JSON.parse(await get(`${REGISTRY}/${tag}`));
  const dist = meta.dist || {};
  const version = String(meta.version || '');
  if (meta.name !== '@openai/codex' || !new RegExp(`^\\d+\\.\\d+\\.\\d+-${tag}$`).test(version)
      || typeof dist.tarball !== 'string' || !dist.tarball.startsWith(TARBALL_PREFIX)
      || typeof dist.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(dist.integrity)) {
    throw new Error('The npm registry returned unexpected data for the Codex CLI. Try again later.');
  }
  const shown = version.replace(`-${tag}`, '');

  const r = root();
  fs.mkdirSync(r, { recursive: true });
  const file = path.join(r, 'download.tgz');
  set('downloading', `Downloading Codex CLI ${shown}...`, { version: shown });
  const res = await get(dist.tarball, { stream: true });
  const total = Number(res.headers['content-length']) || 0;
  const hash = crypto.createHash('sha512');
  let got = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    res.on('data', chunk => {
      hash.update(chunk); got += chunk.length;
      if (total) status.percent = Math.floor((got / total) * 100);
      status.message = `Downloading Codex CLI ${shown}... ${(got / 1048576).toFixed(0)}${total ? ` of ${(total / 1048576).toFixed(0)}` : ''} MB`;
    });
    res.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  });

  set('verifying', 'Verifying download (SHA-512)...', { percent: 100 });
  if (`sha512-${hash.digest('base64')}` !== dist.integrity) {
    fs.rmSync(file, { force: true });
    throw new Error('Checksum verification failed. The download was corrupted; please try again.');
  }
  if (process.env.LOCALAIDATA_CODEX_DRYRUN) {      // tests: verify the download, don't unpack
    fs.rmSync(file, { force: true });
    return set('done', `Dry run: Codex CLI ${shown} downloaded and verified.`);
  }

  set('installing', 'Unpacking Codex CLI (about 500 MB)...');
  const dest = path.join(r, shown);
  const tmp = `${dest}.partial`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const log = [];
  const code = await new Promise((resolve, reject) => {
    const p = spawn(path.join(SYS, 'tar.exe'), ['-xzf', file, '-C', tmp], { windowsHide: true });
    p.stderr.on('data', d => log.push(String(d)));
    p.on('error', reject);
    p.on('close', resolve);
  });
  fs.rmSync(file, { force: true });
  if (code !== 0) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('Could not unpack the Codex CLI: ' + log.join('').trim().slice(-300)); }
  if (!findExe(tmp)) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('The Codex CLI package did not contain codex.exe.'); }

  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  const exe = findExe(dest);
  fs.writeFileSync(path.join(r, 'current.json'), JSON.stringify({ version: shown, exe: path.relative(r, exe) }, null, 2));
  // Remove older versions (a running codex.exe of an old version may hold its folder; that is retried next time).
  for (const d of fs.readdirSync(r)) {
    if (d !== shown && /^\d+\.\d+\.\d+/.test(d)) fs.rm(path.join(r, d), { recursive: true, force: true }, () => {});
  }
  set('done', `Codex CLI ${shown} installed.`);
}

// Starts the install once; later calls return the same run.
function installCodex() {
  if (!running) {
    running = doInstall()
      .catch(err => set('error', err.message, { error: err.message }))
      .finally(() => { running = null; });
  }
  return running;
}

module.exports = { installCodex, managedCodex, status, root };
