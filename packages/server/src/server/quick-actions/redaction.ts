import type { QuickActionDefinition } from "@omp-desktop/protocol/quick-actions";
import { redactDiagnostic } from "../session/daemon/diagnostics.js";

const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_END_RE = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_FULL_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_UNCLOSED_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g;

const AUTH_SCHEME_RE =
  /((?:["'`\\]*)(?:authorization|proxy-authorization)(?:["'`\\]*)\s*[:=]\s*(?:["'`\\]*)(?:Bearer|Basic|Token)\s+)((?:\\.|[^"'\\\s,}`])+)/gi;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const BASIC_AUTH_RE = /\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi;
const KNOWN_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;

// Matches structured JSON/YAML/env/log key-value pairs including quoted keys, escaped JSON quotes,
// camelCase/snake_case/kebab-case sensitive key names, and quoted or bare values.
const SENSITIVE_KEY_NAME =
  "(?:[A-Za-z0-9_.-]*(?:password|passwd|token|secret|authorization|api[-_]?key|private[-_]?key|access[-_]?key|credential|cookie|daemonPublicKeyB64|relayKey)[A-Za-z0-9_.-]*)";
const ESCAPED_QUOTED_KV_RE = new RegExp(
  `(\\\\"${SENSITIVE_KEY_NAME}\\\\"\\s*[:=]\\s*\\\\")(?:\\\\\\\\.|[^"\\\\\\r\\n])*(\\\\")`,
  "gi",
);
const DOUBLE_QUOTED_KV_RE = new RegExp(
  `(["']?${SENSITIVE_KEY_NAME}["']?\\s*[:=]\\s*")(?:\\\\.|[^"\\\\\\r\\n])*(")`,
  "gi",
);
const SINGLE_QUOTED_KV_RE = new RegExp(
  `(["']?${SENSITIVE_KEY_NAME}["']?\\s*[:=]\\s*')(?:\\\\.|[^'\\\\\\r\\n])*(')`,
  "gi",
);
const BARE_QUOTED_KEY_KV_RE = new RegExp(
  `(["']${SENSITIVE_KEY_NAME}["']\\s*[:=]\\s*)(?!null\\b|true\\b|false\\b|\\{|\\[)([^\\s,}"'\\]\\r\\n]+)`,
  "gi",
);
const BARE_UNQUOTED_KEY_KV_RE = new RegExp(
  `(\\b${SENSITIVE_KEY_NAME}\\s*[:=]\\s*)(?!null\\b|true\\b|false\\b|\\{|\\[|"|')([^\\s,}"'\\]\\r\\n]+)`,
  "gi",
);

