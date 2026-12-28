// Local storage for LocalAIData Salience Chat: IndexedDB inside the extension.
// Everything stays in this Chrome profile on this PC. Removing the extension deletes
// it, so the Data tab offers Export / Import (JSON).
//
// Schema v2 (factor inputs for the salience score S = Σ w·{R,T,I,N,U,C}):
//   sessions    { id, title, projectId?, createdAt, updatedAt }   (projectId → Projects, in chrome.storage.local)
//   messages    { id, sessionId, role, content, ts, meta?, vec? }
//   memories    { id, key, value, why, category, importance(1-5), basis(stated|inferred|user),
//                 confidence(0-1), deadline|null, expiresAt|null, novelty(0-1), vec?,
//                 source, sessionId, createdAt, updatedAt, uses, lastUsedAt, history[] }
//   events      { id, episodeId, ts, type, chain, asset, amountUsd, from, to, flags[], source,
//                 text, label?, vec? }            (crypto events; label = demo ground truth only)
//   retrievals  { id, ts, sessionId, query, weights, embeddings, candidates[] }   (why log)
// vec = Float32Array(384) from the local embedding model; never exported (recomputable).
const DB = (() => {
  const NAME = 'localaidata-salience-score';
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const make = (name, indexes = []) => {
          if (db.objectStoreNames.contains(name)) return;
          const s = db.createObjectStore(name, { keyPath: 'id' });
          indexes.forEach(i => s.createIndex(i, i));
        };
        make('sessions', ['updatedAt']);
        make('messages', ['sessionId']);
        make('memories');
        make('events', ['episodeId']);
        make('retrievals', ['ts']);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  const done = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  const txDone = tx => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error); });

  async function store(name, mode = 'readonly') { return (await open()).transaction(name, mode).objectStore(name); }
  async function getAll(name) { return done((await store(name)).getAll()); }
  async function get(name, id) { return done((await store(name)).get(id)); }
  async function put(name, obj) { await done((await store(name, 'readwrite')).put(obj)); return obj; }
  async function del(name, id) { await done((await store(name, 'readwrite')).delete(id)); }
  async function byIndex(name, index, value) { return done((await store(name)).index(index).getAll(value)); }

  // Chat title from the first message: up to 60 characters, cut at a word boundary.
  function chatTitle(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length <= 60) return t;
    const cut = t.slice(0, 60), sp = cut.lastIndexOf(' ');
    return (sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,.;:!?-]+$/, '') + '…';
  }
  const now = () => new Date().toISOString();
  const newId = () => crypto.randomUUID();
  const CATEGORIES = ['preference', 'fact', 'goal', 'instruction', 'project', 'event'];
  const BASIS_CONFIDENCE = { user: 0.95, stated: 0.85, inferred: 0.6, import: 0.6 };

  // ---------- sessions & messages ----------
  async function createSession(projectId = null) {
    return put('sessions', { id: newId(), title: 'New chat', projectId: projectId || null, createdAt: now(), updatedAt: now() });
  }

  // Change a session's fields (e.g. move it to another project with { projectId }).
  async function patchSession(id, fields) {
    const s = await get('sessions', id);
    if (!s) return null;
    Object.assign(s, fields);
    return put('sessions', s);
  }

  const str = v => (typeof v === 'string' ? v : '');
  async function sessionMessages(sessionId) {
    return (await byIndex('messages', 'sessionId', sessionId)).sort((a, b) => str(a.ts).localeCompare(str(b.ts)));
  }

  async function getSession(id) {
    const s = id && await get('sessions', id);
    if (!s) return null;
    return { ...s, messages: await sessionMessages(id) };
  }

  // Message counts come from the sessionId index (keys only), so imported histories with
  // thousands of messages do not have to be loaded just to list the chats.
  async function messageCounts() {
    const db = await open();
    const counts = {};
    await new Promise((resolve, reject) => {
      const req = db.transaction('messages').objectStore('messages').index('sessionId').openKeyCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return resolve(); counts[c.key] = (counts[c.key] || 0) + 1; c.continue(); };
      req.onerror = () => reject(req.error);
    });
    return counts;
  }
  async function listSessions() {
    const [sessions, counts] = await Promise.all([getAll('sessions'), messageCounts()]);
    return sessions.map(s => ({ ...s, messageCount: counts[s.id] || 0 })).sort((a, b) => str(b.updatedAt).localeCompare(str(a.updatedAt)));
  }

  // Import conversations parsed by HistoryImport (ChatGPT / Claude.ai exports).
  // Matched by source + conversation id: new ones are added, ones that changed since the
  // last import (newer update time or more messages) are replaced, the rest are skipped.
  // If the same conversation id appears more than once in one export, only the newest copy
  // (latest update time, then most messages) is imported.
  // Each batch is ONE readwrite transaction over sessions + messages: the old imported messages of
  // replaced chats are deleted and the new ones written together, so a failure leaves the old copy.
  async function importConversations(convs, { projectId = null, onProgress } = {}) {
    const newest = new Map();                                  // dedupe within this export
    for (const c of convs) {
      const ext = `${c.source}:${c.id}`, prev = newest.get(ext);
      if (!prev || String(c.updatedAt) > String(prev.updatedAt) || (String(c.updatedAt) === String(prev.updatedAt) && c.messages.length > prev.messages.length)) newest.set(ext, c);
    }
    const list = [...newest.values()];
    const existing = new Map((await getAll('sessions')).filter(s => s.externalId).map(s => [s.externalId, s]));
    const counts = await messageCounts();
    const res = { added: 0, updated: 0, skipped: 0, messages: 0, duplicates: convs.length - list.length };
    const db = await open();
    for (let i = 0; i < list.length; i += 25) {
      const batch = [];
      for (const c of list.slice(i, i + 25)) {
        const ext = `${c.source}:${c.id}`, old = existing.get(ext);
        if (old && String(old.updatedAt) >= String(c.updatedAt) && (counts[old.id] || 0) >= c.messages.length) { res.skipped++; continue; }
        batch.push({ c, ext, old });
      }
      if (batch.length) {
        const tx = db.transaction(['sessions', 'messages'], 'readwrite');
        const S = tx.objectStore('sessions'), M = tx.objectStore('messages');
        const done = txDone(tx);
        done.catch(() => {});                                  // awaited below; avoids an unhandled rejection if step 1 throws first
        // 1. Remove the old copies' imported messages. Only imported ones: messages you added in this
        //    extension when continuing the chat stay. The cursors only touch ids that already exist;
        //    the new messages below get fresh ids, so deletes and puts cannot hit the same record.
        await Promise.all(batch.filter(x => x.old).map(({ old }) => new Promise((resolve, reject) => {
          const req = M.index('sessionId').openCursor(IDBKeyRange.only(old.id));
          req.onsuccess = () => { const cur = req.result; if (!cur) return resolve(); if (cur.value.imported) cur.delete(); cur.continue(); };
          req.onerror = () => reject(req.error);
        })));
        // 2. Write sessions and messages (same transaction, still active: we only awaited its own requests).
        for (const { c, ext, old } of batch) {
          const id = old ? old.id : newId();
          const sess = { id, title: c.title, projectId: old ? (old.projectId || null) : (projectId || null), createdAt: c.createdAt,
            updatedAt: old && String(old.updatedAt) > String(c.updatedAt) ? old.updatedAt : c.updatedAt,
            source: c.source, externalId: ext, imported: true, importedAt: now() };
          S.put(sess);
          for (const m of c.messages) M.put({ id: newId(), sessionId: id, role: m.role, content: m.text, ts: m.ts, imported: true });
          existing.set(ext, sess); counts[id] = c.messages.length;
          res[old ? 'updated' : 'added']++; res.messages += c.messages.length;
        }
        await done;
      }
      onProgress && onProgress(Math.min(list.length, i + 25), list.length);
    }
    return res;
  }

  async function deleteSession(id) {
    const db = await open();
    const tx = db.transaction(['sessions', 'messages'], 'readwrite');
    tx.objectStore('sessions').delete(id);
    tx.objectStore('messages').index('sessionId').openKeyCursor(IDBKeyRange.only(id)).onsuccess = e => {
      const c = e.target.result;
      if (c) { tx.objectStore('messages').delete(c.primaryKey); c.continue(); }
    };
    return txDone(tx);
  }

  async function addMessage(sessionId, role, content, meta) {
    const m = { id: newId(), sessionId, role, content, ts: now() };
    if (meta) m.meta = meta;
    await put('messages', m);
    const s = await get('sessions', sessionId);
    if (s) {
      if (s.title === 'New chat' && role === 'user') s.title = chatTitle(content);
      s.updatedAt = now();
      await put('sessions', s);
    }
    return m;
  }

  const deleteMessage = id => del('messages', id);
  async function patchMessage(id, fields) { const m = await get('messages', id); if (!m) return null; Object.assign(m, fields); return put('messages', m); }

  async function allMessagesWithTitles() {
    const [sessions, messages] = await Promise.all([getAll('sessions'), getAll('messages')]);
    const byId = Object.fromEntries(sessions.map(s => [s.id, s]));
    return messages.map(m => ({ ...m, sessionTitle: (byId[m.sessionId] || {}).title || 'Chat', projectId: (byId[m.sessionId] || {}).projectId || null }));
  }

  // ---------- memories ----------
  const listMemories = () => getAll('memories');

  function normalizeMemoryFields(f) {
    const out = {};
    if (f.category !== undefined) out.category = CATEGORIES.includes(f.category) ? f.category : 'fact';
    if (f.importance !== undefined) out.importance = Math.min(5, Math.max(1, Math.round(Number(f.importance) || 3)));
    if (f.basis !== undefined) out.basis = BASIS_CONFIDENCE[f.basis] ? f.basis : 'inferred';
    if (f.confidence !== undefined) out.confidence = Math.min(1, Math.max(0, Number(f.confidence)));
    if (f.deadline !== undefined) out.deadline = /^\d{4}-\d{2}-\d{2}/.test(f.deadline || '') ? f.deadline.slice(0, 10) : null;
    if (f.expiresAt !== undefined) out.expiresAt = /^\d{4}-\d{2}-\d{2}/.test(f.expiresAt || '') ? f.expiresAt.slice(0, 10) : null;
    return out;
  }

  // Creates or updates by id or (case-insensitive) key. Earlier values go to history.
  // createOnly: always create a new memory (AI saves never overwrite an existing one by key).
  // An AI write (source "ai") never changes a memory the user wrote; it is stored as a new memory instead.
  async function upsertMemory(fields) {
    const { id, key, value, why, source, sessionId } = fields;
    const list = await listMemories();
    const normKey = String(key || '').trim().toLowerCase();
    let mem = fields.createOnly ? null : (id && list.find(m => m.id === id)) || (normKey && list.find(m => String(m.key).toLowerCase() === normKey));
    if (mem && source === 'ai' && (mem.source === 'user' || mem.basis === 'user')) mem = null;
    const extra = normalizeMemoryFields(fields);
    if (mem) {
      if (value !== undefined && mem.value !== value) {
        mem.history = mem.history || [];
        mem.history.push({ value: mem.value, why: mem.why || '', changedAt: now() });   // keep corrections auditable
        mem.value = value;
        delete mem.vec;                                                                  // re-embed the new text
      }
      if (why) mem.why = why;
      Object.assign(mem, extra);
      if (extra.basis && fields.confidence === undefined) mem.confidence = BASIS_CONFIDENCE[extra.basis];
      mem.updatedAt = now();
      mem.source = source || mem.source;
      mem.sessionId = sessionId || mem.sessionId;
      if (fields.projectId !== undefined) mem.projectId = fields.projectId || null;
      if (fields.corrected && mem.history && mem.history.length) mem.corrected = true;   // salience 0.2.0 kind "correction"
      await put('memories', mem);
      return { mem, created: false };
    }
    const basis = extra.basis || (source === 'user' ? 'user' : 'inferred');
    mem = {
      id: newId(), key: String(key || 'note').trim(), value: String(value || ''), why: why || '',
      category: 'fact', importance: 3, deadline: null, expiresAt: null, novelty: null,
      ...extra, basis, confidence: extra.confidence ?? BASIS_CONFIDENCE[basis],
      source: source || 'ai', sessionId: sessionId || null, projectId: fields.projectId || null, salAtSave: fields.salAtSave ?? null,
      createdAt: now(), updatedAt: now(), uses: 0, lastUsedAt: null, history: [],
    };
    await put('memories', mem);
    return { mem, created: true };
  }

  async function patchMemory(id, fields) {
    const m = await get('memories', id);
    if (!m) return null;
    Object.assign(m, normalizeMemoryFields(fields));
    if (fields.basis && fields.confidence === undefined) m.confidence = BASIS_CONFIDENCE[m.basis];
    m.updatedAt = now();
    return put('memories', m);
  }

  const deleteMemory = id => del('memories', id);

  async function markUsed(ids) {
    for (const id of ids) {
      const m = await get('memories', id);
      if (m) { m.uses = (m.uses || 0) + 1; m.lastUsedAt = now(); await put('memories', m); }
    }
  }

  // Store an embedding (and optional derived fields) on any record.
  async function setVector(storeName, id, vec, extra = {}) {
    const r = await get(storeName, id);
    if (!r) return;
    r.vec = vec instanceof Float32Array ? vec : Float32Array.from(vec);
    Object.assign(r, extra);
    await put(storeName, r);
  }

  // ---------- events (crypto) ----------
  async function replaceEpisode(episodeId, events) {
    const db = await open();
    const tx = db.transaction('events', 'readwrite');
    const s = tx.objectStore('events');
    s.index('episodeId').openKeyCursor(IDBKeyRange.only(episodeId)).onsuccess = e => {
      const c = e.target.result;
      if (c) { s.delete(c.primaryKey); c.continue(); }
      else events.forEach(ev => s.put({ ...ev, episodeId }));
    };
    await txDone(tx);
  }
  const listEpisode = episodeId => byIndex('events', 'episodeId', episodeId);

  // ---------- retrieval log ("why") ----------
  async function addRetrieval(r) {
    const rec = { id: newId(), ts: now(), ...r };
    await put('retrievals', rec);
    // keep the last 200
    const all = (await getAll('retrievals')).sort((a, b) => str(b.ts).localeCompare(str(a.ts)));
    for (const old of all.slice(200)) await del('retrievals', old.id);
    return rec;
  }
  const getRetrieval = id => get('retrievals', id);
  async function patchRetrieval(id, patch) {          // 1.2: attach the context receipt to its why-log entry
    const r = await get('retrievals', id);
    if (r) await put('retrievals', { ...r, ...patch });
    return r ? { ...r, ...patch } : null;
  }
  async function listRetrievals(limit = 30) {
    return (await getAll('retrievals')).sort((a, b) => str(b.ts).localeCompare(str(a.ts))).slice(0, limit);
  }

  // ---------- data overview, export, import ----------
  async function stats() {
    const [sessions, messages, memories, events, retrievals] = await Promise.all(
      ['sessions', 'messages', 'memories', 'events', 'retrievals'].map(getAll));
    let usage = null, persisted = null;
    try { usage = (await navigator.storage.estimate()).usage; } catch (_) {}
    try { persisted = await navigator.storage.persisted(); } catch (_) {}
    const embedded = [...messages, ...memories].filter(r => r.vec).length;
    return { sessions: sessions.length, messages: messages.length, memories: memories.length,
      events: events.length, retrievals: retrievals.length, embedded, embeddable: messages.length + memories.length, usage, persisted };
  }

  const noVec = ({ vec, ...rest }) => rest;

  // Same shape as the original LocalAIData export (plus v2 fields), so files move both ways.
  async function exportAll() {
    const sessions = await listSessions();
    const full = [];
    for (const s of sessions) {
      const { messageCount, ...rest } = s;
      full.push({ ...rest, messages: (await sessionMessages(s.id)).map(({ sessionId, vec, ...m }) => m) });
    }
    return { app: 'LocalAIData Salience Chat', format: 2, exportedAt: now(),
      projects: typeof Projects !== 'undefined' ? Projects.list() : [],
      memories: (await listMemories()).map(noVec), sessions: full, events: (await getAll('events')).map(noVec) };
  }

  // ---------- import validation ----------
  // A backup file is untrusted input: ids end up in HTML attributes and timestamps are compared as
  // strings, so every record is rebuilt from known fields. Ids must look like ids (else a new one is
  // made), timestamps become valid ISO strings, numbers become numbers, and unknown fields are dropped.
  const ID_RE = /^[\w-]{1,80}$/;
  const validId = v => typeof v === 'string' && ID_RE.test(v);
  const isoOr = (v, fallback) => {
    if (typeof v !== 'string' && typeof v !== 'number') return fallback;
    const t = typeof v === 'number' ? v : Date.parse(v);
    return isFinite(t) && Math.abs(t) < 8.64e15 ? new Date(t).toISOString() : fallback;
  };
  const numOr = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const text = (v, max = 100000) => String(v ?? '').slice(0, max);
  const dayOrNull = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !isNaN(Date.parse(v.slice(0, 10))) ? v.slice(0, 10) : null);

  function cleanSal(sal) {
    if (!sal || typeof sal !== 'object' || !sal.f || typeof sal.f !== 'object') return undefined;
    try {
      const c = JSON.parse(JSON.stringify(sal));                       // plain data only
      if (typeof c.S !== 'number' || !isFinite(c.S)) return undefined;
      for (const k of Object.keys(c.f)) if (typeof c.f[k] !== 'number' || !isFinite(c.f[k])) return undefined;
      for (const k of ['decay', 'confidence', 'risk', 'value']) if (k in c && typeof c[k] !== 'number') return undefined;
      if (c.level && !['high', 'medium', 'low'].includes(c.level)) delete c.level;
      if (c.notes && typeof c.notes !== 'object') delete c.notes;
      if (c.flags && !Array.isArray(c.flags)) delete c.flags;
      return c;
    } catch (_) { return undefined; }
  }
  function cleanMeta(meta) {
    if (!meta || typeof meta !== 'object') return undefined;
    const out = {};
    if (Array.isArray(meta.usedMemories)) out.usedMemories = meta.usedMemories.filter(u => u && typeof u === 'object')
      .map(u => ({ id: validId(u.id) ? u.id : null, key: text(u.key, 200), S: numOr(u.S, null) }));
    if (typeof meta.pastSnippets === 'number') out.pastSnippets = numOr(meta.pastSnippets, 0);
    if (typeof meta.embeddings === 'boolean') out.embeddings = meta.embeddings;
    if (meta.usage && typeof meta.usage === 'object') {
      const u = meta.usage;
      out.usage = { provider: ['claude', 'chatgpt'].includes(u.provider) ? u.provider : 'claude', model: u.model == null ? null : text(u.model, 80),
        requested: u.requested == null ? null : text(u.requested, 80), durationMs: numOr(u.durationMs, null),
        inputTokens: numOr(u.inputTokens, null), outputTokens: numOr(u.outputTokens, null) };
    }
    if (meta.memory && typeof meta.memory === 'object') {
      const m = meta.memory;
      out.memory = { action: ['save', 'update', 'forget', 'ignore', 'skipped', 'rejected'].includes(m.action) ? m.action : 'ignore',
        key: text(m.key, 200), reason: text(m.reason, 400), because: text(m.because, 400),
        S: numOr(m.S, null), min: numOr(m.min, null), projectId: validId(m.projectId) ? m.projectId : null };
    }
    if (validId(meta.retrievalId)) out.retrievalId = meta.retrievalId;  // only resolves if this profile still has that why-log
    return out;
  }
  function cleanMemory(m, ts) {
    const basis = BASIS_CONFIDENCE[m.basis] ? m.basis : (m.source === 'user' ? 'user' : 'import');
    const createdAt = isoOr(m.createdAt, ts);
    return {
      id: validId(m.id) ? m.id : newId(), key: text(m.key, 80).trim() || 'note', value: text(m.value, 4000), why: text(m.why || m.reason, 1000),
      category: CATEGORIES.includes(m.category) ? m.category : 'fact',
      importance: Math.min(5, Math.max(1, Math.round(numOr(Number(m.importance), 3)))),
      basis, confidence: Math.min(1, Math.max(0, numOr(m.confidence, BASIS_CONFIDENCE[basis]))),
      deadline: dayOrNull(m.deadline), expiresAt: dayOrNull(m.expiresAt), novelty: m.novelty == null ? null : Math.min(1, Math.max(0, numOr(m.novelty, 1))),
      source: m.source === 'user' ? 'user' : m.source === 'ai' ? 'ai' : 'import',
      sessionId: validId(m.sessionId) ? m.sessionId : null, projectId: validId(m.projectId) ? m.projectId : null,
      salAtSave: numOr(m.salAtSave, null), corrected: m.corrected === true,
      createdAt, updatedAt: isoOr(m.updatedAt, createdAt), uses: Math.max(0, Math.round(numOr(m.uses, 0))), lastUsedAt: isoOr(m.lastUsedAt, null),
      history: (Array.isArray(m.history) ? m.history : []).filter(h => h && typeof h === 'object').slice(-50)
        .map(h => ({ value: text(h.value, 4000), why: text(h.why, 1000), changedAt: isoOr(h.changedAt, createdAt) })),
    };
  }

  // Adds what isn't here yet (matched by id). Never deletes or overwrites local data.
  async function importAll(data) {
    if (!data || !Array.isArray(data.memories) || !Array.isArray(data.sessions)) throw new Error('This is not a LocalAIData export file.');
    const db = await open();
    const [haveS, haveM, haveMem] = await Promise.all([getAll('sessions'), getAll('messages'), getAll('memories')]);
    const sIds = new Set(haveS.map(s => s.id)), mIds = new Set(haveM.map(m => m.id));
    const memIds = new Set(haveMem.map(m => m.id)), memKeys = new Set(haveMem.map(m => String(m.key).toLowerCase()));
    const added = { sessions: 0, messages: 0, memories: 0 };
    const ts = now();
    const tx = db.transaction(['sessions', 'messages', 'memories'], 'readwrite');
    for (const raw of data.memories) {
      if (!raw || typeof raw !== 'object' || !raw.key) continue;
      const m = cleanMemory(raw, ts);
      if (memIds.has(m.id) || memKeys.has(m.key.toLowerCase())) continue;
      tx.objectStore('memories').put(m);
      memIds.add(m.id); memKeys.add(m.key.toLowerCase());
      added.memories++;
    }
    for (const s of data.sessions) {
      if (!s || typeof s !== 'object' || !Array.isArray(s.messages)) continue;
      const sid = validId(s.id) ? s.id : newId();
      if (!sIds.has(sid)) {
        const createdAt = isoOr(s.createdAt, ts);
        const ext = typeof s.externalId === 'string' && /^(chatgpt|claude):[^\s]{1,200}$/.test(s.externalId) ? s.externalId : null;
        tx.objectStore('sessions').put({ id: sid, title: text(s.title, 200) || 'Chat', projectId: validId(s.projectId) ? s.projectId : null,
          createdAt, updatedAt: isoOr(s.updatedAt, createdAt),
          ...(ext ? { source: ext.split(':')[0], externalId: ext, imported: true } : {}) });
        sIds.add(sid);
        added.sessions++;
      }
      for (const m of s.messages) {
        if (!m || typeof m !== 'object' || !['user', 'assistant'].includes(m.role)) continue;
        const mid = validId(m.id) ? m.id : newId();
        if (mIds.has(mid)) continue;
        const rec = { id: mid, sessionId: sid, role: m.role, content: text(m.content), ts: isoOr(m.ts, ts) };
        if (m.imported === true) rec.imported = true;
        const meta = cleanMeta(m.meta), sal = cleanSal(m.sal);
        if (meta) rec.meta = meta;
        if (sal) rec.sal = sal;
        tx.objectStore('messages').put(rec);
        mIds.add(mid);
        added.messages++;
      }
    }
    await txDone(tx);
    return added;
  }

  return {
    CATEGORIES, BASIS_CONFIDENCE,
    createSession, patchSession, getSession, listSessions, importConversations, deleteSession, addMessage, deleteMessage, patchMessage, allMessagesWithTitles,
    listMemories, upsertMemory, patchMemory, deleteMemory, markUsed, setVector, getAll,
    replaceEpisode, listEpisode, addRetrieval, getRetrieval, patchRetrieval, listRetrievals,
    stats, exportAll, importAll, validId, isoOr, cleanMemory,
  };
})();
