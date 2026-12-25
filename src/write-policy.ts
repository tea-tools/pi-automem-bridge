import type { AutoMemConfig, MemoryType } from "./config";
import { scanDeep, type SecretFinding } from "./secret-scan";

export type WriteMode = "off" | "propose" | "safe-auto" | "confirm-all";
export type WriteAction = "block" | "propose" | "confirm" | "auto";

export interface MemoryCandidate {
  content: string;
  type: MemoryType;
  tags: string[];
  importance: number;
  confidence?: number;
  source?: string;
  category?: string;
  metadata?: Record<string, unknown>;
}

export interface PolicyDecision {
  action: WriteAction;
  reasons: string[];
  findings: SecretFinding[];
  normalized: MemoryCandidate;
}

export const VALID_TYPES = new Set<string>(["Decision", "Pattern", "Preference", "Style", "Habit", "Insight", "Context"]);

export function normalizeCandidate(input: MemoryCandidate, config: AutoMemConfig): MemoryCandidate {
  const tags = Array.from(new Set([
    ...(config.writePolicy.alwaysTag || []),
    ...(input.tags || []),
  ].map(t => String(t).trim().toLowerCase()).filter(Boolean)));

  // One source only: AutoMem keeps it inside metadata, where a second one would be lost.
  const { source: metadataSource, ...metadata } = input.metadata || {};

  return {
    content: String(input.content || "").replace(/\s+/g, " ").trim(),
    type: input.type,
    tags,
    importance: clampNumber(input.importance, 0, 1, defaultImportanceForType(input.type)),
    confidence: clampNumber(input.confidence, 0, 1, 0.9),
    source: input.source || (typeof metadataSource === "string" ? metadataSource : "") || config.writePolicy.defaultSource || "pi-session",
    category: (input.category || inferCategory(input.type, tags)).toLowerCase().trim(),
    metadata: input.metadata && metadata,
  };
}

export function evaluateWritePolicy(input: MemoryCandidate, config: AutoMemConfig): PolicyDecision {
  const normalized = normalizeCandidate(input, config);
  const reasons: string[] = [];
  // Scan every text field that is stored or shown. Raw tags are scanned as well
  // because lowercasing hides keys that are only recognisable in uppercase.
  const findings = scanDeep([
    normalized.content, normalized.source, input.type, input.category,
    config.writePolicy.alwaysTag, input.tags, normalized.tags, input.metadata,
  ]);
  const mode = ((config.writePolicy as any).mode || "propose") as WriteMode;
  const preferredMax = config.behavior.preferredContentLength || 500;
  const hardMax = config.behavior.maxContentLength ?? 2000;
  const _rawMin = Number((config.writePolicy as any).minImportanceToWrite ?? 0.7);
  const minImportance = Number.isFinite(_rawMin) ? _rawMin : 0.7;

  if (mode === "off") reasons.push("write policy mode is off");
  if (!normalized.content) reasons.push("content is empty");
  if (!VALID_TYPES.has(normalized.type)) reasons.push("invalid memory type");
  if (normalized.content.length > hardMax) reasons.push("content exceeds hard length limit");
  if (findings.length > 0) reasons.push("secret/privacy scanner found blocked content");
  if (normalized.importance < minImportance) reasons.push("importance is below configured write threshold");
  if (isBlockedCategory(normalized, config)) reasons.push("category is blocked by write policy");

  if (reasons.length > 0) {
    return { action: "block", reasons, findings, normalized };
  }

  if (normalized.content.length > preferredMax) {
    reasons.push("content exceeds preferred embedding length; consider shortening before commit");
  }

  if (mode === "confirm-all") {
    return { action: "confirm", reasons: ["write policy requires confirmation for all memories", ...reasons], findings, normalized };
  }

  if (isConfirmCategory(normalized, config)) {
    return { action: "confirm", reasons: ["category requires user confirmation", ...reasons], findings, normalized };
  }

  if (mode === "safe-auto" && isAutoCategory(normalized, config)) {
    return { action: "auto", reasons: ["category is eligible for safe automatic write", ...reasons], findings, normalized };
  }

  return { action: "propose", reasons: ["candidate should be proposed for approval before storing", ...reasons], findings, normalized };
}

