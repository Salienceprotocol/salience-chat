// Salience scorer.   S(x) = Σ w_k · f_k(x) / Σ w_k,   f ∈ {R, T, I, N, U, C}, each in [0, 1].
//   R relevance  · T temporal relevance · I importance · N novelty · U urgency · C confidence
// Every factor is computed from stored fields (no AI call per item) and comes with a short
// note saying why it has that value, so the UI can show a full breakdown.
// Works in the extension (global Salience) and in Node (require) for tests.
const Salience = (() => {
  const FACTORS = ['R', 'T', 'I', 'N', 'U', 'C'];
  const NAMES = { R: 'Relevance', T: 'Temporal', I: 'Importance', N: 'Novelty', U: 'Urgency', C: 'Confidence' };
  const DEFAULT_WEIGHTS = { R: 0.30, T: 0.10, I: 0.20, N: 0.10, U: 0.20, C: 0.10 };
  // Plain-language names for people who are not engineers.
  const PLAIN = { R: 'Fits your question', T: 'Recent', I: 'Important', N: 'New info', U: 'Urgent', C: 'Trustworthy' };

  const clamp = x => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));
  const round = x => Math.round(x * 1000) / 1000;
  const fmtUsd = n => '$' + Math.round(n).toLocaleString('en-US');

  // ---------- text relevance: keywords + embeddings ----------
  const STOP = new Set(('the a an and or but if then of to in on at for with from by is are was were be been ' +
    'it this that these those i you he she we they me my your our their what which who how why when where ' +
    'do does did can could should would will just about into than too very not no yes please hi hello').split(' '));

  function tokens(text) {
    return (String(text || '').toLowerCase().match(/[a-z0-9$.]+/g) || [])
      .map(w => w.replace(/^[.]+|[.]+$/g, '')).filter(w => w.length > 2 && !STOP.has(w));
  }

  function cosine(a, b) {                       // vectors are L2-normalised → dot product
    if (!a || !b || a.length !== b.length) return null;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  // MiniLM cosine: ~0.0–0.2 unrelated, ~0.4–0.8 related. Map to 0..1.
  const cosToScore = c => clamp((c - 0.15) / 0.55);

  function keywordScore(qTokens, text) {
    if (!qTokens || !qTokens.length) return 0;
    const words = new Set(tokens(text));
    const q = [...new Set(qTokens)];
    return q.filter(t => words.has(t)).length / q.length;
  }

  // Returns { value, note }.
  function textRelevance(ctx, text, vec) {
    const kw = keywordScore(ctx.qTokens, text);
    const cos = cosine(ctx.qVec, vec);
    if (cos === null) return { value: clamp(kw), note: `keyword match ${Math.round(kw * 100)}% (embeddings off)` };
    const sem = cosToScore(cos);
    return { value: clamp(0.75 * sem + 0.25 * kw), note: `meaning ${Math.round(sem * 100)}% · keywords ${Math.round(kw * 100)}%` };
  }

  const halfLife = (ageDays, days) => Math.pow(0.5, Math.max(0, ageDays) / days);
  const ageText = d => d < 1 / 24 ? 'just now' : d < 1 ? `${Math.round(d * 24)} h old` : `${Math.round(d)} d old`;

  function combine(f, weights) {
    const w = weights || DEFAULT_WEIGHTS;
    let num = 0, den = 0;
    FACTORS.forEach(k => { const wk = Math.max(0, Number(w[k]) || 0); num += wk * f[k]; den += wk; });
    return den ? num / den : 0;
  }

  // ---------- memories ----------
  const MEMORY_HALF_LIFE_DAYS = { preference: 180, fact: 365, goal: 90, instruction: 365, project: 60, event: 14 };

  function memoryFactors(m, ctx) {
    const now = ctx.now || Date.now();
    const r = textRelevance(ctx, `${m.key.replace(/_/g, ' ')} ${m.value}`, m.vec);
    const ageDays = (now - Date.parse(m.updatedAt || m.createdAt || now)) / 864e5;
    const hl = MEMORY_HALF_LIFE_DAYS[m.category] || 120;
    const importance = m.importance || 3;
    let U = 0, uNote = 'no deadline';
    if (m.deadline) {
      const daysLeft = (Date.parse(m.deadline) - now) / 864e5;
      U = daysLeft < 0 ? 0.3 : clamp(1 - daysLeft / 14);
      uNote = daysLeft < 0 ? `deadline passed (${m.deadline})` : `deadline in ${Math.ceil(daysLeft)} d`;
    }
    const conf = m.confidence ?? 0.7;
    const f = {
      R: r.value,
      T: halfLife(ageDays, hl),
      I: clamp(importance / 5),
      N: m.novelty ?? 0.5,
      U,
      C: clamp(conf),
    };
    const notes = {
      R: r.note,
      T: `${ageText(ageDays)}, ${m.category || 'fact'} half-life ${hl} d`,
      I: `importance ${importance}/5`,
      N: m.novelty == null ? 'not measured yet' : `${Math.round(m.novelty * 100)}% different from other memories`,
      U: uNote,
      C: `${m.basis || m.source || 'unknown'} → ${Math.round(conf * 100)}%`,
    };
    return { f, notes };
  }

  // ---------- text signals: importance, novelty, urgency of a message (no AI call) ----------
  const CHAT_RE = /^((hi|hello|hey|thanks|thank you|thx|ok|okay|k|cool|great|nice|lol|yes|no|sure|good|perfect|got it)[\s!.,?]*)+$/i;
  const IMPORTANT_RE = /\b(must|always|never|rule|decid\w*|agreed|deadline|budget|limit|important|requir\w*|constraint|prefer\w*|don'?t|do not|remember|password|wallet|vault|address|approve\w*|multisig)\b/i;
  const NUMBER_RE = /(\$\s?\d|\d[\d,.]*\s?(k|m|%|usd|usdc|usdt|eth|btc)\b|0x[0-9a-f]{4,}|\b\d{4}-\d{2}-\d{2}\b)/i;
  const URGENT_RE = /\b(urgent|asap|immediately|right away|right now|today|tonight|tomorrow|deadline|this week|by (mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

  function jaccard(a, b) {
    if (!a.size || !b.size) return 0;
    let n = 0; a.forEach(t => { if (b.has(t)) n++; });
    return n / (a.size + b.size - n);
  }

  // f = {I, N, U} in [0,1] with notes. earlier = texts said before this one (for novelty).
  function textSignals(text, earlier) {
    const t = String(text || '').trim();
    const notes = {};
    let I;
    if (CHAT_RE.test(t) || t.length < 4) { I = 0.1; notes.I = 'small talk'; }
    else {
      const imp = IMPORTANT_RE.test(t), num = NUMBER_RE.test(t);
      I = clamp(0.35 + (imp ? 0.3 : 0) + (num ? 0.2 : 0) + (t.length > 280 ? 0.05 : 0));
      notes.I = [imp && 'rule / decision / key words', num && 'numbers, amounts or addresses'].filter(Boolean).join(' + ') || 'ordinary message';
    }
    let N = 0.5;
    if (Array.isArray(earlier)) {
      const mine = new Set(tokens(t));
      let max = 0;
      for (const e of earlier) { const j = jaccard(mine, new Set(tokens(e))); if (j > max) max = j; }
      N = earlier.length ? clamp(1 - max * 1.4) : 1;
      notes.N = earlier.length ? (N > 0.7 ? 'says something new' : N > 0.35 ? 'partly repeats earlier messages' : 'mostly a repeat') : 'first message';
    } else notes.N = 'not measured';
    const U = URGENT_RE.test(t) ? 0.8 : 0;
    notes.U = U ? 'time words (today, asap, deadline…)' : 'no time pressure';
    return { f: { I, N, U }, notes };
  }

  // Score of an item that does not depend on a question: every factor except R.
  function standing(f, weights) {
    const w = { ...(weights || DEFAULT_WEIGHTS), R: 0 };
    return round(combine({ R: 0, ...f }, w));
  }
  const level = S => S >= 0.6 ? 'high' : S >= 0.45 ? 'medium' : 'low';

  // Salience of a message at the moment it is written (stored as msg.sal).
  function messageSalience(msg, earlier) {
    const sig = textSignals(msg.content, earlier);
    const C = msg.role === 'user' ? 0.8 : 0.6;
    const f = Object.fromEntries(Object.entries({ T: 1, ...sig.f, C }).map(([k, v]) => [k, round(v)]));
    const S = standing(f);
    return { f, notes: { ...sig.notes, T: 'just written', C: `${msg.role} message` }, S, level: level(S) };
  }

  // Past chat messages at retrieval time: relevance + age + the signals stored when written.
  function messageFactors(msg, ctx) {
    const now = ctx.now || Date.now();
    const r = textRelevance(ctx, msg.content, msg.vec);
    const ageDays = (now - Date.parse(msg.ts)) / 864e5;
    const C = msg.role === 'user' ? 0.8 : 0.6;
    const sig = msg.sal ? { f: msg.sal.f, notes: msg.sal.notes || {} } : textSignals(msg.content, null);
    return {
      f: { R: r.value, T: halfLife(ageDays, 30), I: sig.f.I, N: sig.f.N, U: sig.f.U, C },
      notes: { R: r.note, T: `${ageText(ageDays)}, half-life 30 d`, I: sig.notes.I || '', N: sig.notes.N || '', U: sig.notes.U || '', C: `${msg.role} message` },
    };
  }

  // Novelty of a new item vs existing vectors: 1 − highest similarity.
  function noveltyAgainst(vec, others) {
    let max = 0;
    for (const o of others) { const c = cosine(vec, o); if (c !== null && c > max) max = c; }
    return clamp(1 - max);
  }

  // ---------- crypto events ----------
  const FLAG_URGENCY = {
    security_alert: 1, drainer_pattern: 1, compromised_counterparty: 0.9, phishing_contract: 0.9,
    unlimited_approval: 0.7, mixer: 0.6, new_wallet: 0.4, contract_upgrade: 0.5,
  };
  const SOURCE_RELIABILITY = { onchain: 1, explorer_api: 0.85, exchange_api: 0.8, mempool: 0.6, social: 0.3 };

  // History for novelty: walks events in time order and records what each one looked
  // like compared with everything before it (counterparties seen, amount z-score).
  function buildEventHistory(events, myWallets) {
    const mine = new Set((myWallets || []).map(a => a.toLowerCase()));
    const sorted = [...events].sort((a, b) => a.ts.localeCompare(b.ts));
    const seen = new Set();
    let n = 0, mean = 0, m2 = 0;                       // running amount stats (Welford)
    const info = {};
    for (const e of sorted) {
      const from = (e.from || '').toLowerCase(), to = (e.to || '').toLowerCase();
      const counterparty = mine.has(from) ? to : mine.has(to) ? from : to || from;
      const std = n > 1 ? Math.sqrt(m2 / (n - 1)) : 0;
      const amt = Math.log10(Math.max(1, e.amountUsd || 0));
      info[e.id] = {
        newCounterparty: !!counterparty && !seen.has(counterparty) && n > 0,
        z: std > 0 ? (amt - mean) / std : 0,
        involvesMine: mine.has(from) || mine.has(to),
        warm: n >= 5,                                  // enough history to judge novelty
      };
      if (counterparty) seen.add(counterparty);
      n += 1; const d = amt - mean; mean += d / n; m2 += d * (amt - mean);
    }
    return info;
  }

  function eventFactors(e, ctx) {
    const now = ctx.now || Date.now();
    const rules = ctx.rules || {};
    const h = (ctx.history && ctx.history[e.id]) || {};
    const flags = e.flags || [];

    // R: meaning vs the user's objective, and whether it matches their watch rules.
    const r = textRelevance(ctx, e.text, e.vec);
    const overMin = rules.minUsd != null && (e.amountUsd || 0) >= rules.minUsd;
    const rule = (overMin ? 0.6 : 0) + (h.involvesMine ? 0.4 : 0);
    const R = Math.max(r.value, rule);
    const rNote = [overMin && `≥ ${fmtUsd(rules.minUsd)} rule`, h.involvesMine && 'your wallet', r.note].filter(Boolean).join(' · ');

    // T: half-life in hours (default 24 h).
    const ageH = (now - Date.parse(e.ts)) / 36e5;
    const hlH = ctx.eventHalfLifeHours || 24;
    const T = Math.pow(0.5, Math.max(0, ageH) / hlH);

    // I: size of the value at stake (log scale, $10M → 1), more if it is the user's wallet.
    const I = clamp(Math.log10(Math.max(1, e.amountUsd || 0)) / 7 + (h.involvesMine ? 0.1 : 0));

    // N: new counterparty and unusual amount compared with earlier events.
    let N = 0.5, nNote = 'not enough history';
    if (h.warm) {
      N = clamp((h.newCounterparty ? 0.55 : 0) + clamp(Math.abs(h.z) / 3) * 0.45);
      nNote = [h.newCounterparty ? 'new counterparty' : 'known counterparty', `amount z=${h.z.toFixed(1)}`].join(' · ');
    }

    // U: strongest risk flag.
    let U = 0, uNote = 'no risk flags';
    const all = e.type === 'security_alert' ? [...flags, 'security_alert'] : flags;
    for (const fl of all) if ((FLAG_URGENCY[fl] || 0) > U) { U = FLAG_URGENCY[fl]; uNote = `flag: ${fl.replace(/_/g, ' ')}`; }

    // C: how reliable the source is.
    const C = SOURCE_RELIABILITY[e.source] ?? 0.5;

    return {
      f: { R, T, I, N, U, C },
      notes: {
        R: rNote, T: `${ageH < 1 ? Math.round(ageH * 60) + ' min' : ageH.toFixed(1) + ' h'} old, half-life ${hlH} h`,
        I: `${fmtUsd(e.amountUsd || 0)}${h.involvesMine ? ' · your wallet' : ''}`, N: nNote, U: uNote,
        C: `source: ${e.source || 'unknown'}`,
      },
    };
  }

  // ---------- ranking ----------
  // Returns items sorted by S with their factor values, contributions and notes.
  function rank(items, factorFn, ctx, weights) {
    const w = weights || DEFAULT_WEIGHTS;
    const wsum = FACTORS.reduce((s, k) => s + Math.max(0, Number(w[k]) || 0), 0) || 1;
    return items.map(item => {
      const { f, notes } = factorFn(item, ctx);
      const S = combine(f, w);
      const contrib = Object.fromEntries(FACTORS.map(k => [k, round((Math.max(0, Number(w[k]) || 0) * f[k]) / wsum)]));
      return { item, S: round(S), f: Object.fromEntries(FACTORS.map(k => [k, round(f[k])])), contrib, notes };
    }).sort((a, b) => b.S - a.S);
  }

  return {
    FACTORS, NAMES, PLAIN, DEFAULT_WEIGHTS, textSignals, standing, level, messageSalience, FLAG_URGENCY, SOURCE_RELIABILITY, MEMORY_HALF_LIFE_DAYS,
    tokens, cosine, combine, rank, memoryFactors, messageFactors, eventFactors, buildEventHistory, noveltyAgainst,
  };
})();
if (typeof module !== 'undefined') module.exports = Salience;
