/**
 * config.ts - Config loading, defaults, validation, and env-var resolution.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MemoryType =
  | "Decision"
  | "Pattern"
  | "Preference"
  | "Style"
  | "Habit"
  | "Insight"
  | "Context";

export interface ProjectRecallOverride {
  limit?: number;
  maxBytes?: number;
  contextTypes?: MemoryType[];
  expandRelations?: boolean;
  expandEntities?: boolean;
}

export interface AutoMemConfig {
  mcpServerName: string;
  startupRecall: {
    enabled: boolean;
    queries: string[];
    tags: string[];
    tagMode: "any" | "all";
    limit: number;
    maxBytes: number;
    showStatus: boolean;
    timeoutMs: number;
  };
  turnRecall: {
    enabled: boolean;
    limit: number;
    maxBytes: number;
    contextTypes: MemoryType[];
    expandRelations: boolean;
    expandEntities: boolean;
    timeoutMs: number;
  };
  projectDetection: {
    enabled: boolean;
    folderTags: Record<string, string[]>;
    gitRepoToTag: Record<string, string>;
  };
  projectOverrides?: Record<string, ProjectRecallOverride>;
  writePolicy: {
    mode: "off" | "propose" | "safe-auto" | "confirm-all";
    autoWriteCategories: string[];
    confirmCategories: string[];
    blockedCategories: string[];
    defaultSource: string;
    alwaysTag: string[];
    minImportanceToWrite: number;
    dedupeBeforeWrite: boolean;
    dedupeLimit: number;
    dedupeMinScore: number;
  };
  behavior: {
    displayRecall: "full" | "summary" | "hidden";
    maxContentLength: number;
    preferredContentLength: number;
  };
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export const DEFAULT_CONFIG: AutoMemConfig = {
  mcpServerName: "automem",
  startupRecall: {
    enabled: true,
    queries: ["user preferences working style environment"],
    tags: [],
    tagMode: "any",
    limit: 8,
    maxBytes: 6000,
    showStatus: true,
    // Bound startup recall so an unreachable sidecar can't stall session start
    // for the full 30s MCP timeout per query.
    timeoutMs: 15000,
  },
  turnRecall: {
    enabled: true,
    limit: 6,
    maxBytes: 4000,
    contextTypes: ["Preference", "Decision", "Pattern", "Insight", "Context"],
    expandRelations: true,
    expandEntities: true,
    // Turn recall is best-effort enrichment on the prompt hot path; bound it
    // tightly so a slow/stalled sidecar can't block every prompt for the full
    // 30s MCP timeout. Recall failure degrades gracefully to no injection.
    timeoutMs: 8000,
  },
  projectDetection: {
    enabled: true,
    folderTags: {},
    gitRepoToTag: {},
  },
  writePolicy: {
    mode: "safe-auto",
    autoWriteCategories: ["technical-decision", "agent-pattern", "bug-fix", "tooling-lesson"],
    confirmCategories: ["personal", "financial", "private", "identity"],
    blockedCategories: ["secret", "credential", "api-key", "raw-transcript"],
    defaultSource: "pi-session",
    alwaysTag: ["source:pi"],
    minImportanceToWrite: 0.7,
    dedupeBeforeWrite: true,
    dedupeLimit: 3,
    // Only warn DUPLICATE_DETECTED when recall similarity is at least this high.
    // AutoMem recall returns the nearest memory regardless of closeness, so
    // without a floor a brand-new memory gets flagged as a dup of something
    // loosely related. Scoreless results (some AutoMem text formats omit score)
    // bypass the floor and keep the prior warn-on-any-match behavior.
    dedupeMinScore: 0.85,
  },
  behavior: {
    displayRecall: "summary",
    maxContentLength: 2000,
    preferredContentLength: 500,
  },
};

// ---------------------------------------------------------------------------
// Config path resolution
// ---------------------------------------------------------------------------

export function resolveConfigPath(): string {
  const envPath = process.env.AUTOMEM_CONFIG_PATH;
  if (envPath) return resolve(envPath);
  return resolve(homedir(), ".pi", "agent", "automem.json");
}

// ---------------------------------------------------------------------------
// Env-var interpolation
// ---------------------------------------------------------------------------

export function resolveEnvVars(value: string): string {
  return value.replace(/\$\{([^}]+)\}/g, function(_match: string, name: string) {
    const v = process.env[name];
    if (v === undefined) {
      console.warn('[automem] env var "' + name + '" referenced in config but not set');
      return "";
    }
    return v;
  });
}

// ---------------------------------------------------------------------------
// Deep merge
// ---------------------------------------------------------------------------

function deepMerge(base: any, override: any): any {
  const result = Object.assign({}, base);
  const keys = Object.keys(override);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    // Never merge prototype-mutating keys from an untrusted config file.
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const bVal = (base as any)[key];
    const oVal = override[key];
    if (
      oVal !== undefined &&
      typeof oVal === "object" &&
      oVal !== null &&
      !Array.isArray(oVal) &&
      typeof bVal === "object" &&
      bVal !== null &&
      !Array.isArray(bVal)
    ) {
      (result as any)[key] = deepMerge(bVal, oVal);
    } else if (oVal !== undefined) {
      (result as any)[key] = oVal;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Load + validate
// ---------------------------------------------------------------------------

/** The user has a config we can't use, and it may restrict recall or writes:
 *  do neither until the config loads. */
