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
  QUICK_ACTION_FILE_MAX_BYTES,
  QuickActionDefinitionSchema,
  resolveExplicitActionModel,
  resolveQuickActionMode,
  suggestQuickActionId,
  type ActionFile,
  type ActionMode,
  type QuickActionDefinition,
} from "@omp-desktop/protocol/quick-actions";

export type QuickActionEditorTarget =
  | { kind: "create" }
  | { kind: "edit"; action: ActionFile; initialTab?: "form" | "yaml" }
  | { kind: "repair"; id: string; revision: string | null; error: string }
  | { kind: "copy"; suggestedName: string; command: string };

export interface StepDraft {
  key: string;
  name: string;
  command: string;
}

export interface FormDraft {
  id: string;
  idTouched: boolean;
  mode: ActionMode;
  name: string;
  description: string;
  orderText: string;
  scriptStructure: "command" | "steps";
  command: string;
  steps: StepDraft[];
  prompt: string;
  modelMode: "follow" | "specify";
  provider: string;
  model: string;
  thinkingOptionId: string;
}

const DEFINITION_KEYS = [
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

type DefinitionKey = (typeof DEFINITION_KEYS)[number];

const UTF8_ENCODER = new TextEncoder();

let stepKeyCounter = 0;
export function nextStepKey(): string {
  stepKeyCounter += 1;
  return `step-${stepKeyCounter}`;
}

export function buildFormDraftFromDefinition(
  id: string,
  idTouched: boolean,
  def: QuickActionDefinition,
): FormDraft {
  const mode = resolveQuickActionMode(def);
  const explicitModel = resolveExplicitActionModel(def);
  const hasSteps = Boolean(def.steps && def.steps.length > 0);
  return {
    id,
    idTouched,
    mode,
    name: def.name,
    description: def.description ?? "",
    orderText: def.order !== undefined ? String(def.order) : "",
    scriptStructure: hasSteps ? "steps" : "command",
    command: def.command ?? "",
    steps: hasSteps
      ? (def.steps ?? []).map((step) => ({
          key: nextStepKey(),
          name: step.name,
          command: step.command,
        }))
      : [{ key: nextStepKey(), name: "", command: "" }],
    prompt: def.prompt ?? "",
    modelMode: explicitModel ? "specify" : "follow",
    provider: explicitModel?.provider ?? "",
    model: explicitModel?.model ?? "",
    thinkingOptionId: explicitModel?.thinkingOptionId ?? "",
  };
}

export function buildInitialFormDraft(
  target: QuickActionEditorTarget,
  existingIds: readonly string[],
): FormDraft {
  if (target.kind === "edit") {
    return buildFormDraftFromDefinition(target.action.id, true, target.action.definition);
  }
  if (target.kind === "copy") {
    return {
      id: suggestQuickActionId(target.suggestedName, existingIds),
      idTouched: false,
      mode: "fallback",
      name: target.suggestedName,
      description: "",
      orderText: "",
      scriptStructure: "command",
      command: target.command,
      steps: [{ key: nextStepKey(), name: "", command: "" }],
      prompt: "",
      modelMode: "follow",
      provider: "",
      model: "",
      thinkingOptionId: "",
    };
  }
  if (target.kind === "repair") {
    return {
      id: target.id,
      idTouched: true,
      mode: "fallback",
      name: target.id,
      description: "",
      orderText: "",
      scriptStructure: "command",
      command: "",
      steps: [{ key: nextStepKey(), name: "", command: "" }],
      prompt: "",
      modelMode: "follow",
      provider: "",
      model: "",
      thinkingOptionId: "",
    };
  }
  return {
    id: "",
    idTouched: false,
    mode: "fallback",
    name: "",
    description: "",
    orderText: "",
    scriptStructure: "command",
    command: "",
    steps: [{ key: nextStepKey(), name: "", command: "" }],
    prompt: "",
    modelMode: "follow",
    provider: "",
    model: "",
    thinkingOptionId: "",
  };
}

export function buildDefinitionFromDraft(draft: FormDraft): QuickActionDefinition {
  const def: QuickActionDefinition = {
    name: draft.name.trim(),
  };
  const description = draft.description.trim();
  if (description.length > 0) {
    def.description = description;
  }
  const orderText = draft.orderText.trim();
  if (orderText.length > 0 && /^-?\d+$/.test(orderText)) {
    def.order = Number.parseInt(orderText, 10);
  }
  // Never write hidden mode fields when toggling between agent and fallback.
  if (draft.mode === "agent") {
    def.prompt = draft.prompt.trim();
  } else {
    if (draft.scriptStructure === "steps") {
      def.steps = draft.steps.map((step) => ({
        name: step.name.trim(),
        command: step.command.trim(),
      }));
    } else {
      def.command = draft.command.trim();
    }
    const fallbackPrompt = draft.prompt.trim();
    if (fallbackPrompt.length > 0) {
      def.prompt = fallbackPrompt;
    }
  }
  if (draft.modelMode === "specify" && draft.provider.trim() && draft.model.trim()) {
    def.provider = draft.provider.trim();
    def.model = draft.model.trim();
    if (draft.thinkingOptionId.trim()) {
      def.thinkingOptionId = draft.thinkingOptionId.trim();
    }
  }
  return def;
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

export type ParseYamlDraftResult =
  | { ok: true; doc: Document.Parsed; definition: QuickActionDefinition }
  | { ok: false; error: string };

export function parseStrictQuickActionYamlDraft(
  source: string,
  fileName: string,
): ParseYamlDraftResult {
  if (UTF8_ENCODER.encode(source).length > QUICK_ACTION_FILE_MAX_BYTES) {
    return {
      ok: false,
      error: `${fileName}: file exceeds the ${QUICK_ACTION_FILE_MAX_BYTES / 1024} KiB size limit.`,
    };
  }

  const docs = parseAllDocuments(source, {
    merge: false,
    uniqueKeys: true,
    strict: true,
  });

  if (docs.length === 0) {
    return { ok: false, error: `${fileName}: YAML document is empty.` };
  }
  if (docs.length > 1) {
    return { ok: false, error: `${fileName}: multi-document YAML files are not allowed.` };
  }

  const doc = docs[0]!;
  if (doc.errors.length > 0) {
    const first = doc.errors[0]!;
    const pos = first.linePos?.[0];
    const loc = pos ? `:${pos.line}:${pos.col}` : "";
    const reason = first.message.split("\n")[0] ?? "Invalid YAML syntax";
    return { ok: false, error: `${fileName}${loc}: ${reason}` };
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
    return { ok: false, error: disallowedError };
  }

  if (!doc.contents || !isMap(doc.contents)) {
    return { ok: false, error: `${fileName}: root YAML value must be a mapping object.` };
  }

  let jsValue: unknown;
  try {
    jsValue = doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : "Invalid YAML value";
    return { ok: false, error: `${fileName}: ${message}` };
  }

  const parsed = QuickActionDefinitionSchema.safeParse(jsValue);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) {
      return { ok: false, error: `${fileName}: invalid quick action definition.` };
    }
    return {
      ok: false,
      error: `${fileName}: ${formatZodPath(issue.path)}: ${issue.message}`,
    };
  }

  return { ok: true, doc, definition: parsed.data };
}

