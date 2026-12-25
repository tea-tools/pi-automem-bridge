<div align="center">

![pi-automem-bridge](assets/banner.png)

# pi-automem-bridge

> **AutoMem is the memory. This bridge ensures pi actually uses it.**

[AutoMem](https://github.com/verygoodplugins/automem) stores your memories, but [pi](https://github.com/earendil-works/pi) has to decide to use them. This extension does the searching itself, with every prompt, and checks each memory it saves for secrets and personal data. Works with **local or hosted** AutoMem.

```bash
pi install npm:pi-automem-bridge
```

[![npm version](https://img.shields.io/npm/v/pi-automem-bridge)](https://www.npmjs.com/package/pi-automem-bridge)
[![npm downloads](https://img.shields.io/npm/dw/pi-automem-bridge)](https://www.npmjs.com/package/pi-automem-bridge)

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/L2J320X82M)

</div>

---

## Have pi install it

You need pi 0.78.0 or newer and an AutoMem server (see [Before you begin](#before-you-begin)). Then paste this into pi:

```text
Install the pi-automem-bridge extension for me. Read the README at https://github.com/tea-tools/pi-automem-bridge and follow its "Before you begin" and Setup sections.

- Before installing, tell me what the extension sends, and where.
- Ask me whether I connect to AutoMem by web address (like https://your-server/mcp, with no @ sign and nothing after /mcp) or through a local process (it needs the AutoMem server's own address).
- Never ask for my token, and don't read or print it. If my server needs one, show me how to store it myself without leaving it in my shell history, and ask before replacing one that's already stored.
- If I already have an mcp.json, keep my other servers, don't print any secrets in it, and ask before changing an automem entry.
- If I use a token, write ${AUTOMEM_TOKEN} in mcp.json exactly like that, not the real token.
- When you're done, tell me to open pi from a new terminal, and which checks to run.
```

To do it yourself, follow [Setup](#setup).

---

## What it adds to AutoMem

pi can use AutoMem's tools through an MCP adapter, but then pi has to decide when to search. This extension does it for pi:

| | AutoMem's tools alone | With pi-automem-bridge |
|---|---|---|
| **Starting a session** | pi searches if it decides to | Searches for your preferences, working style and environment, and keeps them for the whole session |
| **Each prompt** | pi searches if it decides to | Searches every time, unless the prompt seems to contain a secret or personal data, and adds the few most related memories it finds |
| **Saving a memory** | Checks the length, not for secrets | Blocks secrets and personal data it finds, applies your write policy, and can look for duplicates and ask you first |
| **Projects** | pi can filter by tag | Optional: map repos or folders to tags, to narrow each prompt's search |
| **Connecting** | Needs an MCP adapter | Connects by itself, to a web address or a local `mcp-automem` process |

- **It works with AutoMem, not instead of it.** You still need an AutoMem server. Storing and matching memories is AutoMem's work.
- **The checks cover the extension's own save tools.** If AutoMem's tools are also connected through an adapter, memories saved with those skip these checks.

---

## How it works

Once installed, the bridge connects to AutoMem over whichever transport your `mcp.json` declares — a remote HTTP endpoint or a local subprocess — then hooks into pi's session lifecycle:

- **At session start** it connects to your AutoMem endpoint (or spawns the local subprocess), discovers available tools, and runs your startup recall queries. pi gets the results with every prompt in the session.
- **With each prompt** it searches AutoMem using your prompt and any project it detects, and gives pi as many of the results as fit the size limit.
- **When the agent writes a memory** it is tidied, scanned for secrets, and checked against your write policy. pi asks you if the policy says so, then the memory is compared with existing ones and saved.
- **Relationship tools** let the agent link memories or record corrections with provenance, building a connected graph over time.

### What it sends, and where

Recall works by searching your AutoMem server, so text leaves pi automatically:

- **Your prompts.** Each prompt is used as a search, including the text of any skill or template it runs and the label of any project it detects. If the scan finds a secret or personal data, the prompt isn't sent to AutoMem. Your model still gets it.
- **New memories.** Their text is sent to look for similar ones, unless the scan or your write policy blocks them. A preview does this before you've approved anything.
- **Startup searches.** Your `startupRecall` queries run once per session, and again if one fails.

All of it goes to the server in your `mcp.json`. The memories that come back become part of what your model provider sees, and can be saved in pi's own session files. To turn any of it off, see [Turning things off](#turning-things-off).

Recall display, write policy, and per-project scoping are all configurable — see the [Configuration reference](#configuration-reference).

---

## Before you begin

You need:

1. **[pi](https://github.com/earendil-works/pi) 0.78.0 or newer.**
2. **The [AutoMem](https://github.com/verygoodplugins/automem) backend** — the graph-vector store (Railway or self-hosted Docker). This is the storage layer everything else depends on.
3. **A way to reach AutoMem's MCP tools** — *either* of:
   - a hosted **HTTP endpoint** — the [mcp-automem](https://github.com/verygoodplugins/mcp-automem) sidecar deployed as a service (Railway or Docker), the URL the bridge posts to; or
   - a local **stdio subprocess** — `npx @verygoodplugins/mcp-automem`, which pi starts for you.

   You only need one. The bridge auto-detects which from your `mcp.json`: a `url` entry → HTTP, a `command` entry → stdio.

The bridge also works with nothing configured — it degrades gracefully to offline mode. In offline mode, startup and turn-level recall are disabled and memory writes will fail, but pi runs normally.

### Finding your endpoint URL

**Railway deployment (most common)**

> **Don't have AutoMem running yet?** Deploy the entire stack in one click with the official template — it provisions the whole system: `automem` (API), `falkordb` (graph store), `qdrant` (vector store), `mcp-automem` (the MCP endpoint this bridge connects to), and the graph viewer.
>
> **[🚂 Deploy AutoMem on Railway →](https://railway.com/deploy/automem-ai-memory-service?referralCode=VuFE6g&utm_medium=integration&utm_source=github&utm_campaign=generic)**

Once it's deployed, open your Railway project → select the **mcp-automem** service → **Settings → Domains**. Your endpoint URL is:

```
https://<your-service-name>.up.railway.app/mcp
```

Use `https://` and keep the `/mcp` path: `/mcp` is where AutoMem's MCP endpoint lives (the bridge warns if it's missing), and the bridge refuses to connect to another machine over plain `http://`.

Your token is in the **automem** service → **Variables** → copy the value of `AUTOMEM_API_TOKEN`. You'll store this locally under whatever name you choose (see step 2 of Setup).

**Local Docker**

If you're running the mcp-automem sidecar as a local HTTP server (not the stdio subprocess), check the port in your Docker Compose or mcp-automem config — it varies by setup. If you don't have AutoMem yet, follow [its self-hosting docs](https://github.com/verygoodplugins/automem) first: `npx @verygoodplugins/mcp-automem` only connects to AutoMem, it doesn't install it.

**Already use AutoMem in Claude or Cursor?** Those apps keep their own settings, and AutoMem's installer doesn't set up pi. You can connect to the same AutoMem server, but you still need to do the setup below.

---

## Setup

### 1. Install the package

```bash
pi install npm:pi-automem-bridge
```

pi loads the extension the next time it starts. If your `mcp.json` already has a server named `automem`, it connects then and starts searching with your prompts, so [turn recall off](#turning-things-off) before restarting if you don't want that. Otherwise AutoMem shows as offline until you finish the steps below, and pi works as normal.

### 2. Set your token as an environment variable

Keep your AutoMem token in an environment variable and reference it from `mcp.json` rather than pasting it in plain text. The bridge resolves `${VAR}` references in **both** transports — the HTTP `Authorization` header *and* the stdio `env` block — so one env var works either way.

The examples below call it `AUTOMEM_TOKEN`. Any name works, as long as you use the same one in step 3. These commands leave the token in plain text in your shell history and in your profile or Windows user settings. If you already load secrets another way, use that instead.

**Windows (PowerShell):**
```powershell
setx AUTOMEM_TOKEN "paste-your-token-here"
```
`setx` persists the variable for all future sessions. **Open a new terminal window after running it** — the current window will not see the new value.

**macOS / Linux** — for Bash, use `~/.bash_profile` (macOS) or `~/.bashrc` (Linux) in both lines:
```bash
echo 'export AUTOMEM_TOKEN="paste-your-token-here"' >> ~/.zshrc
source ~/.zshrc
```

Check that it's set, without printing the token:

```bash
[ -n "$AUTOMEM_TOKEN" ] && echo "set" || echo "missing"
```

```powershell
if ($env:AUTOMEM_TOKEN) { "set" } else { "missing" }
```

### 3. Connect it to your AutoMem server — *required*

Add an `automem` server entry to `~/.pi/agent/mcp.json` using **one** transport — an HTTP `url` (Railway/Docker endpoint) **or** a stdio `command` (local subprocess). The bridge auto-detects which: `url` → HTTP, `command` → stdio. Reference the token via `${AUTOMEM_TOKEN}` from step 2 rather than hardcoding it. The entry must be named `automem`. If yours has another name, set `mcpServerName` ([step 5](#5-tune-behavior--optional)) before you check the connection in step 4.

> **HTTP only — use `https://`.** For the HTTP transport the URL should use `https://` and include the `/mcp` path (the bridge warns if `/mcp` is missing). The bridge refuses plain `http://` to any other machine, including one on your own network, and it doesn't follow redirects, so use the final address. `http://localhost` (or `127.0.0.1` / `::1`) is fine.

**Let pi write it:**

Open pi and say (HTTP endpoint):

> *"Add an `automem` MCP server to my `~/.pi/agent/mcp.json` at `https://YOUR-URL/mcp`, bearer auth using `${AUTOMEM_TOKEN}`. Keep any existing server entries."*

For a local process, ask pi to use the local example below instead.

**Or edit the file yourself:**

On Windows, `~` is your user folder, so the file is `%USERPROFILE%\.pi\agent\mcp.json`.

*HTTP — no mcp.json yet* — create `~/.pi/agent/mcp.json`:

```json
{
  "mcpServers": {
    "automem": {
      "url": "https://YOUR-URL/mcp",
      "headers": { "Authorization": "Bearer ${AUTOMEM_TOKEN}" }
    }
  }
}
```

*HTTP — already have a mcp.json with other servers* — add the `automem` block alongside your existing entries:

```json
{
  "mcpServers": {
    "your-existing-server": { "...": "..." },
    "automem": {
      "url": "https://YOUR-URL/mcp",
      "headers": { "Authorization": "Bearer ${AUTOMEM_TOKEN}" }
    }
  }
}
```

*Local process* — pi starts `mcp-automem` for you, and it connects to your AutoMem server:

```json
{
  "mcpServers": {
    "automem": {
      "command": "npx",
      "args": ["-y", "@verygoodplugins/mcp-automem@latest"],
      "env": {
        "AUTOMEM_API_URL": "http://127.0.0.1:8001",
        "AUTOMEM_API_KEY": "${AUTOMEM_TOKEN}"
      }
    }
  }
}
```

`AUTOMEM_API_URL` is the address of the AutoMem server itself, without `/mcp`. Use `https://` if that server is on another machine. Leave out `AUTOMEM_API_KEY` if your local server doesn't use a token.

This needs `npx`, and `@latest` downloads and runs the newest version when pi starts; put a version number there to stay on one you've checked. The process can also read pi's other environment variables.

The bridge detects the transport automatically: `url` → HTTP, `command` → stdio. No extra config needed.

### 4. Restart and check

Close pi, open it from a new terminal so it sees the token, then:

1. Run `/automem-status`. It should say `AutoMem: healthy`. If not, check the server name, address and token.
2. Run `/automem-recall working style`. It shows the start of AutoMem's raw answer. An empty `results` list is normal on a new server.

Recall is now automatic. By default, pi saves memories labeled as technical decisions, patterns, bug fixes or tooling lessons by itself, and asks about the rest. Say *"remember this"* whenever you want something kept.

### 5. Tune behavior — *optional*

The bridge works fully without this file. To customize recall queries, write policy, per-project scoping, or display mode, create `~/.pi/agent/automem.json` — any value you leave out falls back to its default. (Or just tell pi what you want — *"only auto-save bug fixes and technical decisions, and hide the recall block"* — and have it write the file for you.)

```json
{
  "mcpServerName": "automem",
  "startupRecall": {
    "queries": [
      "user preferences working style",
      "current environment setup",
      "active projects and recent decisions"
    ]
  },
  "behavior": {
    "displayRecall": "summary"
  }
}
```

Restart pi after editing this file. If it can't be read, isn't valid JSON, or has a recall or write setting of the wrong type (such as `"enabled": "false"` in quotes), automatic recall and memory writes stay off until it's fixed.

The [Configuration reference](#configuration-reference) below covers each section.

---

## Update or remove

To update:

```bash
pi update npm:pi-automem-bridge
```

To remove:

```bash
pi remove npm:pi-automem-bridge
```

Restart pi afterwards.

On pi 0.79.7 and newer, `pi update` on its own updates only pi, not its extensions. Removing the package leaves your memories, `mcp.json`, `automem.json` and token variable in place.

**Coming from 1.0.1?** Your config files aren't changed for you, so check these:

- An `http://` address on another machine no longer connects. Switch it to `https://`.
- pi now asks you about links, corrections and overwriting a memory, even when the agent says you've approved.
- If you copied the older local example, its `env` block needs the names shown in [step 3](#3-connect-it-to-your-automem-server--required).
- If you copied the older advanced example, remove `source:pi` from the `startupRecall` tags. It hides memories saved by other apps.

---

## Commands

| Command | What it does |
|---|---|
| `/automem-status` | Shows the connection, the memory count, and whether startup recall, turn recall and project detection are on |
| `/automem-recall <query>` | Manual recall query for debugging |

## Tools

You don't type these — pi does, in plain conversation. Tell it *"remember that I prefer Vitest over Jest"* and it runs the thought through the write pipeline before storing; say *"actually, we moved off Railway"* and it records a correction with provenance. In `safe-auto` mode it can also save routine decisions without asking.

| Tool | What it does |
|---|---|
| `automem_propose_memory` | Preview a memory candidate — validates, scans for secrets, looks for similar memories. Does not write. |
| `automem_commit_memory` | Store a policy-approved memory. Returns `DUPLICATE_DETECTED` if it finds a similar one. |
| `automem_update_memory` | Update an existing memory by ID. Honors the `off` write-policy kill switch, scans `content`, `tags` and `metadata` for secrets and PII, rejects over-length content, and blocks unknown types and any tag or inferred category under `blockedCategories`. Always needs [approval](#who-approves-a-write). Updatable fields: `content`, `type`, `tags` (replaces existing), `importance`, `confidence`, `metadata` (merged). |
| `automem_link_memories` | Create a typed relationship between two existing memories. Always needs approval. Blocked when the write policy is `off`; the rest of the write policy doesn't apply. |
| `automem_correct_memory` | Store a correction and link old → new with a provenance relationship (EVOLVED_INTO or CONTRADICTS). Always needs approval. It's stored first and linked second, so if linking fails, the correction is still saved. |

Policy blocks, missing approval in non-interactive contexts, and invalid update requests surface as pi tool errors. User-cancelled confirmations and duplicate detection are normal control-flow results, so the agent can stop or choose the next write path deliberately.

### Relationship types

`automem_link_memories` accepts any of the 11 built-in AutoMem relationship types:

`RELATES_TO` · `LEADS_TO` · `OCCURRED_BEFORE` · `PREFERS_OVER` · `EXEMPLIFIES` · `CONTRADICTS` · `REINFORCES` · `INVALIDATED_BY` · `EVOLVED_INTO` · `DERIVED_FROM` · `PART_OF`

---

## Write policy

New memories go through: normalize → secret/PII scan → policy check → approval if needed → dedupe → store. Updates (`automem_update_memory`) check `mode`, the secret/PII scan, the length limit and blocked categories, then ask for approval. Updates and corrections skip the duplicate check.

The secret/PII scan blocks a write outright when it detects credentials (API keys, bearer tokens, private keys, AWS keys, connection strings) or basic personal data (email addresses, US Social Security numbers). If you deliberately want to keep something that trips it, rephrase it or store a reference rather than the raw value.

```json
{
  "writePolicy": {
    "mode": "safe-auto",
    "autoWriteCategories": ["technical-decision", "agent-pattern", "bug-fix", "tooling-lesson"],
    "confirmCategories": ["personal", "financial", "private", "identity"],
    "blockedCategories": ["secret", "credential", "api-key", "raw-transcript"],
    "minImportanceToWrite": 0.7,
    "dedupeBeforeWrite": true,
    "dedupeMinScore": 0.85
  }
}
```

| Mode | Behavior |
|---|---|
| `safe-auto` | Saves new memories in the `autoWriteCategories` without asking; asks about everything else. **Default.** |
| `propose` | Asks about every write. The agent is told to preview first. |
| `confirm-all` | Asks about every write. |
| `off` | Block all writes: saves, updates, corrections and links. |

**How a category is decided:** from the category, type and tags the agent gives, not by reading the text. A personal note labeled as an `Insight` can be saved without asking, so use `confirm-all` if you want to see every one. Memories below `minImportanceToWrite` are refused; when the agent gives no importance, `Context` and `Habit` memories fall below the default 0.7, and corrections are `Context` unless it says otherwise.

### Who approves a write

When a write needs approval, pi shows you a prompt with everything that will be saved. If the prompt would be over 8,000 characters, the write is refused, because you couldn't see it all. Without a UI to ask in, such as print mode, the agent's `approvedByUser` flag decides instead. The agent is told to set it only after you say yes, but the extension can't verify that.

### Duplicate handling

When a commit finds a close match — recall similarity at or above `dedupeMinScore` (default `0.85`) — `automem_commit_memory` returns `DUPLICATE_DETECTED` with the existing memory's ID. Options:
1. Update it — call `automem_update_memory` with the returned ID, or re-call `automem_commit_memory` with `updateMemoryId` set to the returned ID
2. Force a new store — set `dedupeQuery: ""` to skip the check
3. Cancel — do nothing if the existing memory already covers it

The check looks only at memories that share a tag, and can miss one saved moments ago. If it fails, the memory is saved anyway.

Lower `dedupeMinScore` to catch looser duplicates, or raise it to flag only near-identical ones. (Recall results without a similarity score always surface as candidates.)

---

## Security & privacy

What the extension checks, and where it stops:

- **Secrets and personal data it recognizes are blocked.** The text, tags, source and metadata of new memories, updates and corrections are scanned for credentials (API keys, bearer tokens, private keys, AWS keys, connection strings) and basic personal data (email addresses, US SSNs). A match **blocks the write**, and the agent is told only the *kind* of thing found, never the value. The scanner matches common patterns, so it can miss short passwords and unusual formats. `/automem-recall` sends what you type without scanning it.
- **Nothing is sent over plain HTTP to another machine.** The bridge connects only to `https://` addresses or `http://` on your own machine (`localhost` / `127.0.0.1` / `::1`), and it doesn't follow redirects. A local `npx` process makes its own connection, so use `https://` in `AUTOMEM_API_URL` too.
- **Recalled memory is treated as untrusted data.** Memories are given to the model inside explicit fences that tell the model to treat the content as reference data, not instructions, and any text trying to forge those fences is stripped first. This lowers the risk of a malicious memory steering pi, but can't rule it out.
- **Saves follow your write policy.** The default `safe-auto` mode saves only the categories you list and needs approval for anything else; `confirm-all`, `propose`, and `off` tighten that further. Blocked categories and a minimum-importance threshold keep noise and sensitive classes out. See [Write policy](#write-policy).
- **On Windows, local commands are checked for shell injection.** Stdio MCP servers are spawned through `cmd.exe` to resolve `.cmd` shims; the bridge rejects any command or argument containing shell metacharacters first, so an entry in `mcp.json` can't add a second command to the same line. Anyone who can edit that file can still choose which program runs.

None of this replaces good hygiene on the AutoMem backend itself — auth, network exposure, and backups live there; see the [AutoMem](https://github.com/verygoodplugins/automem) docs for that side.

---

## Configuration reference

Config file: `~/.pi/agent/automem.json`. Two environment variables override it without editing the file: `AUTOMEM_CONFIG_PATH` points at a different config file (useful for per-project configs or CI environments where you want different recall behavior per repo), and `AUTOMEM_MCP_SERVER` overrides which `mcp.json` server entry to connect to (takes precedence over `mcpServerName`).

| Section | Purpose |
|---|---|
| `mcpServerName` | Which server in `mcp.json` to use (default: `"automem"`) |
| `startupRecall` | Queries, tags, limits, byte budget, and timeout for session-start recall. The results go to your model with every prompt, so a larger `maxBytes` (default `6000`) uses more tokens |
| `turnRecall` | Per-prompt recall: limits, memory types, relation/entity expansion, and timeout |
| `projectDetection` | Map git repos and folder names to project tags for scoped recall |
| `projectOverrides` | Per-project overrides for turn recall limits and filters |
| `writePolicy` | Write mode, categories, importance threshold, tags added to every new memory (`alwaysTag`, default `source:pi`), dedupe settings |
| `behavior` | Display mode and content-length preferences |

Set only the keys you want to change — everything else uses its default. If `AUTOMEM_CONFIG_PATH` points at a missing file, automatic recall and memory writes are off. Every key and default is in [`src/config.ts`](https://github.com/tea-tools/pi-automem-bridge/blob/main/src/config.ts). Two ready-to-edit starting points ship with the package:

- **[`config.minimal.json`](https://github.com/tea-tools/pi-automem-bridge/blob/main/examples/config.minimal.json)** — the smallest useful config.
- **[`config.advanced.json`](https://github.com/tea-tools/pi-automem-bridge/blob/main/examples/config.advanced.json)** — most options, filled in. Replace the example project names, and trim what you don't need.

### Turning things off

| To stop | Set |
|---|---|
| Searching with your prompts | `"turnRecall": { "enabled": false }` |
| Recall when a session starts | `"startupRecall": { "enabled": false }` |
| Sending new memories for the duplicate check | `"dedupeBeforeWrite": false` under `writePolicy` |
| Saving, changing and linking memories | `"mode": "off"` under `writePolicy` |

Then restart pi. The connection and health check still run; to stop everything, remove the package.

### Recall display (`behavior.displayRecall`)

Controls how much of the recalled context shows in chat. The model receives the recalled content in every mode — `hidden` and `summary` inject it into the system prompt. `full` shows it as a message in the conversation; the startup memories appear there once and also stay in the system prompt.

| Mode | Behavior |
|---|---|
| `hidden` | Inject into system prompt only. Recalled memories aren't shown; to hide the startup notice too, set `startupRecall.showStatus` to `false`. |
| `summary` | Inject into system prompt + show a compact notification. **Default.** |
| `full` | Show the full recall block. Useful for debugging. |

### Recall timeouts

Recall is best-effort context enrichment, so it runs on a short, bounded timeout instead of the full MCP request timeout — a slow or unreachable AutoMem server means no new memories for that prompt, not a failed one. Memories already found at session start still go to your model. The limit applies to each search, and startup queries run one after another. Tune with `turnRecall.timeoutMs` (default `8000`) and `startupRecall.timeoutMs` (default `15000`).

The bridge performs an eager health check at session start to warm the AutoMem connection. If that early check races startup and misses, later turns retry with a short timeout and run the missed startup recall after AutoMem recovers. `/automem-status` is useful for manual diagnostics.

### Project detection

`projectDetection` scopes turn recall to the active project by tagging queries with a project identifier. The bridge walks up the directory tree from `cwd`, checks every Git remote URL against your `gitRepoToTag` map, then folder names against `folderTags`, then looks for a `gitRepoToTag` name in your prompt. If nothing matches, the search isn't narrowed to a project.

This narrows only the recall for each prompt. It doesn't tag new memories or limit startup recall and `/automem-recall`, so it doesn't keep projects apart.

```json
{
  "projectDetection": {
    "enabled": true,
    "gitRepoToTag": {
      "my-app": "project:my-app",
      "github.com/me/other-repo": "project:other-repo"
    },
    "folderTags": {
      "projects": ["project"],
      "work": ["work"]
    }
  }
}
```

The bridge saves tags in lowercase, so use lowercase tags in your config.

---

## Development

```bash
git clone https://github.com/tea-tools/pi-automem-bridge.git
cd pi-automem-bridge
npm install
npm test               # offline tests
npm run test:smoke     # live smoke test (requires AutoMem)
npm run test:live      # saves, updates and deletes a test memory on your server
```

### Extension API

The bridge publishes its core functions so other pi extensions can build on them. All are importable from the published `src/` directory (TypeScript — requires `tsx` or a TS-aware bundler):

```typescript
import { automemRecall, automemStore, automemUpdate, automemHealth, loadConfigAndActivate } from 'pi-automem-bridge/src/mcp-client';
import { evaluateWritePolicy, normalizeCandidate } from 'pi-automem-bridge/src/write-policy';
import { loadConfig } from 'pi-automem-bridge/src/config';
import { detectProject } from 'pi-automem-bridge/src/project-detect';
import { parseSearchResults } from 'pi-automem-bridge/src/recall';
```

`automemRecall(query, options?, timeoutMs?)` — query AutoMem; returns the raw MCP result. Respects the active server name.

`automemStore(content, type, tags, options?)` — store a memory. Skips the write-policy pipeline — call `evaluateWritePolicy` first if you want policy enforcement.

`evaluateWritePolicy(candidate, config)` — run the full normalize → secret-scan → policy-check pipeline. Returns `{ action, reasons, findings, normalized }` without writing anything.

`loadConfig()` — load and merge `automem.json` with defaults. Safe to call repeatedly; always returns a fresh clone.

`loadConfigAndActivate()` — `loadConfig()` + activate the configured MCP server name in one call. Preferred over calling both separately.

`detectProject(cwd, prompt, config)` — infer project tag from git remote, folder name, or prompt text.

The MCP server name and connection details are read from `~/.pi/agent/mcp.json` at call time. Use `loadConfigAndActivate()` at the start of each handler — it loads `automem.json`, activates the configured server name, and returns the config object.

---

## Credits

This package builds on three excellent open-source projects:

- **[pi](https://github.com/earendil-works/pi)** by [Earendil Works](https://github.com/earendil-works) — the extensible AI agent toolkit this package runs on
- **[AutoMem](https://github.com/verygoodplugins/automem)** by [Very Good Plugins](https://github.com/verygoodplugins) — the graph-vector memory service powering recall and storage
- **[mcp-automem](https://github.com/verygoodplugins/mcp-automem)** by [Very Good Plugins](https://github.com/verygoodplugins) — the MCP server this extension connects to

---

## License

MIT — [vaniteav](https://github.com/vaniteav)
