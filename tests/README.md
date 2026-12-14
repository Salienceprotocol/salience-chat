# How to test LocalAIData Salience Chat

Three ways, from quickest to most complete.

## 1. Command line — scorer only (10 seconds, no browser, no Claude)

```
# from the project folder
node tests/run-scorer-tests.js          # prints PASS/FAIL per test
node tests/run-scorer-tests.js --json   # also saves tests/results/scorer-<time>.json
```

Runs Tests 1, 3, 4 and the factor ablation with **keyword-only** relevance (no embeddings).
Exit code 1 if any test misses its pass bar.

## 2. Test runner page in the extension — full suite

Side panel → **Data** tab → **Open test runner** (or open
`chrome-extension://kfeggdmihjfehfcfnmgkglfdddpcceip/tests.html`).

- **Run scorer tests** — same tests as above but with the local embedding model (first run
  embeds ~3,500 texts, 30–90 s).
- **Run Claude tests** — Test 5 (Agent A vs Agent B) and Test 2 (ablation) with real Claude
  decisions. Needs the bridge and Connect Claude. 5 Claude calls per episode (default 3
  episodes = 15 calls; use Haiku).
- **Download report (JSON)** / **Print / save as PDF** — send this to the reviewer.

## 3. Manual checks in the side panel

Use the files in `tests/data/` (create them with `node tests/make-test-data.js`):

| File | Use |
|---|---|
| `episode-seed-N.json` | Events tab → Paste JSON… → paste the file content |
| `episode-seed-1-reworded-1/2.json` | same events as seed 1, reworded: ranking should match |
| `consistency-small-A.json`, `-B.json` | 5 events, then reworded + reordered: same top 2 expected |
| `counterfactual-triples.json` | 10 cases of the same transfer: normal / unusual / compromised |

## What the tests mean

| Test | Question | Pass bar |
|---|---|---|
| 1 Ranking | Do critical events land on top across 20 different episodes? | both critical in top 5 in ≥ 95% of episodes; mean AUROC ≥ 0.90 |
| 3 Counterfactual | Does one changed detail move the score the right way? | compromised > unusual > normal in ≥ 95% |
| 4 Consistency | Same events reworded / reordered → same ranking? | rank correlation ≥ 0.90; top-5 overlap ≥ 0.90 |
| Ablation | Which factors actually drive the ranking? | informational |
| 5 Decision impact | Does Claude make better alert decisions with salience-picked context? | Agent B: 0 missed critical, F1 > Agent A, tokens ≤ 120% of A |
| 2 Ablation | Does removing the top-salience event hurt more than removing a low one? | F1 drops more for "B − top" |

## Honest limits

- Labels come from the same demo generator the scorer was designed with. These tests show the
  system **works as designed**; they are not independent proof.
- For proof: labels defined independently (by a person or from real incident reports), weights
  tuned on some seeds and reported on others, and more Claude episodes.
