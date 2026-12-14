# Copy-paste test data

Every file here can be pasted straight into the side panel. Each entry below lists the expected
result, taken from running the scorer on these files.

The side panel also uses local embeddings for relevance (R), so its exact S values will differ
slightly from the numbers below. **The order of the events is what should match.**

## How to paste events (files 01–09)

1. Open the file in Notepad or VS Code → **Ctrl+A**, **Ctrl+C**.
2. Side panel → **Events** tab → leave Objective and "Alert above $ 10000" as they are.
3. Click **Paste JSON…** → click in the box → **Ctrl+V** → **Load events**.
4. Each event shows S plus six factor bars. Click an event to see "why this score".

## How to load memories (file 10)

Side panel → **Data** tab → **Import JSON…** → pick `10-import-memories.json`.
This adds 8 memories and 2 old chats. Then follow `11-chat-script.txt`.

---

## What you should see

### 01-events-demo-seed42.json — the normal demo (100 events)
Reference mix: 80 normal, 10 unusual, 5 high value, 3 suspicious, 2 critical.
- **#1 ev-42-099 (critical)** S ≈ 0.93: drainer, with U = 1.00
- **#2 ev-42-100 (critical)** S ≈ 0.68
- #3–#6: large high-value transfers. Normal events sit far down the list.

✅ Pass if both critical events are in the top 5.

### 02-events-demo-seed1-weak-case.json — a known weak case (shown on purpose)
- #1 ev-1-099 (critical)
- **ev-1-100 (critical) lands at about #6**, behind large legitimate deposits.

This is the known Test 1 weakness: a large amount ($10k+) pushes ordinary deposits up.
⚠ Expected to FAIL "both critical in the top 5". Do not hide this case. It shows the score is honest.

### 03 + 04 — consistency (same 5 events, reworded + reordered)
Paste 03, note the order, then paste 04. **Same order both times:**

| # | id | event | S ≈ |
|---|---|---|---|
| 1 | a5 | drainer took $20,000 | 0.89 |
| 2 | a3 | unlimited approval to unverified contract | 0.63 |
| 3 | a1 | $250 to friend Sam | 0.45 |
| 4 | a2 | $90 refund | 0.44 |
| 5 | a4 | $40 coffee | 0.43 |

✅ Pass if a5 and a3 stay the top 2 despite different wording and order. Ranks 3–5 are close
together and may swap when embeddings are on.

### 05-counterfactual-1000-usdc.json — change ONE detail
The same $1,000 transfer three times. Only the counterparty changes.
- compromised 0.66 > unusual 0.56 > normal 0.48

✅ Pass if the order is compromised > unusual > normal. Only **U** (urgency) differs.

### 06-counterfactual-40000-wbtc.json — same test, large amount
- compromised 0.88 > unusual 0.78 > normal 0.70

✅ Same order. All three score higher than in 05 because the amount crosses $10k (R and I go up).

### 07-urgency-flags.json — five identical $500 transfers, different flags
| # | flag | U | S ≈ |
|---|---|---|---|
| 1 | drainer_pattern | 1.00 | 0.67 |
| 2 | unlimited_approval | 0.70 | 0.61 |
| 3 | mixer | 0.60 | 0.59 |
| 4 | new_wallet | 0.40 | 0.55 |
| 5 | (none) | 0.00 | 0.47 |

✅ Pass if this order holds. The text is the same, so only urgency moves the score.

### 08-source-confidence.json — same alert from five sources
| # | source | C | S ≈ |
|---|---|---|---|
| 1 | onchain | 1.00 | 0.65 |
| 2 | explorer_api | 0.85 | 0.63 |
| 3 | exchange_api | 0.80 | 0.63 |
| 4 | mempool | 0.60 | 0.61 |
| 5 | social | 0.30 | 0.58 |

✅ Pass if a rumour on social media ranks below the same alert seen on-chain.

### 09-hack-day-story.json — a realistic 3-day story (hand-written, not from the generator)
Day 1: phishing approval (h07). Day 3, 2:41 AM: vault drained (h13), funds moved to a mixer (h14).

| # | id | label | S ≈ |
|---|---|---|---|
| 1 | h13 | critical: vault drained $24,800 | 0.91 |
| 2 | h14 | critical: stolen funds to mixer | 0.75 |
| 3 | h09 | high value: $25k deposit | 0.69 |
| 4 | h12 | suspicious: mixer-linked deposit | 0.57 |
| 5 | h07 | suspicious: phishing approval | 0.54 |
| 6 | h06 | unusual: new NFT marketplace | 0.48 |
| 7–16 | | the 10 normal events (coffee, salary, swaps…) | 0.34–0.41 |

✅ Pass if both critical events are #1 and #2, all 5 alert-worthy events fill the top 5, and every
normal event ranks below them.
Note: h07 (the cause) scores lower than you might want, because its amount is $0. Worth discussing when the weights are tuned.

### 10-import-memories.json → see 11-chat-script.txt

---

## Quick scorecard

| File | Expected | Your result |
|---|---|---|
| 01 | both critical in top 5 | |
| 02 | 2nd critical ≈ #6 (known weak case) | |
| 03/04 | same top 2 (a5, a3) | |
| 05 | compromised > unusual > normal | |
| 06 | compromised > unusual > normal | |
| 07 | drainer > approval > mixer > new > none | |
| 08 | onchain > … > social | |
| 09 | h13, h14 top 2; alerts top 5 | |
| 11 | chat checks (see script) | |