function defaultsWithMemoryOff(problem: string): AutoMemConfig {
  console.error("[automem] " + problem + ". Automatic recall, memory writes and links are off until it is fixed.");
  const config = structuredClone(DEFAULT_CONFIG);
  config.writePolicy.mode = "off";
  config.startupRecall.enabled = false;
  config.turnRecall.enabled = false;
  return config;
}

const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

const isTextList = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === "string");

/** Name the first setting whose type differs from its default's. "turnRecall": false
 *  or "enabled": "false" means off, so it must not end up as on. */
function wrongType(value: any, fallback: any, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (isObject(fallback)) {
    if (!isObject(value)) return name;
    return Object.keys(fallback).map(k => wrongType(value[k], fallback[k], name + "." + k)).find(Boolean);
  }
  const ok = Array.isArray(fallback)
    ? isTextList(value)
    : typeof value === typeof fallback;
  return ok ? undefined : name;
}

function findWrongType(raw: any): string | undefined {
  for (const section of ["startupRecall", "turnRecall", "projectDetection", "writePolicy", "behavior"] as const) {
    const found = wrongType(raw[section], DEFAULT_CONFIG[section], section);
    if (found) return found;
  }
  // The two maps default to {}, so check their entries here.
  if (!Object.values(raw.projectDetection?.folderTags ?? {}).every(isTextList)) return "projectDetection.folderTags";
  if (!Object.values(raw.projectDetection?.gitRepoToTag ?? {}).every(v => typeof v === "string")) return "projectDetection.gitRepoToTag";
  if (raw.mcpServerName !== undefined && !(typeof raw.mcpServerName === "string" && raw.mcpServerName.trim())) return "mcpServerName";
  if (raw.projectOverrides === undefined) return undefined;
  if (!isObject(raw.projectOverrides)) return "projectOverrides";
  return Object.values(raw.projectOverrides).map(o => wrongType(o ?? null, DEFAULT_CONFIG.turnRecall, "projectOverrides")).find(Boolean);
}

export function loadConfig(): AutoMemConfig {
  const configPath = resolveConfigPath();

  let raw: any;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (err: any) {
    if (err?.code === "ENOENT" && !process.env.AUTOMEM_CONFIG_PATH) {
      console.log("[automem] no config at " + configPath + ", using defaults");
      return structuredClone(DEFAULT_CONFIG);
    }
    // JSON.parse errors quote the file, so name the problem without the text.
    return defaultsWithMemoryOff("could not " + (err?.code ? "read" : "parse") + " config at " + configPath + (err?.code ? " (" + err.code + ")" : ""));
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaultsWithMemoryOff("config at " + configPath + " must be a JSON object");
  }
  const problem = findWrongType(raw);
  if (problem) return defaultsWithMemoryOff(problem + " in " + configPath + " has the wrong type");

  // Merge onto a fresh clone so non-overridden nested objects are never aliased
  // to (or mutated in) the shared DEFAULT_CONFIG singleton by the clamps below.
  const config = deepMerge(structuredClone(DEFAULT_CONFIG), raw) as AutoMemConfig;

  if (config.startupRecall.limit < 1 || config.startupRecall.limit > 20) {
    console.warn("[automem] startupRecall.limit out of range (1-20), clamping to 8");
    config.startupRecall.limit = 8;
  }
  if (config.turnRecall.limit < 1 || config.turnRecall.limit > 20) {
    console.warn("[automem] turnRecall.limit out of range (1-20), clamping to 6");
    config.turnRecall.limit = 6;
  }

  const validDisplayModes = ["full", "summary", "hidden"];
  if (!validDisplayModes.includes(config.behavior.displayRecall)) {
    console.warn("[automem] unknown behavior.displayRecall \"" + config.behavior.displayRecall + "\", valid values: full, summary, hidden. Defaulting to \"summary\"");
    config.behavior.displayRecall = "summary";
  }

  const validWriteModes = ["off", "propose", "safe-auto", "confirm-all"];
  if (!validWriteModes.includes(config.writePolicy.mode)) {
    console.warn("[automem] unknown writePolicy.mode \"" + config.writePolicy.mode + "\", valid values: off, propose, safe-auto, confirm-all. Defaulting to \"propose\"");
    config.writePolicy.mode = "propose";
  }

  return config;
}
