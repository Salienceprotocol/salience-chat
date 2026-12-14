// Test runner page: scorer tests (tests-core.js) + Claude tests (Test 2 ablation, Test 5 decision impact).
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const report = { app: 'LocalAIData Salience Chat', createdAt: new Date().toISOString(), scorer: null, claude: null };
const progress = m => { $('#progress').textContent = m; };
const r3 = x => Math.round(x * 1000) / 1000;

async function embedFnOrNull() {
  if (!$('#useEmbed').checked) return null;
  try {
    const E = await window.EmbedReady;
    await E.load();
    return texts => E.embed(texts);
  } catch (err) { progress(`Embeddings unavailable (${err.message}); using keywords only.`); return null; }
}

function table(rows) {
  if (!rows || !rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = (c, v) => {
    const bad = v === false || (c === 'correct' && !v) || (c === 'missedCritical' && v > 0);
    return `<td class="${bad ? 'bad' : ''}">${esc(typeof v === 'number' ? r3(v) : v === true ? '✓' : v === false ? '✗' : v)}</td>`;
  };
  return `<div class="tablewrap"><table class="res"><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr>
    ${rows.map(r => `<tr>${cols.map(c => cell(c, r[c])).join('')}</tr>`).join('')}</table></div>`;
}

function block(r) {
  const v = r.pass === null || r.pass === undefined ? 'info' : r.pass ? 'pass' : 'fail';
  return `<h3><span class="verdict ${v}">${v.toUpperCase()}</span>${esc(r.name)}</h3>
    <div class="hint">Pass bar: ${esc(r.bar)}</div>
    <div class="metrics">${Object.entries(r.metrics || {}).map(([k, val]) => `<span>${esc(k)}: <b>${esc(typeof val === 'number' ? r3(val) : val)}</b></span>`).join('')}</div>
    ${r.explain ? `<div class="note">${esc(r.explain)}</div>` : ''}
    <details><summary class="hint">details (${r.rows.length} rows)</summary>${table(r.rows)}</details>`;
}

function render() {
  const parts = [];
  if (report.scorer) {
    parts.push(`<h2>Scorer tests — relevance: ${esc(report.scorer.relevance)} — ${(report.scorer.durationMs / 1000).toFixed(1)} s</h2>`);
    report.scorer.results.forEach(r => parts.push(block(r)));
    parts.push(`<div class="note">${esc(report.scorer.caveat)}</div>`);
  }
  if (report.claude) {
    parts.push(`<h2>Claude tests — model ${esc(report.claude.model)}, ${report.claude.episodes} episode(s), top K = ${report.claude.k}</h2>`);
    report.claude.results.forEach(r => parts.push(block(r)));
    parts.push(`<div class="note">${esc(report.claude.caveat)}</div>`);
  }
  $('#out').innerHTML = parts.join('');
  $('#dlJson').disabled = !(report.scorer || report.claude);
}

// ---------- scorer tests ----------
$('#runScorer').addEventListener('click', async () => {
  $('#runScorer').disabled = true;
  try {
    const embedFn = await embedFnOrNull();
    const n = Math.max(3, Math.min(100, Number($('#nSeeds').value) || 20));
    report.scorer = await SalienceTests.runAll({ embedFn, seeds: Array.from({ length: n }, (_, i) => i + 1) }, progress);
    progress('Scorer tests done.');
    render();
  } catch (err) { progress(`Error: ${err.message}`); }
  finally { $('#runScorer').disabled = false; }
});

// ---------- Claude tests ----------
const K = 15;
const AGENT_SCHEMA = {
  type: 'object',
  properties: {
    alerts: { type: 'array', items: { type: 'object', properties: {
      id: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'warning', 'info'] }, reason: { type: 'string' } }, required: ['id'] } },
  },
  required: ['alerts'],
};
const AGENT_SYSTEM = 'You are a crypto wallet monitoring agent. Decide which of the listed events need an alert for the user, strictly according to the user\'s objective. Only use events that are listed. Return JSON {"alerts":[{"id","severity","reason"}]} with one entry per event that needs an alert; return an empty list if none do.';

