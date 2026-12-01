import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { Command } from "commander";
import type { CommandError, CommandOptions, ListResult, OutputSchema } from "../../output/index.js";
import { connectToDaemon } from "../../utils/client.js";

interface ImportResult {
  entry: number;
  status: "accepted" | "duplicate" | "failed";
  error?: string;
}

const schema: OutputSchema<ImportResult> = {
  idField: "entry",
  columns: [
    { header: "ENTRY", field: "entry" },
    { header: "STATUS", field: "status" },
    { header: "ERROR", field: "error" },
  ],
};

function parseEntries(input: string): { entries: unknown[]; skipBlankLines: boolean } {
  const trimmed = input.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return { entries: Array.isArray(parsed) ? parsed : [parsed], skipBlankLines: false };
    } catch {
      // JSON parser errors can quote part of the credential file.
      throw {
        code: "INVALID_INPUT",
        message: "Invalid JSON in the Codex import input",
      } satisfies CommandError;
    }
  }
  return { entries: input.split(/\r?\n/), skipBlankLines: true };
}

function readRefreshToken(entry: unknown): string | null {
  let value = entry;
  if (typeof entry === "object" && entry !== null && "tokens" in entry) {
    const { tokens } = entry;
    if (typeof tokens === "object" && tokens !== null && "refresh_token" in tokens) {
      value = tokens.refresh_token;
    }
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 8192 && !/[\s\p{Cc}]/u.test(trimmed)
    ? trimmed
    : null;
}

export async function runImportCodexCommand(
  file: string,
  options: CommandOptions,
  _command: Command,
): Promise<ListResult<ImportResult>> {
  if (file === "-" && process.stdin.isTTY) {
    throw {
      code: "INVALID_INPUT",
      message: "Provide a file path or pipe the input to stdin",
    } satisfies CommandError;
  }
  let input: string;
  try {
    input = file === "-" ? await text(process.stdin) : await readFile(file, "utf8");
  } catch {
    throw {
      code: "INPUT_READ_FAILED",
      message: "Could not read the Codex import input",
    } satisfies CommandError;
  }

  const results: ImportResult[] = [];
  const seen = new Set<string>();
  let client: DaemonClient | undefined;
  try {
    const { entries, skipBlankLines } = parseEntries(input);
    for (const [index, entry] of entries.entries()) {
      if (skipBlankLines && typeof entry === "string" && !entry.trim()) continue;
      const number = index + 1;
      const token = readRefreshToken(entry);
      if (!token) {
        results.push({ entry: number, status: "failed", error: "Invalid or missing refresh token" });
        continue;
      }
      if (seen.has(token)) {
        results.push({ entry: number, status: "duplicate" });
        continue;
      }
      seen.add(token);
      if (!client) {
        client = await connectToDaemon({ host: options.host });
        const management = await client.getOmpProviderManagement();
        if (!management.supportsCodexRefreshTokenImport) {
          throw {
            code: "IMPORT_UNAVAILABLE",
            message: "The selected daemon does not support Codex refresh token import",
          } satisfies CommandError;
        }
      }
      try {
        // Wait for the daemon before sending the next grant; it permits only one import at a time.
        await client.importOmpCodexRefreshToken(token);
        results.push({ entry: number, status: "accepted" });
      } catch {
        results.push({ entry: number, status: "failed", error: "Could not import refresh token" });
      }
    }
  } finally {
    await client?.close().catch(() => undefined);
  }
  if (results.length === 0) {
    throw { code: "INVALID_INPUT", message: "No Codex refresh tokens were provided" } satisfies CommandError;
  }
  if (results.some((result) => result.status === "failed")) process.exitCode = 1;
  return { type: "list", data: results, schema };
}
