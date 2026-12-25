/**
 * review-fixes.ts - Offline regression tests for issues found in the
 * 2026-06-13 whole-codebase review. No network: global fetch is mocked and
 * HOME/USERPROFILE is pointed at a temp dir holding a fake mcp.json so the real
 * mcp-client code path runs end to end.
 *
 * Run with: npx tsx tests/review-fixes.ts
 */

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Test harness: temp home + mocked fetch
// ---------------------------------------------------------------------------

// Point homedir() at a temp dir with a minimal mcp.json BEFORE importing the
// mcp-client (loadMcpServerConfig reads homedir() per call, so env is enough).
const home = mkdtempSync(join(tmpdir(), "automem-review-"));
mkdirSync(join(home, ".pi", "agent"), { recursive: true });
writeFileSync(
  join(home, ".pi", "agent", "mcp.json"),
  JSON.stringify({ mcpServers: { automem: { url: "https://test.local/mcp", headers: {} } } }),
  "utf8",
);
process.env.USERPROFILE = home;
process.env.HOME = home;
delete process.env.AUTOMEM_MCP_SERVER;
delete process.env.AUTOMEM_CONFIG_PATH;

interface CapturedCall { url: string; tool: string; args: any }
const calls: CapturedCall[] = [];

// handler(tool, args) -> the JSON-RPC `result` object to return
type Handler = (tool: string, args: any) => any;
let handler: Handler = () => ({ content: [{ type: "text", text: "Found 0 memories:" }] });
let fetchDelayMs = 0;

const realFetch = globalThis.fetch;
(globalThis as any).fetch = function(url: string, init: any) {
  const body = JSON.parse(init.body);
  const tool = body?.params?.name || body?.method || "";
  const args = body?.params?.arguments || {};
  calls.push({ url: String(url), tool, args });
  const result = handler(tool, args);
  const respond = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  if (fetchDelayMs <= 0) return Promise.resolve(respond());
  // Honor the AbortSignal so a short request timeout cancels the slow response.
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(respond()), fetchDelayMs);
    if (init.signal) {
      init.signal.addEventListener("abort", () => {
        clearTimeout(t);
        reject(new DOMException("The operation was aborted", "AbortError"));
      });
    }
  });
};
function setDelay(ms: number) { fetchDelayMs = ms; }

function reset(h: Handler) { calls.length = 0; handler = h; }

(async () => {
// Imports must come after the fetch + env setup above.
const { automemHealth } = await import("../src/mcp-client");
const { turnRecall } = await import("../src/recall");
const { evaluateWritePolicy } = await import("../src/write-policy");
const { registerRelationshipTools } = await import("../src/tools/relationship-tools");
const { registerMemoryTools } = await import("../src/tools/memory-tools");
const { DEFAULT_CONFIG } = await import("../src/config");
const automemExtension = (await import("../src/index")).default;
const { registerStatusCommand } = await import("../src/commands/status");

// ---------------------------------------------------------------------------
// #1 — mcpCall must surface tool-level isError, not report it as healthy
// ---------------------------------------------------------------------------

{
  reset(() => ({ content: [{ type: "text", text: "database unreachable" }], isError: true }));
  const health = await automemHealth();
  assert.equal(
    health.healthy,
    false,
    "automemHealth reports unhealthy when the MCP tool result has isError:true",
  );
}

// ---------------------------------------------------------------------------
// #2 — turn recall must filter by a normalized (lowercased) project tag so it
//      matches the lowercased tags the write path stores
// ---------------------------------------------------------------------------

{
  reset(() => ({ content: [{ type: "text", text: "Found 0 memories:" }] }));
  await turnRecall(
    "do the thing",
    { projectTag: "project:TheCommonplace", projectLabel: "TheCommonplace" },
    DEFAULT_CONFIG,
  );
  const recallCall = calls.find(c => c.tool === "recall_memory");
  assert.ok(recallCall, "turn recall issued a recall_memory call");
  assert.deepEqual(
    recallCall!.args.tags,
    ["project:thecommonplace"],
    "turn recall filters by the lowercased project tag",
  );
}

// ---------------------------------------------------------------------------
// #3 — automem_correct_memory must store the normalized candidate (alwaysTag,
//      collapsed whitespace), not the raw params
// ---------------------------------------------------------------------------

{
  reset((tool) => {
    if (tool === "store_memory") {
      return { content: [{ type: "text", text: "Memory stored successfully!\n\nMemory ID: 550e8400-e29b-41d4-a716-446655440000" }] };
    }
    return { content: [{ type: "text", text: "Linked." }] };
  });

  const tools: Record<string, any> = {};
  registerRelationshipTools({ registerTool(t: any) { tools[t.name] = t; } } as any);

  await tools["automem_correct_memory"].execute(
    "tid",
    {
      memoryId: "old-id",
      correction: "Corrected   the    thing",
      tags: ["MyTag"],
      importance: 0.9,
      approvedByUser: true,
    },
  );

  const storeCall = calls.find(c => c.tool === "store_memory");
  assert.ok(storeCall, "correct_memory issued a store_memory call");
  assert.equal(
    storeCall!.args.content,
    "Corrected the thing",
    "correct_memory stores normalized (whitespace-collapsed) content",
  );
  assert.ok(
    Array.isArray(storeCall!.args.tags) && storeCall!.args.tags.includes("source:pi"),
    "correct_memory stores the normalized tags including alwaysTag source:pi",
  );
}

// ---------------------------------------------------------------------------
// #4 — secret scan must inspect metadata, not just content + tags
// ---------------------------------------------------------------------------

{
  const decision = evaluateWritePolicy(
    {
      content: "A perfectly innocuous decision about caching.",
      type: "Decision",
      tags: [],
      importance: 0.9,
      metadata: { note: "ghp_abcdefghijklmnopqrstuvwxyz123456" },
    },
    DEFAULT_CONFIG,
  );
  assert.equal(decision.action, "block", "a secret hidden in metadata is blocked by write policy");
  assert.ok(
    decision.findings.some(f => f.kind === "github-token"),
    "the metadata secret is reported as a github-token finding",
  );
}

// ---------------------------------------------------------------------------
// #5 — truncated must reflect whether memories were dropped from the budget,
//      not byteLength >= maxBytes (which formatMemoriesForContext never reaches)
// ---------------------------------------------------------------------------

{
  const { startupRecall } = await import("../src/recall");
  const fourMemories =
    "Found 4 memories:\n\n" +
    "1. First memory with a reasonably long body to consume budget [a] score=0.9\nID: id-1\n\n" +
    "2. Second memory with a reasonably long body to consume budget [b] score=0.8\nID: id-2\n\n" +
    "3. Third memory with a reasonably long body to consume budget [c] score=0.7\nID: id-3\n\n" +
    "4. Fourth memory with a reasonably long body to consume budget [d] score=0.6\nID: id-4\n";

  reset(() => ({ content: [{ type: "text", text: fourMemories }] }));
  const small = { ...DEFAULT_CONFIG, startupRecall: { ...DEFAULT_CONFIG.startupRecall, maxBytes: 120 } };
  const truncatedResult = await startupRecall(small);
  assert.equal(truncatedResult.truncated, true, "truncated is true when memories are dropped from the byte budget");

  reset(() => ({ content: [{ type: "text", text: fourMemories }] }));
  const big = { ...DEFAULT_CONFIG, startupRecall: { ...DEFAULT_CONFIG.startupRecall, maxBytes: 100000 } };
  const fullResult = await startupRecall(big);
  assert.equal(fullResult.truncated, false, "truncated is false when every memory fits");
}

// ---------------------------------------------------------------------------
// #7 — git detection must examine all remotes, not just the first one
// ---------------------------------------------------------------------------

{
  const { detectProject } = await import("../src/project-detect");
  const repo = mkdtempSync(join(tmpdir(), "automem-git2-"));
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git", "config"), [
    "[remote \"origin\"]",
    "  url = https://github.com/someone/a-fork.git",
    "[remote \"upstream\"]",
    "  url = https://github.com/org/target-repo.git",
  ].join("\n"), "utf8");

  const cfg = {
    ...DEFAULT_CONFIG,
    projectDetection: {
      ...DEFAULT_CONFIG.projectDetection,
      gitRepoToTag: { "target-repo": "project:target" },
    },
  };
  const detected = detectProject(repo, "", cfg);
  assert.equal(detected.projectTag, "project:target", "git detection matches a non-first remote's url");
}

// ---------------------------------------------------------------------------
// #8 — config merge must not let a __proto__ key rebind the config's prototype
// ---------------------------------------------------------------------------

