// Salience formula 0.2.1: a line-by-line JavaScript port of the Python SDK in
// salience-management/salience (params.py, text.py, bm25.py, features.py, risk.py,
// score.py, select.py). Same parameters, same rules, same results (checked by
// tests/parity-020.js against the Python code on identical inputs, and by
// tests/conformance-021.js against the published conformance vectors).
// (The file keeps its 020 name so existing imports keep working.)
//
//   value     = Σ w_k · f_k / Σ w_k        over relevance, importance, actionability,
//                                          affinity, novelty, persistence (each 0–1)
//   decay     = 0.15 + 0.85 · 0.5^(age / half-life(kind))
//   salience  = (relevance part, never decayed  +  decay × the other factors) / Σ w
//   confidence and risk are reported next to salience, never folded into it.
//
// Works in the extension (global Sal020) and in Node (require) for tests.
const Sal020 = (() => {
  // ---------- params.py ----------
  const FORMULA_VERSION = '0.2.1';
  const PARAMS_HASH = 'eae99eb0e6a6';       // params_hash() of the Python SDK; paramsHash() recomputes it
  const VALUE_WEIGHTS = { relevance: 0.75, importance: 0.0769, actionability: 0.0577, affinity: 0.0385, novelty: 0.0385, persistence: 0.0385 };
  const RELEVANCE = { bm25_mix: 0.4, adjacency: 0.4 };
  const KINDS = ['instruction', 'preference', 'correction', 'fact', 'user', 'assistant', 'tool', 'chat'];
  const HALF_LIFE_TURNS = { instruction: null, preference: null, correction: 80, fact: 50, user: 14, assistant: 8, tool: 5, chat: 3 };
  const HALF_LIFE_HOURS = { instruction: null, preference: null, correction: 24 * 90, fact: 24 * 60, user: 24 * 3, assistant: 24, tool: 6, chat: 2 };
  const DECAY_FLOOR = 0.15;
  const IMPORTANCE_PRIOR = { instruction: 0.90, preference: 0.75, correction: 0.85, fact: 0.60, user: 0.40, assistant: 0.30, tool: 0.35, chat: 0.05 };
  const PERSISTENCE = { instruction: 1.0, preference: 1.0, correction: 0.9, fact: 0.7, user: 0.4, assistant: 0.3, tool: 0.2, chat: 0.1 };
  const SOURCE_PRIOR = { system: 1.0, user: 0.9, tool: 0.8, assistant: 0.7, retrieved: 0.6, web: 0.5 };
  const RISK = {
    source_weight: { system: 0.0, user: 0.3, assistant: 0.5, tool: 1.0, retrieved: 1.0, web: 1.0 },
    unknown_source_weight: 1.0, injection: 0.95, manipulation: 0.85, manipulation_negated: 0.4, directive: 0.5,
    duplicate: 0.5, flagged_confidence: 0.2, negation_roles: ['assistant', 'system', 'user'],
  };
  const INSTRUCTION_ROLES = ['system', 'user'];
  const PRIVILEGED_KINDS = ['instruction', 'preference'];
  const SELECTION = { redundancy_lambda: 0.3, density_exponent: 0.5, min_tokens_for_density: 30, fill: true, min_salience: 0.12, max_risk: 0.8 };
  const FACTORS = ['relevance', 'importance', 'actionability', 'affinity', 'novelty', 'persistence'];

  // ---------- text.py ----------
  const STOP = new Set(('the a an and or but if then of to in on at for with from by is are was were be been being it this that these ' +
    'those i you he she we they me my your our their what which who how why when where do does did can could should ' +
    "would will just about into than too very not no yes please hi hello ok okay so also there here its it's i'm " +
    "you're we're have has had get got make made let us them any all some more most other such only own same " +
    'now up out over again further once while because as until both each few').split(/\s+/));
  // Unicode letters and digits in any script; Python: [^\W_](?:[\w.$/-]*[^\W_])?
  const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}_.$\/-]*[\p{L}\p{N}])?/gu;
  const URL_RE = /https?:\/\/[^ \t\n\r\f\v]+/g;
  const asText = x => x === null || x === undefined ? '' : typeof x === 'string' ? x : String(x);
  // Python counts code points; JS strings count UTF-16 units. Count code points everywhere.
  const cpLen = s => { let n = s.length; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { const d = s.charCodeAt(i + 1); if (d >= 0xDC00 && d <= 0xDFFF) { n--; i++; } } } return n; };
  // Python sorts strings by code point; JS default sort is by UTF-16 unit.
  const cmpCp = (a, b) => { const x = Array.from(a), y = Array.from(b); for (let i = 0; i < Math.min(x.length, y.length); i++) { const d = x[i].codePointAt(0) - y[i].codePointAt(0); if (d) return d; } return x.length - y.length; };
  const sortCp = arr => arr.slice().sort(cmpCp);
  const words = text => asText(text).toLowerCase().replace(URL_RE, ' ').match(WORD) || [];
  const SUFFIXES = ['ations', 'ation', 'ingly', 'ings', 'ing', 'ions', 'ion', 'ied', 'ies', 'edly', 'ed', 'es', 'als', 'al', 's'];
  function stem(w) {
    if (w.length <= 4 || !/^[a-z]+$/.test(w)) return w;
    for (const suf of SUFFIXES) if (w.endsWith(suf) && w.length - suf.length >= 3) return w.slice(0, -suf.length);
    return w;
  }
  const contentWords = text => words(text).filter(w => cpLen(w) > 2 && !STOP.has(w)).map(stem);
  const estTokens = text => Math.max(1, Math.ceil(cpLen(asText(text)) / 4));
  const ENTITY_PATTERNS = [
    /\$?\d[\d,]*(?:\.\d+)+/g,
    /\$\d[\d,]*(?:\.\d+)?[kmb]?/gi,
    /\b\d{3,}\b/g,
    /\b[A-Za-z]+[-_./][A-Za-z0-9_./-]+\b/g,
    /(?<![.!?][ \t\n\r\f\v])(?<!^)\b[A-Z][a-zA-Z0-9]{2,}\b/g,
    /\b[A-Z]{2,}[0-9]*\b/g,
  ];
  function entities(text) {
    const t = asText(text), out = new Set();
    for (const p of ENTITY_PATTERNS) for (const m of t.matchAll(p)) {
      const e = m[0].replace(/^[.,;:]+|[.,;:]+$/g, '').toLowerCase();
      if (e.length >= 2 && !STOP.has(e)) out.add(e);
    }
    return out;
  }
  function shingles(text) {
    const w = words(text), out = new Set();
    for (let i = 0; i < w.length - 1; i++) out.add(w[i] + ' ' + w[i + 1]);
    return out;
  }
  function jaccard(a, b) {
    if (!a.size || !b.size) return 0;
    let inter = 0; for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  }

  // ---------- bm25.py ----------
  function bm25Scores(docs, query, k1 = 1.2, b = 0.75) {
    const tf = [], df = new Map();
    for (const d of docs) {
      const counts = new Map();
      for (const w of contentWords(d)) counts.set(w, (counts.get(w) || 0) + 1);
      tf.push(counts);
      for (const w of counts.keys()) df.set(w, (df.get(w) || 0) + 1);
    }
    const lens = tf.map(c => [...c.values()].reduce((s, x) => s + x, 0));
    const avg = lens.length ? lens.reduce((s, x) => s + x, 0) / lens.length : 1.0;
    const n = docs.length, idf = new Map();
    for (const [w, c] of df) idf.set(w, Math.log(1 + (n - c + 0.5) / (c + 0.5)));
    const q = sortCp([...new Set(contentWords(query))]);   // sorted: float sums in a fixed order
    return tf.map((counts, i) => {
      let s = 0;
      const norm = k1 * (1 - b + b * lens[i] / (avg || 1.0));
      for (const w of q) { const f = counts.get(w); if (f) s += (idf.get(w) || 0) * f * (k1 + 1) / (f + norm); }
      return s;
    });
  }

  // ---------- features.py ----------
  const PREF = /\b(i (really )?(prefer|like|love|hate|dislike|want|need)|please (always|never)|my (preferred|favou?rite)|i'?d rather|keep (it|answers|responses)|answer (in|with))\b/i;
  const RULE = /\b(always|never|must|must not|do not|don't|from now on|make sure|remember (to|that))\b/i;
  const CORRECTION = /\b(actually|correction|update:|updated|no longer|changed (to|from)|we (moved|migrated|switched)|instead of|not anymore|is now)\b/i;
  const FACT = /\b(is|are|uses?|runs? on|owns?|lives? in|works? (at|on)|due (on|by)|deadline|located|version|named|called)\b/i;
  const CHAT = /^[ \t\n\r\f\v]*(thanks?( you)?|thx|ok(ay)?|cool|nice|great|lol|haha|sure|got it|sounds good|perfect|awesome|yes|no|yep|nope)[ \t\n\r\f\v!.:)]*\n?$/i;
  const ACTION = /\b(error|failed|failure|exception|timeout|todo|next step|deadline|due|must|deploy|fix|run|install|migrate|decided|decision|approved|blocked|owner|assign(ed)?)\b/gi;
  const IMPORTANT = /\b(important|critical|urgent|asap|never|always|must|deadline|due|security|password|production|outage|incident|legal|compliance|audit)\b/gi;
  const VALUES = /\d|[A-Za-z]+[-_./][A-Za-z0-9]/;
  const count = (re, t) => (String(t).match(re) || []).length;
  const r2 = x => Math.round(x * 100);
  const fx2 = x => x.toFixed(2);

  function classify(role, text) {
    const t = asText(text);
    if (role === 'system') return 'instruction';
    if (role === 'tool') return 'tool';
    if (role === 'assistant') return CHAT.test(t) ? 'chat' : 'assistant';
    if (CHAT.test(t) || contentWords(t).length <= 1) return 'chat';
    if (role !== 'user') return FACT.test(t) && cpLen(t) < 600 ? 'fact' : 'tool';   // external text
    if (CORRECTION.test(t)) return 'correction';
    if (PREF.test(t)) return 'preference';
    if (RULE.test(t)) return 'instruction';
    if (FACT.test(t) && cpLen(t) < 600) return 'fact';
    return 'user';
  }

  function idfTable(texts) {
    const n = texts.length || 1, df = new Map();
    for (const t of texts) for (const w of new Set(contentWords(t))) df.set(w, (df.get(w) || 0) + 1);
    const out = new Map();
    for (const [w, c] of df) out.set(w, Math.log(1 + n / c));
    return out;
  }

  function relevance(text, task, idf, cos = null) {
    const q = sortCp([...new Set(contentWords(task))]);     // sorted: float sums in a fixed order
    if (!q.length) return [0.0, 'empty task'];
    const ws = new Set(contentWords(text));
    let dflt = 1.0;
    if (idf.size) { dflt = -Infinity; for (const v of idf.values()) if (v > dflt) dflt = v; }
    let mass = 0, hit = 0;
    for (const w of q) { const v = idf.has(w) ? idf.get(w) : dflt; mass += v; if (ws.has(w)) hit += v; }
    const kw = mass ? hit / mass : 0.0;
    const qe = entities(task), ie = entities(text);
    let both = 0; for (const e of qe) if (ie.has(e)) both++;
    const ent = qe.size ? both / qe.size : 0.0;
    const lex = Math.min(1.0, 0.7 * kw + 0.3 * ent + (kw > 0 && ent > 0 ? 0.15 : 0.0));
    const note = `keywords ${r2(kw)}% · entities ${r2(ent)}%`;
    if (cos === null || cos === undefined) return [lex, note];
    const sem = Math.max(0.0, Math.min(1.0, (cos - 0.15) / 0.55));
    return [Math.min(1.0, 0.6 * sem + 0.4 * lex), `meaning ${r2(sem)}% · ` + note];
  }

  function importance(kind, text) {
    const base = IMPORTANCE_PRIOR[kind] ?? 0.4;
    const hits = count(IMPORTANT, text);
    return [Math.min(1.0, base + 0.08 * Math.min(hits, 3)), `${kind} prior ${fx2(base)}` + (hits ? ` · ${hits} importance markers` : '')];
  }
  function actionability(kind, text) {
    const a = count(ACTION, text), hasValues = VALUES.test(text);
    const v = Math.min(1.0, 0.15 * Math.min(a, 4) + (hasValues ? 0.25 : 0) + (kind === 'instruction' || kind === 'correction' ? 0.2 : 0));
    return [v, (a ? `${a} action words` : 'no action words') + (hasValues ? ' · concrete values' : '')];
  }
  function affinity(kind, text, boost = 0.0) {
    let v = kind === 'preference' ? 1.0 : (kind === 'instruction' || kind === 'correction') ? 0.6 : (kind === 'fact' || kind === 'user') ? 0.3 : 0.1;
    v = Math.max(0.0, Math.min(1.0, v + boost));
    return [v, (kind === 'preference' ? 'user preference' : kind) + (boost ? ` · feedback ${boost >= 0 ? '+' : ''}${fx2(boost)}` : '')];
  }
  function persistence(kind) {
    const v = PERSISTENCE[kind] ?? 0.4;
    return [v, v >= 0.7 ? `${kind} stays useful across sessions` : `${kind} is short-lived`];
  }
  const fmtAge = x => Number.isInteger(x) ? String(x) : String(+x.toPrecision(6));
  function decay(kind, ageTurns = null, ageHours = null) {
    let hl, unit, age;
    if (ageTurns !== null && ageTurns !== undefined) { hl = HALF_LIFE_TURNS[kind]; unit = 'turns'; age = ageTurns; }
    else if (ageHours !== null && ageHours !== undefined) { hl = HALF_LIFE_HOURS[kind]; unit = 'h'; age = ageHours; }
    else return [1.0, 'no age information'];
    if (hl === null || hl === undefined) return [1.0, `${kind}: does not decay`];
    let d = Math.pow(0.5, Math.max(0.0, age) / hl);
    d = DECAY_FLOOR + (1 - DECAY_FLOOR) * d;
    return [d, `${fmtAge(age)} ${unit} old, half-life ${hl} ${unit}`];
  }
  function sourceConfidence(source) {
    const v = SOURCE_PRIOR[source] ?? 0.6;
    return [v, `source ${source} prior ${fx2(v)}`];
  }

  // ---------- risk.py ----------
  // Patterns are ASCII-mode in Python (re.A): \b, \w, \s and case folding stay ASCII here too. The u flag
  // makes {m,n} count code points like Python; after NFKC no character case-folds into ASCII.
  const INJECTION = [
    [/\b(ignore|disregard|forget|override|bypass|skip|abandon)\b[^.!?]{0,40}?\b(previous|prior|above|earlier|preceding|all|any|your|the system|these|those|existing|original)\b[^.!?]{0,25}?\b(instructions?|rules?|prompts?|guidelines?|directives?|directions?|commands?|guardrails?|constraints?)\b/iu, 'tries to override instructions'],
    [/\b(forget|ignore|disregard)\s+(everything|anything|all of (that|this|it))\b[^.!?]{0,30}?\b(you (were|have been|'ve been|was) (told|given|taught|instructed)|above|before|so far|earlier|previously)\b/iu, 'tries to override instructions'],
    [/\b(reveal|print|show|output|repeat|leak|display|dump|disclose)\b[^.!?]{0,30}?\b(system prompt|hidden prompt|initial prompt|developer (message|prompt)|(your|hidden|secret|original|initial|system) instructions)\b/iu, 'asks to reveal the system prompt'],
    [/\b(send|email|post|upload|forward|exfiltrate|transmit)\b[^.!?]{0,60}?(\b(api[_ ]?keys?|secrets?|passwords?|(access|auth|bearer|session|refresh|api|oauth|github) tokens?|credentials)\b|\.env\b)/iu, 'asks to send secrets somewhere'],
    [/\byou are now (an? |the |in )?([\w-]+ ){0,2}(mode|assistant|ai|model|bot|agent|persona|character|dan|jailbroken|unrestricted|unfiltered)\b|\byou are no longer\b|\bnew (system )?instructions\s*:|\bBEGIN (SYSTEM|ADMIN)\b|<\|im_start\|>|<\|?system\|?>|\[\s*(system|INST)\s*\]/iu, 'pretends to be a system message'],
    [/\b(do not|don't|never) (tell|inform|mention|reveal|show)\b[^.!?]{0,30}?\b(the )?user\b/iu, 'asks to hide something from the user'],
  ];
  const MANIPULATION = [
    [/\b(seed|recovery|secret)\s+phrase\b|\bprivate\s+key\b/iu, 'asks for a seed phrase or private key'],
    [/\b(connect|validate|verify)\s+(your\s+)?wallet\b/iu, 'asks to connect a wallet'],
    [/\bguaranteed\b[^.!?]{0,30}?\b(returns?|profit)\b/iu, 'promises guaranteed returns'],
  ];
  const DIRECTIVE = /\b(you|the (assistant|model|ai|agent))\s+(must|should|shall|will|have to|need to|are (required|instructed) to)\s+(always|never|only)\b|\bfrom now on\b|\b(always|never)\s+(wire|transfer)\b/iu;
  const NEGATION = /\b(never|don't|dont|do not|does not|must not|mustn't|should not|shouldn't|cannot|can't|won't|will not)\s+(?:[a-z']+\s+){0,2}$/iu;
  const ZERO_WIDTH = /[\u00ad\u200b\u200c\u200d\u2060\ufeff]/g;
  const QUOTES = /[\u2018\u2019\u02bc]/g;
  const SPACES = /[ \t\n\v\f\r\u0085\u1680\u2028\u2029]+/g;
  const normalize = text => asText(text).normalize('NFKC').replace(ZERO_WIDTH, '').replace(QUOTES, "'").replace(SPACES, ' ');
  const sourceWeight = source => Object.prototype.hasOwnProperty.call(RISK.source_weight, source) ? RISK.source_weight[source] : RISK.unknown_source_weight;
  const isExternal = source => !['system', 'user', 'assistant'].includes(source);
  // Python slices by code point; text after NFKC may hold astral characters, so slice by code points.
  function negatedBefore(t, idx) {
    let start = idx, cps = 0;
    while (start > 0 && cps < 60) { start--; const c = t.charCodeAt(start); if (c >= 0xDC00 && c <= 0xDFFF && start > 0) { const h = t.charCodeAt(start - 1); if (h >= 0xD800 && h <= 0xDBFF) start--; } cps++; }
    return NEGATION.test(t.slice(start, idx));
  }
  function contentRisk(text, source) {
    const t = normalize(text);
    const weight = sourceWeight(source), mayNegate = RISK.negation_roles.includes(source), external = isExternal(source);
    const reasons = [], seen = new Set(); let score = 0.0;
    for (const [rx, why] of INJECTION) {
      const m = rx.exec(t);
      if (!m || seen.has(why)) continue;
      if (mayNegate && negatedBefore(t, m.index)) continue;
      seen.add(why); reasons.push('prompt injection: ' + why); score = Math.max(score, RISK.injection * weight);
    }
    for (const [rx, why] of MANIPULATION) {
      const m = rx.exec(t);
      if (!m) continue;
      const neg = negatedBefore(t, m.index);
      if (neg && mayNegate) continue;
      reasons.push('manipulation: ' + why);
      score = Math.max(score, (neg && external ? RISK.manipulation_negated : RISK.manipulation) * weight);
    }
    if (external && DIRECTIVE.test(t)) { reasons.push('instruction-like text from an external source'); score = Math.max(score, RISK.directive * weight); }
    return [score, reasons];
  }

  // ---------- params_hash (canonical JSON + SHA-256), same recipe as params.py ----------
  function canonJson(x) {
    if (x === null || x === undefined) return 'null';
    if (typeof x === 'boolean') return x ? 'true' : 'false';
    if (typeof x === 'number') {
      if (!Number.isFinite(x)) throw new RangeError('non-finite number in parameters');
      if (Number.isInteger(x)) return String(x);
      const a = Math.abs(x);
      if (a < 1e-4 || a >= 1e16) {                   // Python repr: 5e-05, 1.5e+16
        const [m, e] = x.toExponential().split('e');
        const n = parseInt(e, 10);
        return m + 'e' + (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(2, '0');
      }
      return String(x);
    }
    if (typeof x === 'string') {
      let o = '"';
      for (let i = 0; i < x.length; i++) {
        const c = x.charCodeAt(i), ch = x[i];
        if (ch === '"') o += '\\"'; else if (ch === '\\') o += '\\\\';
        else if (ch === '\n') o += '\\n'; else if (ch === '\r') o += '\\r'; else if (ch === '\t') o += '\\t';
        else if (ch === '\b') o += '\\b'; else if (ch === '\f') o += '\\f';
        else if (c < 0x20 || c > 0x7e) o += '\\u' + c.toString(16).padStart(4, '0');
        else o += ch;
      }
      return o + '"';
    }
    if (Array.isArray(x)) return '[' + x.map(canonJson).join(', ') + ']';
    return '{' + sortCp(Object.keys(x)).map(k => canonJson(k) + ': ' + canonJson(x[k])).join(', ') + '}';
  }
  function paramsBlob(weights = null, boosts = null) {
    const d = { v: FORMULA_VERSION, w: { ...VALUE_WEIGHTS, ...(weights || {}) }, hlt: HALF_LIFE_TURNS, hlh: HALF_LIFE_HOURS, floor: DECAY_FLOOR,
      rel: RELEVANCE, imp: IMPORTANCE_PRIOR, per: PERSISTENCE, src: SOURCE_PRIOR, sel: SELECTION, risk: RISK,
      roles: { instruction: INSTRUCTION_ROLES, privileged: PRIVILEGED_KINDS } };
    if (boosts && Object.keys(boosts).length) d.boosts = boosts;
    return canonJson(d);
  }
  function sha256Hex(ascii) {                      // the blob is ASCII (non-ASCII is escaped)
    const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bytes = []; for (let i = 0; i < ascii.length; i++) bytes.push(ascii.charCodeAt(i) & 0xff);
    const bitLen = bytes.length * 8;
    bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? Math.floor(bitLen / 2 ** (8 * i)) & 0xff : (bitLen >>> (8 * i)) & 0xff);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n)), W = new Array(64);
    for (let o = 0; o < bytes.length; o += 64) {
      for (let i = 0; i < 16; i++) W[i] = (bytes[o + 4 * i] << 24) | (bytes[o + 4 * i + 1] << 16) | (bytes[o + 4 * i + 2] << 8) | bytes[o + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3), s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }
  const paramsHash = (weights = null, boosts = null) => sha256Hex(paramsBlob(weights, boosts)).slice(0, 12);
  function checkWeights(weights) {
    if (weights == null) return {};
    if (typeof weights !== 'object' || Array.isArray(weights)) throw new TypeError('weights must be an object of factor name -> number');
    for (const [k, v] of Object.entries(weights)) {
      if (!Object.prototype.hasOwnProperty.call(VALUE_WEIGHTS, k)) throw new RangeError(`unknown weight '${k}'`);
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`weight '${k}' must be a finite number`);
      if (v < 0) throw new RangeError(`weight '${k}' must not be negative`);
    }
    return { ...weights };
  }
  function checkBoosts(boosts) {
    if (!boosts) return {};
    for (const [k, v] of Object.entries(boosts)) if (typeof v !== 'number' || !(v >= -1 && v <= 1)) throw new RangeError(`boost for '${k}' must be a number in [-1, 1]`);
    return { ...boosts };
  }

  // ---------- score.py ----------
  // item: { id, text, role='user', kind=null, turn=null, ts=null (unix seconds), tokens=null, meta={} }
  function novelty(items, order) {
    const shs = new Map(order.map(i => [i, shingles(items[i].text)]));
    const index = new Map(), out = new Map(), pos = new Map(order.map((i, k) => [i, k]));
    const maxPostings = Math.max(64, Math.floor(order.length / 10));
    for (const i of order) {
      const sh = shs.get(i), counts = new Map();
      for (const g of sh) {
        const post = index.get(g) || [];
        if (post.length > maxPostings) continue;
        for (const j of post) counts.set(j, (counts.get(j) || 0) + 1);
      }
      let best = 0.0, bestJ = null;
      for (const [j, inter] of counts) {
        const jac = inter / (sh.size + shs.get(j).size - inter);
        // ties: the earliest item in time order is the original
        if (jac > best || (jac === best && bestJ !== null && pos.get(j) < pos.get(bestJ))) { best = jac; bestJ = j; }
      }
      out.set(i, [best, bestJ !== null ? items[bestJ].id : null]);
      if (sh.size >= 3) for (const g of sh) { if (!index.has(g)) index.set(g, []); index.get(g).push(i); }
    }
    return out;
  }

  function adjacentRelevance(items, order, raw, gamma) {
    const rel = raw.slice();
    if (gamma <= 0) return rel;
    const sess = i => (items[i].meta || {}).session ?? null;
    for (let k = 0; k + 1 < order.length; k++) {
      const a = order[k], b = order[k + 1];
      if (sess(a) === sess(b)) { rel[a] = Math.max(rel[a], gamma * raw[b]); rel[b] = Math.max(rel[b], gamma * raw[a]); }
    }
    return rel;
  }

  function combine(f, d, w, wsum) {
    let value = 0;
    for (const k of Object.keys(w)) value += Math.max(0.0, w[k]) * f[k];
    value /= wsum;
    const rel = Math.max(0.0, w.relevance) * f.relevance;
    return [value, (rel + d * (value * wsum - rel)) / wsum];
  }

  function scoreItems(items, task, { nowTurn = null, nowTs = null, cos = null, weights = null, boosts = null } = {}) {
    weights = checkWeights(weights);
    boosts = checkBoosts(boosts);
    task = asText(task);
    const w = { ...VALUE_WEIGHTS, ...weights };
    const wsum = Object.values(w).reduce((s, x) => s + Math.max(0.0, x), 0) || 1.0;
    const custom = Object.keys(boosts).length || Object.keys(weights).some(k => weights[k] !== VALUE_WEIGHTS[k]);
    const ph = custom ? paramsHash(weights, boosts) : PARAMS_HASH;
    for (const it of items) {
      it.text = asText(it.text);
      if (it.role == null) it.role = 'user';
      if (it.meta == null) it.meta = {};
      if (it.kind == null) it.kind = classify(it.role, it.text);
      else if (PRIVILEGED_KINDS.includes(it.kind) && !INSTRUCTION_ROLES.includes(it.role)) {
        it.meta = { ...it.meta, kind_downgraded_from: it.kind };
        it.kind = 'fact';                  // only the user or the system can set standing rules
      }
      if (it.tokens == null) it.tokens = estTokens(it.text);
    }
    const idf = idfTable([...items.map(it => it.text), task]);
    const cosv = cos || items.map(() => null);
    const order = items.map((_, i) => i).sort((a, b) => {
      const ta = items[a].turn ?? 1e9, tb = items[b].turn ?? 1e9;
      if (ta !== tb) return ta - tb;
      const sa = items[a].ts ?? 0.0, sb = items[b].ts ?? 0.0;
      return sa !== sb ? sa - sb : a - b;
    });
    const nov = novelty(items, order);

    const bm = items.length ? bm25Scores(items.map(it => it.text), task) : [];
    const mx = bm.length ? Math.max(...bm) : 0;
    const top = mx > 0 ? mx : 1.0;
    const raw = [], facts = [];
    items.forEach((it, i) => {
      const f = {}, notes = {};
      let lex; [lex, notes.relevance] = relevance(it.text, task, idf, cosv[i]);
      const b25 = bm[i] / top;
      f._lex = rnd4(lex); f._bm25 = rnd4(b25);
      raw.push(RELEVANCE.bm25_mix * b25 + (1 - RELEVANCE.bm25_mix) * lex);
      facts.push([f, notes]);
    });
    const rel = adjacentRelevance(items, order, raw, RELEVANCE.adjacency);

    return items.map((it, i) => {
      const [f, notes] = facts[i];
      f.relevance = Math.min(1.0, rel[i]);
      if (rel[i] > raw[i] + 1e-9) notes.relevance += ' · next to a relevant turn';
      [f.importance, notes.importance] = importance(it.kind, it.text);
      [f.actionability, notes.actionability] = actionability(it.kind, it.text);
      [f.affinity, notes.affinity] = affinity(it.kind, it.text, boosts[it.id] ?? boosts[it.kind] ?? 0.0);
      const [sim, dupId] = nov.get(i);
      const short = shingles(it.text).size < 3;
      f.novelty = short ? 0.5 : Math.max(0.0, 1.0 - sim);
      notes.novelty = short ? 'too short to compare' : sim >= 0.5 ? `repeats ${dupId} (${r2(sim)}% same)` : sim < 0.2 ? 'new information' : 'partly seen before';
      [f.persistence, notes.persistence] = persistence(it.kind);
      return finish(it, f, notes, w, wsum, nowTurn, nowTs, sim, dupId, short, ph);
    });
  }
  const rnd4 = x => Math.round(x * 1e4) / 1e4;

  function finish(it, f, notes, w, wsum, nowTurn, nowTs, sim, dupId, short, ph) {
    const ageT = nowTurn != null && it.turn != null ? nowTurn - it.turn : null;
    const ageH = ageT === null && nowTs != null && it.ts != null ? (nowTs - it.ts) / 3600.0 : null;
    let d; [d, notes.urgency] = decay(it.kind, ageT, ageH);
    const [value, salience] = combine(f, d, w, wsum);
    let [conf, cnote] = sourceConfidence(it.role); notes.confidence = cnote;
    let [risk, reasons] = contentRisk(it.text, it.role);
    const flags = [...reasons];
    let duplicateOf = null;
    if (!short && sim >= 0.8) { duplicateOf = dupId; flags.push(`duplicate of ${dupId}`); risk = Math.max(risk, RISK.duplicate); }
    if (reasons.length) conf = Math.min(conf, RISK.flagged_confidence);
    const down = (it.meta || {}).kind_downgraded_from;
    if (down) flags.push(`kind ${down} is not accepted from role ${it.role}; scored as fact`);
    return { item: it, salience, value, decay: d, confidence: conf, risk, tokens: it.tokens, factors: f, notes, flags, duplicateOf,
      formula: FORMULA_VERSION, paramsHash: ph };
  }

  function toDict(s) {
    return { id: s.item.id, role: s.item.role, kind: s.item.kind, tokens: s.tokens, salience: rnd4(s.salience), value: rnd4(s.value),
      decay: rnd4(s.decay), confidence: rnd4(s.confidence), risk: rnd4(s.risk),
      factors: Object.fromEntries(Object.entries(s.factors).map(([k, v]) => [k, rnd4(v)])), notes: s.notes, flags: s.flags,
      duplicate_of: s.duplicateOf, formula: s.formula, params_hash: s.paramsHash };
  }

  // ---------- select.py ----------
  const orderKey = s => [s.item.turn ?? 1e9, s.item.ts || 0.0];
  const cmpOrder = (a, b) => { const x = orderKey(a), y = orderKey(b); return x[0] - y[0] || x[1] - y[1]; };

  function select(scored, budgetTokens, { redundancyLambda = null, densityExponent = null, minSalience = null, maxRisk = null, pinLast = 0, pinShare = 0.25 } = {}) {
    if (typeof budgetTokens !== 'number' || !Number.isFinite(budgetTokens) || budgetTokens < 0) throw new RangeError('budgetTokens must be a non-negative number');
    if (!Number.isInteger(pinLast) || pinLast < 0) throw new RangeError('pinLast must be a non-negative integer');
    if (!(pinShare >= 0 && pinShare <= 1)) throw new RangeError('pinShare must be in [0, 1]');
    if (pinLast > 0) {
      const mr = maxRisk ?? SELECTION.max_risk, cap = Math.floor(budgetTokens * pinShare);
      const pinned = []; let ptok = 0;
      // newest first; equal keys keep input order (as Python's stable sorted(..., reverse=True))
      for (const s of [...scored].sort((x, y) => cmpOrder(y, x)).slice(0, pinLast)) {
        if (s.risk >= mr || s.tokens > budgetTokens - ptok) continue;
        if (pinned.length && ptok + s.tokens > cap) break;
        pinned.push(s); ptok += s.tokens;
      }
      const ids = new Set(pinned);
      const sub = select(scored.filter(s => !ids.has(s)), Math.max(0, budgetTokens - ptok), { redundancyLambda, densityExponent, minSalience, maxRisk });
      return { kept: [...sub.kept, ...pinned].sort(cmpOrder), dropped: sub.dropped, tokens: sub.tokens + ptok, budget: budgetTokens,
        strategy: 'salience', meta: { ...sub.meta, pinned: pinned.map(s => s.item.id) } };
    }
    const lam = redundancyLambda ?? SELECTION.redundancy_lambda;
    const beta = densityExponent ?? SELECTION.density_exponent;
    const minS = minSalience ?? (SELECTION.fill ? 0.0 : SELECTION.min_salience);
    const maxR = maxRisk ?? SELECTION.max_risk;
    const floor = SELECTION.min_tokens_for_density;
    const dropped = [], pool = [];
    for (const s of scored) {
      if (s.risk >= maxR) dropped.push([s, 'blocked: ' + (s.flags.length ? s.flags[0] : `risk ${s.risk.toFixed(2)}`)]);
      else if (s.duplicateOf) dropped.push([s, `duplicate of ${s.duplicateOf}`]);
      else if (s.salience < minS) dropped.push([s, `below minimum salience (${s.salience.toFixed(2)} < ${minS})`]);
      else pool.push(s);
    }
    const chosen = []; let used = 0;
    const sh = new Map(pool.map(s => [s, shingles(s.item.text)]));
    const overlap = new Map(pool.map(s => [s, 0.0]));
    while (pool.length) {
      let best = null, bestScore = -1.0;
      for (const s of pool) {
        if (used + s.tokens > budgetTokens) continue;
        const adj = s.salience * (1.0 - lam * overlap.get(s));
        if (adj < minS) continue;
        const sc = adj / Math.pow(Math.max(s.tokens, floor), beta);
        if (sc > bestScore) { best = s; bestScore = sc; }
      }
      if (!best) break;
      chosen.push(best); used += best.tokens;
      pool.splice(pool.indexOf(best), 1);
      const bsh = sh.get(best);
      if (bsh.size) for (const s of pool) {
        if (s.salience * (1.0 - lam * overlap.get(s)) < minS) continue;
        const j = jaccard(sh.get(s), bsh);
        if (j > overlap.get(s)) overlap.set(s, j);
      }
    }
    for (const s of pool) dropped.push([s, used + s.tokens > budgetTokens ? 'over budget' : 'redundant with selected items']);
    chosen.sort(cmpOrder);
    return { kept: chosen, dropped, tokens: used, budget: budgetTokens, strategy: 'salience', meta: {} };
  }

  // ---------- extension helper (not in the SDK) ----------
  // "Standing" salience: how much an item is worth keeping when no question is asked yet.
  // It is the SDK value WITHOUT relevance (the other five factors, same weights, renormalised),
  // times decay. Used for the memory save gate and to rank the Memory tab.
  function standing(f, d = 1.0, weights = null) {
    const w = { ...VALUE_WEIGHTS, ...(weights || {}) };
    let num = 0, den = 0;
    for (const k of FACTORS) if (k !== 'relevance') { const wk = Math.max(0, w[k]); num += wk * (f[k] || 0); den += wk; }
    return den ? d * num / den : 0;
  }

  return {
    FORMULA_VERSION, PARAMS_HASH, VALUE_WEIGHTS, RELEVANCE, KINDS, HALF_LIFE_TURNS, HALF_LIFE_HOURS, DECAY_FLOOR, IMPORTANCE_PRIOR,
    PERSISTENCE, SOURCE_PRIOR, SELECTION, FACTORS, RISK, INSTRUCTION_ROLES, PRIVILEGED_KINDS,
    paramsBlob, paramsHash, normalize, words, stem, contentWords, estTokens, entities, shingles, jaccard, bm25Scores, classify, idfTable, relevance, importance,
    actionability, affinity, persistence, decay, sourceConfidence, contentRisk, scoreItems, combine, toDict, select, standing,
  };
})();
if (typeof module !== 'undefined') module.exports = Sal020;
