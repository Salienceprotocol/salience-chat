// Salience context receipts, JavaScript edition (browser extension + Node 18+).
//
// Same format as the Python library salience-receipts 0.1.0 (receipt.py / log.py): a receipt made here
// verifies with `salience-receipts verify`, and a receipt made in Python verifies here. Only WebCrypto
// is used (SHA-256, Ed25519), so nothing is sent anywhere and there are no dependencies.
//
//   body  = canonical JSON (sorted keys, no spaces, UTF-8, Python number format)
//   hash  = SHA-256(body)
//   sig   = Ed25519(body) by the issuer's key; key_id = first 16 hex of SHA-256(public key)
//   items = hashes only, never the texts
//
// API (all async where crypto is involved):
//   Signer.generate() / Signer.fromSeedHex(hex)    .seedHex() .publicKeyHex .keyId .publicInfo()
//   issueFrom({items, selection, task, budget, pinLast, nowTurn, weights, boosts, embedder,
//              inputKinds, signer, prev, meta, issuedAt, sdk})
//   issueSelection(Sal, {items, task, budget, pinLast, nowTurn, weights, boosts, cos, ...})
//   seal(body, signer)   verify(receipt, {trustedKeys, texts, task, requireSignature})
//   parse(jsonText)      (keeps Python float literals exact; use it for receipts made in Python)
//   merkleRoot(hashes)   merkleProof(hashes, i)   verifyProof(hash, path, root)
//   verifyChain(receipts, {trustedKeys, requireSignature, startPrev})   anchor(receipts)
const SalienceReceipts = (() => {
  const TYPE = 'salience.context-receipt';
  const VERSION = 1;
  const subtle = (globalThis.crypto && globalThis.crypto.subtle) || null;
  if (!subtle) throw new Error('WebCrypto is not available');
  const enc = new TextEncoder();

  // ------------------------------------------------------------------ numbers in Python format
  // A float parsed from Python JSON (it had a '.' or an exponent). Canonical output follows Python's repr.
  class PyFloat { constructor(v) { this.v = v; } valueOf() { return this.v; } toJSON() { return this.v; } }

  function pyFloatRepr(x) {
    if (!Number.isFinite(x)) throw new RangeError('NaN and Infinity are not allowed in a receipt');
    if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
    const [m, e] = x.toExponential().split('e');          // shortest round-trip digits
    const exp = parseInt(e, 10);
    const neg = m[0] === '-';
    const digits = m.replace('-', '').replace('.', '');
    if (exp < -4 || exp >= 16) {
      const mant = digits.length > 1 ? digits[0] + '.' + digits.slice(1) : digits;
      return (neg ? '-' : '') + mant + 'e' + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0');
    }
    let s;
    if (exp < 0) s = '0.' + '0'.repeat(-exp - 1) + digits;
    else if (digits.length <= exp + 1) s = digits + '0'.repeat(exp + 1 - digits.length) + '.0';
    else s = digits.slice(0, exp + 1) + '.' + digits.slice(exp + 1);
    return (neg ? '-' : '') + s;
  }

  function numRepr(x) {
    if (x instanceof PyFloat) return pyFloatRepr(x.v);
    if (typeof x === 'bigint') return x.toString();
    if (!Number.isFinite(x)) throw new RangeError('NaN and Infinity are not allowed in a receipt');
    if (Number.isInteger(x)) {
      if (!Number.isSafeInteger(x)) throw new RangeError('integer too large for an exact receipt; use a string');
      return String(x);
    }
    return pyFloatRepr(x);
  }

  // ------------------------------------------------------------------ canonical JSON
  // json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
  const cpCompare = (a, b) => {        // Python sorts str keys by code point
    const A = Array.from(a), B = Array.from(b);
    for (let i = 0; i < Math.min(A.length, B.length); i++) {
      const x = A[i].codePointAt(0), y = B[i].codePointAt(0);
      if (x !== y) return x - y;
    }
    return A.length - B.length;
  };
  function str(s) {
    let o = '"';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i), ch = s[i];
      if (c >= 0xd800 && c <= 0xdbff) {
        const d = s.charCodeAt(i + 1);
        if (!(d >= 0xdc00 && d <= 0xdfff)) throw new RangeError('lone surrogate in text');
        o += ch + s[i + 1]; i++; continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) throw new RangeError('lone surrogate in text');
      if (ch === '"') o += '\\"'; else if (ch === '\\') o += '\\\\';
      else if (ch === '\n') o += '\\n'; else if (ch === '\r') o += '\\r'; else if (ch === '\t') o += '\\t';
      else if (ch === '\b') o += '\\b'; else if (ch === '\f') o += '\\f';
      else if (c < 0x20) o += '\\u' + c.toString(16).padStart(4, '0');
      else o += ch;
    }
    return o + '"';
  }
  function canonStr(x) {
    if (x === null || x === undefined) return 'null';
    if (typeof x === 'boolean') return x ? 'true' : 'false';
    if (typeof x === 'number' || typeof x === 'bigint' || x instanceof PyFloat) return numRepr(x);
    if (typeof x === 'string') return str(x);
    if (Array.isArray(x)) return '[' + x.map(v => canonStr(v === undefined ? null : v)).join(',') + ']';
    if (typeof x === 'object') {
      const keys = Object.keys(x).filter(k => x[k] !== undefined).sort(cpCompare);
      return '{' + keys.map(k => str(k) + ':' + canonStr(x[k])).join(',') + '}';
    }
    throw new TypeError('cannot put ' + typeof x + ' in a receipt');
  }
  const canon = obj => enc.encode(canonStr(obj));

  // JSON.parse that keeps Python floats (1.0 stays a float) so canonical bytes match the issuer's.
  function parse(text) {
    let i = 0;
    const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
    const val = () => {
      ws();
      const c = text[i];
      if (c === '{') {
        i++; const o = {}; ws();
        if (text[i] === '}') { i++; return o; }
        for (;;) {
          ws(); const k = val(); if (typeof k !== 'string') throw new SyntaxError('bad key at ' + i);
          ws(); if (text[i++] !== ':') throw new SyntaxError('expected : at ' + i);
          o[k] = val(); ws();
          if (text[i] === ',') { i++; continue; }
          if (text[i] === '}') { i++; return o; }
          throw new SyntaxError('expected , or } at ' + i);
        }
      }
      if (c === '[') {
        i++; const a = []; ws();
        if (text[i] === ']') { i++; return a; }
        for (;;) {
          a.push(val()); ws();
          if (text[i] === ',') { i++; continue; }
          if (text[i] === ']') { i++; return a; }
          throw new SyntaxError('expected , or ] at ' + i);
        }
      }
      if (c === '"') {
        let j = i + 1;
        while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
        const s = JSON.parse(text.slice(i, j + 1)); i = j + 1; return s;
      }
      const m = /^-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
      if (m) {
        i += m[0].length;
        if (m[1] || m[2]) return new PyFloat(Number(m[0]));
        const n = Number(m[0]);
        return Number.isSafeInteger(n) ? n : BigInt(m[0]);
      }
      for (const [w, v] of [['true', true], ['false', false], ['null', null]]) if (text.startsWith(w, i)) { i += w.length; return v; }
      throw new SyntaxError('unexpected character at ' + i);
    };
    const out = val(); ws();
    if (i !== text.length) throw new SyntaxError('trailing data at ' + i);
    return out;
  }

  // ------------------------------------------------------------------ hashing
  const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  const unhex = h => {
    if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new RangeError('bad hex');
    const o = new Uint8Array(h.length / 2);
    for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16);
    return o;
  };
  async function sha256Bytes(data) {
    return new Uint8Array(await subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
  }
  const sha256Hex = async data => hex(await sha256Bytes(data));
  const contextHash = texts => sha256Hex(canon(Array.from(texts)));
  const keyIdOf = async pubBytes => (await sha256Hex(pubBytes)).slice(0, 16);

  // ------------------------------------------------------------------ keys
  const PKCS8_PREFIX = unhex('302e020100300506032b657004220420');
  const b64urlToBytes = s => {
    const b = (s + '==='.slice((s.length + 3) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    return typeof atob === 'function' ? Uint8Array.from(atob(b), c => c.charCodeAt(0)) : new Uint8Array(Buffer.from(b, 'base64'));
  };

  class Signer {
    static async fromSeedHex(seedHex) {
      const seed = unhex(seedHex);
      if (seed.length !== 32) throw new RangeError('an Ed25519 private key is 32 bytes');
      const pk8 = new Uint8Array(48); pk8.set(PKCS8_PREFIX); pk8.set(seed, 16);
      const key = await subtle.importKey('pkcs8', pk8, { name: 'Ed25519' }, true, ['sign']);
      const jwk = await subtle.exportKey('jwk', key);
      const s = new Signer();
      s._seed = seedHex.toLowerCase(); s._key = key;
      s.publicKey = b64urlToBytes(jwk.x);
      s.publicKeyHex = hex(s.publicKey);
      s.keyId = await keyIdOf(s.publicKey);
      return s;
    }
    static async generate() {
      const seed = new Uint8Array(32); globalThis.crypto.getRandomValues(seed);
      return Signer.fromSeedHex(hex(seed));
    }
    seedHex() { return this._seed; }                       // secret: store only where the user's data lives
    publicInfo() { return { type: 'salience.receipt-public-key', alg: 'ed25519', key_id: this.keyId, public_key: this.publicKeyHex }; }
    async sign(msg) { return new Uint8Array(await subtle.sign({ name: 'Ed25519' }, this._key, msg)); }
  }

  async function edVerify(pubBytes, msg, sigBytes) {
    try {
      if (pubBytes.length !== 32 || sigBytes.length !== 64) return false;
      const k = await subtle.importKey('raw', pubBytes, { name: 'Ed25519' }, false, ['verify']);
      return await subtle.verify({ name: 'Ed25519' }, k, sigBytes, msg);
    } catch (_) { return false; }
  }

  // ------------------------------------------------------------------ issue
  const roundHalfEven = x => {                // Python round()
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  };
  const nowIso = () => new Date().toISOString();           // 2026-12-24T10:00:00.000Z, as Python's _now_iso

  async function issueFrom({ items, selection, task = '', budget, pinLast = 0, nowTurn = null, weights = null, boosts = null,
    embedder = null, inputKinds = {}, signer = null, prev = null, meta = {}, issuedAt = null, sdk, formula, paramsHash }) {
    if (!sdk || !formula || !paramsHash) throw new TypeError('sdk, formula and paramsHash are required');
    const keptIds = selection.kept.map(s => s.item.id);
    const keptSet = new Set(keptIds);
    const reasons = new Map(selection.dropped.map(([s, r]) => [s.item.id, r]));
    const scored = new Map([...selection.kept, ...selection.dropped.map(([s]) => s)].map(s => [s.item.id, s]));
    const byId = new Map(items.map(it => [it.id, it]));
    const rows = [];
    for (const it of items) {
      const s = scored.get(it.id);
      rows.push({
        id: it.id, role: it.role, kind: inputKinds[it.id] ?? null, turn: it.turn ?? null, ts: it.ts ?? null,
        session: (it.meta || {}).session ?? null, sha256: await sha256Hex(it.text),
        tokens: s ? s.tokens : null, kept: keptSet.has(it.id),
        reason: keptSet.has(it.id) ? null : (reasons.get(it.id) || 'not scored'),
        salience_e6: s ? roundHalfEven(s.salience * 1e6) : null,
      });
    }
    const body = {
      type: TYPE, v: VERSION, issued_at: issuedAt || nowIso(),
      sdk, formula, params_hash: paramsHash,
      replay: { budget, pin_last: pinLast, now_turn: nowTurn, weights: weights && Object.keys(weights).length ? weights : null,
        boosts: boosts && Object.keys(boosts).length ? boosts : null, embedder: embedder ? 'custom' : null },
      task_sha256: await sha256Hex(task || ''),
      items: rows, kept_ids: keptIds, tokens_sent: selection.tokens,
      context_sha256: await contextHash(keptIds.map(i => byId.get(i).text)),
      prev: prev ?? null, meta: meta || {},
    };
    return seal(body, signer);
  }

  // Score + select with the JS SDK port (salience020.js) and issue in one step. With turns and no `cos`,
  // the Python library can replay it exactly: `salience-receipts replay`.
  async function issueSelection(Sal, { items, task = '', budget, pinLast = 0, nowTurn = null, nowTs = null, weights = null, boosts = null,
    cos = null, signer = null, prev = null, meta = {}, issuedAt = null }) {
    const inputKinds = {};
    for (const it of items) if (it.kind != null) inputKinds[it.id] = it.kind;      // before the SDK classifies
    const its = items.map(it => ({ ...it, meta: { ...(it.meta || {}) } }));
    const scored = Sal.scoreItems(its, task, { nowTurn, nowTs, cos, weights, boosts });
    const selection = Sal.select(scored, budget, { pinLast });
    const custom = (boosts && Object.keys(boosts).length) || (weights && Object.keys(weights).length);
    const receipt = await issueFrom({ items: its, selection, task, budget, pinLast, nowTurn, weights, boosts, embedder: cos ? 'custom' : null,
      inputKinds, signer, prev, meta, issuedAt, sdk: { name: 'salience-js', version: Sal.FORMULA_VERSION },
      formula: Sal.FORMULA_VERSION, paramsHash: custom ? Sal.paramsHash(weights, boosts) : Sal.PARAMS_HASH });
    return { receipt, selection, scored };
  }

  async function seal(body, signer = null) {
    const msg = canon(body);
    const out = { body, hash: await sha256Hex(msg) };
    if (signer) out.sig = { alg: 'ed25519', key_id: signer.keyId, public_key: signer.publicKeyHex, value: hex(await signer.sign(msg)) };
    return out;
  }

  // ------------------------------------------------------------------ verify (same checks and messages as Python)
  async function verify(receipt, { trustedKeys = null, texts = null, task = null, requireSignature = true } = {}) {
    if (typeof receipt === 'string') receipt = parse(receipt);
    const errors = [], checks = {};
    const body = receipt && typeof receipt === 'object' ? receipt.body : null;
    if (!body || typeof body !== 'object' || body.type !== TYPE) return { ok: false, checks: {}, errors: ['not a Salience context receipt'] };
    if (Number(body.v) !== VERSION) errors.push(`unsupported receipt version ${body.v}`);
    const msg = canon(body);
    checks.hash = (await sha256Hex(msg)) === receipt.hash;
    if (!checks.hash) errors.push('hash does not match the body: the receipt was changed');

    const sig = receipt.sig;
    if (sig) {
      let pub = new Uint8Array(0), val = new Uint8Array(0);
      try { pub = unhex(sig.public_key || ''); val = unhex(sig.value || ''); } catch (_) { /* invalid */ }
      checks.signature = sig.alg === 'ed25519' && (await keyIdOf(pub)) === sig.key_id && await edVerify(pub, msg, val);
      if (!checks.signature) errors.push('signature is not valid');
      if (trustedKeys != null) {
        const trusted = new Set(Array.from(trustedKeys, k => String(k).toLowerCase()));
        checks.trusted_key = trusted.has(hex(pub)) || trusted.has(String(sig.key_id || '').toLowerCase());
        if (!checks.trusted_key) errors.push(`signed by key ${sig.key_id}, which is not in your trusted keys`);
      }
    } else {
      checks.signature = null;
      if (requireSignature) errors.push('receipt is not signed');
    }

    const items = body.items || [];
    const rows = new Map(items.map(r => [r.id, r]));
    const kept = body.kept_ids || [];
    const marked = items.filter(r => r.kept).map(r => r.id);
    checks.kept_consistent = JSON.stringify(kept) === JSON.stringify(marked) ||
      JSON.stringify([...kept].sort()) === JSON.stringify([...marked].sort());
    if (!checks.kept_consistent) errors.push('kept_ids do not match the items marked kept');

    if (texts != null) {
      const bad = [], unknown = [];
      for (const [id, t] of Object.entries(texts)) {
        if (!rows.has(id)) unknown.push(id);
        else if ((await sha256Hex(t)) !== rows.get(id).sha256) bad.push(id);
      }
      checks.texts = !bad.length && !unknown.length;
      if (bad.length) errors.push(`text does not match the receipt for: ${bad.slice(0, 10).join(', ')}`);
      if (unknown.length) errors.push(`not in the receipt: ${unknown.slice(0, 10).join(', ')}`);
      if (kept.every(i => i in texts)) {
        checks.context = (await contextHash(kept.map(i => texts[i]))) === body.context_sha256;
        if (!checks.context) errors.push('the kept context does not match context_sha256');
      }
    }
    if (task != null) {
      checks.task = (await sha256Hex(task)) === body.task_sha256;
      if (!checks.task) errors.push('task does not match task_sha256');
    }
    return { ok: !errors.length, checks, errors };
  }

  // ------------------------------------------------------------------ log: hash chain + Merkle root
  const leaf = async h => sha256Bytes(new Uint8Array([0, ...unhex(h)]));
  const node = async (a, b) => sha256Bytes(new Uint8Array([1, ...a, ...b]));
  async function up(level) {
    const nxt = [];
    for (let i = 0; i + 1 < level.length; i += 2) nxt.push(await node(level[i], level[i + 1]));
    if (level.length % 2) nxt.push(level[level.length - 1]);        // odd last node moves up unchanged
    return nxt;
  }
  async function merkleRoot(hashes) {
    if (!hashes.length) return null;
    let level = await Promise.all(hashes.map(leaf));
    while (level.length > 1) level = await up(level);
    return hex(level[0]);
  }
  async function merkleProof(hashes, index) {
    if (!(index >= 0 && index < hashes.length)) throw new RangeError('receipt index out of range');
    let level = await Promise.all(hashes.map(leaf)); const path = [];
    while (level.length > 1) {
      const sib = index ^ 1;
      if (sib < level.length) path.push([sib < index ? 'L' : 'R', hex(level[sib])]);
      level = await up(level); index = Math.floor(index / 2);
    }
    return path;
  }
  async function verifyProof(receiptHash, path, root) {
    try {
      let cur = await leaf(receiptHash);
      for (const [side, sib] of path) cur = side === 'L' ? await node(unhex(sib), cur) : await node(cur, unhex(sib));
      return hex(cur) === root;
    } catch (_) { return false; }
  }
  async function verifyChain(receipts, { trustedKeys = null, requireSignature = true, startPrev = null } = {}) {
    const errors = []; let prev = startPrev;
    for (let n = 1; n <= receipts.length; n++) {
      const r = typeof receipts[n - 1] === 'string' ? parse(receipts[n - 1]) : receipts[n - 1];
      const v = await verify(r, { trustedKeys, requireSignature });
      errors.push(...v.errors.map(e => `#${n}: ${e}`));
      if ((r.body && r.body.prev) !== prev) errors.push(`#${n}: chain broken (prev does not match receipt #${n - 1})`);
      prev = r.hash;
    }
    return { ok: !errors.length, count: receipts.length, root: await merkleRoot(receipts.map(r => (typeof r === 'string' ? parse(r) : r).hash)), errors };
  }
  async function anchor(receipts) {
    const rs = receipts.map(r => (typeof r === 'string' ? parse(r) : r));
    return { type: 'salience.receipt-anchor', count: rs.length, root: await merkleRoot(rs.map(r => r.hash)),
      first: rs.length ? rs[0].hash : null, last: rs.length ? rs[rs.length - 1].hash : null,
      first_issued: rs.length ? rs[0].body.issued_at : null, last_issued: rs.length ? rs[rs.length - 1].body.issued_at : null };
  }
  // One JSON line per receipt, same as the Python ReceiptLog file (compact, UTF-8).
  const toJsonl = receipts => receipts.map(r => canonStr(r)).join('\n') + (receipts.length ? '\n' : '');

  return { TYPE, VERSION, PyFloat, canon, canonStr, parse, pyFloatRepr, sha256Hex, contextHash, Signer, issueFrom, issueSelection, seal, verify,
    merkleRoot, merkleProof, verifyProof, verifyChain, anchor, toJsonl };
})();
if (typeof module !== 'undefined') module.exports = SalienceReceipts;