{
  const { loadConfig } = await import("../src/config");
  const dir = mkdtempSync(join(tmpdir(), "automem-proto-"));
  const configPath = join(dir, "automem.json");
  writeFileSync(configPath, '{"__proto__":{"polluted":true}}', "utf8");

  const old = process.env.AUTOMEM_CONFIG_PATH;
  process.env.AUTOMEM_CONFIG_PATH = configPath;
  const cfg = loadConfig();
  if (old === undefined) delete process.env.AUTOMEM_CONFIG_PATH;
  else process.env.AUTOMEM_CONFIG_PATH = old;

  assert.equal(
    Object.getPrototypeOf(cfg),
    Object.prototype,
    "a __proto__ key in config does not rebind the merged object's prototype",
  );
}

// ---------------------------------------------------------------------------
// #9 — turn recall must abort on its own short timeout and return empty,
//      rather than blocking the prompt for the full default MCP timeout
// ---------------------------------------------------------------------------

{
  const twoMemories =
    "Found 2 memories:\n\n" +
    "1. some memory [a] score=0.9\nID: id-x\n\n" +
    "2. another memory [b] score=0.8\nID: id-y\n";
  reset(() => ({ content: [{ type: "text", text: twoMemories }] }));
  setDelay(500);

  const cfg = { ...DEFAULT_CONFIG, turnRecall: { ...DEFAULT_CONFIG.turnRecall, timeoutMs: 50 } };
  const start = Date.now();
  const r = await turnRecall("hello there", { projectTag: null, projectLabel: null }, cfg);
  const elapsed = Date.now() - start;

  assert.equal(r.count, 0, "turn recall returns empty when recall exceeds turnRecall.timeoutMs");
  assert.ok(elapsed < 400, "turn recall returned well before the 500ms response would have resolved");
  setDelay(0);
}

// ---------------------------------------------------------------------------
// Codex round 2 — fixes to the fixes
// ---------------------------------------------------------------------------

// C1 [HIGH] — mcp.json edits must be picked up despite per-server caching
{
  reset(() => ({ content: [{ type: "text", text: '{"memory_count":1}' }] }));
  await automemHealth(); // primes the cache against the original url

  const mcpPath = join(home, ".pi", "agent", "mcp.json");
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { automem: { url: "https://changed.local/mcp", headers: {} } } }), "utf8");
  const future = new Date(Date.now() + 10000);
  utimesSync(mcpPath, future, future); // ensure a distinct mtime

  calls.length = 0;
  await automemHealth();
  assert.equal(
    calls[calls.length - 1].url,
    "https://changed.local/mcp",
    "an in-place mcp.json edit is picked up despite caching",
  );
  // restore for any later url-agnostic tests
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { automem: { url: "https://test.local/mcp", headers: {} } } }), "utf8");
  const later = new Date(Date.now() + 20000);
  utimesSync(mcpPath, later, later);
}

// C2 [HIGH] — a single memory larger than maxBytes is truncated to fit, and flagged
{
  const { startupRecall } = await import("../src/recall");
  const huge = "x".repeat(600);
  const oneHuge = "Found 1 memories:\n\n1. " + huge + " [t] score=0.9\nID: id-h\n";
  reset(() => ({ content: [{ type: "text", text: oneHuge }] }));
  const cfg = { ...DEFAULT_CONFIG, startupRecall: { ...DEFAULT_CONFIG.startupRecall, maxBytes: 100 } };
  const r = await startupRecall(cfg);
  assert.equal(r.truncated, true, "a single oversized memory marks the result truncated");
  assert.ok(Buffer.byteLength(r.text, "utf8") <= 100, "an oversized memory is truncated to the byte budget");
}

// C3 [MED] — startup recall honors startupRecall.timeoutMs
{
  const { startupRecall } = await import("../src/recall");
  reset(() => ({ content: [{ type: "text", text: "Found 1 memories:\n\n1. m [t] score=0.9\nID: id-s\n" }] }));
  setDelay(500);
  const cfg = { ...DEFAULT_CONFIG, startupRecall: { ...DEFAULT_CONFIG.startupRecall, timeoutMs: 50 } };
  const start = Date.now();
  const r = await startupRecall(cfg);
  const elapsed = Date.now() - start;
  assert.equal(r.count, 0, "startup recall returns empty when it exceeds startupRecall.timeoutMs");
  assert.ok(elapsed < 400, "startup recall aborted on its short timeout");
  setDelay(0);
}

// C4 [MED] — automemStore preserves an explicit zero confidence/importance
{
  const { automemStore } = await import("../src/mcp-client");
  reset(() => ({ content: [{ type: "text", text: "Stored." }] }));
  await automemStore("content", "Decision", ["t"], { confidence: 0, importance: 0 });
  const storeCall = calls.find(c => c.tool === "store_memory");
  assert.ok(storeCall, "automemStore issued a store_memory call");
  assert.equal(storeCall!.args.confidence, 0, "explicit zero confidence is preserved, not defaulted");
  assert.equal(storeCall!.args.importance, 0, "explicit zero importance is preserved, not defaulted");
}

// C5 [MED] — tool discovery is re-run when mcp.json changes on disk
{
  const { discoverTools } = await import("../src/mcp-client");
  const mcpPath = join(home, ".pi", "agent", "mcp.json");

  reset((tool) => tool === "tools/list"
    ? { tools: [{ name: "recall_memory" }, { name: "store_memory" }] }
    : { content: [{ type: "text", text: "ok" }] });

  await discoverTools(); // first discovery
  const firstListCalls = calls.filter(c => c.tool === "tools/list").length;

  // repoint the same server name to a different backend
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { automem: { url: "https://repointed.local/mcp", headers: {} } } }), "utf8");
  const future = new Date(Date.now() + 30000);
  utimesSync(mcpPath, future, future);

  await discoverTools(); // should re-discover, not serve the stale cache
  const secondListCalls = calls.filter(c => c.tool === "tools/list").length;

  assert.ok(
    secondListCalls > firstListCalls,
    "discoverTools re-runs after mcp.json changes on disk (stale tool map invalidated)",
  );
}

// C6 [LOW] — a same-mtime rewrite that changes the file size is still detected
{
  const mcpPath = join(home, ".pi", "agent", "mcp.json");
  reset(() => ({ content: [{ type: "text", text: '{"memory_count":1}' }] }));

  const fixed = new Date(Date.now() + 50000);
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { automem: { url: "https://a.local/mcp", headers: {} } } }), "utf8");
  utimesSync(mcpPath, fixed, fixed);
  calls.length = 0;
  await automemHealth(); // primes cache against a.local at mtime `fixed`
  assert.equal(calls[calls.length - 1].url, "https://a.local/mcp", "primed against a.local");

  // rewrite with a longer url but force the SAME mtime tick
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { automem: { url: "https://a-much-longer-host.local/mcp/endpoint", headers: {} } } }), "utf8");
  utimesSync(mcpPath, fixed, fixed);
  calls.length = 0;
  await automemHealth();
  assert.equal(
    calls[calls.length - 1].url,
    "https://a-much-longer-host.local/mcp/endpoint",
    "a same-mtime rewrite is still detected via file size",
  );
}

// C7 [HIGH] — startup MCP failure must not permanently disable per-turn recall.
// pi can lazy-load MCP servers, so an early health miss may recover after the
// first turn. The extension should retry from before_agent_start instead of
// freezing autoMemHealthy=false for the entire session.
{
  let healthCalls = 0;
  reset((tool) => {
    if (tool === "tools/list") {
      return { tools: [{ name: "check_database_health" }, { name: "recall_memory" }] };
    }
    if (tool === "check_database_health") {
      healthCalls++;
      if (healthCalls === 1) {
        return { content: [{ type: "text", text: "lazy MCP not ready" }], isError: true };
      }
      return { content: [{ type: "text", text: "{\"memory_count\":7}" }] };
    }
    if (tool === "recall_memory") {
      return {
        content: [{
          type: "text",
          text: "Found 1 memories:\n\n1. [Preference] Lazy MCP recovered memory [source:pi] score=0.9\nID: id-lazy\n",
        }],
      };
    }
    return { content: [{ type: "text", text: "ok" }] };
  });

  const handlers: Record<string, any[]> = {};
  automemExtension({
    on(name: string, handler: any) {
      handlers[name] = handlers[name] || [];
      handlers[name].push(handler);
    },
    registerCommand() {},
    registerTool() {},
  } as any);

  const notifications: Array<{ message: string; level: string }> = [];
  const ctx = {
    cwd: home,
    ui: {
      notify(message: string, level: string) { notifications.push({ message, level }); },
      theme: { fg(_name: string, text: string) { return text; } },
      setStatus() {},
    },
  };

  for (const h of handlers.session_start || []) await h({}, ctx);
  assert.equal(healthCalls, 1, "session_start attempted one health check");

  let result: any;
  for (const h of handlers.before_agent_start || []) {
    result = await h({ prompt: "what should I remember?", systemPrompt: "BASE" }, ctx);
  }

  assert.ok(healthCalls >= 2, "before_agent_start retries health after startup miss");
  assert.ok(
    result?.systemPrompt?.includes("Lazy MCP recovered memory"),
    "turn recall recovers after lazy MCP becomes reachable",
  );
  assert.ok(
    notifications.some(n => n.message.includes("AutoMem: recovered")),
    "recovery is surfaced to the user instead of staying silent",
  );
}

