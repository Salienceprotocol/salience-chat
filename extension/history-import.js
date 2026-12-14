// Import your ChatGPT and Claude.ai history from their official data exports.
// Everything happens in this browser: the file is read and parsed here and stored in
// IndexedDB. Nothing is uploaded, and no website is contacted.
//
//   ChatGPT:   Settings → Data controls → Export data → (email link) → zip with conversations.json
//   Claude.ai: Settings → Privacy → Export data → (email link) → zip with conversations.json
//
// The parsing follows salience-management/salience/chats.py (_chatgpt, _claude):
// ChatGPT conversations are trees (edits and regenerations make branches); the branch you
// last saw (current_node) is followed back to the root. Claude conversations are flat lists.
// Works in the extension (global HistoryImport) and in Node (require) for tests.
const HistoryImport = (() => {
  // ---------- size limits ----------
  // An export zip is untrusted input. Limits: the file itself, each entry's declared size, and the
  // bytes actually produced while inflating (a zip can lie about its sizes).
  const LIMITS = { maxFileBytes: 1024 ** 3, maxEntryBytes: 1.5 * 1024 ** 3, maxInflatedBytes: 1.5 * 1024 ** 3 };
  const gb = n => `${(n / 1024 ** 3).toFixed(1)} GB`;

  // ---------- zip (stored or deflate entries; uses the browser's DecompressionStream) ----------
  async function inflateRaw(bytes, maxOut = LIMITS.maxInflatedBytes, name = 'entry') {
    const ds = new DecompressionStream('deflate-raw');
    const reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxOut) {
        try { await reader.cancel(); } catch (_) {}
        throw new Error(`${name} unpacks to more than ${gb(maxOut)}. This does not look like a normal chat export.`);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  // Returns [{ name, read() → Promise<Uint8Array> }] from the zip's central directory.
  function zipEntries(buf, limits = LIMITS) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Not a zip file.');
    let count = dv.getUint16(eocd + 10, true), cd = dv.getUint32(eocd + 16, true);
    if (cd === 0xffffffff || count === 0xffff) {                    // zip64
      const loc = eocd - 20;
      if (dv.getUint32(loc, true) !== 0x07064b50) throw new Error('Unsupported zip file.');
      const z = Number(dv.getBigUint64(loc + 8, true));
      count = Number(dv.getBigUint64(z + 32, true)); cd = Number(dv.getBigUint64(z + 48, true));
    }
    const dec = new TextDecoder();
    const out = [];
    let p = cd;
    for (let k = 0; k < count && dv.getUint32(p, true) === 0x02014b50; k++) {
      const method = dv.getUint16(p + 10, true);
      let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true), lho = dv.getUint32(p + 42, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
      if (csize === 0xffffffff || usize === 0xffffffff || lho === 0xffffffff) {   // zip64 extra field
        let e = p + 46 + nlen; const end = e + xlen;
        while (e + 4 <= end) {
          const id = dv.getUint16(e, true), sz = dv.getUint16(e + 2, true);
          if (id === 1) {
            let q = e + 4;
            if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }   // uncompressed size
            if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
            if (lho === 0xffffffff) lho = Number(dv.getBigUint64(q, true));
          }
          e += 4 + sz;
        }
      }
      const size = usize;
      out.push({ name, size, read: async () => {
        if (size > limits.maxEntryBytes) throw new Error(`${name} is ${gb(size)} unpacked (limit ${gb(limits.maxEntryBytes)}). This does not look like a normal chat export.`);
        if (lho + 30 > buf.length) throw new Error('Damaged zip file.');
        const off = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
        if (off + csize > buf.length) throw new Error('Damaged zip file.');
        const data = buf.subarray(off, off + csize);
        if (method === 0) return data;
        if (method === 8) return inflateRaw(data, Math.min(limits.maxInflatedBytes, limits.maxEntryBytes), name);
        throw new Error(`Unsupported zip compression (${method}) for ${name}.`);
      } });
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }

  // ---------- parsers (same rules as chats.py) ----------
  const toIso = v => {
    if (v == null || v === '') return null;
    const d = typeof v === 'number' ? new Date(v * 1000) : new Date(v);
    return isNaN(d) ? null : d.toISOString();
  };
  const role = r => {
    r = String(r || '').toLowerCase();
    if (r === 'human' || r === 'user') return 'user';
    if (['assistant', 'model', 'bot', 'ai'].includes(r)) return 'assistant';
    if (r === 'tool' || r === 'function') return 'tool';
    return r || 'user';
  };
  function blockText(c) {
    if (c == null) return '';
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map(blockText).filter(Boolean).join('\n');
    if (typeof c === 'object') {
      if (typeof c.text === 'string') return c.text;
      if (c.type === 'tool_use') return `[tool call ${c.name || ''}]`;
      if ('content' in c) return blockText(c.content);
    }
    return '';
  }

  function chatgptMessages(conv) {
    const mapping = conv.mapping || {};
    let node = conv.current_node;
    if (!(node in mapping)) {                                       // fall back to the newest leaf
      const leaves = Object.keys(mapping).filter(k => !(mapping[k].children || []).length);
      node = leaves.length ? leaves[leaves.length - 1] : null;
    }
    const chain = [];
    const seen = new Set();
    while (node && mapping[node] && !seen.has(node)) { seen.add(node); chain.push(mapping[node]); node = mapping[node].parent; }
    const out = [];
    for (const n of chain.reverse()) {
      const m = n.message || {};
      const r = role((m.author || {}).role);
      if (r === 'system') continue;
      if (m.metadata && m.metadata.is_visually_hidden_from_conversation) continue;   // hidden context, not shown in ChatGPT
      const c = m.content || {};
      const parts = c.parts || (c.text ? [c.text] : []);
      const text = parts.filter(Boolean).map(p => (typeof p === 'string' ? p : blockText(p))).join('\n').trim();
      if (text) out.push({ role: r, text, ts: toIso(m.create_time) });
    }
    return out;
  }

  function claudeMessages(conv) {
    const out = [];
    for (const m of conv.chat_messages || []) {
      const text = String(m.text || '').trim() || blockText(m.content).trim();
      if (text) out.push({ role: role(m.sender), text, ts: toIso(m.created_at) });
    }
    return out;
  }

  // Returns { source: 'chatgpt'|'claude'|'mixed', conversations: [{ id, title, createdAt, updatedAt, messages:[{role,text,ts}] }] }
  function parseExport(raw) {
    let data = typeof raw === 'string' ? JSON.parse(raw.replace(/^﻿/, '')) : raw;
    if (data && !Array.isArray(data)) data = data.conversations || [data];
    const convs = [], sources = new Set();
    (Array.isArray(data) ? data : []).forEach((c, i) => {
      if (!c || typeof c !== 'object') return;
      let msgs, src;
      if ('mapping' in c) { msgs = chatgptMessages(c); src = 'chatgpt'; }
      else if ('chat_messages' in c) { msgs = claudeMessages(c); src = 'claude'; }
      else return;
      msgs = msgs.filter(m => m.role === 'user' || m.role === 'assistant');   // tool/browsing output is left out
      if (!msgs.length) return;
      sources.add(src);
      const created = toIso(c.create_time ?? c.created_at) || msgs.find(m => m.ts)?.ts || new Date().toISOString();
      const updated = toIso(c.update_time ?? c.updated_at) || [...msgs].reverse().find(m => m.ts)?.ts || created;
      // Messages without a time keep their order: they get the conversation time plus a few ms.
      const base = Date.parse(created);
      msgs.forEach((m, k) => { if (!m.ts) m.ts = new Date(base + k).toISOString(); });
      convs.push({ id: String(c.id || c.uuid || c.conversation_id || `chat-${i + 1}`), source: src,
        title: String(c.title || c.name || '').trim() || msgs[0].text.replace(/\s+/g, ' ').slice(0, 60), createdAt: created, updatedAt: updated, messages: msgs });
    });
    return { source: sources.size === 1 ? [...sources][0] : sources.size ? 'mixed' : null, conversations: dedupe(convs) };
  }

  // The same conversation id can appear twice in one export: keep the newest copy (latest update
  // time, then the one with more messages), in the position of its first appearance.
  function dedupe(convs) {
    const best = new Map();
    for (const c of convs) {
      const k = `${c.source}:${c.id}`, prev = best.get(k);
      if (!prev || c.updatedAt > prev.updatedAt || (c.updatedAt === prev.updatedAt && c.messages.length > prev.messages.length)) best.set(k, c);
    }
    const seen = new Set();
    return convs.map(c => `${c.source}:${c.id}`).filter(k => !seen.has(k) && seen.add(k)).map(k => best.get(k));
  }

  // Reads a File (zip or json). Returns parseExport() output plus the file name used.
  async function readFile(file, limits = {}) {
    limits = { ...LIMITS, ...limits };
    const fileSize = typeof file.size === 'number' ? file.size : null;
    const tooBig = n => new Error(`This file is ${gb(n)}; the limit is ${gb(limits.maxFileBytes)}. Use the conversations.json from the export instead, or split it.`);
    if (fileSize != null && fileSize > limits.maxFileBytes) throw tooBig(fileSize);
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.length > limits.maxFileBytes) throw tooBig(buf.length);
    const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
    if (!isZip) return { file: file.name, ...parseExport(new TextDecoder().decode(buf)) };
    const entries = zipEntries(buf, limits);
    const conv = entries.find(e => /(^|\/)conversations\.json$/i.test(e.name));
    if (!conv) throw new Error('No conversations.json in this zip. Use the export zip from ChatGPT or Claude.ai.');
    return { file: `${file.name} → ${conv.name}`, ...parseExport(new TextDecoder().decode(await conv.read())) };
  }

  return { readFile, parseExport, dedupe, zipEntries, chatgptMessages, claudeMessages, LIMITS };
})();
if (typeof module !== 'undefined') module.exports = HistoryImport;
