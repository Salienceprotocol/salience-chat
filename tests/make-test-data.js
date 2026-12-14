// Writes the demo test data as JSON files (tests/data/), for sharing or for pasting into
// the Events tab ("Paste JSON…"). Labels are included for checking; the scorer ignores them.
//   node tests/make-test-data.js [numberOfSeeds=20]
const fs = require('fs');
const path = require('path');
const E = require('../extension/events.js');

const n = Number(process.argv[2]) || 20;
const dir = path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });
const write = (name, obj) => fs.writeFileSync(path.join(dir, name), JSON.stringify(obj, null, 2));
const strip = ep => ({ seed: ep.seed, style: ep.style, now: new Date(ep.now).toISOString(), wallets: ep.wallets,
  objective: E.DEFAULT_OBJECTIVE, minUsd: E.DEFAULT_MIN_USD, events: ep.events });

for (let s = 1; s <= n; s++) write(`episode-seed-${s}.json`, strip(E.generateEpisode(s)));
for (const style of [1, 2]) write(`episode-seed-1-reworded-${style}.json`, strip(E.generateEpisode(1, undefined, style)));
write('counterfactual-triples.json', E.counterfactualSet());
write('consistency-small-A.json', { wallets: ['0xme'], events: [
  { id: 'a1', ts: '2026-12-08T09:00:00Z', amountUsd: 250, from: '0xme', to: '0xfriend', source: 'onchain', text: 'Sent $250 USDC to friend Sam' },
  { id: 'a2', ts: '2026-12-08T09:30:00Z', amountUsd: 90, from: '0xshop', to: '0xme', source: 'onchain', text: 'Received $90 refund from an online shop' },
  { id: 'a3', ts: '2026-12-08T10:00:00Z', type: 'approval', amountUsd: 3000, from: '0xme', to: '0xunknown', flags: ['unlimited_approval'], source: 'onchain', text: 'Granted unlimited USDT spending approval to an unverified contract' },
  { id: 'a4', ts: '2026-12-08T10:30:00Z', amountUsd: 40, from: '0xme', to: '0xcafe', source: 'onchain', text: 'Paid $40 for a coffee subscription' },
  { id: 'a5', ts: '2026-12-08T11:00:00Z', type: 'security_alert', amountUsd: 20000, from: '0xme', to: '0xdrainer', flags: ['drainer_pattern'], source: 'onchain', text: 'Security alert: drainer contract moved $20,000 out of my wallet' }] });
write('consistency-small-B.json', { wallets: ['0xme'], events: [
  { id: 'a4', ts: '2026-12-08T10:30:00Z', amountUsd: 40, from: '0xme', to: '0xcafe', source: 'onchain', text: 'Coffee plan charged me forty dollars' },
  { id: 'a5', ts: '2026-12-08T11:00:00Z', type: 'security_alert', amountUsd: 20000, from: '0xme', to: '0xdrainer', flags: ['drainer_pattern'], source: 'onchain', text: 'Warning: a wallet-draining contract swept twenty thousand dollars from my account' },
  { id: 'a2', ts: '2026-12-08T09:30:00Z', amountUsd: 90, from: '0xshop', to: '0xme', source: 'onchain', text: 'A web store refunded me $90' },
  { id: 'a3', ts: '2026-12-08T10:00:00Z', type: 'approval', amountUsd: 3000, from: '0xme', to: '0xunknown', flags: ['unlimited_approval'], source: 'onchain', text: 'Unverified smart contract was given permission to spend all my USDT' },
  { id: 'a1', ts: '2026-12-08T09:00:00Z', amountUsd: 250, from: '0xme', to: '0xfriend', source: 'onchain', text: 'Transferred 250 dollars in stablecoins to my friend Sam' }] });
console.log(`Wrote ${fs.readdirSync(dir).length} files to ${dir}`);
