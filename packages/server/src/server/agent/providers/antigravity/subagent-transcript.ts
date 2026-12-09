import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";

const COMPACT_TRANSCRIPT = "transcript.jsonl";
const FULL_TRANSCRIPT = "transcript_full.jsonl";
const READ_BYTES = 64 * 1024;
const MAX_LINE_BYTES = 256 * 1024;
const OPEN_FLAGS =
  process.platform === "win32"
    ? constants.O_RDONLY
    : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const UTF8 = new TextDecoder("utf-8", { fatal: true });
const CONVERSATION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CREATION_PREFIX =
  /^(?:(?:Created At|Completed At):[^\r\n]*\r?\n\s*)*Created the following subagent:\s*/;

export interface AgyTranscriptStep {
  index: number;
  type: string;
  timestamp?: string;
  thinking?: string;
  content?: string;
  status?: string;
  error?: string;
  model?: string;
  tools?: { name: string; args?: Record<string, unknown> }[];
}

export function isAgyConversationId(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && CONVERSATION_ID.test(value);
}

export function parseAgySubagentCreation(value: unknown): string | undefined {
  if (typeof value === "string") {
    if (value.length > MAX_LINE_BYTES) return undefined;
    const json = value.trimStart().replace(CREATION_PREFIX, "");
    if (!json.startsWith("{")) return undefined;
    try {
      value = JSON.parse(json) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const id: unknown = Object.getOwnPropertyDescriptor(value, "conversationId")?.value;
  return isAgyConversationId(id) ? id : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseStep(bytes: Buffer, compact: boolean): AgyTranscriptStep | undefined {
  let raw: unknown;
  try {
    const json = UTF8.decode(bytes);
    if (!json.trimStart().startsWith("{")) return undefined;
    raw = JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const { step_index: index, type, tool_calls: calls } = row;
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return undefined;
  if (typeof type !== "string" || !type) return undefined;

  let tools: AgyTranscriptStep["tools"];
  if (Array.isArray(calls)) {
    tools = [];
    for (const call of calls as unknown[]) {
      // Tool results are positional; discarding a single call would shift all later results.
      if (!call || typeof call !== "object" || !("name" in call)) return undefined;
      if (typeof call.name !== "string" || !call.name) return undefined;
      const args = "args" in call ? call.args : undefined;
      const record =
        args && typeof args === "object" && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : undefined;
      if (compact && record) {
        // Compact journals JSON-encode argument values. Decode the string fields we
        // display, without misinterpreting literal quotes in ACP or full-journal arguments.
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "string" || !value.startsWith('"')) continue;
          try {
            const decoded: unknown = JSON.parse(value);
            if (typeof decoded === "string") record[key] = decoded;
          } catch {
            // The compact journal can truncate long values.
          }
        }
      }
      tools.push({ name: call.name, args: record });
    }
  }
  return {
    index,
    type,
    timestamp:
      typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at))
        ? row.created_at
        : undefined,
    thinking: asString(row.thinking),
    content: asString(row.content),
    status: asString(row.status),
    error: asString(row.error),
    model: asString(row.model),
    tools,
  };
}

type FileIdentity = Pick<BigIntStats, "dev" | "ino">;

interface TranscriptSource extends FileIdentity {
  name: string;
  file: string;
}

