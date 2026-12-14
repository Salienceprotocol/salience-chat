// Runs the official OpenAI Codex CLI locally, signed in with the user's ChatGPT plan.
// Same idea as claude.js: no API key is needed or stored here, and nothing is kept
// on disk (--ephemeral). The extension keeps all chats and memories.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const EXE = process.platform === 'win32' ? 'codex.exe' : 'codex';
const PLATFORM_DIR = { win32: 'windows-x86_64', darwin: process.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64', linux: process.arch === 'arm64' ? 'linux-aarch64' : 'linux-x86_64' }[process.platform];
let cachedPath = null;

function findCodex() {
  if (cachedPath && fs.existsSync(cachedPath)) return cachedPath;
  const candidates = [];
  if (process.env.CODEX_PATH) candidates.push(process.env.CODEX_PATH);

  // 1. On PATH
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['codex'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).forEach(p => candidates.push(p));
  } catch (_) { /* not on PATH */ }

  const home = os.homedir();
  // 2. npm global install (@openai/codex ships a native binary in vendor/)
  const npmRoot = process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules') : '/usr/local/lib/node_modules';
  try {
    const vendor = path.join(npmRoot, '@openai', 'codex', 'vendor');
    // current layout vendor/<triple>/bin/, older vendor/<triple>/codex/
    fs.readdirSync(vendor).forEach(t => candidates.push(path.join(vendor, t, 'bin', EXE), path.join(vendor, t, 'codex', EXE)));
  } catch (_) { /* not installed with npm */ }

  // 3. Installed by Salience Chat ("Install ChatGPT" in the panel, see codex-install.js)
  const managed = require('./codex-install').managedCodex();
  if (managed) candidates.push(managed);

  // 4. Binary bundled with the ChatGPT / Codex VS Code extension (newest first)
  try {
    const extDir = path.join(home, '.vscode', 'extensions');
    fs.readdirSync(extDir).filter(d => /^openai\.(chatgpt|codex)-/.test(d)).sort().reverse()
      .forEach(d => candidates.push(path.join(extDir, d, 'bin', PLATFORM_DIR || '', EXE)));
  } catch (_) { /* no VS Code extensions */ }

  const usable = candidates.filter(p => fs.existsSync(p) && fs.statSync(p).isFile() &&
    (process.platform === 'win32' ? /\.exe$/i.test(p) : !/\.(cmd|bat)$/i.test(p)));
  cachedPath = usable[0] || null;
  return cachedPath;
}

// Codex runs in an empty folder of its own, so it has no files to look at.
function workDir() {
  const d = path.join(os.tmpdir(), 'salience-score-codex');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function run(args, { input, timeoutMs = 180000 } = {}) {
  const bin = findCodex();
  if (!bin) return Promise.reject(new Error('Codex CLI not found. Click "Install ChatGPT" in the Salience Chat panel, or install it with "npm i -g @openai/codex".'));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: workDir(), windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('ChatGPT timed out')); }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input !== undefined ? input : '');
  });
}

// `codex login status` only reads the saved login. An expired login still says
// "Logged in", so ask() also reports needsLogin when the token cannot be refreshed.
let lastAuthError = null;
async function authStatus() {
  const bin = findCodex();
  if (!bin) return { installed: false, loggedIn: false };
  try {
    const { stdout, stderr } = await run(['login', 'status'], { timeoutMs: 30000 });
    const text = `${stdout}\n${stderr}`;
    const loggedIn = /logged in/i.test(text) && !/not logged in/i.test(text) && !lastAuthError;
    return {
      installed: true, binary: bin, loggedIn,
      authMethod: /chatgpt/i.test(text) ? 'chatgpt' : /api key/i.test(text) ? 'api_key' : null,
      expired: !!lastAuthError,
    };
  } catch (err) {
    return { installed: true, binary: bin, loggedIn: false, error: err.message };
  }
}

// `codex login` opens the browser and waits for the ChatGPT sign-in to come back
// to a local port. We also capture the link so the panel can show it.
const login = { running: false, url: null, message: '', error: null, child: null, startedAt: null };
const stripAnsi = s => String(s).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

function loginState() { const { child, ...rest } = login; return rest; }

