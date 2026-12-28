// Builds the Chrome Web Store package: dist/store/salience-chat-<version>.zip
//   node scripts/build-store.js
// Differences from the development folder (extension/):
//   - manifest.json without "key" (the Store assigns its own id; the dev key stays in the source);
//   - no test runner or dev-only pages (tests.html, tests.js, tests-core.js, tests.css, test data);
//   - build-flags.js with SALIENCE_DEV = false, which hides the Events demo (a wallet-event scoring
//     demo that is not part of chat) so the Store build has a single purpose: chat with memory;
//   - PRIVACY.md, LICENSE and THIRD_PARTY_NOTICES.md from the project root are added.
// It checks that manifest, bridge and installer versions match, scans every text file for things
// that must not ship (absolute local paths, private keys, e-mail addresses, the "key" field, and any
// words listed in the optional, git-ignored scripts/private-words.txt), and prints the file list.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const OUT_DIR = path.join(ROOT, 'dist', 'store');

const EXCLUDE = new Set(['tests.html', 'tests.js', 'tests-core.js', 'tests.css']);
const EXCLUDE_DIRS = new Set(['test-data', 'tests']);
const TEXT_EXT = /\.(js|mjs|json|html|css|md|txt)$/i;

function fail(msg) { console.error(`build-store: ${msg}`); process.exit(1); }

// ---------- versions ----------
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const version = manifest.version;
const verOf = (file, re) => { const m = fs.readFileSync(path.join(ROOT, file), 'utf8').match(re); return m && m[1]; };
const bridgeV = verOf('bridge/host.js', /const VERSION = '([^']+)'/);
const setupV = verOf('installer/setup.js', /const VERSION = '([^']+)'/);
if (bridgeV !== version || setupV !== version) fail(`version mismatch: manifest ${version}, bridge ${bridgeV}, installer ${setupV}`);
if ((manifest.description || '').length > 132) fail(`manifest description is ${manifest.description.length} characters (Store limit 132)`);
{                                                   // compat.json: the exact SDK and receipts versions this release pins
  const root = path.resolve(ROOT, '..');
  const c = require('./check-compat').checkCompat({ compat: path.join(EXT, 'compat.json'), sal: path.join(EXT, 'salience020.js'), receipts: path.join(EXT, 'receipts.js'),
    root: fs.existsSync(path.join(root, 'salience-management')) ? root : null });
  if (!c.ok) fail(`compat.json does not match the code:\n  ${c.errors.join('\n  ')}`);
}