function sameFile(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

/** Reads only append-only native logs. One tail retains its chosen edition and file identity. */
export class AgyTranscriptTail {
  readonly #brainDir: string;
  readonly #conversationId: string | undefined;
  #source: TranscriptSource | undefined;
  #offset = 0;
  #partial: Buffer | undefined;
  #partialLength = 0;
  #discardLine = false;
  #reading = false;
  #truncated = false;

  constructor(brainDir: string, conversationId: string) {
    this.#brainDir = resolve(brainDir);
    this.#conversationId = isAgyConversationId(conversationId) ? conversationId : undefined;
  }

  /** Returns whether the current file snapshot has more bytes past this read's budget. */
  async read(onStep: (step: AgyTranscriptStep) => void): Promise<boolean> {
    if (!this.#conversationId || this.#reading || this.#truncated) return false;
    this.#reading = true;
    try {
      const result = await this.#readBytes(this.#conversationId);
      if (!result) return false;
      this.#consume(result.bytes, onStep);
      return result.more;
    } finally {
      this.#reading = false;
    }
  }

  async #readBytes(id: string): Promise<{ bytes: Buffer; more: boolean } | undefined> {
    let handle: FileHandle | undefined;
    try {
      const brain = await lstat(this.#brainDir, { bigint: true });
      if (!brain.isDirectory()) return undefined;
      const root = await realpath(this.#brainDir);
      if (root !== this.#brainDir && !sameFile(brain, await lstat(root, { bigint: true }))) {
        return undefined;
      }
      const logDir = join(root, id, ".system_generated", "logs");
      let name = this.#source?.name ?? COMPACT_TRANSCRIPT;
      let file = join(logDir, name);
      let before: BigIntStats;
      try {
        before = await lstat(file, { bigint: true });
      } catch (error) {
        // An inaccessible or unsafe compact file is not a reason to read another file.
        if (this.#source || (error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
        name = FULL_TRANSCRIPT;
        file = join(logDir, name);
        before = await lstat(file, { bigint: true });
      }
      if (!before.isFile()) return undefined;
      if (this.#source) {
        if (file !== this.#source.file || !sameFile(this.#source, before)) return undefined;
        if (before.size === BigInt(this.#offset)) return undefined;
      }
      if ((await realpath(file)) !== file) return undefined;

      handle = await open(file, OPEN_FLAGS);
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || !sameFile(before, opened)) return undefined;
      // O_NOFOLLOW only covers the final component and is unavailable on Windows.
      // Check the canonical path and descriptor identity again before reading any bytes.
      const current = await lstat(file, { bigint: true });
      if (!current.isFile() || !sameFile(opened, current) || (await realpath(file)) !== file) {
        return undefined;
      }
      this.#source ??= { name, file, dev: opened.dev, ino: opened.ino };
      const size = Number(opened.size);
      if (!Number.isSafeInteger(size)) return undefined;
      if (size < this.#offset) {
        // Don't splice an old partial row or replay a new file after a rewrite.
        this.#truncated = true;
        this.#partial = undefined;
        return undefined;
      }
      const available = size - this.#offset;
      if (available === 0) return undefined;
      const bytes = Buffer.allocUnsafe(Math.min(available, READ_BYTES));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, this.#offset);
      if (bytesRead === 0) return undefined;
      this.#offset += bytesRead;
      return { bytes: bytes.subarray(0, bytesRead), more: bytesRead < available };
    } catch {
      // The provider owns these files and may not have written them yet.
      return undefined;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  #consume(bytes: Buffer, onStep: (step: AgyTranscriptStep) => void): void {
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(0x0a, start);
      const end = newline === -1 ? bytes.length : newline;
      const length = this.#partialLength + end - start;
      let line: Buffer | undefined;
      if (!this.#discardLine && length > MAX_LINE_BYTES) {
        this.#partial = undefined;
        this.#partialLength = 0;
        this.#discardLine = true;
      }
      if (!this.#discardLine && length > 0) {
        if (newline !== -1 && this.#partialLength === 0) {
          line = bytes.subarray(start, end);
        } else {
          // Keep the partial bytes, not a decoded string: a UTF-8 character can cross reads.
          if (!this.#partial || this.#partial.length < length) {
            const buffer = Buffer.allocUnsafe(
              Math.min(MAX_LINE_BYTES, Math.max(length, this.#partialLength * 2)),
            );
            this.#partial?.copy(buffer, 0, 0, this.#partialLength);
            this.#partial = buffer;
          }
          bytes.copy(this.#partial, this.#partialLength, start, end);
          this.#partialLength = length;
          if (newline !== -1) line = this.#partial.subarray(0, length);
        }
      }
      if (newline === -1) break;
      this.#partial = undefined;
      this.#partialLength = 0;
      this.#discardLine = false;
      if (line) {
        const step = parseStep(line, this.#source?.name === COMPACT_TRANSCRIPT);
        if (step) onStep(step);
      }
      start = newline + 1;
    }
  }
}
