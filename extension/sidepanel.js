// Salience Chat side panel.
// Data: IndexedDB (db.js). Scoring: salience.js. Embeddings: embed.js. AI: the native bridge (Claude Code or Codex CLI).
const $ = sel => document.querySelector(sel);
const state = { sessionId: localStorage.getItem('sessionId') || null, busy: false, auth: null, bridge: null, loginActive: false,
  episode: null, whyId: null, viewGen: 0 };     // viewGen changes whenever the chat view switches (open / new / delete)
const sleep = ms => new Promise(r => setTimeout(r, ms));

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Tiny, safe markdown: escape first, then format.
function md(text) {
  let h = esc(text);
  h = h.replace(/```[a-z0-9]*\n?([\s\S]*?)```/gi, (_, code) => `<pre><code>${code}</code></pre>`);
  h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  h = h.replace(/(^|\n)#{1,4} ([^\n]+)/g, '$1<b>$2</b>');
  h = h.replace(/\n/g, '<br>');
  return h.replace(/<pre><code>([\s\S]*?)<\/code><\/pre>/g, (m, c) => `<pre><code>${c.replace(/<br>/g, '\n')}</code></pre>`);
}

const SRC_NAME = { chatgpt: 'ChatGPT', claude: 'Claude' };
const fmtDate = iso => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const fmtBytes = n => n == null ? '?' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const pct = x => `${Math.round((x || 0) * 100)}%`;

// ---------- salience display helpers ----------
// Chat and memory use formula 0.2.0 (ChatSal / Sal020). Records saved before v0.5 and the Events
// tab use the older six-signal formula (Salience). Every record says which one it is.
const is020 = f => !!f && ('importance' in f);
const SHORT020 = { relevance: 'Rel', importance: 'Imp', actionability: 'Act', affinity: 'Aff', novelty: 'Nov', persistence: 'Per' };
const keysOf = f => is020(f) ? Sal020.FACTORS : Salience.FACTORS;
const nameOf = k => ChatSal.PLAIN[k] || Salience.NAMES[k] || k;

function factorBars(f, notes) {
  return `<div class="fbars">${keysOf(f).map(k => `
    <span class="fb" title="${esc(nameOf(k))} ${f[k].toFixed(2)}${notes && notes[k] ? ' — ' + esc(notes[k]) : ''}">
      <em><span>${SHORT020[k] || k}</span><span>${f[k].toFixed(2)}</span></em><i><b style="width:${Math.round(f[k] * 100)}%"></b></i>
    </span>`).join('')}</div>`;
}

function factorTable(f, notes, contrib, rec) {
  const rows = keysOf(f).map(k => `
    <tr><td>${is020(f) ? '' : k + ' '}${esc(nameOf(k))}</td><td class="n">${f[k].toFixed(2)}</td><td class="n">+${(contrib[k] || 0).toFixed(3)}</td><td>${esc(notes[k] || '')}</td></tr>`).join('');
  const extra = rec && is020(f) ? `
    <tr><td>Freshness (decay)</td><td class="n">${rec.decay.toFixed(2)}</td><td class="n">×</td><td>${esc(notes.urgency || '')} · multiplies every factor except relevance</td></tr>
    <tr><td>Confidence</td><td class="n">${rec.confidence.toFixed(2)}</td><td class="n">—</td><td>${esc(notes.confidence || '')} · shown apart, not part of the score</td></tr>
    <tr><td>Risk</td><td class="n">${rec.risk.toFixed(2)}</td><td class="n">—</td><td>${esc((rec.flags || []).join('; ') || 'no risk flags')}${rec.risk >= 0.8 ? ' · blocked' : ''}</td></tr>` : '';
  return `<details class="why"><summary>why this score</summary><table class="notes">${rows}${extra}</table></details>`;
}

// Bars with plain-language names (memory cards and chat scores). For 0.2.0 records: the five
// standing factors, then freshness and trust lines; relevance is added only when you ask something.
function plainBars(f, notes, keys) {
  keys = keys || (is020(f) ? ChatSal.STANDING_KEYS : ['T', 'I', 'N', 'U', 'C']);
  return `<div class="pbars">${keys.map(k => `
    <div class="pb" title="${esc(ChatSal.HELP[k] || (notes && notes[k]) || '')}">
      <span class="pl">${esc(ChatSal.PLAIN[k] || Salience.PLAIN[k])}</span><i><b style="width:${Math.round((f[k] || 0) * 100)}%"></b></i><span class="pv">${(f[k] || 0).toFixed(2)}</span>
      <em>${esc(notes && notes[k] ? notes[k] : '')}</em>
    </div>`).join('')}</div>`;
}
function salExtras(rec) {
  if (!rec || !is020(rec.f)) return '';
  return `<p class="hint sx">Kind: <b>${esc(rec.kind)}</b> · Freshness ×${rec.decay.toFixed(2)} (${esc(rec.notes.urgency || '')}) · Trust ${rec.confidence.toFixed(2)}, shown apart${rec.flags && rec.flags.length ? ` · ⚠ ${esc(rec.flags.join('; '))}` : ''} · formula ${esc(rec.formula)} · ${esc(rec.hash)}</p>`;
}
const num = (x, d = 0) => (typeof x === 'number' && isFinite(x) ? x : d);
const salPill = (S, extra = '', lvl) => { S = num(S); lvl = ['high', 'medium', 'low'].includes(lvl) ? lvl : ChatSal.level(S); return `<button type="button" class="spill lvl-${lvl}" data-salt title="Click to see how this score was made">◉ Salience ${S.toFixed(2)} · ${lvl}${extra}</button>`; };

async function fillContext(det) {
  if (det.dataset.loaded) return;
  det.dataset.loaded = '1';
  const log = await DB.getRetrieval(det.dataset.rid);
  const box = det.querySelector('.ctxlist');
  if (!log) { box.innerHTML = '<p class="hint">Details not available.</p>'; return; }
  const sent = log.candidates.filter(c => c.included), out = log.candidates.filter(c => !c.included);
  const row = c => `<div class="crow ${c.included ? 'in' : 'out'}">
      <span class="cs">${c.S.toFixed(2)}</span><i class="cbar"><b style="width:${Math.round(c.S * 100)}%"></b></i>
      <span class="ct">${c.included ? '✓' : '✗'} <span class="ck">${c.kind === 'memory' ? 'memory' : 'past chat'}</span> ${esc(c.label.slice(0, 110))}
      <em>${esc(c.included ? (is020(c.f) ? `fits your question ${pct(c.f.relevance)} · ${c.itemKind || ''}` : `${Salience.PLAIN.R.toLowerCase()} ${pct(c.f.R)} · important ${pct(c.f.I)}`) : (c.reason || 'not sent'))}</em></span></div>`;
  box.innerHTML = (sent.length ? sent.map(row).join('') : '<p class="hint">Nothing from memory was needed.</p>') +
    (out.length ? `<div class="cout">Left out (${out.length})</div>${out.slice(0, 6).map(row).join('')}` : '') +
    `<button type="button" class="linkbtn" data-why="${esc(log.id)}">Full breakdown in Why →</button>`;
}

// ---------- status / connect (two AI providers) ----------
// Claude runs through Claude Code (claude.ai plan); ChatGPT through the Codex CLI
// (ChatGPT plan). Chats and memories stay here, so switching AI keeps everything.
const PROV = { claude: { name: 'Claude', tool: 'Claude Code' }, chatgpt: { name: 'ChatGPT', tool: 'Codex CLI' } };
const curModel = () => { const [p, ...m] = ($('#modelSel').value || 'claude:sonnet').split(':'); return { provider: PROV[p] ? p : 'claude', model: m.join(':') }; };
const curProv = () => curModel().provider;
state.expired = state.expired || {};

function provLabel(p, a) {
  if (!a) return state.bridgeError ? 'needs the AI bridge' : 'checking…';
  if (!a.installed) return p === 'claude' ? 'Claude Code not installed' : 'Codex CLI not installed';
  if (state.loginActive && state.loginProvider === p) return 'signing in…';
  if (a.loggedIn && !state.expired[p]) return `connected${a.plan ? ` · ${a.plan}` : ''}`;
  return state.expired[p] ? 'sign-in expired' : 'not signed in';
}

// ---------- AI on/off in this extension (does not sign out) ----------
function aiEnabled() {
  try { return { claude: true, chatgpt: true, ...JSON.parse(localStorage.getItem('aiEnabled') || '{}') }; } catch (_) { return { claude: true, chatgpt: true }; }
}
function applyAiEnabled() {
  const en = aiEnabled(), sel = $('#modelSel');
  sel.querySelectorAll('optgroup').forEach(g => { const p = g.id === 'gptGroup' ? 'chatgpt' : 'claude'; g.hidden = !en[p]; g.disabled = !en[p]; });
  if (!en[curProv()]) {                                      // current AI hidden: switch to the other one
    const other = Object.keys(PROV).find(p => en[p]);
    const opt = other && [...sel.options].find(o => o.value.startsWith(other + ':'));
    if (opt) { sel.value = localStorage.getItem(`model:${other}`) || opt.value; if (!sel.value) sel.value = opt.value; onModelChange(); }
  }
}

// Header pill (current AI) + one card per AI in Settings.
function renderProvChips() {
  const ps = state.providers || {}, cur = curProv(), en = aiEnabled();
  const a = ps[cur], ok = a && a.installed && a.loggedIn && !state.expired[cur];
  const { model } = curModel();
  $('#aiPillText').textContent = !state.providers ? 'AI offline' : ok ? `${PROV[cur].name}${model ? ' · ' + model.replace(/^gpt-/, '') : ''}` : `Connect ${PROV[cur].name}`;
  $('#aiPill').classList.toggle('warn', !!state.providers && !ok);
  const box = $('#provCards');
  if (!box) return;
  box.innerHTML = Object.keys(PROV).map(p => {
    const a = ps[p], ok = a && a.installed && a.loggedIn && !state.expired[p];
    const opts = [...$('#modelSel').querySelectorAll(`option[value^="${p}:"]`)]
      .map(o => `<option value="${esc(o.value)}"${o.value === (localStorage.getItem(`model:${p}`) || '') ? ' selected' : ''}>${esc(o.textContent.replace(/^[^·]*·\s*/, ''))}</option>`).join('');
    const action = !a ? '' : !a.installed ? (p === 'claude' ? '<button type="button" class="btn small" data-act="connect">Install Claude Code</button>' : '<button type="button" class="btn small" data-act="connect">Install ChatGPT</button>')
      : ok ? '<button type="button" class="btn small ghost" data-act="relogin">Sign in again</button>'
      : `<button type="button" class="btn small" data-act="connect">Connect ${PROV[p].name}</button>`;
    return `<div class="provcard ${ok ? 'ok' : 'off'} ${p === cur ? 'cur' : ''} ${en[p] ? '' : 'disabled'}" data-prov="${esc(p)}">
      <div class="pc-head"><span class="pd"></span><b>${PROV[p].name}</b><em>${esc(provLabel(p, a))}</em>
        ${p === cur ? '<span class="pc-cur">in use</span>' : ''}
        <label class="sw" title="Show this AI in the chat's model menu"><input type="checkbox" data-act="enable" ${en[p] ? 'checked' : ''}><span></span>Show in menu</label></div>
      <div class="pc-sub hint">via ${PROV[p].tool} · ${p === 'claude' ? 'your claude.ai plan' : 'your ChatGPT plan'}</div>
      ${p === 'chatgpt' ? '<div class="pc-sub hint">Note: Codex tools are switched off as far as Codex allows, but a read-only shell may remain, so ChatGPT could in theory read files on this PC.</div>' : ''}
      <div class="pc-row">
        <select data-act="model" title="Model to use for ${PROV[p].name}">${opts}</select>
        ${p === cur ? '' : `<button type="button" class="btn small ghost" data-act="use"${en[p] ? '' : ' disabled'}>Use for chat</button>`}
        ${action}
      </div>
    </div>`;
  }).join('');
}

async function refreshStatus() {
  const dot = $('#dot'), line = $('#authLine'), btn = $('#connectBtn');
  const p = curProv(), name = PROV[p].name;
  try {
    if (!state.bridge) state.bridge = await Bridge.call('hello', {}, 15000);
    const s = await Bridge.call('status', {}, 45000);
    $('#setupBox').classList.add('hidden');
    state.providers = s.providers || { claude: s.auth };
    const a = state.providers[p] || { installed: false, loggedIn: false };
    state.auth = a;
    renderProvChips();
    const ci = s[INSTALL[p].key] || {};
    line.title = '';
    if (BUSY.includes(ci.state)) {
      dot.className = 'dot warn';
      line.textContent = ci.message;
      btn.textContent = `Installing ${ci.percent || 0}%`; btn.disabled = true;
    } else if (!a.installed) {
      dot.className = 'dot bad';
      if (p === 'claude') {
        line.textContent = ci.state === 'error' ? `Claude Code install failed: ${ci.message}`
          : 'Claude Code is needed to connect. Click Install Claude Code (official download, about 400 MB).';
        btn.textContent = 'Install Claude Code'; btn.disabled = false;
      } else {
        line.textContent = ci.state === 'error' ? `Codex CLI install failed: ${ci.message}`
          : 'ChatGPT needs the official Codex CLI. Click Install ChatGPT (official OpenAI package, about 170 MB download).';
        btn.textContent = 'Install ChatGPT'; btn.disabled = false;
      }
    } else if (a.loggedIn && !state.expired[p]) {
      dot.className = 'dot ok';
      line.textContent = `Connected to ${name} locally${a.plan ? ` · ${a.plan} plan` : a.authMethod === 'chatgpt' ? ' · ChatGPT plan' : ''}`;
      line.title = a.email || '';
      btn.textContent = 'Connected'; btn.disabled = true;
    } else if (state.loginActive && state.loginProvider === p) {
      dot.className = 'dot warn';
      line.textContent = 'Signing in… finish in the browser tab, or use the link below.';
      btn.textContent = 'Signing in…'; btn.disabled = true;
    } else {
      dot.className = 'dot warn';
      line.textContent = state.expired[p] ? `${name} sign-in has expired. Sign in again.` : `Bridge ready. ${name} is not signed in yet.`;
      btn.textContent = `Connect ${name}`; btn.disabled = false;
    }
    state.status = s; state.bridgeError = null;
    renderGuide();
    return s;
  } catch (err) {
    state.auth = null; state.bridge = null; state.providers = null; state.status = null;
    state.bridgeError = err;
    renderGuide();
    renderProvChips();
    dot.className = 'dot bad';
    btn.textContent = 'Retry'; btn.disabled = false;
    if (Bridge.notInstalled(err)) {
      line.textContent = 'AI bridge not installed on this PC. (Your chats and memories are still here.)';
      $('#setupBox').classList.remove('hidden');
      $('#setupDetail').textContent = /forbidden/i.test(err.message)
        ? 'Details: a bridge is installed, but it does not accept this copy of the extension yet. Run the latest setup.'
        : `Details: ${err.message}`;
    } else {
      line.textContent = `AI bridge problem: ${err.message}`;
    }
    return null;
  }
}

// One-click install of the official CLI: Claude Code (Anthropic's installer) or the Codex CLI (OpenAI's npm
// package, downloaded and checked by the bridge). Then starts the sign-in.
const INSTALL = { claude: { op: 'installClaude', key: 'claudeInstall' }, chatgpt: { op: 'installCodex', key: 'codexInstall' } };
const BUSY = ['checking', 'downloading', 'verifying', 'installing'];
const installing = {};
async function installTool(p) {
  if (installing[p]) return;
  installing[p] = true;
  try {
    await Bridge.call(INSTALL[p].op);
    for (;;) {
      await sleep(1000);
      const s = await refreshStatus();
      const st = s && s[INSTALL[p].key] && s[INSTALL[p].key].state;
      if (!s || st === 'error') return;
      if (st === 'done' || s.providers[p].installed) break;
    }
  } catch (err) {
    $('#authLine').textContent = `Install failed: ${err.message}`;
    refreshStatus();
    return;
  } finally { installing[p] = false; }
  const s = await refreshStatus();
  if (s && s.providers[p].installed && !s.providers[p].loggedIn) connect(p);
}
const installClaudeCode = () => installTool('claude');

function showLoginBox(show, p) {
  state.loginActive = show;
  if (show) {
    state.loginProvider = p;
    $('#loginTitle').textContent = `Sign in to ${PROV[p].name}`;
    document.querySelectorAll('#loginBox .codeonly').forEach(el => el.classList.toggle('hidden', p !== 'claude'));
  }
  $('#loginBox').classList.toggle('hidden', !show);
  if (!show) { $('#loginUrl').value = ''; $('#loginCode').value = ''; $('#loginMsg').textContent = ''; }
}

function renderLogin(l) {
  if (l.url && $('#loginUrl').value !== l.url) $('#loginUrl').value = l.url;
  const msg = $('#loginMsg');
  msg.textContent = l.error || l.message || '';
  msg.classList.toggle('err', !!l.error || /doesn't look|invalid|error|failed/i.test(l.message || ''));
}

async function connect(p) {
  p = typeof p === 'string' ? p : curProv();
  if (!state.providers) return refreshStatus();
  const a = state.providers[p] || {};
  if (!a.installed) return installTool(p);
  if (state.loginActive) return;
  try {
    const r = await Bridge.call('connect', { provider: p, force: !!state.expired[p] }, 45000);
    if (!r.started) return refreshStatus();
    showLoginBox(true, p);
    renderLogin(r.login || {});
    $('#connectBtn').disabled = true; $('#connectBtn').textContent = 'Signing in…';
    renderProvChips();
    while (state.loginActive) {
      await sleep(1500);
      const l = await Bridge.call('loginState', { provider: p }).catch(() => null);
      if (l) renderLogin(l);
      if (!l || !l.running) {
        const ok = l && !l.error && /signed in|success/i.test(l.message || '');
        if (ok || !l || !l.error) delete state.expired[p];
        const s = await refreshStatus();
        if (s && s.providers[p] && s.providers[p].loggedIn && !(l && l.error)) { showLoginBox(false); if (p === 'chatgpt') loadGptModels(); return refreshStatus(); }
        $('#loginMsg').textContent = ((l && l.error) || 'Sign-in stopped.') + ` Click Connect ${PROV[p].name} in Settings to try again.`;
        $('#loginMsg').classList.add('err');
        state.loginActive = false;
        return refreshStatus();
      }
      if (p === 'claude') {
        const s = await refreshStatus();
        if (s && s.providers.claude.loggedIn) { showLoginBox(false); return refreshStatus(); }
      }
    }
  } catch (err) {
    $('#authLine').textContent = err.message;
    showLoginBox(false);
    refreshStatus();
  }
}

function useProvider(p, value) {
  const sel = $('#modelSel');
  const v = value || localStorage.getItem(`model:${p}`);
  const opt = [...sel.options].find(o => o.value.startsWith(p + ':'));
  sel.value = v && [...sel.options].some(o => o.value === v) ? v : opt.value;
  onModelChange();
}
$('#provCards').addEventListener('click', e => {
  const card = e.target.closest('[data-prov]'), b = e.target.closest('[data-act]');
  if (!card || !b) return;
  const p = card.dataset.prov, act = b.dataset.act;
  if (act === 'use') useProvider(p);
  else if (act === 'connect') connect(p);
  else if (act === 'relogin') { state.expired[p] = true; connect(p); }
});
$('#provCards').addEventListener('change', e => {
  const card = e.target.closest('[data-prov]'), el = e.target;
  if (!card) return;
  const p = card.dataset.prov;
  if (el.dataset.act === 'model') { localStorage.setItem(`model:${p}`, el.value); if (p === curProv()) useProvider(p, el.value); else renderProvChips(); }
  if (el.dataset.act === 'enable') {
    const en = aiEnabled(); en[p] = el.checked;
    if (!Object.values(en).some(Boolean)) { el.checked = true; return; }   // keep at least one AI
    localStorage.setItem('aiEnabled', JSON.stringify(en));
    applyAiEnabled(); renderProvChips();
  }
});
$('#aiPill').addEventListener('click', () => switchTab('settings'));

// ---------- theme: system | light | dark | black ----------
const THEMES = ['system', 'light', 'dark', 'black'];
function setTheme(t) {
  if (!THEMES.includes(t)) t = 'system';
  localStorage.setItem('theme', t);
  if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
  document.querySelectorAll('#themeSeg [data-theme-opt]').forEach(b => { b.classList.toggle('on', b.dataset.themeOpt === t); b.setAttribute('aria-checked', b.dataset.themeOpt === t); });
  $('#themeBtn').title = `Theme: ${t} (click to change)`;
}
$('#themeSeg').addEventListener('click', e => { const b = e.target.closest('[data-theme-opt]'); if (b) setTheme(b.dataset.themeOpt); });
$('#themeBtn').addEventListener('click', () => {
  const cur = localStorage.getItem('theme') || 'system';
  setTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
});
setTheme(localStorage.getItem('theme') || 'system');

function onModelChange() {
  const v = $('#modelSel').value, { provider } = curModel();
  localStorage.setItem('model', v); localStorage.setItem(`model:${provider}`, v);
  lockComposer();
  if (state.providers) refreshStatus(); else renderProvChips();
}

// Fill the ChatGPT list with the models this ChatGPT plan offers (current ones only).
// Codex lists models the signed-in plan may not allow; any model ChatGPT rejects is remembered and hidden.
const gptUnsupported = () => { try { return JSON.parse(localStorage.getItem('gptUnsupported') || '[]'); } catch (_) { return []; } };
async function loadGptModels() {
  let list = await Bridge.call('models', { provider: 'chatgpt' }, 40000).catch(() => []);
  const bad = gptUnsupported();
  list = list.filter(m => !bad.includes(m.id));
  if (!list.length) return;
  const keep = $('#modelSel').value;
  $('#gptGroup').innerHTML = '<option value="chatgpt:" title="The model Codex picks for your ChatGPT plan">ChatGPT · Default</option>' + list.map(m => `<option value="chatgpt:${esc(m.id)}" title="${esc(m.description)}">ChatGPT · ${esc(m.name)}</option>`).join('');
  if ([...$('#modelSel').options].some(o => o.value === keep)) $('#modelSel').value = keep;
  else if (keep.startsWith('chatgpt:')) { $('#modelSel').value = $('#gptGroup').firstElementChild.value; onModelChange(); }
  renderProvChips();
}

$('#copyUrlBtn').addEventListener('click', async () => {
  const url = $('#loginUrl').value;
  if (!url) return;
  try { await navigator.clipboard.writeText(url); } catch (_) { $('#loginUrl').select(); document.execCommand('copy'); }
  $('#copyUrlBtn').textContent = 'Copied';
  setTimeout(() => { $('#copyUrlBtn').textContent = 'Copy'; }, 1500);
});
$('#openUrlBtn').addEventListener('click', () => { const u = $('#loginUrl').value; if (/^https:\/\//.test(u)) chrome.tabs.create({ url: u }); });
$('#codeForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { renderLogin(await Bridge.call('submitLoginCode', { provider: state.loginProvider || 'claude', code: $('#loginCode').value })); $('#loginCode').value = ''; }
  catch (err) { $('#loginMsg').textContent = err.message; $('#loginMsg').classList.add('err'); }
});
$('#cancelLoginBtn').addEventListener('click', async () => {
  await Bridge.call('cancelLogin', { provider: state.loginProvider || 'claude' }).catch(() => {});
  showLoginBox(false);
  refreshStatus();
});

// ---------- chat ----------
// Which AI wrote a reply (older replies have no provider: they were Claude).
function aiName(m) {
  const u = (m.meta && m.meta.usage) || {};
  const p = PROV[u.provider] ? u.provider : 'claude';
  const raw = String(u.model || u.requested || '');
  const model = p === 'claude' ? raw.replace(/^claude-/, '').replace(/-\d.*$/, '') : raw;
  return `${PROV[p].name}${model ? ` · ${model}` : ''}`;
}
function renderMessage(m) {
  const el = document.createElement('div');
  el.className = `msg ${m.role}`;
  el.innerHTML = md(m.content);
  // Chat stays plain: scores and context details live in Memory → Chat scores.
  const mem = m.meta && m.meta.memory;
  const note = mem && { save: '✓ Saved to memory', update: '✓ Memory updated', forget: '✓ Removed from memory' }[mem.action];
  if (note) el.insertAdjacentHTML('beforeend', `<button type="button" class="memnote" data-gomem title="See the score in Memory">${note}</button>`);
  if (m.role === 'assistant' && m.meta && m.meta.usage) el.insertAdjacentHTML('beforeend', `<span class="aitag">${esc(aiName(m))}</span>`);
  if (m.role === 'assistant' && m.meta && m.meta.receipt && m.meta.retrievalId)
    el.insertAdjacentHTML('beforeend', `<button type="button" class="rcptchip" data-receipt="${esc(m.meta.retrievalId)}" title="What was sent to the AI for this answer, signed">Receipt · ${esc(Receipts.chipText(m.meta.receipt))}</button>`);
  return el;
}

function showMessages(messages) {
  const box = $('#messages');
  box.innerHTML = '';
  if (!messages.length) {
    box.innerHTML = window.EMPTY_CHAT || '<div class="empty">New session. Ask anything.</div>';
    return;
  }
  messages.forEach(m => box.appendChild(renderMessage(m)));
  box.scrollTop = box.scrollHeight;
}

// ---------- projects ----------
const projName = id => { const p = Projects.get(id); return p ? p.name : 'No project'; };
const projDot = id => { const p = Projects.get(id); return `<i class="pdot" style="background:${p ? esc(p.color) : 'var(--line-3)'}"></i>`; };
const scopeOptions = sel => [`<option value="">Global</option>`, ...Projects.list().map(p => `<option value="${esc(p.id)}"${p.id === sel ? ' selected' : ''}>${esc(p.name)}</option>`)].join('');

function renderProjSel() {
  const cur = Projects.current();
  $('#projSel').innerHTML = `<option value="">No project</option>` +
    Projects.list().map(p => `<option value="${esc(p.id)}"${p.id === cur ? ' selected' : ''}>${esc(p.name)}</option>`).join('') +
    `<option value="__new">+ New project…</option>`;
  $('#projSel').value = cur || '';
  const p = Projects.get(cur);
  $('#projSel').style.setProperty('--pc', p ? p.color : 'var(--line-3)');
  $('#memScope').innerHTML = scopeOptions(cur);
}

async function onProjSel(e) {
  const v = e.target.value;
  if (v === '__new') { renderProjSel(); switchTab('history'); return openProjForm(); }
  Projects.setCurrent(v || null);
  renderProjSel();
  const s = state.sessionId && await DB.getSession(state.sessionId);
  if (!s || (s.projectId || null) !== (v || null)) newChat();   // a chat lives in one project: start a new one there
}

function openProjForm(id) {
  const p = Projects.get(id);
  state.editProject = p ? p.id : null;
  $('#projFormTitle').textContent = p ? `Edit "${p.name}"` : 'New project';
  $('#projName').value = p ? p.name : '';
  $('#projInstr').value = p ? p.instructions : '';
  $('#projDelete').classList.toggle('hidden', !p);
  $('#projForm').classList.remove('hidden');
  $('#projName').focus();
}

async function saveProject(e) {
  e.preventDefault();
  try {
    const fields = { name: $('#projName').value, instructions: $('#projInstr').value };
    const p = state.editProject ? await Projects.update(state.editProject, fields) : await Projects.create(fields.name, fields.instructions);
    $('#projForm').classList.add('hidden');
    if (!state.editProject) { Projects.setCurrent(p.id); state.view = p.id; newChat(); switchTab('history'); }
    renderProjSel(); loadSessions();
  } catch (err) { alert(err.message); }
}

async function deleteProject() {
  const p = Projects.get(state.editProject);
  if (!p) return;
  const chats = (await DB.listSessions()).filter(s => s.projectId === p.id);
  const delChats = chats.length && confirm(`Delete project "${p.name}".\n\nAlso delete its ${chats.length} chat(s)?\nOK = delete the chats too · Cancel = keep them under "No project"`);
  if (!delChats && !confirm(`Delete project "${p.name}"? ${chats.length ? 'Its chats move to "No project". ' : ''}Its memories become global.`)) return;
  for (const s of chats) { if (delChats) await DB.deleteSession(s.id); else await DB.patchSession(s.id, { projectId: null }); }
  for (const m of (await DB.listMemories()).filter(m => m.projectId === p.id)) await DB.patchMemory(m.id, { projectId: null });
  await Projects.remove(p.id);
  if (delChats && chats.some(s => s.id === state.sessionId)) newChat();
  state.view = 'all'; $('#projForm').classList.add('hidden');
  renderProjSel(); loadSessions();
}

async function openSession(id) {
  const s = await DB.getSession(id);
  if (!s) return newChat();
  state.viewGen++;
  state.sessionId = s.id; localStorage.setItem('sessionId', s.id);
  Projects.setCurrent(s.projectId || null); renderProjSel();
  $('#sessionTitle').textContent = s.title;
  showMessages(s.messages);
  if (s.source) $('#messages').insertAdjacentHTML('afterbegin', `<div class="importnote">Imported from your ${esc(SRC_NAME[s.source] || s.source)} export${s.createdAt ? ` · started ${fmtDate(s.createdAt)}` : ''}. You can keep chatting here with Claude or ChatGPT.</div>`);
}

function newChat() {
  state.viewGen++;
  state.sessionId = null; localStorage.removeItem('sessionId');
  $('#sessionTitle').textContent = 'New chat';
  showMessages([]);
  switchTab('chat');
  $('#input').focus();
}

// Embed a stored message in the background (used later for past-conversation relevance).
async function embedMessage(m) {
  const vec = await Memory.embedText(m.content.slice(0, 1000));
  if (vec) await DB.setVector('messages', m.id, vec);
}

// One turn: score local context -> ask Claude or ChatGPT via the bridge -> store reply + memory change.
// sessionId is the chat that was open when the message was sent (null = start a new chat). The reply is
// stored there even if the user has switched chats meanwhile; if that chat was deleted, it is dropped.
async function chatTurn(text, model, provider = 'claude', sessionId = null, projectId = null) {
  let session = sessionId && await DB.getSession(sessionId);
  if (!session) session = { ...(await DB.createSession(projectId)), messages: [] };

  const ctx = await Memory.retrieve(session, text);
  const prompt = Memory.buildPrompt(ctx, text);
  const userMsg = await DB.addMessage(session.id, 'user', text);
  const earlier = session.messages.slice(-30);
  userMsg.sal = ChatSal.messageSalience(userMsg, earlier);
  await DB.patchMessage(userMsg.id, { sal: userMsg.sal });

  let result;
  try {
    result = await Bridge.call('ask', { provider, systemPrompt: Memory.SYSTEM_PROMPT, prompt, model, schema: Memory.RESPONSE_SCHEMA });
  } catch (err) {
    await DB.deleteMessage(userMsg.id);                      // don't keep a half turn
    if (!session.messages.length) await DB.deleteSession(session.id);
    throw err;
  }

  if (!(await DB.getSession(session.id))) return { dropped: true, sessionId: session.id };   // chat deleted while waiting
  // 1.2: signed context receipt for this answer (what was sent, what was left out and why). Never blocks the chat.
  let receiptRef = null;
  try {
    receiptRef = await Receipts.issueForTurn({ ctx, prompt, systemPrompt: Memory.SYSTEM_PROMPT, answer: result.answer, provider,
      model: (result.usage && result.usage.model) || model });
  } catch (err) { console.warn('receipt not issued:', err); }
  await DB.markUsed(ctx.memories.map(m => m.id));
  const memoryResult = await Memory.applyProposal(result.memory, session.id, session.projectId || null);
  if (session.projectId) Projects.touch(session.projectId);
  const reply = await DB.addMessage(session.id, 'assistant', result.answer, {
    usedMemories: ctx.memories.map(m => ({ id: m.id, key: m.key, S: m.S })),
    pastSnippets: ctx.pastSnippets.length,
    retrievalId: ctx.retrievalId,
    embeddings: ctx.embeddings,
    memory: memoryResult,
    usage: { provider, ...result.usage, requested: model },
    receipt: receiptRef,
  });
  reply.sal = ChatSal.messageSalience(reply, [...earlier, userMsg]);
  await DB.patchMessage(reply.id, { sal: reply.sal });
  embedMessage(userMsg).catch(() => {});
  embedMessage(reply).catch(() => {});
  return { session: await DB.getSession(session.id), reply, userMsg };
}

async function send(e) {
  e && e.preventDefault();
  const input = $('#input');
  const text = input.value.trim();
  if (!text || state.busy) return;
  if (!aiReady(curProv())) { lockComposer(); flashGuide(); return; }   // no chat until an AI is connected
  state.busy = true; $('#sendBtn').disabled = true;
  input.value = '';

  const box = $('#messages');
  if (box.querySelector('.empty')) box.innerHTML = '';
  const userEl = renderMessage({ role: 'user', content: text });
  box.appendChild(userEl);
  const typing = document.createElement('div');
  typing.className = 'msg assistant typing';
  const { provider, model } = curModel();
  typing.textContent = `Scoring memories, then asking ${PROV[provider].name}…`;
  box.appendChild(typing);
  box.scrollTop = box.scrollHeight;

  // Capture the chat at send time: the user may switch or delete chats while the AI is answering.
  const sentFrom = state.sessionId, gen = state.viewGen;
  const stillHere = () => state.viewGen === gen;
  try {
    const r = await chatTurn(text, model, provider, sentFrom, Projects.current());
    if (r.dropped) { typing.remove(); userEl.remove(); return; }
    if (!stillHere()) {                                    // stored in its own chat; the current view is left alone,
      if (state.sessionId === r.session.id) showMessages(r.session.messages);   // unless the user went back to that chat
      return;
    }
    state.sessionId = r.session.id; localStorage.setItem('sessionId', r.session.id);
    $('#sessionTitle').textContent = r.session.title;
    typing.replaceWith(renderMessage(r.reply));
    userEl.replaceWith(renderMessage(r.userMsg));
  } catch (err) {
    if (!stillHere()) {
      if (!input.value) input.value = text;                // the text is not lost
      if (err.needsLogin) state.expired[provider] = true;
      if (err.needsLogin || err.bridgeDown) refreshStatus();
      return;
    }
    const el = document.createElement('div');
    el.className = 'msg error';
    if (err.needsLogin) state.expired[provider] = true;
    el.textContent = err.modelNotInPlan ? `This model is not part of your ChatGPT plan. Pick "ChatGPT · Default" or another model from the menu. Your message is kept.`
      : err.needsLogin ? `${PROV[provider].name} is not signed in (or the sign-in expired). Open Settings → AI connections to connect it, or switch AI in the model menu. Your message is kept.`
      : err.bridgeDown ? `AI bridge not available: ${err.message}` : `${PROV[provider].name} error: ${err.message}`;
    typing.replaceWith(el);
    userEl.remove();                                       // the text goes back into the box
    input.value = text;
    if (err.modelNotInPlan) {
      const bad = gptUnsupported(); if (model && !bad.includes(model)) bad.push(model);
      localStorage.setItem('gptUnsupported', JSON.stringify(bad));
      $('#modelSel').value = 'chatgpt:'; onModelChange(); loadGptModels();
      el.textContent = `${model} is not part of your ChatGPT plan, so it was removed from the menu and ChatGPT · Default is selected. Press Enter to send again.`;
    }
    if (err.needsLogin || err.bridgeDown) refreshStatus();
  } finally {
    state.busy = false; $('#sendBtn').disabled = false; lockComposer();
    box.scrollTop = box.scrollHeight;
  }
}

// ---------- memory ----------
const catOptions = sel => DB.CATEGORIES.map(c => `<option value="${c}"${c === sel ? ' selected' : ''}>${c}</option>`).join('');
const impOptions = sel => [5, 4, 3, 2, 1].map(i => `<option value="${i}"${i === sel ? ' selected' : ''}>importance ${i}</option>`).join('');

// Memory tab has two views: saved memories, and the salience of each chat message (current chat).
function setMemView(v) {
  state.memView = v;
  document.querySelectorAll('#memSeg button').forEach(b => b.classList.toggle('on', b.dataset.mv === v));
  $('#memView').classList.toggle('hidden', v !== 'mem');
  $('#chatView').classList.toggle('hidden', v !== 'chat');
  $('#whyView').classList.toggle('hidden', v !== 'why');
  return v === 'chat' ? loadChatScores() : v === 'why' ? loadWhy() : loadMemories();
}

async function loadChatScores() {
  const box = $('#chatScores');
  let s = state.sessionId && await DB.getSession(state.sessionId);
  if (!s) { const last = (await DB.listSessions())[0]; s = last && await DB.getSession(last.id); }
  if (!s || !s.messages.length) { $('#chatScoresHead').textContent = ''; box.innerHTML = '<p class="hint">No chat yet. Send a message, then come back here.</p>'; return; }
  $('#chatScoresHead').innerHTML = `Chat: <b>${esc(s.title)}</b> · ${esc(projName(s.projectId))} · newest first`;
  box.innerHTML = [...s.messages].reverse().map(m => {
    const mem = m.meta && m.meta.memory;
    let decision = '';
    if (m.role === 'assistant') {
      decision = !mem || mem.action === 'ignore' ? '<div class="dec quiet">Nothing worth saving in this turn.</div>'
        : mem.action === 'save' ? `<div class="dec ok">✓ Saved to memory${mem.projectId ? ` (${esc(projName(mem.projectId))})` : ' (global)'}: <b>${esc(mem.key)}</b>${typeof mem.S === 'number' ? ` · salience ${mem.S.toFixed(2)} ≥ ${esc(mem.min)}` : ''}</div>`
        : mem.action === 'skipped' ? `<div class="dec quiet">✗ Not applied: <b>${esc(mem.key)}</b> · ${mem.because && mem.because !== 'below the save threshold' ? esc(mem.because) : `salience ${num(mem.S).toFixed(2)} &lt; ${esc(mem.min)}`}</div>`
        : mem.action === 'update' ? `<div class="dec ok">✓ Updated memory: <b>${esc(mem.key)}</b></div>`
        : mem.action === 'forget' ? `<div class="dec ok">✓ Removed from memory: <b>${esc(mem.key)}</b></div>`
        : `<div class="dec quiet">Memory change rejected: ${esc(mem.reason || '')}</div>`;
    }
    const ctx = m.meta && m.meta.retrievalId ? (() => {
      const n = Array.isArray(m.meta.usedMemories) ? m.meta.usedMemories.length : 0, k = num(m.meta.pastSnippets);
      return `<details class="ctx" data-rid="${esc(m.meta.retrievalId)}"><summary>What the AI saw: <b>${n}</b> ${n === 1 ? 'memory' : 'memories'} · <b>${k}</b> past ${k === 1 ? 'message' : 'messages'}</summary><div class="ctxlist"><p class="hint">Loading…</p></div></details>`;
    })() : '';
    return `<div class="card scard ${m.role}">
      <div class="scorehead"><span class="who">${m.role === 'user' ? 'You' : esc(aiName(m))}</span>${m.sal ? salPill(m.sal.S, '', m.sal.level) : '<span class="hint">not scored (older message)</span>'}<span class="hint when">${esc(fmtDate(m.ts))}</span></div>
      ${m.sal && m.sal.f ? `<div class="salbox hidden"><p class="hint">How much this message is worth keeping on its own. When you ask something later, <b>Fits your question</b> is added (it counts most) and the best items are sent to the AI.</p>${plainBars(m.sal.f, m.sal.notes)}${salExtras(m.sal)}</div>` : ''}
      <div class="v">${esc(m.content.length > 220 ? m.content.slice(0, 220) + '…' : m.content)}</div>
      ${decision}${ctx}
    </div>`;
  }).join('');
}

async function loadMemories() {
  const list = $('#memList');
  const mems = ChatSal.memoryStanding(await DB.listMemories())
    .map(r => Object.assign(r.mem, { _rec: r, _f: r.f, _notes: r.notes, _S: r.S })).sort((a, b) => b._S - a._S);
  if (!mems.length) { list.innerHTML = '<p class="hint">No memories yet. Tell the AI a preference, e.g. "Always write in British English".</p>'; return; }
  list.innerHTML = mems.map(m => `
    <div class="card memcard" data-id="${esc(m.id)}">
      <div class="scorehead">${salPill(m._S, '', m._rec.level)}<span class="chip quiet" title="Kind used by salience 0.2.0">${esc(m._rec.kind)}</span>${typeof m.salAtSave === 'number' ? `<span class="hint" title="Salience when it was saved (memories saved before v0.5 used the older formula)">at save ${m.salAtSave.toFixed(2)}</span>` : ''}</div>
      <div class="salbox hidden">${plainBars(m._f, m._notes)}${salExtras(m._rec)}<p class="hint">+ <b>Fits your question</b> is added when you ask something; it counts for 75% and never fades.</p></div>
      <div class="k">${esc(m.key)}</div>
      <div class="v">${esc(m.value)}</div>
      ${m.why ? `<div class="why">Why: ${esc(m.why)}</div>` : ''}
      <div class="memmeta">
        <select data-field="category" title="Category">${catOptions(m.category || 'fact')}</select>
        <select data-field="importance" title="Importance 1–5 from the AI. 1–2 = minor detail: stored as a short-lived kind">${impOptions(m.importance || 3)}</select>
        <select data-field="projectId" title="Where this memory applies" class="scope">${scopeOptions(m.projectId || '')}</select>
        <span class="chip quiet" title="Trust: shown next to salience, never part of it (formula 0.2.0)">trust ${pct(m._rec.confidence)} · ${esc(m.basis || m.source)}</span>
        <span class="chip quiet" title="New info: how different it is from older memories (word-pair overlap)">new info ${pct(m._rec.f.novelty)}</span>
        ${m.deadline ? `<span class="chip" title="Deadline (sent to the AI with the memory)">deadline ${esc(m.deadline)}</span>` : ''}
        ${m.vec ? '' : '<span class="chip quiet" title="Not embedded yet: relevance uses keywords only">no embedding</span>'}
      </div>
      <div class="sub">
        <span>${m.source === 'user' ? 'added by you' : 'proposed by AI'}</span>
        <span>updated ${fmtDate(m.updatedAt)}</span>
        <span>used ${num(m.uses)}×</span>
        ${m.history && m.history.length ? `<span title="${esc(m.history.map(h => h.value).join(' → '))}">${m.history.length} earlier value(s)</span>` : ''}
        <span class="actions">
          <button class="btn small ghost" data-act="edit">Edit</button>
          <button class="btn small danger" data-act="del">Delete</button>
        </span>
      </div>
    </div>`).join('');
}

async function memAction(e) {
  const pill = e.target.closest('[data-salt]');
  if (pill) { pill.closest('.card').querySelector('.salbox').classList.toggle('hidden'); return; }
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const card = btn.closest('.card');
  const id = card.dataset.id;
  if (btn.dataset.act === 'del') {
    if (!confirm('Delete this memory?')) return;
    await DB.deleteMemory(id);
  } else {
    const key = card.querySelector('.k').textContent;
    const value = prompt(`New value for "${key}"`, card.querySelector('.v').textContent);
    if (value === null || !value.trim()) return;
    await DB.upsertMemory({ id, key, value: value.trim(), why: 'edited by you', source: 'user', basis: 'user' });
    Memory.backfill().then(loadMemories).catch(() => {});
  }
  loadMemories();
}

async function memFieldChange(e) {
  const sel = e.target.closest('select[data-field]');
  if (!sel) return;
  const id = sel.closest('.card').dataset.id;
  const f = sel.dataset.field;
  await DB.patchMemory(id, { [f]: f === 'importance' ? Number(sel.value) : f === 'projectId' ? (sel.value || null) : sel.value });
}

async function addMemory(e) {
  e.preventDefault();
  const key = $('#memKey').value.trim(), value = $('#memValue').value.trim();
  if (!value) return;
  await DB.upsertMemory({ key: key || 'note', value, why: 'added by you', source: 'user', basis: 'user',
    category: $('#memCategory').value, importance: Number($('#memImportance').value), deadline: $('#memDeadline').value || null,
    projectId: $('#memScope').value || null });
  $('#memKey').value = ''; $('#memValue').value = ''; $('#memDeadline').value = '';
  loadMemories();
  Memory.backfill().then(loadMemories).catch(() => {});
}

// ---------- events ----------
function eventCtxBase() {
  return { objective: $('#evObjective').value.trim() || Events.DEFAULT_OBJECTIVE, minUsd: Number($('#evMinUsd').value) || 0 };
}

async function loadEpisode(ep, kind) {
  state.episode = { ...ep, kind };
  await DB.replaceEpisode('current', ep.events);
  localStorage.setItem('episodeMeta', JSON.stringify({ now: ep.now, wallets: ep.wallets, kind, seed: ep.seed }));
  await scoreEvents();
}

async function restoreEpisode() {
  if (state.episode) return;
  const meta = JSON.parse(localStorage.getItem('episodeMeta') || 'null');
  if (!meta) return;
  const events = await DB.listEpisode('current');
  if (events.length) state.episode = { ...meta, events };
}

async function scoreEvents() {
  const ep = state.episode;
  const list = $('#evList'), summary = $('#evSummary');
  if (!ep || !ep.events.length) { list.innerHTML = '<p class="hint">Load the demo episode, the counterfactual, or paste your own events.</p>'; summary.innerHTML = ''; return; }
  list.innerHTML = '<p class="hint">Scoring… (first run loads the local embedding model)</p>';

  const { objective, minUsd } = eventCtxBase();
  let qVec = null;
  try {
    const E = await window.EmbedReady;
    const missing = ep.events.filter(e => !e.vec);
    for (let i = 0; i < missing.length; i += 32) {
      const vecs = await E.embed(missing.slice(i, i + 32).map(e => e.text || ''));
      vecs.forEach((v, k) => { missing[i + k].vec = v; });
    }
    if (missing.length) await DB.replaceEpisode('current', ep.events);
    qVec = await E.embedOne(objective);
  } catch (_) { /* keyword-only scoring */ }

  const ctx = { now: ep.now || Date.now(), qTokens: Salience.tokens(objective), qVec, rules: { minUsd },
    history: Salience.buildEventHistory(ep.events, ep.wallets || []) };
  const ranked = Salience.rank(ep.events, Salience.eventFactors, ctx, Memory.getSettings().weights);
  state.ranked = ranked;

  const labelled = ranked.some(r => r.item.label);
  if (labelled && ep.kind === 'demo') {
    const s = Events.summarize(ranked);
    summary.innerHTML = `
      <div class="stat ${s.criticalInTop5 === s.critical ? 'ok' : 'badv'}"><b>${s.criticalInTop5}/${s.critical}</b>critical in top 5</div>
      <div class="stat ${s.importantInTop10 === s.important ? 'ok' : 'badv'}"><b>${s.importantInTop10}/${s.important}</b>critical + suspicious in top 10</div>
      <div class="stat ${s.auroc >= 0.9 ? 'ok' : 'badv'}"><b>${s.auroc.toFixed(2)}</b>AUROC important vs normal</div>
      <p class="hint" style="grid-column:1/-1">${qVec ? 'Relevance uses local embeddings + keywords.' : 'Embeddings unavailable: relevance uses keywords only.'} Demo labels are shown for checking only; the scorer does not read them. This demo data was written together with the scorer, so it illustrates it but is not independent proof.</p>`;
  } else if (ep.kind === 'cf') {
    summary.innerHTML = `<p class="hint" style="grid-column:1/-1">Same $1,000 transfer, one detail changed. Expected order: compromised &gt; unusual &gt; normal. ${qVec ? '' : '(keywords only)'}</p>`;
  } else summary.innerHTML = `<p class="hint" style="grid-column:1/-1">${ranked.length} events scored.${qVec ? '' : ' Embeddings unavailable: keywords only.'}</p>`;

  list.innerHTML = ranked.map((r, i) => `
    <div class="card">
      <div class="scorehead">
        <span class="rank">#${i + 1}</span><span class="score">S ${r.S.toFixed(3)}</span>
        ${r.item.label ? `<span class="lbl lbl-${esc(r.item.label)}">${esc(r.item.label.replace('_', ' '))}</span>` : ''}
        <span class="inc no">${esc(new Date(r.item.ts).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }))}</span>
      </div>
      <div class="v">${esc(r.item.text || `${r.item.type} ${r.item.amountUsd}`)}</div>
      ${factorBars(r.f, r.notes)}
      ${factorTable(r.f, r.notes, r.contrib)}
    </div>`).join('');
}

async function loadEventsTab() {
  await restoreEpisode();
  if (state.episode) scoreEvents();
  else $('#evList').innerHTML = '<p class="hint">Load the demo episode, the counterfactual, or paste your own events.</p>';
}

function pastedEvents() {
  const raw = JSON.parse($('#evPaste').value);
  const arr = Array.isArray(raw) ? raw : raw.events;
  if (!Array.isArray(arr) || !arr.length) throw new Error('Paste a JSON array of events, or {"wallets":[…],"events":[…]}.');
  const events = arr.map((e, i) => {
    if (!e.ts || isNaN(Date.parse(e.ts))) throw new Error(`Event ${i + 1}: "ts" must be a date/time.`);
    return { id: String(e.id || `pasted-${i + 1}`), ts: new Date(e.ts).toISOString(), type: e.type || 'transfer', chain: e.chain || '',
      asset: e.asset || '', amountUsd: Number(e.amountUsd) || 0, from: e.from || '', to: e.to || '',
      flags: Array.isArray(e.flags) ? e.flags.map(String) : [], source: e.source || 'onchain',
      text: String(e.text || `${e.type || 'transfer'} of $${e.amountUsd || 0} from ${e.from || '?'} to ${e.to || '?'}`), label: e.label };
  });
  const latest = Math.max(...events.map(e => Date.parse(e.ts)));
  return { now: latest + 10 * 60e3, wallets: Array.isArray(raw.wallets) ? raw.wallets : [], events };
}

// ---------- why (salience inspector) ----------
async function loadWhy(id) {
  const logs = await DB.listRetrievals(30);
  const sel = $('#whySel');
  if (!logs.length) {
    sel.innerHTML = ''; $('#whyMeta').textContent = '';
    $('#whyList').innerHTML = '<p class="hint">No replies scored yet. Send a chat message first.</p>';
    return;
  }
  const current = id || state.whyId || logs[0].id;
  state.whyId = current;
  sel.innerHTML = logs.map(l => `<option value="${esc(l.id)}"${l.id === current ? ' selected' : ''}>${esc(fmtDate(l.ts))} · ${esc(l.query.slice(0, 50))}</option>`).join('');
  const log = logs.find(l => l.id === current) || await DB.getRetrieval(current);
  if (!log) return;
  const inc = log.candidates.filter(c => c.included).length;
  const how = log.formula ? `formula <b>${esc(log.formula)}</b> · ${esc(log.hash)} · budgets ${log.budgets.memories} + ${log.budgets.past} tokens`
    : (() => { const w = log.weights || Salience.DEFAULT_WEIGHTS; return `older six-signal formula · weights ${Salience.FACTORS.map(k => `${k} ${(+w[k]).toFixed(2)}`).join(', ')}`; })();
  $('#whyMeta').innerHTML = `Message: <b>${esc(log.query.slice(0, 160))}</b><br>${inc} of ${log.candidates.length} candidates sent · relevance by ${log.embeddings ? 'embeddings + BM25 + keywords' : 'BM25 + keywords'} · ${how}`;
  $('#whyList').innerHTML = log.candidates.map(c => `
    <div class="card ${c.included ? '' : 'out'}">
      <div class="scorehead">
        <span class="score">S ${c.S.toFixed(3)}</span><span class="lbl">${esc(c.kind)}${c.itemKind ? ' · ' + esc(c.itemKind) : ''}</span>
        <span class="inc ${c.included ? 'yes' : 'no'}" title="${esc(c.reason || '')}">${c.included ? '✓ sent' : '✗ ' + esc(c.reason || 'not sent')}</span>
      </div>
      <div class="v">${esc(c.label)}</div>
      ${factorBars(c.f, c.notes)}
      ${factorTable(c.f, c.notes, c.contrib || {}, c)}
    </div>`).join('');
}

// ---------- history ----------
async function loadSessions() {
  const list = $('#sessList');
  const sessions = await DB.listSessions();
  const view = state.view || 'all';
  const count = id => sessions.filter(s => (s.projectId || null) === id).length;
  const chip = (v, label, n, dot) => `<button class="pchip ${view === v ? 'on' : ''}" data-view="${esc(v)}">${dot || ''}${esc(label)}<span>${n}</span></button>`;
  $('#projChips').innerHTML = chip('all', 'All chats', sessions.length) +
    Projects.list().map(p => chip(p.id, p.name, count(p.id), projDot(p.id))).join('') +
    chip('none', 'No project', count(null), projDot(null)) +
    `<button class="pchip add" data-view="__new">+ New project</button>`;

  const p = Projects.get(view);
  $('#projHead').innerHTML = p ? `
    <div class="projhead" style="--pc:${esc(p.color)}">
      <div class="ph-top">${projDot(p.id)}<b>${esc(p.name)}</b>
        <span class="actions"><button class="btn small" data-act="newin">+ New chat here</button><button class="btn small ghost" data-act="edit">Edit</button></span></div>
      <p class="hint">${p.instructions ? `Instructions: ${esc(p.instructions)}` : 'No instructions yet. Click Edit to tell the AI how to work in this project.'}</p>
    </div>` : '';

  renderImportDest();
  const q = ($('#sessSearch').value || '').trim().toLowerCase();
  let shown = view === 'all' ? sessions : sessions.filter(s => (s.projectId || null) === (view === 'none' ? null : view));
  if (q) shown = shown.filter(s => (s.title || '').toLowerCase().includes(q));
  $('#sessSearch').classList.toggle('hidden', !q && shown.length < 8);
  if (!shown.length) { list.innerHTML = `<p class="hint">${q ? 'No chat titles match.' : view === 'all' ? 'No saved chats yet.' : 'No chats here yet.'}</p>`; return; }
  const LIMIT = 200, more = shown.length - LIMIT;
  if (more > 0) shown = shown.slice(0, LIMIT);
  const moveOpts = cur => `<option value="">No project</option>` + Projects.list().map(x => `<option value="${esc(x.id)}"${x.id === cur ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  list.innerHTML = shown.map(s => `
    <div class="card click ${s.id === state.sessionId ? 'current' : ''}" data-id="${esc(s.id)}">
      <div class="k">${esc(s.title)}</div>
      <div class="sub">
        ${view === 'all' ? `<span class="ptag">${projDot(s.projectId)}${esc(projName(s.projectId))}</span>` : ''}
        ${s.source ? `<span class="srctag ${esc(s.source)}" title="Imported from your ${esc(SRC_NAME[s.source] || s.source)} export">${esc(SRC_NAME[s.source] || s.source)}</span>` : ''}
        <span>${num(s.messageCount)} messages</span><span>${esc(fmtDate(s.updatedAt))}</span>
        <span class="actions">
          <select class="move" data-act="move" title="Move to project">${moveOpts(s.projectId || '')}</select>
          <button class="btn small danger" data-act="del">Delete</button>
        </span>
      </div>
    </div>`).join('') + (more > 0 ? `<p class="hint">${more} more chats. Search the titles to find them.</p>` : '');
}

// ---- Import ChatGPT / Claude history (official data export, read on this PC) ----
function renderImportDest() {
  const sel = $('#hiDest'), keep = sel.options.length ? sel.value : '__auto';   // first render: new project per app
  sel.innerHTML = `<option value="__auto">New project per app (ChatGPT / Claude history)</option>` +
    Projects.list().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') + `<option value="">No project</option>`;
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
}
async function importHistory(file) {
  const msg = $('#hiMsg'), pick = $('#hiPick');
  const say = (html, bad) => { msg.innerHTML = html; msg.style.color = bad ? 'var(--bad)' : ''; };
  pick.disabled = true;
  try {
    say(`Reading ${esc(file.name)}…`);
    const got = await HistoryImport.readFile(file);
    const convs = got.conversations.filter(c => c.messages.length);
    if (!convs.length) throw new Error('No chats found in this file. Use conversations.json from a ChatGPT or Claude.ai export.');
    const dest = $('#hiDest').value, total = { added: 0, updated: 0, skipped: 0, messages: 0 };
    const bySource = {};
    for (const c of convs) (bySource[c.source] = bySource[c.source] || []).push(c);
    for (const [src, list] of Object.entries(bySource)) {
      let projectId = dest === '__auto' ? null : dest || null;
      if (dest === '__auto') {
        const name = `${SRC_NAME[src] || src} history`;
        projectId = (Projects.list().find(p => p.name === name) || await Projects.create(name,
          `Chats imported from my ${SRC_NAME[src] || src} export.`)).id;
      }
      const r = await DB.importConversations(list, { projectId, onProgress: (n, of) => say(`Importing ${SRC_NAME[src] || src} chats… ${n} / ${of}`) });
      for (const k in total) total[k] += r[k];
    }
    const names = Object.keys(bySource).map(k => SRC_NAME[k] || k).join(' + ');
    say(`<b>Done.</b> ${names}: ${total.added} new chats, ${total.updated} updated, ${total.skipped} already here · ${total.messages} messages.`);
    if (dest === '__auto' && Object.keys(bySource).length === 1) state.view = Projects.list().find(p => p.name === `${names} history`)?.id || 'all';
    else state.view = dest === '__auto' ? 'all' : dest || 'none';
    await loadSessions();
  } catch (err) {
    say(esc(err.message || String(err)), true);
  } finally { pick.disabled = false; $('#hiFile').value = ''; }
}
$('#hiPick').addEventListener('click', () => $('#hiFile').click());
$('#hiFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) importHistory(f); });
$('#sessSearch').addEventListener('input', () => loadSessions());

async function projAction(e) {
  const c = e.target.closest('[data-view]');
  if (c) {
    if (c.dataset.view === '__new') return openProjForm();
    state.view = c.dataset.view; $('#projForm').classList.add('hidden'); return loadSessions();
  }
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  if (b.dataset.act === 'edit') openProjForm(state.view);
  if (b.dataset.act === 'newin') { Projects.setCurrent(state.view); renderProjSel(); newChat(); }
}

async function sessAction(e) {
  const card = e.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  if (e.target.closest('select[data-act="move"]')) return;   // handled on change
  if (e.target.closest('button[data-act="del"]')) {
    e.stopPropagation();
    if (!confirm('Delete this chat session? Memories stay.')) return;
    await DB.deleteSession(id);
    if (id === state.sessionId) newChat();
    return loadSessions();
  }
  await openSession(id);
  switchTab('chat');
}

// ---------- data, weights, embeddings ----------
function renderFormula020() {
  const w = Sal020.VALUE_WEIGHTS, sum = Object.values(w).reduce((a, b) => a + b, 0);
  $('#formula020').innerHTML = Sal020.FACTORS.map(k => `
    <div class="wrow" title="${esc(ChatSal.HELP[k])}"><label>${esc(ChatSal.PLAIN[k])} <span class="hint">(${k})</span></label>
      <i class="cbar"><b style="width:${Math.round(w[k] / sum * 100)}%"></b></i><span class="pct">${(w[k] / sum * 100).toFixed(1)}%</span></div>`).join('') +
    `<p class="hint">Version <b>${esc(Sal020.FORMULA_VERSION)}</b> · params <code>${esc(Sal020.PARAMS_HASH)}</code> · BM25 mix ${Sal020.RELEVANCE.bm25_mix} · neighbour relevance ${Sal020.RELEVANCE.adjacency} · freshness floor ${Sal020.DECAY_FLOOR} · memory save threshold ${Memory.LIMITS.minSaveSalience} · budgets ${Memory.LIMITS.memoryTokens} + ${Memory.LIMITS.pastTokens} tokens</p>`;
}

function renderWeights() {
  renderFormula020();
  const w = Memory.getSettings().weights;
  const sum = Salience.FACTORS.reduce((s, k) => s + (+w[k] || 0), 0) || 1;
  $('#weights').innerHTML = Salience.FACTORS.map(k => `
    <div class="wrow"><label for="w-${k}">${k} ${Salience.NAMES[k]}</label>
      <input id="w-${k}" type="range" min="0" max="1" step="0.05" value="${esc(w[k])}" data-k="${k}">
      <span class="pct">${Math.round((+w[k] || 0) / sum * 100)}%</span></div>`).join('');
}

function onWeight(e) {
  const k = e.target.dataset.k;
  if (!k) return;
  const s = Memory.getSettings();
  s.weights[k] = Number(e.target.value);
  Memory.saveSettings(s);
  renderWeights();
  $(`#w-${k}`).focus();
}

async function embedStatus() {
  const el = $('#embedStatus');
  try {
    const E = await Promise.race([window.EmbedReady, sleep(3000).then(() => null)]);
    if (!E) { el.textContent = 'Embedding module still loading…'; return; }
    el.textContent = E.error ? `Embeddings unavailable (${E.error}); relevance uses keywords.`
      : E.ready ? `Model ${E.model} loaded (runs on this PC).` : `Model ${E.model} bundled; loads on first use.`;
  } catch (err) { el.textContent = `Embeddings unavailable (${err.message}); relevance uses keywords.`; }
}

async function loadData() {
  const st = await DB.stats();
  const b = state.bridge;
  $('#dataStats').innerHTML = `
    <div class="stat"><b>${Projects.list().length}</b>projects</div>
    <div class="stat"><b>${st.sessions}</b>sessions</div>
    <div class="stat"><b>${st.messages}</b>messages</div>
    <div class="stat"><b>${st.memories}</b>memories</div>
    <div class="stat"><b>${st.events}</b>events</div>
    <div class="stat"><b>${st.embedded}/${st.embeddable}</b>embedded</div>
    <div class="stat"><b>${fmtBytes(st.usage)}</b>used</div>
    <div class="stat wide">Stored in<br>this Chrome profile (IndexedDB)${st.persisted ? ' · protected from automatic cleanup' : ''}</div>
`;
  $('#techStats').innerHTML = `
    <div class="stat wide">AI bridge<br><code>${esc(b ? `${b.version} · Node ${b.node}` : 'not connected')}</code></div>
    <div class="stat wide">Claude Code<br><code>${esc((b && b.claude) || 'not found')}</code></div>
    <div class="stat wide">Codex CLI (ChatGPT)<br><code>${esc((b && b.codex) || 'not found')}</code></div>`;
  renderWeights();
  embedStatus();
}

async function exportAll() {
  const data = await DB.exportAll();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `localaidata-salience-chat-export-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importFile(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const msg = $('#importMsg');
  try {
    const data = JSON.parse(await file.text());
    const added = await DB.importAll(data);
    added.projects = await Projects.merge(data.projects);
    renderProjSel();
    msg.textContent = `Imported ${added.sessions} sessions, ${added.messages} messages, ${added.memories} memories. Embedding them…`;
    await Memory.backfill((d, t) => { msg.textContent = `Imported. Embedding ${d}/${t}…`; });
    msg.textContent = `Imported ${added.projects} projects, ${added.sessions} sessions, ${added.messages} messages, ${added.memories} memories.`;
    loadData();
  } catch (err) { msg.textContent = `Import failed: ${err.message}`; }
}

// ---------- tabs & wiring ----------
function switchTab(name) {
  if (name === 'why') { state.memView = 'why'; name = 'memory'; }        // Why lives inside Memory
  if (name === 'data') name = 'settings';
  if (name === 'events' && !globalThis.SALIENCE_DEV) name = 'settings';   // Events demo is dev-only (see build-flags.js)
  const tabOf = { events: 'settings' };
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === (tabOf[name] || name)));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === `tab-${name}`));
  if (name === 'memory') setMemView(state.memView || 'mem');
  if (name === 'events') loadEventsTab();
  if (name === 'history') loadSessions();
  if (name === 'settings') { loadData(); renderProvChips(); }
}

document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
document.addEventListener('click', e => {
  const g = e.target.closest('[data-goto]'); if (!g) return;
  switchTab(g.dataset.goto);
  if (g.dataset.open) { const d = document.getElementById(g.dataset.open); if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); } }
});
$('#connectBtn').addEventListener('click', connect);
$('#chatForm').addEventListener('submit', send);
$('#input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) send(e); });
$('#messages').addEventListener('click', e => {
  if (e.target.closest('[data-gomem]')) { state.memView = 'chat'; switchTab('memory'); return; }
  const rc = e.target.closest('[data-receipt]');
  if (rc) { Receipts.open(rc.dataset.receipt); return; }
  const chip = e.target.closest('[data-why]');
  if (chip) { state.whyId = chip.dataset.why; switchTab('why'); }
});
$('#newChatBtn').addEventListener('click', newChat);
$('#memCategory').innerHTML = catOptions('preference');
$('#memForm').addEventListener('submit', addMemory);
$('#memList').addEventListener('click', memAction);
$('#memSeg').addEventListener('click', e => { const b = e.target.closest('[data-mv]'); if (b) setMemView(b.dataset.mv); });
$('#chatScores').addEventListener('toggle', e => { if (e.target.matches('details.ctx') && e.target.open) fillContext(e.target); }, true);
$('#chatScores').addEventListener('click', e => {
  const pill = e.target.closest('[data-salt]');
  if (pill) { pill.closest('.card').querySelector('.salbox').classList.toggle('hidden'); return; }
  const w = e.target.closest('[data-why]');
  if (w) { state.whyId = w.dataset.why; switchTab('why'); }
});
$('#memList').addEventListener('change', memFieldChange);
$('#evObjective').value = localStorage.getItem('evObjective') || Events.DEFAULT_OBJECTIVE;
$('#evMinUsd').value = localStorage.getItem('evMinUsd') || Events.DEFAULT_MIN_USD;
$('#evObjective').addEventListener('change', e => localStorage.setItem('evObjective', e.target.value));
$('#evMinUsd').addEventListener('change', e => localStorage.setItem('evMinUsd', e.target.value));
$('#evDemoBtn').addEventListener('click', () => loadEpisode(Events.generateEpisode(Number($('#evSeed').value) || 42), 'demo'));
$('#evCfBtn').addEventListener('click', () => {
  const ev = Events.counterfactualTriple();
  loadEpisode({ now: Date.parse(ev[0].ts) + 30 * 60e3, wallets: Object.values(Events.MY_WALLETS), events: ev }, 'cf');
});
$('#evPasteBtn').addEventListener('click', () => $('#evPasteBox').classList.toggle('hidden'));
$('#evPasteLoad').addEventListener('click', async () => {
  try { await loadEpisode(pastedEvents(), 'pasted'); $('#evPasteBox').classList.add('hidden'); }
  catch (err) { $('#evSummary').innerHTML = `<p class="hint" style="grid-column:1/-1;color:var(--bad)">${esc(err.message)}</p>`; }
});
$('#evScoreBtn').addEventListener('click', scoreEvents);
$('#whySel').addEventListener('change', e => loadWhy(e.target.value));
$('#sessList').addEventListener('click', sessAction);
$('#sessList').addEventListener('change', async e => {
  const sel = e.target.closest('select[data-act="move"]');
  if (!sel) return;
  const id = sel.closest('.card').dataset.id;
  await DB.patchSession(id, { projectId: sel.value || null });
  if (id === state.sessionId) { Projects.setCurrent(sel.value || null); renderProjSel(); }
  loadSessions();
});
$('#projChips').addEventListener('click', projAction);
$('#projHead').addEventListener('click', projAction);
$('#projForm').addEventListener('submit', saveProject);
$('#projCancel').addEventListener('click', () => $('#projForm').classList.add('hidden'));
$('#projDelete').addEventListener('click', deleteProject);
$('#projSel').addEventListener('change', onProjSel);
$('#exportBtn').addEventListener('click', exportAll);
$('#importBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', importFile);
$('#refreshBtn').addEventListener('click', loadData);
// PRIVACY.md is copied into the extension by scripts/build-store.js and installer/setup.js (the source copy is in the project root).
$('#privacyBtn').addEventListener('click', async () => {
  const url = chrome.runtime.getURL('PRIVACY.md');
  const there = await fetch(url).then(r => r.ok).catch(() => false);
  if (there) chrome.tabs.create({ url });
  else $('#privacyMsg').textContent = '(PRIVACY.md is in the project folder of this development copy.)';
});
$('#openTestsBtn').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('tests.html') }));
$('#weights').addEventListener('input', onWeight);
$('#resetWeightsBtn').addEventListener('click', () => { Memory.saveSettings({ weights: { ...Salience.DEFAULT_WEIGHTS } }); renderWeights(); });
$('#backfillBtn').addEventListener('click', async () => {
  $('#embedStatus').textContent = 'Embedding…';
  const n = await Memory.backfill((d, t) => { $('#embedStatus').textContent = `Embedding ${d}/${t}…`; });
  $('#embedStatus').textContent = `Done (${n} items).`;
  loadData();
});
{
  let saved = localStorage.getItem('model') || 'claude:sonnet';
  if (!saved.includes(':')) saved = `claude:${saved}`;            // v0.3 stored "sonnet"
  $('#modelSel').value = saved;
  if (!$('#modelSel').value) $('#modelSel').value = 'claude:sonnet';
  onModelChange();
}
$('#modelSel').addEventListener('change', onModelChange);
applyAiEnabled();

(async () => {
  await Projects.load(); renderProjSel();
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (_) {}
  if (state.sessionId) openSession(state.sessionId);
  const s = await refreshStatus();
  if (s) {
    loadGptModels();
    for (const p of Object.keys(PROV)) {
      const a = s.providers && s.providers[p];
      if (a && a.installed && !a.loggedIn) {
        const l = await Bridge.call('loginState', { provider: p }).catch(() => null);
        if (l && l.running) { connect(p); break; }
      }
    }
  }
  Memory.backfill().catch(() => {});        // embed anything stored without a vector
})();


// ---------- Get started: first-run setup guide (Chat tab) ----------
// 1. install the bridge  2. install Claude Code or the Codex CLI  3. sign in. Shown until one AI is ready,
// unless hidden (Settings -> "Show the setup guide" brings it back). While the bridge is missing it checks
// every 5 seconds, so it moves on by itself once the setup has run.
let guideTimer = null;
function guideLinks() {
  const L = globalThis.SALIENCE_LINKS || {};
  const repo = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(L.githubRepo || '') ? L.githubRepo : '';
  return { download: L.bridgeDownload || L.website || '', direct: !!L.bridgeDownload, setup: /^https:\/\/github\.com\//.test(L.bridgeSetup || '') ? L.bridgeSetup : '',
    command: repo ? `irm https://github.com/${repo}/releases/latest/download/install.ps1 | iex` : '' };
}
// The pinned Python tools (compat.json) for the optional step 4.
let guideCompat = null;
fetch('compat.json').then(r => r.json()).then(c => { guideCompat = c; renderGuide(); }).catch(() => {});
function guidePip() {
  const py = (guideCompat && guideCompat.python) || { 'salience-management': '0.2.1', 'salience-receipts': '0.1.0' };
  return `python -m pip install --user ${Object.entries(py).map(([n, v]) => `${n}==${v}`).join(' ')}`;
}
// Chat is allowed only when the selected AI is installed and signed in.
function aiReady(p) {
  const a = state.providers && state.providers[p];
  return !!(a && a.installed && a.loggedIn && !state.expired[p] && aiEnabled()[p]);
}
function lockComposer() {
  const input = $('#input'), btn = $('#sendBtn'), p = curProv(), name = PROV[p].name, ok = aiReady(p);
  if (!input) return;
  const other = Object.keys(PROV).find(q => q !== p && aiReady(q));
  input.disabled = !ok; $('#chatForm').classList.toggle('locked', !ok);
  if (!state.busy) btn.disabled = !ok;
  input.placeholder = ok ? `Message ${name}…  (Enter to send · Shift+Enter new line)`
    : !state.providers ? 'Connect Claude or ChatGPT to start chatting (see Get started above)'
    : other ? `${name} is not connected. Pick ${PROV[other].name} in the model menu, or sign in to ${name}.`
    : Object.keys(PROV).some(q => state.providers[q] && state.providers[q].installed) ? 'Sign in to Claude or ChatGPT to start chatting (see Get started above)'
    : 'Install Claude or ChatGPT to start chatting (see Get started above)';
  document.querySelectorAll('#messages [data-suggest]').forEach(b => { b.disabled = !ok; });
}
function flashGuide() {
  const g = $('#setupGuide');
  if (!g || g.classList.contains('hidden')) return;
  g.scrollIntoView({ block: 'start' }); g.classList.remove('flash'); void g.offsetWidth; g.classList.add('flash');
}
function renderGuide() {
  const box = $('#setupGuide');
  if (!box) return;
  const ps = state.providers || {}, en = aiEnabled(), bridgeOk = !!state.providers;
  const ready = p => ps[p] && ps[p].installed && ps[p].loggedIn && !state.expired[p];
  const anyReady = Object.keys(PROV).some(p => en[p] && ready(p));
  // Until one AI is signed in the guide cannot be hidden (chat is locked). After that only the optional step is left,
  // shown once until Done/Skip (or Hide).
  const optLeft = localStorage.getItem('guideOptDone') !== '1' && localStorage.getItem('guideHidden') !== '1';
  const show = !anyReady || optLeft;
  box.classList.toggle('hidden', !show);
  box.classList.toggle('g-compact', anyReady);
  lockComposer();
  clearInterval(guideTimer); guideTimer = null;
  if (!show) return;
  if (!bridgeOk) guideTimer = setInterval(() => { if (!document.hidden) refreshStatus(); }, 5000);

  const err = state.bridgeError, missing = !bridgeOk && (!err || Bridge.notInstalled(err));
  const L = guideLinks();
  const st = (done, active) => done ? 'done' : active ? 'now' : 'later';
  const enabled = Object.keys(PROV).filter(p => en[p]);
  const installedAny = bridgeOk && enabled.some(p => ps[p] && ps[p].installed);

  const wait = '<span class="g-wait"><i></i>Waiting for the bridge… checks every 5 s</span>';
  const cmdBox = L.command ? `<p class="hint">Open <b>Windows PowerShell</b> (Start menu → type “PowerShell”), paste this line and press Enter.</p>
       <div class="g-cmd"><code>${esc(L.command)}</code><button type="button" class="btn small" data-g="copy">Copy</button></div>` : '';
  const step1 = bridgeOk ? '<p class="hint">Bridge found on this PC.</p>'
    : L.setup ? `<p class="hint">Salience Chat reaches Claude and ChatGPT through a small helper on your PC (Windows, no admin rights). Pick one way:</p>
       ${missing ? '' : `<p class="hint err">The bridge did not answer: ${esc(err.message)}</p>`}
       ${cmdBox ? `<p class="hint g-way"><b>Quickest:</b> one line in PowerShell, no download, no Windows warning.</p>${cmdBox}` : ''}
       <p class="hint g-way"><b>Or</b> download the setup and open it from the download bar. If Windows says “Windows protected your PC”,
       click <b>More info → Run anyway</b> (the setup is not code-signed yet).</p>
       <div class="g-act"><a class="btn small${cmdBox ? ' ghost' : ''}" href="${esc(L.setup)}" target="_blank" rel="noopener" data-g="setup">Download the setup (.exe)</a>${wait}</div>
       <p class="hint">The panel moves on by itself when the bridge is installed.</p>`
    : `<p class="hint">Salience Chat reaches Claude and ChatGPT through a small helper on your PC (Windows, no admin rights).</p>
       ${missing ? '' : `<p class="hint err">The bridge did not answer: ${esc(err.message)}</p>`}
       ${cmdBox ? cmdBox.replace('<p class="hint">Open', '<p class="hint"><b>Quickest:</b> open') + '<p class="hint">Or download the setup instead (Windows may ask you to confirm it: More info → Run anyway).</p>' : ''}
       <div class="g-act">${L.download ? `<a class="btn small${L.command ? ' ghost' : ''}" href="${esc(L.download)}" target="_blank" rel="noopener">${L.direct ? 'Download setup' : 'Get the setup'}</a>` : ''}
       ${wait}</div>`;

  const sizes = { claude: 'about 400 MB', chatgpt: 'about 170 MB download' };
  const rows2 = enabled.map(p => {
    const a = ps[p] || {}, inst = (state.status && state.status[INSTALL[p].key]) || {};
    const busy = BUSY.includes(inst.state);
    const right = a.installed ? '<span class="g-ok">Installed</span>'
      : busy ? `<span class="g-prog"><span style="width:${Math.max(3, inst.percent || 0)}%"></span></span>`
      : `<button type="button" class="btn small${installedAny ? ' ghost' : ''}" data-g="install" data-p="${p}">${installedAny ? 'Also install' : `Install ${PROV[p].name}`}</button>`;
    const note = busy ? esc(inst.message || 'Installing…') : inst.state === 'error' && !a.installed ? `<span class="err">${esc(inst.message)}</span>`
      : a.installed ? `via ${PROV[p].tool}` : `official ${PROV[p].tool}, ${sizes[p]}`;
    return `<div class="g-row"><div><b>${PROV[p].name}</b><span class="hint">${note}</span></div>${right}</div>`;
  }).join('');
  const step2 = !bridgeOk ? '<p class="hint">Claude Code for Claude, the Codex CLI for ChatGPT. You need only one.</p>'
    : `<p class="hint">You need only one. Both are the providers' own tools, installed for your Windows user.</p>${rows2}`;

  const rows3 = enabled.filter(p => ps[p] && ps[p].installed).map(p => {
    const signing = state.loginActive && state.loginProvider === p;
    const right = ready(p) ? '<span class="g-ok">Signed in</span>' : signing ? '<span class="hint">Finish in the browser tab…</span>'
      : `<button type="button" class="btn small" data-g="connect" data-p="${p}">Sign in to ${PROV[p].name}</button>`;
    return `<div class="g-row"><div><b>${PROV[p].name}</b><span class="hint">with your ${p === 'claude' ? 'claude.ai' : 'ChatGPT'} plan, no API key</span></div>${right}</div>`;
  }).join('');
  const step3 = installedAny ? rows3 : '<p class="hint">Sign in with your own Claude or ChatGPT plan. No API key; the sign-in stays with the provider\'s tool.</p>';

  const pip = guidePip();
  const step4 = `<p class="hint">Not needed to chat: Salience Chat already signs a receipt for every answer. To check receipts yourself,
       install the Salience SDK and the receipt checker on your PC (Python 3.9 or newer), the exact versions this release was tested with.</p>
       <div class="g-cmd"><code>${esc(pip)}</code><button type="button" class="btn small" data-g="copypip">Copy</button></div>
       <div class="g-act"><button type="button" class="btn small${anyReady ? '' : ' ghost'}" data-g="optdone"${anyReady ? '' : ' disabled'}>Done</button>
       <button type="button" class="btn small ghost" data-g="optdone"${anyReady ? '' : ' disabled'}>Skip</button></div>`;

  box.innerHTML = `<div class="g-head"><b>${anyReady ? 'You are connected' : 'Get started'}</b><span class="hint">${anyReady ? 'one optional step left' : 'connect an AI to start chatting'}</span>
      ${anyReady ? '<button type="button" class="btn small ghost" data-g="hide" title="Settings → Show the setup guide brings it back">Hide</button>' : ''}</div>
    ${anyReady ? '' : '<p class="hint g-must">Chat stays locked until Claude or ChatGPT is connected (steps 1 to 3).</p>'}
    <ol class="g-steps">
      <li class="g-step ${st(bridgeOk, true)}"><span class="g-n">${bridgeOk ? '✓' : '1'}</span><div><b>Install the AI bridge</b>${step1}</div></li>
      <li class="g-step ${st(installedAny, bridgeOk)}"><span class="g-n">${installedAny ? '✓' : '2'}</span><div><b>Install Claude or ChatGPT</b>${step2}</div></li>
      <li class="g-step ${st(anyReady, installedAny)}"><span class="g-n">${anyReady ? '✓' : '3'}</span><div><b>Sign in</b>${step3}</div></li>
      <li class="g-step opt ${anyReady ? 'now' : 'later'}"><span class="g-n">4</span><div><b>Optional: SDK and receipt checker</b>${anyReady ? step4 : '<p class="hint">After you are connected.</p>'}</div></li>
    </ol>`;
}
$('#setupGuide').addEventListener('click', e => {
  const b = e.target.closest('[data-g]');
  if (!b) return;
  const p = b.dataset.p;
  if (b.dataset.g === 'hide') { localStorage.setItem('guideHidden', '1'); renderGuide(); }
  else if (b.dataset.g === 'copy') {
    const cmd = guideLinks().command;
    navigator.clipboard.writeText(cmd).then(() => { b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 2000); },
      () => { const c = b.previousElementSibling; if (c) { const r = document.createRange(); r.selectNodeContents(c); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } });
  }
  else if (b.dataset.g === 'copypip') {
    navigator.clipboard.writeText(guidePip()).then(() => { b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 2000); }, () => {});
  }
  else if (b.dataset.g === 'optdone') { localStorage.setItem('guideOptDone', '1'); renderGuide(); }
  else if (b.dataset.g === 'install') { b.disabled = true; installTool(p); }
  else if (b.dataset.g === 'connect') {
    b.disabled = true;
    if (curProv() !== p) useProvider(p);
    connect(p);
  }
});
$('#showGuide').addEventListener('click', e => {
  e.preventDefault();
  localStorage.removeItem('guideHidden'); localStorage.removeItem('guideOptDone');
  renderGuide();
  const s = state.providers ? Object.keys(PROV).some(p => state.providers[p] && state.providers[p].loggedIn) : false;
  $('#guideNote').textContent = s ? ' An AI is already connected, so there is nothing left to set up.' : '';
  if (!s) document.querySelector('.tab[data-tab="chat"]').click();
});
