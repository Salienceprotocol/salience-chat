# Salience Chat: privacy policy

Last updated: 2026-12-13 · Applies to the Salience Chat Chrome extension (version 1.0.0 and later; versions before 1.0 were named Salience Score) and its local AI bridge.

Contact: the developer contact email shown on the extension's Chrome Web Store listing. Web version: the Privacy page of the Salience Protocol website.

## In short

- Your chats, memories, projects and imported chat history are stored **on your computer**, inside this Chrome profile.
- When you send a message, that message, the recent turns of the chat, the memories and past-chat snippets the extension picks for it, and your project instructions are sent to **the AI provider you chose** (Anthropic for Claude, OpenAI for ChatGPT), through the official Claude Code or Codex CLI on your PC, using your own Claude or ChatGPT account.
- There is **no server of ours**. No analytics, no telemetry, no advertising, no tracking. We do not receive, sell or share your data.

## What is stored, and where

All of this stays on your computer:

| Data | Where |
|---|---|
| Chats and messages (including chats you import from a ChatGPT or Claude.ai export) | IndexedDB of the extension, in this Chrome profile |
| Memories (key, value, category, importance, scores, edit history) | IndexedDB |
| Retrieval log ("Why": which memories and past messages were considered for each reply, and their scores; last 200) | IndexedDB |
| Embeddings (numeric vectors computed **on your PC** by a bundled model; nothing is downloaded or uploaded for this) | IndexedDB |
| Projects (name, instructions, colour) | `chrome.storage.local` |
| Settings: theme, chosen model, which AIs are shown, current chat and project, Events demo settings | the extension's `localStorage` |

The extension does not read your browsing, your tabs or any website. History import reads only the export file you pick; it is parsed in the panel and nothing is uploaded.

## What is sent, to whom, and when

Data leaves your computer **only when you send a chat message** (and when you sign in, see below). For each message the extension builds one request containing:

- your new message;
- the recent turns of the current chat (up to 12);
- the memories and messages from other chats that scored highest for this message (within a small token budget; shown afterwards in Memory → Chat scores → "What the AI saw");
- the project's name and instructions, if the chat is in a project;
- today's date and the extension's fixed instructions for the AI.

This request is passed to the local bridge on your PC, which hands it to:

- **Claude Code** (official Anthropic CLI) when you chose Claude. It is sent to **Anthropic** under your Claude account and Anthropic's terms and privacy policy.
- **Codex CLI** (official OpenAI CLI) when you chose ChatGPT. It is sent to **OpenAI** under your ChatGPT account and OpenAI's terms and privacy policy.

How long the provider keeps it, and whether it is used for training, depends on your account settings with that provider. The AI's reply (and any memory change it proposes) comes back the same way and is stored locally.

Other network use:

- **Sign-in**: "Connect" starts the provider's own sign-in (`claude` / `codex login`), which opens the provider's website in your browser. The extension never sees your password; the sign-in is kept by Claude Code or the Codex CLI on your PC.
- **Install Claude Code**: if you click it, the bridge downloads the official Claude Code installer from Anthropic.
- **Install ChatGPT**: if you click it, the bridge downloads OpenAI's official Codex CLI package from the npm registry (registry.npmjs.org), checks it against the registry's SHA-512 checksum, and unpacks it into your user folder (`%LOCALAPPDATA%\SalienceScore\codex`). Nothing else is sent.
- **One-line bridge install**: if you paste the install command into PowerShell, it downloads `install.ps1` and the bridge package from the project's GitHub release (github.com), checks the package against the SHA-256 value in the script, and runs the same setup as the download. GitHub sees a normal download request (your IP address and browser details); nothing else is sent.
- **ChatGPT model list**: the Codex CLI may ask OpenAI which models your plan offers.

## The local bridge

The bridge is a small program installed on your PC (per user, no admin rights). Chrome starts it when the extension needs it. It only relays requests to Claude Code or the Codex CLI, stores no chats or memories, and does not listen on the network. It accepts connections only from the Salience Score extension ids listed in its native-messaging manifest.

## Export and delete

- **Export**: Settings → Your data → *Export all (JSON)* saves everything (chats, memories, projects) to a file you choose.
- **Delete single items**: delete chats in Projects, memories in Memory.
- **Delete everything**: remove the extension in `chrome://extensions`. Chrome then deletes its IndexedDB, `chrome.storage` and `localStorage` data. Export first if you want a backup.
- **Remove the bridge**: Windows Settings → Apps → *Salience Chat* → Uninstall (or `node installer/setup.js --uninstall`).
- Data already sent to Anthropic or OpenAI is managed in your account with them.

## Children

The extension is not directed at children. Use of Claude or ChatGPT is subject to the providers' age requirements.

## Changes

Changes to this policy are listed in the project's README and in this file's "Last updated" date.
