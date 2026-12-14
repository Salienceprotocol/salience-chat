// Local text embeddings (all-MiniLM-L6-v2, 384 dimensions) with transformers.js.
// Model and runtime are bundled in vendor/, so this works offline and sends nothing out.
// Loaded as a module; classic scripts wait on window.EmbedReady.
import { env, pipeline } from './vendor/transformers.min.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL('vendor/models/');
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('vendor/');
env.backends.onnx.wasm.numThreads = 1;        // no cross-origin isolation in extension pages

const MODEL = 'Xenova/all-MiniLM-L6-v2';
let extractor = null, loading = null, error = null;

function load() {
  if (!loading) {
    loading = pipeline('feature-extraction', MODEL, { dtype: 'q8', device: 'wasm' })
      .then(p => { extractor = p; return p; })
      .catch(e => { error = e; loading = null; throw e; });
  }
  return loading;
}

async function embed(texts) {
  await load();
  const out = await extractor(texts, { pooling: 'mean', normalize: true });
  return out.tolist().map(v => Float32Array.from(v));
}

const Embed = {
  model: 'all-MiniLM-L6-v2',
  load, embed,
  embedOne: async t => (await embed([String(t || ' ')]))[0],
  get ready() { return !!extractor; },
  get error() { return error ? (error.message || String(error)) : null; },
};
window.Embed = Embed;
if (window.__embedResolve) window.__embedResolve(Embed);