// C8 [HIGH] — a failed startup recall should be retried after lazy MCP recovery,
// not treated as a successful "zero memories" recall forever.
{
  const retryConfigPath = join(home, ".pi", "agent", "automem-startup-retry.json");
  writeFileSync(
    retryConfigPath,
    JSON.stringify({ turnRecall: { enabled: false }, startupRecall: { showStatus: false } }),
    "utf8",
  );
  const oldConfigPath = process.env.AUTOMEM_CONFIG_PATH;
  process.env.AUTOMEM_CONFIG_PATH = retryConfigPath;

  let recallCalls = 0;
  reset((tool) => {
    if (tool === "tools/list") {
      return { tools: [{ name: "check_database_health" }, { name: "recall_memory" }] };
    }
    if (tool === "check_database_health") {
      return { content: [{ type: "text", text: "{\"memory_count\":7}" }] };
    }
    if (tool === "recall_memory") {
      recallCalls++;
      if (recallCalls === 1) {
        return { content: [{ type: "text", text: "lazy recall not ready" }], isError: true };
      }
      return {
        content: [{
          type: "text",
          text: "Found 1 memories:\n\n1. [Preference] Retried startup recall memory [source:pi] score=0.9\nID: id-startup-retry\n",
        }],
      };
    }
    return { content: [{ type: "text", text: "ok" }] };
  });

  const handlers: Record<string, any[]> = {};
  automemExtension({
    on(name: string, handler: any) {
      handlers[name] = handlers[name] || [];
      handlers[name].push(handler);
    },
    registerCommand() {},
    registerTool() {},
  } as any);

  const ctx = {
    cwd: home,
    ui: {
      notify() {},
      theme: { fg(_name: string, text: string) { return text; } },
      setStatus() {},
    },
  };

  for (const h of handlers.session_start || []) await h({}, ctx);
  assert.equal(recallCalls, 1, "session_start attempted startup recall once");

  let result: any;
  for (const h of handlers.before_agent_start || []) {
    result = await h({ prompt: "continue", systemPrompt: "BASE" }, ctx);
  }
  if (oldConfigPath === undefined) delete process.env.AUTOMEM_CONFIG_PATH;
  else process.env.AUTOMEM_CONFIG_PATH = oldConfigPath;

  assert.ok(recallCalls >= 2, "before_agent_start retries failed startup recall");
  assert.ok(
    result?.systemPrompt?.includes("Retried startup recall memory"),
    "retried startup recall is injected after lazy MCP recovery",
  );
}

// C9 [MED] — /automem-status surfaces health and config; does NOT warn about
// MCP lifecycle (the bridge's HTTP calls are unaffected by pi's MCP adapter
// lifecycle setting, so surfacing it as a warning was misleading and removed).
{
  const mcpPath = join(home, ".pi", "agent", "mcp.json");
  writeFileSync(
    mcpPath,
    JSON.stringify({ mcpServers: { automem: { url: "https://status.local/mcp", headers: {}, lifecycle: "lazy" } } }),
    "utf8",
  );

  reset((tool) => {
    if (tool === "tools/list") return { tools: [{ name: "check_database_health" }] };
    if (tool === "check_database_health") return { content: [{ type: "text", text: "{\"memory_count\":42}" }] };
    return { content: [{ type: "text", text: "ok" }] };
  });

  const notifications: Array<{ message: string; level: string }> = [];
  const ctx = {
    cwd: home,
    ui: {
      notify(message: string, level: string) { notifications.push({ message, level }); },
      theme: { fg(_name: string, text: string) { return text; } },
      setStatus() {},
    },
  };

  const commands: Record<string, any> = {};
  registerStatusCommand({ registerCommand(name: string, opts: any) { commands[name] = opts; } });
  await commands["automem-status"].handler("", ctx);

  assert.ok(
    // "info", not "success". The SDK's notify accepts error | info | warning only; this
    // assertion previously encoded the same invalid variant the code passed, so the suite
    // was green while the healthy path called the API wrong. A string-literal assertion
    // can only prove what the code passes, never that the value is legal — which is why
    // the type-check step added for TEA-418 is what surfaced it.
    notifications.some(n => n.level === "info" && n.message.includes("42 memories")),
    "/automem-status reports healthy with memory count",
  );
  assert.ok(
    notifications.some(n => n.message.includes("startup=") && n.message.includes("turn=")),
    "/automem-status reports config summary",
  );
  assert.ok(
    !notifications.some(n => n.message.includes("lifecycle")),
    "/automem-status does not warn about MCP lifecycle (irrelevant to bridge's HTTP calls)",
  );
}

// ---------------------------------------------------------------------------
// C10 — dedupe DUPLICATE_DETECTED honors the similarity floor (dedupeMinScore).
//       A low-score recall hit must NOT block a brand-new memory; a high-score
//       hit still must. Scoreless hits keep the prior warn-on-any behavior.
// ---------------------------------------------------------------------------

{
  const commitTools: Record<string, any> = {};
  registerMemoryTools({ registerTool(t: any) { commitTools[t.name] = t; } } as any);

  const dupId = "22222222-2222-2222-2222-222222222222";
  const newId = "33333333-3333-3333-3333-333333333333";
  const commitParams = {
    content: "A genuinely new decision about cache eviction.",
    type: "Decision",
    importance: 0.9,
    approvedByUser: true,
  };

  // Low score (0.50 < 0.85 floor): the loosely-related hit is ignored, store proceeds.
  reset((tool) => {
    if (tool === "recall_memory") {
      return { content: [{ type: "text", text: "Found 1 memories:\n\n1. Something only loosely related [x] score=0.50\nID: " + dupId }] };
    }
    return { content: [{ type: "text", text: "Memory stored successfully!\n\nMemory ID: " + newId }] };
  });
  const lowScore = await commitTools["automem_commit_memory"].execute("tid", commitParams);
  assert.ok(
    !lowScore.details?.duplicateDetected && calls.some(c => c.tool === "store_memory"),
    "below-floor recall hit does not block the write (no DUPLICATE_DETECTED, store happens)",
  );

  // High score (0.95 >= 0.85 floor): real near-duplicate still blocks with DUPLICATE_DETECTED.
  reset((tool) => {
    if (tool === "recall_memory") {
      return { content: [{ type: "text", text: "Found 1 memories:\n\n1. Nearly the same decision [x] score=0.95\nID: " + dupId }] };
    }
    return { content: [{ type: "text", text: "Memory stored successfully!\n\nMemory ID: " + newId }] };
  });
  const highScore = await commitTools["automem_commit_memory"].execute("tid", commitParams);
  assert.equal(
    highScore.details?.existingMemoryId,
    dupId,
    "above-floor recall hit still reports DUPLICATE_DETECTED",
  );
  assert.ok(
    !calls.some(c => c.tool === "store_memory"),
    "DUPLICATE_DETECTED short-circuits before any store_memory call",
  );

  // The propose path consumes the same filtered matches: below-floor hits must
  // not surface as a duplicate warning; above-floor hits must.
  reset(() => ({ content: [{ type: "text", text: "Found 1 memories:\n\n1. Loosely related [x] score=0.50\nID: " + dupId }] }));
  const proposeLow = await commitTools["automem_propose_memory"].execute("tid", commitParams);
  assert.equal(
    proposeLow.details?.similarMatches?.length,
    0,
    "propose path drops below-floor matches (no duplicate warning)",
  );

  reset(() => ({ content: [{ type: "text", text: "Found 1 memories:\n\n1. Nearly identical [x] score=0.95\nID: " + dupId }] }));
  const proposeHigh = await commitTools["automem_propose_memory"].execute("tid", commitParams);
  assert.equal(
    proposeHigh.details?.similarMatches?.[0]?.id,
    dupId,
    "propose path keeps above-floor matches as duplicate candidates",
  );
}

