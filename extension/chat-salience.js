// How the chat and memory use salience formula 0.2.0 (salience020.js = the SDK port).
// This file only maps the extension's data onto SDK items and adds plain-language labels;
// the scoring itself is the SDK's, unchanged.
//
//   memories      -> items with a kind (from category and importance), the time they were
//                    last updated, and the source "user" (you said it) or "assistant" (inferred)
//   past messages -> items with role user/assistant, kind classified by the SDK, their time
//   new message   -> scored when written, against the earlier messages of its chat
//
// "Standing" salience = the SDK value without relevance (no question asked yet) x decay.
// It ranks the Memory tab and gates new memories.
const ChatSal = (() => {
  const S = typeof Sal020 !== 'undefined' ? Sal020 : require('./salience020.js');

  const PLAIN = {
    relevance: 'Fits your question', importance: 'Important', actionability: 'Actionable',
    affinity: 'Fits you', novelty: 'New info', persistence: 'Lasting',
  };
  const HELP = {
    relevance: 'BM25 + keyword, name and number match with your question (and meaning, when embeddings are on). Never fades.',
    importance: 'Kind of item (rules and corrections high, small talk low) + words like must, never, deadline, security.',
    actionability: 'Would it change what to do next: action words, concrete values, rules.',
    affinity: 'How personal it is: your preferences highest, then rules, facts, chatter.',
    novelty: 'Says something not said before; repeats and near-duplicates score low.',
    persistence: 'Stays useful across sessions: rules and preferences last, status updates fade.',
  };
  const STANDING_KEYS = ['importance', 'actionability', 'affinity', 'novelty', 'persistence'];
  const level = x => x >= 0.6 ? 'high' : x >= 0.4 ? 'medium' : 'low';
  const r3 = x => Math.round(x * 1000) / 1000;
  const memText = m => `${String(m.key || '').replace(/_/g, ' ')}: ${m.value}`;

  // Memory kind for the SDK. The AI's category and 1–5 importance set it (the SDK allows the
  // caller to set a kind). Minor details (importance 1–2) and events are short-lived.
  function memKind(m) {
    if (m.kind && S.KINDS.includes(m.kind)) return m.kind;
    // A preference or instruction keeps its kind even when the AI rates it as minor: the user said it.
    if (m.category === 'preference' || m.category === 'instruction') return m.category;
    if ((m.importance || 3) <= 2) return 'user';
    switch (m.category) {
      case 'event': return 'user';
      default: return m.corrected ? 'correction' : 'fact';       // fact, goal, project
    }
  }
  const memRole = m => (m.basis === 'inferred' ? 'assistant' : 'user');
  const toSec = iso => Date.parse(iso) / 1000;

  function memItem(m) {
    return { id: `mem:${m.id}`, text: memText(m), role: memRole(m), kind: memKind(m), ts: toSec(m.updatedAt || m.createdAt || new Date().toISOString()),
      meta: { session: `mem:${m.id}` }, ref: m };
  }
  function msgItem(m, maxChars) {
    return { id: `msg:${m.id}`, text: m.content, role: m.role === 'assistant' ? 'assistant' : 'user', ts: toSec(m.ts),
      tokens: maxChars ? S.estTokens(m.content.slice(0, maxChars)) : undefined, meta: { session: m.sessionId }, ref: m };
  }

  // Per-factor share of the final salience (they add up to it): relevance is never decayed.
  function contrib(sc) {
    const w = S.VALUE_WEIGHTS, wsum = Object.values(w).reduce((a, b) => a + b, 0);
    return Object.fromEntries(S.FACTORS.map(k => [k, r3((k === 'relevance' ? 1 : sc.decay) * w[k] * sc.factors[k] / wsum)]));
  }

  // Compact record stored in logs and on messages.
  function record(sc, extra = {}) {
    const f = Object.fromEntries(S.FACTORS.map(k => [k, r3(sc.factors[k])]));
    return { formula: S.FORMULA_VERSION, hash: S.PARAMS_HASH, kind: sc.item.kind, S: r3(sc.salience), value: r3(sc.value), decay: r3(sc.decay),
      confidence: r3(sc.confidence), risk: r3(sc.risk), flags: sc.flags, duplicateOf: sc.duplicateOf, f, notes: sc.notes, contrib: contrib(sc), ...extra };
  }

  // Salience of a chat message when it is written: scored with the earlier messages of the
  // same chat (for novelty), no question (relevance 0), just written (no decay).
  function messageSalience(msg, earlier) {
    const items = (earlier || []).map((m, i) => ({ id: `e${i}`, text: m.content, role: m.role === 'assistant' ? 'assistant' : 'user', turn: i, meta: { session: 's' } }));
    items.push({ id: 'this', text: msg.content, role: msg.role === 'assistant' ? 'assistant' : 'user', turn: items.length, meta: { session: 's' } });
    const sc = S.scoreItems(items, '', { nowTurn: items.length - 1 });
    const me = sc[sc.length - 1];
    const st = r3(S.standing(me.factors, 1));
    const rec = record(me);
    return { ...rec, S: st, level: level(st), standing: true };
  }

  // Standing salience of stored memories right now (Memory tab): no question, with decay.
  function memoryStanding(mems, nowMs = Date.now()) {
    if (!mems.length) return [];
    const items = mems.map(memItem);
    const sc = S.scoreItems(items, '', { nowTs: nowMs / 1000 });
    return sc.map(s => { const st = r3(S.standing(s.factors, s.decay)); return { mem: s.item.ref, ...record(s), S: st, level: level(st) }; });
  }

  // Gate for a proposed new memory: its standing salience when saved, compared with the
  // existing memories for novelty and duplicates.
  function proposalSalience(probe, existing) {
    // Compared on the stored value (keys are free text, so "vault_multisig" and
    // "vault_multisig_scheme" with the same value are still a duplicate).
    const items = existing.map(m => ({ ...memItem(m), text: m.value, ts: 0 }));     // existing ones count as "earlier"
    items.push({ ...memItem(probe), text: probe.value, id: 'new', ts: 1 });
    const sc = S.scoreItems(items, '', { nowTs: 1 });
    const me = sc[sc.length - 1];
    const st = r3(S.standing(me.factors, 1));
    const dup = me.duplicateOf ? existing.find(m => `mem:${m.id}` === me.duplicateOf) : null;
    return { ...record(me), S: st, level: level(st), duplicateOfKey: dup ? dup.key : null };
  }

  return { S, PLAIN, HELP, STANDING_KEYS, level, memKind, memItem, msgItem, memText, contrib, record, messageSalience, memoryStanding, proposalSalience };
})();
if (typeof module !== 'undefined') module.exports = ChatSal;
