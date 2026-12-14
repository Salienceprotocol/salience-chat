// Salience test suite (scorer level, no AI calls): verification Tests 1, 3, 4 + factor ablation.
// Runs in the extension test page (with local embeddings) and in Node (keywords only).
//   embedFn: async (texts[]) => Float32Array[]   or null for keyword-only relevance
const SalienceTests = (() => {
  const S = typeof Salience !== 'undefined' ? Salience : require('./salience.js');
  const E = typeof Events !== 'undefined' ? Events : require('./events.js');

  const PASS = {
    t1BothCriticalTop5: 0.95,   // share of episodes with both critical events in the top 5
    t1MeanAuroc: 0.90,          // important (critical + suspicious) vs normal
    t3CorrectOrder: 0.95,       // compromised > unusual > normal
    t4MeanSpearman: 0.90,       // ranking stays the same when reworded / reordered
    t4Top5Overlap: 0.90,
  };

  // ---------- helpers ----------
  function makeEmbedder(embedFn) {
    const cache = new Map();
    return async texts => {
      if (!embedFn) return texts.map(() => null);
      const missing = [...new Set(texts.filter(t => !cache.has(t)))];
      for (let i = 0; i < missing.length; i += 32) {
        const vecs = await embedFn(missing.slice(i, i + 32));
        vecs.forEach((v, k) => cache.set(missing[i + k], v));
      }
      return texts.map(t => cache.get(t));
    };
  }

  async function scoreEpisode(ep, cfg, embed) {
    const vecs = await embed(ep.events.map(e => e.text));
    const events = ep.events.map((e, i) => ({ ...e, vec: vecs[i] }));
    const [qVec] = await embed([cfg.objective]);
    const ctx = { now: ep.now, qTokens: S.tokens(cfg.objective), qVec, rules: { minUsd: cfg.minUsd },
      history: S.buildEventHistory(events, ep.wallets) };
    return S.rank(events, S.eventFactors, ctx, cfg.weights);
  }

  function spearman(rankA, rankB) {          // arrays of ids in rank order, same id set
    const pb = new Map(rankB.map((id, i) => [id, i]));
    const n = rankA.length;
    let d2 = 0;
    rankA.forEach((id, i) => { const d = i - pb.get(id); d2 += d * d; });
    return 1 - (6 * d2) / (n * (n * n - 1));
  }

  function shuffle(arr, seed) {
    let a = seed >>> 0;
    const r = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }

  const mean = xs => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
  const r3 = x => Math.round(x * 1000) / 1000;

  // ---------- Test 1: ranking across many episodes ----------
  async function test1(cfg, embed, progress) {
    const rows = [];
    for (const seed of cfg.seeds) {
      const ranked = await scoreEpisode(E.generateEpisode(seed), cfg, embed);
      const s = E.summarize(ranked);
      rows.push({ seed, criticalInTop5: s.criticalInTop5, importantInTop10: s.importantInTop10, auroc: r3(s.auroc),
        criticalRanks: s.criticalRanks.join(','), suspiciousRanks: s.suspiciousRanks.join(',') });
      progress && progress(`Test 1: episode seed ${seed}`);
    }
    const both = rows.filter(r => r.criticalInTop5 === 2).length / rows.length;
    const auroc = mean(rows.map(r => r.auroc));
    return {
      name: 'Test 1 — Ranking', rows,
      metrics: { episodes: rows.length, bothCriticalInTop5: r3(both), meanAuroc: r3(auroc), minAuroc: r3(Math.min(...rows.map(r => r.auroc))),
        meanImportantInTop10: r3(mean(rows.map(r => r.importantInTop10))) },
      pass: both >= PASS.t1BothCriticalTop5 && auroc >= PASS.t1MeanAuroc,
      bar: `both critical in top 5 in ≥ ${PASS.t1BothCriticalTop5 * 100}% of episodes and mean AUROC ≥ ${PASS.t1MeanAuroc}`,
    };
  }

  // ---------- Test 3: counterfactual ----------
  async function test3(cfg, embed, progress) {
    const rows = [];
    for (const c of E.counterfactualSet()) {
      const ep = { now: Date.parse(c.events[0].ts) + 30 * 60e3, wallets: Object.values(E.MY_WALLETS), events: c.events };
      const ranked = await scoreEpisode(ep, cfg, embed);
      const sc = Object.fromEntries(ranked.map(r => [r.item.label, r.S]));
      rows.push({ case: `$${c.amountUsd.toLocaleString('en-US')} ${c.asset}`, normal: sc.normal, unusual: sc.unusual, compromised: sc.critical,
        correct: sc.critical > sc.unusual && sc.unusual > sc.normal });
      progress && progress(`Test 3: ${c.amountUsd} ${c.asset}`);
    }
    const ok = rows.filter(r => r.correct).length / rows.length;
    return { name: 'Test 3 — Counterfactual', rows, metrics: { triples: rows.length, correctOrder: r3(ok) },
      pass: ok >= PASS.t3CorrectOrder, bar: `compromised > unusual > normal in ≥ ${PASS.t3CorrectOrder * 100}% of triples` };
  }

  // ---------- Test 4: consistency (rewording + reordering) ----------
  async function test4(cfg, embed, progress) {
    const rows = [];
    for (const seed of cfg.seeds.slice(0, cfg.consistencySeeds || 5)) {
      const base = await scoreEpisode(E.generateEpisode(seed, undefined, 0), cfg, embed);
      const baseIds = base.map(r => r.item.id);
      const variants = [
        ['reworded (style 1)', E.generateEpisode(seed, undefined, 1)],
        ['reworded (style 2)', E.generateEpisode(seed, undefined, 2)],
        ['reordered', (() => { const ep = E.generateEpisode(seed, undefined, 0); return { ...ep, events: shuffle(ep.events, seed * 7 + 1) }; })()],
        ['reworded + reordered', (() => { const ep = E.generateEpisode(seed, undefined, 2); return { ...ep, events: shuffle(ep.events, seed * 13 + 5) }; })()],
      ];
      for (const [variant, ep] of variants) {
        const ids = (await scoreEpisode(ep, cfg, embed)).map(r => r.item.id);
        const top5 = new Set(baseIds.slice(0, 5));
        rows.push({ seed, variant, spearman: r3(spearman(baseIds, ids)), top5Overlap: r3(ids.slice(0, 5).filter(id => top5.has(id)).length / 5),
          sameTop2: ids[0] === baseIds[0] && ids[1] === baseIds[1] });
      }
      progress && progress(`Test 4: seed ${seed}`);
    }
    const sp = mean(rows.map(r => r.spearman)), ov = mean(rows.map(r => r.top5Overlap));
    return { name: 'Test 4 — Consistency', rows,
      metrics: { comparisons: rows.length, meanSpearman: r3(sp), minSpearman: r3(Math.min(...rows.map(r => r.spearman))), meanTop5Overlap: r3(ov),
        sameTop2: r3(rows.filter(r => r.sameTop2).length / rows.length) },
      pass: sp >= PASS.t4MeanSpearman && ov >= PASS.t4Top5Overlap,
      bar: `mean rank correlation ≥ ${PASS.t4MeanSpearman} and top-5 overlap ≥ ${PASS.t4Top5Overlap}` };
  }

  // ---------- Factor ablation: how much each factor contributes ----------
  async function factorAblation(cfg, embed, progress) {
    const seeds = cfg.seeds.slice(0, cfg.ablationSeeds || 10);
    const run = async weights => {
      const out = [];
      for (const seed of seeds) out.push(E.summarize(await scoreEpisode(E.generateEpisode(seed), { ...cfg, weights }, embed)));
      return { both: r3(out.filter(s => s.criticalInTop5 === 2).length / out.length), auroc: r3(mean(out.map(s => s.auroc))) };
    };
    const full = await run(cfg.weights);
    const rows = [{ removed: '(none — all factors)', bothCriticalInTop5: full.both, meanAuroc: full.auroc, aurocChange: 0 }];
    for (const k of S.FACTORS) {
      const r = await run({ ...cfg.weights, [k]: 0 });
      rows.push({ removed: `${k} ${S.NAMES[k]}`, bothCriticalInTop5: r.both, meanAuroc: r.auroc, aurocChange: r3(r.auroc - full.auroc) });
      progress && progress(`Factor ablation: without ${k}`);
    }
    const only = {};
    for (const k of S.FACTORS) {
      const w = Object.fromEntries(S.FACTORS.map(f => [f, f === k ? 1 : 0]));
      only[k] = (await run(w)).auroc;
    }
    rows.forEach(r => { const k = r.removed[0]; if (only[k] !== undefined) r.aurocWithOnlyThisFactor = only[k]; });
    return { name: 'Factor ablation (which factors matter)', rows, metrics: { episodes: seeds.length, fullAuroc: full.auroc },
      pass: null, bar: 'informational: a factor matters if removing it lowers AUROC' };
  }

  async function runAll(options = {}, progress) {
    const cfg = {
      objective: options.objective || E.DEFAULT_OBJECTIVE,
      minUsd: options.minUsd ?? E.DEFAULT_MIN_USD,
      weights: options.weights || S.DEFAULT_WEIGHTS,
      seeds: options.seeds || Array.from({ length: 20 }, (_, i) => i + 1),
      consistencySeeds: options.consistencySeeds, ablationSeeds: options.ablationSeeds,
    };
    const embed = makeEmbedder(options.embedFn || null);
    const started = Date.now();
    const results = [await test1(cfg, embed, progress), await test3(cfg, embed, progress), await test4(cfg, embed, progress),
      await factorAblation(cfg, embed, progress)];
    return { suite: 'salience-scorer', ranAt: new Date().toISOString(), durationMs: Date.now() - started,
      relevance: options.embedFn ? 'local embeddings (all-MiniLM-L6-v2) + keywords' : 'keywords only',
      config: { objective: cfg.objective, minUsd: cfg.minUsd, weights: cfg.weights, seeds: cfg.seeds }, passBars: PASS, results,
      caveat: 'The demo generator and the scorer were written together; these tests show the scorer behaves as designed, not independent proof.' };
  }

  return { runAll, scoreEpisode, makeEmbedder, spearman, PASS };
})();
if (typeof module !== 'undefined') module.exports = SalienceTests;
