import { promises as fs } from "node:fs";
import { join } from "node:path";
import { isMap, isSeq, parseDocument, type Document } from "yaml";
import { z } from "zod";
import { writeFileAtomic } from "../../../atomic-file.js";

const PROVIDER = "openai-codex";
const POLICY_PATH = ["auth", "accountPolicies"];
const selectorSchema = z
  .object({
    email: z.string().min(1).optional(),
    accountId: z.string().min(1).optional(),
    projectId: z.string().min(1).optional(),
    orgId: z.string().min(1).optional(),
  })
  .strict()
  .refine(({ email, accountId, projectId }) => !!(email || accountId || projectId));
const policiesSchema = z.array(
  z
    .object({
      provider: z
        .string()
        .min(1)
        .refine((id) => id === id.trim()),
      account: selectorSchema,
      priority: z.number().finite().optional(),
      reservePct: z.number().min(0).max(100).optional(),
      reclaimAbovePct: z.number().finite().optional(),
    })
    .strict(),
);
type AccountSelector = z.infer<typeof selectorSchema>;
export interface CodexRoutingAccount extends AccountSelector {
  credentialId: number;
}

type RoutingConfig = {
  configPath: string;
  document: Document.Parsed;
  policies: z.infer<typeof policiesSchema>;
};
const pendingWrites = new Map<string, Promise<void>>();

async function readRoutingConfig(agentDir: string): Promise<RoutingConfig> {
  const canonical = join(agentDir, "config.yml");
  let configPath = canonical;
  let raw = "{}\n";
  for (const candidate of [canonical, join(agentDir, "config.yaml")]) {
    try {
      const target = await fs.realpath(candidate);
      raw = await fs.readFile(target, "utf8");
      configPath = target;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const document = parseDocument(raw.trim() || "{}\n");
  if (
    document.errors.length ||
    (document.contents !== null && !isMap(document.contents)) ||
    (document.has("auth") && !isMap(document.get("auth", true)))
  ) {
    throw new Error("Cannot edit account priority in an invalid OMP configuration");
  }
  const node = document.getIn(POLICY_PATH, true);
  if (node !== undefined && !isSeq(node))
    throw new Error("OMP auth.accountPolicies must be a list");
  const { success, data } = policiesSchema.safeParse(node?.toJSON() ?? []);
  if (!success) throw new Error("Cannot edit invalid OMP account policies");
  return { configPath, document, policies: data };
}

function matches(selector: AccountSelector, account: CodexRoutingAccount): boolean {
  return (
    (selector.email === undefined || selector.email === account.email) &&
    (selector.accountId === undefined || selector.accountId === account.accountId) &&
    (selector.orgId === undefined || selector.orgId === account.orgId) &&
    (selector.projectId === undefined || selector.projectId === account.projectId)
  );
}

export async function readOmpCodexAccountPriorities(
  agentDir: string,
  accounts: readonly CodexRoutingAccount[],
): Promise<Map<number, number>> {
  const { policies } = await readRoutingConfig(agentDir);
  const priorities = new Map<number, number>();
  for (const account of accounts) {
    const policy = policies.find(
      (item) => item.provider === PROVIDER && matches(item.account, account),
    );
    if (policy?.priority !== undefined) priorities.set(account.credentialId, policy.priority);
  }
  return priorities;
}

export async function updateOmpCodexAccountPriority(
  agentDir: string,
  readAccounts: () => readonly CodexRoutingAccount[],
  credentialId: number,
  priority: number | null,
): Promise<void> {
  if (priority !== null && (!Number.isInteger(priority) || priority < -100 || priority > 100)) {
    throw new Error("Codex route priority must be an integer between -100 and 100");
  }
  const update = async () => {
    const { configPath, document, policies } = await readRoutingConfig(agentDir);
    const accounts = readAccounts();
    const account = accounts.find((item) => item.credentialId === credentialId);
    if (!account) throw new Error("Codex account not found on this host");
    const indexes: number[] = [];
    for (const [index, policy] of policies.entries()) {
      if (policy.provider === PROVIDER && matches(policy.account, account)) indexes.push(index);
    }
    const index = indexes[0];
    if (
      indexes.length > 1 ||
      (index !== undefined &&
        accounts.some((other) => other !== account && matches(policies[index]!.account, other)))
    ) {
      throw new Error(
        "Existing Codex account policies overlap; update auth.accountPolicies in OMP config first",
      );
    }
    if (index !== undefined) {
      if (priority === null) {
        if (policies[index]!.priority === undefined) return;
        if (
          policies[index]!.reservePct === undefined &&
          policies[index]!.reclaimAbovePct === undefined
        ) {
          document.deleteIn([...POLICY_PATH, index]);
        } else {
          document.deleteIn([...POLICY_PATH, index, "priority"]);
        }
      } else {
        document.setIn([...POLICY_PATH, index, "priority"], priority);
      }
    } else {
      if (priority === null) return;
      const { email, accountId, orgId } = account;
      const selector = {
        ...(email ? { email } : accountId && accountId !== orgId ? { accountId } : {}),
        ...(orgId ? { orgId } : {}),
      };
      if (
        !selectorSchema.safeParse(selector).success ||
        accounts.some((other) => other !== account && matches(selector, other))
      ) {
        throw new Error(
          "This Codex account does not have a unique routing identity; sign in again",
        );
      }
      const policy = { provider: PROVIDER, account: selector, priority };
      if (policies.length === 0) document.setIn(POLICY_PATH, [policy]);
      else document.addIn(POLICY_PATH, policy);
    }
    // The same global file can contain broker and provider secrets.
    await writeFileAtomic(configPath, document.toString(), 0o600);
  };
  const previous = pendingWrites.get(agentDir);
  const next = previous ? previous.then(update, update) : update();
  pendingWrites.set(agentDir, next);
  try {
    await next;
  } finally {
    if (pendingWrites.get(agentDir) === next) pendingWrites.delete(agentDir);
  }
}