function startLogin() {
  if (login.running) return loginState();
  const bin = findCodex();
  if (!bin) throw new Error('Codex CLI not found.');
  Object.assign(login, { running: true, url: null, message: 'Starting ChatGPT sign-in…', error: null, startedAt: Date.now() });
  const child = spawn(bin, ['login'], { windowsHide: true, cwd: workDir() });
  login.child = child;
  let out = '';
  const onData = d => {
    out += stripAnsi(d);
    const m = out.match(/https:\/\/auth\.openai\.com\/\S+/g) || out.match(/https:\/\/\S+/g);
    if (m) login.url = m[m.length - 1];
    if (/success/i.test(out)) login.message = 'Signed in.';
    else login.message = 'Waiting for you to finish signing in to ChatGPT in the browser…';
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', err => { Object.assign(login, { running: false, error: err.message, child: null }); });
  child.on('close', code => {
    Object.assign(login, { running: false, child: null });
    if (code === 0) { lastAuthError = null; modelCache = null; }   // new account: re-read its models
    else if (!login.error) login.error = `Sign-in ended (code ${code}).`;
  });
  setTimeout(() => { if (login.child === child) cancelLogin(); }, 15 * 60 * 1000);
  return loginState();
}

function submitLoginCode() { throw new Error('ChatGPT sign-in finishes in the browser; no code is needed.'); }

function cancelLogin() {
  if (login.child) { try { login.child.kill(); } catch (_) {} }
  Object.assign(login, { running: false, child: null, message: 'Sign-in cancelled.' });
  return loginState();
}

// Models the user's plan offers, as Codex lists them. Codex caches this list per
// login, so it is re-read after every sign-in and after a "not supported" error.
let modelCache = null;
async function models() {
  if (modelCache && modelCache.length) return modelCache;
  try {
    const { stdout } = await run(['debug', 'models'], { timeoutMs: 30000 });
    const d = JSON.parse(stdout);
    modelCache = (d.models || d).filter(m => m.visibility === 'list')
      .map(m => ({ id: m.slug, name: m.display_name || m.slug, description: m.description || '' }));
  } catch (_) { modelCache = []; }
  return modelCache;
}

// OpenAI structured output needs strict schemas: every property required and no
// extra keys. Optional fields become nullable; nulls are removed from the answer.
function strictSchema(s, required = true) {
  if (!s || typeof s !== 'object') return s;
  const out = { ...s };
  if (s.type === 'object' && s.properties) {
    const req = new Set(s.required || []);
    out.properties = {};
    for (const [k, v] of Object.entries(s.properties)) out.properties[k] = strictSchema(v, req.has(k));
    out.required = Object.keys(s.properties);
    out.additionalProperties = false;
  } else if (s.type === 'array' && s.items) {
    out.items = strictSchema(s.items, true);
  }
  if (!required) {
    out.type = [].concat(out.type, 'null');
    if (out.enum) out.enum = [...out.enum, null];
    delete out.minimum; delete out.maximum;           // not allowed next to null in strict mode
  }
  return out;
}

function dropNulls(v) {
  if (Array.isArray(v)) return v.map(dropNulls);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (x !== null) o[k] = dropNulls(x);
    return o;
  }
  return v;
}

const DEFAULT_SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' }, memory: { type: 'object', properties: { action: { type: 'string', enum: ['save', 'update', 'forget', 'ignore'] } }, required: ['action'] } },
  required: ['answer', 'memory'],
};

