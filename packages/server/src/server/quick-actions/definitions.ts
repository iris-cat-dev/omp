import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import deepEqual from "fast-deep-equal";
import {
  Document,
  Scalar,
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  parseAllDocuments,
  visit,
} from "yaml";
import {
  QUICK_ACTIONS_DIR_RELATIVE_PATH,
  QUICK_ACTIONS_DIR_SEGMENTS,
  QUICK_ACTION_FILE_EXTENSION,
  QUICK_ACTION_FILE_MAX_BYTES,
  QuickActionDefinitionSchema,
  isActionFile,
  isValidQuickActionId,
  type ActionFile,
  type ActionFileEntry,
  type InvalidFile,
  type QuickActionDefinition,
  type QuickActionErrorCode,
} from "@omp-desktop/protocol/quick-actions";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;

const QUICK_ACTION_DEFINITION_KEYS = [
  "name",
  "description",
  "order",
  "command",
  "steps",
  "prompt",
  "provider",
  "model",
  "thinkingOptionId",
] as const;

const pathWriteQueues = new Map<string, Promise<unknown>>();

export class QuickActionError extends Error {
  readonly code: QuickActionErrorCode;
  readonly currentRevision?: string | null;

  constructor(
    code: QuickActionErrorCode,
    message: string,
    options?: { currentRevision?: string | null },
  ) {
    super(message);
    this.name = "QuickActionError";
    this.code = code;
    if (options && "currentRevision" in options) {
      this.currentRevision = options.currentRevision;
    }
  }
}

export function isQuickActionError(error: unknown): error is QuickActionError {
  return error instanceof QuickActionError;
}

export function sha256Hex(content: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : undefined;
  }
  return undefined;
}

function isPermissionErrno(code: string | undefined): boolean {
  return code === "EACCES" || code === "EPERM";
}

function isSymlinkErrno(code: string | undefined): boolean {
  return code === "ELOOP" || code === "EMLINK";
}

async function serializeForPath<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = pathWriteQueues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  pathWriteQueues.set(key, tail);
  try {
    return await next;
  } finally {
    if (pathWriteQueues.get(key) === tail) {
      pathWriteQueues.delete(key);
    }
  }
}

function assertValidActionId(id: string): void {
  if (!isValidQuickActionId(id)) {
    throw new QuickActionError(
      "action_invalid",
      "Action ID must contain only Unicode letters, numbers, underscores, or hyphens, and cannot be a reserved name.",
    );
  }
}

async function resolveCanonicalRoot(root: string): Promise<string> {
  const resolved = path.resolve(root);
  try {
    const canonical = await fs.realpath(resolved);
    const st = await fs.stat(canonical);
    if (!st.isDirectory()) {
      throw new QuickActionError("action_denied", "Project root is not a directory.");
    }
    return canonical;
  } catch (error) {
    if (isQuickActionError(error)) throw error;
    const code = getErrnoCode(error);
    if (isPermissionErrno(code)) {
      throw new QuickActionError("action_denied", "Permission denied accessing project root.");
    }
    throw new QuickActionError("action_not_found", "Project root directory does not exist.");
  }
}

async function inspectSafeDirectorySegment(
  dirPath: string,
  displayName: string,
): Promise<"exists" | "missing"> {
  try {
    const st = await fs.lstat(dirPath);
    if (st.isSymbolicLink()) {
      throw new QuickActionError("action_denied", `${displayName} cannot be a symbolic link.`);
    }
    if (!st.isDirectory()) {
      throw new QuickActionError("action_invalid", `${displayName} must be a directory.`);
    }
    return "exists";
  } catch (error) {
    if (isQuickActionError(error)) throw error;
    const code = getErrnoCode(error);
    if (code === "ENOENT") {
      return "missing";
    }
    if (isPermissionErrno(code)) {
      throw new QuickActionError("action_denied", `Permission denied accessing ${displayName}.`);
    }
    throw new QuickActionError("action_failed", `Failed to inspect ${displayName}.`);
  }
}

