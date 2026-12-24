import assert from "node:assert/strict";

import { registerMemoryTools } from "../src/tools/memory-tools";
import { automemDelete, automemRecall } from "../src/mcp-client";
import { parseSearchResults } from "../src/recall";
import { findOwnMemoryId } from "./live-memory-id";

async function main() {
  const tools: Record<string, any> = {};
  registerMemoryTools({
    registerTool(tool: any) {
      tools[tool.name] = tool;
    },
  } as any);

  assert.ok(tools.automem_propose_memory, "automem_propose_memory should be registered");
  assert.ok(tools.automem_commit_memory, "automem_commit_memory should be registered");
  assert.ok(tools.automem_update_memory, "automem_update_memory should be registered");

  const unique = "pi-automem-core live write cleanup " + crypto.randomUUID();
  const content = `Temporary AutoMem live write test. ${unique}. This verifies commit and cleanup paths for the pi extension.`;

  const findStored = async () => {
    const r = await automemRecall(unique, { limit: 3, tags: ["test:pi-automem-core"], tagMode: "any" });
    return parseSearchResults(r.content?.[0]?.text || "").find(m => m.id && m.content.includes(unique));
  };

  // ── 1. Initial commit ────────────────────────────────────────────────────
  const commit = await tools.automem_commit_memory.execute("test", {
    content,
    type: "Context",
    tags: ["source:pi", "test:pi-automem-core", "cleanup-required"],
    importance: 0.75,
    category: "tooling-lesson",
    approvedByUser: true,
    dedupeQuery: "",          // skip dedupe for initial store
    metadata: { test_run: true, cleanup_required: true },
  });

  assert.ok(commit.content?.[0]?.text, "commit should return a tool response");
  assert.doesNotMatch(commit.content[0].text, /DUPLICATE_DETECTED/, "first commit should not detect a duplicate");
  assert.doesNotMatch(commit.content[0].text, /Blocked/, "first commit should not be blocked");

  // Get the ID from the store response, so cleanup runs even if recall fails
  let memoryId = findOwnMemoryId(commit.content[0].text, "", unique);
  let extraId: string | null = null;
  try {
    // AutoMem's reply repeats the query, so only look at the results it lists.
    // A new memory also scores low until it is indexed; wait for that before the duplicate check.
    let own: { id: string; score?: number } | undefined;
    for (let i = 0; i < 30 && (own?.score ?? 0) < 0.85; i++) {
      if (i) await new Promise(ok => setTimeout(ok, 1000));
      own = (await findStored()) ?? own;
    }
    assert.ok(own, "stored memory should be recallable");
    memoryId ??= own.id;
    // Never delete an ID that is in doubt.
    if (own.id !== memoryId) memoryId = null;
    assert.equal(own.id, memoryId, "recall returns the memory this run stored");

    // ── 2. Dedupe detection ─────────────────────────────────────────────────
    // Store same content again with dedupe enabled — should surface DUPLICATE_DETECTED.
    const dedupeCommit = await tools.automem_commit_memory.execute("test", {
      content,
      type: "Context",
      tags: ["source:pi", "test:pi-automem-core"],
      importance: 0.75,
      category: "tooling-lesson",
      approvedByUser: true,
      dedupeQuery: unique,    // trigger dedupe against the memory we just stored
    });

    extraId = findOwnMemoryId(dedupeCommit.content?.[0]?.text || "", "", unique);
    assert.match(
      dedupeCommit.content?.[0]?.text || "",
      /DUPLICATE_DETECTED/,
      "second commit with same content should return DUPLICATE_DETECTED",
    );
    assert.ok(dedupeCommit.details?.existingMemoryId, "DUPLICATE_DETECTED response should include existing memory ID");

    // ── 3. Update via commit updateMemoryId ─────────────────────────────────
    const updatedContent = content + " [updated]";
    const updateViaCommit = await tools.automem_commit_memory.execute("test", {
      content: updatedContent,
      type: "Context",
      tags: ["source:pi", "test:pi-automem-core", "cleanup-required"],
      importance: 0.75,
      category: "tooling-lesson",
      approvedByUser: true,
      updateMemoryId: memoryId,
    });

    assert.match(
      updateViaCommit.content?.[0]?.text || "",
      /Updated existing AutoMem memory/,
      "commit with updateMemoryId should confirm update, not a new store",
    );

    // ── 4. Update via standalone automem_update_memory ──────────────────────
    const directUpdate = await tools.automem_update_memory.execute("test", {
      memoryId,
      content: content + " [direct-update]",
      approvedByUser: true,
    });

    assert.match(
      directUpdate.content?.[0]?.text || "",
      /Updated AutoMem memory/,
      "automem_update_memory should confirm update",
    );

  } finally {
    // ── 5. Cleanup ────────────────────────────────────────────────────────
    if (extraId && extraId !== memoryId) await automemDelete(extraId);
    if (memoryId) await automemDelete(memoryId);
  }

  assert.equal(await findStored(), undefined, "memory should be gone after delete");

  console.log("Phase 2 live write test passed:");
  console.log("- committed memory (dedupe skipped)");
  console.log("- DUPLICATE_DETECTED on second commit with same content");
  console.log("- update via automem_commit_memory + updateMemoryId");
  console.log("- update via automem_update_memory directly");
  console.log("- cleanup: deleted test memory");
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