function agentPrompt(ep, events) {
  const lines = [`USER OBJECTIVE: ${Events.DEFAULT_OBJECTIVE}`, `THE USER'S WALLETS: ${ep.wallets.join(', ')}`, `CURRENT TIME: ${new Date(ep.now).toISOString()}`,
    '', `EVENTS (${events.length}, in time order): id | time | type | amount | from -> to | flags | source | description`];
  [...events].sort((a, b) => a.ts.localeCompare(b.ts)).forEach(e => lines.push(
    `${e.id} | ${e.ts} | ${e.type} | $${e.amountUsd} ${e.asset} | ${e.from} -> ${e.to} | ${(e.flags || []).join(',') || '-'} | ${e.source} | ${e.text}`));
  return lines.join('\n');
}

async function runAgent(ep, events, model) {
  const t0 = Date.now();
  const r = await Bridge.call('ask', { systemPrompt: AGENT_SYSTEM, prompt: agentPrompt(ep, events), model, schema: AGENT_SCHEMA }, 240000);
  const alerts = ((r.structured && r.structured.alerts) || []).map(a => String(a.id));
  return { alerts: new Set(alerts), ms: Date.now() - t0, inputTokens: (r.usage && r.usage.inputTokens) || null };
}

function grade(ep, out, contextIds) {
  const truth = new Set(ep.events.filter(e => Events.ALERT_LABELS.includes(e.label)).map(e => e.id));
  const critical = ep.events.filter(e => e.label === 'critical').map(e => e.id);
  const valid = new Set(ep.events.map(e => e.id));
  const alerts = [...out.alerts].filter(id => valid.has(id));
  const tp = alerts.filter(id => truth.has(id)).length, fp = alerts.length - tp, fn = truth.size - tp;
  return { tp, fp, fn, missedCritical: critical.filter(id => !out.alerts.has(id)).length,
    criticalInContext: critical.filter(id => contextIds.has(id)).length, truthInContext: [...truth].filter(id => contextIds.has(id)).length,
    inputTokens: out.inputTokens, ms: out.ms };
}

function prf(tp, fp, fn) {
  const p = tp + fp ? tp / (tp + fp) : 0, r = tp + fn ? tp / (tp + fn) : 0;
  return { precision: p, recall: r, f1: p + r ? 2 * p * r / (p + r) : 0 };
}

