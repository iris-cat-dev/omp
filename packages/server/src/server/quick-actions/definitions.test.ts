import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isActionFile,
  isInvalidFile,
  resolveQuickActionMode,
} from "@omp-desktop/protocol/quick-actions";
import {
  deleteActionFile,
  isQuickActionError,
  listActionFiles,
  parseStrictQuickActionYaml,
  readActionFile,
  readActionSource,
  resolveQuickActionsWatchPath,
  saveActionFile,
} from "./definitions.js";

const tempDirs: string[] = [];

async function makeTempProject(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "omp-qa-defs-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await chmod(dir, 0o755).catch(() => undefined);
    await chmod(path.join(dir, ".agent"), 0o755).catch(() => undefined);
    await chmod(path.join(dir, ".agent", "actions"), 0o755).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

describe("parseStrictQuickActionYaml", () => {
  it("derives agent and fallback modes accurately", () => {
    const agent = parseStrictQuickActionYaml(
      "name: Review\nprompt: Review uncommitted changes\n",
    ).definition;
    expect(resolveQuickActionMode(agent)).toBe("agent");

    const singleCmd = parseStrictQuickActionYaml(
      "name: Check\ncommand: npm run typecheck\n",
    ).definition;
    expect(resolveQuickActionMode(singleCmd)).toBe("fallback");

    const multiStep = parseStrictQuickActionYaml(
      [
        "name: Pipeline",
        "steps:",
        "  - name: Lint",
        "    command: npm run lint",
        "  - name: Build",
        "    command: npm run build",
        "prompt: Suggest a minimal fix",
      ].join("\n"),
    ).definition;
    expect(resolveQuickActionMode(multiStep)).toBe("fallback");
    expect(multiStep.steps).toHaveLength(2);
    expect(multiStep.prompt).toBe("Suggest a minimal fix");
  });

  it("rejects invalid field combinations and strict schema violations", () => {
    expect(() => parseStrictQuickActionYaml("name: Empty\n")).toThrow();
    expect(() =>
      parseStrictQuickActionYaml(
        "name: Both\ncommand: echo hi\nsteps:\n  - name: A\n    command: echo a\n",
      ),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml("name: Extra\nprompt: hi\nunknownField: true\n"),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml("name: ModelOnly\nprompt: hi\nmodel: sonnet\n"),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml(
        "name: ThinkingOnly\nprompt: hi\nthinkingOptionId: high\n",
      ),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml("name: BadOrder\nprompt: hi\norder: 1.5\n"),
    ).toThrow();
  });

  it("rejects multi-doc, anchors/aliases, merge keys, and duplicate keys", () => {
    expect(() =>
      parseStrictQuickActionYaml("name: First\nprompt: hi\n---\nname: Second\nprompt: bye\n"),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml("name: &n Review\ndescription: *n\nprompt: check\n"),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml("name: Base\n<<: { prompt: hi }\nprompt: override\n"),
    ).toThrow();
    expect(() =>
      parseStrictQuickActionYaml("name: First\nname: Second\nprompt: hi\n"),
    ).toThrow();
  });
});

describe("quick actions file engine", () => {
  it("lists empty when .agent/actions is missing and resolves watchPath to nearest safe ancestor", async () => {
    const root = await makeTempProject();
    expect(await listActionFiles(root)).toEqual([]);
    expect(await resolveQuickActionsWatchPath(root)).toBe(".");

    await mkdir(path.join(root, ".agent"), { recursive: true });
    expect(await resolveQuickActionsWatchPath(root)).toBe(".agent");

    await mkdir(path.join(root, ".agent", "actions"), { recursive: true });
    expect(await resolveQuickActionsWatchPath(root)).toBe(".agent/actions");
  });

  it("sorts valid actions by order then id and isolates broken YAML files", async () => {
    const root = await makeTempProject();
    const actionsDir = path.join(root, ".agent", "actions");
    await mkdir(actionsDir, { recursive: true });

    await writeFile(
      path.join(actionsDir, "zebra.yaml"),
      "name: Zebra\ncommand: echo z\n",
      "utf8",
    );
    await writeFile(
      path.join(actionsDir, "alpha.yaml"),
      "name: Alpha\norder: -1\nprompt: review\n",
      "utf8",
    );
    await writeFile(
      path.join(actionsDir, "beta.yaml"),
      "name: Beta\ncommand: echo b\n",
      "utf8",
    );
    await writeFile(
      path.join(actionsDir, "broken.yaml"),
      "name: [unclosed\n",
      "utf8",
    );
    // Ignored files: .yml, subdirectories, invalid filenames
    await writeFile(path.join(actionsDir, "ignored.yml"), "name: Ignored\nprompt: no\n", "utf8");
    await mkdir(path.join(actionsDir, "nested.yaml"), { recursive: true });

    const entries = await listActionFiles(root);
    const valid = entries.filter(isActionFile);
    const invalid = entries.filter(isInvalidFile);

    expect(valid.map((f) => f.id)).toEqual(["alpha", "beta", "zebra"]);
    expect(invalid).toHaveLength(1);
    expect(invalid[0]?.id).toBe("broken");
    expect(invalid[0]?.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(invalid[0]?.error.length).toBeGreaterThan(0);
  });

  it("preserves comments on form saves and drops hidden fields when switching modes", async () => {
    const root = await makeTempProject();
    const actionsDir = path.join(root, ".agent", "actions");
    await mkdir(actionsDir, { recursive: true });

    const initialYaml = [
      "# Top comment preserved",
      "name: Project checks",
      "command: npm run typecheck",
      "prompt: Diagnose failures",
      "",
    ].join("\n");
    const created = await saveActionFile(root, "checks", { yaml: initialYaml }, null);

    // Switch from fallback to agent mode via structured definition save
    const updated = await saveActionFile(
      root,
      "checks",
      {
        definition: {
          name: "Code review",
          prompt: "Review uncommitted changes",
        },
      },
      created.revision,
    );
    expect(updated.revision).not.toBe(created.revision);

    const source = await readActionSource(root, "checks");
    expect(source.yaml).toContain("# Top comment preserved");
    expect(source.yaml).toContain("name: Code review");
    expect(source.yaml).not.toContain("command:");

    const parsed = await readActionFile(root, "checks");
    expect(resolveQuickActionMode(parsed.definition)).toBe("agent");
    expect(parsed.definition.command).toBeUndefined();
  });

  it("enforces exclusive create and optimistic concurrency revision checks", async () => {
    const root = await makeTempProject();
    const created = await saveActionFile(
      root,
      "verify",
      { definition: { name: "Verify", command: "echo ok" } },
      null,
    );

    // Duplicate create with expectedRevision: null fails with action_stale
    await expect(
      saveActionFile(
        root,
        "verify",
        { definition: { name: "Verify 2", command: "echo 2" } },
        null,
      ),
    ).rejects.toSatisfy((err: unknown) => isQuickActionError(err) && err.code === "action_stale");

    // Wrong expectedRevision fails with action_stale
    await expect(
      saveActionFile(
        root,
        "verify",
        { definition: { name: "Verify 3", command: "echo 3" } },
        "0".repeat(64),
      ),
    ).rejects.toSatisfy((err: unknown) => isQuickActionError(err) && err.code === "action_stale");

    // Stale delete fails
    await expect(
      deleteActionFile(root, "verify", "0".repeat(64)),
    ).rejects.toSatisfy((err: unknown) => isQuickActionError(err) && err.code === "action_stale");

    // Valid delete succeeds
    await deleteActionFile(root, "verify", created.revision);
    expect(await listActionFiles(root)).toEqual([]);
  });

  it("rejects reserved IDs, traversal IDs, oversized files, and symlinks", async () => {
    const root = await makeTempProject();
    const actionsDir = path.join(root, ".agent", "actions");
    await mkdir(actionsDir, { recursive: true });

    for (const badId of ["../escape", "a/b", "con", "NUL", "com1", ".hidden", ""]) {
      await expect(
        saveActionFile(root, badId, { definition: { name: "Bad", prompt: "hi" } }, null),
      ).rejects.toSatisfy(
        (err: unknown) => isQuickActionError(err) && err.code === "action_invalid",
      );
    }

    // Oversized file (> 64 KiB) listed as invalid with revision null
    const bigContent = `name: Huge\nprompt: "${"a".repeat(70 * 1024)}"\n`;
    await writeFile(path.join(actionsDir, "huge.yaml"), bigContent, "utf8");

    // Symlinked YAML file listed as invalid and rejected on direct read
    const outsideFile = path.join(root, "outside.yaml");
    await writeFile(outsideFile, "name: Outside\nprompt: secret\n", "utf8");
    await symlink(outsideFile, path.join(actionsDir, "linked.yaml"));

    const entries = await listActionFiles(root);
    const huge = entries.find((e) => e.id === "huge");
    const linked = entries.find((e) => e.id === "linked");
    expect(huge && isInvalidFile(huge)).toBe(true);
    expect(linked && isInvalidFile(linked)).toBe(true);

    await expect(readActionFile(root, "linked")).rejects.toSatisfy(
      (err: unknown) => isQuickActionError(err) && err.code === "action_denied",
    );

    // Symlinked .agent/actions directory is rejected cleanly
    const root2 = await makeTempProject();
    const realTarget = await makeTempProject();
    await mkdir(path.join(root2, ".agent"), { recursive: true });
    await symlink(realTarget, path.join(root2, ".agent", "actions"));
    expect((await lstat(path.join(root2, ".agent", "actions"))).isSymbolicLink()).toBe(true);

    await expect(listActionFiles(root2)).rejects.toSatisfy(
      (err: unknown) => isQuickActionError(err) && err.code === "action_denied",
    );
    expect(await resolveQuickActionsWatchPath(root2)).toBe(".agent");
  });

  it("reports unreadable permissions instead of silently returning empty", async () => {
    if (process.getuid?.() === 0) return;
    const root = await makeTempProject();
    const actionsDir = path.join(root, ".agent", "actions");
    await mkdir(actionsDir, { recursive: true });
    await chmod(actionsDir, 0o000);

    await expect(listActionFiles(root)).rejects.toSatisfy(
      (err: unknown) => isQuickActionError(err) && err.code === "action_denied",
    );
  });
});
