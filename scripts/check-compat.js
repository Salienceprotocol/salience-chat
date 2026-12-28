// Checks compat.json, the exact Salience versions this app release pins, against the code that ships:
//   - the JavaScript Salience formula (salience020.js): FORMULA_VERSION and PARAMS_HASH;
//   - the receipt format of receipts.js;
//   - when the Python sources sit next to this project (../salience-management, ../salience-services/receipts),
//     that the pinned versions are the ones there, with the same formula and params hash.
// Used by scripts/build-store.js; also: node scripts/check-compat.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// files: { compat, sal, receipts } paths. root: the folder that holds salience-management and salience-services, if any.
function checkCompat({ compat, sal: salFile, receipts = null, root = null, log = console.log }) {
  const errors = [], warnings = [];
  const c = JSON.parse(fs.readFileSync(compat, 'utf8'));
  const sal = fs.readFileSync(salFile, 'utf8');
  const grab = (src, re) => { const m = src.match(re); return m && m[1]; };
  const fv = grab(sal, /const FORMULA_VERSION = '([^']+)'/), ph = grab(sal, /const PARAMS_HASH = '([^']+)'/);
  if (fv !== c.formula) errors.push(`salience020.js formula ${fv}, compat.json says ${c.formula}`);
  if (ph !== c.params_hash) errors.push(`salience020.js params hash ${ph}, compat.json says ${c.params_hash}`);
  if (receipts && fs.existsSync(receipts)) {
    const rv = Number(grab(fs.readFileSync(receipts, 'utf8'), /const VERSION = (\d+);/));
    if (rv !== c.receipt_format) errors.push(`receipts.js receipt format ${rv}, compat.json says ${c.receipt_format}`);
  }
  for (const [n, v] of Object.entries(c.python || {})) if (!/^\d+\.\d+\.\d+$/.test(v)) errors.push(`compat.json: ${n} must be pinned to an exact version, not "${v}"`);

  // The Python sources, when they are on this PC.
  const sdk = path.join(root || '.', 'salience-management'), rec = path.join(root || '.', 'salience-services', 'receipts');
  if (!root) warnings.push('the Python sources were not given, so only the JavaScript side was checked.');
  const pyVer = d => grab(fs.readFileSync(path.join(d, 'pyproject.toml'), 'utf8'), /^version = "([^"]+)"/m);
  if (root && fs.existsSync(path.join(sdk, 'pyproject.toml'))) {
    const v = pyVer(sdk), want = c.python['salience-management'];
    if (v !== want) warnings.push(`the salience-management source is ${v}, this app pins ${want}. Test the app with ${v}, then update compat.json.`);
    else {
      let py = null;
      try { py = JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-c', 'import sys,json;sys.path.insert(0,sys.argv[1]);from salience.params import params_hash,FORMULA_VERSION;print(json.dumps([FORMULA_VERSION,params_hash()]))', sdk], { encoding: 'utf8', windowsHide: true }).trim()); }
      catch (_) { warnings.push('Python was not found, so the params hash was not compared with the SDK source.'); }
      if (py && (py[0] !== c.formula || py[1] !== c.params_hash)) errors.push(`salience-management ${v} has formula ${py[0]} / params ${py[1]}, compat.json says ${c.formula} / ${c.params_hash}`);
    }
  }
  if (root && fs.existsSync(path.join(rec, 'pyproject.toml'))) {
    const v = pyVer(rec), want = c.python['salience-receipts'];
    if (v !== want) warnings.push(`the salience-receipts source is ${v}, this app pins ${want}. Test the app with ${v}, then update compat.json.`);
    const pf = Number(grab(fs.readFileSync(path.join(rec, 'salience_receipts', 'receipt.py'), 'utf8'), /^VERSION = (\d+)/m));
    if (v === want && pf !== c.receipt_format) errors.push(`salience-receipts ${v} writes receipt format ${pf}, compat.json says ${c.receipt_format}`);
  }
  for (const w of warnings) log(`compat warning: ${w}`);
  if (!errors.length) log(`compat ok: ${Object.entries(c.python).map(([n, v]) => `${n}==${v}`).join(', ')} · formula ${c.formula} · params ${c.params_hash} · receipt format ${c.receipt_format}`);
  return { ok: !errors.length, errors, warnings, compat: c };
}
module.exports = { checkCompat };

if (require.main === module) {
  const ext = path.join(__dirname, '..', 'extension'), root = path.resolve(__dirname, '..', '..');
  const r = checkCompat({ compat: path.join(ext, 'compat.json'), sal: path.join(ext, 'salience020.js'), receipts: path.join(ext, 'receipts.js'),
    root: fs.existsSync(path.join(root, 'salience-management')) ? root : null });
  if (!r.ok) { console.error(`compat NOT OK:\n  ${r.errors.join('\n  ')}`); process.exit(1); }
}
