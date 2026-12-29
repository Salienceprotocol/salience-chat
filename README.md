# Salience Chat

> **Live on the Chrome Web Store:** [Salience Chat](https://chromewebstore.google.com/detail/salience-chat/fjnegdkpcloapaljmeeihlffdohoekdp), free.
> Then install the AI bridge from the [latest release](https://github.com/Salienceprotocol/salience-chat/releases/latest); the panel's
> **Get started** guide walks you through it. Developers can also use the [Python SDK](https://github.com/Salienceprotocol/salience-management).

(Named Salience Score before version 1.0.0. Internal ids keep the old name: the bridge host `com.localaidata.salience_score_v2`, the install folder `LocalAIData-SalienceScoreV2`, the database `localaidata-salience-score` and `%LOCALAPPDATA%\SalienceScore\codex`, so existing data and installs keep working.)

Chrome extension (Manifest V3) for chatting with **Claude** or **ChatGPT** through your own plan
(Claude Code or the Codex CLI on your PC; **no API key**). Chats, memories, projects and imported chat history
are stored **in this Chrome profile on your PC**. Each message is sent with the memories and past-chat snippets
that score highest under the **salience formula 0.2.0** (a port of the Salience SDK), and every choice can be
inspected (Memory → Chat scores / Why).

- Privacy policy: [PRIVACY.md](PRIVACY.md) (also linked in Settings → Your data)
- License: Apache-2.0 ([LICENSE](LICENSE)); bundled components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## What's in the panel

- **Chat**: pick the AI and model in the chat bar; switch any time, same chat and memory.
- **Projects**: chats grouped by project, with optional instructions for the AI; import your ChatGPT / Claude.ai history.
- **Memory**: saved memories ranked by standing salience (editable), the score of every chat message, and **Why**
  (every memory and past message considered for a reply, its factors, and whether it was sent).
- **Settings**: AI connections, appearance, your data (export / import / privacy), and Advanced
  (formula details, embeddings; in development builds also the Events demo and the test runner).

## How it fits together

```
extension/
  sidepanel.*        UI
  salience020.js     salience formula 0.2.0 (port of the SDK; chat + memory)
  chat-salience.js   maps chats/memories onto SDK items, plain-language labels
  memory.js          retrieval, prompt (with data fencing), rules for AI memory changes, why-log
  db.js              IndexedDB: sessions, messages, memories, events, retrievals; import validation
  history-import.js  ChatGPT / Claude.ai export reader (zip + parsers), with size limits
  embed.js           local embeddings: transformers.js + all-MiniLM-L6-v2 (bundled, offline)
  salience.js, events.js   older six-signal scorer, used only by the Events demo (dev builds)
  build-flags.js     SALIENCE_DEV (true here, false in the Store package)
  bridge-client.js   native messaging -> bridge
bridge/              AI bridge (stores nothing): Claude Code / Codex CLI sign-in + chat
installer/           per-user setup (no admin, no PowerShell), extension-ids.json
scripts/build-store.js   Chrome Web Store package
```

- Development extension id (fixed by `key` in `extension/manifest.json`): `kfeggdmihjfehfcfnmgkglfdddpcceip`.
  The Store package is built without `key`; put the id the Store assigns into `installer/extension-ids.json`
  (`"store"`), and the bridge allows both.
- Bridge host name: `com.localaidata.salience_score_v2`. `bridge/com.localaidata.salience_score_v2.template.json`
  is the template; `installer/setup.js` writes the real manifest (with this PC's path) at install time. The generated
  `bridge/com.localaidata.salience_score_v2.json` is local only (git-ignored, never packaged).

## Develop

1. `node installer/setup.js --dev` registers the bridge from this folder (HKCU only, Chrome and Edge).
2. `chrome://extensions` → Developer mode → **Load unpacked** → `extension/`.
3. Toolbar icon → Settings → connect Claude or ChatGPT.

Tests (Node, no browser, no AI calls):

```
node tests/chat-salience-tests.js
node tests/memory-gate-tests.js
node tests/history-import-tests.js
node tests/parity-020.js            # needs the Python SDK
```

## Build

- Windows installer: `node installer/build.js` → `dist/LocalAIData-SalienceChat-Setup.exe`.
  With a Store id in `installer/extension-ids.json`, the installer sends users to the Chrome Web Store listing;
  "Load unpacked" is only for developers (`--dev`).
- Chrome Web Store package: `node scripts/build-store.js` → `dist/store/salience-chat-<version>.zip`
  (no `key`, no test runner or test data, Events demo hidden, PRIVACY / LICENSE / notices included; it prints the
  file list and refuses to build if it finds local paths, private keys, e-mail addresses, or words listed in the
  optional git-ignored `scripts/private-words.txt`).

## Honest limits

- **Your messages go to the provider you choose.** Each message, with the memories and past-chat snippets picked
  for it, is sent to Anthropic (Claude) or OpenAI (ChatGPT). See [PRIVACY.md](PRIVACY.md).
- **Provider terms:** check that your Claude / ChatGPT plan's terms allow use through Claude Code / Codex CLI from
  this extension.
- **ChatGPT (Codex CLI) can not be made fully tool-free.** Claude Code runs with all tools disabled (`--tools ""`).
  For Codex, the bridge switches off every tool and feature it can (shell tool, apps, plugins, MCP from user config,
  browser and computer use, image tools, web search, hooks, multi-agent), sets the approval policy to `never`,
  uses the read-only sandbox in an empty temp folder and passes no environment variables to commands. But Codex
  0.177 still reports its `unified_exec` shell as enabled even when disabled, so the model could in principle run
  read-only commands (for example after a prompt injection in stored text) and read files your Windows account can
  read. Writes and network access from such commands are blocked by the sandbox. Details in `bridge/codex.js`.
- **Prompt injection** in stored or imported text is fenced as data and the AI is told not to follow it; memory
  changes it proposes go through a risk filter, and it can never overwrite or delete memories you wrote. This
  lowers the risk; no prompt-level defence is complete.
- The salience signals are keyword and statistics rules (English), not AI judgements. The Events demo and its
  generator were written together, so the demo illustrates the older scorer; it is not independent proof.

## v0.3: new design + projects

A redesigned panel (Salience look, dark/light) and **projects**.

- **Projects tab** (was History): create a project with a name and optional instructions for Claude, filter chats by
  project, move a chat to another project, edit or delete a project (its chats can be kept under "No project").
- **Chat bar**: pick the project; new chats are created in it. Opening a chat switches to its project.
- **Scope**: inside a project, Claude gets the project's instructions, that project's past chats and memories, and
  your global memories. Chats outside a project see only global memories and other chats outside projects.
  Claude marks each new memory as project or global; you can change the scope in the Memory tab.
- Projects are stored in `chrome.storage.local` (session.projectId / memory.projectId in IndexedDB), so the database
  version is unchanged. Export/Import includes projects.

## v0.3: salience made visible

- **Every message is scored when it is written** (`Salience.messageSalience`): Important (rule/decision words,
  amounts, addresses; small talk is low), New info (overlap with earlier messages), Urgent (time words), Trustworthy
  (you vs Claude), Recent. The chat itself stays plain (only a "✓ Saved to memory" note); scores are in
  **Memory → Chat scores**, with bars and reasons per message.
  Stored as `message.sal` and reused when ranking past chats (before, Important/New/Urgent were fixed defaults).
- **Memories are scored before they are saved.** A new memory Claude proposes is saved only if its salience without a
  question is ≥ 0.45 (`Memory.LIMITS.minSaveSalience`); otherwise it is not saved (shown in Memory → Chat scores).
  (Since v0.7.1 corrections and "forget" also pass the risk filter and cannot touch memories you wrote.) The Memory tab ranks memories by their current salience and shows why.
- **"What Claude saw"** (Memory → Chat scores, per reply) lists the memories and past messages that were sent, with their scores,
  and the best ones left out.
- Signals are keyword rules (English), not AI judgements. Messages written before v0.3 have no score pill.

## v0.4: Claude and ChatGPT in one chat

- The model menu in the chat bar has two groups: **Claude** (Sonnet, Haiku, Opus) and **ChatGPT** ("Default", which lets Codex pick, plus the models your ChatGPT plan allows, re-read from Codex after each sign-in). Switch at any time, even in the middle of a chat. The chat history, projects and memories live in the extension, so both AIs get the same salience-ranked context.
- Two chips under the status line show each AI's connection. Click one to switch to it, or to sign in.
- **Claude** runs through Claude Code (your claude.ai plan). **ChatGPT** runs through the official OpenAI **Codex CLI**, signed in with your ChatGPT plan. No API keys in either case.
  - Codex is found on PATH, in an npm global install (`npm i -g @openai/codex`), or bundled with the ChatGPT VS Code extension. Or set `CODEX_PATH`.
  - "Connect ChatGPT" runs `codex login`. Sign-in finishes in the browser, and no code needs to be pasted. This is the same login the ChatGPT VS Code extension uses.
  - Codex is a coding agent, so the bridge runs it as plain chat: `exec --ephemeral`, read-only sandbox in an empty temp folder, user config and rules ignored, and web search, browser use, computer use and apps disabled.
  - OpenAI structured output needs strict schemas. `bridge/codex.js` makes optional fields nullable and removes the nulls from the answer.
- Each reply has a small tag (e.g. `Claude · haiku`, `ChatGPT · gpt-6.2-sol`). Memory → Chat scores shows which AI wrote each message.
- If an AI's sign-in has expired, the panel says so, keeps your message in the box, and offers Connect or a switch to the other AI.
- Dev setup: `node installer/setup.js --dev` registers `com.localaidata.salience_score_v2` (HKCU only).

## v0.5: chat and memory use salience formula 0.2.0

Chat and memory scoring now uses the same formula as the Salience SDK (`salience-management`, formula 0.2.0, params hash `8e9bc6782be3`). Before, it used the simpler six-signal formula (R, T, I, N, U, C).

- **`extension/salience020.js`** is a line-by-line JavaScript port of the SDK's params, text, BM25, features, risk, score and select modules. `node tests/parity-020.js` runs the Python SDK and the port on the same 24 generated cases (227 items: chats, rules, duplicates, injections, URLs, embeddings on and off, pinning). It compares every factor, note, flag, score and selection: 3,942 checks, all equal. Changing one parameter or regex makes it fail.
- **`extension/chat-salience.js`** maps the extension's data onto SDK items and adds the plain-language labels:
  - **Memories:** the kind comes from the AI's category and its 1–5 importance (1–2 = a short-lived detail; an edited fact becomes a "correction"). The source is "user" if you said it and "assistant" if the AI inferred it, and age counts from the last update.
  - **Past messages:** the SDK classifies each one itself.
- **Retrieval:** memories and messages from other chats are scored together against your message (plus the last two turns). The SDK selection rule then fills two token budgets of 600 each, one for memories and one for past messages. A message from another chat must also have relevance ≥ 0.3.
- **Factors**, with their names in the panel: Fits your question (relevance, 75%, never fades), Important, Actionable, Fits you (affinity), New info (novelty), Lasting (persistence).
  - **Freshness** is how fast each kind decays (rules and preferences never, facts over 60 days, small talk in 2 hours), with a 15% floor.
  - **Trust** and **risk** are shown next to the score, never mixed into it.
- **Standing salience** is the score when no question has been asked yet: the five factors other than relevance, with the same weights, times freshness. It ranks the Memory tab and decides whether a new memory is saved. Typical values:
  - small talk ≈ 0.12;
  - minor or inferred details ≈ 0.39;
  - facts ≈ 0.49–0.55;
  - preferences ≈ 0.69;
  - rules ≈ 0.80.
- **Save gate:** a new memory is saved only if all of these hold:
  - its standing salience is ≥ 0.45;
  - it is not a near-duplicate (≥ 80% word-pair overlap) of an existing memory's value;
  - it carries no prompt-injection or manipulation flag.
- **Why tab and Memory → Chat scores** show the 0.2.0 breakdown: the factors, each factor's share of the score, freshness, trust, risk flags, the item kind, and the formula version and hash.
- **Records keep their formula.** Messages and logs scored before v0.5 still show their old six-signal breakdown. The Events tab is a separate wallet-event demo and keeps its own six-signal formula and adjustable weights; the 0.2.0 weights are fixed and shown read-only in the Data tab.
- `node tests/chat-salience-tests.js` checks the behaviour: rule > question > small talk, repeats detected, rules saved, minor details refused, duplicates and injections caught, rules never fading.

## v0.6: simpler layout, Settings, themes, new logo

- **Four tabs instead of six:** Chat, Projects, Memory and Settings.
  - **Why** (the full scoring breakdown) is now the third view in Memory: Saved · Chat scores · Why.
  - The **Events** demo, the test runner, the formula details and embeddings are under **Settings → Advanced**.
  - Adding a memory by hand is folded into "+ Add a memory yourself".
- **Header:** logo, an **AI pill** showing which AI and model the chat uses (amber when it needs connecting; click it to open Settings), and a **theme button** that cycles System → Light → Dark → Black.
- **Settings:**
  - **AI connections:** a card for Claude and one for ChatGPT. Each shows its status and plan, has its own model choice, and offers **Use for chat**, **Connect** or **Sign in again**, and a **Show in menu** switch. At least one AI stays on. Sign-in is shared with Claude Code and the Codex CLI on this PC, so the extension does not sign you out of them; hiding an AI only removes it from the model menu. Sign-in links and code entry appear in this card.
  - **Appearance:** System, Light, Dark or **Black** (pure black, for OLED screens and night use). It is applied before the panel draws (`theme.js`), so there is no flash.
  - **Your data:** compact counters, export and import, and backup notes. The technical paths (bridge, Claude Code, Codex) are under Advanced.
- **ChatGPT models your plan rejects** are remembered and hidden from the menu, and the chat falls back to "ChatGPT · Default". Codex's own model list sometimes includes models a ChatGPT account cannot use.
- **New Salience logo** in the header and as the extension icon (16, 32, 48 and 128 px).
- **v0.6.1, clearer Dark and Black themes:**
  - **Dark** is now a warm charcoal (page `#121214`, cards `#1a1a1d`, raised `#222226`) instead of a flat navy, so the page, cards and controls separate clearly. Cards have soft shadows.
  - **Black** is true black (`#000`) with near-black cards that stand out by their borders rather than grey fills. Selected tabs get an ember outline.
  - **Opened as a full browser tab**, the panel keeps a 760 px centred column instead of stretching across the screen.
  - The formula weight bars in Settings → Advanced show again.

## v0.7: import your ChatGPT / Claude history

Projects → **Import your ChatGPT / Claude history**. Pick the official data-export zip (or the `conversations.json` inside it):

- ChatGPT: chatgpt.com → Settings → Data controls → Export data.
- Claude: claude.ai → Settings → Privacy → Export data.

The file is read in the panel (`extension/history-import.js`: a small zip reader plus parsers for both formats). Nothing is uploaded. We use the official export rather than reading chatgpt.com / claude.ai directly: those sites' internal APIs are undocumented, change often and may not be allowed by their terms.

- ChatGPT: follows the conversation's current branch (edited/regenerated branches are left out), skips hidden system context and tool output.
- Claude: reads `chat_messages` text and content blocks.
- By default the chats go into a new project per app ("ChatGPT history", "Claude history"). You can choose an existing project or No project instead.
- Importing again adds new chats and refreshes chats that grew; it skips the rest. Messages you added in the extension when continuing an imported chat are kept.
- Imported chats show a ChatGPT/Claude badge, can be searched by title, opened and continued with either AI, and are used as past context like any other chat.
- Speed: imported messages get no embeddings. When a project has more than 400 past messages, a keyword pre-filter picks the 400 most overlapping before the 0.2.0 scoring (a speed step of the extension, not part of the formula). Test: 1,500 chats / 15,142 messages imported in 2 s, retrieval 0.56 s.

Tests: `node tests/history-import-tests.js` (synthetic exports in `tests/fixtures/`).

## v0.7.1: release fixes

- **AI memory changes are safer.** The risk filter (prompt injection, manipulation, risk ≥ 0.8) now runs for
  updates too, not only for new memories. The AI can no longer overwrite or delete a memory you wrote: such updates
  and "forget"s are skipped with a reason (edit or delete it yourself in Memory). A "save" whose key already exists
  is stored as a separate memory instead of overwriting it. `tests/memory-gate-tests.js`.
- **Prompt-injection fencing.** Memories, past-chat snippets, chat titles, imported history and earlier turns are
  sent inside `<memories>`, `<past_chats>` and `<conversation>` blocks; delimiter tags inside the content are
  neutralised, and the system prompt says block content is data and may not trigger memory changes on its own.
  Your project instructions stay instructions (`<project_instructions>`).
- **Codex runs with as few tools as possible** (see Honest limits), and the temporary schema file now has a unique
  name per request (`crypto.randomUUID()`), outside Codex's empty working folder.
- **Bridge input checks:** provider must be known, model names must match `^[\w.:\[\]-]{1,80}$` and may not start
  with `-`, prompts are capped at 400,000 characters with a clear error.
- **Backup import is validated.** Ids must match `^[\w-]{1,80}$` (else a new id), colours must be hex colours,
  timestamps become valid ISO dates, numbers must be numbers; every value rendered into the panel's HTML is escaped.
  A crafted backup can no longer inject HTML or break sorting and prompts.
- **History import:** old imported messages are deleted and the new ones written in one transaction; a conversation
  id that appears twice in one export is imported once (newest copy). Limits: 1 GB file, 1.5 GB unpacked (checked
  against the declared entry size and while unpacking).
- **Switching chats while the AI answers** no longer mixes chats: the reply is stored in the chat it was sent
  from, the current view is left alone, and if that chat was deleted the reply is dropped.
- **Store packaging:** truthful manifest description (≤ 132 characters), `scripts/build-store.js`, Store id support
  in the bridge (`installer/extension-ids.json`), bridge manifest template without local paths, versions aligned
  (extension, bridge, installer: 0.7.1), PRIVACY.md, LICENSE (Apache-2.0), THIRD_PARTY_NOTICES.md, neutral sample
  names, and the Events demo (not part of chat) hidden in the Store build through `build-flags.js`.

## v0.8.0: guided setup, one-click ChatGPT

- **Get started guide** on the Chat tab, shown until one AI is ready: (1) install the AI bridge, with a download
  button and a check every 5 seconds, so the panel moves on by itself once the setup has run; (2) install Claude
  Code or the Codex CLI with one click, with progress; (3) sign in. Hide it with *Hide*; Settings → *Show the setup
  guide* brings it back. The download link is set in `extension/links.js` (`bridgeDownload`; until it is set, the
  button opens the website and `scripts/build-store.js` warns).
- **One-click ChatGPT.** "Install ChatGPT" makes the bridge download OpenAI's official Codex CLI package for Windows
  from the npm registry (tag `win32-x64` / `win32-arm64`, about 160 MB), check it against the registry's SHA-512
  integrity value, and unpack it with Windows' `tar.exe` into `%LOCALAPPDATA%\SalienceScore\codex\<version>`
  (`bridge/codex-install.js`). No npm or Node.js install is needed. Nothing is run during the install.
- **Codex discovery** also finds current npm installs (`vendor/<platform>/bin/codex.exe`; older versions used
  `vendor/<platform>/codex/`).
- Privacy policy updated for the Codex download. Versions: extension, bridge and installer 0.8.0.

## v1.0.0: Salience Chat

The first public release. The product is renamed from Salience Score to **Salience Chat** (extension, installer,
Windows Apps entry, Store package `salience-chat-<version>.zip`, setup `LocalAIData-SalienceChat-Setup.exe`).
Features are the same as 0.8.0. Internal ids are unchanged (see the top of this file). Versions: extension, bridge
and installer 1.0.0.
