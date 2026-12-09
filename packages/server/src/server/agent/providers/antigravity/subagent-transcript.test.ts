import { appendFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  AgyTranscriptTail,
  isAgyConversationId,
  parseAgySubagentCreation,
  type AgyTranscriptStep,
} from "./subagent-transcript.js";

const CHILD_ID = "288be27f-d86b-4a37-a047-9ee76d94c513";
const OTHER_ID = "1f9952c5-c18e-4e08-8595-d57b78cd3c33";
const directoryLink = process.platform === "win32" ? "junction" : "dir";

function logDir(conversationDir: string): string {
  return join(conversationDir, ".system_generated", "logs");
}

function row(index: number, fields: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ step_index: index, type: "PLANNER_RESPONSE", ...fields })}\n`;
}

describe("parseAgySubagentCreation", () => {
  test("accepts structured, JSON, and native tool output without using its URI", () => {
    const descriptor = { conversationId: CHILD_ID, logAbsoluteUri: "file:///unrelated/transcript" };
    const json = JSON.stringify(descriptor, null, 2);
    expect(parseAgySubagentCreation(descriptor)).toBe(CHILD_ID);
    expect(parseAgySubagentCreation(json)).toBe(CHILD_ID);
    expect(parseAgySubagentCreation(`Created the following subagent: ${json}`)).toBe(CHILD_ID);
    expect(
      parseAgySubagentCreation(
        `Created At: 2026-12-05T01:30:18Z\r\nCompleted At: 2026-12-05T01:30:19Z\r\n\r\nCreated the following subagent:\r\n${json}`,
      ),
    ).toBe(CHILD_ID);
    expect(parseAgySubagentCreation(`Tool stdout reported: ${json}`)).toBeUndefined();
    expect(
      parseAgySubagentCreation(`Created the following subagent:\n${json}\nextra`),
    ).toBeUndefined();
    expect(parseAgySubagentCreation({ logAbsoluteUri: `file:///${CHILD_ID}` })).toBeUndefined();
    for (const id of [`../${CHILD_ID}`, `..\\${CHILD_ID}`, `${CHILD_ID}\n`, null, 1]) {
      expect(isAgyConversationId(id)).toBe(false);
      expect(parseAgySubagentCreation({ conversationId: id })).toBeUndefined();
    }
  });
});

