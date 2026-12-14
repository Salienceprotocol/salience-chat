// Builds dist/LocalAIData-SalienceChat-Setup.exe: one file that installs the AI bridge
// and the extension folder. Bundles this PC's node.exe as the bridge runtime and packs
// with IExpress (built into Windows). No PowerShell.   Run:  node installer/build.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'LocalAIData-SalienceChat-Setup.exe');
const BUILD = path.join(os.tmpdir(), 'LocalAIData-SalienceScore-build');
const SYS = path.join(process.env.WINDIR || 'C:\\Windows', 'System32');
const PKG = path.join(BUILD, 'payload', 'pkg');
const OUTER = path.join(BUILD, 'outer');

console.log('Staging files...');
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(PKG, { recursive: true });
fs.mkdirSync(OUTER, { recursive: true });
fs.mkdirSync(DIST, { recursive: true });

for (const d of ['bridge', 'extension', 'installer']) fs.cpSync(path.join(ROOT, d), path.join(PKG, d), { recursive: true });
fs.rmSync(path.join(PKG, 'bridge', 'com.localaidata.salience_score_v2.json'), { force: true });   // generated dev registration (has a local path)
fs.rmSync(path.join(PKG, 'installer', 'build.js'), { force: true });
for (const f of ['README.md', 'PRIVACY.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(PKG, f));
fs.copyFileSync(process.execPath, path.join(PKG, 'node.exe'));
// Node.js license for the exact version bundled (installer/node-LICENSE.txt, its version in node-LICENSE.version).
const licVer = fs.existsSync(path.join(__dirname, 'node-LICENSE.version')) ? fs.readFileSync(path.join(__dirname, 'node-LICENSE.version'), 'utf8').trim() : '';
if (licVer !== process.version) throw new Error(`installer/node-LICENSE.txt is for ${licVer || 'no version'}, but this build bundles Node.js ${process.version}. ` +
  `Download https://cdn.jsdelivr.net/gh/nodejs/node@${process.version}/LICENSE to installer/node-LICENSE.txt and put ${process.version} in installer/node-LICENSE.version.`);
console.log(`Bundled Node.js ${process.version}`);

let r = spawnSync(path.join(SYS, 'tar.exe'), ['-a', '-c', '-f', path.join(OUTER, 'payload.zip'), '-C', path.join(BUILD, 'payload'), 'pkg'], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('tar failed');
fs.writeFileSync(path.join(OUTER, 'setup.cmd'), fs.readFileSync(path.join(__dirname, 'setup.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'));

const sed = `[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=%DisplayLicense%
FinishMessage=%FinishMessage%
TargetName=%TargetName%
FriendlyName=%FriendlyName%
AppLaunched=%AppLaunched%
PostInstallCmd=%PostInstallCmd%
AdminQuietInstCmd=%AdminQuietInstCmd%
UserQuietInstCmd=%UserQuietInstCmd%
SourceFiles=SourceFiles
[Strings]
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=${OUT}
FriendlyName=LocalAIData Salience Chat Setup
AppLaunched=cmd /c setup.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
FILE0="setup.cmd"
FILE1="payload.zip"
[SourceFiles]
SourceFiles0=${OUTER}\\
[SourceFiles0]
%FILE0%=
%FILE1%=
`;
const sedPath = path.join(BUILD, 'setup.sed');
fs.writeFileSync(sedPath, sed.replace(/\n/g, '\r\n'), 'latin1');
fs.rmSync(OUT, { force: true });
console.log('Building installer with IExpress (takes a minute)...');
r = spawnSync(path.join(SYS, 'iexpress.exe'), ['/N', '/Q', sedPath], { stdio: 'inherit' });
if (!fs.existsSync(OUT)) throw new Error(`IExpress did not produce the installer (exit ${r.status})`);
console.log(`Built ${OUT} (${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB)`);

// One-line install (no .exe download): the same payload.zip, plus install.ps1 with this build's version, the
// payload's SHA-256 and its download URL on the GitHub release (repo from extension/links.js githubRepo).
const crypto = require('crypto');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8')).version;
const PAYLOAD_OUT = path.join(DIST, `salience-chat-bridge-${VERSION}-payload.zip`);
fs.copyFileSync(path.join(OUTER, 'payload.zip'), PAYLOAD_OUT);
const sha = crypto.createHash('sha256').update(fs.readFileSync(PAYLOAD_OUT)).digest('hex');
const linksSrc = fs.readFileSync(path.join(ROOT, 'extension', 'links.js'), 'utf8');
const repo = ((linksSrc.match(/githubRepo:\s*'([^']*)'/) || [])[1] || '').trim();
if (repo && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error(`extension/links.js githubRepo "${repo}" is not "owner/name"`);
const repoOrPlaceholder = repo || 'OWNER/salience-chat';
const payloadUrl = `https://github.com/${repoOrPlaceholder}/releases/download/v${VERSION}/${path.basename(PAYLOAD_OUT)}`;
const ps1 = fs.readFileSync(path.join(__dirname, 'install.ps1'), 'utf8')
  .split('__REPO__').join(repoOrPlaceholder).split('__VERSION__').join(VERSION)
  .split('__SHA256__').join(sha).split('__PAYLOAD_URL__').join(payloadUrl);
if (/__[A-Z0-9_]+__/.test(ps1)) throw new Error('install.ps1: a placeholder was not filled in');
fs.writeFileSync(path.join(DIST, 'install.ps1'), ps1.replace(/\r?\n/g, '\r\n'), 'utf8');
console.log(`Built ${PAYLOAD_OUT} (sha256 ${sha.slice(0, 12)}…) and ${path.join(DIST, 'install.ps1')}`);
if (!repo) console.log('WARNING: extension/links.js has no githubRepo yet. install.ps1 points to OWNER/salience-chat; set githubRepo and rebuild before releasing.');