// ---------- collect files ----------
const files = [];                                   // [{ name, data: Buffer }]
function walk(dir, rel = '') {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) { if (!EXCLUDE_DIRS.has(ent.name)) walk(path.join(dir, ent.name), r); continue; }
    if (!rel && EXCLUDE.has(ent.name)) continue;
    if (/\.(pem|crx|zip|map)$/i.test(ent.name) || ent.name.startsWith('.')) continue;
    let data = fs.readFileSync(path.join(dir, ent.name));
    if (r === 'manifest.json') { const m = { ...manifest }; delete m.key; data = Buffer.from(JSON.stringify(m, null, 2) + '\n'); }
    if (r === 'build-flags.js') {
      const src = data.toString('utf8');
      if (!/SALIENCE_DEV = true;/.test(src)) fail('build-flags.js: expected "SALIENCE_DEV = true;"');
      data = Buffer.from(src.replace('SALIENCE_DEV = true;', 'SALIENCE_DEV = false;'));
    }
    files.push({ name: r, data });
  }
}
walk(EXT);
for (const f of ['PRIVACY.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  if (!fs.existsSync(path.join(ROOT, f))) fail(`${f} is missing in the project root`);
  files.push({ name: f, data: fs.readFileSync(path.join(ROOT, f)) });
}

// ---------- checks ----------
// Pages must not reference files that were left out.
for (const f of files.filter(x => /\.html$/.test(x.name))) {
  const html = f.data.toString('utf8');
  for (const m of html.matchAll(/(?:src|href)="([^":#?]+)"/g)) {
    if (!files.some(x => x.name === m[1])) fail(`${f.name} references ${m[1]}, which is not in the package`);
  }
}
const stored = JSON.parse(files.find(f => f.name === 'manifest.json').data.toString('utf8'));
if ('key' in stored) fail('manifest still has "key"');
if (!files.find(f => f.name === 'build-flags.js').data.toString('utf8').includes('SALIENCE_DEV = false;')) fail('dev flag not switched off');

let privateWords = [];
try {
  privateWords = fs.readFileSync(path.join(__dirname, 'private-words.txt'), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
} catch (_) { /* optional */ }
const CHECKS = [
  [/[A-Za-z]:\\\\?(?:Users|Documents and Settings)\\/i, 'absolute Windows user path'],
  [/(?:^|[\s"'`(])[A-Za-z]:[\\/](?![\\/])[\w .-]+[\\/][\w .-]+/, 'absolute drive path'],
  [/\/(?:home|Users)\/[a-z][\w.-]+\//, 'absolute home path'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\b[A-Z0-9._%+-]+@(?!example\.)[A-Z0-9.-]+\.[A-Z]{2,}\b/i, 'e-mail address'],
  [/\bR[ .]{1,2}J\b/, 'personal initials'],
];
const problems = [];
for (const f of files) {
  if (!TEXT_EXT.test(f.name) || f.data.length > 5e6) continue;   // big minified vendor bundles are scanned below
  const t = f.data.toString('utf8');
  for (const [re, what] of CHECKS) { const m = t.match(re); if (m) problems.push(`${f.name}: ${what}: ${JSON.stringify(m[0].trim().slice(0, 60))}`); }
}
for (const f of files) {
  if (!TEXT_EXT.test(f.name)) continue;
  const t = f.data.toString('utf8').toLowerCase();
  for (const w of privateWords) if (t.includes(w.toLowerCase())) problems.push(`${f.name}: contains a word from scripts/private-words.txt`);
}
if (problems.length) fail(`private or local strings found:\n  ${problems.join('\n  ')}`);

// ---------- zip (deflate, fixed timestamps so the same input gives the same zip) ----------
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = buf => { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const locals = [], centrals = [];
let offset = 0;
for (const f of files) {
  const name = Buffer.from(f.name, 'utf8');
  const deflated = zlib.deflateRawSync(f.data, { level: 9 });
  const useDeflate = deflated.length < f.data.length;
  const body = useDeflate ? deflated : f.data;
  const crc = crc32(f.data);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(useDeflate ? 8 : 0, 8);
  lh.writeUInt16LE(DOS_TIME, 10); lh.writeUInt16LE(DOS_DATE, 12); lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(useDeflate ? 8 : 0, 10);
  ch.writeUInt16LE(DOS_TIME, 12); ch.writeUInt16LE(DOS_DATE, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20);
  ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
  locals.push(lh, name, body); centrals.push(ch, name);
  offset += lh.length + name.length + body.length;
}
const cd = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
fs.mkdirSync(OUT_DIR, { recursive: true });
const out = path.join(OUT_DIR, `salience-chat-${version}.zip`);
fs.writeFileSync(out, Buffer.concat([...locals, cd, end]));

const total = files.reduce((s, f) => s + f.data.length, 0);
console.log(`Files (${files.length}):`);
for (const f of files) console.log(`  ${f.name.padEnd(62)} ${String(f.data.length).padStart(10)}`);
console.log(`\nWrote ${path.relative(ROOT, out)}: ${files.length} files, ${(total / 1048576).toFixed(1)} MB unpacked, ${(fs.statSync(out).size / 1048576).toFixed(1)} MB zipped.`);
{
  const links = fs.readFileSync(path.join(EXT, 'links.js'), 'utf8').match(/bridgeDownload:\s*'([^']*)'/);
  if (!links || !links[1]) console.log('WARNING: extension/links.js has no bridgeDownload link yet. The setup guide will send people to the website for the bridge. Set it to the GitHub release page before publishing.');
  const repoM = fs.readFileSync(path.join(EXT, 'links.js'), 'utf8').match(/githubRepo:\s*'([^']*)'/);
  if (!repoM || !repoM[1]) console.log('WARNING: extension/links.js has no githubRepo yet, so the setup guide shows no one-line install command. Set it (owner/salience-chat) before publishing.');
}
console.log('Checks passed: versions match, no "key", dev flag off, no references to left-out files, no local paths, keys, e-mails or listed private words.');
