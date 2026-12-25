/**
 * recall.ts - Startup and turn-level recall logic.
 *
 * Queries AutoMem, formats results, and enforces byte budgets.
 */

import { automemRecall } from "./mcp-client";
import { scanForSecrets } from "./secret-scan";
import type { AutoMemConfig } from "./config";
import type { ProjectDetection } from "./project-detect";

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export interface FormattedMemory {
  id: string;
  type: string;
  content: string;
  tags: string[];
  score?: number;
}

export function parseSearchResults(text: string): FormattedMemory[] {
  if (!text || !text.trim()) return [];

  // Try JSON first — handles both format: "json" (object with results[]) and legacy array
  try {
    const parsed = JSON.parse(text);
    // format: "json" returns a top-level object { results: [...], count, status }
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Array.isArray(parsed.results)) {
      return parsed.results.map(function(r: any) {
        return {
          id: r.id || (r.memory && r.memory.id) || "",
          type: (r.memory && r.memory.type) || r.type || "Context",
          content: (r.memory && r.memory.content) || r.content || (r.memory && r.memory.summary) || "",
          tags: Array.isArray(r.memory && r.memory.tags) ? r.memory.tags : (Array.isArray(r.tags) ? r.tags : []),
          score: r.score !== undefined ? r.score : (r.final_score !== undefined ? r.final_score : r.match_score),
        };
      });
    }
    if (Array.isArray(parsed)) {
      return parsed.map(function(item: any) {
        return {
          id: item.id || item.memory_id || "",
          type: item.type || item.memory_type || "Context",
          content: item.content || item.text || "",
          tags: Array.isArray(item.tags) ? item.tags : [],
          score: item.score !== undefined ? item.score : (item.similarity !== undefined ? item.similarity : undefined),
        };
      });
    }
  } catch (_e) {
    // Not JSON
  }

  // AutoMem MCP returns human-readable text like:
  // Found 2 memories:
  //
  // 1. Memory content [tag1, tag2] score=0.812
  // ID: uuid
  if (/^Found\s+\d+\s+memories:/i.test(text.trim())) {
    const memories: FormattedMemory[] = [];
    const lines = text.split("\n");
    let current: string[] = [];

    function flushCurrent() {
      if (current.length === 0) return;
      const raw = current.join("\n").trim();
      if (!raw) return;

      const idMatch = raw.match(/(?:^|\n)ID:\s*([^\s]+)/i);
      const scoreMatch = raw.match(/\bscore=([0-9.]+)/i);
      const firstLine = raw.split("\n")[0] || raw;
      const content = firstLine
        .replace(/^\d+\.\s*/, "")
        .replace(/\s+score=[0-9.]+\s*$/i, "")
        .trim();
      const tagMatch = content.match(/\[([^\]]+)\]\s*$/);
      const tags = tagMatch
        ? tagMatch[1].split(",").map(function(t: string) { return t.trim(); }).filter(Boolean)
        : [];
      const cleanContent = tagMatch ? content.slice(0, tagMatch.index).trim() : content;

      // AutoMem's human-readable format doesn't reliably include type info.
      // Some versions prefix content with [TypeName]; detect it if present.
      const KNOWN_TYPES = new Set(["Decision", "Pattern", "Preference", "Style", "Habit", "Insight", "Context"]);
      const typePrefix = cleanContent.match(/^\[([A-Za-z]+)\]\s*/);
      const detectedType = (typePrefix && KNOWN_TYPES.has(typePrefix[1])) ? typePrefix[1] : "Context";
      const finalContent = (typePrefix && KNOWN_TYPES.has(typePrefix[1]))
        ? cleanContent.slice(typePrefix[0].length)
        : cleanContent;

      memories.push({
        id: idMatch ? idMatch[1] : "",
        type: detectedType,
        content: finalContent,
        tags,
        score: scoreMatch ? Number(scoreMatch[1]) : undefined,
      });
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\d+\.\s+/.test(line.trim())) {
        flushCurrent();
        current = [line.trim()];
      } else if (current.length > 0) {
        current.push(line.trim());
      }
    }
    flushCurrent();

    return memories;
  }

  return [];
}

function truncateToBytes(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let lo = 0;
  let hi = value.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(value.slice(0, mid), "utf8") <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return value.slice(0, lo);
}

