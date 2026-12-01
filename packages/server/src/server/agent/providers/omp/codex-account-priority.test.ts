import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { parse } from "yaml";
import {
  readOmpCodexAccountPriorities,
  updateOmpCodexAccountPriority,
} from "./codex-account-priority.js";

let directory: string;
let config: string;
const email = "shared@example.invalid";
const accounts = [
  { credentialId: 11, email, orgId: "personal" },
  { credentialId: 18, email, orgId: "team" },
];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "omp-codex-priority-"));
  config = join(directory, "config.yml");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("shares the native policy file without dropping quota protections or sibling workspace priorities", async () => {
  await writeFile(
    config,
    `auth:
  accountPolicies:
    - provider: openai-codex
      account: { email: ${email}, orgId: personal }
      reservePct: 30
    - provider: anthropic
      account: { email: ${email} }
      priority: 5
`,
  );
  await updateOmpCodexAccountPriority(directory, () => accounts, 11, -10);
  await updateOmpCodexAccountPriority(directory, () => accounts, 18, 60);
  expect(await readOmpCodexAccountPriorities(directory, accounts)).toEqual(
    new Map([
      [11, -10],
      [18, 60],
    ]),
  );

  await updateOmpCodexAccountPriority(directory, () => accounts, 11, null);
  expect(await readOmpCodexAccountPriorities(directory, accounts)).toEqual(new Map([[18, 60]]));
  expect(parse(await readFile(config, "utf8")).auth.accountPolicies).toEqual([
    { provider: "openai-codex", account: { email, orgId: "personal" }, reservePct: 30 },
    { provider: "anthropic", account: { email }, priority: 5 },
    { provider: "openai-codex", account: { email, orgId: "team" }, priority: 60 },
  ]);
});

test("does not turn an email-only policy into an ambiguous workspace preference", async () => {
  await writeFile(
    config,
    `auth:
  accountPolicies:
    - provider: openai-codex
      account: { email: ${email} }
      priority: 20
`,
  );
  await expect(updateOmpCodexAccountPriority(directory, () => accounts, 18, 60)).rejects.toThrow(
    /overlap/,
  );
  expect(await readOmpCodexAccountPriorities(directory, accounts)).toEqual(
    new Map([
      [11, 20],
      [18, 20],
    ]),
  );
});
