// Projects: named folders for chat sessions, each with optional instructions for Claude.
// Stored in chrome.storage.local (not IndexedDB), so the database schema is unchanged and the
// v1 extension can still open the same data. A session points to its project with session.projectId;
// a memory saved inside a project carries memory.projectId (no projectId = global memory).
const Projects = (() => {
  const KEY = 'projects';
  const CUR = 'currentProjectId';
  const COLORS = ['#ff7a3d', '#5ef0cf', '#8aa0ff', '#ffb347', '#ff4d5e', '#c792ea', '#7ee787', '#f778ba'];
  let cache = [];

  const now = () => new Date().toISOString();
  const area = () => (globalThis.chrome && chrome.storage && chrome.storage.local) || null;

  async function load() {
    const a = area();
    if (a) cache = (await a.get(KEY))[KEY] || [];
    else cache = JSON.parse(localStorage.getItem(KEY) || '[]');
    return cache;
  }
  async function save() {
    const a = area();
    if (a) await a.set({ [KEY]: cache });
    else localStorage.setItem(KEY, JSON.stringify(cache));
  }

  const list = () => [...cache].sort((x, y) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')));
  const get = id => (id && cache.find(p => p.id === id)) || null;

  async function create(name, instructions = '') {
    name = String(name || '').trim().slice(0, 60);
    if (!name) throw new Error('Give the project a name.');
    const p = { id: crypto.randomUUID(), name, instructions: String(instructions || '').trim().slice(0, 4000),
      color: COLORS[cache.length % COLORS.length], createdAt: now(), updatedAt: now() };
    cache.push(p); await save();
    return p;
  }

  async function update(id, fields) {
    const p = get(id);
    if (!p) throw new Error('Project not found.');
    if (fields.name !== undefined) { const n = String(fields.name).trim().slice(0, 60); if (n) p.name = n; }
    if (fields.instructions !== undefined) p.instructions = String(fields.instructions).trim().slice(0, 4000);
    p.updatedAt = now(); await save();
    return p;
  }

  async function touch(id) { const p = get(id); if (p) { p.updatedAt = now(); await save(); } }

  async function remove(id) { cache = cache.filter(p => p.id !== id); await save(); if (current() === id) setCurrent(null); }

  // Adds projects that are not here yet (by id). Used by import. A backup file is untrusted: only known
  // fields are kept, ids must look like ids (else a new one is made; chats that pointed to the bad id
  // were already moved to "No project" by DB.importAll), colours must be hex colours, dates valid ISO.
  const ID_RE = /^[\w-]{1,80}$/, COLOR_RE = /^#[0-9a-f]{3,8}$/i;
  const iso = (v, d) => { const t = typeof v === 'string' || typeof v === 'number' ? new Date(v).getTime() : NaN; return isFinite(t) ? new Date(t).toISOString() : d; };
  async function merge(projects) {
    let n = 0;
    for (const p of Array.isArray(projects) ? projects : []) {
      if (!p || typeof p !== 'object' || !p.name) continue;
      const id = typeof p.id === 'string' && ID_RE.test(p.id) ? p.id : crypto.randomUUID();
      if (get(id)) continue;
      const name = String(p.name).trim().slice(0, 60);
      if (!name) continue;
      const createdAt = iso(p.createdAt, now());
      cache.push({ id, name, instructions: String(p.instructions ?? '').trim().slice(0, 4000),
        color: typeof p.color === 'string' && COLOR_RE.test(p.color) ? p.color : COLORS[cache.length % COLORS.length],
        createdAt, updatedAt: iso(p.updatedAt, createdAt) });
      n++;
    }
    if (n) await save();
    return n;
  }

  const current = () => { const id = localStorage.getItem(CUR); return get(id) ? id : null; };
  const setCurrent = id => { if (id) localStorage.setItem(CUR, id); else localStorage.removeItem(CUR); };

  return { load, list, get, create, update, touch, remove, merge, current, setCurrent };
})();
