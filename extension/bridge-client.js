// Talks to the local AI bridge (native messaging host com.localaidata.salience_score_v2), which relays
// chat requests to Claude Code or the Codex CLI. Chrome starts the bridge on first use and stops it when this page closes.
const Bridge = (() => {
  const HOST = 'com.localaidata.salience_score_v2';
  let port = null, seq = 0;
  const pending = new Map();
  let lastError = null;

  function connect() {
    if (port) return port;
    port = chrome.runtime.connectNative(HOST);
    port.onMessage.addListener(m => {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id); clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(Object.assign(new Error(m.error || 'Bridge error'), { needsLogin: !!m.needsLogin, modelNotInPlan: !!m.modelNotInPlan }));
    });
    port.onDisconnect.addListener(() => {
      lastError = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'The AI bridge stopped.';
      port = null;
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(new Error(lastError), { bridgeDown: true })); }
      pending.clear();
    });
    return port;
  }

  function call(op, args = {}, timeoutMs = 200000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error('The AI bridge did not answer in time.')); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { connect().postMessage({ id, op, args }); }
      catch (e) { pending.delete(id); clearTimeout(timer); reject(Object.assign(e, { bridgeDown: true })); }
    });
  }

  // "not found" = the bridge setup has not been run on this PC.
  const notInstalled = err => /native messaging host not found|not found|forbidden/i.test(String(err && err.message));

  return { call, notInstalled, get lastError() { return lastError; } };
})();