// Codex is a coding agent. Here it is used as plain chat, so every agent tool that can be switched off
// is switched off. Checked against codex-cli 0.177 (`codex exec --help`, `codex features list`):
//   - `--disable <feature>` for: shell_tool, unified_exec, shell_snapshot, code_mode_host (JS tool host),
//     view_image (reads image files), image_generation, apps, plugins, remote_plugin, hooks, multi_agent,
//     goals, sleep_tool, tool_suggest, browser_use, browser_use_external, in_app_browser, computer_use,
//     workspace_dependencies, skill_mcp_dependency_install;
//   - `-c web_search="disabled"`; `-c approval_policy="never"` (nothing can be escalated outside the
//     sandbox; a command that needs approval simply fails); `-c shell_environment_policy.inherit="none"`
//     (a command, if one still runs, gets no environment variables, so no tokens from the env);
//   - `-s read-only` sandbox, `--ignore-user-config` (no user MCP servers, profiles or tools),
//     `--ignore-rules`, `--ephemeral` (no session files), and the working folder is an empty temp folder.
// Residual risk (honest): Codex has no documented switch that removes ALL tools. In 0.177,
// `--disable unified_exec` is accepted but `codex features list` still reports it as enabled, so a
// shell-exec tool may remain available to the model. If the model decided to use it (for example
// because of a prompt injection in your stored chats), the read-only sandbox blocks writes and
// network, but it does NOT stop reading files your Windows account can read. The prompt tells the
// model not to run commands, and stored text is fenced as data (memory.js), but that is not a hard
// guarantee. Use Claude (Claude Code with all tools disallowed) if that matters to you.
const CODEX_FEATURES_OFF = ['shell_tool', 'unified_exec', 'shell_snapshot', 'code_mode_host', 'view_image', 'image_generation',
  'apps', 'plugins', 'remote_plugin', 'hooks', 'multi_agent', 'goals', 'sleep_tool', 'tool_suggest', 'browser_use',
  'browser_use_external', 'in_app_browser', 'computer_use', 'workspace_dependencies', 'skill_mcp_dependency_install'];

function execArgs({ schemaFile, model, effort }) {
  const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '-s', 'read-only', '--json', '--output-schema', schemaFile, '--color', 'never'];
  for (const f of CODEX_FEATURES_OFF) args.push('--disable', f);
  args.push('-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-c', 'shell_environment_policy.inherit="none"',
    '-c', `model_reasoning_effort="${/^(minimal|low|medium|high)$/.test(effort || '') ? effort : 'low'}"`);
  if (model) args.push('-m', model);
  args.push('-');
  return args;
}

async function ask({ systemPrompt, prompt, model, schema, effort }) {
  // Unique name per request (two requests in the same millisecond used to share one file).
  // Kept outside Codex's working folder, so that folder stays empty.
  const schemaDir = path.join(os.tmpdir(), 'salience-score-codex-schemas');
  fs.mkdirSync(schemaDir, { recursive: true });
  const schemaFile = path.join(schemaDir, `schema-${crypto.randomUUID()}.json`);
  fs.writeFileSync(schemaFile, JSON.stringify(strictSchema(schema || DEFAULT_SCHEMA)));
  const args = execArgs({ schemaFile, model, effort });
  const input = `# INSTRUCTIONS (follow these; do not run commands, read files or use any tool, just answer)\n${systemPrompt}\n\n# REQUEST\n${prompt}`;

  const started = Date.now();
  let res;
  try { res = await run(args, { input }); } finally { fs.rm(schemaFile, { force: true }, () => {}); }

  let text = null, usage = null, error = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let ev; try { ev = JSON.parse(line); } catch (_) { continue; }
    if (ev.type === 'item.completed' && ev.item && ev.item.type === 'agent_message') text = ev.item.text;
    if (ev.type === 'turn.completed') usage = ev.usage || null;
    if (ev.type === 'error' || ev.type === 'turn.failed') error = (ev.error && ev.error.message) || ev.message || 'ChatGPT returned an error';
  }
  if (error || text === null) {
    const msg = error || (res.stderr || '').trim().split(/\r?\n/).slice(-3).join(' ') || `Codex exited with code ${res.code}`;
    const e = new Error(msg);
    if (/not supported when using codex with a chatgpt account/i.test(msg)) { e.modelNotInPlan = true; modelCache = null; }
    else if (/log ?in|sign in|refresh|auth|401|unauthori/i.test(msg)) { e.needsLogin = true; lastAuthError = msg; }
    throw e;
  }
  lastAuthError = null;
  let structured;
  try { structured = dropNulls(JSON.parse(text)); } catch (_) { structured = { answer: text, memory: { action: 'ignore' } }; }
  return {
    structured,
    answer: structured.answer || '',
    memory: structured.memory || { action: 'ignore' },
    usage: {
      provider: 'chatgpt',
      model: model || null,
      durationMs: Date.now() - started,
      inputTokens: usage ? (usage.input_tokens || 0) : null,
      outputTokens: usage ? (usage.output_tokens || 0) : null,
    },
  };
}

module.exports = { findCodex, authStatus, startLogin, submitLoginCode, cancelLogin, loginState, models, ask, strictSchema, execArgs, CODEX_FEATURES_OFF };
