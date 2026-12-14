// Command-line scorer tests (no browser, no Claude): verification Tests 1, 3, 4 + factor ablation.
// Relevance uses keywords only here; the in-extension test page also uses local embeddings.
//   node tests/run-scorer-tests.js            print results
//   node tests/run-scorer-tests.js --json     also write tests/results/scorer-<date>.json
// Exit code 1 if a test misses its pass bar.
const fs = require('fs');
const path = require('path');
const T = require('../extension/tests-core.js');

(async () => {
  const tty = process.stderr.isTTY;
  const report = await T.runAll({}, msg => { if (tty) process.stderr.write(`\r${msg.padEnd(50)}`); });
  if (tty) process.stderr.write('\r'.padEnd(52) + '\r');
  console.log(`Salience scorer tests — relevance: ${report.relevance} — ${report.durationMs} ms\n`);
  let failed = false;
  for (const r of report.results) {
    const verdict = r.pass === null ? 'INFO' : r.pass ? 'PASS' : 'FAIL';
    if (r.pass === false) failed = true;
    console.log(`${verdict}  ${r.name}`);
    console.log(`      bar: ${r.bar}`);
    console.log(`      ${Object.entries(r.metrics).map(([k, v]) => `${k}=${v}`).join('  ')}`);
    if (r.name.startsWith('Factor')) console.table(r.rows);
    console.log('');
  }
  console.log(`Note: ${report.caveat}`);
  if (process.argv.includes('--json')) {
    const dir = path.join(__dirname, 'results');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `scorer-${report.ranAt.slice(0, 19).replace(/:/g, '')}.json`);
    fs.writeFileSync(file, JSON.stringify(report, null, 2));
    console.log(`Saved ${file}`);
  }
  process.exit(failed ? 1 : 0);
})();
