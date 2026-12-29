// Salience Chat — AI bridge (Claude + ChatGPT) (Chrome native messaging host).
// Chrome starts this when the extension connects and stops it when the extension
// disconnects. It only passes requests to the official Claude Code CLI or the official Codex CLI
// (sign-in and chat through the user's own Claude or ChatGPT plan, no API key). It stores nothing:
// all chats and memories live in the extension (IndexedDB).
//
// Protocol: each message is a 4-byte little-endian length + UTF-8 JSON.
//   request  { id, op, args }
//   response { id, ok: true, result } | { id, ok: false, error, needsLogin? }
console.log = console.info = console.error;          // stdout is reserved for the protocol

const claude = require('./claude');
const codex = require('./codex');
const installer = require('./claude-install');
const codexInstaller = require('./codex-install');

const VERSION = '1.2.2';                              // keep in step with extension/manifest.json and installer/setup.js (scripts/build-store.js checks)
const MAX_OUT = 1024 * 1024 - 1024;                   // Chrome's limit for host -> extension

function send(obj) {
  let body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_OUT) {
    body = Buffer.from(JSON.stringify({ id: obj.id, ok: false, error: 'Response too large for the bridge.' }), 'utf8');
  }
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

// Two AI providers, both used through their official CLI and the user's own plan:
//   claude  -> Claude Code (claude.ai subscription)
//   chatgpt -> Codex CLI (ChatGPT plan)
const PROVIDERS = { claude, chatgpt: codex };
const pick = a => {
  const p = (a && a.provider) || 'claude';
  if (typeof p !== 'string' || !Object.prototype.hasOwnProperty.call(PROVIDERS, p)) throw new Error(`Unknown AI provider: ${String(p).slice(0, 40)}`);
  return PROVIDERS[p];
};

// Input checks for ask. The model name ends up as a CLI argument, so it must look like a model id
// and may not start with "-" (it could otherwise be read as an option).
const MODEL_RE = /^[\w.:\[\]-]{1,80}$/;
const MAX_PROMPT = 400000;                            // characters (system prompt + prompt)
function checkAsk(a) {
  const model = a.model == null || a.model === '' ? undefined : a.model;
  if (model !== undefined && (typeof model !== 'string' || !MODEL_RE.test(model) || model.startsWith('-'))) throw new Error('Invalid model name.');
  const systemPrompt = typeof a.systemPrompt === 'string' ? a.systemPrompt : '';
  if (typeof a.prompt !== 'string' || !a.prompt) throw new Error('Empty prompt.');
  if (systemPrompt.length + a.prompt.length > MAX_PROMPT) {
    throw new Error(`Message too large for the bridge (${systemPrompt.length + a.prompt.length} characters, limit ${MAX_PROMPT}). Shorten it or start a new chat.`);
  }
  if (a.schema !== undefined && (a.schema === null || typeof a.schema !== 'object' || Array.isArray(a.schema))) throw new Error('Invalid response schema.');
  return { systemPrompt, prompt: a.prompt, model, schema: a.schema };
}
const NAMES = { claude: 'Claude Code', chatgpt: 'Codex CLI' };

const ops = {
  hello: () => ({ bridge: 'Salience Chat Bridge', version: VERSION, node: process.version,
    providers: Object.keys(PROVIDERS), claude: claude.findClaude(), codex: codex.findCodex() }),
  status: async () => {
    const [a, b] = await Promise.all([claude.authStatus(), codex.authStatus()]);
    return { auth: a, providers: { claude: a, chatgpt: b }, claudeInstall: installer.status, codexInstall: codexInstaller.status };
  },
  models: async a => (pick(a) === codex ? codex.models() : []),
  installClaude: () => { installer.installClaude(); return installer.status; },
  installCodex: () => { codexInstaller.installCodex(); return codexInstaller.status; },
  connect: async a => {
    const p = pick(a), name = (a && a.provider) || 'claude';
    const auth = await p.authStatus();
    if (!auth.installed) throw new Error(`${NAMES[name]} is not installed on this PC.`);
    if (auth.loggedIn && !(a && a.force)) return { started: false, auth };
    return { started: true, auth, login: p.startLogin() };
  },
  loginState: a => pick(a).loginState(),
  submitLoginCode: a => pick(a).submitLoginCode(a.code),
  cancelLogin: a => pick(a).cancelLogin(),
  ask: a => { const p = pick(a); return p.ask(checkAsk(a)); },
};

async function handle(msg) {
  const { id, op, args } = msg || {};
  try {
    if (!Object.prototype.hasOwnProperty.call(ops, op)) throw new Error(`Unknown bridge operation: ${op}`);
    if (args != null && (typeof args !== 'object' || Array.isArray(args))) throw new Error('Invalid arguments.');
    send({ id, ok: true, result: await ops[op](args || {}) });
  } catch (err) {
    send({ id, ok: false, error: err.message || String(err), needsLogin: !!err.needsLogin, modelNotInPlan: !!err.modelNotInPlan });
  }
}

let buf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) break;
    const raw = buf.subarray(4, 4 + len).toString('utf8');
    buf = buf.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(raw); } catch (_) { send({ id: null, ok: false, error: 'Bad JSON' }); continue; }
    handle(msg);
  }
});

// Extension closed the connection: stop any pending sign-in and exit.
process.stdin.on('end', () => { for (const p of Object.values(PROVIDERS)) { try { p.cancelLogin(); } catch (_) {} } process.exit(0); });