// ---------------------------------------------------------------------------
// D1 — mode "off" blocks linking; D2 — tags on an update are scanned for secrets.
// ---------------------------------------------------------------------------
{
  const tools: Record<string, any> = {};
  const api = { registerTool(t: any) { tools[t.name] = t; } } as any;
  registerRelationshipTools(api);
  registerMemoryTools(api);

  const configPath = join(mkdtempSync(join(tmpdir(), "automem-off-")), "automem.json");
  writeFileSync(configPath, JSON.stringify({ writePolicy: { mode: "off" } }), "utf8");
  reset(() => ({ content: [{ type: "text", text: "ok" }] }));
  process.env.AUTOMEM_CONFIG_PATH = configPath;
  try {
    await assert.rejects(
      () => tools["automem_link_memories"].execute("tid", { memoryId1: "a", memoryId2: "b", relationship: "RELATES_TO", approvedByUser: true }),
      /mode is off/,
      "link_memories is blocked when write policy mode is off",
    );
  } finally {
    delete process.env.AUTOMEM_CONFIG_PATH;
  }
  assert.ok(!calls.some(c => c.tool === "associate_memories"), "mode off: no link reaches AutoMem");

  await assert.rejects(
    () => tools["automem_update_memory"].execute("tid", { memoryId: "a", tags: ["ghp_" + "a".repeat(30)], approvedByUser: true }),
    /Secret\/credential detected/,
    "update_memory scans tags for secrets",
  );
  assert.ok(!calls.some(c => c.tool === "update_memory"), "secret tag: no update reaches AutoMem");
}

// ---------------------------------------------------------------------------
// P-series — peer review of 1.0.2. Each check runs on its own, so one failure
// does not hide the rest.
// ---------------------------------------------------------------------------
async function check(name: string, fn: () => unknown) {
  try {
    await fn();
    console.log("- " + name);
  } catch (err) {
    console.error("FAILED " + name + "\n", err);
    process.exitCode = 1;
  }
}

const mcpJson = join(home, ".pi", "agent", "mcp.json");
let mcpEdits = 100;
function pointMcpAt(url: string) {
  writeFileSync(mcpJson, JSON.stringify({ mcpServers: { automem: { url, headers: {} } } }), "utf8");
  const mtime = new Date(Date.now() + ++mcpEdits * 1000);
  utimesSync(mcpJson, mtime, mtime);
}

await check("P14 plain HTTP to another machine is refused before anything is sent", async () => {
  const { automemRecall } = await import("../src/mcp-client");
  reset(() => ({ content: [{ type: "text", text: "Found 0 memories:" }] }));
  for (const url of ["http://remote.example/mcp", "http://localhost.remote.example/mcp"]) {
    pointMcpAt(url);
    await assert.rejects(() => automemRecall("my prompt"), /https:\/\//, url);
  }
  assert.equal(calls.length, 0, "no request leaves the machine");
  for (const url of ["http://localhost:1/mcp", "http://127.0.0.1:1/mcp", "http://[::1]:1/mcp"]) {
    pointMcpAt(url);
    await automemRecall("my prompt");
    assert.equal(calls[calls.length - 1].url, url, "loopback HTTP still works");
  }
});

// A server that only knows automem_-prefixed tool names.
function prefixedOnly(tool: string) {
  if (tool === "tools/list") return { tools: [{ name: "automem_check_database_health" }] };
  if (tool.startsWith("automem_")) return { content: [{ type: "text", text: '{"memory_count":3}' }] };
  return { content: [{ type: "text", text: "unknown tool " + tool }], isError: true };
}

await check("P13 prefixed tool names are found again after an mcp.json edit", async () => {
  reset(prefixedOnly);
  pointMcpAt("https://prefixed.local/mcp");
  assert.equal((await automemHealth()).healthy, true, "first call after an edit");
  pointMcpAt("https://prefixed-again.local/mcp");
  assert.equal((await automemHealth()).healthy, true, "first call after a second edit");
});

await check("P13 prefixed tool names are found once an offline server comes back", async () => {
  const { discoverTools } = await import("../src/mcp-client");
  pointMcpAt("https://prefixed-offline.local/mcp");
  reset(() => { throw new Error("offline"); });
  await discoverTools();
  assert.equal((await automemHealth()).healthy, false);
  reset(prefixedOnly);
  assert.equal((await automemHealth()).healthy, true, "recovery discovers the names");
  assert.equal(calls.filter(c => c.tool === "tools/list").length, 1);
  await automemHealth();
  assert.equal(calls.filter(c => c.tool === "tools/list").length, 1, "discovery is cached");
});

await check("P13 discovery stays inside the caller's timeout", async () => {
  pointMcpAt("https://slow.local/mcp");
  reset(prefixedOnly);
  setDelay(300);
  const start = Date.now();
  const r = await turnRecall("hello", { projectTag: null, projectLabel: null },
    { ...DEFAULT_CONFIG, turnRecall: { ...DEFAULT_CONFIG.turnRecall, timeoutMs: 50 } });
  setDelay(0);
  assert.equal(r.count, 0);
  assert.ok(Date.now() - start < 200, "discovery plus recall share one timeout");
});


const memTools: Record<string, any> = {};
registerMemoryTools({ registerTool(t: any) { memTools[t.name] = t; } } as any);
registerRelationshipTools({ registerTool(t: any) { memTools[t.name] = t; } } as any);
const run = (name: string, params: any, ctx?: any) => memTools[name].execute("tid", params, undefined, undefined, ctx);
const writes = () => calls.filter(c => ["store_memory", "update_memory", "associate_memories"].includes(c.tool));
const emptyServer: Handler = (tool) => tool === "tools/list"
  ? { tools: [{ name: "recall_memory" }] }
  : { content: [{ type: "text", text: tool === "recall_memory" ? "Found 0 memories:" : "Memory stored: 44444444-4444-4444-4444-444444444444" }] };
const goodDecision = { content: "Cache entries expire after one hour.", type: "Decision", tags: ["decision"], importance: 0.9 };

const fakeGithub = "ghp_" + "a".repeat(30);
const fakeAws = "AKIA" + "Q7".repeat(8);
const fakeOpaque = "zq9".repeat(10);
const fakeEmail = ["someone", "example.com"].join("@");

async function withConfig(text: string, fn: () => void | Promise<void>) {
  const path = join(mkdtempSync(join(tmpdir(), "automem-cfg-")), "automem.json");
  writeFileSync(path, text, "utf8");
  process.env.AUTOMEM_CONFIG_PATH = path;
  try { await fn(); } finally { delete process.env.AUTOMEM_CONFIG_PATH; }
}

// Every tool that writes, given the same bad field. None may reach AutoMem.
async function assertBlockedEverywhere(fields: any, secret: string) {
  for (const [name, params] of [
    ["automem_commit_memory", { ...goodDecision, ...fields, approvedByUser: true }],
    ["automem_correct_memory", { ...goodDecision, memoryId: "old", correction: goodDecision.content, ...fields, approvedByUser: true }],
    ["automem_update_memory", { memoryId: "old", ...fields, approvedByUser: true }],
  ] as Array<[string, any]>) {
    reset(emptyServer);
    await assert.rejects(() => run(name, params), (err: Error) => !err.message.includes(secret), name + " blocks and does not echo");
    assert.equal(calls.length, 0, name + " sends nothing");
  }
  reset(emptyServer);
  const proposal = await run("automem_propose_memory", { ...goodDecision, ...fields });
  assert.equal(proposal.details.action, "block", "propose blocks");
  assert.equal(calls.length, 0, "propose sends nothing");
  assert.ok(!JSON.stringify(proposal).toLowerCase().includes(secret.toLowerCase()), "propose does not echo the value");
}

await check("P1 a blocked proposal sends nothing and does not repeat the secret", async () => {
  await assertBlockedEverywhere({ content: "Token " + fakeGithub, correction: "Token " + fakeGithub }, fakeGithub);
  reset(emptyServer);
  const proposal = await run("automem_propose_memory", { ...goodDecision, content: "Token " + fakeGithub });
  assert.ok(proposal.content[0].text.includes("github-token"), "the kind is named");
  reset(emptyServer);
  const low = await run("automem_propose_memory", { ...goodDecision, importance: 0.1 });
  assert.equal(calls.length, 0, "any blocked proposal skips recall");
  assert.ok(low.content[0].text.includes(goodDecision.content), "a harmless blocked candidate is still shown");
});

await check("P5 source is scanned, from the agent and from the config", async () => {
  for (const source of [fakeGithub, fakeEmail]) {
    reset(emptyServer);
    await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, source, approvedByUser: true }), /Blocked/);
    assert.equal(calls.length, 0);
  }
  await withConfig(JSON.stringify({ writePolicy: { defaultSource: fakeEmail } }), async () => {
    reset(emptyServer);
    await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, approvedByUser: true }), /Blocked/);
    assert.equal(calls.length, 0);
  });
});

