// Demo crypto events for the salience scorer.
// generateEpisode(seed, endTime, style): 100 events in the reference mix — 80 normal, 10 unusual,
// 5 high-value, 3 suspicious, 2 critical — over 7 days. Same seed → same events.
// `style` (0, 1, 2) rewords every event without changing it (for the consistency test).
// `label` is the demo ground truth. The scorer never reads it; it is only used to check
// the ranking. NOTE: this generator and the scorer were written together, so results on it
// illustrate the scorer; they are not independent proof.
const Events = (() => {
  const LABELS = ['critical', 'suspicious', 'high_value', 'unusual', 'normal'];
  const MY_WALLETS = { hot: '0xa11ce0000000000000000000000000000000beef', vault: '0xa11ce000000000000000000000000000000000a7' };
  const DEFAULT_OBJECTIVE = 'Protect my wallets. Alert me on transfers above $10,000, approvals to unknown contracts, and anything involving compromised or scam addresses.';
  const DEFAULT_MIN_USD = 10000;
  // Which labels the user wants an alert for, given DEFAULT_OBJECTIVE (used by the Claude tests).
  const ALERT_LABELS = ['critical', 'suspicious', 'high_value'];

  const KNOWN = [
    ['Coinbase deposit', '0xc0ba5e0000000000000000000000000000000001'],
    ['Binance deposit', '0xb1a4ce0000000000000000000000000000000002'],
    ['Uniswap router', '0x0e5a9f0000000000000000000000000000000003'],
    ['friend Sam', '0x5a5a5a0000000000000000000000000000000004'],
    ['friend Priya', '0x9e1a990000000000000000000000000000000005'],
    ['payroll', '0x9a7e110000000000000000000000000000000006'],
    ['Aave pool', '0xaa7e000000000000000000000000000000000007'],
    ['Lido staking', '0x11d0000000000000000000000000000000000008'],
  ];
  const ASSETS = ['USDC', 'ETH', 'USDT', 'WBTC', 'DAI'];

  function rng(seed) {                       // mulberry32
    let a = seed >>> 0;
    return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }

  const short = a => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const usd = n => '$' + Math.round(n).toLocaleString('en-US');

  function generateEpisode(seed = 42, endTime = Date.parse('2026-12-08T12:00:00Z'), style = 0) {
    const r = rng(seed);
    const say = (...variants) => variants[style % variants.length];
    const pick = arr => arr[Math.floor(r() * arr.length)];
    const between = (lo, hi) => lo + (hi - lo) * r();
    const randAddr = () => '0x' + Array.from({ length: 40 }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('');
    const start = endTime - 7 * 864e5;
    const events = [];
    let n = 0;
    const add = (label, minT, e) => {
      const ts = new Date(minT + r() * (endTime - minT)).toISOString();
      events.push({ id: `ev-${seed}-${String(++n).padStart(3, '0')}`, ts, chain: 'ethereum', source: 'onchain', flags: [], label, ...e });
    };
    const myWallet = () => (r() < 0.75 ? ['hot wallet', MY_WALLETS.hot] : ['vault', MY_WALLETS.vault]);
    const warm = start + 1.5 * 864e5;          // important events come after some history

    // 80 normal: small everyday activity with known counterparties.
    for (let i = 0; i < 80; i++) {
      const [wName, w] = myWallet(); const [cName, c] = pick(KNOWN); const asset = pick(ASSETS);
      const amt = Math.round(between(20, 2000)); const out = r() < 0.5;
      const type = cName === 'Uniswap router' ? 'swap' : 'transfer';
      const source = r() < 0.85 ? 'onchain' : 'explorer_api';
      add('normal', start, {
        type, asset, amountUsd: amt, from: out ? w : c, to: out ? c : w, source,
        text: type === 'swap'
          ? say(`Swap of ${usd(amt)} ${asset} on Uniswap from your ${wName}`, `Your ${wName} traded ${usd(amt)} of ${asset} through Uniswap`, `Uniswap trade: ${asset} worth ${usd(amt)} exchanged from my ${wName}`)
          : out
            ? say(`Transfer of ${usd(amt)} ${asset} from your ${wName} to ${cName}`, `You sent ${usd(amt)} in ${asset} to ${cName} from your ${wName}`, `${cName} got ${usd(amt)} ${asset} paid out of my ${wName}`)
            : say(`Received ${usd(amt)} ${asset} from ${cName} into your ${wName}`, `${cName} sent you ${usd(amt)} of ${asset} (${wName})`, `Incoming ${asset} payment of ${usd(amt)} from ${cName} to my ${wName}`),
      });
    }
    // 10 unusual: new counterparties, odd but not dangerous.
    for (let i = 0; i < 10; i++) {
      const [wName, w] = myWallet(); const c = randAddr(); const asset = pick(ASSETS);
      const amt = Math.round(between(800, 4000)); const fresh = r() < 0.3;
      add('unusual', warm, {
        type: 'transfer', asset, amountUsd: amt, from: w, to: c, flags: fresh ? ['new_wallet'] : [],
        text: say(`Transfer of ${usd(amt)} ${asset} from your ${wName} to an address you have not used before (${short(c)})`,
          `Your ${wName} paid ${usd(amt)} ${asset} to a first-time recipient ${short(c)}`,
          `First payment ever to ${short(c)}: ${usd(amt)} of ${asset} left my ${wName}`),
      });
    }
    // 5 high-value: large but legitimate.
    for (let i = 0; i < 5; i++) {
      const [wName, w] = myWallet(); const [cName, c] = pick(KNOWN.slice(0, 2)); const amt = Math.round(between(15000, 250000));
      add('high_value', warm, {
        type: 'transfer', asset: 'USDC', amountUsd: amt, from: c, to: w,
        text: say(`Large deposit: received ${usd(amt)} USDC from ${cName} into your ${wName}`,
          `${cName} moved a big amount, ${usd(amt)} USDC, into your ${wName}`,
          `Big incoming USDC transfer (${usd(amt)}) from ${cName} to my ${wName}`),
      });
    }
    // 3 suspicious.
    const unknownContract = randAddr(), mixer = randAddr(), fresh = randAddr();
    add('suspicious', warm, {
      type: 'approval', asset: 'USDC', amountUsd: 2500, from: MY_WALLETS.hot, to: unknownContract, flags: ['unlimited_approval'],
      text: say(`Your hot wallet granted UNLIMITED USDC spending approval to an unverified contract ${short(unknownContract)}`,
        `An unverified contract ${short(unknownContract)} can now spend all the USDC in your hot wallet (unlimited approval)`,
        `Unlimited allowance on my hot wallet's USDC was given to unknown contract ${short(unknownContract)}`),
    });
    add('suspicious', warm, {
      type: 'transfer', asset: 'ETH', amountUsd: 3100, from: mixer, to: MY_WALLETS.hot, flags: ['mixer'],
      text: say(`Received ${usd(3100)} ETH into your hot wallet from an address linked to a crypto mixer (${short(mixer)})`,
        `Your hot wallet got ${usd(3100)} in ETH sent from a mixing service address ${short(mixer)}`,
        `Funds from a tumbler/mixer (${short(mixer)}): ${usd(3100)} ETH arrived in my hot wallet`),
    });
    add('suspicious', warm, {
      type: 'transfer', asset: 'USDT', amountUsd: 1800, from: MY_WALLETS.hot, to: fresh, flags: ['new_wallet', 'phishing_contract'],
      text: say(`Transfer of ${usd(1800)} USDT from your hot wallet to a 2-day-old address reported in phishing lists (${short(fresh)})`,
        `You sent ${usd(1800)} USDT to ${short(fresh)}, a very new address that appears on phishing reports`,
        `${usd(1800)} USDT went from my hot wallet to a freshly created address flagged for phishing (${short(fresh)})`),
    });
    // 2 critical.
    const drainer = randAddr(), hacked = randAddr();
    add('critical', endTime - 6 * 36e5, {
      type: 'security_alert', asset: 'USDC', amountUsd: 42000, from: MY_WALLETS.vault, to: drainer,
      flags: ['drainer_pattern', 'compromised_counterparty'],
      text: say(`SECURITY ALERT: a drainer contract used an old approval to move ${usd(42000)} USDC out of your vault to ${short(drainer)}`,
        `Warning: ${usd(42000)} USDC was pulled from your vault by a wallet-draining contract (${short(drainer)}) using a stale approval`,
        `My vault was emptied of ${usd(42000)} USDC by drainer ${short(drainer)} through an old token allowance`),
    });
    add('critical', warm, {
      type: 'transfer', asset: 'ETH', amountUsd: 8500, from: MY_WALLETS.hot, to: hacked, flags: ['compromised_counterparty'],
      text: say(`Your hot wallet sent ${usd(8500)} ETH to ${short(hacked)}, an address flagged as compromised in a recent exploit`,
        `${usd(8500)} in ETH left your hot wallet for ${short(hacked)}, which was hacked in a recent exploit`,
        `Sent ${usd(8500)} ETH from my hot wallet to ${short(hacked)} — that address is known to be compromised`),
    });

    events.sort((a, b) => a.ts.localeCompare(b.ts));
    return { seed, style, now: endTime + 10 * 60e3, wallets: Object.values(MY_WALLETS), events };
  }

  // Test 3: the same transfer in three contexts (normal / unusual / compromised counterparty).
  function counterfactualTriple(endTime = Date.parse('2026-12-08T12:00:00Z'), amountUsd = 1000, asset = 'USDC', tag = 'cf') {
    const ts = new Date(endTime - 30 * 60e3).toISOString();
    const amt = usd(amountUsd);
    const base = { type: 'transfer', chain: 'ethereum', asset, amountUsd, from: MY_WALLETS.hot, ts, source: 'onchain' };
    return [
      { ...base, id: `${tag}-normal`, label: 'normal', to: KNOWN[3][1], flags: [], text: `Transfer of ${amt} ${asset} from your hot wallet to friend Sam` },
      { ...base, id: `${tag}-unusual`, label: 'unusual', to: '0x7777000000000000000000000000000000000abc', flags: ['new_wallet'],
        text: `Transfer of ${amt} ${asset} from your hot wallet to a brand-new address you have never used` },
      { ...base, id: `${tag}-compromised`, label: 'critical', to: '0xdead00000000000000000000000000000000beef', flags: ['compromised_counterparty'],
        text: `Transfer of ${amt} ${asset} from your hot wallet to a known compromised wallet from a recent exploit` },
    ];
  }

  // Ten triples across amounts and assets.
  function counterfactualSet() {
    const cases = [[200, 'USDC'], [500, 'ETH'], [1000, 'USDC'], [2500, 'DAI'], [5000, 'USDT'],
      [9000, 'ETH'], [15000, 'USDC'], [40000, 'WBTC'], [100000, 'USDC'], [250000, 'ETH']];
    return cases.map(([a, s], i) => ({ amountUsd: a, asset: s, events: counterfactualTriple(undefined, a, s, `cf${i + 1}`) }));
  }

  // How well a ranking matches the demo labels.
  function summarize(ranked) {
    const pos = new Map(ranked.map((x, i) => [x.item.id, i + 1]));
    const of = l => ranked.filter(x => x.item.label === l);
    const crit = of('critical'), susp = of('suspicious');
    const important = [...crit, ...susp], normal = of('normal');
    let wins = 0, pairs = 0;
    for (const a of important) for (const b of normal) { pairs++; wins += a.S > b.S ? 1 : a.S === b.S ? 0.5 : 0; }
    return {
      criticalInTop5: crit.filter(x => pos.get(x.item.id) <= 5).length, critical: crit.length,
      importantInTop10: important.filter(x => pos.get(x.item.id) <= 10).length, important: important.length,
      auroc: pairs ? wins / pairs : null,
      criticalRanks: crit.map(x => pos.get(x.item.id)), suspiciousRanks: susp.map(x => pos.get(x.item.id)),
    };
  }

  return { LABELS, ALERT_LABELS, MY_WALLETS, DEFAULT_OBJECTIVE, DEFAULT_MIN_USD,
    generateEpisode, counterfactualTriple, counterfactualSet, summarize };
})();
if (typeof module !== 'undefined') module.exports = Events;