async function inspectActionsDirectory(
  canonicalRoot: string,
): Promise<{ dirPath: string; exists: boolean }> {
  const agentDir = path.join(canonicalRoot, QUICK_ACTIONS_DIR_SEGMENTS[0]);
  const agentState = await inspectSafeDirectorySegment(agentDir, ".agent");
  const actionsDir = path.join(agentDir, QUICK_ACTIONS_DIR_SEGMENTS[1]);
  if (agentState === "missing") {
    return { dirPath: actionsDir, exists: false };
  }
  const actionsState = await inspectSafeDirectorySegment(actionsDir, QUICK_ACTIONS_DIR_RELATIVE_PATH);
  return { dirPath: actionsDir, exists: actionsState === "exists" };
}

async function ensureSafeActionsDirectory(canonicalRoot: string): Promise<string> {
  let current = canonicalRoot;
  let display = "";
  for (const segment of QUICK_ACTIONS_DIR_SEGMENTS) {
    current = path.join(current, segment);
    display = display ? `${display}/${segment}` : segment;
    const state = await inspectSafeDirectorySegment(current, display);
    if (state === "missing") {
      try {
        await fs.mkdir(current);
      } catch (error) {
        const code = getErrnoCode(error);
        if (code === "EEXIST") {
          await inspectSafeDirectorySegment(current, display);
        } else if (isPermissionErrno(code)) {
          throw new QuickActionError("action_denied", `Permission denied creating ${display}.`);
        } else {
          throw new QuickActionError("action_failed", `Failed to create ${display}.`);
        }
      }
      // Verify the newly created path isn't a symlink via race
      await inspectSafeDirectorySegment(current, display);
    }
  }
  return current;
}

