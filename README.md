<div align="center">

![pi-automem-bridge](assets/banner.png)

# pi-automem-bridge

> **AutoMem is the memory. This bridge ensures pi actually uses it.**

A [pi](https://github.com/earendil-works/pi) extension that recalls your AutoMem memories automatically, and blocks new ones that contain secrets or personal data. Works with **local or hosted** AutoMem.

```bash
pi install npm:pi-automem-bridge
```

[![npm version](https://img.shields.io/npm/v/pi-automem-bridge)](https://www.npmjs.com/package/pi-automem-bridge)
[![npm downloads](https://img.shields.io/npm/dw/pi-automem-bridge)](https://www.npmjs.com/package/pi-automem-bridge)

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/L2J320X82M)

</div>

---

## Why pi-automem-bridge

Plenty of agents can store a memory. Far fewer look one up when it counts, or check what they're saving. This extension makes pi do both:

- **Automatic recall** — memories are added when a session starts and before each turn.
- **Checks before saving** — new memories are scanned for secrets and personal data, then checked against your write policy and for duplicates.
- **Local or hosted AutoMem** — connect to a web address (Railway or Docker) or to a local `mcp-automem` process. The extension works out which from your `mcp.json`.
- **Per-project recall** — optional: map your repos or folders to tags, and recall sticks to that project's memories.

> The storage and the recall/similarity intelligence are [AutoMem](https://github.com/verygoodplugins/automem)'s. This package is the guardrail-and-automation layer that makes them automatic inside pi.

---

## How it works

Once installed, the bridge connects to AutoMem over whichever transport your `mcp.json` declares — a remote HTTP endpoint or a local subprocess — then hooks into pi's session lifecycle:

- **At session start** it connects to your AutoMem endpoint (or spawns the local subprocess), discovers available tools, runs your startup recall queries, and adds the results to the system prompt.
- **Before each turn** it recalls memories relevant to the current task and the detected project, again injected silently.
- **When the agent writes a memory** it is tidied, scanned for secrets, checked against your write policy and compared with existing memories. Then it is saved, or pi asks you first.
- **Relationship tools** let the agent link memories or record corrections with provenance, building a connected graph over time.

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

Use `https://` and keep the `/mcp` path: `/mcp` is where AutoMem's MCP endpoint lives (the bridge warns if it's missing), and `https://` is effectively mandatory for a remote endpoint since the bridge withholds your token over plaintext `http://`.

Your token is in the **automem** service → **Variables** → copy the value of `AUTOMEM_API_TOKEN`. You'll store this locally under whatever name you choose (see step 2 of Setup).

**Local Docker**

If you're running the mcp-automem sidecar as a local HTTP server (not the stdio subprocess), check the port in your Docker Compose or mcp-automem config — it varies by setup.

**Already use AutoMem in Claude or Cursor?** Those apps keep their own settings, and AutoMem's installer doesn't set up pi. You can connect to the same AutoMem server, but you still need to do the setup below.

---

## Setup

### 1. Install the package

```bash
pi install npm:pi-automem-bridge
```

The extension registers itself with pi immediately. Until you finish the steps below, AutoMem shows as offline and pi works as normal.

### 2. Set your token as an environment variable

Keep your AutoMem token in an environment variable and reference it from `mcp.json` rather than pasting it in plain text. The bridge resolves `${VAR}` references in **both** transports — the HTTP `headers` block *and* the stdio `env` block — so one env var works either way.

The examples below call it `AUTOMEM_TOKEN`. Any name works, as long as you use the same one in step 3.

**Windows (PowerShell):**
```powershell
setx AUTOMEM_TOKEN "paste-your-token-here"
```
`setx` persists the variable for all future sessions. **Open a new terminal window after running it** — the current window will not see the new value.

**macOS / Linux:**
```bash
echo 'export AUTOMEM_TOKEN="paste-your-token-here"' >> ~/.zshrc   # or ~/.bashrc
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

Add an `automem` server entry to `~/.pi/agent/mcp.json` using **one** transport — an HTTP `url` (Railway/Docker endpoint) **or** a stdio `command` (local subprocess). The bridge auto-detects which: `url` → HTTP, `command` → stdio. Reference the token via `${AUTOMEM_TOKEN}` from step 2 rather than hardcoding it. The entry must be named `automem` (the default the extension looks for), or set a different name via `mcpServerName` in step 5.

> **HTTP only — use `https://`.** For the HTTP transport the URL should use `https://` and include the `/mcp` path (the bridge warns if `/mcp` is missing). `https://` matters because the bridge will not send your token over plaintext `http://` to a non-loopback host — it connects without credentials rather than leak them, which then fails auth. Local `http://localhost` (or `127.0.0.1` / `::1`) is fine. The stdio transport passes the token to the subprocess through its `env` block, not over the wire, so none of this applies to it.

**Let pi write it:**

Open pi and say (HTTP endpoint):

> *"Add an `automem` MCP server to my `~/.pi/agent/mcp.json` at `https://YOUR-URL/mcp`, bearer auth using `${AUTOMEM_TOKEN}`. Keep any existing server entries."*

For a local process, ask pi to use the local example below instead.

**Or edit the file yourself:**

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

`AUTOMEM_API_URL` is the address of the AutoMem server itself, without `/mcp`. Leave out `AUTOMEM_API_KEY` if your local server doesn't use a token.

The bridge detects the transport automatically: `url` → HTTP, `command` → stdio. No extra config needed.

### 4. Restart and check

Close pi, open it from a new terminal so it sees the token, then:

1. Run `/automem-status`. It should say `AutoMem: healthy`.
2. Run `/automem-recall working style`. It should return memories, or say none were found.

Recall is now automatic. By default, pi saves routine technical memories by itself and asks about the rest. Say *"remember this"* whenever you want something kept.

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

Every option — with real values you can copy — is in the [Configuration reference](#configuration-reference) below.

---

## Update or remove

```bash
pi update npm:pi-automem-bridge
pi remove npm:pi-automem-bridge
```

`pi update` on its own updates only pi, not its extensions.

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
| `automem_propose_memory` | Preview a memory candidate — validates, scans for secrets, checks for duplicates. Does not write. |
| `automem_commit_memory` | Store a policy-approved memory. Returns `DUPLICATE_DETECTED` if a similar memory exists. |
| `automem_update_memory` | Update an existing memory by ID. Honors the `off` write-policy kill switch, scans `content`, `tags` and `metadata` for secrets and PII, rejects over-length content, and blocks any tag or inferred category under `blockedCategories`. Requires confirmation (or `approvedByUser`) before applying. Updatable fields: `content`, `type`, `tags` (replaces existing), `importance`, `confidence`, `metadata` (merged). |
| `automem_link_memories` | Create a typed relationship between two existing memories. Blocked when the write policy is `off`; the rest of the write policy doesn't apply. |
| `automem_correct_memory` | Store a correction and link old → new with a provenance relationship (EVOLVED_INTO or CONTRADICTS). |

Policy blocks, missing approval in non-interactive contexts, and invalid update requests surface as pi tool errors. User-cancelled confirmations and duplicate detection are normal control-flow results, so the agent can stop or choose the next write path deliberately.

### Relationship types

`automem_link_memories` accepts any of the 11 built-in AutoMem relationship types:

`RELATES_TO` · `LEADS_TO` · `OCCURRED_BEFORE` · `PREFERS_OVER` · `EXEMPLIFIES` · `CONTRADICTS` · `REINFORCES` · `INVALIDATED_BY` · `EVOLVED_INTO` · `DERIVED_FROM` · `PART_OF`

---

## Write policy

New memories go through: normalize → secret/PII scan → policy check → dedupe → confirm/auto → store. Updates (`automem_update_memory`) run a focused subset of the same gate — `mode`, the secret/PII scan, the content-length cap, and blocked categories — while dedupe and the propose/confirm flow apply to new candidates only.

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
| `safe-auto` | Auto-write configured low-risk categories; confirm everything else. **Default.** |
| `propose` | Propose all candidates; require explicit approval to commit. |
| `confirm-all` | Confirm every write individually. |
| `off` | Block all writes: saves, updates, corrections and links. |

**Who approves a write:** when a save or update needs approval, pi shows you a prompt, unless the agent marks it as already approved (`approvedByUser`). The agent is told to do that only after you say yes, but the extension can't verify it. Links and corrections always rely on that flag and never show a prompt.

### Duplicate handling

When a commit finds a close match — recall similarity at or above `dedupeMinScore` (default `0.85`) — `automem_commit_memory` returns `DUPLICATE_DETECTED` with the existing memory's ID. Options:
1. Update it — call `automem_update_memory` with the returned ID, or re-call `automem_commit_memory` with `updateMemoryId` set to the returned ID
2. Force a new store — set `dedupeQuery: ""` to skip the check
3. Cancel — do nothing if the existing memory already covers it

Lower `dedupeMinScore` to catch looser duplicates, or raise it to flag only near-identical ones. (Recall results without a similarity score always surface as candidates.)

---

## Security & privacy

What the extension checks, and where it stops:

- **Secrets and personal data are blocked.** New memories, updates and corrections are scanned for credentials (API keys, bearer tokens, private keys, AWS keys, connection strings) and basic personal data (email addresses, US SSNs). A match **blocks the write**, and the agent is told only the *kind* of thing found, never the value. The scanner matches common patterns, so it can miss unusual formats.
- **Your token isn't sent over plain HTTP to another machine.** The `Authorization` header goes only to `https://` endpoints or a local `http://` loopback host (`localhost` / `127.0.0.1` / `::1`). Point the bridge at a plaintext remote `http://` URL and it connects *without* the token rather than leak it — so use `https://` for anything off your machine.
- **Recalled memory is treated as untrusted data.** Memories are injected into the system prompt inside explicit fences that tell the model to treat the content as reference data, not instructions, and any text trying to forge those fences is stripped first. This lowers the risk of a malicious memory steering pi, but can't rule it out.
- **Saves follow your write policy.** The default `safe-auto` mode saves only the low-risk categories you configure and needs approval for anything else; `confirm-all`, `propose`, and `off` tighten that further. Blocked categories and a minimum-importance threshold keep noise and sensitive classes out. See [Write policy](#write-policy).
- **On Windows, local commands are checked for shell injection.** Stdio MCP servers are spawned through `cmd.exe` to resolve `.cmd` shims; the bridge rejects any command or argument containing shell metacharacters first, so an entry in `mcp.json` can't add a second command to the same line. Anyone who can edit that file can still choose which program runs.

None of this replaces good hygiene on the AutoMem backend itself — auth, network exposure, and backups live there; see the [AutoMem](https://github.com/verygoodplugins/automem) docs for that side.

---

## Configuration reference

Config file: `~/.pi/agent/automem.json`. Two environment variables override it without editing the file: `AUTOMEM_CONFIG_PATH` points at a different config file (useful for per-project configs or CI environments where you want different recall behavior per repo), and `AUTOMEM_MCP_SERVER` overrides which `mcp.json` server entry to connect to (takes precedence over `mcpServerName`).

| Section | Purpose |
|---|---|
| `mcpServerName` | Which server in `mcp.json` to use (default: `"automem"`) |
| `startupRecall` | Queries, tags, limits, byte budget, and timeout for session-start recall |
| `turnRecall` | Per-prompt recall: limits, memory types, relation/entity expansion, and timeout |
| `projectDetection` | Map git repos and folder names to project tags for scoped recall |
| `projectOverrides` | Per-project overrides for turn recall limits and filters |
| `writePolicy` | Write mode, categories, importance threshold, auto-applied tags (`alwaysTag`, default `source:pi`), dedupe settings |
| `behavior` | Display mode and content-length preferences |

Set only the keys you want to change — everything else uses its default. Two ready-to-edit starting points ship with the package:

- **[`config.minimal.json`](https://github.com/tea-tools/pi-automem-bridge/blob/main/examples/config.minimal.json)** — the smallest useful config.
- **[`config.advanced.json`](https://github.com/tea-tools/pi-automem-bridge/blob/main/examples/config.advanced.json)** — most options, filled in. Replace the example project names, and trim what you don't need.

### Recall display (`behavior.displayRecall`)

Controls how much of the recalled context shows in chat. The model receives the recalled content in every mode — `hidden` and `summary` inject it into the system prompt; `full` surfaces it as a visible recall message in the conversation instead.

| Mode | Behavior |
|---|---|
| `hidden` | Inject into system prompt only. Nothing shown in chat. |
| `summary` | Inject into system prompt + show a compact notification. **Default.** |
| `full` | Show the full recall block. Useful for debugging. |

### Recall timeouts

Recall is best-effort context enrichment, so it runs on a short, bounded timeout instead of the full MCP request timeout — a slow or unreachable AutoMem server degrades gracefully to no injection rather than blocking your prompt. Tune with `turnRecall.timeoutMs` (default `8000`) and `startupRecall.timeoutMs` (default `15000`).

The bridge performs an eager health check at session start to warm the AutoMem connection. If that early check races startup and misses, later turns retry with a short timeout and run the missed startup recall after AutoMem recovers. `/automem-status` is useful for manual diagnostics.

### Project detection

`projectDetection` scopes turn recall to the active project by tagging queries with a project identifier. The bridge walks up the directory tree from `cwd`, checks every Git remote URL against your `gitRepoToTag` map, then folder names against `folderTags`, then looks for a `gitRepoToTag` name in your prompt. If nothing matches, recall covers all your memories.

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

Tags stored by the bridge are lowercased; recall filters match on the same lowercased value.

---

## Development

```bash
git clone https://github.com/tea-tools/pi-automem-bridge.git
cd pi-automem-bridge
npm install
npm test               # offline tests
npm run test:smoke     # live smoke test (requires AutoMem)
npm run test:live      # full round-trip write test (requires AutoMem)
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