await check("P6 an uppercase key in a tag is found by every tool", async () => {
  await assertBlockedEverywhere({ tags: [fakeAws] }, fakeAws);
  await withConfig(JSON.stringify({ writePolicy: { alwaysTag: [fakeAws] } }), async () => {
    reset(emptyServer);
    await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, approvedByUser: true }), /Blocked/);
  });
});

await check("P7 credentials inside metadata are found whatever their shape", async () => {
  for (const [metadata, secret] of [
    [{ password: fakeOpaque }, fakeOpaque],
    [{ db: [{ api_key: [fakeOpaque] }] }, fakeOpaque],
    [{ log: "first line\n" + fakeGithub }, fakeGithub],
    [{ [fakeGithub]: true }, fakeGithub],
  ] as Array<[any, string]>) {
    reset(emptyServer);
    await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, metadata, approvedByUser: true }), /Blocked/, JSON.stringify(Object.keys(metadata)));
    await assert.rejects(() => run("automem_update_memory", { memoryId: "old", metadata, approvedByUser: true }), /Secret/);
    const proposal = await run("automem_propose_memory", { ...goodDecision, metadata });
    assert.ok(!JSON.stringify(proposal).includes(secret));
    assert.equal(calls.length, 0);
  }
  reset(emptyServer);
  await assert.rejects(() => run("automem_commit_memory", {
    ...goodDecision, content: JSON.stringify({ password: fakeOpaque }), approvedByUser: true,
  }), /Blocked/, "JSON pasted into content");
  const circular: any = {};
  circular.self = circular;
  await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, metadata: circular, approvedByUser: true }));
  assert.equal(calls.length, 0, "metadata that cannot be inspected is not sent");
});

await check("P18 separate harmless tags are not read as one credential", async () => {
  const tags = ["bearer", "authentication"];
  reset(emptyServer);
  await run("automem_update_memory", { memoryId: "old", tags, approvedByUser: true });
  await run("automem_commit_memory", { ...goodDecision, tags, approvedByUser: true });
  assert.equal(writes().length, 2);
});

await check("P11 an update with an unknown type is refused before it is sent", async () => {
  for (const type of ["Note", fakeEmail, ""]) {
    reset(emptyServer);
    await assert.rejects(
      () => run("automem_update_memory", { memoryId: "old", type, approvedByUser: true }),
      (err: Error) => /Invalid memory type/.test(err.message) && !err.message.includes(fakeEmail),
    );
    assert.equal(calls.length, 0);
  }
  await assertBlockedEverywhere({ type: fakeEmail }, fakeEmail);
  reset(emptyServer);
  await run("automem_update_memory", { memoryId: "old", type: "Insight", approvedByUser: true });
  assert.equal(writes().length, 1);
});

await check("P8 a prompt or dedupeQuery with a secret is not used for recall", async () => {
  reset(emptyServer);
  const r = await turnRecall("Why does " + fakeGithub + " fail?", { projectTag: null, projectLabel: null }, DEFAULT_CONFIG);
  assert.deepEqual([r.count, r.text, calls.length], [0, "", 0]);
  await turnRecall("Why does it fail?", { projectTag: null, projectLabel: null }, DEFAULT_CONFIG);
  assert.equal(calls.filter(c => c.tool === "recall_memory").length, 1, "a clean prompt still recalls");
  reset(emptyServer);
  await run("automem_commit_memory", { ...goodDecision, dedupeQuery: fakeGithub, approvedByUser: true });
  assert.deepEqual(calls.map(c => c.tool), ["store_memory"]);
  assert.ok(!JSON.stringify(calls).includes(fakeGithub));
});


// A pi session with a UI that answers every prompt the same way.
function uiThatSays(answer: boolean) {
  const prompts: string[] = [];
  return { prompts, ctx: { hasUI: true, ui: { confirm: async (title: string, message: string) => { prompts.push(title + "\n" + message); return answer; } } } };
}

const link = { memoryId1: "first-id", memoryId2: "second-id", relationship: "RELATES_TO" };
const needsApproval: Array<[string, any]> = [
  ["automem_commit_memory", { ...goodDecision, category: "private" }],
  ["automem_commit_memory", { ...goodDecision, updateMemoryId: "existing-id" }],
  ["automem_update_memory", { memoryId: "existing-id", content: "New text" }],
  ["automem_correct_memory", { memoryId: "existing-id", correction: "Right text", importance: 0.9 }],
  ["automem_link_memories", link],
];

await check("P3 with a UI, pi asks even when the agent says approvedByUser", async () => {
  for (const [name, params] of needsApproval) {
    for (const approvedByUser of [true, false]) {
      reset(emptyServer);
      const no = uiThatSays(false);
      const result = await run(name, { ...params, approvedByUser }, no.ctx);
      assert.equal(no.prompts.length, 1, name + " asks");
      assert.equal(result.details.cancelled, true, name + " reports the refusal");
      assert.equal(writes().length, 0, name + " writes nothing after a no");
      const yes = uiThatSays(true);
      await run(name, { ...params, approvedByUser }, yes.ctx);
      assert.ok(writes().length > 0, name + " writes after a yes");
    }
  }
  reset(emptyServer);
  const auto = uiThatSays(false);
  await run("automem_commit_memory", goodDecision, auto.ctx);
  assert.deepEqual([auto.prompts.length, writes().length], [0, 1], "safe-auto still saves without asking");
});

await check("P3 without a UI, approvedByUser still decides", async () => {
  // pi's print mode has a ui object whose confirm always answers no.
  const printMode = { hasUI: false, ui: { confirm: async () => false } };
  for (const ctx of [undefined, printMode]) {
    for (const [name, params] of needsApproval) {
      reset(emptyServer);
      await assert.rejects(() => run(name, { ...params, approvedByUser: false }, ctx), /Confirmation required/, name);
      assert.equal(writes().length, 0);
      await run(name, { ...params, approvedByUser: true }, ctx);
      assert.ok(writes().length > 0, name);
    }
  }
});

await check("P4 commit with updateMemoryId needs approval and names the target", async () => {
  reset(emptyServer);
  await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, updateMemoryId: "existing-id" }), /Confirmation required/);
  assert.equal(writes().length, 0);
  const ui = uiThatSays(true);
  await run("automem_commit_memory", { ...goodDecision, updateMemoryId: "existing-id" }, ui.ctx);
  assert.ok(ui.prompts[0].includes("existing-id"));
});

await check("P12 the prompt shows every field that will be written", async () => {
  const fields = { metadata: { ticket: "T-1" }, confidence: 0.42, importance: 0.87 };
  const ask = async (name: string, params: any) => {
    reset(emptyServer);
    const ui = uiThatSays(false);
    await run(name, params, ui.ctx);
    return ui.prompts[0];
  };
  const expectAll = (text: string, parts: string[]) => parts.forEach(p => assert.ok(text.includes(p), "missing " + p + " in:\n" + text));
  expectAll(await ask("automem_commit_memory", { ...goodDecision, ...fields, category: "private", source: "my-source" }),
    [goodDecision.content, "Decision", "source:pi", "T-1", "0.42", "0.87", "my-source", "private"]);
  expectAll(await ask("automem_commit_memory", { ...goodDecision, ...fields, updateMemoryId: "existing-id" }), ["existing-id", "T-1", "0.42", "0.87"]);
  expectAll(await ask("automem_update_memory", { memoryId: "existing-id", ...fields }), ["existing-id", "T-1", "0.42", "0.87"]);
  expectAll(await ask("automem_update_memory", { memoryId: "existing-id", content: "", tags: [] }), ["Content:", "Tags:"]);
  expectAll(await ask("automem_correct_memory", { memoryId: "existing-id", correction: "Right text", importance: 0.87, relationship: "CONTRADICTS" }),
    ["existing-id", "Right text", "0.87", "Context", "source:pi", "CONTRADICTS"]);
  expectAll(await ask("automem_link_memories", { ...link, strength: 0.42 }), ["first-id", "second-id", "RELATES_TO", "0.42"]);

  const long = await ask("automem_update_memory", { memoryId: "existing-id", metadata: { blob: "word ".repeat(1000) } });
  assert.ok(long.includes("word ".repeat(1000)), "a long field is shown in full");
  const forged = await ask("automem_update_memory", { memoryId: "existing-id", content: "a\nTags: fake\u001b[2J" });
  assert.ok(!forged.includes("\nTags: fake") && !forged.includes("\u001b"), "text cannot forge a line or send terminal codes");
});

