// Runs the official Claude Code CLI locally. Sign-in stays inside Claude Code's
// own flow (claude.ai subscription), so no API key is needed or stored here.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let cachedPath = null;

function findClaude() {
  if (cachedPath && fs.existsSync(cachedPath)) return cachedPath;
  const candidates = [];
  if (process.env.CLAUDE_PATH) candidates.push(process.env.CLAUDE_PATH);

  // 1. On PATH
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).forEach(p => candidates.push(p));
  } catch (_) { /* not on PATH */ }

  // 2. Native installer location
  const home = os.homedir();
  candidates.push(path.join(home, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude'));

  // 3. Binary bundled with the Claude Code VS Code extension (newest first)
  const extDir = path.join(home, '.vscode', 'extensions');
  try {
    fs.readdirSync(extDir)
      .filter(d => d.startsWith('anthropic.claude-code-'))
      .sort().reverse()
      .forEach(d => candidates.push(path.join(extDir, d, 'resources', 'native-binary',
        process.platform === 'win32' ? 'claude.exe' : 'claude')));
  } catch (_) { /* no VS Code extensions */ }

  // Windows: only real executables (.cmd/.bat shims and extensionless npm shell scripts cannot be spawned).
  const usable = candidates.filter(p => fs.existsSync(p) && fs.statSync(p).isFile() &&
    (process.platform === 'win32' ? /\.exe$/i.test(p) : !/\.(cmd|bat)$/i.test(p)));
  cachedPath = usable[0] || null;
  return cachedPath;
}

function run(args, { input, timeoutMs = 180000, cwd } = {}) {
  const bin = findClaude();
  if (!bin) {
    return Promise.reject(new Error(
      'Claude Code CLI not found. Install Claude Code, or set CLAUDE_PATH to claude(.exe).'));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: cwd || os.tmpdir(), windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Claude timed out')); }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function authStatus() {
  const bin = findClaude();
  if (!bin) return { installed: false, loggedIn: false };
  try {
    const { stdout } = await run(['auth', 'status', '--json'], { timeoutMs: 30000 });
    const s = JSON.parse(stdout);
    return {
      installed: true,
      binary: bin,
      loggedIn: !!s.loggedIn,
      authMethod: s.authMethod || null,
      plan: s.planTier || s.subscriptionType || null,
      email: s.email || null,
      expiresAt: s.loginExpiresAt || null,
    };
  } catch (err) {
    return { installed: true, binary: bin, loggedIn: false, error: err.message };
  }
}

// Runs Claude Code's official sign-in (`claude auth login`) in the background.
// It opens the browser itself; we also capture the sign-in link so the UI can show
// it for copying, and pass a pasted code back to it when the page shows one.
const login = { running: false, url: null, message: '', error: null, child: null, startedAt: null };
const stripAnsi = s => String(s).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

function loginState() {
  const { child, ...rest } = login;
  return rest;
}

function startLogin() {
  if (login.running) return loginState();           // never open two sign-ins
  const bin = findClaude();
  if (!bin) throw new Error('Claude Code CLI not found.');
  Object.assign(login, { running: true, url: null, message: 'Starting sign-in…', error: null, startedAt: Date.now() });
  const child = spawn(bin, ['auth', 'login'], { windowsHide: true, cwd: os.tmpdir() });
  login.child = child;
  let out = '';
  const onData = d => {
    out += stripAnsi(d);
    const m = out.match(/https:\/\/\S+/g);
    if (m) login.url = m[m.length - 1];
    const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const last = (lines[lines.length - 1] || '').replace(/^paste code here if prompted\s*>?\s*/i, '').trim();
    if (!last) login.message = 'Waiting for you to finish signing in…';
    else if (/code|sign|login|success|error|invalid/i.test(last) && !/^https?:/.test(last)) login.message = last;
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', err => { Object.assign(login, { running: false, error: err.message, child: null }); });
  child.on('close', code => {
    Object.assign(login, { running: false, child: null });
    if (code !== 0 && !login.error) login.error = login.message || `Sign-in ended (code ${code}).`;
  });
  // Don't leave a forgotten sign-in waiting forever.
  setTimeout(() => { if (login.child === child) cancelLogin(); }, 15 * 60 * 1000);
  return loginState();
}

function submitLoginCode(code) {
  if (!login.running || !login.child) throw new Error('No sign-in in progress. Click Connect Claude first.');
  const clean = String(code || '').trim();
  if (!clean) throw new Error('Paste the code from the Claude page.');
  login.message = 'Checking code…';
  login.child.stdin.write(clean + '\n');
  return loginState();
}

function cancelLogin() {
  if (login.child) { try { login.child.kill(); } catch (_) {} }
  Object.assign(login, { running: false, child: null, message: 'Sign-in cancelled.' });
  return loginState();
}

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    memory: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'update', 'forget', 'ignore'] },
        id: { type: 'string' },
        key: { type: 'string' },
        value: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['action'],
    },
  },
  required: ['answer', 'memory'],
};

async function ask({ systemPrompt, prompt, model, cwd, schema }) {
  const args = [
    '-p',
    '--output-format', 'json',
    '--no-session-persistence',   // history lives in LocalAIData, not Claude Code
    '--tools', '',                // pure chat: no file or shell access
    '--setting-sources', '',      // ignore user/project Claude Code settings & hooks
    '--system-prompt', systemPrompt,
    '--json-schema', JSON.stringify(schema || RESPONSE_SCHEMA),
  ];
  if (model) args.push('--model', model);

  const { code, stdout, stderr } = await run(args, { input: prompt, cwd });
  let out;
  try { out = JSON.parse(stdout); } catch (_) {
    const msg = (stderr || stdout || '').trim();
    const e = new Error(msg || `Claude exited with code ${code}`);
    if (/log ?in|auth|not logged/i.test(msg)) e.needsLogin = true;
    throw e;
  }
  if (out.is_error) {
    const e = new Error(out.result || 'Claude returned an error');
    if (/log ?in|auth|401/i.test(String(out.result))) e.needsLogin = true;
    throw e;
  }
  let structured = out.structured_output;
  if (!structured) {
    try { structured = JSON.parse(out.result); } catch (_) { structured = { answer: String(out.result || ''), memory: { action: 'ignore' } }; }
  }
  return {
    structured,                              // full JSON (for custom schemas, e.g. the test runner)
    answer: structured.answer || '',
    memory: structured.memory || { action: 'ignore' },
    usage: {
      provider: 'claude',
      model: Object.keys(out.modelUsage || {})[0] || model || null,
      durationMs: out.duration_ms || null,
      inputTokens: (out.usage && (out.usage.input_tokens + (out.usage.cache_read_input_tokens || 0) + (out.usage.cache_creation_input_tokens || 0))) || null,
      outputTokens: (out.usage && out.usage.output_tokens) || null,
    },
  };
}

module.exports = { findClaude, authStatus, startLogin, submitLoginCode, cancelLogin, loginState, ask };