function buildYamlNodeForKey(doc: Document, key: DefinitionKey, value: unknown) {
  const node = doc.createNode(value);
  if (key === "prompt" && isScalar(node) && typeof value === "string" && value.includes("\n")) {
    node.type = Scalar.BLOCK_LITERAL;
  }
  return node;
}

function buildFreshYaml(definition: QuickActionDefinition): string {
  const doc = new Document();
  doc.contents = doc.createNode({});
  if (isMap(doc.contents)) {
    for (const key of DEFINITION_KEYS) {
      const value = definition[key];
      if (value === undefined) continue;
      doc.contents.items.push(
        doc.createPair(doc.createNode(key), buildYamlNodeForKey(doc, key, value)),
      );
    }
  }
  const output = doc.toString({ lineWidth: 0 });
  return output.endsWith("\n") ? output : `${output}\n`;
}

/**
 * Serializes the authoritative form draft to YAML while preserving comments and key ordering
 * from `baseYaml` whenever a valid baseline YAML document is available.
 */
export function serializeDraftToYaml(
  draft: FormDraft,
  baseYaml: string | null,
  fileName: string,
): string {
  const nextDef = buildDefinitionFromDraft(draft);
  if (baseYaml === null) {
    return buildFreshYaml(nextDef);
  }

  const parsed = parseStrictQuickActionYamlDraft(baseYaml, fileName);
  if (!parsed.ok || !parsed.doc.contents || !isMap(parsed.doc.contents)) {
    return buildFreshYaml(nextDef);
  }

  const { doc, definition: prevDef } = parsed;
  for (const key of DEFINITION_KEYS) {
    const prevVal = prevDef[key];
    const nextVal = nextDef[key];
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