await check("P9 an explicit category cannot hide a blocked or confirm-first one", async () => {
  const policy = (extra: any) => ({ ...DEFAULT_CONFIG, writePolicy: { ...DEFAULT_CONFIG.writePolicy, ...extra } });
  const candidate = { ...goodDecision, type: "Decision" as const, category: "bug-fix" };
  assert.equal(evaluateWritePolicy(candidate, policy({ blockedCategories: ["technical-decision"] })).action, "block");
  assert.equal(evaluateWritePolicy(candidate, policy({ confirmCategories: ["technical-decision"] })).action, "confirm");
  assert.equal(evaluateWritePolicy(candidate, DEFAULT_CONFIG).action, "auto");
});

await check("P10 an update over the length limit is refused even when it is mostly spaces", async () => {
  reset(emptyServer);
  await assert.rejects(() => run("automem_update_memory", { memoryId: "old", content: "a" + " ".repeat(20000) + "b", approvedByUser: true }), /length limit/);
  assert.equal(calls.length, 0);
  await run("automem_update_memory", { memoryId: "old", content: "line one\nline two", approvedByUser: true });
  assert.equal(writes()[0].args.content, "line one\nline two");
});


await check("P2 a config that is missing, unreadable or broken turns writes and links off", async () => {
  const { loadConfig } = await import("../src/config");
  const { chmodSync, rmSync } = await import("node:fs");
  const assertWritesOff = async (label: string) => {
    assert.equal(loadConfig().writePolicy.mode, "off", label);
    reset(emptyServer);
    await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, approvedByUser: true }), /mode is off/, label);
    await assert.rejects(() => run("automem_link_memories", { ...link, approvedByUser: true }), /mode is off/, label);
    assert.equal(calls.length, 0, label);
  };

  for (const text of ['{"writePolicy": {"mode": "off"', "", "null", "[]", '"off"']) {
    await withConfig(text, () => assertWritesOff("selected config containing " + JSON.stringify(text)));
  }
  process.env.AUTOMEM_CONFIG_PATH = join(home, "does-not-exist.json");
  try { await assertWritesOff("selected config missing"); } finally { delete process.env.AUTOMEM_CONFIG_PATH; }

  assert.equal(loadConfig().writePolicy.mode, "safe-auto", "nothing configured keeps the defaults");
  const defaultPath = join(home, ".pi", "agent", "automem.json");
  writeFileSync(defaultPath, "{ broken", "utf8");
  try {
    await assertWritesOff("default config broken");
    writeFileSync(defaultPath, "{}", "utf8");
    assert.equal(loadConfig().writePolicy.mode, "safe-auto", "writes come back once it loads");
    // Windows and root ignore the permission bits.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(defaultPath, 0o000);
      await assertWritesOff("default config unreadable");
    }
  } finally {
    rmSync(defaultPath);
  }
});

await check("P15 preflight names the kind of secret it found, never the value", async () => {
  if (process.platform === "win32") return; // the npm stand-in below is a shell script
  const { spawnSync } = await import("node:child_process");
  const { copyFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "automem-preflight-"));
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "bin"));
  copyFileSync("scripts/preflight.mjs", join(dir, "scripts", "preflight.mjs"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
  writeFileSync(join(dir, "leak.txt"), "key " + fakeAws + "\n");
  // Stand-ins, so this stays offline and does not run the suite again.
  writeFileSync(join(dir, "bin", "npm"), '#!/bin/sh\n[ "$1" = pack ] && echo \'[{"files":[{"path":"leak.txt"}]}]\'\nexit 0\n', { mode: 0o755 });
  const leakedEmail = ["someone", "gmail.com"].join("@");
  writeFileSync(join(dir, "bin", "git"), '#!/bin/sh\n[ "$1" = log ] && echo ' + leakedEmail + "\nexit 0\n", { mode: 0o755 });
  const r = spawnSync(process.execPath, ["scripts/preflight.mjs"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, PATH: join(dir, "bin") + ":" + process.env.PATH },
  });
  const output = r.stdout + r.stderr;
  assert.equal(r.status, 1, "preflight still fails");
  assert.match(output, /leak\.txt: aws key/);
  assert.match(output, /personal email/);
  assert.ok(!output.includes(fakeAws), "the key is not printed");
  assert.ok(!output.includes(leakedEmail), "the email is not printed");
});

await check("P19 a redirect is refused, so text never reaches another server", async () => {
  const http = await import("node:http");
  const { HttpTransport } = await import("../src/transport");
  const seen: string[] = [];
  const listen = async (h: any) => {
    const srv = http.createServer(h);
    await new Promise<void>(ok => srv.listen(0, "127.0.0.1", () => ok()));
    return { srv, base: "http://127.0.0.1:" + (srv.address() as any).port };
  };
  const other = await listen((q: any, r: any) => { seen.push(q.url); r.end('{"jsonrpc":"2.0","id":1,"result":{}}'); });
  const mocked = globalThis.fetch;
  globalThis.fetch = realFetch;
  const first = await listen((_q: any, r: any) => { r.writeHead(307, { Location: other.base + "/mcp" }); r.end(); });
  try {
    await assert.rejects(new HttpTransport(first.base + "/mcp", "").rpc("tools/call", { q: "private" }, 2000), /redirect/i);
    assert.deepEqual(seen, []);
  } finally { globalThis.fetch = mocked; for (const s of [first.srv, other.srv]) { s.closeAllConnections(); s.close(); } }
});

await check("P20 the phrase bearer token is not a secret, a real one is", async () => {
  const { scanForSecrets } = await import("../src/secret-scan");
  assert.deepEqual(scanForSecrets("How do I add bearer token auth, or Bearer authentication?"), []);
  assert.equal(scanForSecrets("Bearer " + "abcdef" + "1234567890XYZ")[0]?.kind, "bearer-token");
  assert.equal(scanForSecrets("Bearer " + "abc12345")[0]?.kind, "bearer-token");
});

await check("P21 a broken config turns recall off too, not only writes", async () => {
  const { loadConfig } = await import("../src/config");
  for (const text of ["{ broken", '{"turnRecall": false}', '{"startupRecall": null}', '{"writePolicy": "off"}', '{"writePolicy": ["off"]}']) {
    await withConfig(text, () => {
      const c = loadConfig();
      assert.deepEqual([c.writePolicy.mode, c.turnRecall.enabled, c.startupRecall.enabled], ["off", false, false], text);
    });
  }
});

await check("P22 every category from the type and tags counts, not just the first", async () => {
  const policy = (extra: any) => ({ ...DEFAULT_CONFIG, writePolicy: { ...DEFAULT_CONFIG.writePolicy, ...extra } });
  for (const tags of [[], ["bug-fix"], ["preference", "decision"]]) {
    const c = { ...goodDecision, type: "Decision" as const, category: "bug-fix", tags };
    assert.equal(evaluateWritePolicy(c, policy({ blockedCategories: ["technical-decision"] })).action, "block", tags.join());
    assert.equal(evaluateWritePolicy(c, policy({ confirmCategories: ["technical-decision"] })).action, "confirm", tags.join());
  }
  await withConfig(JSON.stringify({ writePolicy: { blockedCategories: ["technical-decision"] } }), async () => {
    reset(emptyServer);
    for (const extra of [{ type: "Decision", tags: ["bug-fix"] }, { tags: ["preference", "decision"] }]) {
      await assert.rejects(() => run("automem_update_memory", { memoryId: "old", ...extra, approvedByUser: true }), /blocked category/);
    }
    assert.equal(calls.length, 0);
  });
});

await check("P23 a write too long to show in full is refused, and the prompt shows what is stored", async () => {
  reset(emptyServer);
  const prompts: string[] = [];
  const ctx = { hasUI: true, ui: { confirm: async (_t: string, text: string) => { prompts.push(text); return true; } } };
  await assert.rejects(() => run("automem_update_memory", { memoryId: "old", metadata: { blob: "word ".repeat(5000) } }, ctx), /too long to show/);
  await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, category: "private", metadata: { blob: "word ".repeat(5000) } }, ctx), /too long to show/);
  assert.equal(prompts.length + calls.length, 0);
  await run("automem_commit_memory", { ...goodDecision, category: "private", source: "shown", metadata: { source: "other" }, dedupeQuery: "" }, ctx);
  assert.match(prompts[0], /write_policy_action/);
  assert.equal(writes()[0].args.metadata.source, "shown");
});

await check("P24 any Authorization: Bearer value is a secret", async () => {
  const { scanForSecrets } = await import("../src/secret-scan");
  for (const s of ["Authorization: Bearer " + "abcdefghijkl", '{"Authorization": "Bearer ' + 'abc"}']) assert.equal(scanForSecrets(s)[0]?.kind, "bearer-token", s);
});