describe("AgyTranscriptTail", () => {
  let root: string;
  let brain: string;
  let logs: string;
  let compact: string;
  let full: string;
  let observed: AgyTranscriptStep[];
  const record = (step: AgyTranscriptStep) => observed.push(step);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "omp-agy-transcript-"));
    brain = join(root, "brain");
    logs = logDir(join(brain, CHILD_ID));
    compact = join(logs, "transcript.jsonl");
    full = join(logs, "transcript_full.jsonl");
    observed = [];
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("waits for files, completes split UTF-8 rows, and skips corrupt rows in place", async () => {
    const tail = new AgyTranscriptTail(brain, CHILD_ID);
    expect(await tail.read(record)).toBe(false);
    await mkdir(logs, { recursive: true });
    const line = Buffer.from(
      row(3, {
        created_at: "2026-12-05T01:30:18Z",
        status: "DONE",
        model: "test-model",
        thinking: "Inspecting tool output",
        content: "Processing 🙂",
        tool_calls: [
          { name: "run_command", args: { CommandLine: '"git status"' } },
          { name: "invoke_subagent", args: { Role: '"Reviewer"', TypeName: '"self"' } },
        ],
      }).replace(/\n$/, "\r\n"),
    );
    const split = line.indexOf("🙂") + 1;
    await writeFile(compact, line.subarray(0, split));
    expect(await tail.read(record)).toBe(false);
    expect(observed).toEqual([]);

    await appendFile(compact, line.subarray(split));
    const badUtf8 = Buffer.from(row(4, { content: "§" }));
    badUtf8[badUtf8.indexOf("§")] = 0xff;
    await appendFile(compact, badUtf8);
    await appendFile(
      compact,
      `{broken}\n${row(5, { tool_calls: [null, { name: "invoke_subagent" }] })}`,
    );
    await appendFile(compact, row(6, { type: "GENERIC", status: "ERROR", error: "Tool failed" }));
    expect(await tail.read(record)).toBe(false);
    expect(await tail.read(record)).toBe(false);
    expect(observed).toEqual([
      {
        index: 3,
        type: "PLANNER_RESPONSE",
        timestamp: "2026-12-05T01:30:18Z",
        status: "DONE",
        model: "test-model",
        thinking: "Inspecting tool output",
        content: "Processing 🙂",
        tools: [
          { name: "run_command", args: { CommandLine: "git status" } },
          { name: "invoke_subagent", args: { Role: "Reviewer", TypeName: "self" } },
        ],
      },
      { index: 6, type: "GENERIC", status: "ERROR", error: "Tool failed" },
    ]);
  });

  test("bounds each read, discards an oversized line, and resumes at the next newline", async () => {
    await mkdir(logs, { recursive: true });
    const content = "🙂".repeat(24 * 1024);
    await writeFile(compact, `${row(0, { content })}${" ".repeat(400 * 1024)}${row(1)}${row(2)}`);
    const tail = new AgyTranscriptTail(brain, CHILD_ID);
    expect(await tail.read(record)).toBe(true);
    expect(observed).toEqual([]);
    for (let i = 0; i < 16 && (await tail.read(record)); i++) {
      // Drain one bounded snapshot chunk at a time.
    }
    expect(observed.map((step) => step.index)).toEqual([0, 2]);
    expect(observed[0]?.content).toBe(content);
    expect(await tail.read(record)).toBe(false);
  });

  test("prefers compact, but pins the full edition if it was the only file", async () => {
    await mkdir(logs, { recursive: true });
    const args = { Role: '"Reviewer"', Enabled: true, Workspaces: ["/workspace"] };
    await writeFile(full, row(0, { tool_calls: [{ name: "invoke_subagent", args }] }));
    const fallback = new AgyTranscriptTail(brain, CHILD_ID);
    expect(await fallback.read(record)).toBe(false);
    expect(observed[0]?.tools).toEqual([{ name: "invoke_subagent", args }]);

    await writeFile(compact, row(0, { content: "Compact" }));
    await appendFile(full, row(1, { content: "Full only" }));
    expect(await fallback.read(record)).toBe(false);
    expect(observed.map((step) => step.index)).toEqual([0, 1]);
    expect(observed.at(-1)?.content).toBe("Full only");

    observed = [];
    const preferred = new AgyTranscriptTail(brain, CHILD_ID);
    expect(await preferred.read(record)).toBe(false);
    expect(observed.map((step) => step.content)).toEqual(["Compact"]);
  });

  test.each(["outside the brain", "another conversation inside the brain"])(
    "rejects a conversation link to %s",
    async (placement) => {
      const target = join(placement === "outside the brain" ? root : brain, OTHER_ID);
      const targetLogs = logDir(target);
      await mkdir(targetLogs, { recursive: true });
      await writeFile(join(targetLogs, "transcript.jsonl"), row(0, { content: "Wrong directory" }));
      await mkdir(brain, { recursive: true });
      await symlink(target, join(brain, CHILD_ID), directoryLink);
      expect(await new AgyTranscriptTail(brain, CHILD_ID).read(record)).toBe(false);
      expect(observed).toEqual([]);
    },
  );

  test("rejects traversal and a non-regular compact file rather than falling back", async () => {
    const outside = logDir(join(root, OTHER_ID));
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "transcript.jsonl"), row(0));
    await mkdir(compact, { recursive: true });
    await writeFile(full, row(1));
    expect(await new AgyTranscriptTail(brain, `../${OTHER_ID}`).read(record)).toBe(false);
    expect(await new AgyTranscriptTail(brain, CHILD_ID).read(record)).toBe(false);
    expect(observed).toEqual([]);
  });

  test.skipIf(process.platform === "win32")("rejects a final file symlink", async () => {
    await mkdir(logs, { recursive: true });
    await writeFile(full, row(0));
    await symlink(full, compact);
    expect(await new AgyTranscriptTail(brain, CHILD_ID).read(record)).toBe(false);
    expect(observed).toEqual([]);
  });

  test("does not splice an unseen replacement into a partially read log", async () => {
    await mkdir(logs, { recursive: true });
    const initial = row(0);
    await writeFile(compact, initial.slice(0, -2));
    const tail = new AgyTranscriptTail(brain, CHILD_ID);
    expect(await tail.read(record)).toBe(false);
    await rename(compact, join(logs, "original.jsonl"));
    await writeFile(compact, row(1));
    expect(await tail.read(record)).toBe(false);
    expect(observed).toEqual([]);
  });
});
