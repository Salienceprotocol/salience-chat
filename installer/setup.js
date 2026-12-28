// Salience Chat — AI bridge setup (per-user, no admin, no PowerShell).
//   node setup.js             install: copy bridge + extension to %LOCALAPPDATA%\Programs\LocalAIData-Salience
//   node setup.js --dev       register the bridge in this source folder (for development)
//   node setup.js --uninstall remove registration and installed files
// Registers the native messaging host for Chrome and Edge under HKCU only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const APP = 'Salience Chat';
const SLUG = 'LocalAIData-SalienceScoreV2';
const VERSION = '1.2.0';                              // keep in step with extension/manifest.json and bridge/host.js
const HOST = 'com.localaidata.salience_score_v2';
const SRC = path.resolve(__dirname, '..');
// Extension ids allowed to use the bridge: the dev id (fixed by the "key" in extension/manifest.json)
// and the Chrome Web Store id once it is known. See installer/extension-ids.json.
const IDS = (() => {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'extension-ids.json'), 'utf8')); } catch (_) {}
  const ok = v => typeof v === 'string' && /^[a-p]{32}$/.test(v);
  const bad = ['dev', 'store'].find(k => cfg[k] && !ok(cfg[k]));
  return { dev: ok(cfg.dev) ? cfg.dev : 'kfeggdmihjfehfcfnmgkglfdddpcceip', store: ok(cfg.store) ? cfg.store : '',
    error: bad ? `installer/extension-ids.json: "${bad}" is not a valid extension id (32 letters a-p).` : null };
})();
const STORE_URL = IDS.store ? `https://chromewebstore.google.com/detail/${IDS.store}` : '';
const LAD = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const INSTALL_DIR = path.resolve(process.env.LOCALAIDATA_SCORE_DIR || path.join(LAD, 'Programs', SLUG));
const SYS = path.join(process.env.WINDIR || 'C:\\Windows', 'System32');
const MODE = process.argv.includes('--uninstall') ? 'uninstall' : process.argv.includes('--dev') ? 'dev' : 'install';
const QUIET = process.argv.includes('--quiet');