export function formatCandidate(candidate: MemoryCandidate): string {
  return formatFields({
    Content: candidate.content,
    Type: candidate.type,
    Importance: candidate.importance,
    Confidence: candidate.confidence,
    Tags: candidate.tags,
    Category: candidate.category,
    Source: candidate.source,
    Metadata: candidate.metadata,
  });
}

const MAX_PREVIEW = 8000;

/** One line per field that is set. Values are JSON so text can't forge another
 *  line or send terminal codes. */
export function formatFields(fields: Record<string, unknown>): string {
  return Object.entries(fields).filter(([, value]) => value !== undefined).map(([name, value]) =>
    name + ": " + JSON.stringify(value).replace(/[\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
      c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
  ).join("\n");
}

/** Get approval for a write. Returns false if the user says no. */
export async function confirmWrite(ctx: any, title: string, preview: string, approvedByUser?: boolean): Promise<boolean> {
  if (ctx?.hasUI) {
    // Nobody can approve what they can't see, so refuse instead of cutting the text.
    if (preview.length > MAX_PREVIEW) {
      throw new Error("This write is too long to show for approval (" + preview.length + " characters, limit " + MAX_PREVIEW + "). Shorten it and try again.");
    }
    return ctx.ui.confirm(title, preview);
  }
  // shortcut: without a UI the agent's own flag is all there is, replace if pi adds a host-issued approval
  if (approvedByUser) return true;
  throw new Error("Confirmation required: " + title + " Re-run with approvedByUser=true only after explicit user approval.\n\n" + preview.slice(0, MAX_PREVIEW));
}

function normalizeCategory(c: string): string { return c.toLowerCase().trim(); }

// Every category the type and tags imply counts, so a harmless label or tag
// can't get around a blocked or confirm-first category.
function policyCategories(candidate: MemoryCandidate): string[] {
  return [candidate.category || "", ...impliedCategories(candidate.type, candidate.tags)];
}

function isBlockedCategory(candidate: MemoryCandidate, config: AutoMemConfig): boolean {
  const blocked = new Set((config.writePolicy.blockedCategories || []).map(normalizeCategory));
  return policyCategories(candidate).some(c => blocked.has(c));
}

function isConfirmCategory(candidate: MemoryCandidate, config: AutoMemConfig): boolean {
  const confirm = new Set((config.writePolicy.confirmCategories || []).map(normalizeCategory));
  return policyCategories(candidate).some(c => confirm.has(c));
}

function isAutoCategory(candidate: MemoryCandidate, config: AutoMemConfig): boolean {
  const auto = new Set((config.writePolicy.autoWriteCategories || []).map(normalizeCategory));
  return auto.has(candidate.category || "") || auto.has(candidate.type.toLowerCase()) || candidate.tags.some(t => auto.has(t));
}

// In order of precedence for inferCategory.
const TAG_CATEGORIES: Record<string, string> = {
  preference: "preference",
  decision: "technical-decision",
  "bug-fix": "bug-fix",
  pattern: "agent-pattern",
  private: "private",
  personal: "private",
};

function typeCategory(type: MemoryType): string {
  switch (type) {
    case "Decision": return "technical-decision";
    case "Preference": return "preference";
    case "Pattern": return "agent-pattern";
    case "Insight": return "tooling-lesson";
    default: return "context";
  }
}

export function inferCategory(type: MemoryType, tags: string[]): string {
  const tag = Object.keys(TAG_CATEGORIES).find(t => tags.includes(t));
  return tag ? TAG_CATEGORIES[tag] : typeCategory(type);
}

/** The tags themselves plus every category they and the type stand for. */
export function impliedCategories(type: MemoryType | undefined, tags: string[]): string[] {
  const fromTags = Object.keys(TAG_CATEGORIES).filter(t => tags.includes(t)).map(t => TAG_CATEGORIES[t]);
  return [...tags, ...fromTags, ...(type ? [typeCategory(type)] : [])];
}

function defaultImportanceForType(type: MemoryType): number {
  switch (type) {
    case "Decision": return 0.9;
    case "Preference": return 0.85;
    case "Pattern": return 0.8;
    case "Insight": return 0.8;
    case "Style": return 0.7;
    case "Habit": return 0.65;
    case "Context": return 0.6;
    default: return 0.5;
  }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