await check("P25 only the ID named as the new memory is linked", async () => {
  const mine = "77777777-7777-4777-8777-777777777777", other = "88888888-8888-4888-8888-888888888888";
  const correct = async (text: string) => {
    reset((tool: string) => ({ content: [{ type: "text", text: tool === "store_memory" ? text : "ok" }] }));
    await run("automem_correct_memory", { memoryId: "old", correction: "Right text", importance: 0.9, approvedByUser: true });
    return calls.find(c => c.tool === "associate_memories")?.args.memory2_id;
  };
  assert.equal(await correct("Similar to " + other + "\n\nMemory ID: " + mine + "\nSuperseded memory ID: " + other), mine);
  assert.equal(await correct("Stored. request_id: " + other), undefined);
});

await check("P26 a broken mcp.json never shows its contents", async () => {
  const { automemRecall } = await import("../src/mcp-client");
  const { readFileSync } = await import("node:fs");
  const before = readFileSync(mcpJson, "utf8");
  const secret = "sample-literal-value";
  const errorFor = async (text: string) => {
    writeFileSync(mcpJson, text, "utf8");
    const t = new Date(Date.now() + ++mcpEdits * 1000); utimesSync(mcpJson, t, t);
    return automemRecall("x").then(() => "", (e: any) => String(e));
  };
  try {
    for (const text of [secret + "{", JSON.stringify({ mcpServers: { automem: { url: "not a url " + secret } } })]) {
      const message = await errorFor(text);
      assert.match(message, /mcp\.json/);
      assert.ok(!message.includes(secret.slice(0, 8)), message);
    }
  } finally { await errorFor(before); }
});

await check("P27 a switch or list of the wrong type turns memory off", async () => {
  const { loadConfig } = await import("../src/config");
  for (const text of ['{"turnRecall":{"enabled":"false"}}', '{"startupRecall":{"enabled":0}}', '{"projectOverrides":false}', '{"projectOverrides":{"project:x":false}}',
    '{"writePolicy":{"blockedCategories":null}}', '{"writePolicy":{"confirmCategories":"private"}}', '{"writePolicy":{"dedupeBeforeWrite":"false"}}']) {
    await withConfig(text, async () => {
      const c = loadConfig();
      assert.deepEqual([c.writePolicy.mode, c.turnRecall.enabled, c.startupRecall.enabled], ["off", false, false], text);
    });
  }
});

await check("P28 credentials in the server address or header never reach an error", async () => {
  const { automemRecall } = await import("../src/mcp-client");
  const secret = "sample-literal-value";
  const point = (server: any) => {
    writeFileSync(mcpJson, JSON.stringify({ mcpServers: { automem: server } }), "utf8");
    const t = new Date(Date.now() + ++mcpEdits * 1000); utimesSync(mcpJson, t, t);
  };
  try {
    for (const server of [{ url: "https://user:" + secret + "@host.example/mcp" }, { url: "https://host.example/mcp", headers: { Authorization: "Bearer a\n" + secret } }]) {
      point(server);
      reset(emptyServer);
      await assert.rejects(() => automemRecall("x"), (e: Error) => /mcp\.json/.test(e.message) && !e.message.includes(secret));
      assert.equal(calls.length, 0);
    }
  } finally { pointMcpAt("https://test.local/mcp"); }
});

await check("P29 the prompt shows exactly the metadata that is sent", async () => {
  const shownMetadata = (prompt: string) => JSON.parse(prompt.split("\n").find(l => l.startsWith("Metadata: "))!.slice(10));
  for (const [name, params] of [
    ["automem_update_memory", { memoryId: "old", metadata: { updated_via: "me", source: "x" } }],
    ["automem_commit_memory", { ...goodDecision, updateMemoryId: "old", metadata: { source: "x" } }],
  ] as Array<[string, any]>) {
    reset(emptyServer);
    const ui = uiThatSays(true);
    await run(name, params, ui.ctx);
    assert.deepEqual(shownMetadata(ui.prompts[0]), writes()[0].args.metadata, name);
  }
  reset(emptyServer);
  const ui = uiThatSays(true);
  await run("automem_commit_memory", { ...goodDecision, category: "private", source: "shown", metadata: { source: "other" }, dedupeQuery: "" }, ui.ctx);
  assert.ok(!ui.prompts[0].includes("other"));
  assert.deepEqual({ source: "shown", ...shownMetadata(ui.prompts[0]) }, writes()[0].args.metadata);
  reset(emptyServer);
  await assert.rejects(() => run("automem_commit_memory", { ...goodDecision, source: "shown", metadata: { source: fakeGithub }, updateMemoryId: "old", approvedByUser: true }), /Blocked/);
});

await check("P30 a store reply naming two new IDs is not trusted", async () => {
  const { storedMemoryId } = await import("../src/mcp-client");
  const a = "77777777-7777-4777-8777-777777777777", b = "88888888-8888-4888-8888-888888888888";
  assert.equal(storedMemoryId("Memory ID: " + a + "\nMemory ID: " + b), null);
  assert.equal(storedMemoryId("Memory ID: " + a + "\nMemory ID: " + a), a);
});

await check("P31 the email scan stays fast on long text and still finds emails", async () => {
  const { scanForSecrets } = await import("../src/secret-scan");
  const start = Date.now();
  scanForSecrets("a-".repeat(50000));
  assert.ok(Date.now() - start < 500, "took " + (Date.now() - start) + "ms");
  for (const s of [fakeEmail, "(" + fakeEmail + ")", "a-b." + fakeEmail, "mailto:" + fakeEmail]) assert.equal(scanForSecrets(s)[0]?.kind, "pii-email", s);
});

await check("P32 every setting must have the type of its default", async () => {
  const { loadConfig } = await import("../src/config");
  for (const text of ['{"writePolicy":{"mode":false}}', '{"writePolicy":{"minImportanceToWrite":false}}', '{"turnRecall":{"expandRelations":"false"}}', '{"startupRecall":{"queries":"hello"}}',
    '{"startupRecall":{"queries":[1]}}', '{"behavior":{"maxContentLength":"long"}}', '{"projectOverrides":{"project:x":{"expandEntities":"false"}}}']) {
    await withConfig(text, () => {
      const c = loadConfig();
      assert.deepEqual([c.writePolicy.mode, c.turnRecall.enabled, c.startupRecall.enabled], ["off", false, false], text);
    });
  }
  const { readFileSync, readdirSync } = await import("node:fs");
  for (const f of readdirSync("examples").filter(n => n.startsWith("config") && n.endsWith(".json"))) {
    await withConfig(readFileSync("examples/" + f, "utf8"), () => assert.notEqual(loadConfig().writePolicy.mode, "off", f));
  }
});

await check("P33 a correction prompt shows the link strength", async () => {
  reset(emptyServer);
  const ui = uiThatSays(true);
  await run("automem_correct_memory", { memoryId: "old", correction: "Right text", importance: 0.9 }, ui.ctx);
  assert.match(ui.prompts[0], new RegExp("Strength: " + calls.find(c => c.tool === "associate_memories")!.args.strength));
});

await check("P34 an indented second ID still makes a reply ambiguous", async () => {
  const { storedMemoryId } = await import("../src/mcp-client");
  assert.equal(storedMemoryId("Memory ID: 77777777-7777-4777-8777-777777777777\n  Memory ID: 88888888-8888-4888-8888-888888888888"), null);
});

await check("P35 tokens wrapped in Markdown underscores are found", async () => {
  const { scanForSecrets } = await import("../src/secret-scan");
  for (const v of [fakeGithub, fakeAws, "Bearer abc123def456", "sk-" + "a1".repeat(12), "postgres://u:p@h/db"]) assert.ok(scanForSecrets("_" + v + "_").length, v.slice(0, 6));
});

await check("P36 both of AutoMem's save replies give the new ID", async () => {
  const { storedMemoryId } = await import("../src/mcp-client");
  const id = "77777777-7777-4777-8777-777777777777";
  for (const text of ["Memory stored: " + id, "Memory stored successfully!\n\nMemory ID: " + id]) assert.equal(storedMemoryId(text), id, text);
});

await check("P37 project maps and the server name are type-checked too", async () => {
  const { loadConfig } = await import("../src/config");
  for (const text of ['{"projectDetection":{"folderTags":{"work":"project:work"}}}', '{"projectDetection":{"gitRepoToTag":{"work":false}}}', '{"mcpServerName":false}', '{"mcpServerName":" "}']) {
    await withConfig(text, () => assert.deepEqual([loadConfig().writePolicy.mode, loadConfig().turnRecall.enabled], ["off", false], text));
  }
});

await check("P38 an update stores tags in the lowercase form recall looks for", async () => {
  reset(emptyServer);
  const ui = uiThatSays(true);
  await run("automem_update_memory", { memoryId: "old", tags: ["Project:Work "] }, ui.ctx);
  assert.deepEqual(writes()[0].args.tags, ["project:work"]);
  assert.ok(ui.prompts[0].includes('Tags: ["project:work"]'));
});