const BROWSER_KEYS = [
  `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}`,
  `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST}`,
];
const UNINSTALL_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${SLUG}`;

function reg(args, { ignoreError } = {}) {
  const r = spawnSync(path.join(SYS, 'reg.exe'), args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 && !ignoreError) throw new Error(`Registry update failed: ${(r.stderr || '').trim()}`);
  return r.status === 0;
}

function message(text, title = APP) {
  console.log(text);
  if (QUIET) return;
  spawnSync(path.join(SYS, 'wscript.exe'), [path.join(__dirname, 'msg.vbs'), text, title], { windowsHide: false });
}

// Writes the native messaging manifest from bridge/<HOST>.template.json with this PC's real path.
// The generated <HOST>.json is a local file (it holds an absolute path); it is not shipped or committed.
function registerBridge(bridgeDir) {
  const manifestPath = path.join(bridgeDir, `${HOST}.json`);
  let tpl = {};
  try { tpl = JSON.parse(fs.readFileSync(path.join(bridgeDir, `${HOST}.template.json`), 'utf8')); } catch (_) {}
  const ids = [...new Set([IDS.dev, IDS.store].filter(Boolean))];
  fs.writeFileSync(manifestPath, JSON.stringify({
    name: HOST,
    description: tpl.description || `${APP} AI bridge`,
    path: path.join(bridgeDir, 'bridge.cmd'),
    type: 'stdio',
    allowed_origins: ids.map(id => `chrome-extension://${id}/`),
  }, null, 2));
  for (const key of BROWSER_KEYS) reg(['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
  return manifestPath;
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

function install() {
  try {
    fs.rmSync(INSTALL_DIR, { recursive: true, force: true });
  } catch (err) {
    throw new Error(`Could not replace the old version (${err.code}). Close Chrome and Edge, then run setup again.`);
  }
  copyDir(path.join(SRC, 'bridge'), path.join(INSTALL_DIR, 'bridge'));
  copyDir(path.join(SRC, 'extension'), path.join(INSTALL_DIR, 'extension'));
  copyDir(__dirname, path.join(INSTALL_DIR, 'installer'));
  // Bundled Node.js runtime for the bridge (setup itself runs on it).
  fs.mkdirSync(path.join(INSTALL_DIR, 'bridge', 'node'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(INSTALL_DIR, 'bridge', 'node', 'node.exe'));
  if (fs.existsSync(path.join(__dirname, 'node-LICENSE.txt'))) fs.copyFileSync(path.join(__dirname, 'node-LICENSE.txt'), path.join(INSTALL_DIR, 'bridge', 'node', 'LICENSE'));
  for (const f of ['README.md', 'PRIVACY.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(INSTALL_DIR, f));
  if (fs.existsSync(path.join(SRC, 'PRIVACY.md'))) fs.copyFileSync(path.join(SRC, 'PRIVACY.md'), path.join(INSTALL_DIR, 'extension', 'PRIVACY.md'));
  fs.rmSync(path.join(INSTALL_DIR, 'bridge', `${HOST}.json`), { force: true });   // rewritten below with this PC's path

  const manifestPath = registerBridge(path.join(INSTALL_DIR, 'bridge'));

  const set = (name, type, data) => reg(['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', data, '/f']);
  set('DisplayName', 'REG_SZ', APP);
  set('DisplayVersion', 'REG_SZ', VERSION);
  set('Publisher', 'REG_SZ', 'LocalAIData');
  set('InstallLocation', 'REG_SZ', INSTALL_DIR);
  set('UninstallString', 'REG_SZ', `"${path.join(SYS, 'wscript.exe')}" "${path.join(INSTALL_DIR, 'installer', 'uninstall.vbs')}"`);
  set('NoModify', 'REG_DWORD', '1');
  set('NoRepair', 'REG_DWORD', '1');

  console.log(`Installed to ${INSTALL_DIR}\nBridge manifest: ${manifestPath}`);
  if (STORE_URL) {
    if (!QUIET) spawn(path.join(process.env.WINDIR || 'C:\\Windows', 'explorer.exe'), [STORE_URL], { detached: true, stdio: 'ignore' }).unref();
    message(
      'The AI bridge is installed.\n\n' +
      'Last step: add Salience Chat to Chrome from the Chrome Web Store (opened for you):\n' +
      `   ${STORE_URL}\n\n` +
      'Then click the Salience Chat icon in the toolbar and connect Claude or ChatGPT.\n' +
      'Already added? Just click Retry in the extension.');
  } else {
    message(
      'The AI bridge is installed.\n\n' +
      'Last step: add the Salience Chat extension to Chrome from the Chrome Web Store, then click Retry in the extension.\n' +
      '(Developers: run "node installer/setup.js --dev" and load the extension folder unpacked.)');
  }
}

function dev() {
  const manifestPath = registerBridge(path.join(SRC, 'bridge'));
  console.log(`Development bridge registered for Chrome and Edge.\nManifest: ${manifestPath}\n` +
    `Load unpacked: chrome://extensions -> Developer mode -> Load unpacked -> ${path.join(SRC, 'extension')} (extension id ${IDS.dev})` +
    (IDS.store ? `\nAlso allowed: Chrome Web Store id ${IDS.store}` : ''));
}

function uninstall() {
  for (const key of BROWSER_KEYS) reg(['delete', key, '/f'], { ignoreError: true });
  reg(['delete', UNINSTALL_KEY, '/f'], { ignoreError: true });
  if (fs.existsSync(INSTALL_DIR)) {
    // This script may be running from INSTALL_DIR; delete it after we exit.
    spawn(path.join(SYS, 'cmd.exe'), ['/d', '/s', '/c', `"ping -n 3 127.0.0.1 >nul & rmdir /s /q "${INSTALL_DIR}""`],
      { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
  }
  console.log('Uninstalled the AI bridge.');
}

try {
  if (IDS.error && MODE !== 'uninstall') throw new Error(IDS.error);
  ({ install, dev, uninstall })[MODE]();
} catch (err) {
  message(`Setup failed:\n${err.message}`, `${APP} Setup`);
  process.exit(1);
}