const SENSITIVE_PREFIX_HINT_RE =
  /(?:-----BEGIN|Bearer\s|Basic\s|\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA)|(?:password|passwd|token|secret|authorization|api[-_]?key|private[-_]?key|access[-_]?key|credential|cookie|daemonPublicKeyB64|relayKey)["'`\\]*\s*[:=]|paseo:\/\/)/i;

const MAX_PENDING_LINE_BYTES = 16 * 1024;
const SAFE_TAIL_OVERLAP_CHARS = 96;

export function redactQuickActionText(value: string): string {
  if (!value) return value;

  let redacted = value
    .replace(PEM_FULL_RE, "[redacted private key]")
    .replace(PEM_UNCLOSED_RE, "[redacted private key]")
    .replace(AUTH_SCHEME_RE, "$1[redacted]")
    .replace(BEARER_RE, "$1[redacted]")
    .replace(BASIC_AUTH_RE, "$1[redacted]")
    .replace(KNOWN_TOKEN_RE, "[redacted]")
    .replace(ESCAPED_QUOTED_KV_RE, "$1[redacted]$2")
    .replace(DOUBLE_QUOTED_KV_RE, "$1[redacted]$2")
    .replace(SINGLE_QUOTED_KV_RE, "$1[redacted]$2")
    .replace(BARE_QUOTED_KEY_KV_RE, "$1[redacted]")
    .replace(BARE_UNQUOTED_KEY_KV_RE, "$1[redacted]");

  redacted = redactDiagnostic(redacted);
  return redacted;
}

export function redactQuickActionDefinition(
  definition: QuickActionDefinition,
): QuickActionDefinition {
  return {
    ...definition,
    name: redactQuickActionText(definition.name),
    ...(definition.description !== undefined
      ? { description: redactQuickActionText(definition.description) }
      : {}),
    ...(definition.command !== undefined
      ? { command: redactQuickActionText(definition.command) }
      : {}),
    ...(definition.steps !== undefined
      ? {
          steps: definition.steps.map((step) => ({
            name: redactQuickActionText(step.name),
            command: redactQuickActionText(step.command),
          })),
        }
      : {}),
    ...(definition.prompt !== undefined
      ? { prompt: redactQuickActionText(definition.prompt) }
      : {}),
  };
}

/**
 * Per-stream incremental redactor that handles secrets split across chunk boundaries,
 * multi-line PEM private keys, and oversize unclosed sensitive segments.
 */
export class StreamingQuickActionRedactor {
  private pending = "";
  private inPrivateKey = false;
  private skippingOversizeSensitiveLine = false;
  private emittedOversizeNotice = false;

  push(chunk: string): string {
    if (!chunk) return "";

    let input = chunk;
    const output: string[] = [];

    if (this.skippingOversizeSensitiveLine) {
      const nlIdx = input.indexOf("\n");
      if (nlIdx === -1) {
        return "";
      }
      this.skippingOversizeSensitiveLine = false;
      this.emittedOversizeNotice = false;
      output.push("\n");
      input = input.slice(nlIdx + 1);
    }

    this.pending += input;

    while (this.pending.length > 0) {
      if (this.inPrivateKey) {
        const endMatch = PEM_END_RE.exec(this.pending);
        if (endMatch) {
          const afterEnd = endMatch.index + endMatch[0].length;
          this.pending = this.pending.slice(afterEnd);
          this.inPrivateKey = false;
          output.push("[redacted private key]");
          continue;
        }
        // Keep only a small tail so a split END marker across chunks is still detected,
        // discarding the body to bound memory on huge/unclosed key blocks.
        if (this.pending.length > SAFE_TAIL_OVERLAP_CHARS) {
          this.pending = this.pending.slice(-SAFE_TAIL_OVERLAP_CHARS);
        }
        break;
      }

      const beginMatch = PEM_BEGIN_RE.exec(this.pending);
      if (beginMatch) {
        const before = this.pending.slice(0, beginMatch.index);
        if (before) {
          output.push(redactQuickActionText(before));
        }
        this.pending = this.pending.slice(beginMatch.index + beginMatch[0].length);
        this.inPrivateKey = true;
        continue;
      }

      const nlIdx = this.pending.indexOf("\n");
      if (nlIdx !== -1) {
        const line = this.pending.slice(0, nlIdx + 1);
        this.pending = this.pending.slice(nlIdx + 1);
        output.push(redactQuickActionText(line));
        continue;
      }

      // No newline yet; check if buffer grew beyond limit.
      if (Buffer.byteLength(this.pending, "utf8") >= MAX_PENDING_LINE_BYTES) {
        if (SENSITIVE_PREFIX_HINT_RE.test(this.pending)) {
          if (!this.emittedOversizeNotice) {
            output.push("[redacted sensitive segment]");
            this.emittedOversizeNotice = true;
          }
          this.pending = "";
          this.skippingOversizeSensitiveLine = true;
          break;
        }
        // Safe non-sensitive long line: emit prefix while keeping overlap tail for boundary detection.
        const cutAt = Math.max(0, this.pending.length - SAFE_TAIL_OVERLAP_CHARS);
        if (cutAt > 0) {
          const safePrefix = this.pending.slice(0, cutAt);
          this.pending = this.pending.slice(cutAt);
          output.push(redactQuickActionText(safePrefix));
        }
      }
      break;
    }

    return output.join("");
  }

  flush(): string {
    const output: string[] = [];
    if (this.inPrivateKey) {
      this.inPrivateKey = false;
      this.pending = "";
      output.push("[redacted private key]");
    } else if (this.pending.length > 0) {
      output.push(redactQuickActionText(this.pending));
      this.pending = "";
    }
    this.skippingOversizeSensitiveLine = false;
    this.emittedOversizeNotice = false;
    return output.join("");
  }
}
