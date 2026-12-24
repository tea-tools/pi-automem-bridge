export interface SecretFinding {
  kind: string;
  match: string;
}

const SECRET_PATTERNS: Array<{ kind: string; regex: RegExp }> = [
  { kind: "private-key", regex: /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/i },
  { kind: "bearer-token", regex: /(?<![A-Za-z0-9])Authorization["'\\]*\s*[:=]\s*["'\\]*Bearer\s+[A-Za-z0-9._~+\/-]+=*|(?<![A-Za-z0-9])Bearer\s+(?:(?=[A-Za-z0-9._~+\/-]*\d)[A-Za-z0-9._~+\/-]{8,}|[A-Za-z0-9._~+\/-]{16,})=*/i },
  { kind: "github-token", regex: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { kind: "openai-key", regex: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}\b/ },
  { kind: "aws-access-key", regex: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/ },
  { kind: "aws-secret-key", regex: /(?<![A-Za-z0-9])AWS_SECRET_ACCESS_KEY["'\\]*\s*[:=]\s*["'\\]*[^\s'"]{20,}/i },
  // password_2=… or db_password=…, but not design_token_name: before the word, it must end the name.
  { kind: "secret-assignment", regex: /(?:\b(?:api[_-]?key|token|secret|password|passwd|credential)[_a-z0-9]*|(?<![A-Za-z0-9_])[A-Za-z0-9_]*_(?:api[_-]?key|token|secret|password|passwd|credential)(?:_?\d+)?)["'\\]*\s*[:=]\s*["'\\]*[^\s'"]{20,}/i },
  { kind: "connection-string", regex: /(?<![A-Za-z0-9])(?:postgres|mysql|mongodb|redis):\/\/[^\s]+/i },
  // PII — keep these conservative (very low false-positive) since a finding blocks the write.
  { kind: "pii-ssn", regex: /\b\d{3}-\d{2}-\d{4}\b/ },
  { kind: "pii-email", regex: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
];

export function scanForSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const pattern of SECRET_PATTERNS) {
    const match = text.match(pattern.regex);
    if (match && match[0]) {
      findings.push({ kind: pattern.kind, match: redact(match[0]) });
    }
  }
  return findings;
}

/**
 * Scan every key and string inside a value separately, so neighbouring fields
 * can't combine into a false match and JSON escaping can't hide a real one.
 */
export function scanDeep(value: unknown, key = ""): SecretFinding[] {
  if (value === undefined || value === null) return [];
  const findings = typeof value === "object"
    ? Object.entries(value).flatMap(([k, v]) =>
      Array.isArray(value) ? scanDeep(v, key) : [...scanForSecrets(k), ...scanDeep(v, k)])
    : scanForSecrets(key ? key + ": " + value : String(value));
  return findings.filter((f, i) => findings.findIndex(other => other.kind === f.kind) === i);
}

function redact(_value: string): string {
  // Never reveal any portion of a detected secret/PII. Even a 6-char prefix can
  // be sensitive, and these findings surface in thrown error messages and tool
  // `details`, so the match must be fully opaque.
  return "[redacted]";
}
