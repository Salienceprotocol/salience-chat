// node tests/history-import-tests.js — parses synthetic ChatGPT / Claude.ai export zips.
const fs = require('fs'), path = require('path'), vm = require('vm');
const ctx = { console, TextDecoder, Response, DecompressionStream, Blob, Uint8Array, DataView, Date, JSON, Math };
ctx.window = ctx; ctx.self = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/history-import.js'), 'utf8') + ';this.HI=HistoryImport;', ctx);
const HI = ctx.HI;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const fileOf = p => ({ name: path.basename(p), arrayBuffer: async () => { const b = fs.readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
(async () => {
  const g = await HI.readFile(fileOf(path.join(__dirname, 'fixtures/chatgpt-export.zip')));
  ok(g.source === 'chatgpt', 'chatgpt source');
  const c = g.conversations.find(x => x.id === 'cg-1');
  ok(c && c.title === 'Wallet limits', 'title');
  ok(c.messages.length === 4, `4 visible user/assistant messages on the current branch (got ${c.messages.length})`);
  ok(!c.messages.some(m => /OLD BRANCH|tool output/.test(m.text)), 'abandoned branch and tool output dropped');
  ok(c.messages[0].role === 'user' && c.messages[1].role === 'assistant', 'roles');
  ok(c.messages.every((m, i, a) => !i || a[i - 1].ts < m.ts), 'ts ascending');
  const empty = g.conversations.find(x => x.id === 'cg-2');
  ok(!empty || empty.messages.length === 0, 'empty conversation has no messages');
  const k = await HI.readFile(fileOf(path.join(__dirname, 'fixtures/claude-export.zip')));
  ok(k.source === 'claude', 'claude source');
  const d = k.conversations[0];
  ok(d.title === 'Garden plan' && d.messages.length === 2, 'claude title + 2 messages');
  ok(d.messages[1].text.includes('Sungold'), 'claude content blocks');
  ok(d.messages[0].role === 'user', 'human -> user');
  const raw = await HI.readFile({ name: 'conversations.json', arrayBuffer: async () => new TextEncoder().encode(JSON.stringify([{ uuid: 'x', name: 'n', chat_messages: [{ sender: 'human', text: 'hi' }] }])).buffer });
  ok(raw.conversations.length === 1, 'plain json accepted');
  ok(HI.parseExport('{"nope":1}').conversations.length === 0, 'unknown format gives no chats (panel says so)');
  ok(HI.parseExport([{ uuid: 'e', name: 'n', chat_messages: [] }]).conversations.length === 0, 'chats with no messages are skipped');

  // Same conversation id twice in one export: only the newest copy is kept.
  const dup = HI.parseExport([
    { uuid: 'd1', name: 'old copy', updated_at: '2026-01-01T00:00:00Z', chat_messages: [{ sender: 'human', text: 'a' }] },
    { uuid: 'd2', name: 'other', updated_at: '2026-01-01T00:00:00Z', chat_messages: [{ sender: 'human', text: 'b' }] },
    { uuid: 'd1', name: 'new copy', updated_at: '2026-02-01T00:00:00Z', chat_messages: [{ sender: 'human', text: 'a' }, { sender: 'assistant', text: 'c' }] },
  ]);
  ok(dup.conversations.length === 2, `duplicate conversation ids collapse to one (got ${dup.conversations.length})`);
  const d1 = dup.conversations.find(x => x.id === 'd1');
  ok(d1 && d1.title === 'new copy' && d1.messages.length === 2, 'the newest copy of a duplicate is kept');
  ok(dup.conversations[0].id === 'd1', 'order of first appearance is kept');

  // Size limits.
  const zipPath = path.join(__dirname, 'fixtures/chatgpt-export.zip');
  const big = { ...fileOf(zipPath), size: 2 * 1024 ** 3 };
  let err = null; try { await HI.readFile(big); } catch (e) { err = e; }
  ok(err && /limit is 1\.0 GB/.test(err.message), `a 2 GB file is refused before reading (${err && err.message})`);
  err = null; try { await HI.readFile(fileOf(zipPath), { maxFileBytes: 100 }); } catch (e) { err = e; }
  ok(err && /limit/.test(err.message), 'file size cap also applies to the bytes read');
  err = null; try { await HI.readFile(fileOf(zipPath), { maxEntryBytes: 10 }); } catch (e) { err = e; }
  ok(err && /unpacked \(limit/.test(err.message), `declared entry size over the cap is refused (${err && err.message})`);
  const ents = HI.zipEntries(new Uint8Array(fs.readFileSync(zipPath)));
  const conv = ents.find(e => /conversations\.json$/.test(e.name));
  ok(conv && conv.size > 0, 'entries report their declared size');
  // A zip that understates its size: the inflate step itself stops at the cap.
  err = null; try { await HI.readFile(fileOf(zipPath), { maxEntryBytes: 1e9, maxInflatedBytes: 64 }); } catch (e) { err = e; }
  ok(err && /unpacks to more than/.test(err.message), `inflated bytes are capped while unpacking (${err && err.message})`);
  ok(HI.LIMITS.maxFileBytes === 1024 ** 3 && HI.LIMITS.maxInflatedBytes === 1.5 * 1024 ** 3, 'default caps: 1 GB file, 1.5 GB unpacked');

  console.log(`${pass}/${pass + fail} pass`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