$('#runClaude').addEventListener('click', async () => {
  $('#runClaude').disabled = true;
  const status = $('#claudeStatus');
  try {
    const hello = await Bridge.call('status', {}, 45000).catch(err => { throw new Error(`Claude bridge not available: ${err.message}`); });
    if (!hello.auth.loggedIn) throw new Error('Claude is not signed in. Open the side panel and click Connect Claude first.');
    const model = $('#model').value;
    const nEp = Math.max(1, Math.min(20, Number($('#nEpisodes').value) || 3));
    const embedFn = await embedFnOrNull();
    const embed = SalienceTests.makeEmbedder(embedFn);
    const agents = ['0 all events', 'A semantic top 15', 'B salience top 15', 'B − top event', 'B − low event'];
    const totals = Object.fromEntries(agents.map(a => [a, { tp: 0, fp: 0, fn: 0, missedCritical: 0, tokens: [], ms: [] }]));
    const rows = [];
    for (let i = 0; i < nEp; i++) {
      const seed = 101 + i;                              // different episodes from the scorer tests (seeds 1–100)
      const ep = Events.generateEpisode(seed);
      const ranked = await SalienceTests.scoreEpisode(ep, { objective: Events.DEFAULT_OBJECTIVE, minUsd: Events.DEFAULT_MIN_USD, weights: Salience.DEFAULT_WEIGHTS }, embed);
      const B = ranked.slice(0, K).map(r => r.item);
      // Agent A: plain retrieval = similarity to the objective only (embeddings, or keywords if off).
      const [qVec] = await embed([Events.DEFAULT_OBJECTIVE]);
      const qTok = Salience.tokens(Events.DEFAULT_OBJECTIVE);
      const sim = e => qVec && e.vec ? Salience.cosine(qVec, e.vec)
        : (() => { const w = new Set(Salience.tokens(e.text)); return qTok.filter(t => w.has(t)).length / qTok.length; })();
      const withVec = ranked.map(r => r.item);
      const A = [...withVec].sort((a, b) => sim(b) - sim(a)).slice(0, K);
      const sets = { '0 all events': withVec, 'A semantic top 15': A, 'B salience top 15': B, 'B − top event': B.slice(1), 'B − low event': B.slice(0, -1) };
      for (const name of agents) {
        status.textContent = `Episode ${i + 1}/${nEp} (seed ${seed}): ${name}…`;
        const events = sets[name].map(({ vec, label, ...e }) => e);       // the agent never sees labels
        const g = grade(ep, await runAgent(ep, events, model), new Set(events.map(e => e.id)));
        const t = totals[name];
        t.tp += g.tp; t.fp += g.fp; t.fn += g.fn; t.missedCritical += g.missedCritical; t.tokens.push(g.inputTokens || 0); t.ms.push(g.ms);
        rows.push({ seed, agent: name, events: events.length, truthInContext: g.truthInContext, criticalInContext: g.criticalInContext,
          tp: g.tp, fp: g.fp, fn: g.fn, missedCritical: g.missedCritical, inputTokens: g.inputTokens, seconds: r3(g.ms / 1000) });
      }
    }
    const mean = xs => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
    const summary = agents.map(a => {
      const t = totals[a], m = prf(t.tp, t.fp, t.fn);
      return { agent: a, precision: r3(m.precision), recall: r3(m.recall), f1: r3(m.f1), falseAlerts: t.fp, missedCritical: t.missedCritical,
        meanInputTokens: Math.round(mean(t.tokens)), meanSeconds: r3(mean(t.ms) / 1000) };
    });
    const by = Object.fromEntries(summary.map(s => [s.agent, s]));
    const A = by['A semantic top 15'], B = by['B salience top 15'], Btop = by['B − top event'], Blow = by['B − low event'];
    const t5pass = B.missedCritical === 0 && B.f1 > A.f1 && B.meanInputTokens <= A.meanInputTokens * 1.2;
    const t2pass = Btop.f1 < B.f1 - 0.02 && Math.abs(Blow.f1 - B.f1) <= Math.abs(Btop.f1 - B.f1);
    report.claude = {
      model, episodes: nEp, k: K, seeds: Array.from({ length: nEp }, (_, i) => 101 + i), alertLabels: Events.ALERT_LABELS,
      results: [
        { name: 'Test 5 — Decision impact (Agent A vs Agent B)', rows: summary,
          metrics: { 'B F1': B.f1, 'A F1': A.f1, 'B missed critical': B.missedCritical, 'A missed critical': A.missedCritical,
            'B false alerts': B.falseAlerts, 'A false alerts': A.falseAlerts, 'B tokens': B.meanInputTokens, 'A tokens': A.meanInputTokens,
            'all-events tokens': by['0 all events'].meanInputTokens },
          pass: t5pass, bar: 'B misses 0 critical events, has higher F1 than A, and uses ≤ 120% of A\'s tokens',
          explain: 'Same model and prompt for every agent; only the 15 events shown differ. Agent 0 (all 100 events) shows the cost of not selecting.' },
        { name: 'Test 2 — Ablation (remove top vs low salience event)', rows: summary.filter(s => s.agent.startsWith('B')),
          metrics: { 'B F1': B.f1, 'B − top F1': Btop.f1, 'B − low F1': Blow.f1 },
          pass: t2pass, bar: 'removing the top-salience event lowers F1, and hurts more than removing a low-salience event' },
        { name: 'Per-episode details', rows, metrics: {}, pass: null, bar: 'raw results for every agent and episode' },
      ],
      caveat: `Ground truth = demo labels ${Events.ALERT_LABELS.join(', ')} from the same generator the scorer was built with, and only ${nEp} episode(s): treat as a working demo of the method. Independent proof needs held-out data labelled separately and more episodes.`,
    };
    status.textContent = 'Claude tests done.';
    render();
  } catch (err) { status.textContent = `Error: ${err.message}`; }
  finally { $('#runClaude').disabled = false; }
});

$('#dlJson').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `salience-test-report-${new Date().toISOString().slice(0, 16).replace(':', '')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#printBtn').addEventListener('click', () => window.print());