async function readSafeActionBytes(
  filePath: string,
  fileName: string,
): Promise<{ bytes: Buffer; revision: string; source: string }> {
  let lstatResult;
  try {
    lstatResult = await fs.lstat(filePath);
  } catch (error) {
    const code = getErrnoCode(error);
    if (code === "ENOENT") {
      throw new QuickActionError("action_not_found", `Action file '${fileName}' was not found.`);
    }
    if (isPermissionErrno(code)) {
      throw new QuickActionError(
        "action_denied",
        `Permission denied reading action file '${fileName}'.`,
      );
    }
    throw new QuickActionError("action_failed", `Failed to stat action file '${fileName}'.`);
  }

  if (lstatResult.isSymbolicLink()) {
    throw new QuickActionError(
      "action_denied",
      `Action file '${fileName}' cannot be a symbolic link.`,
    );
  }
  if (!lstatResult.isFile()) {
    throw new QuickActionError(
      "action_denied",
      `Action file '${fileName}' must be a regular file.`,
    );
  }
  if (lstatResult.size > QUICK_ACTION_FILE_MAX_BYTES) {
    throw new QuickActionError(
      "action_invalid",
      `${fileName}: file exceeds the ${QUICK_ACTION_FILE_MAX_BYTES / 1024} KiB size limit.`,
    );
  }

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, fsConstants.O_RDONLY | NOFOLLOW_FLAG);
    const fstat = await handle.stat();
    if (!fstat.isFile()) {
      throw new QuickActionError(
        "action_denied",
        `Action file '${fileName}' must be a regular file.`,
      );
    }
    if (fstat.size > QUICK_ACTION_FILE_MAX_BYTES) {
      throw new QuickActionError(
        "action_invalid",
        `${fileName}: file exceeds the ${QUICK_ACTION_FILE_MAX_BYTES / 1024} KiB size limit.`,
      );
    }

    const buf = Buffer.allocUnsafe(QUICK_ACTION_FILE_MAX_BYTES + 1);
    let totalRead = 0;
    while (totalRead < buf.length) {
      const { bytesRead } = await handle.read(buf, totalRead, buf.length - totalRead, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    if (totalRead > QUICK_ACTION_FILE_MAX_BYTES) {
      throw new QuickActionError(
        "action_invalid",
        `${fileName}: file exceeds the ${QUICK_ACTION_FILE_MAX_BYTES / 1024} KiB size limit.`,
      );
    }
    const bytes = buf.subarray(0, totalRead);
    const revision = sha256Hex(bytes);
    let source: string;
    try {
      source = UTF8_DECODER.decode(bytes);
    } catch {
      throw new QuickActionError("action_invalid", `${fileName}: file must be valid UTF-8 text.`);
    }
    return { bytes, revision, source };
  } catch (error) {
    if (isQuickActionError(error)) throw error;
    const code = getErrnoCode(error);
    if (code === "ENOENT") {
      throw new QuickActionError("action_not_found", `Action file '${fileName}' was not found.`);
    }
    if (isSymlinkErrno(code) || isPermissionErrno(code)) {
      throw new QuickActionError(
        "action_denied",
        `Cannot safely open action file '${fileName}'.`,
      );
    }
    throw new QuickActionError("action_failed", `Failed to read action file '${fileName}'.`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function cleanDefinition(def: QuickActionDefinition): QuickActionDefinition {
  const cleaned: QuickActionDefinition = {
    name: def.name,
  };
  if (def.description !== undefined) cleaned.description = def.description;
  if (def.order !== undefined) cleaned.order = def.order;
  if (def.command !== undefined) cleaned.command = def.command;
  if (def.steps !== undefined) {
    cleaned.steps = def.steps.map((step) => ({ name: step.name, command: step.command }));
  }
  if (def.prompt !== undefined) cleaned.prompt = def.prompt;
  if (def.provider !== undefined) cleaned.provider = def.provider;
  if (def.model !== undefined) cleaned.model = def.model;
  if (def.thinkingOptionId !== undefined) cleaned.thinkingOptionId = def.thinkingOptionId;
  return cleaned;
}

function formatZodPath(issuePath: PropertyKey[]): string {
  if (issuePath.length === 0) return "root";
  let result = "";
  for (const segment of issuePath) {
    if (typeof segment === "number") {
      result += `[${segment}]`;
    } else {
      const text = String(segment);
      result += result ? `.${text}` : text;
    }
  }
  return result;
}

export function parseStrictQuickActionYaml(
  source: string,
  fileName: string,
): { doc: Document.Parsed; definition: QuickActionDefinition } {
  const byteLength = Buffer.byteLength(source, "utf8");
  if (byteLength > QUICK_ACTION_FILE_MAX_BYTES) {
    throw new QuickActionError(
      "action_invalid",
      `${fileName}: file exceeds the ${QUICK_ACTION_FILE_MAX_BYTES / 1024} KiB size limit.`,
    );
  }

  const docs = parseAllDocuments(source, {
    merge: false,
    uniqueKeys: true,
    strict: true,
  });

  if (docs.length === 0) {
    throw new QuickActionError("action_invalid", `${fileName}: YAML document is empty.`);
  }
  if (docs.length > 1) {
    throw new QuickActionError(
      "action_invalid",
      `${fileName}: multi-document YAML files are not allowed.`,
    );
  }

  const doc = docs[0]!;
  if (doc.errors.length > 0) {
    const first = doc.errors[0]!;
    const pos = first.linePos?.[0];
    const loc = pos ? `:${pos.line}:${pos.col}` : "";
    const reason = first.message.split("\n")[0] ?? "Invalid YAML syntax";
    throw new QuickActionError("action_invalid", `${fileName}${loc}: ${reason}`);
  }

  let disallowedError: string | null = null;
  visit(doc, {
    Alias(_key, node) {
      if (isAlias(node)) {
        disallowedError = `${fileName}: YAML aliases are not allowed.`;
        return visit.BREAK;
      }
      return undefined;
    },
    Node(_key, node) {
      if (isNode(node) && "anchor" in node && node.anchor) {
        disallowedError = `${fileName}: YAML anchors and aliases are not allowed.`;
        return visit.BREAK;
      }
      return undefined;
    },
    Pair(_key, pair) {
      if (isPair(pair) && isScalar(pair.key) && pair.key.value === "<<") {
        disallowedError = `${fileName}: YAML merge keys ('<<') are not allowed.`;
        return visit.BREAK;
      }
      return undefined;
    },
  });

  if (disallowedError) {
    throw new QuickActionError("action_invalid", disallowedError);
  }

  if (!doc.contents || !isMap(doc.contents)) {
    throw new QuickActionError(
      "action_invalid",
      `${fileName}: root YAML value must be a mapping object.`,
    );
  }

  let jsValue: unknown;
  try {
    jsValue = doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : "Invalid YAML value";
    throw new QuickActionError("action_invalid", `${fileName}: ${message}`);
  }

  const parsed = QuickActionDefinitionSchema.safeParse(jsValue);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) {
      throw new QuickActionError("action_invalid", `${fileName}: invalid quick action definition.`);
    }
    const fieldPath = formatZodPath(issue.path);
    throw new QuickActionError("action_invalid", `${fileName}: ${fieldPath}: ${issue.message}`);
  }

  return { doc, definition: cleanDefinition(parsed.data) };
}

function buildYamlNodeForKey(doc: Document, key: string, value: unknown) {
  const node = doc.createNode(value);
  if (key === "prompt" && isScalar(node) && typeof value === "string" && value.includes("\n")) {
    node.type = Scalar.BLOCK_LITERAL;
  }
  return node;
}

function buildNewActionYaml(definition: QuickActionDefinition): string {
  const cleaned = cleanDefinition(definition);
  const doc = new Document();
  const map = doc.createNode({}) as ReturnType<Document["createNode"]>;
  doc.contents = map;
  if (isMap(doc.contents)) {
    for (const key of QUICK_ACTION_DEFINITION_KEYS) {
      const value = cleaned[key];
      if (value === undefined) continue;
      const keyNode = doc.createNode(key);
      const valNode = buildYamlNodeForKey(doc, key, value);
      doc.contents.items.push(doc.createPair(keyNode, valNode));
    }
  }
  const output = doc.toString({ lineWidth: 0 });
  return output.endsWith("\n") ? output : `${output}\n`;
}

function applyDefinitionToExistingYaml(
  existingSource: string,
  fileName: string,
  nextDefinition: QuickActionDefinition,
): string {
  let doc: Document.Parsed;
  let existingDef: QuickActionDefinition;
  try {
    const parsed = parseStrictQuickActionYaml(existingSource, fileName);
    doc = parsed.doc;
    existingDef = parsed.definition;
  } catch {
    throw new QuickActionError(
      "action_invalid",
      `${fileName}: existing YAML is invalid and must be repaired in raw YAML mode before editing with the form.`,
    );
  }

  if (!doc.contents || !isMap(doc.contents)) {
    throw new QuickActionError(
      "action_invalid",
      `${fileName}: existing YAML root is not a mapping object.`,
    );
  }

  const cleanedNext = cleanDefinition(nextDefinition);

  for (const key of QUICK_ACTION_DEFINITION_KEYS) {
    const prevVal = existingDef[key];
    const nextVal = cleanedNext[key];

    if (nextVal === undefined) {
      if (prevVal !== undefined || doc.has(key)) {
        doc.delete(key);
      }
      continue;
    }

    if (prevVal !== undefined && deepEqual(prevVal, nextVal)) {
      continue;
    }

    doc.set(key, buildYamlNodeForKey(doc, key, nextVal));
  }

  const output = doc.toString({ lineWidth: 0 });
  return output.endsWith("\n") ? output : `${output}\n`;
}

async function commitNewFileExclusively(tempPath: string, targetPath: string): Promise<void> {
  try {
    await fs.link(tempPath, targetPath);
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    return;
  } catch (error) {
    const code = getErrnoCode(error);
    if (code === "EEXIST") {
      throw new QuickActionError("action_stale", "An action with this ID already exists.");
    }
    // Fallback for filesystems that disallow hardlinks (e.g. some network mounts)
    if (code === "EPERM" || code === "ENOTSUP" || code === "EXDEV" || code === "EACCES") {
      const content = await fs.readFile(tempPath);
      try {
        await fs.writeFile(targetPath, content, { flag: "wx" });
      } catch (writeError) {
        if (getErrnoCode(writeError) === "EEXIST") {
          throw new QuickActionError("action_stale", "An action with this ID already exists.");
        }
        throw writeError;
      } finally {
        await fs.rm(tempPath, { force: true }).catch(() => undefined);
      }
      return;
    }
    throw error;
  }
}

export async function resolveQuickActionsWatchPath(root: string): Promise<string> {
  const canonicalRoot = await resolveCanonicalRoot(root);
  const agentDir = path.join(canonicalRoot, QUICK_ACTIONS_DIR_SEGMENTS[0]);
  try {
    const agentStat = await fs.lstat(agentDir);
    if (agentStat.isSymbolicLink() || !agentStat.isDirectory()) {
      return ".";
    }
  } catch {
    return ".";
  }
  const actionsDir = path.join(agentDir, QUICK_ACTIONS_DIR_SEGMENTS[1]);
  try {
    const actionsStat = await fs.lstat(actionsDir);
    if (actionsStat.isSymbolicLink() || !actionsStat.isDirectory()) {
      return QUICK_ACTIONS_DIR_SEGMENTS[0];
    }
  } catch {
    return QUICK_ACTIONS_DIR_SEGMENTS[0];
  }
  return QUICK_ACTIONS_DIR_RELATIVE_PATH;
}

export async function listActionFiles(root: string): Promise<Array<ActionFile | InvalidFile>> {
  const canonicalRoot = await resolveCanonicalRoot(root);
  const { dirPath, exists } = await inspectActionsDirectory(canonicalRoot);
  if (!exists) {
    return [];
  }

  let dirEntries;
  try {
    dirEntries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    const code = getErrnoCode(error);
    if (code === "ENOENT") {
      return [];
    }
    if (isPermissionErrno(code)) {
      throw new QuickActionError(
        "action_denied",
        `Permission denied listing ${QUICK_ACTIONS_DIR_RELATIVE_PATH}.`,
      );
    }
    throw new QuickActionError(
      "action_failed",
      `Failed to list ${QUICK_ACTIONS_DIR_RELATIVE_PATH}.`,
    );
  }

  const validFiles: ActionFile[] = [];
  const invalidFiles: InvalidFile[] = [];

  for (const entry of dirEntries) {
    if (entry.isDirectory()) {
      continue;
    }
    if (!entry.name.endsWith(QUICK_ACTION_FILE_EXTENSION)) {
      continue;
    }
    const id = entry.name.slice(0, -QUICK_ACTION_FILE_EXTENSION.length);
    const filePath = path.join(dirPath, entry.name);

    if (!isValidQuickActionId(id)) {
      invalidFiles.push({
        id: id || entry.name,
        revision: null,
        error: `${entry.name}: invalid quick action filename.`,
      });
      continue;
    }

    let readResult: { bytes: Buffer; revision: string; source: string };
    try {
      readResult = await readSafeActionBytes(filePath, entry.name);
    } catch (error) {
      if (isQuickActionError(error) && error.code === "action_not_found") {
        continue;
      }
      invalidFiles.push({
        id,
        revision: null,
        error:
          error instanceof Error ? error.message : `${entry.name}: failed to read action file.`,
      });
      continue;
    }

    try {
      const { definition } = parseStrictQuickActionYaml(readResult.source, entry.name);
      validFiles.push({
        id,
        revision: readResult.revision,
        definition,
      });
    } catch (error) {
      invalidFiles.push({
        id,
        revision: readResult.revision,
        error:
          error instanceof Error ? error.message : `${entry.name}: invalid quick action YAML.`,
      });
    }
  }

  validFiles.sort((left, right) => {
    const orderDiff = (left.definition.order ?? 0) - (right.definition.order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return left.id.localeCompare(right.id);
  });

  invalidFiles.sort((left, right) => left.id.localeCompare(right.id));

  return [...validFiles, ...invalidFiles];
}

export async function readActionSource(
  root: string,
  id: string,
): Promise<{ yaml: string; revision: string }> {
  assertValidActionId(id);
  const canonicalRoot = await resolveCanonicalRoot(root);
  const { dirPath, exists } = await inspectActionsDirectory(canonicalRoot);
  const fileName = `${id}${QUICK_ACTION_FILE_EXTENSION}`;
  if (!exists) {
    throw new QuickActionError("action_not_found", `Action file '${fileName}' was not found.`);
  }
  const filePath = path.join(dirPath, fileName);
  const { source, revision } = await readSafeActionBytes(filePath, fileName);
  return { yaml: source, revision };
}

export async function readActionFile(root: string, id: string): Promise<ActionFile> {
  assertValidActionId(id);
  const fileName = `${id}${QUICK_ACTION_FILE_EXTENSION}`;
  const { yaml, revision } = await readActionSource(root, id);
  const { definition } = parseStrictQuickActionYaml(yaml, fileName);
  return { id, revision, definition };
}

export async function saveActionFile(
  root: string,
  id: string,
  input: { definition: QuickActionDefinition } | { yaml: string },
  expectedRevision: string | null,
): Promise<ActionFile> {
  assertValidActionId(id);
  const canonicalRoot = await resolveCanonicalRoot(root);
  const fileName = `${id}${QUICK_ACTION_FILE_EXTENSION}`;
  const actionsDir = path.join(canonicalRoot, ...QUICK_ACTIONS_DIR_SEGMENTS);
  const targetPath = path.join(actionsDir, fileName);

  return serializeForPath(targetPath, async () => {
    if ("definition" in input) {
      const parsed = QuickActionDefinitionSchema.safeParse(input.definition);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const fieldPath = issue ? formatZodPath(issue.path) : "root";
        throw new QuickActionError(
          "action_invalid",
          `${fileName}: ${fieldPath}: ${issue?.message ?? "invalid definition"}`,
        );
      }
    } else {
      parseStrictQuickActionYaml(input.yaml, fileName);
    }

    let finalYaml: string;
    let finalDefinition: QuickActionDefinition;
    let dirPath: string;

    if (expectedRevision === null) {
      const inspected = await inspectActionsDirectory(canonicalRoot);
      if (inspected.exists) {
        try {
          await fs.lstat(targetPath);
          throw new QuickActionError(
            "action_stale",
            `Action '${id}' already exists. Reload before editing.`,
          );
        } catch (error) {
          if (isQuickActionError(error)) throw error;
          const code = getErrnoCode(error);
          if (code !== "ENOENT") {
            if (isPermissionErrno(code)) {
              throw new QuickActionError(
                "action_denied",
                `Permission denied checking '${fileName}'.`,
              );
            }
            throw new QuickActionError("action_failed", `Failed to inspect '${fileName}'.`);
          }
        }
      }
      dirPath = await ensureSafeActionsDirectory(canonicalRoot);
      if ("definition" in input) {
        finalYaml = buildNewActionYaml(input.definition);
      } else {
        finalYaml = input.yaml.endsWith("\n") ? input.yaml : `${input.yaml}\n`;
      }
      const verified = parseStrictQuickActionYaml(finalYaml, fileName);
      finalDefinition = verified.definition;
    } else {
      const inspected = await inspectActionsDirectory(canonicalRoot);
      if (!inspected.exists) {
        throw new QuickActionError("action_not_found", `Action '${id}' was not found.`);
      }
      dirPath = inspected.dirPath;
      const existing = await readSafeActionBytes(targetPath, fileName);
      if (existing.revision !== expectedRevision) {
        throw new QuickActionError(
          "action_stale",
          `Action '${id}' has changed on disk. Reload before saving.`,
          { currentRevision: existing.revision },
        );
      }

      if ("definition" in input) {
        finalYaml = applyDefinitionToExistingYaml(existing.source, fileName, input.definition);
      } else {
        finalYaml = input.yaml.endsWith("\n") ? input.yaml : `${input.yaml}\n`;
      }
      const verified = parseStrictQuickActionYaml(finalYaml, fileName);
      finalDefinition = verified.definition;
    }

    const bytes = Buffer.from(finalYaml, "utf8");
    if (bytes.byteLength > QUICK_ACTION_FILE_MAX_BYTES) {
      throw new QuickActionError(
        "action_invalid",
        `${fileName}: file exceeds the ${QUICK_ACTION_FILE_MAX_BYTES / 1024} KiB size limit.`,
      );
    }

    const tempPath = path.join(dirPath, `.${fileName}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tempPath, bytes);
      if (expectedRevision === null) {
        await commitNewFileExclusively(tempPath, targetPath);
      } else {
        const recheck = await readSafeActionBytes(targetPath, fileName);
        if (recheck.revision !== expectedRevision) {
          throw new QuickActionError(
            "action_stale",
            `Action '${id}' has changed on disk. Reload before saving.`,
            { currentRevision: recheck.revision },
          );
        }
        await fs.rename(tempPath, targetPath);
      }
    } catch (error) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      if (isQuickActionError(error)) throw error;
      const code = getErrnoCode(error);
      if (isPermissionErrno(code)) {
        throw new QuickActionError("action_denied", `Permission denied saving '${fileName}'.`);
      }
      throw new QuickActionError("action_failed", `Failed to save '${fileName}'.`);
    }

    return {
      id,
      revision: sha256Hex(bytes),
      definition: finalDefinition,
    };
  });
}

export async function deleteActionFile(
  root: string,
  id: string,
  expectedRevision: string,
): Promise<void> {
  assertValidActionId(id);
  const canonicalRoot = await resolveCanonicalRoot(root);
  const fileName = `${id}${QUICK_ACTION_FILE_EXTENSION}`;
  const actionsDir = path.join(canonicalRoot, ...QUICK_ACTIONS_DIR_SEGMENTS);
  const targetPath = path.join(actionsDir, fileName);

  return serializeForPath(targetPath, async () => {
    const inspected = await inspectActionsDirectory(canonicalRoot);
    if (!inspected.exists) {
      throw new QuickActionError("action_not_found", `Action '${id}' was not found.`);
    }

    const existing = await readSafeActionBytes(targetPath, fileName);
    if (existing.revision !== expectedRevision) {
      throw new QuickActionError(
        "action_stale",
        `Action '${id}' has changed on disk. Reload before deleting.`,
        { currentRevision: existing.revision },
      );
    }

    try {
      await fs.unlink(targetPath);
    } catch (error) {
      const code = getErrnoCode(error);
      if (code === "ENOENT") {
        throw new QuickActionError("action_not_found", `Action '${id}' was not found.`);
      }
      if (isPermissionErrno(code)) {
        throw new QuickActionError("action_denied", `Permission denied deleting '${fileName}'.`);
      }
      throw new QuickActionError("action_failed", `Failed to delete '${fileName}'.`);
    }
  });
}

export function listExistingValidActionIds(entries: readonly ActionFileEntry[]): string[] {
  return entries.filter(isActionFile).map((entry) => entry.id);
}
