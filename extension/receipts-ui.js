// Salience Chat 1.2: context receipts in the Chat tab.
// Every answer gets a signed receipt: which memories and past messages were sent to the AI, which were left
// out and why (blocked, over budget, duplicate...), plus fingerprints of the exact prompt and answer.
// Receipts hold hashes, never the texts, and stay on this computer. The signing key is made here on first use.
// Format and checks: receipts.js (same as the Python library `salience-receipts`, which can verify them).
const Receipts = (() => {
  const R = SalienceReceipts;
  const KEY = 'receiptKey', CHAIN = 'receiptChain';
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const load = async k => hasChrome ? (await chrome.storage.local.get(k))[k] : JSON.parse(localStorage.getItem(k) || 'null');
  const save = async (k, v) => hasChrome ? chrome.storage.local.set({ [k]: v }) : localStorage.setItem(k, JSON.stringify(v));
  const appVersion = () => { try { return chrome.runtime.getManifest().version; } catch (_) { return 'dev'; } };
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let signerP = null;
  function signer() {
    if (!signerP) signerP = (async () => {
      const k = await load(KEY);
      if (k && k.seed) return R.Signer.fromSeedHex(k.seed);
      const s = await R.Signer.generate();
      await save(KEY, { seed: s.seedHex(), key_id: s.keyId, public_key: s.publicKeyHex, created: new Date().toISOString() });
      return s;
    })();
    return signerP;
  }
  let lock = Promise.resolve();
  const serial = fn => { const p = lock.then(fn, fn); lock = p.catch(() => {}); return p; };
  const chain = async () => (await load(CHAIN)) || [];

  // Called by chatTurn after the AI answered, before the reply is stored.
  async function issueForTurn({ ctx, prompt, systemPrompt, answer, provider, model }) {
    const p = ctx && ctx.receiptParts;
    if (!p) return null;
    const s = await signer();
    const [system_sha256, prompt_sha256, answer_sha256] = await Promise.all([systemPrompt, prompt, answer].map(x => R.sha256Hex(String(x || ''))));
    return serial(async () => {
      const list = await chain();
      const prev = list.length ? list[list.length - 1].hash : null;
      const r = await R.issueFrom({
        items: p.items, selection: p.selection, task: p.task, inputKinds: p.inputKinds,
        budget: p.pools.memories.budget + p.pools.past.budget, pinLast: 0, nowTurn: null, embedder: p.embeddings ? 'minilm' : null,
        signer: s, prev, sdk: { name: 'salience-js', version: Sal020.FORMULA_VERSION }, formula: Sal020.FORMULA_VERSION, paramsHash: Sal020.PARAMS_HASH,
        meta: { app: 'salience-chat', app_version: appVersion(), provider, model: String(model || ''), system_sha256, prompt_sha256, answer_sha256,
          recent_turns: (ctx.recent || []).length, pools: p.pools, replay_exact: false,
          replay_note: 'two token budgets and time-based decay: check it with the texts (verify), not by replay' },
      });
      await DB.patchRetrieval(ctx.retrievalId, { receipt: r, receiptTask: p.task });
      list.push({ hash: r.hash, at: r.body.issued_at, rid: ctx.retrievalId });
      await save(CHAIN, list);
      const blocked = r.body.items.filter(x => !x.kept && String(x.reason || '').startsWith('blocked')).length;
      return { hash: r.hash, n: list.length, sent: r.body.kept_ids.length, of: r.body.items.length, blocked };
    });
  }

  const chipText = ref => `signed #${ref.n}${ref.blocked ? ` · ${ref.blocked} blocked` : ''}`;

  // ---------------------------------------------------------------- panel
  async function textsFor(body) {
    const [mems, msgs] = await Promise.all([DB.listMemories(), DB.allMessagesWithTitles()]);
    const memById = new Map(mems.map(m => [`mem:${m.id}`, m])), msgById = new Map(msgs.map(m => [`msg:${m.id}`, m]));
    const texts = {}, labels = {}, gone = [];
    for (const row of body.items) {
      const m = memById.get(row.id), g = msgById.get(row.id);
      if (m) { texts[row.id] = ChatSal.memText(m); labels[row.id] = { kind: 'Memory', text: ChatSal.memText(m) }; }
      else if (g) { texts[row.id] = g.content; labels[row.id] = { kind: `Past chat · ${g.sessionTitle}`, text: `${g.role}: ${g.content}` }; }
      else { gone.push(row.id); labels[row.id] = { kind: row.id.startsWith('mem:') ? 'Memory' : 'Past chat', text: '(deleted since)' }; }
    }
    return { texts, labels, gone };
  }

  function overlay() {
    let o = document.getElementById('rcptOverlay');
    if (!o) {
      o = document.createElement('div');
      o.id = 'rcptOverlay'; o.className = 'rcpt-overlay hidden';
      o.innerHTML = '<div class="rcpt" role="dialog" aria-label="Context receipt"><button type="button" class="rcpt-x" data-rclose aria-label="Close">×</button><div id="rcptBody"></div></div>';
      document.body.appendChild(o);
      o.addEventListener('click', e => {
        if (e.target === o || e.target.closest('[data-rclose]')) o.classList.add('hidden');
        const a = e.target.closest('[data-raction]');
        if (a) action(a.dataset.raction, a);
      });
    }
    return o;
  }
  let current = null;

  async function open(rid) {
    const o = overlay(); o.classList.remove('hidden');
    const box = document.getElementById('rcptBody');
    box.innerHTML = '<p class="hint">Checking the receipt…</p>';
    const rec = await DB.getRetrieval(rid);
    if (!rec || !rec.receipt) {
      box.innerHTML = '<h3>Context receipt</h3><p class="hint">This receipt is no longer stored here (Chat keeps the last 200). Its fingerprint is still in your receipt log.</p>';
      return;
    }
    const r = rec.receipt, b = r.body, s = await signer();
    const { texts, labels, gone } = await textsFor(b);
    const sig = await R.verify(r, { trustedKeys: [s.keyId] });
    const txt = await R.verify(r, { texts, task: rec.receiptTask, requireSignature: false });
    const changed = (txt.errors.find(e => e.startsWith('text does not match')) || '').replace(/^.*for: /, '').split(', ').filter(Boolean);
    const list = await chain();
    const pos = list.findIndex(x => x.hash === r.hash) + 1;
    const root = await R.merkleRoot(list.map(x => x.hash));
    current = { r, texts, task: rec.receiptTask, keyId: s.keyId, rid };

    const m = b.meta || {}, pools = m.pools || {};
    const blocked = b.items.filter(x => !x.kept && String(x.reason || '').startsWith('blocked'));
    const sent = b.items.filter(x => x.kept).sort((a, c) => c.salience_e6 - a.salience_e6);
    const left = b.items.filter(x => !x.kept && !String(x.reason || '').startsWith('blocked')).sort((a, c) => c.salience_e6 - a.salience_e6);
    const sal = x => (x.salience_e6 / 1e6).toFixed(3);
    const row = (x, why) => `<li><span class="rk">${h(labels[x.id].kind)}</span> ${h(labels[x.id].text.slice(0, 140))}${changed.includes(x.id) ? ' <b class="rwarn">edited since (current text shown)</b>' : ''}
      <span class="rs">score ${sal(x)}${why ? ` · ${h(x.reason)}` : ''}</span></li>`;
    const ok = sig.ok;
    box.innerHTML = `
      <h3>Context receipt <span class="rnum">#${pos || '?'}</span></h3>
      <p class="rstatus ${ok ? 'good' : 'bad'}">${ok ? '✓ Signed by this Chat and unchanged since the answer' : '✗ ' + h(sig.errors.join('; '))}</p>
      ${changed.length ? `<p class="rstatus warn">${changed.length === 1 ? '1 item was' : changed.length + ' items were'} edited after this answer. The receipt keeps the fingerprint of what was sent at the time.</p>` : ''}
      ${gone.length ? `<p class="hint">${gone.length === 1 ? '1 item was' : gone.length + ' items were'} deleted since.</p>` : ''}
      <div class="rgrid">
        <div><b>${h(m.provider === 'chatgpt' ? 'ChatGPT' : 'Claude')}</b><span>${h(m.model || '')}</span></div>
        <div><b>${(pools.memories || {}).sent ?? '–'} of ${(pools.memories || {}).scored ?? '–'}</b><span>memories sent</span></div>
        <div><b>${(pools.past || {}).sent ?? '–'} of ${(pools.past || {}).scored ?? '–'}</b><span>past messages sent</span></div>
        <div><b>${m.recent_turns ?? 0}</b><span>recent turns of this chat (always sent)</span></div>
        <div><b>${b.tokens_sent}</b><span>tokens of memory and past chats</span></div>
        <div><b>${left.length + ((pools.past || {}).not_listed || 0)}</b><span>left out, with the reason for each</span></div>
      </div>
      ${blocked.length ? `<h4>Blocked</h4><ul class="rlist">${blocked.map(x => row(x, true)).join('')}</ul>` : ''}
      <h4>Sent to the AI</h4><ul class="rlist">${sent.map(x => row(x)).join('') || '<li class="hint">Nothing from memory or past chats.</li>'}</ul>
      <details><summary>Left out (${left.length}${(pools.past || {}).not_listed ? ` + ${pools.past.not_listed} past messages below the relevance minimum, not listed` : ''})</summary>
        <ul class="rlist">${left.slice(0, 30).map(x => row(x, true)).join('')}</ul></details>
      <details><summary>Technical details</summary><table class="notes rtech">
        <tr><td>Receipt</td><td><code>${h(r.hash)}</code></td></tr>
        <tr><td>Previous</td><td><code>${h(b.prev || 'none (first receipt)')}</code></td></tr>
        <tr><td>Signed by key</td><td><code>${h(r.sig ? r.sig.key_id : 'not signed')}</code> (this Chat)</td></tr>
        <tr><td>Formula</td><td>${h(b.formula)} · params ${h(b.params_hash)}</td></tr>
        <tr><td>Prompt fingerprint</td><td><code>${h(m.prompt_sha256 || '')}</code></td></tr>
        <tr><td>Answer fingerprint</td><td><code>${h(m.answer_sha256 || '')}</code></td></tr>
        <tr><td>Your receipt log</td><td>${list.length} receipt${list.length === 1 ? '' : 's'} · root <code>${h(root || '')}</code></td></tr>
        <tr><td>Issued</td><td>${h(b.issued_at)}</td></tr></table></details>
      <div class="rbtns">
        <button type="button" class="btn small ghost" data-raction="copy">Copy receipt</button>
        <button type="button" class="btn small ghost" data-raction="download">Download to check</button>
        <button type="button" class="btn small ghost" data-raction="log">Download receipt log</button>
      </div>
      <p class="hint">Receipts stay on this computer and hold fingerprints, not your text. “Download to check” also saves the texts,
        with a requirements file pinning the exact library versions, so anyone can check it with
        <code>python -m pip install --user -r requirements.txt</code> then <code>salience-receipts verify receipt.json --key ${h(s.keyId)} --texts texts.json --task task.txt</code>.
        Share those files only with people you trust.</p>`;
  }

  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  // The exact library versions this Chat release was tested with (compat.json), so a check uses the same ones.
  let compatP = null;
  const compat = () => (compatP = compatP || fetch('compat.json').then(r => r.json()).catch(() => null));
  async function requirements() {
    const c = await compat();
    const pins = c && c.python ? Object.entries(c.python).map(([n, v]) => `${n}==${v}`) : ['salience-receipts'];
    return `# Install with: python -m pip install --user -r <this file>\n${pins.join('\n')}\n`;
  }

  async function action(kind, btn) {
    if (!current) return;
    const short = current.r.hash.slice(0, 8);
    if (kind === 'copy') {
      await navigator.clipboard.writeText(JSON.stringify(current.r, null, 1));
      btn.textContent = 'Copied';
    } else if (kind === 'download') {
      download(`receipt-${short}.json`, JSON.stringify(current.r, null, 1));
      download(`texts-${short}.json`, JSON.stringify(current.texts, null, 1));
      download(`task-${short}.txt`, current.task || '');
      download(`requirements-${short}.txt`, await requirements());
    } else if (kind === 'log') {
      const list = await chain();
      const stored = [];
      for (const x of list) { const rec = await DB.getRetrieval(x.rid); if (rec && rec.receipt && rec.receipt.hash === x.hash) stored.push(rec.receipt); }
      download('salience-chat-receipts.jsonl', R.toJsonl(stored));
      btn.textContent = `Saved ${stored.length} of ${list.length}`;
    }
  }

  return { issueForTurn, chipText, open, signer, chain };
})();