function formatMemoriesForContext(
  memories: FormattedMemory[],
  maxBytes: number,
): { text: string; included: number; overflowed: boolean } {
  const lines: string[] = [];
  let bytes = 0;
  let overflowed = false;

  for (let i = 0; i < memories.length; i++) {
    const mem = memories[i];
    const tagStr = mem.tags.length > 0 ? " (" + mem.tags.join(", ") + ")" : "";
    const entry = "[" + mem.type + "] " + mem.content + tagStr;
    const entryBytes = Buffer.byteLength(entry, "utf8") + 1;

    if (bytes + entryBytes > maxBytes && lines.length > 0) {
      break;
    }

    // A single memory larger than the whole budget must not be passed through
    // verbatim — truncate it to fit and flag the result as truncated.
    if (lines.length === 0 && entryBytes > maxBytes) {
      lines.push(truncateToBytes(entry, maxBytes));
      overflowed = true;
      break;
    }

    lines.push(entry);
    bytes += entryBytes;
  }

  return { text: lines.join("\n"), included: lines.length, overflowed };
}

// ---------------------------------------------------------------------------
// Startup recall
// ---------------------------------------------------------------------------

export interface RecallResult {
  text: string;
  count: number;
  truncated: boolean;
  failed?: boolean;
}

export async function startupRecall(config: AutoMemConfig): Promise<RecallResult> {
  if (!config.startupRecall.enabled) {
    return { text: "", count: 0, truncated: false };
  }

  const allMemories: FormattedMemory[] = [];
  const seenIds = new Set<string>();
  let failedQueries = 0;

  for (let q = 0; q < config.startupRecall.queries.length; q++) {
    const query = config.startupRecall.queries[q];
    try {
      const result = await automemRecall(query, {
        limit: config.startupRecall.limit,
        tags: config.startupRecall.tags.map(t => t.trim().toLowerCase()),
        tagMode: config.startupRecall.tagMode,
      }, config.startupRecall.timeoutMs);

      const text = result.content && result.content[0] ? result.content[0].text || "" : "";
      const memories = parseSearchResults(text);
      for (let i = 0; i < memories.length; i++) {
        const mem = memories[i];
        if (mem.id && !seenIds.has(mem.id)) {
          seenIds.add(mem.id);
          allMemories.push(mem);
        } else if (!mem.id) {
          // Namespace content keys so an id-less memory's prefix can't collide
          // with a real memory id in the same set.
          const key = "content:" + mem.content.slice(0, 80);
          if (!seenIds.has(key)) {
            seenIds.add(key);
            allMemories.push(mem);
          }
        }
      }
    } catch (err) {
      failedQueries++;
      console.warn('[automem] startup recall query failed: "' + query + '" - ' + err);
    }
  }

  const maxBytes = config.startupRecall.maxBytes;
  const { text, included, overflowed } = formatMemoriesForContext(allMemories, maxBytes);
  const truncated = included < allMemories.length || overflowed;

  return { text, count: allMemories.length, truncated, failed: failedQueries > 0 };
}

// ---------------------------------------------------------------------------
// Turn-level recall
// ---------------------------------------------------------------------------

export async function turnRecall(
  prompt: string,
  project: ProjectDetection,
  config: AutoMemConfig,
): Promise<RecallResult> {
  if (!config.turnRecall.enabled) {
    return { text: "", count: 0, truncated: false };
  }

  const query = project.projectLabel
    ? prompt + " " + project.projectLabel
    : prompt;

  const findings = scanForSecrets(query);
  if (findings.length > 0) {
    console.warn("[automem] turn recall skipped: the prompt may contain a secret or personal data (" + findings.map(f => f.kind).join(", ") + ")");
    return { text: "", count: 0, truncated: false };
  }

  const tags: string[] = [];
  if (project.projectTag) {
    // Match the write path: normalizeCandidate lowercases all tags, so the
    // recall tag filter must lowercase too or tag matching (default: exact)
    // will miss memories this extension stored.
    tags.push(project.projectTag.trim().toLowerCase());
  }

  const recallConfig = (project.projectTag && config.projectOverrides && config.projectOverrides[project.projectTag])
    ? { ...config.turnRecall, ...config.projectOverrides[project.projectTag] }
    : config.turnRecall;

  try {
    const result = await automemRecall(query, {
      limit: recallConfig.limit,
      tags: tags.length > 0 ? tags : undefined,
      tagMode: "any",
      contextTypes: recallConfig.contextTypes as unknown as string[],
      expandRelations: recallConfig.expandRelations,
      expandEntities: recallConfig.expandEntities,
    }, config.turnRecall.timeoutMs);

    const text = result.content && result.content[0] ? result.content[0].text || "" : "";
    const memories = parseSearchResults(text);
    const { text: formatted, included, overflowed } = formatMemoriesForContext(memories, recallConfig.maxBytes);
    const truncated = included < memories.length || overflowed;

    return { text: formatted, count: memories.length, truncated };
  } catch (err) {
    console.warn("[automem] turn recall failed: " + err);
    return { text: "", count: 0, truncated: false, failed: true };
  }
}
