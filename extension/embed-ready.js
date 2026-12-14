// Promise that resolves when embed.js (a module, loaded after the classic scripts) is ready.
// Rejects after 20 s so scoring falls back to keywords instead of waiting forever.
window.EmbedReady = new Promise((res, rej) => {
  window.__embedResolve = res;
  setTimeout(() => rej(new Error('Embedding module did not load')), 20000);
});
window.EmbedReady.catch(() => {});
