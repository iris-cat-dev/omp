import { createHash, randomUUID } from "node:crypto";
import type {
  BackgroundProcess,
  BackgroundProcessOutput,
} from "@omp-desktop/protocol/background-processes";
import type { RuntimeResource } from "@omp-desktop/protocol/runtime-resources";
import type { AgentPromptContext } from "@omp-desktop/protocol/prompt-context";
import { isKnownOmpBrowserLoginProvider } from "@omp-desktop/protocol/omp-provider-auth";
import { OmpBackgroundDaemons } from "./background-daemons.js";
import { createRequire } from "node:module";
import { existsSync, promises as fs } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as path from "node:path";
import { setImmediate as waitForImmediate, setTimeout as delay } from "node:timers/promises";
import equal from "fast-deep-equal";
import type { Logger } from "pino";
import stripAnsi from "strip-ansi";
import { z } from "zod";
import type { AgentBtwEvent } from "@omp-desktop/protocol/agent-btw";
import type {
  AgentComposerPrediction,
  AgentComposerPredictionOptions,
  AgentGoalAction,
  AgentGoalLimits,
  AgentGoalSnapshot,
  OmpCustomProviderInput,
  OmpInstallationStatus,
  OmpProviderAccountQuota,
  OmpCodexResetCreditConsumeResult,
  OmpClaudeLimitResetConsumeResult,
  OmpSubagentSettings,
  OmpCodexResetSettings,
  OmpMemorySettings,
  OmpMemorySettingsPatch,
} from "@omp-desktop/protocol/messages";
import type { OmpStatsRange, OmpStatsResult } from "@omp-desktop/protocol/omp-stats";
import { refreshAndReadOmpStats } from "./stats.js";
import { LOCAL_MODEL_PROVIDER } from "@omp-desktop/protocol/local-models";
import type { LocalModelBridge } from "../../../local-model-bridge.js";
import {
  startOmpLocalModelGateway,
  type OmpLocalModelGateway,
  type OmpLocalModelGatewayOptions,
} from "./local-model-gateway.js";
import { type Document, isMap, parseDocument } from "yaml";

import {
  OmpProviderLoginInputRequiredError,
  type AgentBtwAskOptions,
  type AgentBtwControls,
  type AgentCapabilityFlags,
  type OmpProviderManagement,
  type OmpProviderLoginStart,
  type AgentClient,
  type AgentFeature,
  type AgentCreateSessionOptions,
  type AgentResumeSessionOptions,
  type AgentInterruptReason,
  type AgentLaunchContext,
  type AgentMetadata,
  type AgentMode,
  type AgentModelDefinition,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentPermissionResult,
  type AgentPersistenceHandle,
  type AgentPromptInput,
  type AgentProvider,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentRuntimeInfo,
  type AgentSession,
  type AgentSessionConfig,
  type AgentSlashCommand,
  type AgentStreamEvent,
  type SteerActiveTurnOptions,
  type SteerResult,
  type AgentTimelineItem,
  type FetchCatalogOptions,
  type ImportableProviderSession,
  type ImportProviderSessionContext,
  type ImportProviderSessionInput,
  type ListImportableSessionsOptions,
  type ProviderCatalog,
  type ProviderRefreshContext,
  type ToolCallDetail,
} from "../../agent-sdk-types.js";
import { writeFileAtomic } from "../../../atomic-file.js";
import type { PaseoToolCatalog } from "../../tools/types.js";
import type { AgentTimelineFetchResult } from "../../agent-timeline-store-types.js";
import { importSessionFromPersistence } from "../../provider-session-import.js";
import { runProviderRefreshActivity } from "../../provider-refresh-deadline.js";
import { runProviderTurn } from "../provider-runner.js";
import {
  checkProviderLaunchAvailable,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
  type ResolvedProviderLaunch,
} from "../../provider-launch-config.js";
import { ProxyPolicySchema, type ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import {
  AgentFeatureSchema,
  AgentGoalLimitsSchema,
  AgentGoalSnapshotSchema,
  AgentSandboxSchema,
} from "@omp-desktop/protocol/messages";
import { renderPromptAttachmentAsText } from "../../prompt-attachments.js";
import { composeSystemPromptParts } from "../../system-prompt.js";
import {
  buildBinaryDiagnosticRows,
  buildCommandResolutionDiagnosticRows,
  formatProviderDiagnostic,
  formatProviderDiagnosticError,
  toDiagnosticErrorMessage,
} from "../diagnostic-utils.js";
import {
  formatOmpVersionSupport,
  mapOmpApprovalMode,
  mergeOmpRuntimeSettings,
  readOmpImportMode,
  resolveOmpDiagnosticPaths,
  resolveOmpLaunchMode,
  resolveOmpModelsConfigPath,
  resolveOmpApprovalMode,
  resolveOmpProviderParams,
  OMP_MODES,
  OMP_AGENT_CAPABILITIES,
  type OmpModelRoleParams,
  type OmpRuntimeProviderParams,
} from "./provider-config.js";
import { prepareOmpProviderEnv } from "./provider-env.js";
export { formatOmpVersionSupport, resolveOmpDiagnosticPaths } from "./provider-config.js";
import { OmpSubagentCardTracker, type OmpSubagentCardScheduler } from "./subagent-card-tracker.js";
import { mapOmpCustomAssistantMessage, shouldDisplayOmpCustomMessage } from "./custom-message.js";
import {
  CHATPRO_CUSTOM_TYPE,
  ChatProDeliveries,
  prepareChatProCommand,
  readChatProCommand,
} from "./chatpro.js";
import { getUserMessageImages, getUserMessageText } from "./message-history.js";
import { mapOmpPlanReview } from "./plan-review.js";
import {
  buildOmpChatExitTurnPrompt,
  buildOmpChatTurnPrompt,
  buildOmpTeamTurnPrompt,
  buildOmpToolIntentPrompt,
  getOmpWorkflowDisplayText,
} from "./workflow-prompt.js";
import {
  createOmpWorkflowFeature,
  isOmpWorkflowSelection,
  migrateOmpWorkflowValues,
  normalizeOmpWorkflowSelection,
  OMP_CONTINUATION_BY_LOCALE,
  OMP_WORKFLOW_FEATURE_ID,
  OMP_WORKFLOW_LOCALE_FEATURE_ID,
  OMP_WORKFLOW_RESUME_FROM,
  parseOmpWorkflowLocale,
  parseOmpWorkflowSelection,
  stripOmpDesktopTeamFeatureValues,
  type OmpWorkflowLocale,
  type OmpWorkflowSelection,
} from "./workflow-config.js";
import { mapOmpIrcMessageToToolCall, mapOmpSystemNoticeToToolCall } from "./system-notice.js";
import {
  readOmpSubagentSettings,
  updateOmpSubagentModel,
  updateOmpSubagentSettingsEnabled,
} from "./subagent-settings.js";
import {
  readOmpMemorySettings,
  updateOmpMemorySettings as updateMemorySettings,
} from "./memory-settings.js";
import { readOmpCodexResetSettings, updateOmpCodexResetSettings } from "./codex-reset-settings.js";
import {
  readOmpCodexAccountPriorities,
  updateOmpCodexAccountPriority,
  type CodexRoutingAccount,
} from "./codex-account-priority.js";
import { materializeProviderImage } from "../provider-image-output.js";
import {
  cancelOmpInstall,
  ensureManagedOmpOnPath,
  getOmpInstallationStatus,
  installOmp,
} from "./installer.js";
import { OmpCliRuntime, OmpReadyTimeoutError } from "./cli-runtime.js";
import { JsonlRpcRequestRejectedError } from "../jsonl-rpc-process.js";
import { OmpSdkRuntime } from "./sdk-runtime.js";
import { resolveOmpBackend, resolveOmpSdkInstallation } from "./sdk-installation.js";
import {
  inspectOmpSessionHistoryAvailability,
  listOmpImportableSessions,
  readOmpImportSessionConfig,
} from "./session-descriptor.js";
import type {
  OmpBtwAskOptions,
  OmpBtwControls,
  OmpRuntime,
  OmpRuntimeRetirement,
  OmpRuntimeSession,
  OmpServiceTierCapabilities,
  OmpStartSessionInput,
} from "./runtime.js";
import { isOmpUltrafastModel, nativeFastModeTier } from "./service-tier-extension.js";
import type {
  OmpAbortAndRestoreQueueResult,
  OmpAgentSessionEvent,
  OmpAgentMessage,
  OmpFastModeSelection,
  OmpGoal,
  OmpGoalUpdatedEvent,
  OmpImageContent,
  OmpModel,
  OmpPlanReview,
  OmpPromptResult,
  OmpRuntimeEvent,
  OmpSessionState,
  OmpThinkingLevel,
} from "./rpc-types.js";
import {
  OMP_SDK_TEAM_ACCOUNT_REQUIRED,
  OMP_SDK_TEAM_WORKER_REQUIRED as OMP_TEAM_BACKEND_REQUIRED,
} from "./sdk-host-protocol.js";
import {
  parseToolArgs,
  normalizeOmpToolIntent,
  parseToolResult,
  resolveToolCallName,
  type OmpToolResult,
  type OmpTrackedToolCall,
} from "./tool-call-detail.js";
import {
  mapOmpAvailableCommandsUpdate,
  mapOmpRuntimeSlashCommands,
  OMP_BTW_SLASH_COMMAND,
  readOmpBtwCommand,
} from "./commands.js";
import {
  readOmpHistoryPage,
  streamOmpHistory,
  streamOmpSubagentHistory,
  type OmpHistoryInput,
  type OmpHistoryPageInput,
} from "./history.js";
import { captureLocalSubmission } from "../../prompt-attachments.js";
import { LOCAL_SUBMISSION_ANNOTATION } from "./local-submission.js";
import { mapOmpTodoReminderEvent, mapOmpTodoState, mapOmpTodoToolResult } from "./todo-mapper.js";
import { mapOmpGoalUpdate, mapOmpRuntimeEventToTimelineItem } from "./event-mapper.js";
import { mapOmpAdvisorMessageToToolCall } from "./advisor-message.js";
import {
  abortOmpHostTools,
  clearOmpHostToolState,
  handleOmpHostToolRuntimeEvent,
  waitForOmpHostToolsIdle,
} from "./host-tools-runtime.js";

type OmpHostToolsModule = typeof import("./host-tools.js");
let ompHostToolsModulePromise: Promise<OmpHostToolsModule> | null = null;
function loadOmpHostToolsModule(): Promise<OmpHostToolsModule> {
  // Cold-start deferral: keep @modelcontextprotocol/sdk zod-to-json-schema helpers off daemon boot.
  ompHostToolsModulePromise ??= import("./host-tools.js");
  return ompHostToolsModulePromise;
}
import { OmpSubagentIndex } from "./subagent-index.js";
import {
  mapOmpToolDetail,
  mapOmpPresentedFiles,
  mapOmpGeneratedImages,
} from "./tool-call-mapper.js";
import { OmpUsagePoller, type OmpUsagePollScheduler } from "./usage-poller.js";
import { OmpNativeUsageTracker } from "./native-usage.js";
import {
  buildOmpRpcUiPermissionResponse,
  mapOmpRpcUiPermissionRequest,
} from "./rpc-ui-permission-mapper.js";
import {
  DEFAULT_OMP_THINKING_LEVEL,
  mapOmpModel,
  supportsOmpPersistentThinking,
} from "./map-omp-model.js";
import {
  fetchCodexAccountQuota,
  type CodexAccountQuotaCredential,
  type CodexAccountQuotaResult,
  type CodexQuotaQuarantineReason,
} from "./codex-account-quota.js";
import {
  fetchClaudeAccountQuota,
  type ClaudeAccountQuotaCredential,
} from "./claude-account-quota.js";
import { consumeCodexResetCredit } from "./codex-reset-credits.js";
import { consumeClaudeLimitReset } from "./claude-limit-resets.js";
import { ClaudeQuotaState } from "./claude-quota-state.js";
import { CodexQuotaState } from "./codex-quota-state.js";
import { quotaAccountKey } from "./quota-account-key.js";
import { OmpClaudeLimitResetConsumeRequestMessageSchema } from "@omp-desktop/protocol/messages";
import {
  createManagedProxyFetch,
  createProxyFetch,
  resolveProxyUrlForPolicy,
  type ManagedProxyFetch,
} from "../../../../services/quota-fetcher/proxy-fetch.js";

const OMP_PROVIDER = "omp";
const DIRECT_PROXY_POLICY: ProxyPolicy = { enabled: false };
const OmpProxyPolicySchema = ProxyPolicySchema.omit({ antigravity: true });
const DEFAULT_OMP_BINARY = process.env.OMP_COMMAND?.trim() || "omp";
const QUESTION_RESPONSE_HEADER = "Response";
const codexResetConsumptions = new Map<
  string,
  {
    creditId: string;
    redeemRequestId: string;
    promise: Promise<OmpCodexResetCreditConsumeResult>;
  }
>();
const QUESTION_COMMENT_HEADER = "Comment";
const OMP_ASK_USER_FREEFORM_SENTINEL = "✏️ Type custom response...";
const OMP_ASK_FREEFORM_SENTINEL = "Other (type your own)";
const COMBINED_ASK_USER_METADATA = "ask_user_select_optional_comment";
const OMP_FILE_REFERENCE_SYSTEM_PROMPT =
  "In replies, use paths relative to the conversation workspace for files inside it. For files elsewhere, including build outputs from another working directory, use their full absolute paths in both inline code and Markdown link destinations.";
const OMP_WINDOWS_BASH_SYSTEM_PROMPT =
  "Windows environment: the bash tool uses POSIX/Bash syntax. Do not use PowerShell cmdlets or cmd.exe syntax unless you explicitly invoke powershell.exe or cmd.exe.";
const OMP_QR_PRESENTATION_SYSTEM_PROMPT =
  'For login, verification, authorization or preview QR scans, use present_image to share a clear, visually verified, uncropped screenshot or locally generated QR PNG on white. If unavailable, embed the local image in Markdown. Do not rely on read, a path or ASCII art alone. Team Workers should send the verified image path via team_send_message(to: "lead", urgent: true).';

export function getOmpPlatformSystemPrompt(
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return composeSystemPromptParts(
    OMP_FILE_REFERENCE_SYSTEM_PROMPT,
    platform === "win32" ? OMP_WINDOWS_BASH_SYSTEM_PROMPT : undefined,
    OMP_QR_PRESENTATION_SYSTEM_PROMPT,
  );
}
interface NodeSqliteStatement {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): { changes: number | bigint };
}
interface NodeSqliteDatabase {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatement;
}
export interface StoredOmpOAuthAccount {
  credentialId: number;
  accountNumber?: number;
  provider: string;
  identityKey?: string;
}

function parseStoredOmpSessionCredentialId(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const credentialId = Number(record.credentialId);
  return record.type === "oauth" && Number.isSafeInteger(credentialId) && credentialId > 0
    ? credentialId
    : undefined;
}

// COMPAT(ompSessionStickyCredential): OMP 18.0.10 records the credential chosen
// by its usage-aware selector here before exposing activeCredential over RPC.
// Remove this local read once the supported OMP floor always returns that field.
export function readStoredOmpSessionCredentialId(
  agentDbPath: string,
  providerId: string,
  sessionId: string,
): number | undefined {
  if (!existsSync(agentDbPath) || !providerId || !sessionId) return undefined;
  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    const row = database
      .prepare(
        "SELECT value FROM cache WHERE key = ? AND expires_at > CAST(strftime('%s','now') AS INTEGER)",
      )
      .all(`session:sticky:${providerId}:${sessionId}`)[0];
    return parseStoredOmpSessionCredentialId(row?.value);
  } catch {
    return undefined;
  } finally {
    database.close();
  }
}
interface StoredOmpOAuthAccountCredential
  extends
    StoredOmpOAuthAccount,
    CodexAccountQuotaCredential,
    ClaudeAccountQuotaCredential,
    CodexRoutingAccount {
  serializedData: string;
}

function parseStoredOmpOAuthAccountCredential(
  row: Record<string, unknown>,
): StoredOmpOAuthAccountCredential | null {
  const credentialId = Number(row.id);
  if (
    !Number.isSafeInteger(credentialId) ||
    credentialId <= 0 ||
    typeof row.provider !== "string" ||
    row.provider.length === 0 ||
    typeof row.data !== "string"
  ) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    return null;
  }
  const parsedCredential = z.record(z.string(), z.unknown()).safeParse(data);
  if (!parsedCredential.success) return null;
  const credential = parsedCredential.data;
  const accessToken = typeof credential.access === "string" ? credential.access.trim() : "";
  if (!accessToken) return null;
  const identityKey =
    typeof row.identity_key === "string" && row.identity_key.trim().length > 0
      ? row.identity_key.trim()
      : undefined;
  const accountId =
    typeof credential.accountId === "string" && credential.accountId.trim().length > 0
      ? credential.accountId.trim()
      : undefined;
  return {
    credentialId,
    provider: row.provider,
    serializedData: row.data,
    ...(identityKey ? { identityKey } : {}),
    accessToken,
    ...(accountId ? { accountId } : {}),
    ...(typeof credential.email === "string" ? { email: credential.email } : {}),
    ...(typeof credential.projectId === "string" ? { projectId: credential.projectId } : {}),
    ...(typeof credential.orgId === "string" ? { orgId: credential.orgId.trim() } : {}),
    ...(typeof credential.subscriptionType === "string"
      ? { subscriptionType: credential.subscriptionType }
      : {}),
    ...(typeof credential.rateLimitTier === "string"
      ? { rateLimitTier: credential.rateLimitTier }
      : {}),
  };
}

export function readStoredOmpOAuthAccountCredentials(
  agentDbPath: string,
  providerId = "openai-codex",
): StoredOmpOAuthAccountCredential[] {
  if (!existsSync(agentDbPath)) return [];
  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    const columns = new Set(
      database
        .prepare("PRAGMA table_info(auth_credentials)")
        .all()
        .map((row) => row.name)
        .filter((name): name is string => typeof name === "string"),
    );
    const requiredColumns = [
      "id",
      "provider",
      "credential_type",
      "data",
      "disabled_cause",
      "identity_key",
    ];
    if (requiredColumns.some((column) => !columns.has(column))) return [];
    return database
      .prepare(
        `SELECT id, provider, data, identity_key
         FROM auth_credentials
         WHERE provider = ? AND credential_type = 'oauth' AND disabled_cause IS NULL
         ORDER BY id`,
      )
      .all(providerId)
      .flatMap((row) => {
        const parsed = parseStoredOmpOAuthAccountCredential(row);
        return parsed ? [parsed] : [];
      });
  } finally {
    database.close();
  }
}

function openOmpCredentialDatabase(agentDbPath: string): NodeSqliteDatabase {
  const require = createRequire(import.meta.url);
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (path: string) => NodeSqliteDatabase;
  };
  const database = new DatabaseSync(agentDbPath);
  database.exec("PRAGMA busy_timeout = 5000");
  return database;
}

function assignStoredOmpOAuthAccountNumbers(
  database: NodeSqliteDatabase,
  accounts: StoredOmpOAuthAccount[],
): void {
  // Credential IDs are durable OMP references, not reusable provider-local account numbers.
  database.exec(`
    CREATE TABLE IF NOT EXISTS omp_desktop_account_numbers (
      credential_id INTEGER PRIMARY KEY,
      provider TEXT NOT NULL,
      account_number INTEGER NOT NULL CHECK (account_number > 0),
      UNIQUE (provider, account_number)
    );
    CREATE TRIGGER IF NOT EXISTS omp_desktop_release_disabled_account_number
    AFTER UPDATE OF disabled_cause ON auth_credentials
    WHEN NEW.disabled_cause IS NOT NULL
    BEGIN
      DELETE FROM omp_desktop_account_numbers WHERE credential_id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS omp_desktop_release_deleted_account_number
    AFTER DELETE ON auth_credentials
    BEGIN
      DELETE FROM omp_desktop_account_numbers WHERE credential_id = OLD.id;
    END;
    DELETE FROM omp_desktop_account_numbers
    WHERE NOT EXISTS (
      SELECT 1 FROM auth_credentials
      WHERE id = credential_id AND provider = omp_desktop_account_numbers.provider
        AND credential_type = 'oauth' AND disabled_cause IS NULL
    );
  `);
  const numbers = new Map(
    database
      .prepare("SELECT credential_id, account_number FROM omp_desktop_account_numbers")
      .all()
      .map((row) => [Number(row.credential_id), Number(row.account_number)] as const),
  );
  const usedByProvider = new Map<string, Set<number>>();
  for (const account of accounts) {
    let used = usedByProvider.get(account.provider);
    if (!used) {
      used = new Set();
      usedByProvider.set(account.provider, used);
    }
    const number = numbers.get(account.credentialId);
    if (number !== undefined) used.add(number);
  }
  const insert = database.prepare(
    "INSERT INTO omp_desktop_account_numbers (credential_id, provider, account_number) VALUES (?, ?, ?)",
  );
  const nextByProvider = new Map<string, number>();
  for (const account of accounts) {
    const existing = numbers.get(account.credentialId);
    if (existing !== undefined) {
      account.accountNumber = existing;
      continue;
    }
    const used = usedByProvider.get(account.provider)!;
    let number = nextByProvider.get(account.provider) ?? 1;
    while (used.has(number)) number += 1;
    insert.run(account.credentialId, account.provider, number);
    used.add(number);
    nextByProvider.set(account.provider, number + 1);
    account.accountNumber = number;
  }
}

export function readStoredOmpOAuthAccounts(agentDbPath: string): StoredOmpOAuthAccount[] {
  if (!existsSync(agentDbPath)) return [];

  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    const columns = new Set(
      database
        .prepare("PRAGMA table_info(auth_credentials)")
        .all()
        .map((row) => row.name)
        .filter((name): name is string => typeof name === "string"),
    );
    const requiredColumns = ["id", "provider", "credential_type", "disabled_cause", "identity_key"];
    if (requiredColumns.some((column) => !columns.has(column))) return [];

    database.exec("BEGIN IMMEDIATE");
    try {
      const accounts = database
        .prepare(
          `SELECT id, provider, identity_key
           FROM auth_credentials
           WHERE credential_type = 'oauth' AND disabled_cause IS NULL
           ORDER BY provider, id`,
        )
        .all()
        .flatMap((row): StoredOmpOAuthAccount[] => {
          const credentialId = Number(row.id);
          if (
            !Number.isSafeInteger(credentialId) ||
            credentialId <= 0 ||
            typeof row.provider !== "string" ||
            row.provider.length === 0
          ) {
            return [];
          }
          const identityKey =
            typeof row.identity_key === "string" && row.identity_key.trim().length > 0
              ? row.identity_key.trim()
              : undefined;
          return [
            {
              credentialId,
              provider: row.provider,
              ...(identityKey ? { identityKey } : {}),
            },
          ];
        });
      assignStoredOmpOAuthAccountNumbers(database, accounts);
      database.exec("COMMIT");
      return accounts;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.close();
  }
}

const OMP_DESKTOP_ACCOUNT_ORDER_FILE = "omp-desktop-account-order.json";

type OmpProviderAccountOrder = Record<string, number[]>;

function resolveOmpAccountOrderPath(agentDbPath: string): string {
  return join(dirname(agentDbPath), OMP_DESKTOP_ACCOUNT_ORDER_FILE);
}

function normalizeCredentialOrder(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  const order: number[] = [];
  for (const candidate of value) {
    if (!Number.isSafeInteger(candidate) || Number(candidate) <= 0 || seen.has(Number(candidate))) {
      continue;
    }
    const credentialId = Number(candidate);
    seen.add(credentialId);
    order.push(credentialId);
  }
  return order;
}

async function readOmpProviderAccountOrder(agentDbPath: string): Promise<OmpProviderAccountOrder> {
  try {
    const parsed = JSON.parse(await fs.readFile(resolveOmpAccountOrderPath(agentDbPath), "utf8"));
    if (!isRecord(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).map(([providerId, value]) => [
        providerId,
        normalizeCredentialOrder(value),
      ]),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    return {};
  }
}

export function sortStoredOmpOAuthAccounts(
  accounts: readonly StoredOmpOAuthAccount[],
  credentialOrder: readonly number[],
): StoredOmpOAuthAccount[] {
  const rank = new Map(credentialOrder.map((credentialId, index) => [credentialId, index]));
  return accounts
    .map((account, index) => ({ account, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.account.credentialId);
      const rightRank = rank.get(right.account.credentialId);
      if (leftRank === undefined && rightRank === undefined) return left.index - right.index;
      if (leftRank === undefined) return 1;
      if (rightRank === undefined) return -1;
      return leftRank - rightRank;
    })
    .map(({ account }) => account);
}

function tableExists(database: NodeSqliteDatabase, tableName: string): boolean {
  const rows = database
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .all(tableName) as Array<{ present?: number }>;
  return rows[0]?.present === 1;
}

export interface StoredOmpCredentialQuarantine {
  reason: string;
  untilMs: number | null;
}

export function readStoredOmpCredentialQuarantines(
  agentDbPath: string,
  nowMs = Date.now(),
): Map<number, StoredOmpCredentialQuarantine> {
  const result = new Map<number, StoredOmpCredentialQuarantine>();
  if (!existsSync(agentDbPath)) return result;
  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    if (!tableExists(database, "auth_credential_profiles")) return result;
    const rows = database
      .prepare(
        `SELECT p.credential_id, p.quarantined_reason, p.quarantined_until_ms
         FROM auth_credential_profiles AS p
         JOIN auth_credentials AS c ON c.id = p.credential_id
         WHERE c.disabled_cause IS NULL
           AND p.quarantined_reason IS NOT NULL
           AND (p.quarantined_until_ms IS NULL OR p.quarantined_until_ms > ?)`,
      )
      .all(nowMs) as Array<{
      credential_id?: unknown;
      quarantined_reason?: unknown;
      quarantined_until_ms?: unknown;
    }>;
    for (const row of rows) {
      const id = Number(row.credential_id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (typeof row.quarantined_reason !== "string" || !row.quarantined_reason.trim()) continue;
      const untilMs =
        typeof row.quarantined_until_ms === "number" && Number.isFinite(row.quarantined_until_ms)
          ? row.quarantined_until_ms
          : null;
      result.set(id, { reason: row.quarantined_reason.trim(), untilMs });
    }
    return result;
  } finally {
    database.close();
  }
}

function quarantineStoredCodexCredential(
  agentDbPath: string,
  account: StoredOmpOAuthAccountCredential,
  reason: CodexQuotaQuarantineReason,
): void {
  if (!existsSync(agentDbPath)) return;
  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    if (!tableExists(database, "auth_credential_profiles")) return;
    database
      .prepare(
        `INSERT INTO auth_credential_profiles (
           credential_id, installation_id, identity_seed, attestation_policy,
           proxy_route_json, quarantined_reason, quarantined_until_ms, created_at, updated_at
         )
         SELECT id, ?, ?, 'disabled', NULL, ?, NULL,
           CAST(strftime('%s','now') AS INTEGER),
           CAST(strftime('%s','now') AS INTEGER)
         FROM auth_credentials
         WHERE id = ? AND provider = 'openai-codex' AND credential_type = 'oauth'
           AND disabled_cause IS NULL AND data = ?
         ON CONFLICT(credential_id) DO UPDATE SET
           quarantined_reason = excluded.quarantined_reason,
           quarantined_until_ms = excluded.quarantined_until_ms,
           updated_at = CAST(strftime('%s','now') AS INTEGER)`,
      )
      .run(randomUUID(), randomUUID(), reason, account.credentialId, account.serializedData);
  } finally {
    database.close();
  }
}

export function disableStoredOmpProviderCredentials(
  agentDbPath: string,
  providerId: string,
): number {
  if (!existsSync(agentDbPath)) {
    throw new Error(`OMP credential database does not exist at ${agentDbPath}`);
  }
  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    const activeIds = database
      .prepare("SELECT id FROM auth_credentials WHERE provider = ? AND disabled_cause IS NULL")
      .all(providerId)
      .map((row) => Number(row.id))
      .filter((id) => Number.isSafeInteger(id) && id > 0);
    const result = database
      .prepare(
        `UPDATE auth_credentials
         SET disabled_cause = ?, updated_at = CAST(strftime('%s','now') AS INTEGER)
         WHERE provider = ? AND disabled_cause IS NULL`,
      )
      .run("deleted by user", providerId);
    if (activeIds.length > 0) {
      if (tableExists(database, "auth_credential_profiles")) {
        const delProfile = database.prepare(
          "DELETE FROM auth_credential_profiles WHERE credential_id = ?",
        );
        for (const id of activeIds) delProfile.run(id);
      }
      if (tableExists(database, "auth_credential_blocks")) {
        const delBlocks = database.prepare(
          "DELETE FROM auth_credential_blocks WHERE credential_id = ?",
        );
        for (const id of activeIds) delBlocks.run(id);
      }
    }
    return Number(result.changes);
  } finally {
    database.close();
  }
}

export function disableStoredOmpCredential(
  agentDbPath: string,
  providerId: string,
  credentialId: number,
): number {
  if (!Number.isSafeInteger(credentialId) || credentialId <= 0) {
    throw new Error(`Invalid OMP credential id '${credentialId}'`);
  }
  if (!existsSync(agentDbPath)) {
    throw new Error(`OMP credential database does not exist at ${agentDbPath}`);
  }
  const database = openOmpCredentialDatabase(agentDbPath);
  try {
    const result = database
      .prepare(
        `UPDATE auth_credentials
         SET disabled_cause = ?, updated_at = CAST(strftime('%s','now') AS INTEGER)
         WHERE id = ? AND provider = ? AND credential_type = 'oauth' AND disabled_cause IS NULL`,
      )
      .run("deleted by user", credentialId, providerId);
    const changes = Number(result.changes);
    if (changes > 0) {
      if (tableExists(database, "auth_credential_profiles")) {
        database
          .prepare("DELETE FROM auth_credential_profiles WHERE credential_id = ?")
          .run(credentialId);
      }
      if (tableExists(database, "auth_credential_blocks")) {
        database
          .prepare("DELETE FROM auth_credential_blocks WHERE credential_id = ?")
          .run(credentialId);
      }
    }
    return changes;
  } finally {
    database.close();
  }
}

export interface OmpAgentClientOptions {
  oauthAccounts?: readonly StoredOmpOAuthAccount[];
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  providerParams?: unknown;
  desktopConfigDir?: string;
  runtime?: OmpRuntime;
  localModelBridge?: LocalModelBridge;
  subagentCardScheduler?: OmpSubagentCardScheduler;
  providerIdleScheduler?: OmpProviderIdleScheduler;
  noTurnScheduler?: OmpNoTurnScheduler;
  usagePollScheduler?: OmpUsagePollScheduler;
  quotaFetch?: typeof fetch;
  quotaNow?: () => number;
  codexQuotaJitterMs?: () => number;
  codexQuotaMaxConcurrency?: number;
  sessionCredentialReader?: (providerId: string, sessionId: string) => number | undefined;
  automaticCredentialScheduler?: OmpAutomaticCredentialScheduler;
}

export interface OmpProviderIdleScheduler {
  waitForRetry(): Promise<void>;
}

export interface OmpNoTurnScheduler {
  waitForSettle(signal: AbortSignal): Promise<void>;
}

export interface OmpAutomaticCredentialScheduler {
  wait(delayMs: number, signal: AbortSignal): Promise<void>;
}

// COMPAT(ompDelayedLocalOnlyResult): OMP 17.0.5 can report a regular prompt as
// local-only shortly before an extension-queued model turn starts. Added in
// v0.2.0-beta.1; remove after January 20, 2027 once the minimum OMP version
// guarantees prompt_result waits for queued extension work.
const OMP_NO_TURN_SETTLE_MS = 5_000;

const OMP_SESSION_CREDENTIAL_READ_DELAYS_MS = [0, 20, 40, 80, 160] as const;
const OMP_AUTOMATIC_CREDENTIAL_RETRY_DELAYS_MS = [20, 40, 80, 160, 320, 640, 1_000] as const;
interface OmpPromptPayload {
  text: string;
  images?: OmpImageContent[];
}

interface OmpModelReference {
  provider?: string;
  id: string;
}

interface OmpPersistenceMetadata {
  cwd?: string;
  sandbox?: AgentSessionConfig["sandbox"];
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  systemPrompt?: string;
  backgroundOwnerId?: string;
  legacyBackgroundOwnerIds?: string[];
}

interface StartTurnResult {
  turnId: string;
}

interface OmpAgentSessionOptions {
  oauthAccounts?: readonly StoredOmpOAuthAccount[];
  automaticCredentialId?: number;
  automaticCredentialResolver?: (state: OmpSessionState) => Promise<number | undefined>;
  sessionCredentialReader?: (providerId: string, sessionId: string) => number | undefined;
  observeClaudeCompletion?: (message: OmpAgentMessage, state: OmpSessionState) => void;
  automaticCredentialScheduler?: OmpAutomaticCredentialScheduler;
  runtimeSession: OmpRuntimeSession;
  historyRuntimeSettings?: OmpHistoryInput["runtimeSettings"];
  config: AgentSessionConfig;
  getDefaultProxyPolicy?: () => ProxyPolicy;
  onClosed?: () => void;
  initialState: OmpSessionState;
  currentModeId?: string | null;
  logger: Logger;
  subagentCardScheduler?: OmpSubagentCardScheduler;
  providerIdleScheduler?: OmpProviderIdleScheduler;
  noTurnScheduler?: OmpNoTurnScheduler;
  usagePollScheduler?: OmpUsagePollScheduler;
  paseoTools?: PaseoToolCatalog;
  desktopTeam?: AgentLaunchContext["desktopTeam"];
  disabledBuiltInTools?: readonly string[];
  initialHostTools?: PaseoToolCatalog;
  blobDir?: string;
  backgroundDaemons?: OmpBackgroundDaemons;
  backgroundOwnerId?: string;
  legacyBackgroundOwnerIds?: readonly string[];
  /**
   * When false (resumed sessions), replayed session events are dropped until
   * the first prompt or agent_start so history is not re-emitted as live
   * timeline items.
   */
  live?: boolean;
  purpose?: AgentResumeSessionOptions["purpose"];
  deferredWorkflow?: OmpWorkflowSelection;
}

interface OmpGoalStart {
  objective: string;
  limits?: AgentGoalLimits;
  expectedId?: string;
  confirmed?: AgentGoalSnapshot;
}

function readGoalSnapshot(goal: OmpGoal | null | undefined): AgentGoalSnapshot | null {
  const parsed = AgentGoalSnapshotSchema.safeParse(goal);
  return parsed.success ? parsed.data : null;
}

function matchesGoalDraft(goal: AgentGoalSnapshot, draft: OmpGoalStart): boolean {
  return (
    (!draft.expectedId || goal.id === draft.expectedId) &&
    goal.objective === draft.objective &&
    goal.maxIterations === draft.limits?.maxIterations &&
    goal.timeBudgetSeconds === draft.limits?.timeBudgetSeconds &&
    goal.tokenBudget === draft.limits?.tokenBudget &&
    goal.acceptanceCommand === draft.limits?.acceptanceCommand
  );
}

function createOmpProviderIdleScheduler(): OmpProviderIdleScheduler {
  return {
    waitForRetry: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

function createOmpNoTurnScheduler(): OmpNoTurnScheduler {
  return {
    waitForSettle: async (signal) => {
      await delay(OMP_NO_TURN_SETTLE_MS, undefined, { signal });
    },
  };
}

function createOmpAutomaticCredentialScheduler(): OmpAutomaticCredentialScheduler {
  return {
    wait: async (delayMs, signal) => {
      await delay(delayMs, undefined, { signal });
    },
  };
}

interface OmpResumeConfig {
  cwd: string;
  modeId?: string;
  config: AgentSessionConfig;
}

interface ActiveAskUserDialog {
  allowComment: boolean;
  allowFreeform: boolean;
  allowMultiple: boolean;
}

interface PendingAskUserFollowUpResponse {
  comment: string | null;
  freeform: string | null;
}

interface ExtensionUiMappingOptions {
  provider?: AgentProvider;
  label?: string;
  combineOptionalComment?: boolean;
  allowFreeform?: boolean;
}

interface OmpSlashCommandInvocation {
  commandName: string;
  args?: string;
}
const OMP_OAUTH_ACCOUNT_FEATURE_ID = "oauth_account_credential";
const OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE = "automatic";
export const OMP_FAST_MODE_FEATURE_ID = "fast_mode";
const OMP_PLAN_APPROVAL_REQUEST_NAME = "OmpPlanApproval";
export const OMP_CHAT_TOOL_NAMES = ["read", "glob", "grep"] as const;
const OMP_TEAM_LEAD_TOOL_NAMES = [...OMP_CHAT_TOOL_NAMES, "ask"] as const;
const OMP_TEAM_WORKER_TOOL_NAMES = [...OMP_TEAM_LEAD_TOOL_NAMES, "edit", "write", "bash"] as const;

type OmpTeamToolPresentation = "team-lead" | "team-worker";
type OmpToolPresentation = "default" | "chat" | OmpTeamToolPresentation;

function isOmpTeamToolPresentation(
  presentation: OmpToolPresentation | null,
): presentation is OmpTeamToolPresentation {
  return presentation === "team-lead" || presentation === "team-worker";
}

function formatStoredOmpOAuthAccountLabel(account: StoredOmpOAuthAccount): string {
  const identityKey = account.identityKey?.trim();
  if (!identityKey) return `OAuth account #${account.accountNumber ?? account.credentialId}`;
  const parts = identityKey
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  const emailPart = parts.find((part) => part.toLowerCase().startsWith("email:"));
  if (!emailPart) return identityKey;
  const email = emailPart.slice(emailPart.indexOf(":") + 1).trim();
  if (!email) return identityKey;
  const qualifiers = parts.filter((part) => part !== emailPart);
  return qualifiers.length > 0 ? `${email} · ${qualifiers.join(" · ")}` : email;
}

function configuredOmpOAuthCredentialId(value: unknown): string | undefined {
  const configured = optionalString(value);
  return configured && configured !== OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE ? configured : undefined;
}

function normalizeOmpFastMode(value: unknown): OmpFastModeSelection | undefined {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === "off" || value === "on" || value === "ultrafast" ? value : undefined;
}

function configuredWorkerSpeed(config: AgentSessionConfig): OmpFastModeSelection | undefined {
  const value = config.featureValues?.[OMP_FAST_MODE_FEATURE_ID];
  if (value === undefined) return undefined;
  const selection = typeof value === "string" ? normalizeOmpFastMode(value) : undefined;
  if (!selection) throw new Error("Invalid OMP Team Worker speed");
  return selection;
}

function readOmpFastMode(state: OmpSessionState): OmpFastModeSelection {
  if (state.fastModeTier === "ultrafast") return "ultrafast";
  if (state.fastModeTier === "priority") return "on";
  if (state.fastModeTier !== undefined) return "off";
  return state.fastModeEnabled === true ? "on" : "off";
}

interface OmpFastModeStatus {
  fast: boolean;
  ultrafast: boolean;
  selection: OmpFastModeSelection;
  nativeTier?: string | null;
}

function createOmpFastFeature(fastMode: OmpFastModeStatus | undefined): AgentFeature | null {
  if (!fastMode || (!fastMode.fast && !fastMode.ultrafast)) return null;
  // Do not present an active native tier that this selector cannot represent as Standard.
  if (
    (fastMode.selection === "on" && !fastMode.fast) ||
    (fastMode.selection === "ultrafast" && !fastMode.ultrafast) ||
    (fastMode.nativeTier != null &&
      !["auto", "default", "priority", "ultrafast"].includes(fastMode.nativeTier))
  )
    return null;
  const details = {
    id: OMP_FAST_MODE_FEATURE_ID,
    label: "Fast mode",
    tooltip:
      "Requires provider access. Model capability does not guarantee account access or speed.",
    icon: "zap",
  };
  if (!fastMode.ultrafast) {
    return {
      ...details,
      type: "toggle",
      description: "Faster responses at higher cost.",
      value: fastMode.selection === "on",
    };
  }
  return {
    ...details,
    type: "select",
    description: "Choose a service tier. Faster tiers have higher usage costs.",
    value: fastMode.selection,
    options: [
      { id: "off", label: "Standard" },
      ...(fastMode.fast ? [{ id: "on", label: "Fast" }] : []),
      { id: "ultrafast", label: "Ultrafast" },
    ],
  };
}

function createOmpFeatures(
  config: AgentSessionConfig,
  oauthAccounts: readonly StoredOmpOAuthAccount[] = [],
  fastMode?: OmpFastModeStatus,
  activeCredential?: OmpSessionState["activeCredential"],
  nativePlanAvailable = true,
  teamAvailable = false,
  goalAvailable = true,
): AgentFeature[] {
  const features: AgentFeature[] = [
    createOmpWorkflowFeature(
      config.featureValues?.[OMP_WORKFLOW_FEATURE_ID],
      nativePlanAvailable,
      teamAvailable,
      goalAvailable && !config.internal && !config.sandbox,
    ),
  ];
  const modelProvider = parseModelReference(config.model ?? null)?.provider;
  const fastFeature = createOmpFastFeature(fastMode);
  if (fastFeature) features.push(fastFeature);
  const providerAccounts =
    modelProvider === "openai-codex"
      ? oauthAccounts.filter((account) => account.provider === modelProvider)
      : [];
  const activeCredentialId =
    activeCredential && activeCredential.provider === modelProvider
      ? activeCredential.credentialId
      : null;
  if (providerAccounts.length > 1) {
    const configuredCredentialId = configuredOmpOAuthCredentialId(
      config.featureValues?.[OMP_OAUTH_ACCOUNT_FEATURE_ID],
    );
    features.push({
      type: "select",
      id: OMP_OAUTH_ACCOUNT_FEATURE_ID,
      label: "OAuth account",
      description: "Let OMP choose automatically or pin one stored OAuth account to this session.",
      icon: "User",
      value:
        configuredCredentialId &&
        providerAccounts.some((account) => String(account.credentialId) === configuredCredentialId)
          ? configuredCredentialId
          : OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE,
      effectiveValue:
        activeCredentialId !== null &&
        providerAccounts.some((account) => account.credentialId === activeCredentialId)
          ? String(activeCredentialId)
          : null,
      options: [
        {
          id: OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE,
          label: "Automatic",
          description: "Let OMP choose the account for each session.",
          isDefault: true,
          metadata: { selectionMode: OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE },
        },
        ...providerAccounts.map((account) => ({
          id: String(account.credentialId),
          label: formatStoredOmpOAuthAccountLabel(account),
        })),
      ],
    });
  }
  return features;
}

function findOmpOAuthAccountFeature(
  features: readonly AgentFeature[],
): Extract<AgentFeature, { type: "select" }> | undefined {
  const feature = features.find((candidate) => candidate.id === OMP_OAUTH_ACCOUNT_FEATURE_ID);
  return feature?.type === "select" ? feature : undefined;
}

interface OmpProviderLoginFlow {
  providerId: string;
  runtimeSession: OmpRuntimeSession;
  unsubscribe: () => void;
  loginPromise: Promise<void>;
  inputRequestId?: string;
  completed: boolean;
  error?: Error;
  waitForActivity: Promise<void>;
  resolveActivity: () => void;
  timeout: NodeJS.Timeout;
}

type AutoCompactMode = boolean | "toggle" | "unknown";

function isOmpThinkingLevel(value: string | null | undefined): value is OmpThinkingLevel {
  return (
    value === "off" ||
    value === "minimal" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max" ||
    value === "persistent"
  );
}

function normalizeOmpThinkingOption(value: string | null | undefined): OmpThinkingLevel | null {
  if (!value) {
    return null;
  }
  return isOmpThinkingLevel(value) ? value : null;
}

function resolveLaunchThinkingOption(
  value: string | null | undefined,
): OmpThinkingLevel | undefined {
  const normalized = normalizeOmpThinkingOption(value);
  // Unrestricted sessions apply Persistent only after checking the live model.
  return normalized === "persistent" ? undefined : (normalized ?? undefined);
}

function buildConversationModelOptions(
  config: AgentSessionConfig,
  team: AgentLaunchContext["desktopTeam"],
) {
  const worker = team?.worker;
  return {
    model: config.model,
    // Workers cannot change thinking over RPC. Give the trusted SDK launch the
    // explicit selection on both create and resume, then verify its native state.
    thinkingOptionId: worker
      ? (normalizeOmpThinkingOption(config.thinkingOptionId) ?? undefined)
      : resolveLaunchThinkingOption(config.thinkingOptionId),
    desktopTeamWorker: worker,
    enableTeamWorkerSpeed: worker && configuredWorkerSpeed(config) !== undefined,
    desktopTeamAccountId: team?.accountId,
  };
}

function assertOmpPersistentThinkingSupported(model: OmpModel | null | undefined): void {
  if (!supportsOmpPersistentThinking(model)) {
    throw new Error("OMP Persistent thinking is unavailable for the current model");
  }
}

function parseAutoCompactMode(value: string | undefined): AutoCompactMode {
  const mode = (value ?? "toggle").trim().toLowerCase();
  if (mode === "on" || mode === "true" || mode === "enable" || mode === "enabled") {
    return true;
  }
  if (mode === "off" || mode === "false" || mode === "disable" || mode === "disabled") {
    return false;
  }
  if (mode === "toggle") {
    return "toggle";
  }
  return "unknown";
}

function ompModelSupportsImageInput(model: OmpModel | null | undefined): boolean {
  return model?.input?.includes("image") === true;
}

function renderTextOnlyImageHint(image: { data: string; mimeType: string }): string {
  try {
    const materialized = materializeProviderImage({
      data: image.data,
      mimeType: image.mimeType,
    });
    return `[Image available at: ${materialized.path}]`;
  } catch (error) {
    return `[Image attachment omitted: failed to write local file (${toDiagnosticErrorMessage(error)})]`;
  }
}

function convertPromptInput(
  prompt: AgentPromptInput,
  options: { model: OmpModel | null | undefined; sandbox?: AgentSessionConfig["sandbox"] },
): OmpPromptPayload {
  if (typeof prompt === "string") {
    return { text: prompt };
  }

  const textParts: string[] = [];
  const images: OmpImageContent[] = [];
  const forwardImages = ompModelSupportsImageInput(options.model);

  for (const block of prompt) {
    if (block.type === "text") {
      textParts.push(block.text);
      continue;
    }

    if (block.type === "image") {
      if (forwardImages) {
        images.push({
          type: "image",
          data: block.data,
          mimeType: block.mimeType,
        });
      } else {
        textParts.push(
          options.sandbox
            ? "[Image attachment omitted: selected model does not support images]"
            : renderTextOnlyImageHint(block),
        );
      }
      continue;
    }

    if (options.sandbox) {
      if (block.type !== "uploaded_file") throw new Error("Sandbox attachment type denied");
      const relativePath = path.isAbsolute(block.path)
        ? path.relative(options.sandbox.root, block.path)
        : block.path;
      if (
        !relativePath ||
        relativePath.startsWith("/") ||
        relativePath.split(/[\\/]/).some((part) => part === ".." || !part) ||
        /[:\\]/.test(relativePath) ||
        relativePath.includes("\0")
      )
        throw new Error("Sandbox attachment path denied");
      textParts.push(
        `Uploaded file: ${path.basename(relativePath)}\nPath: ${relativePath}\nMIME: ${block.mimeType}\nSize: ${block.size} bytes`,
      );
      continue;
    }
    textParts.push(renderPromptAttachmentAsText(block));
  }

  const payload: OmpPromptPayload = {
    text: textParts.join("\n\n"),
  };
  if (images.length > 0) {
    payload.images = images;
  }
  return payload;
}

function readPlainTextPromptInput(prompt: AgentPromptInput): string | null {
  if (typeof prompt === "string") {
    return prompt;
  }
  const textParts: string[] = [];
  for (const block of prompt) {
    if (block.type !== "text") {
      return null;
    }
    textParts.push(block.text);
  }
  return textParts.join("\n\n");
}

function parseModelReference(modelId: string | null): OmpModelReference | null {
  if (!modelId) {
    return null;
  }
  if (modelId.includes("/")) {
    const [provider, ...rest] = modelId.split("/");
    const id = rest.join("/");
    if (provider && id) {
      return { provider, id };
    }
  }
  if (modelId.includes(":")) {
    const [provider, ...rest] = modelId.split(":");
    const id = rest.join(":");
    if (provider && id) {
      return { provider, id };
    }
  }
  return { id: modelId };
}

function resolveOmpBtwAskOptions(options?: AgentBtwAskOptions): OmpBtwAskOptions | undefined {
  if (!options) return undefined;
  const resolved: OmpBtwAskOptions = {};
  if (options.modelId !== undefined) {
    const trimmed = options.modelId.trim();
    if (trimmed) {
      const parsedReference = parseModelReference(trimmed);
      if (!parsedReference?.provider) {
        throw new Error(`OMP model id must include a provider: ${options.modelId}`);
      }
      resolved.provider = parsedReference.provider;
      resolved.modelId = parsedReference.id;
    }
  }
  if (options.thinkingOptionId !== undefined) {
    const thinkingLevel = normalizeOmpThinkingOption(options.thinkingOptionId);
    if (!thinkingLevel) {
      throw new Error(`Invalid OMP thinking level: ${options.thinkingOptionId}`);
    }
    resolved.thinkingLevel = thinkingLevel;
  }
  return resolved.provider !== undefined || resolved.thinkingLevel !== undefined
    ? resolved
    : undefined;
}

/** Catalog-only defaults: never captures an active session's tier or account selection. */
export function createOmpDraftFeatures(input: {
  model: OmpModel;
  capabilities: OmpServiceTierCapabilities;
  nativePlanAvailable?: boolean;
}): AgentFeature[] {
  return createOmpFeatures(
    { provider: "omp", cwd: "" },
    [],
    {
      fast: input.capabilities.fastMode && isOmpPriorityModel(input.model, "catalog"),
      selection: "off",
      ultrafast:
        input.capabilities.fastMode &&
        input.capabilities.ultrafast &&
        isOmpDeclaredUltrafastModel(input.model),
    },
    undefined,
    input.nativePlanAvailable,
  );
}

function isOmpPriorityModel(model: OmpModel, source: "catalog" | "session"): boolean {
  const { provider, id, api, serviceTiers } = model;
  if (provider === "anthropic") {
    if (api && api !== "anthropic-messages") return false;
    // Direct Anthropic only: older Opus, Sonnet, and Haiku do not support fast mode.
    return (
      (id === "claude-opus-4-8" || id === "claude-opus-5" || id === "claude-opus-5-5") &&
      (serviceTiers === undefined || serviceTiers.includes("priority"))
    );
  }
  if (provider === "openrouter" || provider === "fireworks" || provider === "github-copilot")
    return false;
  const firstParty = provider === "openai" || provider === "openai-codex";
  if (!firstParty && !isOmpCompatibleGptModel(model)) return false;
  // Native Codex treats an empty tier list as unreported for priority, never for Ultra.
  if (
    serviceTiers !== undefined &&
    !(firstParty && api === "openai-codex-responses" && !serviceTiers.length)
  )
    return serviceTiers.includes("priority");
  // For draft metadata, a custom gateway without a declaration is not assumed
  // compatible. Retain native Fast on legacy live GPT-compatible runtimes.
  return firstParty || source === "session" || isOmpUltrafastModel(model);
}

function isOmpCompatibleGptModel(model: OmpModel): boolean {
  const { api, id, identity, name } = model;
  if (
    api !== "openai-completions" &&
    api !== "openai-responses" &&
    api !== "openai-codex-responses"
  )
    return false;
  const modelClass = isRecord(identity) ? identity.class : undefined;
  if (modelClass !== undefined) return modelClass === "openai";
  return /\bgpt(?:\b|\d)/i.test(`${id} ${name ?? ""}`);
}

function isOmpDeclaredUltrafastModel(model: OmpModel): boolean {
  if (model.provider === "openai-codex" && !model.serviceTiers?.includes("ultrafast")) return false;
  return (
    (model.serviceTiers === undefined || model.serviceTiers.includes("ultrafast")) &&
    isOmpUltrafastModel(model)
  );
}

function readOmpSessionFastMode(state: OmpSessionState): OmpFastModeStatus | undefined {
  const model = state.model;
  if (!model || typeof state.fastModeEnabled !== "boolean") return undefined;
  return {
    fast: isOmpPriorityModel(model, "session"),
    ultrafast: state.ultrafastSupported === true && isOmpDeclaredUltrafastModel(model),
    // Native enabled is a family preference; active means it reaches this model.
    selection: state.fastModeActive === false ? "off" : readOmpFastMode(state),
    nativeTier: state.fastModeTier,
  };
}

/** Overlay speed from a caller's current catalog without warming or fetching it. */
export function withOmpCatalogSpeed(
  features: AgentFeature[],
  models: readonly AgentModelDefinition[] | undefined,
  config: Pick<AgentSessionConfig, "model" | "featureValues">,
): AgentFeature[] {
  const reference = parseModelReference(config.model ?? null);
  if (!reference?.provider) return features;
  const modelId = `${reference.provider}/${reference.id}`;
  const model = models?.find(
    (candidate) =>
      candidate.isSelectable !== false &&
      (candidate.id === modelId || candidate.aliases?.includes(modelId)),
  );
  const draftFeatures = model?.metadata?.draftFeatures;
  if (!Array.isArray(draftFeatures)) return features;
  const parsed = AgentFeatureSchema.safeParse(
    draftFeatures.find(
      (feature: unknown) => isRecord(feature) && feature.id === OMP_FAST_MODE_FEATURE_ID,
    ),
  );
  if (!parsed.success) return features;
  const speed = parsed.data;
  const preferred = normalizeOmpFastMode(config.featureValues?.[OMP_FAST_MODE_FEATURE_ID]);
  if (speed.type === "toggle") {
    if (preferred === "on" || preferred === "off") speed.value = preferred === "on";
  } else if (preferred && speed.options.some((option) => option.id === preferred)) {
    speed.value = preferred;
  }
  return [...features, speed];
}

function parsePersistenceMetadata(metadata: AgentMetadata | undefined): OmpPersistenceMetadata {
  if (!metadata) {
    return {};
  }
  return {
    ...(typeof metadata.cwd === "string" ? { cwd: metadata.cwd } : {}),
    ...(metadata.sandbox !== undefined
      ? { sandbox: AgentSandboxSchema.parse(metadata.sandbox) }
      : {}),
    ...(typeof metadata.model === "string" ? { model: metadata.model } : {}),
    ...(typeof metadata.thinkingOptionId === "string"
      ? { thinkingOptionId: metadata.thinkingOptionId }
      : {}),
    ...(typeof metadata.modeId === "string"
      ? { modeId: metadata.modeId === "write" ? "ask" : metadata.modeId }
      : {}),
    ...(typeof metadata.systemPrompt === "string" ? { systemPrompt: metadata.systemPrompt } : {}),
    ...(typeof metadata.backgroundOwnerId === "string" && metadata.backgroundOwnerId
      ? { backgroundOwnerId: metadata.backgroundOwnerId }
      : {}),
    ...(Array.isArray(metadata.legacyBackgroundOwnerIds)
      ? {
          legacyBackgroundOwnerIds: metadata.legacyBackgroundOwnerIds.filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          ),
        }
      : {}),
  };
}

interface OmpEmittedUserMessage {
  item: Extract<AgentTimelineItem, { type: "user_message" }>;
  nativeText: string;
  turnId?: string;
}

interface OmpSubmittedUserMessage {
  text: string;
  displayText: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
  nativeState: "submitted" | "accepted_legacy" | "accepted_identified" | "withdrawn";
}

interface OmpSteeredUserMessage {
  text: string;
  displayText: string;
  clientMessageId: string | null;
  turnId: string;
  onConsumed?: () => void;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
}

interface OmpLiveUserMessageIdentity {
  clientMessageId: string | null;
  previous: OmpEmittedUserMessage | undefined;
  submittedSteer: OmpSteeredUserMessage | undefined;
  matchesSubmittedPrompt: boolean;
}

function assertOmpResumeSandboxCompatibility(
  saved: AgentSessionConfig["sandbox"],
  next: AgentSessionConfig["sandbox"],
): void {
  if (!saved || !next) return;
  if (saved.root !== next.root) throw new Error("Sandbox root changes require a new session");
  if (
    (saved.imageGeneration ?? false) !== (next.imageGeneration ?? false) ||
    (saved.javascript ?? false) !== (next.javascript ?? false) ||
    saved.network !== next.network
  ) {
    throw new Error("Sandbox capability changes require a new session");
  }
}

function buildResumeConfig(
  metadata: OmpPersistenceMetadata,
  overrides: Partial<AgentSessionConfig> | undefined,
  provider: AgentProvider,
): OmpResumeConfig {
  const overrideConfig = overrides ?? {};
  const sandbox = metadata.sandbox ?? overrideConfig.sandbox;
  assertOmpResumeSandboxCompatibility(metadata.sandbox, overrideConfig.sandbox);
  const cwd = sandbox?.root ?? overrideConfig.cwd ?? metadata.cwd ?? process.cwd();
  const model = overrideConfig.model ?? metadata.model;
  const thinkingOptionId = Object.hasOwn(overrideConfig, "thinkingOptionId")
    ? overrideConfig.thinkingOptionId
    : metadata.thinkingOptionId === "persistent" && model !== metadata.model
      ? undefined
      : metadata.thinkingOptionId;
  const modeId = overrideConfig.modeId ?? metadata.modeId;
  return {
    cwd,
    modeId,
    config: {
      ...overrideConfig,
      featureValues: overrideConfig.featureValues
        ? migrateOmpWorkflowValues(overrideConfig.featureValues)
        : undefined,
      provider,
      cwd,
      sandbox,
      model,
      thinkingOptionId,
      modeId,
      systemPrompt: overrideConfig.systemPrompt ?? metadata.systemPrompt,
    },
  };
}

function buildResumeStartInput(input: {
  resumeConfig: OmpResumeConfig;
  sessionFile: string;
  launchContext: AgentLaunchContext | undefined;
  launchMode: { modeId: string | null; extraArgs?: string[] };
  purpose?: AgentResumeSessionOptions["purpose"];
}): OmpStartSessionInput {
  return {
    cwd: input.resumeConfig.cwd,
    sandbox: input.resumeConfig.config.sandbox,
    proxyPolicy: input.resumeConfig.config.proxyPolicy,
    protocolMode: "rpc-ui",
    enableBtw: input.resumeConfig.config.internal !== true,
    enableGoalContinuation:
      input.resumeConfig.config.internal !== true && input.purpose !== "history",
    env: input.launchContext?.env,
    getImageGenerationConfig: input.launchContext?.getImageGenerationConfig,
    session: input.sessionFile,
    autoTitle: input.resumeConfig.config.internal !== true && input.purpose !== "history",
    ...(input.launchMode.modeId ? { modeId: input.launchMode.modeId } : {}),
    ...(input.launchMode.extraArgs ? { extraArgs: input.launchMode.extraArgs } : {}),
    systemPrompt: input.resumeConfig.config.sandbox
      ? input.resumeConfig.config.systemPrompt
      : composeSystemPromptParts(
          input.resumeConfig.config.systemPrompt,
          input.resumeConfig.config.daemonAppendSystemPrompt,
          getOmpPlatformSystemPrompt(),
        ),
  };
}

function readNativeMessageId(
  message: OmpAgentMessage & { id?: unknown; entryId?: unknown },
): string | undefined {
  if (typeof message.id === "string") {
    return message.id;
  }
  return typeof message.entryId === "string" ? message.entryId : undefined;
}

function isSameOmpAssistantRequest(
  current: Extract<OmpAgentMessage, { role: "assistant" }>,
  message: Extract<OmpAgentMessage, { role: "assistant" }>,
): boolean {
  if (current === message) return true;
  if (current.responseId && message.responseId) return current.responseId === message.responseId;
  return typeof current.timestamp === "number" && current.timestamp === message.timestamp;
}

function isOmpRequestAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }

  return /\brequest was aborted\b|\babort(ed)?\b/i.test(toDiagnosticErrorMessage(error));
}

function resolveThinkingOptionId(
  cachedThinkingOptionId: string | null,
  state: OmpSessionState,
): OmpThinkingLevel | null {
  if (state.thinkingLevel === "persistent") {
    return supportsOmpPersistentThinking(state.model) ? "persistent" : null;
  }
  return normalizeOmpThinkingOption(
    cachedThinkingOptionId === "persistent"
      ? state.thinkingLevel
      : (cachedThinkingOptionId ?? state.thinkingLevel),
  );
}

function modelToId(model: OmpModel | null | undefined): string | null {
  return model?.provider && model.id ? `${model.provider}/${model.id}` : null;
}

function ompAssistantText(message: Extract<OmpAgentMessage, { role: "assistant" }>): string | null {
  const text = message.content
    .flatMap((part) => {
      if (part.type === "text") {
        return [part.text];
      }
      if (part.type === "thinking") {
        return [part.thinking];
      }
      return [];
    })
    .join("\n\n")
    .trim();
  return text.length > 0 ? text : null;
}

const URL_CREDENTIALS_PATTERN = /\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+(?::[^\s/@]*)?@/giu;
const PROXY_AUTHORIZATION_PATTERN =
  /\b(Proxy-Authorization\s*[:=]\s*)(?:Basic|Bearer)\s+[^\s,;)]+/giu;

function formatOmpErrorMessage(message: Extract<OmpAgentMessage, { role: "assistant" }>): string {
  const rawError = message.errorMessage?.trim() ?? "";
  const reportedStatus = message.errorStatus;
  const status =
    typeof reportedStatus === "number" &&
    Number.isInteger(reportedStatus) &&
    reportedStatus >= 400 &&
    reportedStatus < 600
      ? reportedStatus
      : null;
  if (status === 407 && /\bproxy\b/iu.test(rawError)) {
    const code = /\bcode\s*[:=]\s*([a-z\d][a-z\d._-]{0,63})\b/iu.exec(rawError)?.[1];
    const details = [`HTTP ${status}`, code].filter(Boolean);
    return `Provider request failed: proxy tunnel rejected (${details.join(", ")})`;
  }

  const headline = rawError || "Provider request failed";
  const details = [
    status ? `HTTP ${status}` : null,
    message.stopReason ? `stopReason=${message.stopReason}` : null,
    message.provider && message.model ? `model=${message.provider}/${message.model}` : null,
    message.responseModel ? `responseModel=${message.responseModel}` : null,
    message.responseId ? `responseId=${message.responseId}` : null,
  ].filter((detail): detail is string => detail !== null);
  const partialText = ompAssistantText(message);
  if (partialText) {
    details.push(`partial=${JSON.stringify(partialText.slice(0, 500))}`);
  }
  const formatted = details.length > 0 ? `${headline} (${details.join(", ")})` : headline;
  return formatted
    .replace(URL_CREDENTIALS_PATTERN, "$1[redacted]@")
    .replace(PROXY_AUTHORIZATION_PATTERN, "$1[redacted]");
}

function latestOmpErrorMessage(messages: OmpAgentMessage[]): string | null {
  const latestAssistant = messages.findLast((message) => message.role === "assistant");
  if (!latestAssistant) {
    return null;
  }
  const reportedStatus = latestAssistant.errorStatus;
  const hasHttpErrorStatus =
    typeof reportedStatus === "number" &&
    Number.isInteger(reportedStatus) &&
    reportedStatus >= 400 &&
    reportedStatus < 600;
  if (
    latestAssistant.stopReason !== "error" &&
    !latestAssistant.errorMessage?.trim() &&
    !hasHttpErrorStatus
  ) {
    return null;
  }
  return formatOmpErrorMessage(latestAssistant);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOmpYamlDocument(configYaml: string) {
  const document = parseDocument(configYaml);
  if (document.errors.length > 0) {
    throw new Error(`Invalid OMP models.yml: ${document.errors[0]}`);
  }
  return document;
}

function parseOmpModelsDocument(configYaml: string) {
  const document: Document = parseOmpYamlDocument(configYaml);
  const root = document.toJS() as unknown;
  if (root === null) {
    const mapping = document.createNode({});
    mapping.commentBefore = document.contents?.commentBefore;
    mapping.comment = document.contents?.comment;
    document.contents = mapping;
  } else if (!isRecord(root)) {
    throw new Error("OMP models.yml root must be an object");
  }
  const providers = isRecord(root) ? root.providers : undefined;
  if (providers !== undefined && !isRecord(providers)) {
    throw new Error("OMP models.yml providers must be an object");
  }
  return { document, providers: isRecord(providers) ? providers : null };
}

const YAML_TO_STRING_OPTIONS = {
  collectionStyle: "block",
  indent: 2,
  lineWidth: 0,
} as const;

export function formatOmpModelsYaml(configYaml: string): string {
  return parseOmpYamlDocument(configYaml).toString(YAML_TO_STRING_OPTIONS);
}

/**
 * OMP `--mode rpc` / `rpc-ui` exits before the ready frame when no authenticated
 * or keyless model exists. Desktop still needs that process to list OAuth login
 * providers. This keyless stub lets RPC boot; management UI and catalogs hide it.
 */
export const OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID = "omp-desktop-bootstrap";

const OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER = {
  baseUrl: "http://127.0.0.1:9/v1",
  api: "openai-completions",
  auth: "none",
  models: [{ id: "bootstrap" }],
} as const;

function isOmpRpcMissingModelError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no models available|no default model selected/i.test(message);
}

export function mergeOmpDesktopRpcBootstrapIntoModelsYaml(configYaml: string): string {
  const { document } = parseOmpModelsDocument(configYaml);
  if (document.hasIn(["providers", OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID])) {
    return document.toString(YAML_TO_STRING_OPTIONS);
  }
  document.setIn(["providers", OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID], {
    baseUrl: OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER.baseUrl,
    api: OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER.api,
    auth: OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER.auth,
    models: [{ id: "bootstrap" }],
  });
  return document.toString(YAML_TO_STRING_OPTIONS);
}

export function stripOmpDesktopRpcBootstrapFromModelsYaml(configYaml: string): string {
  try {
    const { document, providers } = parseOmpModelsDocument(configYaml);
    if (!providers || !(OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID in providers)) {
      return configYaml;
    }
    document.deleteIn(["providers", OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID]);
    return formatOmpModelsYaml(document.toString());
  } catch {
    return configYaml;
  }
}

function isOmpDesktopRpcBootstrapModel(model: AgentModelDefinition): boolean {
  const metadata = model.metadata;
  if (isRecord(metadata) && metadata.provider === OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID) {
    return true;
  }
  return model.id.startsWith(`${OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID}/`);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readActiveAskUserDialog(toolName: string, args: unknown): ActiveAskUserDialog | null {
  if (toolName !== "ask_user" || !isRecord(args)) {
    return null;
  }
  return {
    allowComment: optionalBoolean(args.allowComment) ?? false,
    allowFreeform: optionalBoolean(args.allowFreeform) ?? true,
    allowMultiple: optionalBoolean(args.allowMultiple) ?? false,
  };
}

function isOptionalInputPlaceholder(placeholder: string | undefined): boolean {
  return /\boptional\b|\bskip\b/i.test(placeholder ?? "");
}

function getInputQuestionTitle(title: string | undefined, placeholder: string | undefined): string {
  if (!isOptionalInputPlaceholder(placeholder)) {
    return title ?? "Enter a value";
  }
  if (/\bcomment\b/i.test(`${title ?? ""}\n${placeholder ?? ""}`)) {
    return "Optional comment";
  }
  return "Optional response";
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isOmpAskUserFreeformOption(option: string): boolean {
  return option === OMP_ASK_USER_FREEFORM_SENTINEL || option === OMP_ASK_FREEFORM_SENTINEL;
}

function mapExtensionUiRequestToPermission(
  event: Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
  options: ExtensionUiMappingOptions = {},
): AgentPermissionRequest | null {
  const provider = options.provider ?? OMP_PROVIDER;
  const label = options.label ?? "OMP";
  switch (event.method) {
    case "select": {
      const selectOptions = readStringArray(event.options);
      if (options.combineOptionalComment) {
        return buildCombinedAskUserQuestionPermission(event, {
          provider,
          label,
          question: optionalString(event.title) ?? "Select an option",
          options: selectOptions,
          allowFreeform: options.allowFreeform === true,
        });
      }
      const freeformSentinel = selectOptions.find(isOmpAskUserFreeformOption);
      const visibleOptions = freeformSentinel
        ? selectOptions.filter((option) => option !== freeformSentinel)
        : selectOptions;
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: optionalString(event.title) ?? "Select an option",
        options: visibleOptions,
        multiSelect: false,
        ...(freeformSentinel ? { allowOther: true, freeformSentinel } : {}),
      });
    }
    case "input": {
      const placeholder = optionalString(event.placeholder);
      const title = optionalString(event.title);
      const allowEmpty = isOptionalInputPlaceholder(placeholder);
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: getInputQuestionTitle(title, placeholder),
        options: [],
        multiSelect: false,
        ...(placeholder ? { placeholder } : {}),
        ...(allowEmpty ? { allowEmpty: true, dismissLabel: "Skip" } : {}),
      });
    }
    case "editor":
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: optionalString(event.title) ?? "Edit text",
        options: [],
        multiSelect: false,
      });
    case "confirm":
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: [optionalString(event.title), optionalString(event.message)]
          .filter(Boolean)
          .join("\n\n"),
        options: ["Yes", "No"],
        multiSelect: false,
      });
    default:
      return null;
  }
}

function isExtensionUiRequestEvent(
  event: OmpRuntimeEvent,
): event is Extract<OmpRuntimeEvent, { type: "extension_ui_request" }> {
  return event.type === "extension_ui_request" && typeof event.id === "string";
}

function isProcessExitEvent(
  event: OmpRuntimeEvent,
): event is Extract<OmpRuntimeEvent, { type: "process_exit" }> {
  return event.type === "process_exit" && typeof event.error === "string";
}

function isOmpAgentSessionEvent(event: OmpRuntimeEvent): event is OmpAgentSessionEvent {
  switch (event.type) {
    case "agent_start":
    case "turn_start":
    case "message_start":
    case "message_end":
    case "message_update":
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
    case "compaction_start":
    case "compaction_end":
    case "agent_end":
      return true;
    default:
      return false;
  }
}

function buildExtensionUiQuestionPermission(
  event: Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
  input: {
    provider: AgentProvider;
    label: string;
    question: string;
    options: string[];
    multiSelect: boolean;
    placeholder?: string;
    allowOther?: boolean;
    allowEmpty?: boolean;
    dismissLabel?: string;
    freeformSentinel?: string;
  },
): AgentPermissionRequest {
  return {
    id: event.id,
    provider: input.provider,
    name: `${input.label} ${event.method}`,
    kind: "question",
    title: input.question,
    input: {
      questions: [
        {
          question: input.question,
          header: QUESTION_RESPONSE_HEADER,
          options: input.options.map((label) => ({ label })),
          multiSelect: input.multiSelect,
          ...(input.allowOther ? { allowOther: true } : {}),
          ...(input.placeholder ? { placeholder: input.placeholder } : {}),
          ...(input.allowEmpty ? { allowEmpty: true } : {}),
          ...(input.dismissLabel ? { dismissLabel: input.dismissLabel } : {}),
        },
      ],
    },
    metadata: {
      extensionUiMethod: event.method,
      answerHeader: QUESTION_RESPONSE_HEADER,
      ...(input.freeformSentinel
        ? { freeformSentinel: input.freeformSentinel, selectOptions: input.options }
        : {}),
    },
  };
}

function buildCombinedAskUserQuestionPermission(
  event: Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
  input: {
    provider: AgentProvider;
    label: string;
    question: string;
    options: string[];
    allowFreeform: boolean;
  },
): AgentPermissionRequest {
  const freeformSentinel =
    input.options.find(isOmpAskUserFreeformOption) ?? OMP_ASK_USER_FREEFORM_SENTINEL;
  const visibleOptions = input.options.filter((option) => option !== freeformSentinel);
  const allowOther = input.allowFreeform || visibleOptions.length !== input.options.length;
  return {
    id: event.id,
    provider: input.provider,
    name: `${input.label} ask_user`,
    kind: "question",
    title: input.question,
    input: {
      questions: [
        {
          question: input.question,
          header: QUESTION_RESPONSE_HEADER,
          options: visibleOptions.map((label) => ({ label })),
          multiSelect: false,
          ...(allowOther ? { allowOther: true } : {}),
        },
        {
          question: "Optional comment",
          header: QUESTION_COMMENT_HEADER,
          options: [],
          multiSelect: false,
          placeholder: "Optional comment (press Enter to skip)...",
          allowEmpty: true,
        },
      ],
    },
    metadata: {
      extensionUiMethod: event.method,
      answerHeader: QUESTION_RESPONSE_HEADER,
      commentHeader: QUESTION_COMMENT_HEADER,
      combinedAskUser: COMBINED_ASK_USER_METADATA,
      selectOptions: visibleOptions,
      ...(allowOther ? { freeformSentinel } : {}),
    },
  };
}

function permissionAnswer(input: AgentMetadata | undefined, header: string): string | null {
  const answers = isRecord(input?.answers) ? input.answers : null;
  if (!answers) {
    return null;
  }
  const answer = answers[header];
  return typeof answer === "string" ? answer : null;
}

function firstPermissionAnswer(input: AgentMetadata | undefined): string | null {
  const answers = isRecord(input?.answers) ? input.answers : null;
  if (!answers) {
    return null;
  }
  const first = Object.values(answers).find((value) => typeof value === "string");
  return typeof first === "string" ? first : null;
}

function isCombinedAskUserPermission(request: AgentPermissionRequest): boolean {
  return request.metadata?.combinedAskUser === COMBINED_ASK_USER_METADATA;
}

function buildCombinedAskUserSelectionResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): {
  uiResponse: { value?: string; cancelled?: boolean };
  pendingResponse: PendingAskUserFollowUpResponse | null;
} {
  if (response.behavior === "deny") {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const answer = permissionAnswer(response.updatedInput, QUESTION_RESPONSE_HEADER);
  if (answer === null) {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const selectOptions = readStringArray(request.metadata?.selectOptions);
  const freeformSentinel = optionalString(request.metadata?.freeformSentinel);
  const isFreeform = Boolean(freeformSentinel) && !selectOptions.includes(answer);
  const comment = permissionAnswer(response.updatedInput, QUESTION_COMMENT_HEADER) ?? "";
  return {
    uiResponse: { value: isFreeform ? freeformSentinel : answer },
    pendingResponse: {
      comment,
      freeform: isFreeform ? answer : null,
    },
  };
}

function buildInlineFreeformSelectionResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): {
  uiResponse: { value?: string; cancelled?: boolean };
  pendingResponse: PendingAskUserFollowUpResponse | null;
} {
  if (response.behavior === "deny") {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const answer = permissionAnswer(response.updatedInput, QUESTION_RESPONSE_HEADER);
  const freeformSentinel = optionalString(request.metadata?.freeformSentinel);
  if (answer === null || !freeformSentinel) {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const selectOptions = readStringArray(request.metadata?.selectOptions);
  const isFreeform = !selectOptions.includes(answer);
  return {
    uiResponse: { value: isFreeform ? freeformSentinel : answer },
    pendingResponse: isFreeform ? { comment: null, freeform: answer } : null,
  };
}

function buildExtensionUiResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): { value?: string; confirmed?: boolean; cancelled?: boolean } {
  if (response.behavior === "deny") {
    return { cancelled: true };
  }

  const method = optionalString(request.metadata?.extensionUiMethod);
  const answer = firstPermissionAnswer(response.updatedInput);
  if (answer === null) {
    return { cancelled: true };
  }

  if (method === "confirm") {
    return { confirmed: /^yes$/i.test(answer.trim()) };
  }
  return { value: answer };
}

function createRuntime(
  logger: Logger,
  runtimeSettings: ProviderRuntimeSettings | undefined,
  disabledBuiltInTools: readonly string[] | undefined,
  localModelBridge?: LocalModelBridge,
): OmpRuntime {
  if (resolveOmpBackend(runtimeSettings) === "sdk") {
    return new OmpSdkRuntime({ logger, runtimeSettings, disabledBuiltInTools, localModelBridge });
  }
  return new OmpCliRuntime({
    logger,
    runtimeSettings,
    disabledBuiltInTools,
    localModelBridge,
    command: [DEFAULT_OMP_BINARY],
    commandsRpcName: "get_available_commands",
  });
}

interface OmpNativeTaskCall {
  toolCall: OmpTrackedToolCall;
  status: "running" | "completed" | "failed" | "canceled";
  result: OmpToolResult;
  error: unknown;
  turnId: string | undefined;
  lastEmission?: string;
}

export class OmpAgentSession implements AgentSession {
  readonly provider: AgentProvider = OMP_PROVIDER;
  readonly capabilities: AgentCapabilityFlags = { ...OMP_AGENT_CAPABILITIES };
  readonly features: AgentFeature[];

  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private readonly blobDir: string | undefined;
  private readonly historyRuntimeSettings?: OmpHistoryInput["runtimeSettings"];
  private readonly activeToolCalls = new Map<string, OmpTrackedToolCall>();
  private lastWorkingIntent: { turnId: string; intent: string } | null = null;
  private readonly nativeTaskCalls = new Map<string, OmpNativeTaskCall>();
  private readonly activeRuntimeToolCalls = new Map<
    string,
    Extract<AgentTimelineItem, { type: "tool_call" }>
  >();
  private readonly pendingExtensionUiRequests = new Map<string, AgentPermissionRequest>();
  private activeAskUserDialog: ActiveAskUserDialog | null = null;
  private pendingAskUserFollowUpResponse: PendingAskUserFollowUpResponse | null = null;
  private activeTurnId: string | null = null;
  private activeTurnGeneration = 0;
  private composerPrediction: {
    turnId: string;
    generation: number;
    modelRevision: number;
    result?: Promise<string | null>;
  } | null = null;
  private pendingTurnAdmission: { turnId: string; controller: AbortController } | null = null;
  private activeClientMessageId: string | null = null;
  private activeAssistantMessageId: string | null = null;
  private activeTurnTerminalAssistantMessage: OmpAgentMessage | null = null;
  private deferredPlanReview: OmpPlanReview | undefined;
  private resolvingPlanApproval = false;
  private activeTurnStarted = false;
  private activeTurnHasUserMessage = false;
  private hasConversationUserMessage = false;
  private readonly resumedSession: boolean;
  private activeNoTurnPromptItem: Extract<AgentTimelineItem, { type: "user_message" }> | null =
    null;
  private activeNoTurnPersistence: Promise<string> | null = null;
  private activeNoTurnPromptInput: AgentPromptInput | null = null;
  private readonly pendingNoTurnOutputs: Array<{
    turnId: string;
    message: string;
  }> = [];
  private activePromptRequestId: string | null = null;
  private activePromptAgentInvoked: boolean | null = null;
  private activePromptAwaitingAck = false;
  private readonly pendingPromptResults = new Map<string, OmpPromptResult>();
  private pendingNoTurnCompletionAbort: AbortController | null = null;
  private suppressAutonomousEventsAfterInterrupt = false;
  private activeInterrupt: { turnId: string | null; reason: AgentInterruptReason } | null = null;
  private lastKnownThinkingOptionId: string | null;
  private outOfBandCompactionEmit: ((event: AgentStreamEvent) => void) | null = null;
  private outOfBandCompactionStarted = false;
  private outOfBandCompactionCompleted = false;
  private commandCache: { commands: AgentSlashCommand[]; withBtw: AgentSlashCommand[] } | null =
    null;
  private readonly subagentIndex = new OmpSubagentIndex();
  private readonly subagentCardTracker: OmpSubagentCardTracker;
  private readonly subagentSubscription: Promise<void>;
  private subagentHistoryTail: Promise<void> = Promise.resolve();
  private subagentHistoryLoading = false;
  private readonly queuedSubagentRuntimeEvents: OmpRuntimeEvent[] = [];
  private lastTodoItem: Extract<AgentTimelineItem, { type: "todo" }> | null = null;
  private state: OmpSessionState;
  private sessionTitle: Extract<AgentStreamEvent, { type: "session_title_changed" }> | null = null;
  private titleRevision = 0;
  private currentModeId: string | null;
  private activeWorkflowMode: "plan" | null = null;
  private nativeGoal: AgentGoalSnapshot | null = null;
  private goalStart: OmpGoalStart | null = null;
  private goalOnNextPrompt = false;
  private pendingGoalPrompt: string | null = null;
  private droppingGoal = false;
  private goalTurn = false;
  private restoredGoalNeedsCheck = false;
  private workflowControls = Promise.resolve();
  private readonly providerIdleScheduler: OmpProviderIdleScheduler;
  private readonly noTurnScheduler: OmpNoTurnScheduler;
  private readonly usagePoller: OmpUsagePoller;
  private readonly nativeUsage = new OmpNativeUsageTracker();
  private nativeUsagePublishedAt = 0;
  private readonly automaticCredentialId?: number;
  private readonly automaticCredentialResolver?: (
    state: OmpSessionState,
  ) => Promise<number | undefined>;
  private readonly automaticCredentialScheduler: OmpAutomaticCredentialScheduler;
  private automaticCredentialRefresh: Promise<void> | null = null;
  private automaticCredentialRetryAbort: AbortController | null = null;
  private automaticCredentialRetryIndex = 0;
  private automaticCredentialGeneration = 0;
  private credentialRevision = 0;
  private nativeCredentialEvidence = false;
  private pendingNativeCredentialEvent = false;
  private credentialRequestEvidence = false;
  private unconfirmedCredentialId: number | undefined;
  private credentialMessage: Extract<OmpAgentMessage, { role: "assistant" }> | null = null;
  private closed = false;
  private terminationConfirmed = false;
  private live: boolean;
  private readonly chatProDeliveries = new ChatProDeliveries();
  private initialUsageProbeStarted = false;
  private readonly emittedUserMessageIds = new Set<string>();
  private readonly submittedUserMessages = new Map<string, OmpSubmittedUserMessage>();
  private readonly emittedClientUserMessages = new Map<string, OmpEmittedUserMessage>();
  private lastEmittedLiveUserMessage: OmpEmittedUserMessage | null = null;
  private lastSubmittedPromptText: string | null = null;
  private lastSubmittedPromptDisplayText: string | null = null;
  private lastSubmittedPromptClientMessageId: string | null = null;
  private readonly pendingSteeredUserMessages: OmpSteeredUserMessage[] = [];
  // Null indicates that a Team transition or verification has not been confirmed.
  private toolPresentation: OmpToolPresentation | null = "default";
  private activeHostTools?: PaseoToolCatalog;
  private confirmedTeamToolPresentation: {
    definition: string;
    activeTools: readonly string[];
  } | null = null;
  private teamWorkflowChanging = false;
  /** Undefined means a control failed and native state must be confirmed before prompting. */
  private desktopTeamAccountId: number | null | undefined;
  private chatTurnActive: boolean;
  private chatContextResetPending = false;
  private readonly backgroundDaemons?: OmpBackgroundDaemons;
  private readonly backgroundOwnerId: string;
  private readonly legacyBackgroundOwnerIds: readonly string[];
  private backgroundOwnershipTransition = false;
  private runtimeUnloading = 0;
  private btwRevision = 0;
  private btwRuntimeExited = false;
  private pendingBtwAsks = 0;
  private btwStream?: { recordId: string; turnIndex: number; offset: number };
  private readonly btwControls: AgentBtwControls = {
    ask: async (question, recordId, options) => {
      const native = this.requireBtwControls();
      const nativeOptions = resolveOmpBtwAskOptions(options);
      this.pendingBtwAsks++;
      try {
        if (nativeOptions?.thinkingLevel === "persistent") {
          const model = nativeOptions.modelId
            ? (await this.runtimeSession.getAvailableModels()).find(
                (candidate) =>
                  candidate.provider === nativeOptions.provider &&
                  candidate.id === nativeOptions.modelId,
              )
            : (await this.runtimeSession.getState()).model;
          assertOmpPersistentThinkingSupported(model);
        }
        return await this.runBtwRequest(() => native.ask(question, recordId, nativeOptions));
      } finally {
        this.pendingBtwAsks--;
      }
    },
    cancel: (recordId) => this.runBtwRequest(() => this.requireBtwControls().cancel(recordId)),
    history: () => this.runBtwRequest(() => this.requireBtwControls().history()),
  };
  private readonly observeClaudeCompletion?: OmpAgentSessionOptions["observeClaudeCompletion"];
  private streamedClaudeCompletionKey: string | null = null;
  private streamedClaudeCompletionMessage: OmpAgentMessage | null = null;
  private readonly getDefaultProxyPolicy: () => ProxyPolicy;
  private readonly onClosed?: () => void;
  private proxyPolicyUpdate: Promise<void> = Promise.resolve();
  private readonly purpose: AgentResumeSessionOptions["purpose"];

  constructor(options: OmpAgentSessionOptions) {
    this.runtimeSession = options.runtimeSession;
    this.config = options.config;
    this.live = options.live ?? true;
    this.purpose = options.purpose;
    this.desktopTeam = options.desktopTeam;
    if (this.desktopTeam?.worker && this.purpose !== "history") {
      this.workerSpeed = configuredWorkerSpeed(this.config);
    }
    if (
      this.runtimeSession.btw &&
      !this.config.sandbox &&
      !this.config.internal &&
      !this.desktopTeam?.worker &&
      options.initialState.desktopTeamWorker !== true
    ) {
      this.capabilities.supportsBtw = true;
    }
    this.desktopTeamAccountId = options.desktopTeam?.accountId ?? null;
    this.disabledBuiltInTools = options.disabledBuiltInTools ?? [];
    this.activeHostTools = options.initialHostTools;
    this.getDefaultProxyPolicy = options.getDefaultProxyPolicy ?? (() => DIRECT_PROXY_POLICY);
    this.onClosed = options.onClosed;
    this.blobDir = options.blobDir;
    this.historyRuntimeSettings = options.historyRuntimeSettings;
    this.backgroundDaemons = options.backgroundDaemons;
    this.backgroundOwnerId = options.backgroundOwnerId ?? options.initialState.sessionId;
    this.legacyBackgroundOwnerIds = options.legacyBackgroundOwnerIds ?? [];
    this.oauthAccounts = [...(options.oauthAccounts ?? [])];
    this.automaticCredentialId = options.automaticCredentialId;
    this.automaticCredentialResolver = options.automaticCredentialResolver;
    this.sessionCredentialReader = options.sessionCredentialReader;
    this.observeClaudeCompletion = options.observeClaudeCompletion;
    this.automaticCredentialScheduler =
      options.automaticCredentialScheduler ?? createOmpAutomaticCredentialScheduler();
    this.state = options.initialState;
    this.updateSessionTitle(this.state.sessionId, this.state.sessionName, this.state.titleSource);
    this.nativeCredentialEvidence = options.initialState.activeCredential !== undefined;
    const initialTodo = mapOmpTodoState(this.state)[0];
    this.lastTodoItem = initialTodo?.type === "todo" ? initialTodo : null;
    const configuredModeId = options.currentModeId ?? null;
    const configuredWorkflowMode = normalizeOmpWorkflowSelection(
      options.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID],
    );
    this.currentModeId = this.state.approvalMode
      ? mapOmpApprovalMode(this.state.approvalMode)
      : configuredModeId;
    this.features = createOmpFeatures(
      options.config,
      this.oauthAccounts,
      readOmpSessionFastMode(this.state),
      options.initialState.activeCredential,
      !!options.runtimeSession.plan && !options.config.sandbox,
      this.teamAvailableForLead,
      !this.desktopTeam?.worker,
    );
    this.chatTurnActive = options.live === false && configuredWorkflowMode === "chat";
    this.logger = options.logger;
    this.paseoTools = options.paseoTools;
    this.resumedSession = options.live === false;
    this.restoredGoalNeedsCheck = this.resumedSession;
    this.goalOnNextPrompt = !this.resumedSession && this.features[0]?.value === "goal";
    this.providerIdleScheduler = options.providerIdleScheduler ?? createOmpProviderIdleScheduler();
    this.noTurnScheduler = options.noTurnScheduler ?? createOmpNoTurnScheduler();
    this.usagePoller = new OmpUsagePoller({
      scheduler: options.usagePollScheduler,
      readStats: () => this.runtimeSession.getSessionStats(),
      onUsage: (usage) => {
        this.emit({
          type: "usage_updated",
          provider: this.provider,
          usage,
        });
      },
      onPollError: (error) => {
        this.logger.debug({ err: error }, "OMP context usage poll failed");
      },
    });
    this.subagentCardTracker = new OmpSubagentCardTracker({
      scheduler: options.subagentCardScheduler,
    });
    this.lastKnownThinkingOptionId = this.getInitialThinkingOptionId(options.config);
    this.runtimeSession.onEvent((event) => {
      this.handleRuntimeEvent(event);
    });
    this.subagentSubscription = this.runtimeSession.setSubagentSubscription("events");
  }

  private readonly runtimeSession: OmpRuntimeSession;
  private readonly config: AgentSessionConfig;
  private readonly logger: Logger;
  private readonly paseoTools?: PaseoToolCatalog;
  private readonly desktopTeam?: AgentLaunchContext["desktopTeam"];
  private readonly workerSpeed?: OmpFastModeSelection;
  private readonly disabledBuiltInTools: readonly string[];

  private get teamAvailableForLead(): boolean {
    return (
      this.purpose !== "history" &&
      this.desktopTeam?.available === true &&
      !this.desktopTeam.worker &&
      this.desktopTeam.tools.tools.size > 0 &&
      !!this.runtimeSession.setActiveTools
    );
  }

  private isDesktopTeamSession(): boolean {
    return (
      this.desktopTeam?.worker !== undefined ||
      this.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team"
    );
  }

  get btw(): AgentBtwControls | undefined {
    if (
      this.capabilities.supportsBtw &&
      !this.closed &&
      !this.btwRuntimeExited &&
      !this.runtimeUnloading &&
      !this.backgroundOwnershipTransition &&
      !this.teamWorkflowChanging &&
      this.toolPresentation !== null &&
      !this.isDesktopTeamSession()
    ) {
      return this.btwControls;
    }
    return undefined;
  }

  hasPendingBtw(): boolean {
    return this.pendingBtwAsks > 0 || this.btwStream !== undefined;
  }

  async predictNextMessage({
    turnId,
    excludeTurnId,
  }: AgentComposerPredictionOptions = {}): Promise<AgentComposerPrediction | null> {
    const completion = this.composerPrediction;
    if (
      !completion ||
      completion.turnId === excludeTurnId ||
      (turnId !== undefined && completion.turnId !== turnId) ||
      !this.runtimeSession.predictNextMessage ||
      !this.isCurrentComposerPrediction(completion)
    ) {
      return null;
    }
    completion.result ??= this.runtimeSession.predictNextMessage().catch((error) => {
      this.logger.debug({ err: error }, "OMP composer prediction unavailable");
      return null;
    });
    const text = await completion.result;
    return this.isCurrentComposerPrediction(completion)
      ? { turnId: completion.turnId, text }
      : null;
  }

  private isCurrentComposerPrediction(
    completion: NonNullable<OmpAgentSession["composerPrediction"]>,
  ): boolean {
    return (
      this.composerPrediction === completion &&
      completion.generation === this.activeTurnGeneration &&
      completion.modelRevision === this.modelControlRevision &&
      !this.hasActiveGoal &&
      !this.activeTurnId &&
      !this.pendingTurnAdmission &&
      !this.closed &&
      !this.runtimeUnloading &&
      !this.backgroundOwnershipTransition &&
      !this.pendingExtensionUiRequests.size
    );
  }

  private requireBtwControls(): OmpBtwControls {
    // The manager checks current archive state; a history-purpose runtime can
    // survive unarchive, so its original launch purpose is not a write fence.
    this.assertRuntimeWorkAllowed();
    if (!this.btw || !this.runtimeSession.btw) {
      throw new Error("/btw is unavailable in this OMP session");
    }
    return this.runtimeSession.btw;
  }

  private async runBtwRequest<T>(run: () => Promise<T>): Promise<T> {
    const revision = this.btwRevision;
    const sessionId = this.state.sessionId;
    const result = await run();
    if (!this.btw || revision !== this.btwRevision || sessionId !== this.state.sessionId) {
      throw new Error("The OMP session changed while handling /btw");
    }
    return result;
  }

  private assertToolPresentationReady(): void {
    if (this.teamWorkflowChanging || this.toolPresentation === null) {
      throw new Error("OMP Team tool configuration is not ready");
    }
  }
  private readonly oauthAccounts: readonly StoredOmpOAuthAccount[];
  private readonly sessionCredentialReader?: (
    providerId: string,
    sessionId: string,
  ) => number | undefined;
  private pendingFastModeWarning?: Extract<AgentStreamEvent, { type: "timeline" }>;
  private modelControls = Promise.resolve();
  private modelControlRevision = 0;

  private getInitialThinkingOptionId(config: AgentSessionConfig): string | null {
    return normalizeOmpThinkingOption(config.thinkingOptionId) ?? this.state.thinkingLevel ?? null;
  }

  private runModelControl<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.modelControls.then(async () => {
      this.modelControlRevision += 1;
      try {
        return await operation();
      } finally {
        this.modelControlRevision += 1;
      }
    });
    this.modelControls = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private refreshFeatures(): void {
    const nextFeatures = createOmpFeatures(
      this.config,
      this.oauthAccounts,
      readOmpSessionFastMode(this.state),
      this.state.activeCredential,
      !!this.runtimeSession.plan && !this.config.sandbox,
      this.teamAvailableForLead,
      !this.desktopTeam?.worker,
    );
    this.features.splice(0, this.features.length, ...nextFeatures);
  }

  get id(): string | null {
    return this.state.sessionId;
  }

  private get usesBackgroundJobsBridge(): boolean {
    // Team leads cannot discover or recover extension commands. Native Stop
    // owns in-process work for both Team roles and sandboxed sessions.
    return !this.config.sandbox && !this.isDesktopTeamSession();
  }

  async listBackgroundProcesses(): Promise<BackgroundProcess[]> {
    const [daemons, jobs] = await Promise.all([
      this.backgroundDaemons?.listOwned({
        ownerId: this.backgroundOwnerId,
        legacyOwnerIds: this.legacyBackgroundOwnerIds,
      }) ?? [],
      this.usesBackgroundJobsBridge ? (this.runtimeSession.listBackgroundJobs?.() ?? []) : [],
    ]);
    return [...daemons, ...jobs];
  }

  hasBackgroundOwnershipTransition(): boolean {
    return this.backgroundOwnershipTransition;
  }

  beginRuntimeUnload(): () => void {
    if (this.closed || this.backgroundOwnershipTransition)
      throw new Error("OMP runtime cannot unload during another lifecycle transition");
    if (this.hasPendingBtw()) throw new Error("OMP runtime cannot unload while /btw is running");
    this.btwRevision++;
    this.runtimeUnloading++;
    this.modelControlRevision += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.runtimeUnloading--;
    };
  }

  private assertRuntimeWorkAllowed(): void {
    if (this.closed || this.runtimeUnloading || this.backgroundOwnershipTransition)
      throw new Error("The OMP session is closed or changing lifecycle");
  }

  async getBackgroundProcessOutput(
    processId: string,
    cursor?: number,
  ): Promise<BackgroundProcessOutput> {
    // Resolve against the current session's scoped list before either backend
    // sees an ID. Sharing a cwd does not grant access to another conversation.
    const entry = (await this.listBackgroundProcesses()).find(
      (process) => process.id === processId,
    );
    if (!entry) throw new Error("Background process not found");
    if (entry.source === "omp-daemon" && this.backgroundDaemons) {
      return this.backgroundDaemons.output(processId, cursor);
    }
    if (entry.source === "omp-job" && this.runtimeSession.getBackgroundJobOutput) {
      return this.runtimeSession.getBackgroundJobOutput(processId, cursor);
    }
    throw new Error("Background process output is unavailable");
  }
  async stopBackgroundProcess(processId: string): Promise<boolean> {
    const entry = (await this.listBackgroundProcesses()).find(
      (process) => process.id === processId,
    );
    if (!entry) throw new Error("Background process not found");
    if (entry.source === "omp-job" && this.runtimeSession.stopBackgroundJob) {
      return this.runtimeSession.stopBackgroundJob(processId);
    }
    if (entry.source === "omp-daemon" && this.backgroundDaemons) {
      return this.backgroundDaemons.stop(processId);
    }
    throw new Error("Background process cannot be stopped");
  }

  async stopAllBackgroundProcesses(): Promise<number> {
    const jobsStopped = this.usesBackgroundJobsBridge
      ? ((await this.runtimeSession.stopAllBackgroundJobs?.()) ?? 0)
      : 0;
    const daemons = (await this.listBackgroundProcesses()).filter(
      (process) =>
        process.source === "omp-daemon" &&
        ["starting", "running", "ready", "restarting", "stopping"].includes(process.status),
    );
    const daemonResults = await Promise.allSettled(
      daemons.map((process) => this.backgroundDaemons?.stop(process.id)),
    );
    const daemonsStopped = daemonResults.filter(
      (result) => result.status === "fulfilled" && result.value === true,
    ).length;
    return jobsStopped + daemonsStopped;
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    return runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: (p, o) => this.startTurn(p, o),
      subscribe: (callback) => this.subscribe(callback),
      getSessionId: () => this.state.sessionId,
      reduceFinalText: ({ current, item }) =>
        item.type === "assistant_message" ? `${current}${item.text}` : current,
    });
  }

  /** Admission binds a registered native command before any workflow can rewrite it. */
  private async prepareNativeExtensionTurn(
    prompt: AgentPromptInput,
    origin: { turnId: string; clientMessageId?: string },
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const chatProCommand = readChatProCommand(prompt);
    const command = chatProCommand ?? readPlainTextPromptInput(prompt);
    if (command === null) return undefined;
    const invocation = this.parseSlashCommandInput(command);
    if (!invocation) return undefined;
    const commands = await this.runtimeSession.getCommands();
    if (signal.aborted) return undefined;
    if (
      !commands.some((item) => item.name === invocation.commandName && item.source === "extension")
    ) {
      if (chatProCommand !== null) {
        throw new Error(
          "/chatpro is unavailable. Install and enable omp-bridge-chatpro in this OMP session.",
        );
      }
      return undefined;
    }
    if (chatProCommand === null) return command.trimStart();
    const prepared = prepareChatProCommand(chatProCommand, origin);
    if (prepared.requestId) this.chatProDeliveries.register(prepared.requestId, origin);
    return prepared.text;
  }

  async startTurn(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<StartTurnResult> {
    if (readOmpBtwCommand(prompt)) throw new Error("/btw must be submitted as a side question");
    if (this.activeTurnId || this.pendingTurnAdmission || this.resolvingPlanApproval) {
      throw new Error("An OMP turn is already active");
    }
    if (this.closed || this.runtimeUnloading || this.backgroundOwnershipTransition) {
      throw new Error("The OMP session is closed or changing lifecycle");
    }
    this.assertToolPresentationReady();
    const turnId = randomUUID();
    const controller = new AbortController();
    const admission = { turnId, controller };
    this.pendingTurnAdmission = admission;
    const canceled = new Promise<StartTurnResult>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve({ turnId }), { once: true });
    });
    try {
      return await Promise.race([
        this.startAdmittedTurn(prompt, options, turnId, controller.signal),
        canceled,
      ]);
    } finally {
      if (this.pendingTurnAdmission === admission) {
        this.pendingTurnAdmission = null;
      }
    }
  }

  private async startAdmittedTurn(
    prompt: AgentPromptInput,
    options: AgentRunOptions | undefined,
    turnId: string,
    signal: AbortSignal,
  ): Promise<StartTurnResult> {
    this.suppressAutonomousEventsAfterInterrupt = false;
    this.activeInterrupt = null;
    if (this.restoredGoalNeedsCheck) {
      await this.runWorkflowControl(async () => {
        if (this.restoredGoalNeedsCheck && !signal.aborted)
          await this.pauseRestoredNativeGoal((await this.runtimeSession.getState()).goal);
      });
      if (signal.aborted) return { turnId };
    }
    if (this.isDesktopTeamSession() && !this.desktopTeam?.worker && options?.desktopTeamBrief) {
      await this.runModelControl(async () => {
        if (signal.aborted) return;
        const requested = options.desktopTeamAccountId;
        const activeModel = this.state.model;
        const configuredModel = parseModelReference(this.config.model ?? null);
        const matchesConfiguredModel =
          activeModel?.provider === configuredModel?.provider &&
          activeModel?.id === configuredModel?.id;
        // The Team setup is saved separately. Until Apply, a non-Codex model suspends the pin.
        const nonCodex =
          matchesConfiguredModel && !!activeModel && activeModel.provider !== "openai-codex";
        if (
          requested !== undefined &&
          !nonCodex &&
          (activeModel?.provider !== "openai-codex" ||
            (configuredModel?.provider && !matchesConfiguredModel))
        ) {
          throw new Error("OMP did not start the Team lead with its assigned Codex model");
        }
        await this.applyDesktopTeamAccount(nonCodex ? null : (requested ?? null));
      });
      if (signal.aborted) return { turnId };
    }
    const pendingPlan = this.pendingPlanApproval();
    if (pendingPlan) {
      await this.resolvePlanApproval(pendingPlan.id, {
        behavior: "deny",
        selectedActionId: "continue-planning",
      });
      if (signal.aborted) return { turnId };
    }

    const clientMessageId = options?.clientMessageId;
    const origin = {
      turnId,
      ...(clientMessageId ? { clientMessageId } : {}),
    };
    const nativeCommand = this.isDesktopTeamSession()
      ? undefined
      : await this.prepareNativeExtensionTurn(prompt, origin, signal);
    if (signal.aborted) return { turnId };
    const payload = convertPromptInput(prompt, {
      model: this.state.model,
      sandbox: this.config.sandbox,
    });
    const displayPromptText = payload.text;
    const preparedText = await this.prepareWorkflowTurnPrompt(
      prompt,
      payload.text,
      nativeCommand,
      signal,
      options?.desktopTeamBrief,
    );
    if (preparedText === null || signal.aborted) return { turnId };
    payload.text = preparedText;
    this.live = true;
    this.activeTurnId = turnId;
    this.goalTurn = this.hasActiveGoal;
    this.activeTurnGeneration += 1;
    this.activeClientMessageId = clientMessageId ?? null;
    this.lastSubmittedPromptText = payload.text;
    this.lastSubmittedPromptDisplayText = displayPromptText;
    this.lastSubmittedPromptClientMessageId = this.activeClientMessageId;
    if (clientMessageId) {
      this.submittedUserMessages.set(clientMessageId, {
        text: payload.text,
        displayText: displayPromptText,
        images: payload.images,
        nativeState: "submitted",
      });
    }
    this.activeAssistantMessageId = null;
    this.activeTurnTerminalAssistantMessage = null;
    this.activeTurnStarted = false;
    this.activeTurnHasUserMessage = false;
    this.activePromptRequestId = null;
    this.clearNoTurnBuffers();
    this.activeNoTurnPromptInput = prompt;
    this.nativeUsage.startTurn(turnId, Date.now(), this.state.model);
    this.usagePoller.startTurn();
    this.startAutomaticCredentialResolution();

    this.activePromptAwaitingAck = true;
    void (async () => {
      try {
        const ack = await this.runtimeSession.prompt(payload.text, payload.images, {
          clientMessageId,
          ...(options?.workflowLocale ? { subagentTitleLocale: options.workflowLocale } : {}),
        });
        const correlatedResult = ack.requestId
          ? this.pendingPromptResults.get(ack.requestId)
          : undefined;
        if (this.activeTurnId !== turnId) return;
        this.activePromptAwaitingAck = false;
        this.activePromptRequestId = ack.requestId ?? null;
        this.pendingPromptResults.clear();
        this.activePromptAgentInvoked = correlatedResult?.agentInvoked ?? ack.agentInvoked ?? null;
        if (correlatedResult) {
          this.applyPromptResult(turnId, correlatedResult);
          return;
        }
        if (ack.agentInvoked === false) {
          await this.completeNoTurnPrompt(turnId);
          return;
        }
      } catch (error) {
        this.failActivePrompt(turnId, error);
      }
    })();

    return { turnId };
  }

  private failActivePrompt(turnId: string, error: unknown, status?: "error" | "aborted"): void {
    if (this.activeTurnId !== turnId || this.activeInterrupt?.turnId === turnId) return;
    this.pauseUnsubmittedGoal();
    this.terminalizeActiveWork();
    this.usagePoller.stopTurn();
    this.finishNativeUsage(turnId);
    this.stopAutomaticCredentialResolution();
    this.activeTurnId = null;
    this.activeClientMessageId = null;
    this.activeTurnStarted = false;
    this.activeTurnHasUserMessage = false;
    this.activeAssistantMessageId = null;
    this.activeTurnTerminalAssistantMessage = null;
    this.clearNoTurnBuffers();
    this.emit(
      status === "aborted" || (status === undefined && isOmpRequestAbortError(error))
        ? {
            type: "turn_canceled",
            provider: this.provider,
            turnId,
            reason: toDiagnosticErrorMessage(error),
          }
        : {
            type: "turn_failed",
            provider: this.provider,
            turnId,
            error: toDiagnosticErrorMessage(error),
          },
    );
  }

  async steerActiveTurn(
    prompt: AgentPromptInput,
    options: SteerActiveTurnOptions,
  ): Promise<SteerResult> {
    if (readOmpBtwCommand(prompt)) throw new Error("/btw cannot steer the main conversation");
    if (this.desktopTeam?.worker) return { status: "unavailable", reason: "unsupported" };
    this.assertToolPresentationReady();
    if (
      !this.activeTurnId ||
      this.closed ||
      this.runtimeUnloading ||
      this.backgroundOwnershipTransition
    ) {
      return { status: "unavailable", reason: "no_active_turn" };
    }
    if (this.activeTurnId !== options.expectedTurnId) {
      return { status: "unavailable", reason: "turn_mismatch" };
    }
    const payload = convertPromptInput(prompt, {
      model: this.state.model,
      sandbox: this.config.sandbox,
    });
    const displayText = payload.text;
    payload.text = this.isDesktopTeamSession()
      ? this.withToolIntentLocale(buildOmpTeamTurnPrompt(payload.text))
      : this.withToolIntentLocale(payload.text);
    const submittedMessage = {
      text: payload.text,
      displayText,
      clientMessageId: options.clientMessageId ?? null,
      turnId: options.expectedTurnId,
      onConsumed: options.onConsumed,
      images: payload.images,
    };
    this.pendingSteeredUserMessages.push(submittedMessage);
    if (options.clientMessageId) {
      this.submittedUserMessages.set(options.clientMessageId, {
        text: payload.text,
        displayText,
        images: payload.images,
        nativeState: "submitted",
      });
    }
    try {
      await this.runtimeSession.steer(payload.text, payload.images, {
        clientMessageId: options.clientMessageId,
        ...(options.workflowLocale ? { subagentTitleLocale: options.workflowLocale } : {}),
      });
    } catch (error) {
      const index = this.pendingSteeredUserMessages.indexOf(submittedMessage);
      if (index >= 0) {
        this.pendingSteeredUserMessages.splice(index, 1);
      }
      throw error;
    }
    return { status: "accepted", userMessageEcho: "provider" };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    if (this.sessionTitle) callback(this.sessionTitle);
    if (this.pendingFastModeWarning) {
      const warning = this.pendingFastModeWarning;
      this.pendingFastModeWarning = undefined;
      callback(warning);
    }
    for (const event of this.queuedSubagentRuntimeEvents.splice(0)) {
      this.handleExtraRuntimeEvent(event);
    }
    if (!this.live && !this.initialUsageProbeStarted) {
      this.initialUsageProbeStarted = true;
      // Startup can pause a journal before the host attaches its first subscriber.
      if (this.nativeGoal && this.features[0]?.value === "goal") {
        callback({
          type: "timeline",
          provider: this.provider,
          item: mapOmpGoalUpdate(this.nativeGoal),
        });
      }
      void this.usagePoller.refresh();
    }
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async setTitle(title: string): Promise<void> {
    this.assertRuntimeWorkAllowed();
    const name = title.trim();
    if (!name) return;
    await this.runtimeSession.setSessionName(name);
    // Older hosts omit titleSource, but this command is always an explicit rename.
    this.updateSessionTitle(this.state.sessionId, name, "user");
  }

  private updateSessionTitle(
    sessionId: string,
    name: string | undefined,
    source: "auto" | "user" | undefined,
  ): void {
    const title = name?.trim();
    if (!title || sessionId !== this.state.sessionId) return;
    if (source !== "user" && (this.sessionTitle?.source === "user" || this.config.title?.trim()))
      return;
    const previous = this.sessionTitle;
    if (previous?.sessionId === sessionId && previous.title === title && previous.source === source)
      return;
    this.titleRevision += 1;
    this.sessionTitle = {
      type: "session_title_changed",
      provider: this.provider,
      sessionId,
      title,
      source,
    };
    this.state = { ...this.state, sessionName: title, titleSource: source };
    if (source === "user") this.config.title = title;
    this.emit(this.sessionTitle);
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    for await (const event of this.readNativeHistory(true)) {
      if (event.type === "timeline" && event.item.type === "todo") {
        this.lastTodoItem = event.item;
      }
      if (
        event.type === "timeline" &&
        event.item.type === "assistant_message" &&
        event.item.customMessage?.customType === CHATPRO_CUSTOM_TYPE
      ) {
        this.chatProDeliveries.remember(
          event.item.customMessage.details,
          this.state.sessionId,
          event.item.text,
        );
      }
      yield event;
    }
    for (const item of mapOmpTodoState(this.state)) {
      if (item.type === "todo") this.lastTodoItem = item;
      yield {
        type: "timeline",
        provider: this.provider,
        item,
      };
    }
  }

  async *streamSubagentHistory(): AsyncGenerator<AgentStreamEvent> {
    yield* this.readNativeHistory(false);
  }

  private async *readNativeHistory(includeParent: boolean): AsyncGenerator<AgentStreamEvent> {
    const previous = this.subagentHistoryTail;
    const completion = Promise.withResolvers<void>();
    this.subagentHistoryTail = completion.promise;
    await previous;
    this.subagentHistoryLoading = true;
    try {
      await this.subagentSubscription;
      const snapshots = await this.runtimeSession.getSubagents();
      const nativeHistory: Array<{ id: string; messages: readonly OmpAgentMessage[] }> = [];
      const childEvents: AgentStreamEvent[] = [];
      const source = includeParent ? streamOmpHistory : streamOmpSubagentHistory;
      for await (const event of source({
        sessionFile: this.state.sessionFile,
        runtimeSession: this.runtimeSession,
        runtimeSettings: this.historyRuntimeSettings,
        provider: this.provider,
        blobDir: this.blobDir,
        subagentSnapshots: snapshots,
        onSubagentTranscript: (id, messages) => nativeHistory.push({ id, messages }),
        ...(includeParent
          ? {
              onOwnAssistant: (message: Extract<OmpAgentMessage, { role: "assistant" }>) =>
                this.nativeUsage.seedReference(message, Date.now()),
            }
          : {}),
      })) {
        if (event.type === "provider_subagent") childEvents.push(event);
        else yield event;
      }
      this.subagentIndex.seedHistory(this.runtimeSession, childEvents, nativeHistory);
      for (const event of childEvents) yield event;
      this.subagentHistoryLoading = false;
      for (const event of this.queuedSubagentRuntimeEvents.splice(0)) {
        this.handleExtraRuntimeEvent(event);
      }
      for (const snapshot of await this.runtimeSession.getSubagents()) {
        for (const event of this.subagentIndex.hydrateSnapshot(this.runtimeSession, snapshot)) {
          yield event;
        }
      }
    } finally {
      this.subagentHistoryLoading = false;
      try {
        for (const event of this.queuedSubagentRuntimeEvents.splice(0)) {
          this.handleExtraRuntimeEvent(event);
        }
      } finally {
        completion.resolve();
      }
    }
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    await this.refreshState();
    return this.getCachedRuntimeInfo();
  }

  private getCachedRuntimeInfo(): AgentRuntimeInfo {
    return {
      provider: this.provider,
      sessionId: this.state.sessionId,
      model: modelToId(this.state.model),
      thinkingOptionId: resolveThinkingOptionId(this.lastKnownThinkingOptionId, this.state),
      modeId: this.currentModeId,
    };
  }

  async getPromptContext(): Promise<AgentPromptContext> {
    if (!this.runtimeSession.getPromptContext) {
      throw new Error(
        "OMP runtime does not support prompt context inspection. Update OMP to inspect the current context.",
      );
    }
    return this.runtimeSession.getPromptContext();
  }

  async getRuntimeResources(): Promise<RuntimeResource[]> {
    if (!this.runtimeSession.getRuntimeResources)
      throw new Error("OMP runtime does not support resource ownership inspection");
    const resources = await this.runtimeSession.getRuntimeResources();
    const background = (await this.listBackgroundProcesses()).some((item) =>
      ["starting", "running", "ready", "restarting", "stopping", "unknown"].includes(item.status),
    );
    const busy =
      this.activeTurnId !== null ||
      this.pendingTurnAdmission !== null ||
      this.activeRuntimeToolCalls.size > 0;
    const sideQuestionActive = this.hasPendingBtw();
    for (const resource of resources) {
      if (this.backgroundOwnerId.startsWith("desktop:"))
        resource.ownerAgentId = this.backgroundOwnerId.slice("desktop:".length);
      if (busy) {
        resource.releasable = false;
        if (!resource.retentionReasons.includes("pending_tool"))
          resource.retentionReasons.push("pending_tool");
      }
      if (background) {
        resource.releasable = false;
        if (!resource.retentionReasons.includes("background_dependency"))
          resource.retentionReasons.push("background_dependency");
      }
      if (sideQuestionActive) {
        resource.releasable = false;
        if (!resource.retentionReasons.includes("side_question"))
          resource.retentionReasons.push("side_question");
      }
    }
    return resources;
  }

  async releaseRuntimeResource(resourceId: string): Promise<void> {
    if (!this.runtimeSession.releaseRuntimeResource)
      throw new Error("OMP runtime does not support explicit resource release");
    const resource = (await this.getRuntimeResources()).find((item) => item.id === resourceId);
    if (
      !resource?.releasable ||
      this.backgroundOwnershipTransition ||
      this.hasPendingBtw() ||
      this.runtimeUnloading ||
      this.closed
    )
      throw new Error(
        "Resource is busy, unavailable, or has live background dependencies; stop them before releasing variables",
      );
    await this.runtimeSession.releaseRuntimeResource(resourceId);
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return [...OMP_MODES];
  }

  async getCurrentMode(): Promise<string | null> {
    return this.currentModeId;
  }

  async setMode(modeId: string): Promise<void> {
    if (this.desktopTeam?.worker)
      throw new Error("Cannot change an OMP Team Worker's approval mode");
    const approvalMode = await this.runtimeSession.setApprovalMode(resolveOmpApprovalMode(modeId));
    this.state = { ...this.state, approvalMode };
    this.currentModeId = mapOmpApprovalMode(approvalMode);
    this.config.modeId = this.currentModeId;
  }

  setProxyPolicy(policy: ProxyPolicy | undefined): Promise<void> {
    const validated = policy === undefined ? undefined : ProxyPolicySchema.parse(policy);
    const apply = async () => {
      if (this.closed) throw new Error("OMP session is closed");
      await this.runtimeSession.setProxyPolicy(validated ?? this.getDefaultProxyPolicy());
      if (validated === undefined) delete this.config.proxyPolicy;
      else this.config.proxyPolicy = validated;
    };
    const update = this.proxyPolicyUpdate.then(apply, apply);
    this.proxyPolicyUpdate = update;
    return update;
  }

  applyDefaultProxyPolicy(policy: ProxyPolicy): Promise<void> {
    const apply = async () => {
      if (!this.closed && this.config.proxyPolicy === undefined) {
        await this.runtimeSession.setProxyPolicy(policy);
      }
    };
    const update = this.proxyPolicyUpdate.then(apply, apply);
    this.proxyPolicyUpdate = update;
    return update;
  }

  // eslint-disable-next-line complexity
  async setFeature(featureId: string, value: unknown): Promise<void> {
    if (this.desktopTeam?.worker)
      throw new Error("Cannot change an OMP Team Worker's configuration");
    if (featureId === OMP_FAST_MODE_FEATURE_ID) {
      await this.runModelControl(() => this.setFastModeFeature(value));
      return;
    }
    if (featureId === OMP_OAUTH_ACCOUNT_FEATURE_ID) {
      const feature = findOmpOAuthAccountFeature(this.features);
      if (!feature) {
        throw new Error("OMP OAuth account feature is unavailable");
      }
      if (this.activeTurnId) {
        throw new Error("Cannot switch an OMP OAuth account while a turn is active");
      }
      if (value === OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE) {
        this.stopAutomaticCredentialResolution();
        this.config.featureValues = {
          ...this.config.featureValues,
          [OMP_OAUTH_ACCOUNT_FEATURE_ID]: OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE,
        };
        this.refreshFeatures();
        return;
      }
      this.assertToolPresentationReady();
      if (this.isDesktopTeamSession()) {
        throw new Error("Exit Team before pinning an OMP OAuth account");
      }
      if (typeof value !== "string" || !/^\d+$/.test(value)) {
        throw new Error(`Invalid OMP OAuth account '${String(value)}'`);
      }
      const credentialId = Number(value);
      if (!Number.isSafeInteger(credentialId) || credentialId <= 0) {
        throw new Error(`Invalid OMP OAuth account '${value}'`);
      }
      const modelProvider =
        this.state.model?.provider ?? parseModelReference(this.config.model ?? null)?.provider;
      const account = this.oauthAccounts.find(
        (candidate) =>
          candidate.credentialId === credentialId && candidate.provider === modelProvider,
      );
      if (!account) {
        throw new Error(`OMP OAuth account '${value}' is unavailable for the current model`);
      }
      await this.pinOAuthAccount(account);
      this.stopAutomaticCredentialResolution();
      this.config.featureValues = {
        ...this.config.featureValues,
        [OMP_OAUTH_ACCOUNT_FEATURE_ID]: value,
      };
      this.refreshFeatures();
      return;
    }
    if (featureId === OMP_WORKFLOW_LOCALE_FEATURE_ID) {
      const locale = parseOmpWorkflowLocale(value);
      this.config.featureValues = {
        ...this.config.featureValues,
        [OMP_WORKFLOW_LOCALE_FEATURE_ID]: locale,
      };
      return;
    }
    if (featureId !== OMP_WORKFLOW_FEATURE_ID) {
      throw new Error(`Unsupported OMP feature '${featureId}'`);
    }
    await this.runWorkflowControl(() =>
      this.setWorkflowSelection(parseOmpWorkflowSelection(value)),
    );
  }

  private assertWorkflowAvailable(selection: OmpWorkflowSelection): void {
    if (this.features[0]?.type !== "select") {
      throw new Error("OMP workflow feature is unavailable");
    }
    if (selection === "team" && !this.teamAvailableForLead)
      throw new Error(OMP_TEAM_BACKEND_REQUIRED);
    if (selection === "goal" && (this.config.sandbox || this.config.internal))
      throw new Error("OMP Goal requires a persistent Desktop conversation");
  }

  private async setWorkflowSelection(selection: OmpWorkflowSelection): Promise<void> {
    this.assertWorkflowAvailable(selection);
    const teamTransition = selection === "team" || this.isDesktopTeamSession();
    if (
      teamTransition &&
      (this.activeTurnId || this.pendingTurnAdmission || this.resolvingPlanApproval)
    ) {
      throw new Error("Wait for the current turn or review decision before changing Team mode");
    }
    if (teamTransition && this.hasPendingBtw()) {
      throw new Error(
        "Wait for the side question to finish or cancel it before changing Team mode",
      );
    }
    if (teamTransition) this.btwRevision++;
    this.teamWorkflowChanging = teamTransition;
    try {
      if (selection !== "team" && teamTransition && this.desktopTeamAccountId !== null) {
        await this.runModelControl(() => this.applyDesktopTeamAccount(null));
      }
      await this.applyWorkflowSelection(selection);
      if (teamTransition) this.commandCache = null;
    } catch (error) {
      if (teamTransition) this.invalidateToolPresentation();
      throw error;
    } finally {
      this.teamWorkflowChanging = false;
    }
  }

  private async applyWorkflowSelection(selection: OmpWorkflowSelection): Promise<void> {
    const previous = this.features[0]?.value;
    const leavingGoal = previous === "goal" && selection !== "goal";
    await this.transitionNativeWorkflow(selection, leavingGoal);
    if (!this.activeTurnId && !this.pendingTurnAdmission) {
      await this.syncToolPresentation(
        selection === "team" ? "team-lead" : selection === "chat" ? "chat" : "default",
        true,
      );
    }
    this.config.featureValues = migrateOmpWorkflowValues({
      ...this.config.featureValues,
      [OMP_WORKFLOW_FEATURE_ID]: selection,
    });
    if (selection !== previous) {
      this.goalOnNextPrompt =
        selection === "goal" && !this.nativeGoal && !this.config.featureValues.goal_objective;
    }
    // A native state refresh can replace the feature objects while tools switch.
    this.refreshFeatures();
    if (selection !== "chat" && selection !== "plan" && this.chatTurnActive) {
      this.chatTurnActive = false;
      this.chatContextResetPending = true;
    }
  }

  private async transitionNativeWorkflow(
    selection: OmpWorkflowSelection,
    leavingGoal: boolean,
  ): Promise<void> {
    if (selection === "plan" || this.activeWorkflowMode === "plan") {
      const plan = this.runtimeSession.plan;
      if (!plan) throw new Error("OMP Plan requires an updated Desktop SDK backend");
      if (selection !== this.activeWorkflowMode) {
        if (this.activeTurnId || this.pendingTurnAdmission || this.resolvingPlanApproval)
          throw new Error("Wait for the current turn or review decision before changing Plan mode");
        if (selection === "plan") {
          if (leavingGoal) await this.dropNativeGoal();
          await this.syncToolPresentation("default");
          await plan.setMode(true);
          this.activeWorkflowMode = "plan";
        } else {
          await this.disableActiveWorkflowMode();
        }
      }
    } else if (leavingGoal) {
      await this.dropNativeGoal();
    }
  }

  private async prepareWorkflowTurnPrompt(
    prompt: AgentPromptInput,
    promptText: string,
    nativeCommand: string | undefined,
    signal: AbortSignal,
    desktopTeamBrief?: string,
  ): Promise<string | null> {
    if (this.isDesktopTeamSession()) {
      return await this.prepareDesktopTeamTurnPrompt(promptText, desktopTeamBrief, signal);
    }
    if (nativeCommand !== undefined) {
      if (this.toolPresentation === "chat") {
        await this.syncToolPresentation("default");
        if (signal.aborted) return null;
      }
      this.chatTurnActive = false;
      return nativeCommand;
    }
    const selectedWorkflowMode = normalizeOmpWorkflowSelection(this.features[0]?.value);
    if (selectedWorkflowMode === "chat") {
      return await this.prepareChatTurnPrompt(promptText, signal);
    }
    if (this.toolPresentation === "chat") {
      await this.syncToolPresentation("default");
      if (signal.aborted) return null;
    }
    if (this.chatTurnActive) {
      this.chatTurnActive = false;
      if (selectedWorkflowMode !== "plan") {
        this.chatContextResetPending = true;
      }
    }
    if (selectedWorkflowMode !== "plan" && this.chatContextResetPending) {
      promptText = buildOmpChatExitTurnPrompt(promptText);
      this.chatContextResetPending = false;
    }
    if (selectedWorkflowMode === "goal" && this.goalOnNextPrompt) {
      // Never save injected instructions or an extension command as the objective.
      const objective = captureLocalSubmission(prompt, null).text;
      if (!this.parseSlashCommandInput(objective)) await this.armGoalForPrompt(objective, signal);
      if (signal.aborted) return null;
    }
    return this.withToolIntentLocale(promptText);
  }

  private async prepareDesktopTeamTurnPrompt(
    promptText: string,
    brief: string | undefined,
    signal: AbortSignal,
  ): Promise<string | null> {
    if (this.purpose === "history" || !brief?.trim()) {
      throw new Error("OMP Team turns require trusted Desktop admission");
    }
    await this.syncToolPresentation(this.desktopTeam?.worker ? "team-worker" : "team-lead");
    if (signal.aborted) return null;
    this.chatTurnActive = false;
    this.chatContextResetPending = false;
    return this.withToolIntentLocale(buildOmpTeamTurnPrompt(promptText, brief));
  }

  private async applyDesktopTeamAccount(credentialId: number | null): Promise<void> {
    if (this.desktopTeamAccountId === credentialId) return;
    if (!this.runtimeSession.setDesktopTeamAccount) {
      throw new Error(OMP_SDK_TEAM_ACCOUNT_REQUIRED);
    }
    this.desktopTeamAccountId = undefined;
    await this.runtimeSession.setDesktopTeamAccount(credentialId);
    this.desktopTeamAccountId = credentialId;
  }

  private async prepareChatTurnPrompt(
    promptText: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    if (this.activeWorkflowMode) {
      await this.runWorkflowControl(() => this.disableActiveWorkflowMode(signal));
      if (signal.aborted) return null;
    }
    await this.syncToolPresentation("chat");
    if (signal.aborted) return null;
    this.chatContextResetPending = false;
    this.chatTurnActive = true;
    return this.withToolIntentLocale(buildOmpChatTurnPrompt(promptText));
  }

  private invalidateToolPresentation(): void {
    this.toolPresentation = null;
    this.activeHostTools = undefined;
    this.confirmedTeamToolPresentation = null;
  }

  private async syncToolPresentation(
    next: OmpToolPresentation,
    reconfigure = false,
  ): Promise<void> {
    const previous = this.toolPresentation;
    const team = isOmpTeamToolPresentation(next);
    if (!team && (this.config.sandbox || previous === next)) return;

    if (team || isOmpTeamToolPresentation(previous) || previous === null) {
      await this.setTeamToolPresentation(next, reconfigure);
      return;
    }
    if (!this.runtimeSession.setActiveTools && next === "chat") {
      throw new Error("OMP Chat workflow requires an OMP runtime with set_active_tools support");
    }
    await this.runtimeSession.setActiveTools?.(next === "chat" ? OMP_CHAT_TOOL_NAMES : null);
    this.toolPresentation = next;
  }

  private async resolveTeamToolPresentation(next: OmpToolPresentation) {
    const team = isOmpTeamToolPresentation(next);
    const catalog = team ? this.desktopTeam?.tools : this.paseoTools;
    // Keep role/approval/Goal checks live, without rewriting an already confirmed
    // presentation during the native prompt's post-generation cleanup.
    const teamState = team ? await this.readDesktopTeamToolState(next) : undefined;
    const required = teamState?.required ?? [];
    const { serializeOmpHostTools } = await loadOmpHostToolsModule();
    const hostTools = catalog ? serializeOmpHostTools(catalog, team) : [];
    const available = team ? [...this.desktopTeamBuiltInTools(next), ...required] : undefined;
    const definition = teamState
      ? JSON.stringify([teamState.state.sessionId, hostTools, available])
      : null;
    return {
      catalog,
      required,
      hostTools,
      available,
      definition,
      nativeTools: teamState?.state.dumpTools,
    };
  }

  private matchesConfirmedTools(definition: string | null, tools: OmpSessionState["dumpTools"]) {
    const confirmed = this.confirmedTeamToolPresentation;
    if (!confirmed || confirmed.definition !== definition || !tools) return false;
    const names = new Set(tools.map((tool) => tool.name));
    return (
      names.size === tools.length &&
      names.size === confirmed.activeTools.length &&
      confirmed.activeTools.every((name) => names.has(name))
    );
  }

  /** Team mutations revoke host routing until both registration and native activation are proven. */
  private async setTeamToolPresentation(
    next: OmpToolPresentation,
    reconfigure: boolean,
  ): Promise<void> {
    if (!this.runtimeSession.setActiveTools) throw new Error(OMP_TEAM_BACKEND_REQUIRED);
    const { catalog, required, hostTools, available, definition, nativeTools } =
      await this.resolveTeamToolPresentation(next);
    if (
      !reconfigure &&
      this.toolPresentation === next &&
      this.activeHostTools === catalog &&
      this.matchesConfirmedTools(definition, nativeTools)
    )
      return;
    this.invalidateToolPresentation();
    // A changed catalog (including schemas under the same names) needs fresh
    // registration even when the Team role itself has not changed.
    const registered = await this.runtimeSession.setHostTools(hostTools);
    const expected = catalog?.tools;
    if (
      registered.some((name) => !expected?.has(name)) ||
      (expected && [...expected.keys()].some((name) => !registered.includes(name)))
    ) {
      throw new Error("OMP did not register the selected Desktop host tools");
    }
    const active = await this.runtimeSession.setActiveTools(
      available ?? (next === "chat" ? OMP_CHAT_TOOL_NAMES : null),
      next === "team-lead" ? "lead" : next === "team-worker" ? "worker" : undefined,
    );
    if (
      available &&
      (active.some((name) => !available.includes(name)) ||
        required.some((name) => !active.includes(name)))
    ) {
      throw new Error("OMP did not activate the required Team tool allowlist");
    }
    this.activeHostTools = catalog;
    this.toolPresentation = next;
    this.confirmedTeamToolPresentation = definition ? { definition, activeTools: active } : null;
  }

  private async readDesktopTeamToolState(
    role: OmpTeamToolPresentation,
  ): Promise<{ state: OmpSessionState; required: string[] }> {
    const team = this.desktopTeam;
    if (
      !team?.available ||
      !team.tools.tools.size ||
      this.config.sandbox ||
      this.config.internal ||
      (role === "team-worker" ? !team.worker : !this.teamAvailableForLead)
    ) {
      throw new Error(OMP_TEAM_BACKEND_REQUIRED);
    }
    const state = await this.runtimeSession.getState();
    if (
      role === "team-worker"
        ? state.approvalMode !== "yolo" || state.desktopTeamWorker !== true
        : state.desktopTeamWorker === true
    ) {
      throw new Error(OMP_TEAM_BACKEND_REQUIRED);
    }
    // Recheck the effective assignment before every Team prompt.
    if (role === "team-worker") {
      this.assertTeamWorkerThinking(state);
      if (this.workerSpeed) this.assertTeamWorkerSpeed(state, this.config.model, this.workerSpeed);
    }
    if (this.activeWorkflowMode || state.goal?.enabled || state.goal?.goal?.status === "active") {
      throw new Error("Exit native OMP Plan and Goal modes before using Team");
    }
    return { state, required: [...team.tools.tools.keys()] };
  }

  private desktopTeamBuiltInTools(role: OmpTeamToolPresentation): string[] {
    const toolNames =
      role === "team-worker" && this.desktopTeam?.worker?.readOnly === false
        ? OMP_TEAM_WORKER_TOOL_NAMES
        : OMP_TEAM_LEAD_TOOL_NAMES;
    return toolNames.filter((name) => !this.disabledBuiltInTools.includes(name));
  }

  private assertTeamWorkerThinking(state: OmpSessionState): void {
    if (this.config.thinkingOptionId === "persistent") {
      assertOmpPersistentThinkingSupported(state.model);
      if (state.thinkingLevel !== "persistent") {
        throw new Error("OMP Team Worker did not confirm Persistent thinking");
      }
    } else if (state.thinkingLevel === "persistent") {
      throw new Error("OMP Team Worker enabled Persistent thinking without an explicit assignment");
    }
  }

  async verifyTeamWorkerSpeed(modelId: string, expected: OmpFastModeSelection): Promise<void> {
    this.assertTeamWorkerSpeed(await this.runtimeSession.getState(), modelId, expected);
  }

  private requireTeamWorkerSpeedTarget(
    state: OmpSessionState,
    modelId: string | null | undefined,
    expected: OmpFastModeSelection,
  ): OmpModel {
    const model = state.model;
    if (!model || modelToId(model) !== modelId) {
      throw new Error(`OMP Team Worker did not start with its assigned model: ${modelId}`);
    }
    const fast = isOmpPriorityModel(model, "catalog");
    const ultra = state.ultrafastSupported === true && isOmpDeclaredUltrafastModel(model);
    if (
      this.workerSpeed !== expected ||
      state.desktopTeamWorker !== true ||
      state.approvalMode !== "yolo" ||
      (!fast && !ultra) ||
      (expected === "on" && !fast) ||
      (expected === "ultrafast" && !ultra) ||
      typeof state.fastModeEnabled !== "boolean" ||
      typeof state.fastModeActive !== "boolean"
    ) {
      throw new Error(`OMP Team Worker speed '${expected}' is unavailable for ${modelId}`);
    }
    return model;
  }

  private assertTeamWorkerSpeed(
    state: OmpSessionState,
    modelId: string | null | undefined,
    expected: OmpFastModeSelection,
  ): void {
    const model = this.requireTeamWorkerSpeedTarget(state, modelId, expected);
    const enabled = expected !== "off";
    // The native Fast toggle preserves inherited Standard tiers when switched off.
    const tier = state.fastModeTier;
    const matchesTier =
      tier === nativeFastModeTier(expected) ||
      (!enabled && (tier === "auto" || tier === "default"));
    if (
      state.fastModeEnabled !== enabled ||
      state.fastModeActive !== enabled ||
      ((tier !== undefined || isOmpDeclaredUltrafastModel(model)) && !matchesTier)
    ) {
      throw new Error(`OMP could not confirm Team Worker speed '${expected}' for ${modelId}`);
    }
  }

  private async setFastModeFeature(value: unknown): Promise<void> {
    const feature = this.features.find((candidate) => candidate.id === OMP_FAST_MODE_FEATURE_ID);
    if (!feature) throw new Error("OMP fast mode is unavailable for the current model");
    const selection = normalizeOmpFastMode(value);
    if (!selection) throw new Error(`Invalid OMP fast mode '${String(value)}'`);
    if (
      (feature.type === "toggle" && selection === "ultrafast") ||
      (feature.type === "select" && !feature.options.some((option) => option.id === selection))
    ) {
      const tier = selection === "on" ? "Fast" : "Ultrafast";
      throw new Error(`OMP ${tier} is unavailable for the current model`);
    }
    if (feature.type === "toggle" && typeof value !== "boolean")
      throw new Error(`Invalid OMP fast mode '${String(value)}'`);
    const previous = readOmpFastMode(this.state);
    try {
      await this.updateNativeFastMode(selection);
    } catch (error) {
      // A failed/unknown write never persists the desired tier. Read native
      // truth once so a rejected or lost response cannot leave a false label.
      await this.refreshState().catch(() => undefined);
      throw error;
    }
    this.config.featureValues = {
      ...this.config.featureValues,
      [OMP_FAST_MODE_FEATURE_ID]: feature.type === "select" ? selection : selection === "on",
    };
    if (previous !== readOmpFastMode(this.state)) {
      const notice = selection === "on" ? "fast_mode_enabled" : "fast_mode_disabled";
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "system_notice",
          notice: selection === "ultrafast" ? "ultrafast_mode_enabled" : notice,
        },
      });
    }
  }

  private async updateNativeFastMode(selection: OmpFastModeSelection): Promise<void> {
    const useNativeTier = this.state.ultrafastSupported === true;
    if (selection === "ultrafast" && !useNativeTier) {
      throw new Error("OMP Ultrafast is unavailable for the current model");
    }
    if (useNativeTier && !this.state.model) {
      throw new Error("OMP model is unavailable for the service tier update");
    }
    const result = useNativeTier
      ? await this.runtimeSession.setFastModeTier(selection, this.state.model!)
      : await this.runtimeSession.setFastMode(selection === "on");
    const expectedTier = nativeFastModeTier(selection);
    if (
      result.enabled !== (selection !== "off") ||
      result.active !== (selection !== "off") ||
      (useNativeTier && result.tier !== expectedTier)
    )
      throw new Error("OMP did not apply the requested service tier");
    this.state = {
      ...this.state,
      fastModeEnabled: result.enabled,
      fastModeActive: result.active,
      fastModeTier: result.tier,
    };
    this.refreshFeatures();
  }

  private async applyConfiguredFastMode(): Promise<void> {
    if (this.workerSpeed) {
      this.requireTeamWorkerSpeedTarget(this.state, this.config.model, this.workerSpeed);
      // Explicit assignments must replace inherited tiers, including Ultra → Fast.
      await this.updateNativeFastMode(this.workerSpeed);
      return;
    }
    const raw = this.config.featureValues?.[OMP_FAST_MODE_FEATURE_ID];
    const native = readOmpFastMode(this.state);
    // Old boolean preferences cannot distinguish native Ultra from Fast.
    const configured = raw === true && native === "ultrafast" ? native : normalizeOmpFastMode(raw);
    if (configured === undefined) return;
    const feature = this.features.find((candidate) => candidate.id === OMP_FAST_MODE_FEATURE_ID);
    const available =
      feature?.type === "select"
        ? feature.options.some((option) => option.id === configured)
        : feature !== undefined && configured !== "ultrafast";
    if (
      !available ||
      (configured !== "off" && configured === native && this.state.fastModeActive === false)
    ) {
      if (configured !== "off")
        this.warnConfiguredFastMode(configured, "is unavailable for this session");
      return;
    }
    try {
      if (configured !== native) await this.updateNativeFastMode(configured);
    } catch (error) {
      // A rejection may be a lost response after the native mutation succeeded.
      await this.refreshState().catch(() => undefined);
      this.logger.debug(
        { err: error },
        "OMP configured service tier update could not be confirmed",
      );
      this.warnConfiguredFastMode(configured, "could not be confirmed for this session");
      return;
    }
    if (feature?.type === "select" && typeof raw === "boolean") {
      this.config.featureValues = {
        ...this.config.featureValues,
        [OMP_FAST_MODE_FEATURE_ID]: configured,
      };
    }
  }

  private warnConfiguredFastMode(selection: OmpFastModeSelection, reason: string): void {
    let tier = "Standard";
    if (selection !== "off") tier = selection === "ultrafast" ? "Ultrafast" : "Fast";
    const warning = {
      type: "timeline",
      provider: this.provider,
      item: {
        type: "extension_notification",
        level: "warning",
        message: `OMP ${tier} ${reason}. Your speed preference has been kept.`,
      },
    } as const;
    // The manager attaches its subscription only after create/resume returns.
    if (this.subscribers.size === 0) this.pendingFastModeWarning = warning;
    else this.emit(warning);
  }

  private async pinOAuthAccount(account: StoredOmpOAuthAccount): Promise<void> {
    if (
      !this.oauthAccounts.some(
        (candidate) =>
          candidate.provider === account.provider &&
          candidate.credentialId === account.credentialId,
      )
    ) {
      throw new Error(`OMP OAuth account '${account.credentialId}' is unavailable`);
    }
    if (this.activeTurnId) {
      throw new Error("Cannot pin an OMP OAuth account while a turn is active");
    }
    // The native selector accepts this exact credential identity, independent of
    // provider account ordering or accounts added since this session started.
    const ack = await this.runtimeSession.prompt(
      `/session pin OAuth credential #${account.credentialId}`,
    );
    if (ack.agentInvoked === true) {
      await this.runtimeSession.abort();
      throw new Error("OMP OAuth account selection unexpectedly started an agent");
    }
    const credentialRevision = this.credentialRevision;
    const titleRevision = this.titleRevision;
    const state = await this.runtimeSession.getState();
    const storedCredentialId =
      state.activeCredential === undefined
        ? this.sessionCredentialReader?.(account.provider, state.sessionId)
        : undefined;
    let activeCredential = this.state.activeCredential;
    if (credentialRevision === this.credentialRevision) {
      activeCredential = state.activeCredential;
      if (activeCredential === undefined && storedCredentialId !== undefined) {
        activeCredential = { provider: account.provider, credentialId: storedCredentialId };
      }
      this.nativeCredentialEvidence ||= state.activeCredential !== undefined;
      this.credentialRequestEvidence = false;
      this.state =
        titleRevision === this.titleRevision
          ? state
          : { ...state, sessionName: this.state.sessionName, titleSource: this.state.titleSource };
      if (titleRevision === this.titleRevision)
        this.updateSessionTitle(state.sessionId, state.sessionName, state.titleSource);
      this.applyCredentialBinding(activeCredential);
    }
    if (
      activeCredential?.provider !== account.provider ||
      activeCredential.credentialId !== account.credentialId
    ) {
      throw new Error(`OMP could not confirm OAuth account '${account.credentialId}' was selected`);
    }
  }

  private async pinInitialOAuthAccount(): Promise<void> {
    if (this.desktopTeamAccountId !== null) return;
    const configuredCredentialId = configuredOmpOAuthCredentialId(
      this.config.featureValues?.[OMP_OAUTH_ACCOUNT_FEATURE_ID],
    );
    const credentialId = configuredCredentialId
      ? Number(configuredCredentialId)
      : this.automaticCredentialId;
    if (!credentialId || !Number.isSafeInteger(credentialId)) return;
    if (!this.features.some((feature) => feature.id === OMP_OAUTH_ACCOUNT_FEATURE_ID)) return;
    const modelProvider =
      this.state.model?.provider ?? parseModelReference(this.config.model ?? null)?.provider;
    const account = this.oauthAccounts.find(
      (candidate) =>
        candidate.credentialId === credentialId && candidate.provider === modelProvider,
    );
    if (!account) return;
    if (configuredCredentialId) {
      await this.pinOAuthAccount(account);
    } else if (this.state.activeCredential === undefined) {
      this.state = {
        ...this.state,
        activeCredential: { provider: account.provider, credentialId: account.credentialId },
      };
    }
    this.refreshFeatures();
  }

  async initialize(deferredWorkflow?: OmpWorkflowSelection): Promise<void> {
    await this.subagentSubscription;
    const explicitTitle = this.config.title?.trim();
    if (
      this.purpose !== "history" &&
      !this.config.internal &&
      explicitTitle &&
      (this.state.sessionName !== explicitTitle || this.state.titleSource !== "user")
    )
      await this.setTitle(explicitTitle);
    await this.pinInitialOAuthAccount();
    if (this.purpose !== "history") {
      await this.initializeThinking();
      await this.applyConfiguredFastMode();
      const plan = this.runtimeSession.plan;
      if (this.resumedSession) {
        await this.pauseRestoredNativeGoal(this.state.goal);
        await this.restoreNativePlan(false);
      } else if (this.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "plan") {
        if (!plan) throw new Error("OMP Plan requires an updated Desktop SDK backend");
        await plan.setMode(true);
        this.setActiveWorkflowMode("plan");
      }
    }
    if (deferredWorkflow !== undefined) {
      await this.setFeature(OMP_WORKFLOW_FEATURE_ID, deferredWorkflow);
    } else if (this.purpose !== "history") {
      if (this.isDesktopTeamSession()) {
        await this.disableActiveWorkflowMode();
        await this.syncToolPresentation(this.desktopTeam?.worker ? "team-worker" : "team-lead");
      } else if (normalizeOmpWorkflowSelection(this.features[0]?.value) === "chat") {
        await this.syncToolPresentation("chat");
      }
    }
    // Capture dynamic metadata while activation is already explicit. Cold UI reads
    // subsequently use this durable snapshot without starting another runtime.
    await this.listCommands().catch((error) => {
      this.logger.debug({ err: error }, "Command snapshot unavailable after explicit activation");
    });
  }

  private async restoreNativePlan(publish: boolean): Promise<void> {
    const state = await this.runtimeSession.plan?.getState();
    if (state?.enabled || this.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "plan")
      this.setActiveWorkflowMode(state?.enabled ? "plan" : null, publish);
    const pending = this.pendingPlanApproval();
    if (pending && pending.id !== state?.review?.id) {
      this.pendingExtensionUiRequests.delete(pending.id);
      if (publish) {
        this.emitPermissionResolution(pending.id, {
          behavior: "deny",
          message: "Plan is no longer pending on this branch",
        });
      }
    }
    if (state?.review && pending?.id !== state.review.id) {
      // History supplies the artifact; restore only its matching approval state.
      this.emitPlanApprovalRequest(state.review, publish ? "replay" : "initial");
    }
  }

  private runWorkflowControl<T>(run: () => Promise<T>): Promise<T> {
    const action = this.workflowControls.then(() => {
      this.assertRuntimeWorkAllowed();
      return run();
    });
    this.workflowControls = action.then(
      () => undefined,
      () => undefined,
    );
    return action;
  }

  private get hasActiveGoal(): boolean {
    return this.nativeGoal?.status === "active";
  }

  private armGoalForPrompt(text: string, signal: AbortSignal): Promise<void> {
    return this.runWorkflowControl(async () => {
      if (!this.goalOnNextPrompt || signal.aborted) return;
      const goal = await this.startNativeGoal({ text, signal });
      if (!goal) return;
      if (goal.status !== "active") throw new Error("OMP stopped the goal before prompt admission");
      if (signal.aborted) await this.pauseNativeGoal(goal.id);
      else this.pendingGoalPrompt = goal.id;
    });
  }

  private assertGoalSelected(): void {
    if (this.isDesktopTeamSession() || this.features[0]?.value !== "goal")
      throw new Error("OMP Goal workflow is not selected");
    this.assertToolPresentationReady();
  }

  setGoalObjective(objective: string, limits?: AgentGoalLimits): Promise<void> {
    return this.runWorkflowControl(async () => {
      this.assertGoalSelected();
      const text = objective.trim();
      if (!text) throw new Error("OMP goal objective is required");
      if (this.hasActiveGoal) throw new Error("Pause the active goal before editing it");
      const parsed = limits && AgentGoalLimitsSchema.parse(limits);
      if (this.goalStart?.objective !== text || !equal(this.goalStart.limits, parsed))
        this.goalStart = null;
      this.config.featureValues = {
        ...this.config.featureValues,
        goal_objective: text,
        goal_limits: parsed,
      };
      // Saving in an existing conversation is never a request to run.
      if (this.resumedSession || this.hasConversationUserMessage || this.activeTurnId)
        this.goalOnNextPrompt = false;
    });
  }

  controlGoal(action: AgentGoalAction): Promise<AgentGoalSnapshot | null> {
    return this.runWorkflowControl(async () => {
      this.assertGoalSelected();
      if (action === "start") {
        if (this.pendingTurnAdmission || this.activeInterrupt)
          throw new Error("Wait for the current prompt or interruption before starting a goal");
        return await this.startNativeGoal();
      }
      if (action === "pause") {
        this.goalOnNextPrompt = false;
        return await this.pauseNativeGoal(this.nativeGoal?.id);
      }
      await this.dropNativeGoal();
      this.exitGoalWorkflow();
      return null;
    });
  }

  private async startNativeGoal(firstPrompt?: {
    text: string;
    signal: AbortSignal;
  }): Promise<AgentGoalSnapshot | null> {
    this.assertGoalSelected();
    if (
      !this.state.goalReviewSupported &&
      !(await this.runtimeSession.getState()).goalReviewSupported
    )
      throw new Error("OMP Goal requires an updated Desktop SDK with completion review");
    const result = await this.runtimeSession.controlGoal("get");
    if (firstPrompt?.signal.aborted) return null;
    const journal = result.goal ?? result.state?.goal;
    if (firstPrompt && (journal || result.state?.enabled)) {
      // A journal restored by the runtime is never an implicit resume request.
      this.goalOnNextPrompt = false;
      await this.pauseRestoredNativeGoal({ ...result.state, goal: journal });
      return null;
    }
    const current = journal ? AgentGoalSnapshotSchema.parse(journal) : null;
    this.nativeGoal = current;
    const attempt = this.resolveGoalDraft(current, firstPrompt?.text);
    return await this.reconcileGoalStart(
      current,
      result.state?.enabled,
      attempt,
      firstPrompt?.signal,
    );
  }

  private async reconcileGoalStart(
    current: AgentGoalSnapshot | null,
    enabled: boolean | undefined,
    attempt: OmpGoalStart,
    signal?: AbortSignal,
  ): Promise<AgentGoalSnapshot | null> {
    const matches = current && matchesGoalDraft(current, attempt);
    if (current?.status === "active") {
      if (!matches || !enabled) throw new Error("OMP did not confirm the requested goal is active");
      this.goalStart = null;
      this.restoredGoalNeedsCheck = false;
      return current;
    }
    if (this.goalStart)
      throw new Error(
        "OMP could not confirm the previous goal start; it will not be submitted again",
      );
    if (matches && current?.status === "budget-limited")
      throw new Error("The goal budget is exhausted. Change the limits or delete the goal first.");
    if (matches && current?.status === "paused") attempt.expectedId = current.id;
    else if (current) await this.dropNativeGoal();
    return await this.submitGoalStart(attempt, signal);
  }

  private resolveGoalDraft(current: AgentGoalSnapshot | null, text?: string): OmpGoalStart {
    const values = this.config.featureValues;
    const saved = optionalString(values?.goal_objective)?.trim();
    const objective = saved || text?.trim() || current?.objective;
    if (!objective) throw new Error("OMP goal objective is required before starting");
    if (!saved && current) return { objective, limits: current };
    const limits = values?.goal_limits;
    return {
      objective,
      limits: limits === undefined ? undefined : AgentGoalLimitsSchema.parse(limits),
    };
  }

  private async submitGoalStart(
    attempt: OmpGoalStart,
    signal?: AbortSignal,
  ): Promise<AgentGoalSnapshot | null> {
    await this.syncToolPresentation("default");
    this.assertRuntimeWorkAllowed();
    if (signal?.aborted) return null;
    if (this.activeInterrupt) throw new Error("OMP goal start was interrupted");
    this.live = true;
    this.suppressAutonomousEventsAfterInterrupt = false;
    this.goalStart = attempt;
    try {
      // A foreground prompt owns the first turn. Only explicit Start may have
      // the SDK schedule an immediate continuation while the session is idle.
      const started = attempt.expectedId
        ? await this.runtimeSession.controlGoal("resume")
        : await this.runtimeSession.controlGoal(
            "create",
            attempt.objective,
            attempt.limits,
            !!signal,
          );
      const goal = readGoalSnapshot(started.goal);
      const enabled = started.state?.enabled;
      if (goal?.status !== "active" || !enabled || !matchesGoalDraft(goal, attempt)) {
        if (!attempt.confirmed && enabled) await this.pauseNativeGoal(goal?.id);
        throw new Error("OMP did not confirm that the requested goal is active");
      }
      this.goalStart = null;
      this.goalOnNextPrompt = false;
      this.restoredGoalNeedsCheck = false;
      if (attempt.confirmed) return attempt.confirmed;
      if (this.activeTurnId) this.goalTurn = true;
      return (this.nativeGoal = goal);
    } catch (error) {
      if (error instanceof JsonlRpcRequestRejectedError) {
        this.goalStart = null;
        if (attempt.confirmed?.status === "active")
          await this.pauseNativeGoal(attempt.confirmed.id);
        throw error;
      }
      // The journal event precedes the reply. If the latter was lost, do not
      // submit a second billable start or overwrite a subsequent terminal event.
      if (attempt.confirmed) {
        this.goalStart = null;
        return attempt.confirmed;
      }
      this.restoredGoalNeedsCheck = true;
      throw error;
    }
  }

  private async pauseNativeGoal(expectedId?: string): Promise<AgentGoalSnapshot | null> {
    const result = await this.runtimeSession.controlGoal("pause");
    if (!expectedId && !result.goal && !result.state) return null;
    const goal = readGoalSnapshot(result.goal);
    if (
      result.state?.enabled !== false ||
      !goal ||
      (goal.status !== "paused" && goal.status !== "budget-limited") ||
      (expectedId && goal.id !== expectedId)
    )
      throw new Error("OMP did not confirm that the goal was paused");
    this.goalStart = null;
    this.restoredGoalNeedsCheck = false;
    return (this.nativeGoal = goal);
  }

  private pauseUnsubmittedGoal(): void {
    const id = this.pendingGoalPrompt;
    if (!id) return;
    this.pendingGoalPrompt = null;
    this.restoredGoalNeedsCheck = true;
    void this.runWorkflowControl(async () => {
      if (this.nativeGoal?.id === id && this.nativeGoal.status === "active")
        await this.pauseNativeGoal(id);
      this.restoredGoalNeedsCheck = false;
    }).catch((error: unknown) => {
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: { type: "error", message: toDiagnosticErrorMessage(error) },
      });
    });
  }

  private async dropNativeGoal(): Promise<void> {
    if (!this.nativeGoal && !this.goalStart) return;
    this.droppingGoal = true;
    try {
      const result = await this.runtimeSession.controlGoal("drop");
      if (result.goal !== null || result.state !== null)
        throw new Error("OMP did not confirm that the goal was deleted");
      this.nativeGoal = null;
      this.goalStart = null;
      this.pendingGoalPrompt = null;
    } finally {
      this.droppingGoal = false;
    }
  }

  private exitGoalWorkflow(): void {
    this.goalOnNextPrompt = false;
    this.pendingGoalPrompt = null;
    this.goalStart = null;
    if (this.features[0]?.value !== "goal") return;
    this.config.featureValues = migrateOmpWorkflowValues({
      ...this.config.featureValues,
      [OMP_WORKFLOW_FEATURE_ID]: "standard",
    });
    this.refreshFeatures();
    this.emit({ type: "features_changed", provider: this.provider });
  }

  private confirmGoalStart(goal: AgentGoalSnapshot, enabled?: boolean): void {
    const attempt = this.goalStart;
    if (!attempt || !matchesGoalDraft(goal, attempt)) return;
    // A goal can finish before the start RPC returns. Only follow terminal
    // events for the same ID that the SDK already confirmed as active.
    if ((goal.status === "active" && enabled) || attempt.confirmed?.id === goal.id) {
      attempt.confirmed = goal;
    }
  }

  private handleGoalUpdate(event: OmpGoalUpdatedEvent): void {
    const update = event.goal === undefined ? event.state?.goal : event.goal;
    const status = update?.status;
    const terminal = update === null || status === "complete" || status === "dropped";
    const goal = readGoalSnapshot(update);
    if (!goal && !terminal) return;
    if (goal) this.confirmGoalStart(goal, event.state?.enabled);
    this.nativeGoal = terminal ? null : goal;
    if (status === "active") {
      this.goalOnNextPrompt = false;
      if (this.activeTurnId) this.goalTurn = true;
    } else if (terminal && !this.droppingGoal) {
      this.exitGoalWorkflow();
    }
  }

  private async pauseRestoredNativeGoal(goal: OmpSessionState["goal"]): Promise<void> {
    this.nativeGoal = readGoalSnapshot(goal?.goal);
    if (goal?.enabled || goal?.goal?.status === "active") {
      // An ordinary prompt can re-arm continuation for an active native goal. Pause it
      // without dropping the objective or rewriting historical messages.
      if (!(await this.pauseNativeGoal(goal.goal?.id)))
        throw new Error("OMP did not confirm that the restored goal was paused");
    }
    this.restoredGoalNeedsCheck = false;
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [...this.pendingExtensionUiRequests.values()];
  }

  async respondToPermission(
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    const request = this.pendingExtensionUiRequests.get(requestId);
    if (!request) {
      throw new Error(`No pending permission request with id '${requestId}'`);
    }

    if (request.name === OMP_PLAN_APPROVAL_REQUEST_NAME) {
      return this.resolvePlanApproval(requestId, response);
    }

    this.respondToExtensionUiPermission(request, response);
  }

  private respondToExtensionUiPermission(
    request: AgentPermissionRequest,
    response: AgentPermissionResponse,
  ): void {
    if (isCombinedAskUserPermission(request)) {
      const combined = buildCombinedAskUserSelectionResponse(request, response);
      this.pendingAskUserFollowUpResponse = combined.pendingResponse;
      this.runtimeSession.respondToExtensionUiRequest(request.id, combined.uiResponse);
    } else if (optionalString(request.metadata?.freeformSentinel)) {
      const inlineFreeform = buildInlineFreeformSelectionResponse(request, response);
      this.pendingAskUserFollowUpResponse = inlineFreeform.pendingResponse;
      this.runtimeSession.respondToExtensionUiRequest(request.id, inlineFreeform.uiResponse);
    } else {
      this.runtimeSession.respondToExtensionUiRequest(
        request.id,
        buildOmpRpcUiPermissionResponse(request, response) ??
          buildExtensionUiResponse(request, response),
      );
    }
    this.pendingExtensionUiRequests.delete(request.id);
    this.emitPermissionResolution(request.id, response);
  }

  private emitPermissionResolution(requestId: string, resolution: AgentPermissionResponse): void {
    this.emit({
      type: "permission_resolved",
      provider: this.provider,
      requestId,
      resolution,
      turnId: this.currentTurnIdForEvent(),
    });
  }

  private pendingPlanApproval(): AgentPermissionRequest | undefined {
    for (const request of this.pendingExtensionUiRequests.values()) {
      if (request.name === OMP_PLAN_APPROVAL_REQUEST_NAME) return request;
    }
    return undefined;
  }

  private async resolvePlanApproval(
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<void> {
    this.assertRuntimeWorkAllowed();
    const plan = this.runtimeSession.plan;
    if (!plan) throw new Error("OMP Plan requires the Desktop SDK backend");
    const choice = response.behavior === "allow" ? "approve" : "refine";
    if (this.resolvingPlanApproval)
      throw new Error("A Plan review decision is already in progress");
    if (choice === "approve" && (this.activeTurnId || this.pendingTurnAdmission))
      throw new Error("Wait for the current turn to finish before approving a plan");
    this.resolvingPlanApproval = true;
    try {
      if (choice === "approve") this.suppressAutonomousEventsAfterInterrupt = false;
      const state = await plan.resolve(requestId, choice);
      if (!state.enabled) this.setActiveWorkflowMode(null, true);
      this.pendingExtensionUiRequests.delete(requestId);
      this.emitPermissionResolution(requestId, response);
      if (state.executionError) {
        this.emit({
          type: "timeline",
          provider: this.provider,
          item: { type: "error", message: state.executionError },
        });
      }
    } finally {
      this.resolvingPlanApproval = false;
    }
  }

  private emitPlanApprovalRequest(
    plan: OmpPlanReview,
    source: "live" | "replay" | "initial",
    turnId?: string,
  ): void {
    const request: AgentPermissionRequest = {
      id: plan.id,
      provider: this.provider,
      name: OMP_PLAN_APPROVAL_REQUEST_NAME,
      kind: "plan",
      input: { plan: plan.markdown },
      actions: [
        {
          id: "continue-planning",
          label: "Continue planning",
          behavior: "deny",
          variant: "secondary",
          intent: "dismiss",
        },
        {
          id: "implement",
          label: "Approve and implement",
          behavior: "allow",
          variant: "primary",
          intent: "implement",
        },
      ],
      title: plan.title,
      metadata: { planReviewId: plan.id },
    };
    this.pendingExtensionUiRequests.set(request.id, request);
    if (source === "initial") return;
    if (source === "live") {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: mapOmpPlanReview(plan),
      });
    }
    this.emit({
      type: "permission_requested",
      provider: this.provider,
      request,
      turnId,
    });
  }

  describePersistence(): AgentPersistenceHandle | null {
    return {
      provider: this.provider,
      sessionId: this.state.sessionId,
      nativeHandle: this.state.sessionFile,
      metadata: {
        cwd: this.config.cwd,
        ...(this.config.sandbox ? { sandbox: { ...this.config.sandbox } } : {}),
        backgroundOwnerId: this.backgroundOwnerId,
        ...(this.legacyBackgroundOwnerIds.length > 0
          ? { legacyBackgroundOwnerIds: [...this.legacyBackgroundOwnerIds] }
          : {}),
        ...(this.config.model ? { model: this.config.model } : {}),
        ...(this.config.thinkingOptionId ? { thinkingOptionId: this.config.thinkingOptionId } : {}),
        ...(this.currentModeId ? { modeId: this.currentModeId } : {}),
        // Safe for draft command discovery; /btw needs an actual Desktop session.
        ...(this.commandCache ? { commands: this.commandCache.commands } : {}),
      },
    };
  }

  async cancelProviderSubagent(subagentId: string): Promise<boolean> {
    if (!this.runtimeSession.cancelSubagent) {
      throw new Error("Stopping native OMP subagents requires OMP v18.4.9 or newer");
    }
    const cancelled = await this.runtimeSession.cancelSubagent(subagentId);
    if (cancelled) {
      this.subagentCardTracker.markCanceled(subagentId);
      for (const event of this.subagentIndex.markCanceled(this.runtimeSession, subagentId)) {
        this.emit(event);
      }
    }
    return cancelled;
  }

  async interrupt(reason: AgentInterruptReason = "user"): Promise<void> {
    const admission = this.pendingTurnAdmission;
    if (admission && !this.activeTurnId) {
      // No foreground prompt has been dispatched. Settle the accepted identity now;
      // discovery may still resolve, but cannot register or dispatch this canceled turn.
      this.pendingTurnAdmission = null;
      this.suppressAutonomousEventsAfterInterrupt = true;
      admission.controller.abort();
      this.pauseUnsubmittedGoal();
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        reason,
        turnId: admission.turnId,
      });
      if (reason !== "user") return;
    }
    const turnId = this.activeTurnId;
    const interrupt = { turnId, reason };
    this.activeInterrupt = interrupt;
    this.stopAutomaticCredentialResolution();
    try {
      if (reason === "user") {
        const restored = await this.runtimeSession.abortAndRestoreQueue();
        await waitForOmpHostToolsIdle(this.runtimeSession);
        this.echoWithdrawnQueue(restored, turnId);
      } else {
        await this.runtimeSession.abort();
        if (reason === "replacement") {
          await waitForOmpHostToolsIdle(this.runtimeSession);
        }
      }
      // The SDK normally pauses on host abort. If there is still an active
      // journal, confirm it is disarmed before admitting another prompt.
      if (!admission && this.hasActiveGoal) {
        await this.runWorkflowControl(async () => {
          if (this.nativeGoal?.status === "active") await this.pauseNativeGoal(this.nativeGoal.id);
        });
      }
    } catch (error) {
      if (this.activeInterrupt === interrupt) {
        this.activeInterrupt = null;
      }
      throw error;
    }
    this.suppressAutonomousEventsAfterInterrupt = true;
    this.pauseUnsubmittedGoal();
    if (turnId && this.activeTurnId === turnId) {
      this.terminalizeActiveWork();
      this.usagePoller.stopTurn();
      this.finishNativeUsage(turnId);
      this.stopAutomaticCredentialResolution();
      this.activeTurnId = null;
      this.activeClientMessageId = null;
      this.activeTurnStarted = false;
      this.activeTurnHasUserMessage = false;
      this.activeAssistantMessageId = null;
      this.activeTurnTerminalAssistantMessage = null;
      this.clearNoTurnBuffers();
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        reason,
        turnId,
      });
    }
    if (this.activeInterrupt === interrupt) {
      this.activeInterrupt = null;
    }
  }

  private echoWithdrawnQueue(restored: OmpAbortAndRestoreQueueResult, turnId: string | null): void {
    const queued = [...restored.steering, ...restored.followUp];
    if (restored.truncated) {
      const unmatched = [...restored.steering];
      for (const pending of this.pendingSteeredUserMessages) {
        const index = unmatched.findIndex((message) =>
          message.clientMessageId
            ? message.clientMessageId === pending.clientMessageId
            : getOmpWorkflowDisplayText(message.text) === getOmpWorkflowDisplayText(pending.text),
        );
        if (index >= 0) unmatched.splice(index, 1);
        else
          queued.push({
            text: pending.text,
            images: pending.images,
            ...(pending.clientMessageId ? { clientMessageId: pending.clientMessageId } : {}),
          });
      }
    }
    for (const message of queued) {
      const pending = this.pendingSteeredUserMessages.find((submitted) =>
        message.clientMessageId
          ? message.clientMessageId === submitted.clientMessageId
          : getOmpWorkflowDisplayText(submitted.text) === getOmpWorkflowDisplayText(message.text),
      );
      const clientMessageId = message.clientMessageId ?? pending?.clientMessageId;
      // Preserve original attachments and client IDs, without replaying the input.
      this.handleMessageEnd(
        {
          type: "message_end",
          message: {
            role: "user",
            ...(clientMessageId ? { clientMessageId } : {}),
            content: [
              { type: "text", text: message.text },
              ...(pending?.images ?? message.images ?? []),
            ],
          },
        },
        turnId ?? undefined,
        true,
      );
    }
    if (restored.truncated || restored.imagesDropped) {
      this.logger.warn(
        { truncated: restored.truncated, imagesDropped: restored.imagesDropped },
        "OMP stopped queue exceeded the RPC response limit; Desktop retained original pending steering input",
      );
    }
  }

  async resolveUserMessageId(input: {
    clientMessageId: string;
    text: string;
  }): Promise<string | null> {
    let submitted = this.submittedUserMessages.get(input.clientMessageId);
    if (submitted?.nativeState === "withdrawn") return null;
    const messages = await this.runtimeSession.getBranchMessages();
    submitted = this.submittedUserMessages.get(input.clientMessageId);
    if (submitted?.nativeState === "withdrawn") return null;
    const identified = messages.filter(
      (message) => message.clientMessageId === input.clientMessageId,
    );
    if (identified.length > 0) return identified.length === 1 ? identified[0]!.entryId : null;
    // A structured acceptance must resolve by its identity. Only a genuinely
    // legacy acceptance can use text; queued/local-only input has no record.
    if (submitted && submitted.nativeState !== "accepted_legacy") return null;
    const text = getOmpWorkflowDisplayText(submitted?.text ?? input.text);
    const legacy = messages.filter((message) => getOmpWorkflowDisplayText(message.text) === text);
    if (legacy.length !== 1 || legacy[0]!.clientMessageId) return null;
    const entryId = legacy[0]!.entryId;
    for (const [clientMessageId, emitted] of this.emittedClientUserMessages) {
      if (emitted.item.messageId === entryId && clientMessageId !== input.clientMessageId)
        return null;
    }
    return entryId;
  }

  async revertConversation(input: { messageId: string }): Promise<void> {
    if (this.isDesktopTeamSession())
      throw new Error("Exit Team before rewinding an OMP conversation");
    this.assertToolPresentationReady();
    if (this.closed || this.runtimeUnloading || this.backgroundOwnershipTransition)
      throw new Error("OMP conversation cannot rewind during another lifecycle transition");
    if (this.activeTurnId || this.pendingTurnAdmission) {
      throw new Error("Cannot rewind the OMP conversation while a turn is active");
    }
    const target = input.messageId.trim();
    if (!target) {
      throw new Error("OMP rewind requires a user message id");
    }
    this.backgroundOwnershipTransition = true;
    this.composerPrediction = null;
    this.btwRevision++;
    this.restoredGoalNeedsCheck = true;
    try {
      // The supervisor owner and its broker subscription never change. Only the
      // native transcript association moves, while retirement stays fenced.
      await this.runtimeSession.branch(target);
      this.goalOnNextPrompt = false;
      this.goalStart = null;
      await this.pauseRestoredNativeGoal((await this.runtimeSession.getState()).goal);
      await this.restoreNativePlan(true);
      await this.refreshState();
      const currentTodo = mapOmpTodoState(this.state)[0];
      this.lastTodoItem = currentTodo?.type === "todo" ? currentTodo : null;
      this.activeToolCalls.clear();
      this.nativeTaskCalls.clear();
      this.subagentCardTracker.clear();
      this.subagentIndex.clear(this.runtimeSession);
    } finally {
      this.backgroundOwnershipTransition = false;
    }
  }

  async terminate(): Promise<void> {
    if (this.terminationConfirmed) return;
    // Fence before awaiting anything: neither late runtime frames nor unfinished
    // prompt admission may start new host work while process death is checked.
    this.closed = true;
    this.pendingTurnAdmission?.controller.abort();
    this.pendingTurnAdmission = null;
    this.stopAutomaticCredentialResolution();
    this.usagePoller.close();
    this.cancelNoTurnPromptCompletion();
    abortOmpHostTools(this.runtimeSession);
    await this.runtimeSession.close();
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(
      () =>
        timeout.reject(
          new Error(
            "Target runtime exited, but host tool work has not settled; recovery remains blocked",
          ),
        ),
      2_000,
    );
    try {
      await Promise.race([waitForOmpHostToolsIdle(this.runtimeSession), timeout.promise]);
    } finally {
      clearTimeout(timer);
    }
    this.terminalizeActiveWork();
    this.backgroundDaemons?.dispose();
    this.nativeUsage.finish(Date.now());
    this.clearOmpSessionState();
    this.activeTurnId = null;
    this.activeClientMessageId = null;
    this.activeAssistantMessageId = null;
    this.activeTurnTerminalAssistantMessage = null;
    this.activeTurnStarted = false;
    this.activeTurnHasUserMessage = false;
    this.activeInterrupt = null;
    this.activeTurnGeneration += 1;
    this.pendingExtensionUiRequests.clear();
    this.activeAskUserDialog = null;
    this.pendingAskUserFollowUpResponse = null;
    this.clearNoTurnBuffers();
    this.terminationConfirmed = true;
    this.onClosed?.();
  }

  close(): Promise<void> {
    return this.terminate();
  }

  private clearOmpSessionState(): void {
    this.btwStream = undefined;
    this.activeRuntimeToolCalls.clear();
    this.activeToolCalls.clear();
    this.lastWorkingIntent = null;
    this.nativeTaskCalls.clear();
    this.queuedSubagentRuntimeEvents.length = 0;
    this.subagentCardTracker.clear();
    this.subagentIndex.clear(this.runtimeSession);
    this.clearOmpTurnState();
  }

  private terminalizeActiveRuntimeToolCalls(): void {
    for (const item of this.activeRuntimeToolCalls.values()) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: { ...item, status: "canceled", error: null },
      });
    }
    this.activeRuntimeToolCalls.clear();
  }

  private clearOmpTurnState(): void {
    clearOmpHostToolState(this.runtimeSession);
    // Native children can outlive a parent turn; their task cards are session-owned.
  }

  private terminalizeActiveWork(): void {
    this.terminalizeActiveRuntimeToolCalls();
    for (const [toolCallId, toolCall] of this.activeToolCalls) {
      this.emitToolCallEvent(toolCallId, toolCall, "canceled", null, null);
    }
    this.activeToolCalls.clear();
    // Aborting the parent turn does not guarantee OMP has stopped its native subagents.
    // Only the native cancellation response or lifecycle event may terminalize them.
    this.clearOmpTurnState();
  }

  async listCommands(): Promise<AgentSlashCommand[]> {
    if (this.isDesktopTeamSession() || this.teamWorkflowChanging) return [];
    if (!this.commandCache) {
      const commands = await this.runtimeSession.getCommands();
      if (this.isDesktopTeamSession() || this.teamWorkflowChanging) return [];
      this.commandCache ??= this.createCommandCache(mapOmpRuntimeSlashCommands(commands));
    }
    return this.btw ? this.commandCache.withBtw : this.commandCache.commands;
  }

  private createCommandCache(commands: AgentSlashCommand[]): NonNullable<typeof this.commandCache> {
    return {
      commands,
      withBtw: this.capabilities.supportsBtw ? [...commands, OMP_BTW_SLASH_COMMAND] : commands,
    };
  }

  private assertNativeCommandsAllowed(): void {
    this.assertRuntimeWorkAllowed();
    this.assertToolPresentationReady();
    if (this.isDesktopTeamSession())
      throw new Error("Native commands are unavailable in OMP Team mode");
  }

  tryHandleOutOfBand(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): {
    run(ctx: { emit: (event: AgentStreamEvent) => void }): Promise<void>;
  } | null {
    const sideQuestion = readOmpBtwCommand(prompt);
    if (sideQuestion) {
      return {
        run: async ({ emit }) => {
          try {
            if (sideQuestion.hasAttachments) throw new Error("/btw only accepts text");
            if (!sideQuestion.question) return;
            const btw = this.btw;
            if (!btw) throw new Error("/btw is unavailable in this OMP session");
            await btw.ask(sideQuestion.question);
          } catch (error) {
            emit({
              type: "btw",
              provider: this.provider,
              event: { type: "notice", message: toDiagnosticErrorMessage(error) },
            });
          }
        },
      };
    }
    this.assertRuntimeWorkAllowed();
    if (this.isDesktopTeamSession()) return null;
    this.assertToolPresentationReady();
    const promptText = readPlainTextPromptInput(prompt);
    if (promptText === null) {
      return null;
    }
    const parsed = this.parseSlashCommandInput(promptText);
    if (!parsed) {
      return null;
    }
    this.live = true;
    const commandName = parsed.commandName.toLowerCase();
    if (commandName === "compact") {
      return {
        run: async ({ emit }) => {
          this.assertNativeCommandsAllowed();
          await this.executeCompactCommand(parsed.args, emit);
        },
      };
    }
    if (commandName === "autocompact") {
      return {
        run: async ({ emit }) => {
          this.assertNativeCommandsAllowed();
          await this.executeAutoCompactCommand(parsed.args, emit);
        },
      };
    }
    if (commandName === "steer" || commandName === "follow-up") {
      const message = parsed.args?.trim();
      if (!message) {
        return null;
      }
      const inputOptions = options?.workflowLocale
        ? { subagentTitleLocale: options.workflowLocale }
        : undefined;
      return {
        run: async () => {
          this.assertNativeCommandsAllowed();
          if (commandName === "steer") {
            this.runtimeSession.steer(this.withToolIntentLocale(message), undefined, inputOptions);
          } else {
            this.runtimeSession.followUp(
              this.withToolIntentLocale(message),
              undefined,
              inputOptions,
            );
          }
        },
      };
    }
    if (commandName === "handoff") {
      return {
        run: async ({ emit }) => {
          this.assertNativeCommandsAllowed();
          await this.executeHandoffCommand(parsed.args, emit);
        },
      };
    }
    const normalizedArgs = parsed.args?.toLowerCase();
    let toolUseCommand: {
      name: "browser" | "computer";
      prompt: "/browser visible" | "/computer on";
      confirmation: string;
    } | null = null;
    if (commandName === "browser" && normalizedArgs === "visible") {
      toolUseCommand = {
        name: "browser",
        prompt: "/browser visible",
        confirmation: "Browser mode: visible",
      };
    } else if (commandName === "computer" && normalizedArgs === "on") {
      toolUseCommand = {
        name: "computer",
        prompt: "/computer on",
        confirmation: "Computer use enabled for this session.",
      };
    }
    if (toolUseCommand) {
      return {
        run: async ({ emit }) => {
          this.assertNativeCommandsAllowed();
          const commands = await this.listCommands();
          if (!commands.some((command) => command.name.toLowerCase() === toolUseCommand.name)) {
            throw new Error(`OMP command /${toolUseCommand.name} is unavailable`);
          }
          this.assertNativeCommandsAllowed();
          const acknowledgement = await this.runtimeSession.prompt(toolUseCommand.prompt);
          if (acknowledgement.agentInvoked === true) {
            await this.runtimeSession.abort();
            throw new Error(`OMP command /${toolUseCommand.name} unexpectedly started an agent`);
          }
          emit({
            type: "timeline",
            provider: this.provider,
            item: { type: "assistant_message", text: toolUseCommand.confirmation },
          });
        },
      };
    }
    return null;
  }

  async setModel(modelId: string | null): Promise<void> {
    if (this.desktopTeam?.worker) throw new Error("Cannot change an OMP Team Worker's model");
    if (this.isDesktopTeamSession() && (this.activeTurnId || this.pendingTurnAdmission)) {
      throw new Error("Wait for the current Team turn before changing the lead model");
    }
    await this.runModelControl(() => this.setModelSelection(modelId));
  }

  private async setModelSelection(modelId: string | null): Promise<void> {
    const parsedReference = parseModelReference(modelId);
    if (!parsedReference) {
      return;
    }
    if (!parsedReference.provider) {
      throw new Error(`OMP model id must include a provider: ${modelId}`);
    }

    const previousModelId = this.state.model
      ? `${this.state.model.provider}/${this.state.model.id}`
      : this.config.model;
    if (!this.hasConversationUserMessage && this.resumedSession) {
      try {
        this.hasConversationUserMessage = (await this.runtimeSession.getMessages()).some(
          (message) =>
            message.role === "user" &&
            Boolean(getUserMessageText(message.content) || getUserMessageImages(message.content)),
        );
      } catch (error) {
        this.logger.debug({ err: error }, "OMP conversation message lookup failed");
      }
    }
    const model = await this.runtimeSession.setModel(parsedReference.provider, parsedReference.id);
    const selectedModelId = `${model.provider}/${model.id}`;
    this.config.model = selectedModelId;
    if (this.isDesktopTeamSession() && model.provider !== "openai-codex") {
      await this.applyDesktopTeamAccount(null);
    }
    // OMP keeps independent fast-mode state per model family.
    await this.refreshState();
    if (previousModelId !== selectedModelId) {
      await this.resetUnexpectedPersistentThinking();
      if (this.config.thinkingOptionId === "persistent") {
        this.config.thinkingOptionId = undefined;
        this.lastKnownThinkingOptionId = this.state.thinkingLevel ?? null;
        this.emit({
          type: "thinking_option_changed",
          provider: this.provider,
          thinkingOptionId: null,
        });
      }
    }
    await this.pinInitialOAuthAccount();
    await this.applyConfiguredFastMode();
    if (this.hasConversationUserMessage && previousModelId !== selectedModelId) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "system_notice",
          notice: "model_changed",
          modelId: selectedModelId,
        },
      });
    }
  }

  async setThinkingOption(thinkingOptionId: string | null): Promise<void> {
    if (this.desktopTeam?.worker)
      throw new Error("Cannot change an OMP Team Worker's thinking level");
    await this.runModelControl(() => this.setThinkingSelection(thinkingOptionId));
  }

  private async initializeThinking(): Promise<void> {
    if (this.desktopTeam?.worker) {
      this.assertTeamWorkerThinking(this.state);
    } else if (this.config.thinkingOptionId === "persistent") {
      await this.setThinkingSelection("persistent", false);
    } else {
      await this.resetUnexpectedPersistentThinking();
    }
  }

  private async resetUnexpectedPersistentThinking(): Promise<void> {
    if (this.state.thinkingLevel !== "persistent") return;
    const configured = resolveLaunchThinkingOption(this.config.thinkingOptionId);
    const reportedDefault = resolveLaunchThinkingOption(this.state.model?.thinking?.defaultLevel);
    await this.runtimeSession.setThinkingLevel(
      configured ?? reportedDefault ?? DEFAULT_OMP_THINKING_LEVEL,
    );
    await this.refreshState();
    if (this.state.thinkingLevel === "persistent") {
      throw new Error("OMP did not clear Persistent thinking");
    }
    this.lastKnownThinkingOptionId = this.state.thinkingLevel ?? null;
  }

  private async setThinkingSelection(
    thinkingOptionId: string | null,
    publish = true,
  ): Promise<void> {
    const thinkingLevel =
      normalizeOmpThinkingOption(thinkingOptionId) ?? DEFAULT_OMP_THINKING_LEVEL;
    if (thinkingLevel === "persistent") {
      if (!(await this.refreshState())) throw new Error("Cannot confirm the current OMP model");
      assertOmpPersistentThinkingSupported(this.state.model);
    }
    const wasPersistent = this.state.thinkingLevel === "persistent";
    const changed = this.state.thinkingLevel !== thinkingLevel;
    await this.runtimeSession.setThinkingLevel(thinkingLevel);
    if (thinkingLevel === "persistent") {
      const refreshed = await this.refreshState();
      if (
        !refreshed ||
        this.state.thinkingLevel !== "persistent" ||
        !supportsOmpPersistentThinking(this.state.model)
      ) {
        throw new Error("OMP did not confirm Persistent thinking for the current model");
      }
    } else if (wasPersistent) {
      if (!(await this.refreshState()) || this.state.thinkingLevel === "persistent") {
        throw new Error("OMP did not clear Persistent thinking");
      }
    } else {
      this.state = { ...this.state, thinkingLevel };
    }
    this.lastKnownThinkingOptionId = thinkingLevel;
    this.config.thinkingOptionId = thinkingLevel;
    if (publish && changed) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "system_notice",
          notice: "thinking_changed",
          thinkingOptionId: thinkingLevel,
        },
      });
    }
  }

  private emit(event: AgentStreamEvent): void {
    if (event.type === "timeline" && event.item.type === "user_message" && event.turnId) {
      this.hasConversationUserMessage = true;
    }
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }

  private initializeAutonomousTurn(): void {
    this.activeTurnId = randomUUID();
    this.goalTurn = this.hasActiveGoal;
    this.activeTurnGeneration += 1;
    this.activeClientMessageId = null;
    this.lastSubmittedPromptText = null;
    this.lastSubmittedPromptDisplayText = null;
    this.lastSubmittedPromptClientMessageId = null;
    this.activeAssistantMessageId = null;
    this.activeTurnTerminalAssistantMessage = null;
    this.activeTurnStarted = false;
    this.activeTurnHasUserMessage = false;
    this.clearNoTurnBuffers();
    this.nativeUsage.startTurn(this.activeTurnId, Date.now(), this.state.model);
    this.usagePoller.startTurn();
    this.startAutomaticCredentialResolution();
  }

  private ownsActiveTurn(turnId: string | undefined, generation?: number): turnId is string {
    return (
      !this.closed &&
      turnId !== undefined &&
      this.activeTurnId === turnId &&
      (generation === undefined || this.activeTurnGeneration === generation)
    );
  }

  private currentTurnIdForEvent(): string | undefined {
    return this.activeTurnId ?? undefined;
  }

  private publishNativeUsage(
    turnId = this.currentTurnIdForEvent(),
    messageId?: string,
    persistMessage = false,
  ): void {
    if (!turnId) return;
    const nowMs = Date.now();
    const usage = this.nativeUsage.getUsage(turnId, nowMs);
    if (!usage) return;
    this.nativeUsagePublishedAt = nowMs;
    this.emit({ type: "usage_updated", provider: this.provider, turnId, usage });
    if (persistMessage) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: "",
          messageId,
          nativeUsage: this.nativeUsage.getUsage(turnId, nowMs, false),
        },
      });
    }
  }

  private finishNativeUsage(turnId = this.currentTurnIdForEvent()): void {
    this.nativeUsage.finish(Date.now());
    this.publishNativeUsage(turnId);
  }

  private scheduleNoTurnPromptCompletion(turnId: string): void {
    this.cancelNoTurnPromptCompletion();
    const abort = new AbortController();
    this.pendingNoTurnCompletionAbort = abort;
    void this.noTurnScheduler
      .waitForSettle(abort.signal)
      .then(async () => {
        if (this.pendingNoTurnCompletionAbort !== abort) {
          return undefined;
        }
        this.pendingNoTurnCompletionAbort = null;
        return await this.completeNoTurnPrompt(turnId);
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) {
          this.failActivePrompt(turnId, error);
        }
      });
  }

  private cancelNoTurnPromptCompletion(): void {
    this.pendingNoTurnCompletionAbort?.abort();
    this.pendingNoTurnCompletionAbort = null;
  }

  private async completeNoTurnPrompt(turnId: string): Promise<void> {
    await waitForImmediate();
    if (
      this.closed ||
      this.activeTurnId !== turnId ||
      this.activeTurnStarted ||
      this.activePromptAgentInvoked === true ||
      this.activeTurnHasUserMessage
    ) {
      return;
    }
    this.pauseUnsubmittedGoal();
    const item =
      this.activeNoTurnPromptItem ??
      (this.activeNoTurnPromptInput !== null
        ? (this.activeNoTurnPromptItem = captureLocalSubmission(
            this.activeNoTurnPromptInput,
            this.activeClientMessageId,
          ))
        : null);
    if (item && (item.text || item.images?.length || item.attachments?.length)) {
      this.activeNoTurnPersistence ??= this.runtimeSession.appendSessionAnnotation(
        LOCAL_SUBMISSION_ANNOTATION,
        item,
      );
      await this.activeNoTurnPersistence;
    }
    if (
      this.closed ||
      this.activeTurnId !== turnId ||
      this.activeTurnStarted ||
      this.activePromptAgentInvoked ||
      this.activeTurnHasUserMessage
    )
      return;
    this.emitBufferedNoTurnOutputs(turnId);
    this.completeTurn(turnId, []);
  }

  private clearNoTurnBuffers(): void {
    this.cancelNoTurnPromptCompletion();
    this.activeNoTurnPromptItem = null;
    this.activeNoTurnPersistence = null;
    this.activeNoTurnPromptInput = null;
    this.activePromptRequestId = null;
    this.activePromptAgentInvoked = null;
    this.activePromptAwaitingAck = false;
    this.pendingPromptResults.clear();
    this.pendingNoTurnOutputs.splice(0, this.pendingNoTurnOutputs.length);
  }

  private emitBufferedNoTurnOutputs(turnId: string): void {
    const promptItem = this.activeNoTurnPromptItem;
    const outputs = this.pendingNoTurnOutputs.filter((output) => output.turnId === turnId);
    this.clearNoTurnBuffers();
    if (
      promptItem &&
      (promptItem.text || promptItem.images?.length || promptItem.attachments?.length)
    ) {
      const submitted = this.activeClientMessageId
        ? this.submittedUserMessages.get(this.activeClientMessageId)
        : undefined;
      if (submitted?.nativeState === "submitted") submitted.nativeState = "withdrawn";
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: promptItem,
      });
    }
    for (const output of outputs) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: output.message,
        },
      });
    }
  }

  private bufferNoTurnOutput(message: string): void {
    if (!this.activeTurnId || this.activeTurnStarted) {
      return;
    }
    this.pendingNoTurnOutputs.push({ turnId: this.activeTurnId, message });
  }

  private parseSlashCommandInput(text: string): OmpSlashCommandInvocation | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/") || trimmed.length <= 1) {
      return null;
    }
    const withoutPrefix = trimmed.slice(1);
    const firstWhitespaceIdx = withoutPrefix.search(/\s/);
    const commandName =
      firstWhitespaceIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, firstWhitespaceIdx);
    if (!commandName || commandName.includes("/")) {
      return null;
    }
    const rawArgs =
      firstWhitespaceIdx === -1 ? "" : withoutPrefix.slice(firstWhitespaceIdx + 1).trim();
    return rawArgs.length > 0 ? { commandName, args: rawArgs } : { commandName };
  }

  private async executeCompactCommand(
    customInstructions: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    if (this.outOfBandCompactionEmit) {
      throw new Error("An OMP compact command is already running");
    }
    this.composerPrediction = null;
    this.outOfBandCompactionEmit = emit;
    this.outOfBandCompactionStarted = false;
    this.outOfBandCompactionCompleted = false;
    this.emitCompactionTimeline({
      turnId: undefined,
      item: {
        type: "compaction",
        status: "loading",
        trigger: "manual",
      },
    });
    try {
      await this.runtimeSession.compact(customInstructions);
      await this.usagePoller.refresh();
      // A successful compact response is authoritative. OMP may omit the
      // optional compaction_end event even though the session was compacted.
      if (this.outOfBandCompactionEmit === emit) {
        this.emitCompactionTimeline({
          turnId: undefined,
          item: {
            type: "compaction",
            status: "completed",
            trigger: "manual",
          },
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        this.outOfBandCompactionEmit === emit &&
        this.outOfBandCompactionStarted &&
        !this.outOfBandCompactionCompleted
      ) {
        this.emitCompactionTimeline({
          turnId: undefined,
          item: {
            type: "compaction",
            status: "completed",
            trigger: "manual",
          },
        });
      }
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to compact context: ${message}`,
        },
      });
    } finally {
      if (this.outOfBandCompactionEmit === emit && !this.outOfBandCompactionStarted) {
        this.outOfBandCompactionEmit = null;
        this.outOfBandCompactionStarted = false;
        this.outOfBandCompactionCompleted = false;
      }
    }
  }

  private async executeAutoCompactCommand(
    mode: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    let enabled = parseAutoCompactMode(mode);
    if (enabled === "unknown") {
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: "[Error] Usage: /autocompact [on|off|toggle]",
        },
      });
      return;
    }
    if (enabled === "toggle") {
      const state = await this.runtimeSession.getState();
      if (typeof state.autoCompactionEnabled !== "boolean") {
        emit({
          type: "timeline",
          provider: this.provider,
          item: {
            type: "assistant_message",
            text: "[Error] Auto-compaction state is unavailable. Use /autocompact on or /autocompact off.",
          },
        });
        return;
      }
      enabled = !state.autoCompactionEnabled;
    }
    this.assertRuntimeWorkAllowed();

    try {
      await this.runtimeSession.setAutoCompaction(enabled);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to set auto-compaction: ${message}`,
        },
      });
      return;
    }
    this.state = {
      ...this.state,
      autoCompactionEnabled: enabled,
    };
    emit({
      type: "timeline",
      provider: this.provider,
      item: {
        type: "assistant_message",
        text: `Auto-compaction ${enabled ? "enabled" : "disabled"}.`,
      },
    });
  }

  private async executeHandoffCommand(
    instructions: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    try {
      await this.runtimeSession.handoff(instructions);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to hand off turn: ${message}`,
        },
      });
    }
  }

  private handleExtensionUiRequest(
    event: Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
  ): void {
    if (event.method === "cancel") {
      const targetId = optionalString(event.targetId);
      if (targetId && this.pendingExtensionUiRequests.delete(targetId)) {
        this.emitPermissionResolution(targetId, {
          behavior: "deny",
          message: "Permission request withdrawn by OMP",
        });
      }
      return;
    }
    const message = optionalString(event.message);
    if (event.method === "notify" && message) {
      const level = event.notifyType ?? "info";
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId: this.currentTurnIdForEvent(),
        item: { type: "extension_notification", message, level },
      });
    }

    const sideEffectItem = this.mapExtensionUiSideEffect(event);
    if (sideEffectItem) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId: this.currentTurnIdForEvent(),
        item: sideEffectItem,
      });
      return;
    }

    if (this.respondToAskUserFollowUp(event)) {
      return;
    }

    const shouldCombineOptionalComment =
      event.method === "select" &&
      this.activeAskUserDialog?.allowComment === true &&
      this.activeAskUserDialog.allowMultiple === false;
    const request =
      mapOmpRpcUiPermissionRequest(event, { provider: this.provider }) ??
      mapExtensionUiRequestToPermission(event, {
        provider: this.provider,
        label: "OMP",
        combineOptionalComment: shouldCombineOptionalComment,
        allowFreeform: this.activeAskUserDialog?.allowFreeform,
      });
    if (!request) {
      return;
    }

    this.pendingExtensionUiRequests.set(request.id, request);
    this.emit({
      type: "permission_requested",
      provider: this.provider,
      request,
      turnId: this.currentTurnIdForEvent(),
    });
  }

  private mapExtensionUiSideEffect(
    event: Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
  ): AgentTimelineItem | null {
    if (event.method !== "open_url" || typeof event.url !== "string") {
      return null;
    }
    const lines = [`[Open URL](${event.url})`, `URL: ${event.url}`];
    if (typeof event.launchUrl === "string") {
      lines.push(`Launch URL: ${event.launchUrl}`);
    }
    if (typeof event.instructions === "string") {
      lines.push("", event.instructions);
    }
    return { type: "assistant_message", text: lines.join("\n") };
  }

  private respondToAskUserFollowUp(
    event: Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
  ): boolean {
    const pending = this.pendingAskUserFollowUpResponse;
    if (!pending) {
      return false;
    }

    const placeholder = optionalString(event.placeholder);
    const isFreeformInput =
      event.method === "editor" ||
      (event.method === "input" && !isOptionalInputPlaceholder(placeholder));
    if (pending.freeform !== null && isFreeformInput) {
      this.pendingAskUserFollowUpResponse =
        pending.comment === null ? null : { ...pending, freeform: null };
      this.runtimeSession.respondToExtensionUiRequest(event.id, {
        value: pending.freeform,
      });
      return true;
    }

    if (
      pending.comment !== null &&
      event.method === "input" &&
      isOptionalInputPlaceholder(placeholder)
    ) {
      this.pendingAskUserFollowUpResponse = null;
      this.runtimeSession.respondToExtensionUiRequest(event.id, {
        value: pending.comment,
      });
      return true;
    }

    return false;
  }

  private handleCommandOutput(textValue: unknown): void {
    const text = stripAnsi(optionalString(textValue) ?? "").trim();
    if (!text) {
      return;
    }
    if (!this.activeTurnId) {
      return;
    }
    if (!this.activeTurnStarted) {
      this.bufferNoTurnOutput(text);
      return;
    }
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.currentTurnIdForEvent(),
      item: { type: "assistant_message", text },
    });
  }
  private setActiveWorkflowMode(mode: "plan" | null, publishFeatureChange = false): void {
    const feature = this.features[0];
    const previousSelection = normalizeOmpWorkflowSelection(
      feature?.type === "select"
        ? feature.value
        : this.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID],
    );
    this.activeWorkflowMode = mode;
    if (this.isDesktopTeamSession()) return;
    const nextSelection = mode ?? (previousSelection === "chat" ? "chat" : "standard");
    if (feature?.type === "select") {
      feature.value = nextSelection;
    }
    this.config.featureValues = {
      ...this.config.featureValues,
      [OMP_WORKFLOW_FEATURE_ID]: nextSelection,
    };
    if (publishFeatureChange && previousSelection !== nextSelection) {
      this.emit({ type: "features_changed", provider: this.provider });
    }
  }

  private async disableActiveWorkflowMode(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || !this.activeWorkflowMode) return;
    await this.runtimeSession.plan!.setMode(false);
    const pending = this.pendingPlanApproval();
    if (pending) {
      this.pendingExtensionUiRequests.delete(pending.id);
      this.emitPermissionResolution(pending.id, {
        behavior: "deny",
        message: "Plan mode exited",
      });
    }
    if (signal?.aborted) return;
    this.setActiveWorkflowMode(null);
  }

  private queueDeferredSubagentRuntimeEvent(event: OmpRuntimeEvent): boolean {
    if (
      (this.subagentHistoryLoading || this.subscribers.size === 0) &&
      (event.type === "subagent_lifecycle" ||
        event.type === "subagent_progress" ||
        event.type === "subagent_event")
    ) {
      this.queuedSubagentRuntimeEvents.push(event);
      return true;
    }
    return false;
  }

  private handleDesktopPluginPromptRequest(requestId: string): void {
    if (this.config.sandbox) {
      this.runtimeSession.sendPluginPromptResult?.(requestId, [], "Sandbox plugin prompts denied");
      return;
    }
    if (
      this.toolPresentation === "chat" ||
      this.isDesktopTeamSession() ||
      this.teamWorkflowChanging ||
      this.toolPresentation === null ||
      normalizeOmpWorkflowSelection(this.features[0]?.value) === "chat"
    ) {
      this.runtimeSession.sendPluginPromptResult?.(requestId, []);
      return;
    }
    void (this.paseoTools?.pluginPrompt?.() ?? Promise.resolve([])).then(
      (contributions) =>
        this.runtimeSession.sendPluginPromptResult?.(
          requestId,
          this.isDesktopTeamSession() || this.teamWorkflowChanging || this.toolPresentation === null
            ? []
            : contributions,
        ),
      (error) =>
        this.runtimeSession.sendPluginPromptResult?.(
          requestId,
          [],
          error instanceof Error ? error.message : String(error),
        ),
    );
  }

  private handleExtraRuntimeEvent(event: OmpRuntimeEvent): boolean {
    if (event.type === "session_info_update") {
      this.updateSessionTitle(event.sessionId, event.title, event.titleSource);
      return true;
    }
    if (event.type === "desktop_plugin_prompt_request") {
      this.handleDesktopPluginPromptRequest(event.id);
      return true;
    }
    if (event.type === "plan_review") {
      if (this.isDesktopTeamSession()) return true;
      if (this.activeTurnId) this.deferredPlanReview = event.review;
      else this.emitPlanApprovalRequest(event.review, "live");
      return true;
    }
    if (this.queueDeferredSubagentRuntimeEvent(event)) return true;
    if (event.type === "goal_updated") this.handleGoalUpdate(event);
    if (
      handleOmpHostToolRuntimeEvent(event, {
        runtimeSession: this.runtimeSession,
        paseoTools:
          this.teamWorkflowChanging || (this.isDesktopTeamSession() && !this.activeTurnId)
            ? undefined
            : this.activeHostTools,
        logger: this.logger,
      })
    )
      return true;
    if (event.type === "subagent_lifecycle") {
      const payload = (event as Extract<OmpRuntimeEvent, { type: "subagent_lifecycle" }>).payload;
      this.subagentCardTracker.handleLifecycle(payload, (toolCallId) =>
        this.emitNativeTaskCall(toolCallId),
      );
      for (const mapped of this.subagentIndex.handleLifecycle(this.runtimeSession, payload)) {
        this.emit(mapped);
      }
      return true;
    }
    if (event.type === "subagent_progress") {
      const payload = (event as Extract<OmpRuntimeEvent, { type: "subagent_progress" }>).payload;
      this.subagentCardTracker.handleProgress(payload, (toolCallId) =>
        this.emitNativeTaskCall(toolCallId),
      );
      for (const mapped of this.subagentIndex.handleProgress(this.runtimeSession, payload)) {
        this.emit(mapped);
      }
      return true;
    }
    if (event.type === "subagent_event") {
      const payload = (event as Extract<OmpRuntimeEvent, { type: "subagent_event" }>).payload;
      for (const mapped of this.subagentIndex.handleEvent(this.runtimeSession, payload)) {
        this.emit(mapped);
      }
      return true;
    }
    if (event.type === "todo_reminder") {
      const item = mapOmpTodoReminderEvent(event, this.lastTodoItem?.items);
      if (item) {
        this.emitTodoItem(item);
      } else {
        this.logger.debug({ event }, "Dropped malformed OMP todo reminder event");
      }
      return true;
    }
    if (event.type === "available_commands_update") {
      if (this.isDesktopTeamSession() || this.teamWorkflowChanging) return true;
      const commands = mapOmpAvailableCommandsUpdate(event);
      if (commands) {
        this.commandCache = this.createCommandCache(commands);
      } else {
        this.logger.debug({ event }, "Dropped malformed OMP command update event");
      }
      return true;
    }
    return this.handleMappedRuntimeTimelineEvent(event);
  }

  private emitNativeTaskCall(toolCallId: string): boolean {
    const task = this.nativeTaskCalls.get(toolCallId);
    if (!task) return false;
    return this.emitToolCallEvent(
      toolCallId,
      task.toolCall,
      task.status,
      task.result,
      task.error,
      task.turnId,
    );
  }

  private emitTodoItem(item: AgentTimelineItem, turnId?: string): void {
    if (item.type === "todo") {
      const previous = this.lastTodoItem;
      const isDuplicate =
        previous?.items.length === item.items.length &&
        previous.items.every((previousItem, index) => {
          const nextItem = item.items[index];
          return (
            nextItem?.text === previousItem.text &&
            nextItem.completed === previousItem.completed &&
            nextItem.status === previousItem.status &&
            nextItem.phase?.name === previousItem.phase?.name &&
            nextItem.phase?.index === previousItem.phase?.index
          );
        });
      if (isDuplicate) {
        return;
      }
      this.lastTodoItem = item;
    }
    this.emit({ type: "timeline", provider: this.provider, turnId, item });
  }

  private applyCredentialBinding(activeCredential: OmpSessionState["activeCredential"]): void {
    const previousEffectiveValue = findOmpOAuthAccountFeature(this.features)?.effectiveValue;
    this.credentialRevision += 1;
    this.state = { ...this.state, activeCredential };
    this.refreshFeatures();
    if (findOmpOAuthAccountFeature(this.features)?.effectiveValue !== previousEffectiveValue) {
      this.emit({ type: "features_changed", provider: this.provider });
    }
  }

  private handleCredentialChanged(
    event: Extract<OmpRuntimeEvent, { type: "credential_changed" }>,
  ): void {
    const provider =
      this.state.model?.provider ?? parseModelReference(this.config.model ?? null)?.provider;
    if (
      this.closed ||
      this.runtimeUnloading ||
      this.activeInterrupt ||
      event.provider !== provider
    ) {
      return;
    }
    this.nativeCredentialEvidence = true;
    this.credentialRequestEvidence = true;
    this.pendingNativeCredentialEvent = this.credentialMessage === null;
    this.stopAutomaticCredentialResolution();
    this.applyCredentialBinding({ provider: event.provider, credentialId: event.credentialId });
  }

  private handleMessageCredential(
    event: Extract<
      OmpAgentSessionEvent,
      { type: "message_start" | "message_update" | "message_end" }
    >,
  ): void {
    const message = event.message;
    const model = this.state.model ?? parseModelReference(this.config.model ?? null);
    if (
      message.role !== "assistant" ||
      !model?.provider ||
      !this.activeTurnStarted ||
      !this.activeTurnId ||
      this.activeInterrupt ||
      this.runtimeUnloading ||
      message.provider !== model.provider ||
      message.model !== model.id
    )
      return;
    if (event.type === "message_start") {
      if (!this.pendingNativeCredentialEvent) {
        this.startAutomaticCredentialResolution(false);
      }
      this.credentialMessage = message;
      this.pendingNativeCredentialEvent = false;
    } else {
      const current = this.credentialMessage;
      if (!current || !isSameOmpAssistantRequest(current, message)) return;
      this.credentialMessage = message;
    }
    if (typeof message.credentialId === "number") {
      // The SDK stamps each actual auth attempt on its assistant frames, including
      // tool-use continuations. This evidence is newer than startup affinity/pins.
      this.nativeCredentialEvidence = true;
      this.credentialRequestEvidence = true;
      this.stopAutomaticCredentialResolution();
      this.applyCredentialBinding({ provider: model.provider, credentialId: message.credentialId });
    } else if (!this.nativeCredentialEvidence && event.type !== "message_start") {
      // Only a changed legacy affinity can confirm an otherwise unknown request.
      // Re-reading the previous request's sticky account is not fresh evidence.
      this.stopAutomaticCredentialResolution();
      this.refreshAutomaticCredential();
    }
    if (event.type === "message_end") this.credentialMessage = null;
  }

  private readSessionCredential(provider: string, sessionId: string): number | undefined {
    try {
      return this.sessionCredentialReader?.(provider, sessionId);
    } catch (error) {
      this.logger.debug({ err: error }, "OMP session credential lookup failed");
      return undefined;
    }
  }

  private applyRuntimeState(
    state: OmpSessionState,
    credentialRevision: number,
    titleRevision: number,
  ): void {
    const previous = this.state;
    const sameContext =
      state.sessionId === previous.sessionId &&
      state.model?.provider === previous.model?.provider &&
      state.model?.id === previous.model?.id;
    if (!sameContext && credentialRevision === this.credentialRevision) {
      this.stopAutomaticCredentialResolution();
      this.credentialMessage = null;
      this.pendingNativeCredentialEvent = false;
      this.credentialRequestEvidence = false;
      this.nativeCredentialEvidence = false;
      this.unconfirmedCredentialId = undefined;
    }
    let activeCredential = previous.activeCredential;
    if (credentialRevision === this.credentialRevision) {
      if (state.activeCredential !== undefined) {
        // A request (even one still unknown) is newer than a cached binding.
        // Explicit native null still invalidates it; never resurrect an old ID.
        if (!sameContext || !this.credentialRequestEvidence || state.activeCredential === null) {
          this.nativeCredentialEvidence = true;
          activeCredential = state.activeCredential;
        }
      } else if (!this.credentialRequestEvidence && !this.nativeCredentialEvidence) {
        const provider = state.model?.provider;
        const credentialId = provider
          ? this.readSessionCredential(provider, state.sessionId)
          : undefined;
        activeCredential =
          provider && credentialId !== undefined ? { provider, credentialId } : null;
      }
    }
    this.state =
      titleRevision === this.titleRevision
        ? state
        : { ...state, sessionName: previous.sessionName, titleSource: previous.titleSource };
    if (titleRevision === this.titleRevision)
      this.updateSessionTitle(state.sessionId, state.sessionName, state.titleSource);
    this.applyCredentialBinding(activeCredential);
  }

  private isAutomaticCredentialPending(generation = this.automaticCredentialGeneration): boolean {
    const accountFeature = findOmpOAuthAccountFeature(this.features);
    return (
      generation === this.automaticCredentialGeneration &&
      !this.closed &&
      !this.nativeCredentialEvidence &&
      !this.activeInterrupt &&
      this.activeTurnId !== null &&
      Boolean(this.automaticCredentialResolver) &&
      accountFeature?.value === OMP_OAUTH_ACCOUNT_AUTOMATIC_VALUE &&
      !accountFeature.effectiveValue
    );
  }

  private startAutomaticCredentialResolution(resolveUnknown = true): void {
    const previousCredentialId = this.state.activeCredential?.credentialId;
    const hadNativeEvidence = this.nativeCredentialEvidence;
    this.unconfirmedCredentialId = previousCredentialId ?? this.unconfirmedCredentialId;
    const provider =
      this.state.model?.provider ?? parseModelReference(this.config.model ?? null)?.provider;
    if (provider && (previousCredentialId !== undefined || hadNativeEvidence)) {
      this.unconfirmedCredentialId =
        this.readSessionCredential(provider, this.state.sessionId) ?? previousCredentialId;
    }
    this.stopAutomaticCredentialResolution();
    this.credentialMessage = null;
    this.pendingNativeCredentialEvent = false;
    this.nativeCredentialEvidence = false;
    this.credentialRequestEvidence = true;
    this.applyCredentialBinding(null);
    if (resolveUnknown && previousCredentialId === undefined && !hadNativeEvidence) {
      this.requestAutomaticCredentialRefresh();
    }
  }

  private stopAutomaticCredentialResolution(): void {
    this.automaticCredentialGeneration += 1;
    this.automaticCredentialRetryIndex = 0;
    this.automaticCredentialRetryAbort?.abort();
    this.automaticCredentialRetryAbort = null;
  }

  private refreshAutomaticCredential(): void {
    if (!this.isAutomaticCredentialPending()) return;
    this.automaticCredentialRetryAbort?.abort();
    this.automaticCredentialRetryAbort = null;
    this.requestAutomaticCredentialRefresh();
  }

  private requestAutomaticCredentialRefresh(): void {
    if (this.automaticCredentialRefresh || !this.isAutomaticCredentialPending()) return;
    const generation = this.automaticCredentialGeneration;
    const refresh = this.resolveAndApplyAutomaticCredential(generation);
    this.automaticCredentialRefresh = refresh;
    void refresh.finally(() => {
      if (this.automaticCredentialRefresh === refresh) {
        this.automaticCredentialRefresh = null;
      }
      if (this.isAutomaticCredentialPending(generation)) {
        // An unchanged known affinity needs a new request frame, not polling.
        if (this.unconfirmedCredentialId === undefined) {
          this.scheduleAutomaticCredentialRetry(generation);
        }
      } else if (this.isAutomaticCredentialPending()) {
        this.requestAutomaticCredentialRefresh();
      }
    });
  }

  private scheduleAutomaticCredentialRetry(generation: number): void {
    if (this.automaticCredentialRetryAbort || !this.isAutomaticCredentialPending(generation)) {
      return;
    }
    const delayIndex = Math.min(
      this.automaticCredentialRetryIndex,
      OMP_AUTOMATIC_CREDENTIAL_RETRY_DELAYS_MS.length - 1,
    );
    const retryDelayMs = OMP_AUTOMATIC_CREDENTIAL_RETRY_DELAYS_MS[delayIndex] ?? 1_000;
    this.automaticCredentialRetryIndex += 1;
    const controller = new AbortController();
    this.automaticCredentialRetryAbort = controller;
    void this.waitForAutomaticCredentialRetry(retryDelayMs, controller);
  }

  private async waitForAutomaticCredentialRetry(
    retryDelayMs: number,
    controller: AbortController,
  ): Promise<void> {
    try {
      await this.automaticCredentialScheduler.wait(retryDelayMs, controller.signal);
      if (this.automaticCredentialRetryAbort !== controller) return;
      this.automaticCredentialRetryAbort = null;
      this.requestAutomaticCredentialRefresh();
    } catch (error) {
      if (this.automaticCredentialRetryAbort === controller) {
        this.automaticCredentialRetryAbort = null;
      }
      if (!controller.signal.aborted) {
        this.logger.debug({ err: error }, "OMP automatic credential retry wait failed");
      }
    }
  }

  private async resolveAndApplyAutomaticCredential(generation: number): Promise<void> {
    try {
      const revision = this.credentialRevision;
      const sessionId = this.state.sessionId;
      const model = this.state.model;
      const credentialId = await this.automaticCredentialResolver?.({
        ...this.state,
        // This resolver is only for a runtime lacking native identity evidence.
        activeCredential: undefined,
      });
      if (
        !credentialId ||
        credentialId === this.unconfirmedCredentialId ||
        !this.isAutomaticCredentialPending(generation) ||
        revision !== this.credentialRevision ||
        sessionId !== this.state.sessionId ||
        model?.provider !== this.state.model?.provider ||
        model?.id !== this.state.model?.id
      )
        return;
      const modelProvider =
        this.state.model?.provider ?? parseModelReference(this.config.model ?? null)?.provider;
      const account = this.oauthAccounts.find(
        (candidate) =>
          candidate.credentialId === credentialId && candidate.provider === modelProvider,
      );
      if (!account) return;
      this.stopAutomaticCredentialResolution();
      this.applyCredentialBinding({
        provider: account.provider,
        credentialId: account.credentialId,
      });
    } catch (error) {
      this.logger.debug({ err: error }, "OMP automatic credential refresh failed");
    }
  }

  private handlePromptResult(event: OmpPromptResult): void {
    const requestId = optionalString(event.id);
    if (!requestId || typeof event.agentInvoked !== "boolean" || !this.activeTurnId) return;
    if (requestId === this.activePromptRequestId) {
      this.applyPromptResult(this.activeTurnId, event);
    } else if (this.activePromptAwaitingAck && !this.pendingPromptResults.has(requestId)) {
      this.pendingPromptResults.set(requestId, event);
    }
  }

  private applyPromptResult(turnId: string, result: OmpPromptResult): void {
    // Session events own terminalization, including native recovery, once a run starts.
    if (this.activeTurnId !== turnId || this.activeTurnStarted) return;
    this.activePromptAgentInvoked = result.agentInvoked ?? null;
    if (result.status === "error") {
      this.failActivePrompt(turnId, result.error?.message ?? "OMP prompt failed", "error");
    } else if (result.status === "aborted") {
      this.failActivePrompt(turnId, "provider_aborted", "aborted");
    } else if (result.agentInvoked === false) {
      this.scheduleNoTurnPromptCompletion(turnId);
    } else {
      this.cancelNoTurnPromptCompletion();
    }
  }

  private emitBtwEvent(event: AgentBtwEvent): void {
    this.emit({ type: "btw", provider: this.provider, event });
  }

  private handleBtwRuntimeEvent(event: OmpRuntimeEvent): boolean {
    if (event.type === "btw_record") {
      if (!this.capabilities.supportsBtw || this.isDesktopTeamSession()) return true;
      const { record } = event;
      const turnIndex = record.followUps?.length ?? 0;
      const turn = record.followUps?.at(-1) ?? record;
      if (turn.status === "running") {
        this.btwStream = { recordId: record.id, turnIndex, offset: turn.answer.length };
      } else if (this.btwStream?.recordId === record.id) {
        this.btwStream = undefined;
      }
      this.emitBtwEvent({ type: "record", record });
      return true;
    }
    if (event.type === "btw_delta") {
      const stream = this.btwStream;
      if (stream?.recordId === event.recordId) {
        const { recordId, turnIndex, offset } = stream;
        stream.offset += event.delta.length;
        this.emitBtwEvent({ type: "delta", recordId, turnIndex, offset, delta: event.delta });
      }
      return true;
    }
    if (event.type === "notice" && event.source === "btw-history") {
      if (this.capabilities.supportsBtw && !this.isDesktopTeamSession()) {
        this.emitBtwEvent({ type: "notice", message: event.message });
      }
      return true;
    }
    return false;
  }

  private handleRuntimeEvent(event: OmpRuntimeEvent): void {
    if (this.closed) return;
    if (this.handleBtwRuntimeEvent(event)) return;
    if (event.type === "model_changed") {
      if (this.runtimeUnloading) return;
      void this.runModelControl(async () => {
        const revision = this.modelControlRevision;
        if (!(await this.refreshState())) return;
        if (this.closed || this.runtimeUnloading || revision !== this.modelControlRevision) return;
        this.emit({
          type: "model_changed",
          provider: this.provider,
          runtimeInfo: this.getCachedRuntimeInfo(),
        });
      }).catch((error) => {
        this.logger.warn({ err: error }, "OMP model metadata refresh failed");
      });
      return;
    }
    if (event.type === "extension_error") {
      const source = event.extensionPath.replaceAll("\\", "/").split("/").pop() ?? "extension";
      const safeSource = source.replace(/[^a-z\d_.-]/giu, "_");
      const category = event.event.replace(/[^a-z\d_.:-]/giu, "_");
      const message = stripAnsi(event.error)
        .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s<>"']+/giu, "[url]")
        .replace(/\b(?:Bearer|Basic)\s+[^\s,;"']+/giu, "[credential]")
        .replace(
          /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|authorization)\s*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/giu,
          "$1[redacted]",
        )
        .replace(
          /\b(?:sk-[a-z\d_-]+|gh[pousr]_[a-z\d_]+|xox[baprs]-[a-z\d-]+)\b/giu,
          "[credential]",
        )
        .replace(
          /(?:[a-z]:[\\/]|\\\\|(?:^|[\s("'])(?:~\/|\/|\.\.?\/))[^\r\n]*/gimu,
          "[local path]",
        );
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId: this.currentTurnIdForEvent(),
        item: {
          type: "extension_notification",
          level: "error",
          message: `[${safeSource}: ${category}] ${message}`,
        },
      });
      return;
    }
    // Visible plugin originals are observable without any model-turn lifecycle,
    // including before the first agent_start in a resumed process.
    if (event.type === "message_end" && event.message.role === "custom") {
      const turnId =
        event.message.customType === CHATPRO_CUSTOM_TYPE ? undefined : this.currentTurnIdForEvent();
      this.handleCustomMessageEnd(event.message, turnId);
      return;
    }
    if (event.type === "credential_changed") {
      this.handleCredentialChanged(event);
      return;
    }

    if (isExtensionUiRequestEvent(event)) {
      this.handleExtensionUiRequest(event);
      return;
    }
    if (isProcessExitEvent(event)) {
      this.handleProcessExit(event.error);
      return;
    }
    if (event.type === "command_output") {
      this.handleCommandOutput(event.text);
      return;
    }
    if (event.type === "prompt_result") {
      this.handlePromptResult(event);
      return;
    }
    if (this.handleExtraRuntimeEvent(event)) {
      return;
    }
    if (isOmpAgentSessionEvent(event)) {
      if (event.type === "agent_start") {
        this.live = true;
      } else if (!this.live) {
        // A resumed OMP process replays session events for pre-existing
        // conversation on startup; that content is delivered via
        // streamHistory, so replay must not re-enter the live timeline.
        return;
      }
      if (this.suppressAutonomousEventsAfterInterrupt && !this.activeTurnId) {
        return;
      }
      this.handleSessionEvent(event);
      return;
    }
    this.logger.debug({ event }, "Dropped unknown OMP runtime event");
  }

  private handleProcessExit(error: string): void {
    this.composerPrediction = null;
    this.btwRuntimeExited = true;
    if (this.btwStream) {
      this.btwStream = undefined;
      this.emitBtwEvent({
        type: "notice",
        message: `OMP stopped during the side question: ${error}`,
      });
    }
    this.usagePoller.stopTurn();
    this.finishNativeUsage();
    this.stopAutomaticCredentialResolution();
    this.terminalizeActiveWork();
    this.subagentIndex.clear(this.runtimeSession);
    if (!this.activeTurnId) {
      return;
    }
    const turnId = this.activeTurnId;
    this.activeTurnId = null;
    this.activeClientMessageId = null;
    this.activeTurnStarted = false;
    this.activeTurnHasUserMessage = false;
    this.activeTurnTerminalAssistantMessage = null;
    this.clearNoTurnBuffers();
    this.emit({
      type: "turn_failed",
      provider: this.provider,
      turnId,
      error,
    });
  }

  // Session events intentionally share one exhaustive state-transition dispatcher.
  // eslint-disable-next-line complexity
  private handleSessionEvent(event: OmpAgentSessionEvent): void {
    if (
      event.type === "message_start" ||
      event.type === "message_update" ||
      event.type === "message_end"
    ) {
      this.handleMessageCredential(event);
    }
    if (
      (event.type === "agent_start" || event.type === "turn_start") &&
      this.activeTurnId === null
    ) {
      this.initializeAutonomousTurn();
    }
    const turnId = this.currentTurnIdForEvent();
    switch (event.type) {
      case "agent_start":
        this.pendingGoalPrompt = null;
        this.activeTurnGeneration += 1;
        this.activeTurnStarted = true;
        this.credentialMessage = null;
        this.streamedClaudeCompletionKey = null;
        this.clearNoTurnBuffers();
        this.emit({
          type: "thread_started",
          provider: this.provider,
          sessionId: this.state.sessionId,
        });
        return;
      case "turn_start":
        this.pendingGoalPrompt = null;
        this.activeTurnGeneration += 1;
        this.activeTurnStarted = true;
        this.credentialMessage = null;
        this.clearNoTurnBuffers();
        this.emit({
          type: "turn_started",
          provider: this.provider,
          turnId,
        });
        return;
      case "message_start":
        this.handleMessageStart(event);
        if (
          event.message.role === "assistant" &&
          this.nativeUsage.startRequest(event.message, Date.now())
        ) {
          this.publishNativeUsage(turnId);
        }
        return;
      case "message_end":
        if (event.message.role === "user") {
          this.activeTurnHasUserMessage = true;
        }
        this.handleMessageEnd(event, turnId);
        return;
      case "message_update":
        this.handleMessageUpdate(event, turnId);
        if (
          event.message.role === "assistant" &&
          this.nativeUsage.touch(event.message, Date.now())
        ) {
          if (Date.now() - this.nativeUsagePublishedAt >= 1_000) this.publishNativeUsage(turnId);
        }
        return;
      case "tool_execution_start": {
        this.nativeUsage.pause(Date.now(), "tools");
        this.publishNativeUsage(turnId);
        const toolCall = parseToolArgs(event.toolName, event.args, event.intent);
        this.emitWorkingIntent(toolCall.intent, turnId);
        this.activeToolCalls.set(event.toolCallId, toolCall);
        this.activeAskUserDialog = readActiveAskUserDialog(event.toolName, event.args);
        this.emitToolCallEvent(event.toolCallId, toolCall, "running", null, null);
        return;
      }
      case "tool_execution_update": {
        const toolCall = this.activeToolCalls.get(event.toolCallId);
        if (!toolCall) {
          return;
        }

        const partialResult = parseToolResult(event.partialResult);
        this.emitToolCallEvent(event.toolCallId, toolCall, "running", partialResult, null);
        return;
      }
      case "tool_execution_end": {
        this.handleToolExecutionEnd(event, turnId);
        return;
      }
      case "compaction_start":
        this.composerPrediction = null;
        this.nativeUsage.pause(Date.now());
        this.publishNativeUsage(turnId);
        this.emitCompactionTimeline({
          turnId,
          item: {
            type: "compaction",
            status: "loading",
            trigger: event.reason === "manual" ? "manual" : "auto",
          },
        });
        return;
      case "compaction_end":
        this.emitCompactionTimeline({
          turnId,
          item: {
            type: "compaction",
            status: "completed",
            trigger: event.reason === "manual" ? "manual" : "auto",
          },
        });
        return;
      case "agent_end": {
        // OMP publishes non-terminal ends while queued input or asynchronous work (including
        // native subagents) will continue the same run. Clearing the turn here would make the
        // parent look idle and reject steering before that continuation starts.
        if (event.isTerminal === false) {
          return;
        }
        const messages = event.messages ?? [];
        let terminalMessages: OmpAgentMessage[] | null = null;
        if (messages.some((message) => message.role === "assistant")) {
          terminalMessages = messages;
        } else if (this.activeTurnTerminalAssistantMessage) {
          terminalMessages = [this.activeTurnTerminalAssistantMessage];
        } else if (this.goalTurn && this.nativeGoal?.status !== "active") {
          // A native limit or stop can occur before a synthetic turn produces text.
          terminalMessages = [];
        }
        // OMP can end an internal extension-notice cycle before it starts the
        // model turn for the same prompt. Ignore only cycles where neither the
        // terminal payload nor the live stream contained an assistant message.
        if (!terminalMessages) {
          return;
        }
        const terminalAssistant = terminalMessages.findLast(
          (message): message is Extract<OmpAgentMessage, { role: "assistant" }> =>
            message.role === "assistant",
        );
        this.observeClaudeTerminalMessage(terminalAssistant);
        this.streamedClaudeCompletionKey = null;
        this.streamedClaudeCompletionMessage = null;
        const selectedWorkflowMode = normalizeOmpWorkflowSelection(this.features[0]?.value);
        if (
          selectedWorkflowMode === "standard" &&
          !this.goalTurn &&
          !this.isDesktopTeamSession() &&
          !this.activeInterrupt &&
          terminalAssistant?.stopReason === "length" &&
          !terminalAssistant.errorMessage?.trim()
        ) {
          this.continueActiveTurn();
          return;
        }
        // A state request is processed after OMP's RPC loop becomes promptable,
        // so do not advertise Paseo idle until it reports that transition. A later
        // provider start for the same Desktop turn invalidates this completion.
        // SDK recovery has already run by the time it emits a terminal error.
        void this.completeTurnAfterProviderIdle(
          turnId,
          terminalMessages,
          this.activeTurnGeneration,
        );
        return;
      }
      default:
        return;
    }
  }

  private withToolIntentLocale(prompt: string): string {
    return buildOmpToolIntentPrompt(
      prompt,
      this.config.featureValues?.[OMP_WORKFLOW_LOCALE_FEATURE_ID],
    );
  }

  private continueActiveTurn(): void {
    this.activeAssistantMessageId = null;
    this.activeTurnTerminalAssistantMessage = null;
    const configuredLocale = this.config.featureValues?.[OMP_WORKFLOW_LOCALE_FEATURE_ID];
    const locale: OmpWorkflowLocale =
      typeof configuredLocale === "string" &&
      Object.prototype.hasOwnProperty.call(OMP_CONTINUATION_BY_LOCALE, configuredLocale)
        ? (configuredLocale as OmpWorkflowLocale)
        : "en";
    this.runtimeSession.followUp(this.withToolIntentLocale(OMP_CONTINUATION_BY_LOCALE[locale]));
  }

  private handleToolExecutionEnd(
    event: Extract<OmpAgentSessionEvent, { type: "tool_execution_end" }>,
    turnId: string | undefined,
  ): void {
    const toolCall =
      this.activeToolCalls.get(event.toolCallId) ?? parseToolArgs(event.toolName, null);
    this.activeToolCalls.delete(event.toolCallId);

    if (event.toolName === "ask_user" || event.toolName === "ask") {
      this.activeAskUserDialog = null;
      this.pendingAskUserFollowUpResponse = null;
    }

    const result = parseToolResult(event.result);
    const error = event.isError ? event.result : null;
    const status = event.isError ? "failed" : "completed";
    this.emitToolCallEvent(event.toolCallId, toolCall, status, result, error);
    if (event.toolName === "task") {
      this.subagentCardTracker.flush(event.toolCallId);
    }
    if (event.toolName === "todo") {
      const item = mapOmpTodoToolResult(result);
      if (item) {
        this.emitTodoItem(item, turnId);
      } else {
        this.logger.debug({ event }, "Dropped malformed OMP todo tool result");
      }
    }
  }

  private emitCompactionTimeline(input: {
    turnId: string | undefined;
    item: Extract<AgentStreamEvent, { type: "timeline" }>["item"];
  }): void {
    const emitOutOfBand = this.outOfBandCompactionEmit;
    if (emitOutOfBand && input.item.type === "compaction") {
      if (input.item.status === "loading") {
        if (this.outOfBandCompactionStarted) {
          return;
        }
        this.outOfBandCompactionStarted = true;
      }
      if (input.item.status === "completed") {
        this.outOfBandCompactionCompleted = true;
      }
    }
    const event: AgentStreamEvent = {
      type: "timeline",
      provider: this.provider,
      ...(emitOutOfBand ? {} : { turnId: input.turnId }),
      item: input.item,
    };
    if (emitOutOfBand) {
      emitOutOfBand(event);
      if (input.item.type === "compaction" && input.item.status === "completed") {
        this.outOfBandCompactionEmit = null;
        this.outOfBandCompactionStarted = false;
        this.outOfBandCompactionCompleted = false;
      }
      return;
    }
    this.emit(event);
  }

  private emitNativeTaskToolCallUpdates(
    message: Extract<OmpAgentMessage, { role: "assistant" }>,
    isToolCallEnd: boolean,
    turnId: string | undefined,
  ): void {
    for (const block of message.content) {
      if (block.type !== "toolCall" || block.name !== "task") continue;
      const task = this.nativeTaskCalls.get(block.id);
      if (task && !isToolCallEnd) continue;
      if (task && task.status !== "running") continue;
      this.emitToolCallEvent(
        block.id,
        parseToolArgs(block.name, block.arguments, block.intent),
        "running",
        null,
        null,
        turnId,
      );
    }
  }

  private handleMessageUpdate(
    event: Extract<OmpAgentSessionEvent, { type: "message_update" }>,
    turnId: string | undefined,
  ): void {
    if (event.message.role !== "assistant") {
      return;
    }
    if (
      event.assistantMessageEvent.type === "toolcall_start" ||
      event.assistantMessageEvent.type === "toolcall_delta" ||
      event.assistantMessageEvent.type === "toolcall_end"
    ) {
      this.emitMessageWorkingIntent(
        event.message,
        turnId,
        event.assistantMessageEvent.type === "toolcall_end"
          ? event.assistantMessageEvent.toolCall
          : undefined,
      );
      this.emitNativeTaskToolCallUpdates(
        event.message,
        event.assistantMessageEvent.type === "toolcall_end",
        turnId,
      );
      return;
    }
    if (event.assistantMessageEvent.type === "text_delta") {
      // Omp-compatible runtimes may emit updates without a preceding message_start.
      this.activeAssistantMessageId ??= event.message.responseId || randomUUID();
      const delta = event.assistantMessageEvent.delta ?? "";
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: delta,
          messageId: this.activeAssistantMessageId,
        },
      });
      return;
    }
    if (event.assistantMessageEvent.type === "thinking_delta") {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "reasoning",
          text: event.assistantMessageEvent.delta ?? "",
        },
      });
    }
  }

  private handleMessageStart(
    event: Extract<OmpAgentSessionEvent, { type: "message_start" }>,
  ): void {
    if (event.message.role === "assistant") {
      this.activeAssistantMessageId = event.message.responseId || null;
    }
  }

  private claudeCompletionKey(message: OmpAgentMessage): string | null {
    if (!message.responseId && typeof message.timestamp !== "number") return null;
    return createHash("sha256")
      .update(
        JSON.stringify([
          message.provider,
          message.model,
          message.responseId,
          message.timestamp,
          message.stopReason,
          message.errorStatus,
          message.errorMessage,
        ]),
      )
      .digest("hex");
  }
  private observeClaudeMessage(message: OmpAgentMessage): void {
    if (!this.observeClaudeCompletion || message.provider !== "anthropic") return;
    this.observeClaudeCompletion(message, this.state);
    this.streamedClaudeCompletionKey = this.claudeCompletionKey(message);
    this.streamedClaudeCompletionMessage = message;
  }

  private observeClaudeTerminalMessage(message: OmpAgentMessage | undefined): void {
    if (!message || message === this.streamedClaudeCompletionMessage) return;
    const key = this.claudeCompletionKey(message);
    if (key !== null && key === this.streamedClaudeCompletionKey) return;
    this.observeClaudeMessage(message);
  }

  private handleMessageEnd(
    event: Extract<OmpAgentSessionEvent, { type: "message_end" }>,
    turnId: string | undefined,
    withdrawnFromQueue?: boolean,
  ): void {
    if (event.message.role === "assistant") {
      this.handleAssistantMessageEnd(event.message, turnId);
      return;
    }

    if (
      (event.message.role === "user" ||
        event.message.role === "developer" ||
        event.message.role === "toolResult") &&
      this.nativeUsage.observeInput(event.message, Date.now())
    ) {
      this.publishNativeUsage(turnId);
    }
    if (event.message.role === "user") {
      this.handleUserMessageEnd(event.message, turnId, withdrawnFromQueue);
    }
  }

  private handleAssistantMessageEnd(
    message: Extract<OmpAgentMessage, { role: "assistant" }>,
    turnId: string | undefined,
  ): void {
    if (this.lastWorkingIntent?.turnId !== turnId) {
      this.emitMessageWorkingIntent(message, turnId);
    }
    if (this.nativeUsage.recordAssistant(message, Date.now())) {
      this.publishNativeUsage(
        turnId,
        message.responseId || this.activeAssistantMessageId || undefined,
        true,
      );
    }
    this.observeClaudeMessage(message);
    this.activeAssistantMessageId = null;
    if (turnId) {
      this.activeTurnTerminalAssistantMessage = message;
      const usage = message.usage;
      if (
        message.provider === "cursor" &&
        usage &&
        ((usage.input ?? 0) > 0 || (usage.cacheRead ?? 0) > 0 || (usage.cacheWrite ?? 0) > 0)
      ) {
        // Cursor reports its prompt/cache counts at response end, even if the Desktop turn continues.
        this.usagePoller.refreshActiveTurn();
      }
    }
  }

  private handleMappedRuntimeTimelineEvent(event: OmpRuntimeEvent): boolean {
    const mappedEvent = mapOmpRuntimeEventToTimelineItem(event);
    if (!mappedEvent.handled) {
      return false;
    }
    const retryItem = mappedEvent.item;
    if (
      retryItem?.type === "tool_call" &&
      retryItem.metadata?.synthetic === true &&
      (retryItem.metadata.source === "omp_auto_retry_start" ||
        retryItem.metadata.source === "omp_auto_retry_end")
    ) {
      // Native retries emit one end for the sequence, not one end per attempt.
      for (const [callId, item] of this.activeRuntimeToolCalls) {
        if (
          callId === retryItem.callId ||
          item.metadata?.synthetic !== true ||
          item.metadata?.source !== "omp_auto_retry_start"
        ) {
          continue;
        }
        this.activeRuntimeToolCalls.delete(callId);
        this.emit({
          type: "timeline",
          provider: this.provider,
          item: {
            ...item,
            status: "failed",
            error:
              retryItem.metadata.source === "omp_auto_retry_start"
                ? `Superseded by OMP retry attempt ${retryItem.metadata.attempt}`
                : `OMP retry sequence ended at attempt ${retryItem.metadata.attempt}`,
          },
        });
      }
    }
    if (mappedEvent.item) {
      if (mappedEvent.item.type === "compaction") {
        this.emitCompactionTimeline({
          turnId: this.currentTurnIdForEvent(),
          item: mappedEvent.item,
        });
        return true;
      }
      if (mappedEvent.item.type === "tool_call") {
        if (mappedEvent.item.status === "running") {
          this.activeRuntimeToolCalls.set(mappedEvent.item.callId, mappedEvent.item);
        } else {
          this.activeRuntimeToolCalls.delete(mappedEvent.item.callId);
        }
      }
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: mappedEvent.item,
      });
    } else if (mappedEvent.logReason) {
      this.logger.debug(
        { event, reason: mappedEvent.logReason },
        "Dropped unsupported OMP runtime event",
      );
    }
    return true;
  }

  private isLegacyLiveUserMessageReplay(
    originalText: string,
    turnId: string | undefined,
    matchesSubmittedPrompt: boolean,
  ): boolean {
    const last = this.lastEmittedLiveUserMessage;
    if (!last) return false;
    return (
      getOmpWorkflowDisplayText(last.nativeText) === originalText &&
      (!turnId || !matchesSubmittedPrompt)
    );
  }

  private resolveLiveUserMessageIdentity(
    message: Extract<OmpAgentMessage, { role: "user" }>,
    originalText: string,
    turnId: string | undefined,
  ): OmpLiveUserMessageIdentity | null {
    const nativeClientMessageId = message.clientMessageId;
    const matchingSteers = this.pendingSteeredUserMessages.filter((submitted) =>
      nativeClientMessageId
        ? submitted.clientMessageId === nativeClientMessageId
        : getOmpWorkflowDisplayText(submitted.text) === originalText,
    );
    const submittedSteer = matchingSteers.length === 1 ? matchingSteers[0] : undefined;
    const matchesSubmittedPrompt = nativeClientMessageId
      ? nativeClientMessageId === this.lastSubmittedPromptClientMessageId
      : this.lastSubmittedPromptText !== null &&
        getOmpWorkflowDisplayText(this.lastSubmittedPromptText) === originalText;
    let clientMessageId =
      nativeClientMessageId ??
      submittedSteer?.clientMessageId ??
      (matchingSteers.length === 0 && matchesSubmittedPrompt
        ? this.lastSubmittedPromptClientMessageId
        : null);
    let previous = clientMessageId
      ? this.emittedClientUserMessages.get(clientMessageId)
      : undefined;
    // Legacy image frames can replay after settlement with a different native
    // ID. A replay with no structured identity may enrich only a no-ID row.
    if (
      !nativeClientMessageId &&
      !submittedSteer &&
      matchingSteers.length === 0 &&
      this.isLegacyLiveUserMessageReplay(originalText, turnId, matchesSubmittedPrompt)
    ) {
      const last = this.lastEmittedLiveUserMessage!;
      if (last.item.messageId) return null;
      previous = last;
      clientMessageId = last.item.clientMessageId ?? null;
    }
    return { clientMessageId, previous, submittedSteer, matchesSubmittedPrompt };
  }

  private acceptUserMessageSubmission(
    identity: OmpLiveUserMessageIdentity,
    turnId: string | undefined,
    nativeClientMessageId: string | undefined,
    withdrawnFromQueue: boolean | undefined,
  ): OmpSubmittedUserMessage | undefined {
    const { clientMessageId, submittedSteer } = identity;
    const submitted = clientMessageId ? this.submittedUserMessages.get(clientMessageId) : undefined;
    if (submitted) {
      if (withdrawnFromQueue) submitted.nativeState = "withdrawn";
      else if (submitted.nativeState !== "withdrawn") {
        submitted.nativeState =
          nativeClientMessageId || submitted.nativeState === "accepted_identified"
            ? "accepted_identified"
            : "accepted_legacy";
      }
    }
    if (submittedSteer) {
      const index = this.pendingSteeredUserMessages.indexOf(submittedSteer);
      if (index >= 0) this.pendingSteeredUserMessages.splice(index, 1);
      // Journal ID lookup and timeline deduplication can finish out of order.
      // Only the first live, identified consumption can answer a question.
      if (
        nativeClientMessageId &&
        !identity.previous &&
        submitted?.nativeState === "accepted_identified" &&
        submittedSteer.turnId === turnId &&
        this.activeTurnId === turnId
      ) {
        submittedSteer.onConsumed?.();
      }
    }
    return submitted;
  }

  private resolveLiveUserMessageImages(
    identity: OmpLiveUserMessageIdentity,
    submitted: OmpSubmittedUserMessage | undefined,
  ) {
    return (
      identity.previous?.item.images ??
      getUserMessageImages(submitted?.images ?? identity.submittedSteer?.images ?? [])
    );
  }

  private handleUserMessageEnd(
    message: Extract<OmpAgentMessage, { role: "user" }>,
    turnId: string | undefined,
    withdrawnFromQueue?: boolean,
  ): void {
    const text = getUserMessageText(message.content);
    const nativeImages = getUserMessageImages(message.content);
    if (!text && !nativeImages) return;
    const originalText = getOmpWorkflowDisplayText(text);
    const identity = this.resolveLiveUserMessageIdentity(message, originalText, turnId);
    if (!identity) return;
    const { clientMessageId, previous, submittedSteer, matchesSubmittedPrompt } = identity;
    const nativeMessage = message as OmpAgentMessage & { id?: unknown; entryId?: unknown };
    const messageId = readNativeMessageId(nativeMessage);
    const submitted = this.acceptUserMessageSubmission(
      identity,
      turnId,
      message.clientMessageId,
      withdrawnFromQueue,
    );
    const displayText =
      previous?.item.text ??
      submitted?.displayText ??
      submittedSteer?.displayText ??
      (matchesSubmittedPrompt ? this.lastSubmittedPromptDisplayText : null) ??
      originalText;
    const images = this.resolveLiveUserMessageImages(identity, submitted) ?? nativeImages;
    const emitUserMessage = (resolvedMessageId?: string): void => {
      const existing = clientMessageId
        ? this.emittedClientUserMessages.get(clientMessageId)
        : previous;
      // A late failed lookup must not downgrade a newer ID-bearing frame.
      if (existing?.item.messageId) return;
      if (resolvedMessageId && this.emittedUserMessageIds.has(resolvedMessageId)) return;
      if (existing && !resolvedMessageId) return;
      if (resolvedMessageId) this.emittedUserMessageIds.add(resolvedMessageId);
      const item: Extract<AgentTimelineItem, { type: "user_message" }> = {
        type: "user_message",
        text: displayText,
        ...(images ? { images } : {}),
        ...(resolvedMessageId
          ? {
              messageId: resolvedMessageId,
              ...(existing ? { rewindStatus: "ready" as const } : {}),
            }
          : { rewindStatus: "unavailable" as const }),
        ...(clientMessageId ? { clientMessageId } : {}),
      };
      const emitted = { item, nativeText: text, turnId: existing?.turnId ?? turnId };
      if (clientMessageId) this.emittedClientUserMessages.set(clientMessageId, emitted);
      this.lastEmittedLiveUserMessage = emitted;
      this.emit({ type: "timeline", provider: this.provider, turnId: emitted.turnId, item });
    };
    if (withdrawnFromQueue || submitted?.nativeState === "withdrawn") {
      emitUserMessage();
      return;
    }
    if (messageId) {
      emitUserMessage(messageId);
      return;
    }
    const lookup = clientMessageId
      ? this.resolveUserMessageId({ clientMessageId, text })
      : this.runtimeSession.getBranchMessages().then((messages) => {
          const matching = messages.filter(
            (entry) => getOmpWorkflowDisplayText(entry.text) === originalText,
          );
          return matching.length === 1 && !matching[0]!.clientMessageId
            ? matching[0]!.entryId
            : null;
        });
    void lookup
      .then((resolvedMessageId) => {
        if (!resolvedMessageId) {
          this.logger.warn(
            { clientMessageId, turnId, sessionFile: this.state.sessionFile },
            "OMP accepted user message has no unambiguous native entry ID",
          );
        }
        return emitUserMessage(resolvedMessageId ?? undefined);
      })
      .catch((error: unknown) => {
        this.logger.warn(
          { err: error, clientMessageId, turnId, sessionFile: this.state.sessionFile },
          "OMP native user message ID lookup failed; rewind is unavailable until explicit synchronization",
        );
        emitUserMessage();
      });
  }

  private handleCustomMessageEnd(
    message: Extract<OmpAgentMessage, { role: "custom" }>,
    turnId: string | undefined,
  ): void {
    if (message.customType === CHATPRO_CUSTOM_TYPE) {
      if (!shouldDisplayOmpCustomMessage(message)) return;
      const text = getUserMessageText(message.content);
      if (!text) return;
      const delivery = this.chatProDeliveries.accept(message.details, this.state.sessionId, text);
      if (!delivery) return;
      this.emit({
        type: "timeline",
        provider: this.provider,
        ...delivery,
        item: mapOmpCustomAssistantMessage(message, text),
      });
      // RPC prompt_result owns command completion; a background delivery never completes a turn.
      return;
    }
    if (shouldDisplayOmpCustomMessage(message)) {
      const text = getUserMessageText(message.content);
      if (text) {
        const item =
          mapOmpAdvisorMessageToToolCall(message, text) ??
          mapOmpSystemNoticeToToolCall(text) ??
          mapOmpIrcMessageToToolCall(text);
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: item ?? mapOmpCustomAssistantMessage(message, text),
        });
      }
    }
  }

  private emitMessageWorkingIntent(
    message: Extract<OmpAgentMessage, { role: "assistant" }>,
    turnId: string | undefined,
    fallbackToolCall?: { id: string; name: string; arguments: unknown; intent?: string },
  ): void {
    const fallbackIntent = fallbackToolCall
      ? parseToolArgs(fallbackToolCall.name, fallbackToolCall.arguments, fallbackToolCall.intent)
          .intent
      : undefined;
    if (
      fallbackIntent &&
      !message.content.some(
        (block) => block.type === "toolCall" && block.id === fallbackToolCall?.id,
      )
    ) {
      this.emitWorkingIntent(fallbackIntent, turnId);
      return;
    }
    for (let index = message.content.length - 1; index >= 0; index -= 1) {
      const block = message.content[index];
      if (block?.type !== "toolCall") continue;
      const args = block.arguments;
      const intent =
        (block.id === fallbackToolCall?.id ? fallbackIntent : undefined) ??
        normalizeOmpToolIntent(block.intent) ??
        normalizeOmpToolIntent(
          args !== null && typeof args === "object" && "i" in args ? args.i : undefined,
        );
      if (!intent) continue;
      this.emitWorkingIntent(intent, turnId);
      return;
    }
  }

  private emitWorkingIntent(intent: string | undefined, turnId: string | undefined): void {
    if (
      !intent ||
      !turnId ||
      turnId !== this.activeTurnId ||
      this.closed ||
      this.activeInterrupt ||
      this.suppressAutonomousEventsAfterInterrupt
    )
      return;
    if (this.lastWorkingIntent?.turnId === turnId && this.lastWorkingIntent.intent === intent)
      return;
    this.lastWorkingIntent = { turnId, intent };
    this.emit({ type: "working_intent", provider: this.provider, turnId, intent });
  }

  private emitToolCallEvent(
    toolCallId: string,
    toolCall: OmpTrackedToolCall,
    status: "running" | "completed" | "failed" | "canceled",
    result: OmpToolResult,
    error: unknown,
    originatingTurnId?: string,
  ): boolean {
    if (
      toolCall.toolName === "bash" &&
      result &&
      typeof result !== "string" &&
      result.details?.cancelled === true
    ) {
      status = "canceled";
    }
    const task = this.nativeTaskCalls.get(toolCallId);
    const turnId = task ? task.turnId : (originatingTurnId ?? this.currentTurnIdForEvent());
    if (toolCall.toolName === "task") {
      this.nativeTaskCalls.set(toolCallId, {
        toolCall,
        status,
        result,
        error,
        turnId,
        lastEmission: task?.lastEmission,
      });
    }
    const detail = this.mapToolDetail(toolCallId, toolCall, result, status);
    if (!detail) {
      return false;
    }
    const presentedFiles = mapOmpPresentedFiles(toolCall, result, status);
    const baseItem = {
      type: "tool_call" as const,
      callId: toolCallId,
      name: resolveToolCallName(toolCall, result),
      detail,
      metadata: {
        ...(toolCall.intent ? { intent: toolCall.intent } : {}),
        ...(presentedFiles.length
          ? { presentedFiles, presentedFilesSource: "omp-present-image" }
          : {}),
        ...mapOmpGeneratedImages(toolCall, result, status),
      },
    };
    const item =
      status === "failed" ? { ...baseItem, status, error } : { ...baseItem, status, error: null };
    const taskState = this.nativeTaskCalls.get(toolCallId);
    if (taskState) {
      const signature = createHash("sha256").update(JSON.stringify(item)).digest("hex");
      if (signature === taskState.lastEmission) return true;
      taskState.lastEmission = signature;
    }
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId,
      item,
    });
    return true;
  }

  private mapToolDetail(
    toolCallId: string,
    toolCall: OmpTrackedToolCall,
    result: OmpToolResult,
    toolCallStatus?: "running" | "completed" | "failed" | "canceled",
  ): ToolCallDetail | null {
    return mapOmpToolDetail(toolCall, result, {
      toolCallId,
      imageOutputDir: this.blobDir,
      toolCallStatus,
      mapSubagentDetail: (detail) =>
        this.subagentCardTracker.detailFor(toolCallId, detail) ?? detail,
    });
  }

  private armComposerPrediction(
    turnId: string | undefined,
    assistant: Extract<OmpAgentMessage, { role: "assistant" }> | undefined,
    planReview: OmpPlanReview | undefined,
  ): { composerPrediction: true } | undefined {
    if (
      !turnId ||
      !this.runtimeSession.predictNextMessage ||
      this.config.sandbox ||
      this.hasActiveGoal ||
      this.desktopTeam?.worker ||
      planReview ||
      assistant?.stopReason === "error" ||
      !assistant?.content.some((part) => part.type === "text" && part.text.trim())
    ) {
      return undefined;
    }
    this.composerPrediction = {
      turnId,
      generation: this.activeTurnGeneration,
      modelRevision: this.modelControlRevision,
    };
    return { composerPrediction: true };
  }

  private completeTurn(
    turnId: string | undefined,
    messages: OmpAgentMessage[],
    generation?: number,
  ): void {
    if (!this.ownsActiveTurn(turnId, generation)) return;
    if (this.activeInterrupt?.turnId === turnId) return;
    this.composerPrediction = null;
    for (const message of messages) {
      if (message.role === "assistant") this.nativeUsage.recordAssistant(message, Date.now());
    }
    this.finishNativeUsage(turnId);
    const nativeTurnUsage = turnId
      ? this.nativeUsage.getUsage(turnId, Date.now(), false)
      : undefined;
    const latestAssistant = messages.findLast(
      (message): message is Extract<OmpAgentMessage, { role: "assistant" }> =>
        message.role === "assistant",
    );
    this.terminalizeActiveRuntimeToolCalls();
    this.stopAutomaticCredentialResolution();
    this.activeTurnId = null;
    this.activeClientMessageId = null;
    this.activeAssistantMessageId = null;
    this.activeTurnTerminalAssistantMessage = null;
    const planReview = this.deferredPlanReview;
    this.deferredPlanReview = undefined;
    this.activeTurnStarted = false;
    this.activeTurnHasUserMessage = false;
    this.clearNoTurnBuffers();
    if (latestAssistant?.stopReason === "aborted") {
      this.usagePoller.stopTurn();
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        turnId,
        reason: "provider_aborted",
      });
      return;
    }
    const errorMessage = latestOmpErrorMessage(messages);
    if (typeof errorMessage === "string" && errorMessage.length > 0) {
      this.usagePoller.stopTurn();
      this.emit({
        type: "turn_failed",
        provider: this.provider,
        turnId,
        error: errorMessage,
      });
      return;
    }
    if (planReview) this.emitPlanApprovalRequest(planReview, "live", turnId);
    const finalUsage = this.usagePoller.completeTurn();
    this.emit({
      type: "turn_completed",
      provider: this.provider,
      turnId,
      ...(nativeTurnUsage ? { usage: nativeTurnUsage } : {}),
      ...this.armComposerPrediction(turnId, latestAssistant, planReview),
    });
    void this.refreshAfterTurn(finalUsage);
  }

  private async completeTurnAfterProviderIdle(
    turnId: string | undefined,
    messages: OmpAgentMessage[],
    generation = this.activeTurnGeneration,
  ): Promise<void> {
    while (this.ownsActiveTurn(turnId, generation) && this.activeTurnStarted) {
      try {
        const credentialRevision = this.credentialRevision;
        const modelRevision = this.modelControlRevision;
        const titleRevision = this.titleRevision;
        const state = await this.runtimeSession.getState();
        if (!this.ownsActiveTurn(turnId, generation) || !this.activeTurnStarted) {
          return;
        }
        if (modelRevision !== this.modelControlRevision) continue;
        this.applyRuntimeState(state, credentialRevision, titleRevision);
        const continuingGoal = state.goal?.goal?.status === "active" && state.isSettled === false;
        if (!state.isStreaming && !state.isCompacting && !continuingGoal) {
          this.completeTurn(turnId, messages, generation);
          return;
        }
      } catch (error) {
        if (!this.ownsActiveTurn(turnId, generation) || !this.activeTurnStarted) {
          return;
        }
        this.logger.debug({ err: error }, "OMP state unavailable while waiting for provider idle");
      }
      await this.providerIdleScheduler.waitForRetry();
    }
  }

  private async refreshState(): Promise<boolean> {
    if (this.closed || this.runtimeUnloading) return false;
    const previousEffectiveValue = findOmpOAuthAccountFeature(this.features)?.effectiveValue;
    const previousFastMode = this.features.find(
      (feature) => feature.id === OMP_FAST_MODE_FEATURE_ID,
    );
    const revision = this.modelControlRevision;
    const credentialRevision = this.credentialRevision;
    const titleRevision = this.titleRevision;
    const state = await this.runtimeSession.getState();
    if (this.closed || this.runtimeUnloading || revision !== this.modelControlRevision)
      return false;
    this.applyRuntimeState(state, credentialRevision, titleRevision);
    if (state.approvalMode) {
      this.currentModeId = mapOmpApprovalMode(state.approvalMode);
      this.config.modeId = this.currentModeId;
    }
    this.refreshFeatures();
    const fastMode = this.features.find((feature) => feature.id === OMP_FAST_MODE_FEATURE_ID);
    const effectiveValue = findOmpOAuthAccountFeature(this.features)?.effectiveValue;
    if (effectiveValue) {
      this.stopAutomaticCredentialResolution();
    }
    if (effectiveValue !== previousEffectiveValue || !equal(fastMode, previousFastMode)) {
      this.emit({ type: "features_changed", provider: this.provider });
    }
    return true;
  }

  private async refreshAfterTurn(finalUsage: Promise<void>): Promise<void> {
    await Promise.all([this.refreshState().catch(() => undefined), finalUsage]);
  }
}

export class OmpAgentClient implements AgentClient {
  readonly provider: AgentProvider = OMP_PROVIDER;
  readonly capabilities: AgentCapabilityFlags;

  private readonly logger: Logger;
  private readonly runtimeSettings?: ProviderRuntimeSettings;
  private readonly providerParams: OmpRuntimeProviderParams;
  private readonly desktopConfigDir?: string;
  private readonly modelRoleParams: OmpModelRoleParams;
  private readonly subagentCardScheduler?: OmpSubagentCardScheduler;
  private readonly providerIdleScheduler?: OmpProviderIdleScheduler;
  private readonly noTurnScheduler?: OmpNoTurnScheduler;
  private readonly usagePollScheduler?: OmpUsagePollScheduler;
  private readonly automaticCredentialScheduler?: OmpAutomaticCredentialScheduler;
  private readonly proxyFetch: typeof fetch;
  private readonly quotaManagedFetch: ManagedProxyFetch;
  private readonly quotaFetchForProvider: (provider: string, accountKey?: string) => typeof fetch;
  private readonly quotaNow: () => number;
  private readonly codexQuotaJitterMs: () => number;
  private readonly codexQuotaMaxConcurrency: number;
  private readonly runtime: OmpRuntime;
  private readonly localModelBridge?: LocalModelBridge;
  private readonly claudeQuotaState: ClaudeQuotaState;
  private readonly codexQuotaState = new CodexQuotaState();
  private readonly oauthAccountsOverride?: readonly StoredOmpOAuthAccount[];
  private readonly sessionCredentialReader?: (
    providerId: string,
    sessionId: string,
  ) => number | undefined;
  private readonly loginFlows = new Map<string, OmpProviderLoginFlow>();
  private importingCodexAccount = false;
  private defaultProxyPolicy: ProxyPolicy;
  private defaultProxyPolicyApplied = true;
  private readonly proxySessions = new Set<OmpAgentSession>();
  private commandProbeQueue = Promise.resolve();
  private readonly commandProbeControllers = new Set<AbortController>();
  private commandProbesStopped = false;
  private readonly commandProbeRetirements = new Map<OmpRuntimeRetirement, string>();

  constructor(options: OmpAgentClientOptions) {
    const { runtimeProviderParams, modelRoleParams } = resolveOmpProviderParams(
      options.providerParams,
    );
    const configuredRuntimeSettings =
      resolveOmpBackend(options.runtimeSettings) === "sdk"
        ? {
            ...options.runtimeSettings,
            ompBackend: "sdk" as const,
            ...(process.env.PASEO_DESKTOP_MANAGED === "1" ? { command: undefined } : {}),
          }
        : mergeOmpRuntimeSettings(
            { command: { mode: "replace", argv: [DEFAULT_OMP_BINARY] } },
            options.runtimeSettings,
          );
    const runtimeSettings = configuredRuntimeSettings;
    this.logger = options.logger;
    this.runtimeSettings = runtimeSettings;
    this.defaultProxyPolicy = OmpProxyPolicySchema.parse(
      runtimeSettings?.proxyPolicy ?? DIRECT_PROXY_POLICY,
    );
    this.providerParams = runtimeProviderParams;
    this.desktopConfigDir = options.desktopConfigDir;
    this.modelRoleParams = modelRoleParams;
    this.subagentCardScheduler = options.subagentCardScheduler;
    this.providerIdleScheduler = options.providerIdleScheduler;
    this.noTurnScheduler = options.noTurnScheduler;
    this.usagePollScheduler = options.usagePollScheduler;
    this.automaticCredentialScheduler = options.automaticCredentialScheduler;
    this.proxyFetch = createProxyFetch({ getProxyPolicy: () => this.defaultProxyPolicy });
    this.quotaManagedFetch = createManagedProxyFetch({
      getProxyPolicy: () => this.defaultProxyPolicy,
    });
    const quotaFetch = options.quotaFetch;
    this.quotaFetchForProvider = quotaFetch ? () => quotaFetch : this.quotaManagedFetch.forRoute;
    this.quotaNow = options.quotaNow ?? Date.now;
    this.codexQuotaJitterMs =
      options.codexQuotaJitterMs ??
      (options.quotaFetch ? () => 0 : () => 400 + Math.floor(Math.random() * 801));
    this.codexQuotaMaxConcurrency = Math.max(1, options.codexQuotaMaxConcurrency ?? 2);
    this.claudeQuotaState = new ClaudeQuotaState(this.quotaNow);
    this.localModelBridge = options.localModelBridge;
    this.runtime =
      options.runtime ??
      createRuntime(
        options.logger,
        runtimeSettings,
        runtimeProviderParams.disabledBuiltInTools,
        options.localModelBridge,
      );
    const runtime = this.runtime;
    this.capabilities = {
      ...OMP_AGENT_CAPABILITIES,
      get supportsBtw() {
        return runtime.supportsBtw;
      },
      supportsDesktopTeamWorkflow: runtime.supportsDesktopTeamWorkflow === true,
      supportsDesktopTeamAccountSelection: runtime.supportsDesktopTeamAccountSelection === true,
    };
    if (!(this.runtime instanceof OmpSdkRuntime)) {
      ensureManagedOmpOnPath();
    }
    this.sessionCredentialReader = options.sessionCredentialReader;
    this.oauthAccountsOverride = options.oauthAccounts;
  }

  /** Read the selected SDK's pure journal without creating or waking a runtime session. */
  readHistoryPage(
    input: Omit<OmpHistoryPageInput, "runtimeSettings" | "runtimeSession">,
  ): Promise<AgentTimelineFetchResult> {
    return readOmpHistoryPage({ ...input, runtimeSettings: this.runtimeSettings });
  }

  streamPersistedSubagentHistory(
    input: Omit<OmpHistoryInput, "runtimeSettings" | "runtimeSession">,
  ): AsyncGenerator<AgentStreamEvent> {
    return streamOmpSubagentHistory({ ...input, runtimeSettings: this.runtimeSettings });
  }

  async setDefaultProxyPolicy(policy: ProxyPolicy): Promise<void> {
    const next = OmpProxyPolicySchema.parse(policy);
    if (this.defaultProxyPolicyApplied && equal(this.defaultProxyPolicy, next)) return;
    this.defaultProxyPolicy = next;
    this.defaultProxyPolicyApplied = false;
    this.quotaManagedFetch.evict();
    await Promise.all([
      ...Array.from(this.proxySessions, (session) =>
        session.applyDefaultProxyPolicy(this.defaultProxyPolicy),
      ),
      ...Array.from(this.loginFlows.values(), (flow) =>
        flow.runtimeSession.setProxyPolicy(this.defaultProxyPolicy),
      ),
    ]);
    this.defaultProxyPolicyApplied = true;
  }

  private async configureNativePaseoTools(
    runtimeSession: OmpRuntimeSession,
    catalog: PaseoToolCatalog | undefined,
  ): Promise<void> {
    if (!catalog) {
      return;
    }
    const { setOmpHostTools } = await loadOmpHostToolsModule();
    await setOmpHostTools(runtimeSession, catalog);
  }

  private resolveDesktopTeamContext(
    config: AgentSessionConfig,
    team: AgentLaunchContext["desktopTeam"],
    history = false,
  ): AgentLaunchContext["desktopTeam"] {
    if (history) return team;
    const worker = team?.worker !== undefined;
    const workflow = config.featureValues?.[OMP_WORKFLOW_FEATURE_ID];
    const selection = workflow === undefined ? "standard" : parseOmpWorkflowSelection(workflow);
    const supported =
      this.capabilities.supportsDesktopTeamWorkflow === true &&
      team?.available === true &&
      team.tools.tools.size > 0 &&
      !config.internal &&
      !config.sandbox &&
      !!config.cwd.trim();
    if (!supported && (worker || selection === "team")) throw new Error(OMP_TEAM_BACKEND_REQUIRED);
    if (worker && (selection !== "standard" || config.modeId !== "full")) {
      throw new Error("OMP Team Workers require the Standard workflow and Full approval mode");
    }
    return supported ? team : undefined;
  }

  private readOAuthAccounts(launchEnv?: Record<string, string>): StoredOmpOAuthAccount[] {
    if (this.oauthAccountsOverride !== undefined) {
      return [...this.oauthAccountsOverride];
    }
    try {
      const env = {
        ...process.env,
        ...this.runtimeSettings?.env,
        ...launchEnv,
      };
      const { agentDb } = resolveOmpDiagnosticPaths(env);
      return readStoredOmpOAuthAccounts(agentDb);
    } catch (error) {
      this.logger.debug({ err: error }, "OMP OAuth account lookup failed");
      return [];
    }
  }

  private createClaudeCompletionObserver(launchEnv?: Record<string, string>) {
    const databasePath = resolveOmpDiagnosticPaths({
      ...process.env,
      ...this.runtimeSettings?.env,
      ...launchEnv,
    }).agentDb;
    const managementDatabasePath = resolveOmpDiagnosticPaths({
      ...process.env,
      ...this.runtimeSettings?.env,
    }).agentDb;
    // Different launch credential databases must not share management evidence.
    if (databasePath !== managementDatabasePath) return undefined;
    let initialKeys: Set<string>;
    try {
      initialKeys = new Set(
        readStoredOmpOAuthAccountCredentials(databasePath, "anthropic").map((account) =>
          quotaAccountKey(databasePath, account),
        ),
      );
    } catch {
      this.logger.debug("OMP Claude quota credential lookup failed");
      return undefined;
    }
    if (initialKeys.size === 0) return undefined;
    return (message: OmpAgentMessage, state: OmpSessionState): void => {
      if (message.role !== "assistant" || message.provider !== "anthropic") return;
      try {
        // Older native runtimes publish their actual automatic selection in the
        // sticky cache before exposing activeCredential. Never use the configured
        // automatic option or account order as a substitute for this evidence.
        const active = state.activeCredential;
        if (active && active.provider !== "anthropic") return;
        const credentialId =
          active?.credentialId ??
          readStoredOmpSessionCredentialId(databasePath, "anthropic", state.sessionId);
        if (!credentialId) return;
        const accounts = readStoredOmpOAuthAccountCredentials(databasePath, "anthropic");
        this.claudeQuotaState.retainAccounts(
          new Set(accounts.map((account) => quotaAccountKey(databasePath, account))),
        );
        const account = accounts.find((candidate) => candidate.credentialId === credentialId);
        if (!account) return;
        const key = quotaAccountKey(databasePath, account);
        if (!initialKeys.has(key)) return;
        this.claudeQuotaState.observeCompletion(key, message);
      } catch {
        // Optional quota observation must never interfere with completing a turn.
        this.logger.debug("OMP Claude quota credential lookup failed");
      }
    };
  }
  private readSessionCredentialId(
    providerId: string,
    sessionId: string,
    launchEnv?: Record<string, string>,
  ): number | undefined {
    return this.sessionCredentialReader
      ? this.sessionCredentialReader(providerId, sessionId)
      : readStoredOmpSessionCredentialId(
          resolveOmpDiagnosticPaths({
            ...process.env,
            ...this.runtimeSettings?.env,
            ...launchEnv,
          }).agentDb,
          providerId,
          sessionId,
        );
  }

  // null means automatic selection is inapplicable; undefined may still settle in the sticky cache.
  private readAutomaticCredentialId(
    config: AgentSessionConfig,
    state: OmpSessionState,
    accounts: readonly StoredOmpOAuthAccount[],
    launchEnv?: Record<string, string>,
  ): number | null | undefined {
    if (configuredOmpOAuthCredentialId(config.featureValues?.[OMP_OAUTH_ACCOUNT_FEATURE_ID])) {
      return null;
    }
    const provider = state.model?.provider ?? parseModelReference(config.model ?? null)?.provider;
    const sessionId = state.sessionId;
    if (!provider || !sessionId) return null;
    const providerAccounts = accounts.filter((account) => account.provider === provider);
    if (providerAccounts.length < 2) return null;
    if (state.activeCredential !== undefined) {
      return state.activeCredential?.provider === provider &&
        providerAccounts.some(
          (account) => account.credentialId === state.activeCredential?.credentialId,
        )
        ? state.activeCredential.credentialId
        : null;
    }
    try {
      const credentialId = this.readSessionCredentialId(provider, sessionId, launchEnv);
      return providerAccounts.some((account) => account.credentialId === credentialId)
        ? credentialId
        : undefined;
    } catch (error) {
      this.logger.debug({ err: error }, "OMP session credential lookup failed");
      return undefined;
    }
  }

  private async resolveAutomaticCredentialId(
    config: AgentSessionConfig,
    state: OmpSessionState,
    accounts: readonly StoredOmpOAuthAccount[],
    launchEnv?: Record<string, string>,
  ): Promise<number | undefined> {
    for (const retryDelayMs of OMP_SESSION_CREDENTIAL_READ_DELAYS_MS) {
      if (retryDelayMs > 0) await delay(retryDelayMs);
      const credentialId = this.readAutomaticCredentialId(config, state, accounts, launchEnv);
      if (credentialId !== undefined) return credentialId ?? undefined;
    }
    return undefined;
  }
  private async createInitializedSession(
    runtimeSession: OmpRuntimeSession,
    config: AgentSessionConfig,
    options: Omit<OmpAgentSessionOptions, "runtimeSession" | "config" | "oauthAccounts">,
    oauthAccounts: readonly StoredOmpOAuthAccount[],
  ): Promise<OmpAgentSession> {
    const session = new OmpAgentSession({
      runtimeSession,
      config,
      oauthAccounts,
      ...options,
      historyRuntimeSettings: this.runtimeSettings,
      getDefaultProxyPolicy: () => this.defaultProxyPolicy,
      onClosed: () => this.proxySessions.delete(session),
    });
    await session.initialize(options.deferredWorkflow);
    this.proxySessions.add(session);
    return session;
  }

  private async ensureRpcBootstrapModel(): Promise<boolean> {
    const configPath = this.resolveModelsConfigPath();
    let raw: string | undefined;
    try {
      raw = await fs.readFile(configPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (raw !== undefined) {
      try {
        const { providers } = parseOmpModelsDocument(raw);
        if (providers && Object.hasOwn(providers, OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID)) {
          return false;
        }
      } catch {
        return false;
      }
    }
    await writeFileAtomic(configPath, mergeOmpDesktopRpcBootstrapIntoModelsYaml(raw ?? ""));
    return true;
  }

  private async startOmpRuntimeSession(
    input: OmpStartSessionInput,
    allowBootstrap = true,
  ): Promise<OmpRuntimeSession> {
    const runtime =
      input.sandbox && !(this.runtime instanceof OmpSdkRuntime)
        ? new OmpSdkRuntime({
            logger: this.logger,
            runtimeSettings: this.runtimeSettings,
            localModelBridge: this.localModelBridge,
          })
        : this.runtime;
    if (input.desktopTeamAccountId !== undefined && !runtime.supportsDesktopTeamAccountSelection)
      throw new Error(OMP_SDK_TEAM_ACCOUNT_REQUIRED);
    const env = this.desktopConfigDir
      ? await prepareOmpProviderEnv({
          configDir: this.desktopConfigDir,
          env: { ...this.runtimeSettings?.env, ...input.env },
        })
      : input.env;
    const proxyPolicy = input.proxyPolicy ?? this.defaultProxyPolicy;
    try {
      return await runtime.startSession({ ...input, env, proxyPolicy });
    } catch (error) {
      if (
        !allowBootstrap ||
        input.desktopTeamAccountId !== undefined ||
        !isOmpRpcMissingModelError(error)
      ) {
        throw error;
      }
      const injected = await this.ensureRpcBootstrapModel();
      if (!injected) throw error;
      this.logger.debug({}, "Retrying OMP RPC after adding a keyless bootstrap model");
      return await runtime.startSession({ ...input, env, proxyPolicy });
    }
  }

  private createBackgroundDaemons(
    cwd: string,
    launchEnv?: Record<string, string>,
  ): OmpBackgroundDaemons {
    const runtime = this.runtime;
    const env = { ...this.runtimeSettings?.env, ...launchEnv };
    if (runtime instanceof OmpSdkRuntime) {
      return new OmpBackgroundDaemons({
        cwd,
        env,
        resolveBrokerEndpoint: (dir) => runtime.resolveBrokerEndpoint(dir, env),
        stopDaemon: async (name, id) => {
          const providerEnv = this.desktopConfigDir
            ? await prepareOmpProviderEnv({
                configDir: this.desktopConfigDir,
                env,
              })
            : env;
          await runtime.stopDaemon({ cwd, name, id, env: providerEnv });
        },
      });
    }
    return new OmpBackgroundDaemons({
      cwd,
      env,
      command:
        this.runtimeSettings?.command?.mode === "replace"
          ? this.runtimeSettings.command.argv
          : [
              DEFAULT_OMP_BINARY,
              ...(this.runtimeSettings?.command?.mode === "append"
                ? (this.runtimeSettings.command.args ?? [])
                : []),
            ],
    });
  }

  private async startConversationRuntimeSession(
    input: OmpStartSessionInput,
  ): Promise<OmpRuntimeSession> {
    try {
      return await this.startOmpRuntimeSession(input);
    } catch (error) {
      if (!(error instanceof OmpReadyTimeoutError)) throw error;
      this.logger.warn({ err: error }, "OMP conversation startup timed out; retrying once");
    }
    try {
      return await this.startOmpRuntimeSession(input);
    } catch (error) {
      if (!(error instanceof OmpReadyTimeoutError)) throw error;
      throw new Error(
        "OMP could not start the conversation after two attempts. Restart OMP and try again.",
        { cause: error },
      );
    }
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
    options?: AgentCreateSessionOptions,
  ): Promise<AgentSession> {
    if (config.sandbox)
      config = {
        ...config,
        cwd: config.sandbox.root,
        sandbox: AgentSandboxSchema.parse(config.sandbox),
      };
    if (config.featureValues) {
      config = { ...config, featureValues: migrateOmpWorkflowValues(config.featureValues) };
    }
    const launchMode = this.resolveLaunchMode(config.modeId);
    const desktopTeam = this.resolveDesktopTeamContext(config, launchContext?.desktopTeam);
    const isTeam =
      !!desktopTeam?.worker || config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team";
    if (isTeam && options?.persistSession === false) {
      throw new Error("OMP Team requires a persistent Desktop session");
    }
    const paseoTools = config.sandbox ? undefined : launchContext?.paseoTools;
    const initialHostTools = isTeam ? undefined : paseoTools;
    const backgroundOwnerId = launchContext?.agentId
      ? `desktop:${launchContext.agentId}`
      : undefined;
    const launchEnv = {
      ...launchContext?.env,
      OMP_DESKTOP_SERVICE_OWNER: backgroundOwnerId ?? "",
    };
    const runtimeSession = await this.startConversationRuntimeSession({
      cwd: config.cwd,
      sandbox: config.sandbox,
      proxyPolicy: config.proxyPolicy,
      protocolMode: "rpc-ui",
      enableBtw: config.internal !== true,
      enableGoalContinuation: config.internal !== true,
      ...buildConversationModelOptions(config, desktopTeam),
      noSession: config.internal === true || options?.persistSession === false,
      autoTitle: config.internal !== true && options?.persistSession !== false,
      modeId: launchMode.modeId,
      extraArgs: launchMode.extraArgs,
      systemPrompt: config.sandbox
        ? config.systemPrompt
        : composeSystemPromptParts(
            config.systemPrompt,
            config.daemonAppendSystemPrompt,
            getOmpPlatformSystemPrompt(),
          ),
      env: launchEnv,
      getImageGenerationConfig: launchContext?.getImageGenerationConfig,
    });
    try {
      await this.configureNativePaseoTools(runtimeSession, initialHostTools);
      const initialState = await runtimeSession.getState();
      const oauthAccounts = this.readOAuthAccounts(launchEnv);
      const automaticCredentialId = await this.resolveAutomaticCredentialId(
        config,
        initialState,
        oauthAccounts,
        launchEnv,
      );
      const automaticCredentialResolver = (state: OmpSessionState) =>
        Promise.resolve(
          this.readAutomaticCredentialId(config, state, oauthAccounts, launchEnv) ?? undefined,
        );
      return await this.createInitializedSession(
        runtimeSession,
        config,
        {
          initialState,
          backgroundOwnerId,
          automaticCredentialId,
          automaticCredentialResolver,
          sessionCredentialReader: (providerId, sessionId) =>
            this.readSessionCredentialId(providerId, sessionId, launchEnv),
          observeClaudeCompletion: this.createClaudeCompletionObserver(launchEnv),
          currentModeId: launchMode.modeId,
          logger: this.logger,
          subagentCardScheduler: this.subagentCardScheduler,
          providerIdleScheduler: this.providerIdleScheduler,
          noTurnScheduler: this.noTurnScheduler,
          automaticCredentialScheduler: this.automaticCredentialScheduler,
          usagePollScheduler: this.usagePollScheduler,
          paseoTools,
          initialHostTools,
          desktopTeam,
          disabledBuiltInTools: this.providerParams.disabledBuiltInTools,
          backgroundDaemons: this.createBackgroundDaemons(config.cwd, launchEnv),
          blobDir: join(
            dirname(
              resolveOmpDiagnosticPaths({
                ...process.env,
                ...this.runtimeSettings?.env,
                ...launchEnv,
              }).agentDb,
            ),
            "blobs",
          ),
        },
        oauthAccounts,
      );
    } catch (error) {
      await runtimeSession.close().catch(() => undefined);
      throw error;
    }
  }

  async listPersistedBackgroundProcesses(
    handle: AgentPersistenceHandle,
    cwd: string,
  ): Promise<BackgroundProcess[]> {
    const daemons = this.createBackgroundDaemons(cwd);
    try {
      const metadata = parsePersistenceMetadata(handle.metadata);
      return await daemons.listOwned({
        ownerId: metadata.backgroundOwnerId ?? handle.sessionId,
        legacyOwnerIds: metadata.legacyBackgroundOwnerIds,
      });
    } finally {
      daemons.dispose();
    }
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
    options?: AgentResumeSessionOptions,
  ): Promise<AgentSession> {
    const sessionFile = handle.nativeHandle;
    if (!sessionFile) {
      throw new Error("OMP resume requires a native session file handle");
    }
    const availability = await inspectOmpSessionHistoryAvailability(sessionFile);
    if (availability.status === "unavailable") {
      throw new Error(
        availability.reason === "missing"
          ? `OMP session file no longer exists: ${sessionFile}`
          : `OMP session file is missing a valid session header: ${sessionFile}`,
      );
    }

    const persistenceMetadata = parsePersistenceMetadata(handle.metadata);
    const resumeConfig = buildResumeConfig(persistenceMetadata, overrides, this.provider);
    const history = options?.purpose === "history";
    const desktopTeam = this.resolveDesktopTeamContext(
      resumeConfig.config,
      launchContext?.desktopTeam,
      history,
    );
    const isTeam =
      !!desktopTeam?.worker ||
      resumeConfig.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team";
    const paseoTools = resumeConfig.config.sandbox ? undefined : launchContext?.paseoTools;
    const initialHostTools = isTeam ? undefined : paseoTools;
    const values = resumeConfig.config.featureValues;
    const previousWorkflow = values?.[OMP_WORKFLOW_RESUME_FROM];
    let deferredWorkflow: OmpWorkflowSelection | undefined;
    if (options?.purpose !== "history" && values && isOmpWorkflowSelection(previousWorkflow)) {
      deferredWorkflow = parseOmpWorkflowSelection(values[OMP_WORKFLOW_FEATURE_ID] ?? "standard");
      const restoredValues: Record<string, unknown> = {
        ...values,
        [OMP_WORKFLOW_FEATURE_ID]: previousWorkflow === "team" ? "standard" : previousWorkflow,
      };
      delete restoredValues[OMP_WORKFLOW_RESUME_FROM];
      resumeConfig.config.featureValues = restoredValues;
    }

    const launchMode = this.resolveLaunchMode(resumeConfig.modeId);
    const backgroundOwnerId = launchContext?.agentId
      ? `desktop:${launchContext.agentId}`
      : persistenceMetadata.backgroundOwnerId;
    const legacyBackgroundOwnerIds =
      persistenceMetadata.legacyBackgroundOwnerIds ??
      (persistenceMetadata.backgroundOwnerId ? [] : [handle.sessionId]);
    const launchEnv = {
      ...launchContext?.env,
      OMP_DESKTOP_SERVICE_OWNER: backgroundOwnerId ?? "",
    };
    const runtimeSession = await this.startConversationRuntimeSession({
      ...buildResumeStartInput({
        resumeConfig,
        sessionFile,
        launchContext: { ...launchContext, env: launchEnv },
        launchMode,
        purpose: options?.purpose,
      }),
      ...buildConversationModelOptions(resumeConfig.config, history ? undefined : desktopTeam),
      onActivity: (phase, durationMs) =>
        this.logger.debug(
          { agentId: launchContext?.agentId, phase, durationMs },
          "agent.omp.runtime.startup",
        ),
    });
    try {
      await this.configureNativePaseoTools(runtimeSession, initialHostTools);
      const initialState = await runtimeSession.getState();
      const oauthAccounts = this.readOAuthAccounts(launchEnv);
      const automaticCredentialResolver = (state: OmpSessionState) =>
        Promise.resolve(
          this.readAutomaticCredentialId(resumeConfig.config, state, oauthAccounts, launchEnv) ??
            undefined,
        );
      const automaticCredentialId = await this.resolveAutomaticCredentialId(
        resumeConfig.config,
        initialState,
        oauthAccounts,
        launchEnv,
      );
      return await this.createInitializedSession(
        runtimeSession,
        resumeConfig.config,
        {
          initialState,
          backgroundOwnerId,
          legacyBackgroundOwnerIds,
          automaticCredentialId,
          automaticCredentialResolver,
          sessionCredentialReader: (providerId, sessionId) =>
            this.readSessionCredentialId(providerId, sessionId, launchEnv),
          observeClaudeCompletion: this.createClaudeCompletionObserver(launchEnv),
          currentModeId: launchMode.modeId,
          logger: this.logger,
          subagentCardScheduler: this.subagentCardScheduler,
          providerIdleScheduler: this.providerIdleScheduler,
          noTurnScheduler: this.noTurnScheduler,
          automaticCredentialScheduler: this.automaticCredentialScheduler,
          usagePollScheduler: this.usagePollScheduler,
          paseoTools,
          initialHostTools,
          desktopTeam,
          disabledBuiltInTools: this.providerParams.disabledBuiltInTools,
          backgroundDaemons: this.createBackgroundDaemons(resumeConfig.config.cwd, launchEnv),
          blobDir: join(
            dirname(
              resolveOmpDiagnosticPaths({
                ...process.env,
                ...this.runtimeSettings?.env,
                ...launchEnv,
              }).agentDb,
            ),
            "blobs",
          ),
          live: false,
          purpose: options?.purpose,
          deferredWorkflow,
        },
        oauthAccounts,
      );
    } catch (error) {
      await runtimeSession.close().catch(() => undefined);
      throw error;
    }
  }

  async openLocalModelGateway(
    options?: OmpLocalModelGatewayOptions,
  ): Promise<OmpLocalModelGateway> {
    return startOmpLocalModelGateway((input) => this.startOmpRuntimeSession(input), options);
  }

  async fetchCatalog(
    options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    if (this.localModelBridge?.isEnabled() && !(await this.localModelBridge.getLaunchConfig())) {
      return { models: [], modes: [...OMP_MODES] };
    }
    const launchMode = this.resolveLaunchMode(undefined);
    let runtimeSession: OmpRuntimeSession | undefined;
    let closePromise: Promise<void> | undefined;
    const closeSession = () => {
      if (!runtimeSession) return Promise.resolve();
      closePromise ??= runtimeSession.close();
      return closePromise;
    };
    const handleAbort = () => void closeSession().catch(() => undefined);
    context?.signal.addEventListener("abort", handleAbort, { once: true });
    try {
      await runProviderRefreshActivity(context, "runtime.start", async () => {
        runtimeSession = await this.startOmpRuntimeSession({
          cwd: options.scope === "global" ? homedir() : options.cwd,
          protocolMode: "rpc-ui",
          modeId: launchMode.modeId,
          extraArgs: launchMode.extraArgs,
          signal: context?.signal,
        });
        if (context?.signal.aborted) await closeSession();
      });
      if (!runtimeSession) throw new Error("OMP catalog runtime did not start");
      const catalogSession = runtimeSession;
      const configYaml = await fs
        .readFile(this.resolveModelsConfigPath(), "utf8")
        .catch((error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" ? "providers: {}\n" : Promise.reject(error),
        );
      const providerNames = new Map(
        (await catalogSession.getLoginProviders()).map(({ id, name }) => [id, name]),
      );
      for (const [id, provider] of Object.entries(
        parseOmpModelsDocument(configYaml).providers ?? {},
      )) {
        if (!isRecord(provider)) continue;
        const name = optionalString(provider.name)?.trim();
        if (name) providerNames.set(id, name);
      }
      const { model: configuredModel, fastModeEnabled } = await catalogSession.getState();
      const tierCapabilities = catalogSession.getServiceTierCapabilities
        ? await catalogSession.getServiceTierCapabilities()
        : { fastMode: typeof fastModeEnabled === "boolean", ultrafast: false };
      const models = (
        await runProviderRefreshActivity(context, "get_available_models", () =>
          catalogSession.getAvailableModels(null, options.force),
        )
      )
        .map((model): AgentModelDefinition => {
          const mapped = mapOmpModel(model, this.provider, providerNames.get(model.provider));
          if (configuredModel?.provider === model.provider && configuredModel.id === model.id) {
            mapped.isDefault = true;
          }
          mapped.metadata ??= {};
          mapped.metadata.draftFeatures = createOmpDraftFeatures({
            model,
            capabilities: tierCapabilities,
            nativePlanAvailable: !!catalogSession.plan,
          });
          return mapped;
        })
        .filter(
          (model) =>
            !isOmpDesktopRpcBootstrapModel(model) &&
            (!this.localModelBridge?.isEnabled() ||
              model.metadata?.provider === LOCAL_MODEL_PROVIDER),
        );
      return { models, modes: [...OMP_MODES] };
    } finally {
      context?.signal.removeEventListener("abort", handleAbort);
      await closeSession();
    }
  }

  async listCommands(config: AgentSessionConfig): Promise<AgentSlashCommand[]> {
    if (config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team") return [];
    const pending = this.commandProbeQueue.then(async () => {
      if (this.commandProbesStopped) throw new Error("OMP provider is shutting down");
      await this.retireCommandProbes();
      return this.probeDraftCommands(config);
    });
    this.commandProbeQueue = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  listBaseFeatures(config: AgentSessionConfig): AgentFeature[] {
    const accounts =
      parseModelReference(config.model ?? null)?.provider === "openai-codex"
        ? this.readOAuthAccounts()
        : [];
    // A draft has no active account; do not consult or poll a session credential.
    return createOmpFeatures(
      config,
      accounts,
      undefined,
      undefined,
      this.runtime instanceof OmpSdkRuntime && !config.sandbox,
    );
  }

  async listFeatures(config: AgentSessionConfig): Promise<AgentFeature[]> {
    return this.listBaseFeatures(config);
  }

  private async probeDraftCommands(config: AgentSessionConfig): Promise<AgentSlashCommand[]> {
    if (this.commandProbesStopped) throw new Error("OMP provider is shutting down");
    const startedAt = performance.now();
    const controller = new AbortController();
    this.commandProbeControllers.add(controller);
    const timer = setTimeout(
      () => controller.abort(new Error("OMP capability detection timed out")),
      30_000,
    );
    timer.unref?.();
    const launchMode = this.resolveLaunchMode(config.modeId);
    let session: OmpRuntimeSession | undefined;
    let closing: Promise<void> | undefined;
    let directory: string | undefined;
    const close = () => {
      if (!directory) return Promise.resolve();
      closing ??= this.closeCommandProbeHandles(directory);
      return closing;
    };
    const abort = () => {
      void close().catch(() => undefined);
    };
    controller.signal.addEventListener("abort", abort, { once: true });
    const timings: Record<string, number> = {};
    let phase: "prepare" | "start" | "commands" = "prepare";
    let phaseStartedAt = startedAt;
    try {
      directory = await fs.mkdtemp(join(tmpdir(), "omp-capabilities-"));
      const probeDirectory = directory;
      const overlay = join(directory, "probe.yml");
      // Metadata inspection must never initialize memory models, remote memory,
      // or learning jobs configured for real conversations.
      await fs.writeFile(overlay, "memory:\n  backend: off\nautolearn:\n  enabled: false\n", {
        mode: 0o600,
      });
      const launchStartedAt = performance.now();
      session = await this.startOmpRuntimeSession(
        {
          cwd: config.cwd,
          model: config.model,
          thinkingOptionId: resolveLaunchThinkingOption(config.thinkingOptionId),
          protocolMode: "rpc",
          noSession: true,
          modeId: launchMode.modeId,
          extraArgs: [...(launchMode.extraArgs ?? []), "--config", overlay],
          proxyPolicy: config.proxyPolicy,
          signal: controller.signal,
          onRetirementCreated: (retirement) => {
            this.commandProbeRetirements.set(retirement, probeDirectory);
          },
          onActivity: (stage, elapsedMs) => {
            timings[stage] = elapsedMs;
            phase = stage === "prepareMs" ? "start" : "commands";
            phaseStartedAt = performance.now();
          },
          env: { OMP_DESKTOP_SERVICE_OWNER: `desktop:capabilities:${randomUUID()}` },
        },
        false,
      );
      this.commandProbeRetirements.set(session, directory);
      timings.launchMs = performance.now() - launchStartedAt;
      controller.signal.throwIfAborted();
      const commandsStartedAt = performance.now();
      phase = "commands";
      phaseStartedAt = commandsStartedAt;
      const commands = await session.getCommands();
      controller.signal.throwIfAborted();
      timings.commandsMs = performance.now() - commandsStartedAt;
      return mapOmpRuntimeSlashCommands(commands);
    } catch (error) {
      timings[`${phase}Ms`] = performance.now() - phaseStartedAt;
      this.logger.info(
        {
          ...timings,
          phase,
          status: "error",
          totalMs: performance.now() - startedAt,
        },
        "OMP draft command detection failed",
      );
      throw error;
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", abort);
      this.commandProbeControllers.delete(controller);
      const closeStartedAt = performance.now();
      // Await actual process retirement, including timeout paths. Never race
      // cleanup against a timer or retain this probe as a conversation runtime.
      try {
        await close();
        timings.closeMs = performance.now() - closeStartedAt;
        const cleanupStartedAt = performance.now();
        if (directory) await fs.rm(directory, { recursive: true, force: true });
        timings.cleanupMs = performance.now() - cleanupStartedAt;
        for (const [retirement, ownerDirectory] of this.commandProbeRetirements) {
          if (ownerDirectory === directory) this.commandProbeRetirements.delete(retirement);
        }
      } finally {
        timings.closeMs ??= performance.now() - closeStartedAt;
        this.logger.info(
          {
            ...timings,
            retired: ![...this.commandProbeRetirements.values()].includes(directory ?? ""),
            totalMs: performance.now() - startedAt,
          },
          "OMP draft command probe retirement",
        );
      }
    }
  }

  private async retireCommandProbes(): Promise<void> {
    // Unconfirmed exit retains ownership. A later request/shutdown retries it
    // before admitting another runtime instead of abandoning a failed close.
    for (const directory of new Set(this.commandProbeRetirements.values())) {
      await this.closeCommandProbeHandles(directory);
      await fs.rm(directory, { recursive: true, force: true });
      for (const [retirement, ownerDirectory] of this.commandProbeRetirements) {
        if (ownerDirectory === directory) this.commandProbeRetirements.delete(retirement);
      }
    }
  }

  private async closeCommandProbeHandles(directory: string): Promise<void> {
    // A CLI preflight and the eventual session share the overlay. Every child
    // must acknowledge retirement before the common configuration is removed.
    const results = await Promise.allSettled(
      [...this.commandProbeRetirements]
        .filter(([, owner]) => owner === directory)
        .map(([retirement]) => retirement.close()),
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, "OMP capability process exits could not all be confirmed");
  }

  async listImportableSessions(
    options?: ListImportableSessionsOptions,
  ): Promise<ImportableProviderSession[]> {
    return await listOmpImportableSessions({
      ...options,
      sessionDir: this.providerParams.sessionDir,
      runtimeSettings: this.runtimeSettings,
    });
  }

  async importSession(input: ImportProviderSessionInput, context: ImportProviderSessionContext) {
    const importConfig = await readOmpImportSessionConfig(input.providerHandleId);
    const modeId =
      context.config.modeId ??
      context.storedConfig.modeId ??
      (await readOmpImportMode(
        input.cwd,
        {
          ...process.env,
          ...this.runtimeSettings?.env,
          ...context.launchContext?.env,
        },
        this.runtimeSettings?.command,
      )) ??
      "ask";
    return importSessionFromPersistence({
      provider: this.provider,
      request: input,
      context: {
        config: {
          ...context.config,
          featureValues: stripOmpDesktopTeamFeatureValues(context.config.featureValues),
        },
        storedConfig: {
          ...context.storedConfig,
          featureValues: stripOmpDesktopTeamFeatureValues(context.storedConfig.featureValues),
        },
        launchContext: context.launchContext
          ? { ...context.launchContext, desktopTeam: undefined }
          : undefined,
      },
      resumeSession: this.resumeSession.bind(this),
      config: { ...importConfig, ...(modeId !== undefined ? { modeId } : {}) },
    });
  }

  async isAvailable(): Promise<boolean> {
    try {
      if (this.runtime instanceof OmpSdkRuntime) {
        await this.runtime.getInstallation();
        return true;
      }
      const launch = await this.resolveOmpLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      return availability.available;
    } catch {
      return false;
    }
  }

  async getOmpStats(range: OmpStatsRange): Promise<OmpStatsResult> {
    if (this.runtime instanceof OmpSdkRuntime) {
      const sdkInstallation = await this.runtime.getInstallation();
      return refreshAndReadOmpStats({
        range,
        env: { ...process.env, ...this.runtimeSettings?.env },
        cwd: homedir(),
        sdkInstallation,
      });
    }
    return refreshAndReadOmpStats({
      range,
      env: { ...process.env, ...this.runtimeSettings?.env },
      command: this.runtimeSettings?.command,
      cwd: homedir(),
      resolveLaunch: () => this.resolveOmpLaunch(),
    });
  }

  async getOmpProviderManagement(): Promise<OmpProviderManagement> {
    return await this.readOmpProviderManagement();
  }

  async setOmpProviderApiKey(providerId: string, apiKey: string): Promise<OmpProviderManagement> {
    return await this.readOmpProviderManagement({ operation: "save", providerId, apiKey });
  }

  async importOmpCodexRefreshToken(refreshToken: string): Promise<OmpProviderManagement> {
    if (!(this.runtime instanceof OmpSdkRuntime)) {
      throw new Error("Codex credential import requires the OMP SDK runtime");
    }
    if (this.importingCodexAccount) throw new Error("A Codex credential import is already running");
    this.importingCodexAccount = true;
    try {
      return await this.readOmpProviderManagement({ operation: "import-codex", refreshToken });
    } finally {
      this.importingCodexAccount = false;
    }
  }

  async setOmpCodexAccountPriority(
    credentialId: number,
    priority: number | null,
  ): Promise<OmpProviderManagement> {
    if (!(this.runtime instanceof OmpSdkRuntime)) {
      throw new Error("Codex account priority requires the OMP SDK runtime");
    }
    const { agentDb, agentDir } = resolveOmpDiagnosticPaths({
      ...process.env,
      ...this.runtimeSettings?.env,
    });
    await updateOmpCodexAccountPriority(
      agentDir,
      () => readStoredOmpOAuthAccountCredentials(agentDb, "openai-codex"),
      credentialId,
      priority,
    );
    return await this.getOmpProviderManagement();
  }

  // eslint-disable-next-line complexity
  private async readOmpProviderManagement(
    credentialUpdate?:
      | { operation: "save"; providerId: string; apiKey: string }
      | { operation: "import-codex"; refreshToken: string },
  ): Promise<OmpProviderManagement> {
    const configPath = this.resolveModelsConfigPath();
    let configYaml = await fs
      .readFile(configPath, "utf8")
      .catch((error: NodeJS.ErrnoException) =>
        error.code === "ENOENT" ? "providers: {}\n" : Promise.reject(error),
      );
    let displayConfigYaml = stripOmpDesktopRpcBootstrapFromModelsYaml(configYaml);
    const providerModels = new Map<
      string,
      Array<{
        id: string;
        name: string;
        contextWindow?: number;
        contextWindowOverride?: number;
      }>
    >();
    const customProviderIds = new Set<string>();
    const providerNames = new Map<string, string>();
    const contextWindowOverrides = new Map<string, Map<string, number>>();
    try {
      const configuredProviders = parseOmpModelsDocument(displayConfigYaml).providers;
      for (const [providerId, configuredProvider] of Object.entries(configuredProviders ?? {})) {
        providerModels.set(providerId, []);
        if (!isRecord(configuredProvider)) continue;
        const name = optionalString(configuredProvider.name)?.trim();
        if (name) providerNames.set(providerId, name);
        if (Array.isArray(configuredProvider.models) && configuredProvider.models.length > 0) {
          customProviderIds.add(providerId);
        }
        if (!isRecord(configuredProvider.modelOverrides)) continue;
        const providerOverrides = new Map<string, number>();
        for (const [modelId, override] of Object.entries(configuredProvider.modelOverrides)) {
          if (
            isRecord(override) &&
            Number.isSafeInteger(override.contextWindow) &&
            Number(override.contextWindow) > 0
          ) {
            providerOverrides.set(modelId, Number(override.contextWindow));
          }
        }
        if (providerOverrides.size > 0) {
          contextWindowOverrides.set(providerId, providerOverrides);
        }
      }
    } catch {
      // OMP reports the invalid config through runtimeError below.
    }
    const storedAccountsByProvider = new Map<string, StoredOmpOAuthAccount[]>();
    const storedAccountCredentialsById = new Map<number, StoredOmpOAuthAccountCredential>();
    let accountOrder: OmpProviderAccountOrder = {};
    let loginProviders: OmpProviderManagement["loginProviders"] = [];
    let runtimeError: string | undefined;
    let credentialSaved = false;
    let supportsCodexRefreshTokenImport = false;
    let codexPriorities: Map<number, number> | undefined;
    const credentialName =
      credentialUpdate?.operation === "import-codex" ? "Codex account" : "API key";
    let runtimeSession: OmpRuntimeSession | undefined;
    try {
      const launchMode = this.resolveLaunchMode(undefined);
      const sdk = this.runtime instanceof OmpSdkRuntime;
      runtimeSession = await this.startOmpRuntimeSession(
        {
          cwd: homedir(),
          protocolMode: "rpc-ui",
          ...(sdk ? { noSession: true, providerApiKeyManagement: true } : {}),
          modeId: launchMode.modeId,
          extraArgs: launchMode.extraArgs,
        },
        credentialUpdate === undefined,
      );
      const apiKeyProviders = credentialUpdate
        ? await runtimeSession.manageProviderApiKeys?.(credentialUpdate)
        : await runtimeSession
            .manageProviderApiKeys?.({ operation: "list" })
            .catch(() => undefined);
      if (apiKeyProviders?.ok) {
        supportsCodexRefreshTokenImport = apiKeyProviders.supportsCodexRefreshTokenImport === true;
      }
      if (credentialUpdate) {
        if (!apiKeyProviders?.ok) throw new Error("OMP credential management failed");
        credentialSaved = true;
        if (apiKeyProviders.refreshFailed) {
          runtimeError = `${credentialName} saved, but OMP could not refresh all catalog data`;
        }
      }
      const keyProviders = new Map(
        apiKeyProviders?.ok
          ? apiKeyProviders.providers.map((provider) => [provider.id, provider])
          : [],
      );
      configYaml = await fs
        .readFile(configPath, "utf8")
        .catch((error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" ? configYaml : Promise.reject(error),
        );
      displayConfigYaml = stripOmpDesktopRpcBootstrapFromModelsYaml(configYaml);
      const [models, providers] = await Promise.all([
        runtimeSession.getAvailableModels(null),
        runtimeSession.getLoginProviders(),
      ]);
      try {
        const env = { ...process.env, ...this.runtimeSettings?.env };
        const { agentDb, agentDir } = resolveOmpDiagnosticPaths(env);
        accountOrder = await readOmpProviderAccountOrder(agentDb);
        for (const account of readStoredOmpOAuthAccounts(agentDb)) {
          const accounts = storedAccountsByProvider.get(account.provider) ?? [];
          accounts.push(account);
          storedAccountsByProvider.set(account.provider, accounts);
        }
        for (const providerId of ["openai-codex", "anthropic"]) {
          for (const account of readStoredOmpOAuthAccountCredentials(agentDb, providerId)) {
            storedAccountCredentialsById.set(account.credentialId, account);
          }
        }
        if (supportsCodexRefreshTokenImport) {
          const codexAccounts = [...storedAccountCredentialsById.values()].filter(
            (account) => account.provider === "openai-codex",
          );
          codexPriorities = await readOmpCodexAccountPriorities(agentDir, codexAccounts);
        }
      } catch (error) {
        if (!credentialUpdate) this.logger.debug({ err: error }, "OMP OAuth account lookup failed");
      }
      for (const model of models) {
        const providerModelList = providerModels.get(model.provider) ?? [];
        const contextWindowOverride = contextWindowOverrides.get(model.provider)?.get(model.id);
        providerModelList.push({
          id: model.id,
          name: model.name ?? model.id,
          ...(typeof model.contextWindow === "number" && model.contextWindow > 0
            ? { contextWindow: model.contextWindow }
            : {}),
          ...(contextWindowOverride !== undefined ? { contextWindowOverride } : {}),
        });
        providerModels.set(model.provider, providerModelList);
      }
      const quotaByCredentialId = new Map<number, OmpProviderAccountQuota>();
      const databasePath = resolveOmpDiagnosticPaths({
        ...process.env,
        ...this.runtimeSettings?.env,
      }).agentDb;
      this.claudeQuotaState.retainAccounts(
        new Set(
          [...storedAccountCredentialsById.values()]
            .filter((account) => account.provider === "anthropic")
            .map((account) => quotaAccountKey(databasePath, account)),
        ),
      );
      this.codexQuotaState.retainAccounts(
        new Set(
          [...storedAccountCredentialsById.values()]
            .filter((account) => account.provider === "openai-codex")
            .map((account) => quotaAccountKey(databasePath, account)),
        ),
      );
      const quarantines = readStoredOmpCredentialQuarantines(databasePath, this.quotaNow());
      const allAccounts = [...storedAccountCredentialsById.values()];
      const nonCodexAccounts = allAccounts.filter((account) => account.provider !== "openai-codex");
      const codexAccounts = allAccounts.filter((account) => account.provider === "openai-codex");

      const readOneAccountQuota = async (
        account: StoredOmpOAuthAccountCredential,
      ): Promise<{
        account: StoredOmpOAuthAccountCredential;
        codexRead: ReturnType<CodexQuotaState["beginRead"]> | undefined;
        quota: OmpProviderAccountQuota;
      }> => {
        const accountKey = quotaAccountKey(databasePath, account);
        const claudeRead =
          account.provider === "anthropic"
            ? this.claudeQuotaState.beginRead(accountKey)
            : undefined;
        const codexRead =
          account.provider === "openai-codex"
            ? this.codexQuotaState.beginRead(accountKey)
            : undefined;

        if (account.provider === "openai-codex") {
          const quarantine = quarantines.get(account.credentialId);
          if (quarantine) {
            const quota: OmpProviderAccountQuota = {
              status: "unavailable",
              planLabel: null,
              fiveHourUsedPct: null,
              fiveHourLimitReached: false,
              fiveHourResetsAt: null,
              weeklyUsedPct: null,
              weeklyResetsAt: null,
              fetchedAt: new Date(this.quotaNow()).toISOString(),
              error: `Account quarantined (${quarantine.reason})`,
              queryError: {
                kind: "authentication",
                httpStatus: quarantine.reason === "team_deactivated" ? 402 : 403,
                retryAt: quarantine.untilMs ? new Date(quarantine.untilMs).toISOString() : null,
              },
            };
            return { account, codexRead, quota };
          }
        }

        const fetchQuota =
          account.provider === "anthropic" ? fetchClaudeAccountQuota : fetchCodexAccountQuota;
        const proxyAccountKey =
          account.provider === "openai-codex"
            ? `openai-codex:cred:${account.credentialId}`
            : undefined;
        const { quarantineReason, ...quota }: CodexAccountQuotaResult = await fetchQuota({
          credential: account,
          fetch: this.quotaFetchForProvider(account.provider, proxyAccountKey),
          now: this.quotaNow,
        });
        if (quarantineReason) {
          quarantineStoredCodexCredential(databasePath, account, quarantineReason);
        }
        if (claudeRead) {
          quotaByCredentialId.set(
            account.credentialId,
            this.claudeQuotaState.completeRead(claudeRead, quota),
          );
        }
        return { account, codexRead, quota };
      };

      const runCodexQuotaStaggered = async (): Promise<
        Array<Awaited<ReturnType<typeof readOneAccountQuota>>>
      > => {
        if (codexAccounts.length === 0) return [];
        const results = new Array<Awaited<ReturnType<typeof readOneAccountQuota>>>(
          codexAccounts.length,
        );
        const concurrency = Math.min(this.codexQuotaMaxConcurrency, codexAccounts.length);
        let nextIndex = 0;
        let dispatchedCount = 0;
        const worker = async (): Promise<void> => {
          while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= codexAccounts.length) return;
            const account = codexAccounts[index]!;
            const isQuarantined = quarantines.has(account.credentialId);
            if (!isQuarantined && codexAccounts.length > 1) {
              const slot = dispatchedCount;
              dispatchedCount += 1;
              if (slot > 0) {
                const jitterMs = Math.max(0, this.codexQuotaJitterMs());
                if (jitterMs > 0) await delay(jitterMs);
              }
            }
            results[index] = await readOneAccountQuota(account);
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        return results;
      };

      const [nonCodexQuotaReads, codexQuotaReads] = await Promise.all([
        Promise.all(nonCodexAccounts.map((account) => readOneAccountQuota(account))),
        runCodexQuotaStaggered(),
      ]);
      const quotaReads = [...nonCodexQuotaReads, ...codexQuotaReads];
      // Credentials can be removed or replaced while the requests are in flight.
      const currentCodexAccounts = readStoredOmpOAuthAccountCredentials(
        databasePath,
        "openai-codex",
      );
      this.codexQuotaState.retainAccounts(
        new Set(currentCodexAccounts.map((account) => quotaAccountKey(databasePath, account))),
      );
      storedAccountsByProvider.set(
        "openai-codex",
        readStoredOmpOAuthAccounts(databasePath).filter(
          (account) => account.provider === "openai-codex",
        ),
      );
      for (const { account, codexRead, quota } of quotaReads) {
        if (!codexRead) continue;
        const current = this.codexQuotaState.completeRead(codexRead, quota);
        if (current) quotaByCredentialId.set(account.credentialId, current);
      }
      const authProviders: OmpProviderManagement["loginProviders"] = providers.map(
        ({ id, name, available, authenticated }) => {
          const keyProvider = keyProviders.get(id);
          const supportsBrowserLogin = isKnownOmpBrowserLoginProvider(id);
          if (!keyProvider) return { id, name, available, authenticated, supportsBrowserLogin };
          keyProviders.delete(id);
          return {
            id,
            name,
            available,
            supportsBrowserLogin,
            authenticated: authenticated || keyProvider.authenticated,
            supportsApiKey: true,
          };
        },
      );
      for (const provider of keyProviders.values()) {
        authProviders.push({
          ...provider,
          available: false,
          supportsBrowserLogin: false,
          supportsApiKey: true,
        });
      }
      // eslint-disable-next-line oxc/no-map-spread
      loginProviders = authProviders.map((provider) => {
        const accounts = sortStoredOmpOAuthAccounts(
          storedAccountsByProvider.get(provider.id) ?? [],
          accountOrder[provider.id] ?? [],
        );
        if (!accounts || accounts.length === 0) return provider;
        return {
          ...provider,
          // eslint-disable-next-line oxc/no-map-spread
          accounts: accounts.map(({ credentialId, accountNumber, identityKey }) => {
            const quota = quotaByCredentialId.get(credentialId);
            const priority =
              provider.id === "openai-codex" ? codexPriorities?.get(credentialId) : undefined;
            return {
              credentialId,
              accountNumber,
              ...(identityKey ? { identityKey } : {}),
              ...(quota ? { quota } : {}),
              ...(priority !== undefined ? { priority } : {}),
            };
          }),
        };
      });
    } catch (error) {
      if (credentialUpdate) {
        // Upstream errors may contain authentication material, even after persistence.
        if (!credentialSaved) {
          throw new Error(
            credentialUpdate.operation === "save"
              ? "Could not save the OMP provider API key"
              : "Could not import the Codex account",
          );
        }
        runtimeError = `${credentialName} saved, but OMP could not refresh the provider catalog`;
      } else {
        runtimeError = toDiagnosticErrorMessage(error);
        this.logger.debug({ err: error }, "OMP provider management lookup failed");
      }
    } finally {
      await runtimeSession?.close().catch(() => undefined);
    }
    return {
      configPath,
      configYaml: displayConfigYaml,
      providerModels: [...providerModels]
        .filter(([id]) => id !== OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID)
        .map(([id, models]) => ({
          id,
          name: providerNames.get(id),
          modelCount: models.length,
          source: customProviderIds.has(id) ? ("custom" as const) : ("built-in" as const),
          models: models.sort((left, right) => left.name.localeCompare(right.name)),
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
      loginProviders,
      ...(supportsCodexRefreshTokenImport ? { supportsCodexRefreshTokenImport: true } : {}),
      ...(codexPriorities ? { supportsCodexAccountPriority: true } : {}),
      ...(runtimeError ? { runtimeError } : {}),
    };
  }

  async consumeOmpCodexResetCredit(
    credentialId: number,
    creditId: string,
    redeemRequestId: string,
  ): Promise<OmpCodexResetCreditConsumeResult> {
    if (
      !Number.isSafeInteger(credentialId) ||
      credentialId <= 0 ||
      !creditId.trim() ||
      !redeemRequestId.trim()
    ) {
      throw new Error(
        "A selected Codex credential, reset card, and redemption request ID are required",
      );
    }
    const env = { ...process.env, ...this.runtimeSettings?.env };
    const { agentDb } = resolveOmpDiagnosticPaths(env);
    const credential = readStoredOmpOAuthAccountCredentials(agentDb).find(
      (account) => account.credentialId === credentialId && account.provider === "openai-codex",
    );
    if (!credential) throw new Error("The selected Codex OAuth account is unavailable");
    const key = JSON.stringify([
      "account",
      agentDb,
      credential.accountId ?? credential.identityKey ?? credentialId,
    ]);
    const cardKey = JSON.stringify(["card", agentDb, creditId]);
    const active = codexResetConsumptions.get(key) ?? codexResetConsumptions.get(cardKey);
    if (active) {
      if (
        codexResetConsumptions.get(key) === active &&
        active.creditId === creditId &&
        active.redeemRequestId === redeemRequestId
      ) {
        const result = await active.promise;
        if (result.code === "reset" || result.code === "already_redeemed") {
          this.codexQuotaState.invalidate(quotaAccountKey(agentDb, credential));
        }
        return result;
      }
      throw new Error("A reset card is already being consumed for this Codex account");
    }
    const promise = consumeCodexResetCredit({
      credential,
      creditId,
      redeemRequestId,
      fetch: this.quotaFetchForProvider(
        "openai-codex",
        `openai-codex:cred:${credential.credentialId}`,
      ),
      now: this.quotaNow,
    }).then((result) => {
      if (result.code === "reset" || result.code === "already_redeemed") {
        this.codexQuotaState.invalidate(quotaAccountKey(agentDb, credential));
      }
      return result;
    });
    const consumption = { creditId, redeemRequestId, promise };
    codexResetConsumptions.set(key, consumption);
    codexResetConsumptions.set(cardKey, consumption);
    try {
      return await promise;
    } finally {
      codexResetConsumptions.delete(key);
      codexResetConsumptions.delete(cardKey);
    }
  }

  async consumeOmpClaudeLimitReset(
    credentialId: number,
    grantId: string,
    redeemRequestId: string,
  ): Promise<OmpClaudeLimitResetConsumeResult> {
    const selection = OmpClaudeLimitResetConsumeRequestMessageSchema.safeParse({
      type: "omp.claude.limit_reset.consume.request",
      credentialId,
      grantId,
      redeemRequestId,
      requestId: redeemRequestId,
    });
    if (!selection.success) {
      throw new Error(
        "A valid selected Claude credential, grant, and redemption request ID are required",
      );
    }
    const { agentDb } = resolveOmpDiagnosticPaths({ ...process.env, ...this.runtimeSettings?.env });
    const credential = readStoredOmpOAuthAccountCredentials(agentDb, "anthropic").find(
      (account) => account.credentialId === credentialId,
    );
    if (!credential) throw new Error("The selected Claude OAuth account is unavailable");
    return await consumeClaudeLimitReset({
      credential,
      grantId,
      redeemRequestId,
      fetch: this.quotaFetchForProvider("anthropic"),
      now: this.quotaNow,
    });
  }

  async getOmpSubagentSettings(): Promise<OmpSubagentSettings> {
    return readOmpSubagentSettings({ ...process.env, ...this.runtimeSettings?.env });
  }

  async updateOmpSubagentModel(
    agentName: string,
    model: string | null,
    options?: { fastMode?: boolean | "ultrafast" | null },
  ): Promise<OmpSubagentSettings> {
    return updateOmpSubagentModel(
      agentName,
      model,
      { ...process.env, ...this.runtimeSettings?.env },
      options,
    );
  }
  async updateOmpSubagentSettingsEnabled(enabled: boolean): Promise<OmpSubagentSettings> {
    return updateOmpSubagentSettingsEnabled(enabled, {
      ...process.env,
      ...this.runtimeSettings?.env,
    });
  }

  async getOmpCodexResetSettings(): Promise<OmpCodexResetSettings> {
    return readOmpCodexResetSettings({ ...process.env, ...this.runtimeSettings?.env });
  }

  async updateOmpCodexResetSettings(enabled: boolean): Promise<OmpCodexResetSettings> {
    return updateOmpCodexResetSettings(enabled, { ...process.env, ...this.runtimeSettings?.env });
  }

  async getOmpMemorySettings(): Promise<OmpMemorySettings> {
    const env = { ...process.env, ...this.runtimeSettings?.env };
    return this.withMemoryRuntimeProfile(await readOmpMemorySettings(env), env);
  }

  async updateOmpMemorySettings(
    expectedRevision: string,
    patch: OmpMemorySettingsPatch,
  ): Promise<OmpMemorySettings> {
    const env = { ...process.env, ...this.runtimeSettings?.env };
    return this.withMemoryRuntimeProfile(
      await updateMemorySettings(expectedRevision, patch, env),
      env,
    );
  }

  private async withMemoryRuntimeProfile(
    settings: OmpMemorySettings,
    env: NodeJS.ProcessEnv,
  ): Promise<OmpMemorySettings> {
    const profile =
      resolveOmpBackend(this.runtimeSettings, env) === "sdk"
        ? (await resolveOmpSdkInstallation(this.runtimeSettings, env)).profile
        : "unknown";
    return { ...settings, runtime: { profile } };
  }

  async saveOmpProviderConfig(configYaml: string): Promise<OmpProviderManagement> {
    const configPath = this.resolveModelsConfigPath();
    const previous = await fs
      .readFile(configPath, "utf8")
      .then((contents) => ({ exists: true, contents }) as const)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return { exists: false, contents: "" } as const;
        throw error;
      });
    await writeFileAtomic(configPath, formatOmpModelsYaml(configYaml));
    const management = await this.getOmpProviderManagement();
    if (!management.runtimeError) {
      return management;
    }
    if (previous.exists) {
      await writeFileAtomic(configPath, previous.contents);
    } else {
      await fs.rm(configPath, { force: true });
    }
    throw new Error(
      `OMP could not validate the models configuration; the previous configuration was restored. ${management.runtimeError}`,
    );
  }
  async updateOmpModelContextWindowOverrides(
    providerId: string,
    overrides: Record<string, number | null>,
  ): Promise<OmpProviderManagement> {
    const normalizedProviderId = providerId.trim();
    if (!normalizedProviderId) {
      throw new Error("OMP model context-window provider id is required");
    }
    const normalizedOverrides: Array<[modelId: string, contextWindow: number | null]> = [];
    for (const [modelId, contextWindow] of Object.entries(overrides)) {
      const normalizedModelId = modelId.trim();
      if (!normalizedModelId) {
        throw new Error("OMP model context-window model id is required");
      }
      if (contextWindow !== null && (!Number.isSafeInteger(contextWindow) || contextWindow <= 0)) {
        throw new Error(`Invalid OMP context window '${String(contextWindow)}'`);
      }
      normalizedOverrides.push([normalizedModelId, contextWindow]);
    }
    const management = await this.getOmpProviderManagement();
    const document = parseDocument(management.configYaml);
    let changed = false;
    for (const [normalizedModelId, contextWindow] of normalizedOverrides) {
      const modelPath = ["providers", normalizedProviderId, "modelOverrides", normalizedModelId];
      const contextPath = [...modelPath, "contextWindow"];
      const current = document.getIn(contextPath);
      if (contextWindow !== null) {
        if (current !== contextWindow) {
          document.setIn(contextPath, contextWindow);
          changed = true;
        }
        continue;
      }
      if (current === undefined) continue;
      document.deleteIn(contextPath);
      changed = true;
      const modelNode = document.getIn(modelPath, true);
      if (isMap(modelNode) && modelNode.items.length === 0) {
        document.deleteIn(modelPath);
      }
    }
    if (!changed) return management;

    const overridesPath = ["providers", normalizedProviderId, "modelOverrides"];
    const overridesNode = document.getIn(overridesPath, true);
    if (isMap(overridesNode) && overridesNode.items.length === 0) {
      document.deleteIn(overridesPath);
    }
    const providerPath = ["providers", normalizedProviderId];
    const providerNode = document.getIn(providerPath, true);
    if (isMap(providerNode) && providerNode.items.length === 0) {
      document.deleteIn(providerPath);
    }
    return await this.saveOmpProviderConfig(document.toString());
  }
  async reorderOmpProviderAccounts(
    providerId: string,
    credentialIds: readonly number[],
  ): Promise<OmpProviderManagement> {
    const normalizedProviderId = providerId.trim();
    if (!normalizedProviderId) {
      throw new Error("OMP account-order provider id is required");
    }
    const uniqueCredentialIds = normalizeCredentialOrder(credentialIds);
    if (uniqueCredentialIds.length !== credentialIds.length) {
      throw new Error("OMP account order contains invalid or duplicate credential ids");
    }
    const management = await this.getOmpProviderManagement();
    const accounts =
      management.loginProviders.find((provider) => provider.id === normalizedProviderId)
        ?.accounts ?? [];
    const availableIds = accounts.map((account) => account.credentialId).sort((a, b) => a - b);
    const requestedIds = [...uniqueCredentialIds].sort((a, b) => a - b);
    if (
      availableIds.length !== requestedIds.length ||
      availableIds.some((credentialId, index) => credentialId !== requestedIds[index])
    ) {
      throw new Error("OMP account order must contain every active account exactly once");
    }
    const env = { ...process.env, ...this.runtimeSettings?.env };
    const { agentDb } = resolveOmpDiagnosticPaths(env);
    const current = await readOmpProviderAccountOrder(agentDb);
    await writeFileAtomic(
      resolveOmpAccountOrderPath(agentDb),
      `${JSON.stringify({ ...current, [normalizedProviderId]: uniqueCredentialIds }, null, 2)}\n`,
    );
    return await this.getOmpProviderManagement();
  }

  async addOmpProvider(input: OmpCustomProviderInput): Promise<OmpProviderManagement> {
    const management = await this.getOmpProviderManagement();
    const { document, providers } = parseOmpModelsDocument(management.configYaml);
    if (providers && Object.hasOwn(providers, input.providerId)) {
      throw new Error(`OMP provider '${input.providerId}' already exists`);
    }
    const name = input.name?.trim();
    const headers = Object.fromEntries(
      Object.entries(input.requestHeaders ?? {}).filter(([, value]) => value != null),
    );
    document.setIn(["providers", input.providerId], {
      ...(name ? { name } : {}),
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      api: input.api,
      auth: "apiKey",
      ...(Object.keys(headers).length ? { headers } : {}),
      models: input.models.map((model) => ({
        id: model.id,
        name: model.name ?? model.id,
        api: model.api ?? input.api,
        input: model.supportsImages ? ["text", "image"] : ["text"],
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
        ...(model.serviceTiers !== undefined ? { serviceTiers: model.serviceTiers } : {}),
        ...(model.reasoning &&
        (model.supportedReasoningLevels?.length || model.defaultReasoningLevel)
          ? {
              thinking: {
                mode: "effort",
                ...(model.supportedReasoningLevels?.length
                  ? { efforts: model.supportedReasoningLevels }
                  : {}),
                ...(model.defaultReasoningLevel
                  ? { defaultLevel: model.defaultReasoningLevel }
                  : {}),
              },
            }
          : {}),
        ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
      })),
    });
    return await this.saveOmpProviderConfig(document.toString());
  }
  async removeOmpProvider(providerId: string): Promise<OmpProviderManagement> {
    const management = await this.getOmpProviderManagement();
    const { document, providers } = parseOmpModelsDocument(management.configYaml);
    if (!providers || !Object.hasOwn(providers, providerId)) {
      throw new Error(`OMP custom provider '${providerId}' does not exist`);
    }
    document.deleteIn(["providers", providerId]);
    return await this.saveOmpProviderConfig(document.toString());
  }
  async getOmpInstallationStatus(options?: {
    checkForUpdates?: boolean;
  }): Promise<OmpInstallationStatus> {
    if (this.runtime instanceof OmpSdkRuntime) {
      const installation = await this.runtime.getInstallation();
      return {
        platform: process.platform,
        arch: process.arch,
        supported: true,
        installed: true,
        source: "sdk",
        version: installation.version,
        installPath: installation.root,
        message:
          "Using the Node SDK package. Manage SDK installation and updates with your package manager or desktop distribution; CLI binary updates do not apply.",
      };
    }
    return await getOmpInstallationStatus({ ...options, fetch: this.proxyFetch });
  }

  async installOmp(options?: { defer?: boolean }): Promise<OmpInstallationStatus> {
    if (this.runtime instanceof OmpSdkRuntime) {
      throw new Error(
        "OMP SDK installation and updates are not managed by the CLI installer. Install a built @oh-my-pi/pi-coding-agent Node SDK package and set agents.providers.omp.ompSdkPath, or update the desktop distribution.",
      );
    }
    return await installOmp({ ...options, fetch: this.proxyFetch });
  }

  async cancelOmpInstall(): Promise<OmpInstallationStatus> {
    if (this.runtime instanceof OmpSdkRuntime) {
      throw new Error(
        "No CLI installation is managed by the OMP SDK backend. Cancel the SDK package operation in your package manager or desktop updater.",
      );
    }
    return await cancelOmpInstall();
  }

  async startOmpProviderLogin(
    providerId: string,
    onCompleted?: (flowId: string) => Promise<void>,
  ): Promise<OmpProviderLoginStart> {
    if (!isKnownOmpBrowserLoginProvider(providerId)) {
      throw new Error(
        "Browser login is unavailable for this provider. Use API key settings or sign in from OMP in the host terminal.",
      );
    }
    const runtimeSession = await this.startOmpRuntimeSession({
      cwd: homedir(),
      protocolMode: "rpc-ui",
      noSession: true,
    });
    const flowId = randomUUID();
    let resolveActivity = () => {};
    const waitForActivity = new Promise<void>((resolve) => {
      resolveActivity = resolve;
    });
    let resolveStart!: (value: OmpProviderLoginStart) => void;
    let rejectStart!: (error: Error) => void;
    const waitForStart = new Promise<OmpProviderLoginStart>((resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    });
    const flow: OmpProviderLoginFlow = {
      providerId,
      runtimeSession,
      unsubscribe: () => {},
      loginPromise: Promise.resolve(),
      completed: false,
      waitForActivity,
      resolveActivity,
      timeout: setTimeout(() => {}, 600_000),
    };
    clearTimeout(flow.timeout);
    flow.unsubscribe = runtimeSession.onEvent((event) => {
      if (event.type !== "extension_ui_request") return;
      if (event.method === "open_url" && event.url) {
        const proxyUrl = resolveProxyUrlForPolicy(this.defaultProxyPolicy, providerId);
        const strictProxy = Boolean(
          proxyUrl &&
          this.defaultProxyPolicy.enabled &&
          this.defaultProxyPolicy.strictMode !== false,
        );
        resolveStart({
          flowId,
          providerId,
          url: event.url,
          ...(event.launchUrl ? { launchUrl: event.launchUrl } : {}),
          ...(event.instructions ? { instructions: event.instructions } : {}),
          ...(proxyUrl ? { proxyUrl } : {}),
          ...(strictProxy ? { strictProxy: true } : {}),
        });
      } else if (event.method === "input") {
        flow.inputRequestId = event.id;
        flow.resolveActivity();
      }
    });
    flow.timeout = setTimeout(() => {
      if (!flow.completed) {
        flow.error = new Error("OMP login timed out");
        rejectStart(flow.error);
        flow.resolveActivity();
      }
      this.deleteLoginFlow(flowId);
    }, 600_000);
    flow.loginPromise = runtimeSession
      .login(providerId)
      .then(() => {
        // Closing a cancelled runtime can resolve its outstanding login request.
        if (flow.error || this.loginFlows.get(flowId) !== flow) return;
        flow.completed = true;
        if (!flow.inputRequestId) {
          rejectStart(new Error("OMP login completed without an authorization URL"));
        }
        flow.inputRequestId = undefined;
        return undefined;
      })
      .catch((error) => {
        flow.error = error instanceof Error ? error : new Error(String(error));
        rejectStart(flow.error);
      })
      .finally(async () => {
        flow.resolveActivity();
        await runtimeSession.close().catch(() => undefined);
        if (flow.completed && onCompleted) {
          try {
            await onCompleted(flowId);
          } catch (error) {
            // Credentials are already saved; a catalog failure is not an OAuth failure.
            this.logger.error({ err: error, providerId }, "Failed to refresh after OMP login");
          }
        }
      });
    this.loginFlows.set(flowId, flow);
    try {
      return await Promise.race([
        waitForStart,
        delay(30_000).then(() => {
          throw new Error("Timed out waiting for OMP authorization URL");
        }),
      ]);
    } catch (error) {
      this.deleteLoginFlow(flowId);
      throw error;
    }
  }

  async finishOmpProviderLogin(flowId: string, input?: string): Promise<OmpProviderManagement> {
    const flow = this.loginFlows.get(flowId);
    if (!flow) {
      throw new Error("OMP login flow is no longer active");
    }
    if (!flow.completed && !flow.error && !flow.inputRequestId) {
      await flow.waitForActivity;
    }
    if (flow.error) {
      this.deleteLoginFlow(flowId);
      throw flow.error;
    }
    if (flow.inputRequestId) {
      const value = input?.trim();
      if (!value) {
        throw new OmpProviderLoginInputRequiredError();
      }
      flow.runtimeSession.respondToExtensionUiRequest(flow.inputRequestId, {
        value,
      });
      flow.inputRequestId = undefined;
    }
    await flow.loginPromise;
    if (flow.error) {
      this.deleteLoginFlow(flowId);
      throw flow.error;
    }
    this.deleteLoginFlow(flowId);
    return await this.getOmpProviderManagement();
  }
  async cancelOmpProviderLogin(flowId: string): Promise<boolean> {
    const flow = this.loginFlows.get(flowId);
    if (!flow || flow.completed) return false;
    this.loginFlows.delete(flowId);
    clearTimeout(flow.timeout);
    flow.unsubscribe();
    flow.error = new Error("OMP login cancelled");
    flow.resolveActivity();
    await flow.runtimeSession.close();
    return true;
  }
  async logoutOmpProvider(
    providerId: string,
    credentialId?: number,
  ): Promise<OmpProviderManagement> {
    const env = { ...process.env, ...this.runtimeSettings?.env };
    const { agentDb } = resolveOmpDiagnosticPaths(env);
    const changed =
      credentialId === undefined
        ? disableStoredOmpProviderCredentials(agentDb, providerId)
        : disableStoredOmpCredential(agentDb, providerId, credentialId);
    if (changed === 0) {
      if (credentialId !== undefined) {
        throw new Error(`No active OAuth credential ${credentialId} found for ${providerId}`);
      }
      throw new Error(
        `No stored credentials found for ${providerId}; remove environment or config credentials at their source`,
      );
    }
    if (providerId === "openai-codex") {
      this.quotaManagedFetch.evict({
        provider: providerId,
        ...(credentialId !== undefined && { accountKey: `openai-codex:cred:${credentialId}` }),
      });
      this.codexQuotaState.retainAccounts(
        new Set(
          readStoredOmpOAuthAccountCredentials(agentDb, providerId).map((account) =>
            quotaAccountKey(agentDb, account),
          ),
        ),
      );
    }
    return await this.getOmpProviderManagement();
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    try {
      if (this.runtime instanceof OmpSdkRuntime) {
        const installation = await this.runtime.getInstallation();
        const paths = resolveOmpDiagnosticPaths({
          ...process.env,
          ...this.runtimeSettings?.env,
        });
        return {
          diagnostic: formatProviderDiagnostic("Oh My Pi (OMP)", [
            { label: "Backend", value: "Node SDK" },
            { label: "SDK package", value: installation.root },
            { label: "Version", value: installation.version },
            { label: "SDK entry", value: installation.sdkEntry },
            { label: "RPC entry", value: installation.rpcEntry },
            { label: "Node runtime", value: `${process.versions.node} (${process.execPath})` },
            { label: "Active profile", value: paths.profile },
            { label: "Config root", value: paths.configRoot },
            { label: "Agent directory", value: paths.agentDir },
            {
              label: "Agent database",
              value: `${paths.agentDb} (${existsSync(paths.agentDb) ? "found" : "not found"})`,
            },
            { label: "XDG data root", value: paths.xdgDataRoot },
            { label: "XDG state root", value: paths.xdgStateRoot },
            { label: "XDG cache root", value: paths.xdgCacheRoot },
            { label: "Statistics", value: "Existing native index (no CLI refresh)" },
          ]),
        };
      }
      const launch = await this.resolveOmpLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      const binaryRows = await buildBinaryDiagnosticRows(launch, availability, {
        versionCommand: {
          command: availability.resolvedPath ?? launch.command,
          args: [...launch.args, "--version"],
          env: this.runtimeSettings?.env,
        },
      });
      const version = binaryRows.find((row) => row.label === "Version")?.value ?? "unknown";
      const env = { ...process.env, ...this.runtimeSettings?.env };
      const paths = resolveOmpDiagnosticPaths(env);
      const bunVersion =
        (process.versions as NodeJS.ProcessVersions & { bun?: string }).bun ?? "unavailable";

      return {
        diagnostic: formatProviderDiagnostic("Oh My Pi (OMP)", [
          ...(await buildCommandResolutionDiagnosticRows(launch, {
            knownBinaryNames: ["omp", launch.command],
            pathValue: env.PATH ?? env.Path,
          })),
          ...binaryRows,
          { label: "Version support", value: formatOmpVersionSupport(version) },
          { label: "Active profile", value: paths.profile },
          { label: "Config root", value: paths.configRoot },
          { label: "Agent directory", value: paths.agentDir },
          {
            label: "Agent database",
            value: `${paths.agentDb} (${existsSync(paths.agentDb) ? "found" : "not found"})`,
          },
          { label: "XDG data root", value: paths.xdgDataRoot },
          { label: "XDG state root", value: paths.xdgStateRoot },
          { label: "XDG cache root", value: paths.xdgCacheRoot },
          {
            label: "Bun runtime",
            value: `${bunVersion}; npm-installed OMP requires Bun >= 1.3.14`,
          },
        ]),
      };
    } catch (error) {
      this.logger.debug({ err: error }, "OMP diagnostic lookup failed");
      return {
        diagnostic: formatProviderDiagnosticError("Oh My Pi (OMP)", error),
      };
    }
  }

  async shutdown(): Promise<void> {
    this.commandProbesStopped = true;
    for (const controller of this.commandProbeControllers) {
      controller.abort(new Error("OMP provider is shutting down"));
    }
    await this.commandProbeQueue;
    const retirements = this.retireCommandProbes();
    const flows = [...this.loginFlows.values()];
    this.loginFlows.clear();
    for (const flow of flows) {
      clearTimeout(flow.timeout);
      flow.unsubscribe();
    }
    const results = await Promise.allSettled([
      retirements,
      ...flows.map((flow) => flow.runtimeSession.close()),
    ]);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, "OMP provider shutdown could not retire all runtimes");
  }

  private deleteLoginFlow(flowId: string): void {
    const flow = this.loginFlows.get(flowId);
    if (!flow) return;
    this.loginFlows.delete(flowId);
    clearTimeout(flow.timeout);
    flow.unsubscribe();
    void flow.runtimeSession.close().catch(() => undefined);
  }

  private resolveModelsConfigPath(): string {
    return resolveOmpModelsConfigPath({ ...process.env, ...this.runtimeSettings?.env });
  }

  private resolveLaunchMode(modeId: string | undefined): {
    modeId: string;
    extraArgs: string[];
  } {
    return resolveOmpLaunchMode(modeId, this.modelRoleParams);
  }

  private async resolveOmpLaunch(): Promise<ResolvedProviderLaunch> {
    return resolveProviderLaunch({
      commandConfig: this.runtimeSettings?.command,
      defaultBinary: DEFAULT_OMP_BINARY,
    });
  }
}