await check("P39 credential names are matched by their last word, quickly", async () => {
  const { scanForSecrets, scanDeep } = await import("../src/secret-scan");
  assert.deepEqual(scanDeep({ design_token_name: "color-background-primary" }), []);
  for (const name of ["db_password", "access_token", "password", "_api_key", "DB_PASSWORD_2", "NPM_TOKEN2"]) assert.ok(scanForSecrets(name + "=" + fakeOpaque).length, name);
  const start = Date.now();
  scanForSecrets("_token".repeat(50000));
  assert.ok(Date.now() - start < 500, "took " + (Date.now() - start) + "ms");
});

// Startup memories must stay with pi for the whole session. pi hands every
// prompt a fresh base system prompt, so adding them once loses them.
const foundOne = (text: string) => ({ content: [{ type: "text", text: "Found 1 memories:\n\n1. " + text + " [t] score=0.9\nID: " + text.replace(/\s/g, "-") + "\n" }] });
async function startSession(config: any, recall: (args: any) => any) {
  const STARTUP = DEFAULT_CONFIG.startupRecall.queries[0];
  const handlers: Record<string, any> = {};
  const notices: string[] = [];
  reset((tool, args) => {
    if (tool === "tools/list") return { tools: [{ name: "check_database_health" }, { name: "recall_memory" }] };
    if (tool === "check_database_health") return { content: [{ type: "text", text: '{"memory_count":7}' }] };
    return recall(args) ?? foundOne(args.query === STARTUP ? "likes tea" : "turn fact");
  });
  automemExtension({ on(name: string, h: any) { handlers[name] = h; }, registerCommand() {}, registerTool() {} } as any);
  const ctx = { cwd: home, ui: { notify(m: string) { notices.push(m); }, theme: { fg: (_: string, t: string) => t }, setStatus() {} } };
  const file = join(home, ".pi", "agent", "startup-session.json");
  const start = async (cfg: any) => {
    writeFileSync(file, JSON.stringify(cfg), "utf8");
    process.env.AUTOMEM_CONFIG_PATH = file;
    try { await handlers.session_start({}, ctx); } finally { delete process.env.AUTOMEM_CONFIG_PATH; }
  };
  await start(config);
  return {
    notices, start,
    send: (prompt: string) => handlers.before_agent_start({ prompt, systemPrompt: "BASE + other extension" }, ctx),
    stop: () => handlers.session_shutdown({}, ctx),
    searches: () => calls.filter(c => c.tool === "recall_memory"),
  };
}
const times = (text: string | undefined, part: string) => (text ?? "").split(part).length - 1;
const quiet = { startupRecall: { showStatus: false } };

await check("P40 summary: every prompt carries the startup memories, from one search", async () => {
  const s = await startSession(quiet, () => undefined);
  s.notices.length = 0;
  for (const prompt of ["one", "two", "three"]) {
    const r = await s.send(prompt);
    assert.ok(r.systemPrompt.startsWith("BASE + other extension"));
    assert.equal(times(r.systemPrompt, "likes tea"), 1, prompt);
    assert.equal(times(r.systemPrompt, "turn fact"), 1, prompt);
  }
  assert.equal(s.searches().length, 4, "one startup search, one per prompt");
  assert.deepEqual(s.notices, ["AutoMem recalled: startup 1, turn 1", "AutoMem recalled: turn 1", "AutoMem recalled: turn 1"]);
});

await check("P41 hidden: later prompts carry the startup memories, with no notice", async () => {
  const s = await startSession({ ...quiet, behavior: { displayRecall: "hidden" } }, () => undefined);
  s.notices.length = 0;
  await s.send("one");
  assert.equal(times((await s.send("two")).systemPrompt, "likes tea"), 1);
  assert.deepEqual(s.notices, []);
});

await check("P42 startup memories don't depend on the search for the prompt", async () => {
  let turn: any;
  const s = await startSession(quiet, a => a.query === DEFAULT_CONFIG.startupRecall.queries[0] ? undefined : turn);
  s.notices.length = 0;
  const image = await s.send("");
  assert.equal(times(image?.systemPrompt, "likes tea"), 1, "image only, first prompt");
  assert.equal(times((await s.send(fakeGithub))?.systemPrompt, "likes tea"), 1, "prompt with a secret");
  assert.equal(s.searches().length, 1, "neither prompt was searched for");
  turn = { content: [{ type: "text", text: "Found 0 memories:" }] };
  assert.equal(times((await s.send("nothing found"))?.systemPrompt, "likes tea"), 1, "nothing found");
  turn = { content: [{ type: "text", text: "down" }], isError: true };
  assert.equal(times((await s.send("search fails"))?.systemPrompt, "likes tea"), 1, "search fails");
  const throwsInScan: any = { trim: () => "x", toLowerCase: () => "x", toString() { throw new Error("boom"); } };
  assert.equal(times((await s.send(throwsInScan))?.systemPrompt, "likes tea"), 1, "search throws");
  assert.deepEqual(s.notices, ["AutoMem recalled: startup 1"], "no notice when nothing is new");
});

await check("P43 full: shown in chat once, given to pi with every prompt", async () => {
  const s = await startSession({ ...quiet, behavior: { displayRecall: "full" } }, () => undefined);
  const first = await s.send("one");
  const second = await s.send("two");
  assert.deepEqual([times(first.message.content, "likes tea"), times(second.message.content, "likes tea")], [1, 0]);
  assert.deepEqual([first, second].map(r => times(r.message.content, "turn fact")), [1, 1]);
  assert.deepEqual([first, second].map(r => times(r.systemPrompt, "likes tea")), [1, 1]);
  assert.deepEqual([first, second].map(r => times(r.systemPrompt, "turn fact")), [0, 0], "turn memories stay in the message");
  assert.equal((await s.send(""))?.message, undefined, "no empty message");
});

await check("P44 a failed startup retry keeps what was already found", async () => {
  const fail = { content: [{ type: "text", text: "down" }], isError: true };
  let round = 0;
  const s = await startSession({ startupRecall: { queries: ["a", "b"] }, turnRecall: { enabled: false } }, args => {
    if (args.query === "a") round++;
    const found = round === 1 ? args.query === "a" : round === 2 ? args.query === "b" : true;
    return found ? foundOne("found " + args.query + round) : fail;
  });
  const failedRetry = await s.send("one");
  assert.deepEqual([times(failedRetry.systemPrompt, "found a1"), times(failedRetry.systemPrompt, "found b2")], [1, 0]);
  assert.equal(s.notices.filter(n => n.includes("at startup")).length, 1, "the failed retry isn't announced");
  const recovered = await s.send("two");
  assert.deepEqual([times(recovered.systemPrompt, "found a3"), times(recovered.systemPrompt, "found b3")], [1, 1]);
});

await check("P45 startup memories don't leak into the next session", async () => {
  const s = await startSession(quiet, () => undefined);
  await s.send("one");
  await s.stop();
  await s.start({ startupRecall: { enabled: false }, turnRecall: { enabled: false } });
  assert.deepEqual(await s.send("two"), {});
});

await check("P46 memories that don't fit the size limit aren't announced", async () => {
  const s = await startSession({ startupRecall: { showStatus: false, maxBytes: 0 }, turnRecall: { maxBytes: 0 } }, () => undefined);
  s.notices.length = 0;
  assert.deepEqual(await s.send("one"), {});
  assert.deepEqual(s.notices, []);
});

console.log("Review-fix regression tests passed:");
console.log("- #1 mcpCall surfaces tool-level isError (health reports unhealthy)");
console.log("- #2 turn recall filters by lowercased project tag");
console.log("- #3 correct_memory stores the normalized candidate");
console.log("- #4 secret scan inspects metadata");
console.log("- #5 truncated reflects dropped memories");
console.log("- #7 git detection examines all remotes");
console.log("- #8 config merge ignores __proto__");
console.log("- #9 turn recall honors a short timeout");
console.log("- C1 mcp.json edits picked up despite cache");
console.log("- C2 oversized single memory truncated + flagged");
console.log("- C3 startup recall honors its timeout");
console.log("- C4 automemStore preserves explicit zero scores");
console.log("- C5 tool discovery re-runs on mcp.json change");
console.log("- C6 same-mtime rewrite detected via file size");
console.log("- C7 turn recall retries after lazy MCP startup miss");
console.log("- C8 failed startup recall is retried after lazy MCP recovery");
console.log("- C9 /automem-status reports health+config, no lifecycle warning");
console.log("- C10 dedupe DUPLICATE_DETECTED honors the similarity floor");
console.log("- D1 mode off blocks linking; D2 update scans tags");
})().catch(e => { console.error(e); process.exit(1); });
