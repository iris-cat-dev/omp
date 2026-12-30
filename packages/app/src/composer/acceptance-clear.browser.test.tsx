import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as Reanimated from "react-native-reanimated";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComposerAcceptanceFixture,
  composerAcceptanceAttachments as initialAttachments,
  composerAcceptanceFile as file,
} from "./acceptance-clear.fixture";
import { browserAfterPaintScheduler } from "./after-paint-publication";
import type { AgentInputDraft } from "./draft/input-draft";
import type { ComposerSendStatus, MessagePayload } from "./types";
import type { UserComposerAttachment } from "@/attachments/types";
import {
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { MessageSendStatusDivider } from "@/components/message-divider";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { i18n } from "@/i18n/i18next";
import { createUserMessage } from "@/types/stream";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import type {
  AgentComposerPredictionOptions,
  AgentStreamEventPayload,
  SessionOutboundMessage,
} from "@omp-desktop/protocol/messages";
import type * as DesktopHost from "@/desktop/host";
import type * as ForgeSearchQuery from "@/git/use-forge-search-query";

const { storage, reevaluateQueue, sendSettings, host, preferenceListeners } = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  reevaluateQueue: vi.fn(),
  sendSettings: {
    sendBehavior: "interrupt" as "interrupt" | "steer" | "queue",
    composerPrediction: false,
    antigravityComposerPrediction: false,
  },
  preferenceListeners: new Set<() => void>(),
  host: { client: null as DaemonClient | null, desktop: false },
}));

// Only platform/configuration boundaries are controlled. Composer, MessageInput,
// the DOM text editor, draft hook/store, publication and acceptance logic are real.
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: async (key: string) => {
      storage.delete(key);
    },
  },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, text: string) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  },
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // The hoisted factory runs before static imports initialize this platform boundary.
  const { View } = await import("react-native");
  return { ...actual, default: { ...actual.default, View } };
});
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => host.client,
  useHostRuntimeIsConnected: () => host.client !== null,
  getHostRuntimeStore: () => ({ reevaluateQueuedAgentMessages: reevaluateQueue }),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
vi.mock("@/desktop/host", async (importOriginal) => {
  const actual = await importOriginal<typeof DesktopHost>();
  return { ...actual, isElectronRuntime: () => host.desktop };
});
vi.mock("@/hooks/use-settings", () => {
  const subscribe = (listener: () => void) => {
    preferenceListeners.add(listener);
    return () => preferenceListeners.delete(listener);
  };
  return {
    useAppSettings: () => ({
      settings: {
        sendBehavior: sendSettings.sendBehavior,
        composerPrediction: React.useSyncExternalStore(
          subscribe,
          () => sendSettings.composerPrediction,
        ),
        antigravityComposerPrediction: React.useSyncExternalStore(
          subscribe,
          () => sendSettings.antigravityComposerPrediction,
        ),
      },
    }),
  };
});
vi.mock("@/hooks/use-keyboard-shift-style", () => ({
  useKeyboardShiftStyle: () => ({ style: {} }),
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({ useKeyboardActionHandler: () => {} }));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), show: vi.fn() }),
}));
vi.mock("@/hooks/use-image-attachment-picker", () => ({
  useImageAttachmentPicker: () => ({ pickImages: async () => null }),
}));
vi.mock("@/hooks/use-file-picker", () => ({
  useFilePicker: () => ({ pickFiles: async () => null }),
}));
vi.mock("@/hooks/use-agent-autocomplete", () => ({
  useAgentAutocomplete: () => ({
    isVisible: false,
    options: [],
    selectedIndex: 0,
    isLoading: false,
    onKeyPress: () => false,
    onSelectOption: () => {},
  }),
}));
vi.mock("@/git/use-status-query", () => ({ useCheckoutStatusQuery: () => ({ status: null }) }));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({ forge: "github" }),
}));
vi.mock("@/git/use-forge-search-query", async (importOriginal) => ({
  ...(await importOriginal<typeof ForgeSearchQuery>()),
  useForgeSearchQuery: () => ({ isFetching: false }),
}));
vi.mock("@/composer/github/auto-attach", () => ({
  useComposerGithubAutoAttach: () => ({
    isResolving: false,
    markGithubAttachmentRemoved: () => {},
  }),
}));
vi.mock("@/composer/agent-controls", () => ({
  AgentControls: () => null,
  DraftAgentControls: () => null,
}));
vi.mock("@/components/context-window-meter", () => ({ ContextWindowMeter: () => null }));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/visual-feedback/attachment-card", () => ({
  VisualFeedbackAttachmentPreview: () => null,
  VisualFeedbackAttachmentPill: () => null,
}));
vi.mock("@/hooks/use-agent-form-state", () => ({
  useAgentFormState: () => ({
    selectedServerId: null,
    selectedProvider: "omp",
    selectedModel: "",
    selectedMode: "",
    selectedThinkingOptionId: "",
    availableModels: [],
    modeOptions: [],
    workingDir: "",
  }),
}));
vi.mock("@/hooks/use-draft-agent-features", () => ({
  useDraftAgentFeatures: () => ({ features: [], metadataStatus: "ready" }),
}));

const serverId = "composer-acceptance-isolated-host";
const draftKey = (agentId: string) => `composer-acceptance:${agentId}`;
interface Submission {
  payload: MessagePayload;
  accept: () => void;
  reject: (error: Error) => void;
}
let submissions: Submission[];
let root: Root;
let container: HTMLDivElement;
let draft: AgentInputDraft;
let afterPaint: Set<() => void>;
function recordDraft(value: AgentInputDraft) {
  draft = value;
}
function submitMessage(payload: MessagePayload): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  submissions.push({ payload, accept: resolve, reject });
  return promise;
}

function Harness({
  agentId,
  directSend,
  liveAgentComposer,
  isPaneFocused,
  onBtwCommand,
}: {
  agentId: string;
  directSend?: boolean;
  liveAgentComposer?: boolean;
  isPaneFocused?: boolean;
  onBtwCommand?: (question: string) => boolean;
}) {
  const [sendStatus, setSendStatus] = useState<ComposerSendStatus | null>(null);
  return (
    <>
      {sendStatus ? <MessageSendStatusDivider status={sendStatus} /> : null}
      <ComposerAcceptanceFixture
        agentId={agentId}
        serverId={serverId}
        draftKey={draftKey(agentId)}
        cwd="/isolated"
        liveAgentComposer={liveAgentComposer}
        isPaneFocused={isPaneFocused}
        onDraft={recordDraft}
        onSubmitMessage={directSend ? undefined : submitMessage}
        onBtwCommand={onBtwCommand}
        onSendStatusChange={setSendStatus}
      />
    </>
  );
}
function textarea(): HTMLTextAreaElement {
  const input = container.querySelector("textarea");
  if (!input) throw new Error("Production MessageInput did not render its textarea");
  return input;
}
function seed(agentId: string, attachments: UserComposerAttachment[], text = "Earlier edit") {
  useDraftStore
    .getState()
    .saveDraftInput({ draftKey: draftKey(agentId), draft: { text, attachments } });
}
async function show(agentId = "agent-a") {
  await act(async () => {
    root.render(<Harness agentId={agentId} />);
  });
  expect(draft.isHydrated).toBe(true);
}
function edit(text: string) {
  const input = textarea();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!setter) throw new Error("Browser textarea setter unavailable");
  setter.call(input, text);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
}
function enter(ctrlKey = false) {
  textarea().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      ctrlKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}
function publishAfterPaint() {
  act(() => {
    const callbacks = [...afterPaint];
    afterPaint.clear();
    for (const callback of callbacks) callback();
  });
}
async function startSend(attachments = initialAttachments) {
  seed("agent-a", attachments);
  await show();
  act(() => {
    edit("Final DOM edit");
    enter();
  });
  expect(submissions).toHaveLength(1);
  expect(submissions[0]!.payload).toEqual({
    text: "Final DOM edit",
    attachments,
    cwd: "/isolated",
  });
  // Clearing cancels the final edit's pending publication as well as the visible input.
  expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toBeUndefined();
  expect(textarea().value).toBe("");
  expect(draft.attachments).toEqual([]);
  expect(container.querySelector('[data-testid="composer-file-attachment-pill"]')).toBeNull();
  expect(container.querySelector('[data-testid="composer-image-attachment-pill"]')).toBeNull();
}
async function accept() {
  await act(async () => {
    submissions[0]!.accept();
  });
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  storage.clear();
  sendSettings.sendBehavior = "interrupt";
  sendSettings.composerPrediction = false;
  sendSettings.antigravityComposerPrediction = false;
  host.client = null;
  host.desktop = false;
  submissions = [];
  afterPaint = new Set();
  // Keep the actual AfterPaintPublication; control only when the browser paints.
  vi.spyOn(browserAfterPaintScheduler, "schedule").mockImplementation((callback) => {
    afterPaint.add(callback);
    return () => {
      afterPaint.delete(callback);
    };
  });
  __setAttachmentStoreForTests({
    storageType: "inline-data",
    save: async () => {
      throw new Error("Unexpected fixture attachment write");
    },
    encodeBase64: async ({ attachment }) => attachment.storageKey,
    resolvePreviewUrl: async ({ attachment }) =>
      `data:${attachment.mimeType};base64,${attachment.storageKey}`,
    delete: async () => {},
    garbageCollect: async () => {},
  });
  useDraftStore.setState({
    drafts: {},
    createModalDraft: null,
    attachmentFocusRequestByDraftKey: {},
  });
  useSessionStore.setState({ sessions: {} });
  if (!i18n.isInitialized) await i18n.init();
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  resetWorkspaceAttachmentsStore();
  container.remove();
  __setAttachmentStoreForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "handles /btw locally during an active turn without rendering a /btw composer button (modified Enter: %s)",
  async (ctrlKey) => {
    sendSettings.sendBehavior = "steer";
    const agentId = "agent-a";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    store.applyAgentTurnLiveness(serverId, agentId, {
      type: "stream_open",
      turn: { turnId: "main-turn", startedAt: new Date() },
    });
    const onBtwCommand = vi.fn(() => true);
    await act(async () => root.render(<Harness agentId={agentId} onBtwCommand={onBtwCommand} />));

    expect(container.querySelector('[data-testid="agent-btw-open"]')).toBeNull();
    expect(container.textContent).not.toContain("/btw");

    act(() => {
      edit("/btw");
      enter(ctrlKey);
    });
    expect(onBtwCommand).toHaveBeenCalledExactlyOnceWith("");
    expect(textarea().value).toBe("");

    onBtwCommand.mockClear();
    act(() => {
      edit("/btw Why?");
      enter(ctrlKey);
    });
    expect(onBtwCommand).toHaveBeenCalledExactlyOnceWith("Why?");
    expect(submissions).toEqual([]);
    expect(
      useSessionStore.getState().sessions[serverId]?.queuedMessages.get(agentId) ?? [],
    ).toEqual([]);
    expect(textarea().value).toBe("");
  },
);

it("does not send or clear an unsupported draft /btw invocation", async () => {
  const agentId = "agent-a";
  seed(agentId, initialAttachments, "/btw Why?");
  await show(agentId);
  act(() => enter());

  expect(submissions).toEqual([]);
  expect(textarea().value).toBe("/btw Why?");
  expect(draft.attachments).toEqual(initialAttachments);
  await expect.element(page.getByText(i18n.t("agentBtw.unsupported"))).toBeVisible();
});

function fixtureAgent(now: Date): Agent {
  return {
    serverId,
    id: "agent-a",
    provider: "omp",
    status: "idle",
    activeTurn: null,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsReasoningStream: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "OMP conversation",
    cwd: "/isolated",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function teamFeatures(): Agent["features"] {
  return [
    {
      id: "workflow_mode",
      type: "select",
      label: "Workflow",
      value: "team",
      options: [{ id: "team", label: "Team" }],
    },
  ];
}

async function showActiveTeam(provider: "antigravity" | "omp") {
  sendSettings.sendBehavior = "queue";
  const send = Promise.withResolvers<void>();
  const stop = Promise.withResolvers<void>();
  const sendAgentMessage = vi.fn(() => send.promise);
  const cancelAgent = vi.fn(() => stop.promise);
  host.client = {
    sendAgentMessage,
    cancelAgent,
    directoryExists: async () => true,
    setAgentFeature: async () => {},
  } as unknown as DaemonClient;
  const now = new Date();
  const turn = { turnId: "lead-turn", startedAt: now };
  const agent: Agent = {
    ...fixtureAgent(now),
    provider,
    status: "running",
    activeTurn: turn,
    features: teamFeatures(),
  };
  const store = useSessionStore.getState();
  store.initializeSession(serverId, host.client);
  store.setAgents(serverId, new Map([[agent.id, agent]]));
  store.applyAgentTurnLiveness(serverId, agent.id, { type: "stream_open", turn });
  await act(async () => root.render(<Harness agentId={agent.id} directSend />));
  const session = () => useSessionStore.getState().sessions[serverId]!;
  return { agentId: agent.id, send, stop, sendAgentMessage, cancelAgent, session };
}

it("interrupts only the Antigravity Team lead and retains a refused send for manual retry", async () => {
  const { agentId, send, sendAgentMessage, cancelAgent, session } =
    await showActiveTeam("antigravity");
  act(() => edit("Replace this turn"));
  await expect
    .element(page.getByRole("button", { name: i18n.t("composer.input.sendAndInterrupt") }))
    .toBeVisible();
  await act(async () => enter());
  expect(sendAgentMessage).toHaveBeenCalledExactlyOnceWith(
    agentId,
    "Replace this turn",
    expect.objectContaining({ activeTurnBehavior: "interrupt" }),
  );
  expect(cancelAgent).not.toHaveBeenCalled();
  const [message] = session().agentStreamHead.get(agentId)!;
  expect(message).toMatchObject({ kind: "user_message", text: "Replace this turn" });
  expect(message).not.toHaveProperty("turnId");
  const interrupting = page.getByText(i18n.t("composer.cancel.interruptingTeamLead"));
  await expect.element(interrupting).toBeVisible();
  await expect
    .element(page.getByText(i18n.t("composer.cancel.waitingForCleanup")))
    .not.toBeInTheDocument();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    send.reject(
      Object.assign(new Error("Still running"), { code: "team_lead_cancellation_unacknowledged" }),
    );
  });
  await expect.element(interrupting).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(i18n.t("composer.cancel.teamLeadMessageRetained"));
  await expect
    .element(page.getByText(i18n.t("composer.cancel.recoverRuntime")))
    .not.toBeInTheDocument();
  expect(textarea().value).toBe("Replace this turn");
  expect(session().queuedMessages.get(agentId) ?? []).toEqual([]);
  expect(session().agentStreamHead.get(agentId) ?? []).toEqual([]);
});

it("keeps full cleanup and recovery for an explicit Antigravity Team Stop", async () => {
  const { agentId, stop, cancelAgent, sendAgentMessage } = await showActiveTeam("antigravity");
  const button = page.getByRole("button", { name: i18n.t("composer.cancel.stopAgent") });
  await act(async () => button.click());
  expect(cancelAgent).toHaveBeenCalledExactlyOnceWith(agentId);
  expect(sendAgentMessage).not.toHaveBeenCalled();
  const cleanup = page.getByText(i18n.t("composer.cancel.waitingForCleanup"));
  await expect.element(cleanup).toBeVisible();
  await expect
    .element(page.getByText(i18n.t("composer.cancel.interruptingTeamLead")))
    .not.toBeInTheDocument();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    stop.reject(
      Object.assign(new Error("Still running"), { code: "agent_cancellation_unacknowledged" }),
    );
  });
  await expect.element(cleanup).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(i18n.t("composer.cancel.taskNotStopped"));
  await expect.element(page.getByText(i18n.t("composer.cancel.recoverRuntime"))).toBeVisible();
});

it("steers an active OMP Team turn instead of queueing or interrupting", async () => {
  const { agentId, send, sendAgentMessage, session } = await showActiveTeam("omp");
  act(() => edit("Keep going"));
  await expect
    .element(page.getByRole("button", { name: i18n.t("composer.input.sendAndSteer") }))
    .toBeVisible();
  await act(async () => enter());
  expect(sendAgentMessage).toHaveBeenCalledExactlyOnceWith(
    agentId,
    "Keep going",
    expect.objectContaining({ activeTurnBehavior: "steer" }),
  );
  expect(session().agentStreamHead.get(agentId)).toMatchObject([{ turnId: "lead-turn" }]);
  expect(session().queuedMessages.get(agentId) ?? []).toEqual([]);
  await act(async () => send.resolve());
});

it("switches from Stop to normal Enter while the last message is still unconfirmed", async () => {
  sendSettings.sendBehavior = "steer";
  const agentId = "agent-a";
  const clientMessageId = "planning-request";
  const now = new Date();
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null as unknown as DaemonClient);
  store.beginAgentMessageSubmission(
    serverId,
    agentId,
    createUserMessage({ clientMessageId, text: "Draft a plan", timestamp: now }),
  );
  store.acceptAgentMessageSubmission(serverId, agentId, clientMessageId);
  store.applyAgentTurnLiveness(serverId, agentId, {
    type: "stream_open",
    turn: { turnId: "plan-turn", startedAt: now },
  });
  await show(agentId);
  const stop = page.getByRole("button", { name: i18n.t("composer.cancel.stopAgent") });
  await expect.element(stop).toBeVisible();

  act(() => edit("Add rollback steps"));
  const steer = page.getByRole("button", { name: i18n.t("composer.input.sendAndSteer") });
  await expect.element(steer).toBeVisible();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  act(() => {
    edit("");
    store.applyAgentTurnLiveness(serverId, agentId, [
      { type: "stream_close", turnId: "plan-turn", outcome: "completed" },
      { type: "snapshot", activeTurn: null },
    ]);
  });
  act(() => vi.advanceTimersByTime(500));
  vi.useRealTimers();
  await expect.element(stop).not.toBeInTheDocument();
  const waiting = page.getByText(i18n.t("composer.input.waitingForMessageConfirmation"));
  await expect.element(waiting).toBeVisible();
  act(() => edit("Add rollback steps"));
  await expect
    .element(page.getByRole("button", { name: i18n.t("composer.input.sendMessage") }))
    .toBeVisible();
  await expect.element(steer).not.toBeInTheDocument();

  await act(async () => {
    await userEvent.click(textarea());
    await userEvent.keyboard("{Enter}");
  });
  expect(submissions).toMatchObject([{ payload: { text: "Add rollback steps" } }]);
  await accept();
  act(() => {
    store.setAgentStreamState(serverId, agentId, {
      acknowledgedClientMessageIds: [clientMessageId],
    });
  });
  await expect.element(waiting).not.toBeInTheDocument();
});

it("prepares an unloaded conversation only when edited and shows restoration while sending", async () => {
  const agentId = "agent-a";
  const preparation = Promise.withResolvers<void>();
  const send = Promise.withResolvers<void>();
  const prepareAgentRuntime = vi.fn(() => preparation.promise);
  const sendAgentMessage = vi.fn(() => send.promise);
  host.client = {
    prepareAgentRuntime,
    sendAgentMessage,
    directoryExists: async () => true,
    setAgentFeature: async () => {
      await preparation.promise;
    },
  } as unknown as DaemonClient;
  const store = useSessionStore.getState();
  const now = new Date();
  const cold = {
    serverId,
    id: agentId,
    provider: "omp",
    status: "closed",
    activeTurn: null,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsReasoningStream: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Old conversation",
    cwd: "/isolated",
    model: null,
    parentAgentId: null,
    labels: {},
    runtimeRetention: {
      state: "unloaded",
      reasons: [],
      recoverable: true,
      canUnload: false,
      idleSince: null,
    },
  } satisfies Agent;
  store.initializeSession(serverId, host.client);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: null,
    features: { agentRuntimePreparation: true, canonicalSubmittedPrompts: true },
  });
  store.setAgents(serverId, new Map([[agentId, cold]]));
  seed(agentId, [], "Saved draft");
  await act(async () => root.render(<Harness agentId={agentId} directSend />));

  const divider = page.getByTestId("agent-send-status-divider");
  const restoring = divider.getByText(i18n.t("composer.input.restoringConversation"));
  expect(textarea().value).toBe("Saved draft");
  expect(prepareAgentRuntime).not.toHaveBeenCalled();
  await act(async () => userEvent.click(textarea()));
  expect(prepareAgentRuntime).not.toHaveBeenCalled();
  act(() => edit("Continue"));
  act(() => edit("Continue this conversation"));
  expect(prepareAgentRuntime.mock.calls).toHaveLength(1);
  await expect.element(restoring).not.toBeInTheDocument();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  act(() => enter());
  act(() => vi.advanceTimersByTime(499));
  expect(container.querySelector('[data-testid="agent-send-status-divider"]')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  vi.useRealTimers();
  await expect.element(restoring).toBeVisible();
  expect(sendAgentMessage).not.toHaveBeenCalled();
  await act(async () => {
    store.setAgents(
      serverId,
      new Map([[agentId, { ...cold, status: "idle", runtimeRetention: undefined }]]),
    );
    preparation.resolve();
  });
  await expect.element(restoring).not.toBeInTheDocument();
  const waiting = divider.getByText(i18n.t("composer.input.waitingForMessageConfirmation"));
  await expect.element(waiting).toBeVisible();
  await act(async () => {
    const submission = useSessionStore
      .getState()
      .sessions[serverId]!.messageSubmissions.get(agentId)![0]!;
    store.setAgentStreamState(serverId, agentId, {
      acknowledgedClientMessageIds: [submission.clientMessageId],
    });
    send.resolve();
  });
  await expect.element(divider).not.toBeInTheDocument();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    edit("Quick follow-up");
    enter();
  });
  act(() => vi.advanceTimersByTime(499));
  expect(container.querySelector('[data-testid="agent-send-status-divider"]')).toBeNull();
  act(() => {
    const submission = useSessionStore
      .getState()
      .sessions[serverId]!.messageSubmissions.get(agentId)!
      .at(-1)!;
    store.setAgentStreamState(serverId, agentId, {
      acknowledgedClientMessageIds: [submission.clientMessageId],
    });
  });
  act(() => vi.advanceTimersByTime(1));
  vi.useRealTimers();
  await expect.element(divider).not.toBeInTheDocument();
});

describe("Composer parent acceptance and deferred draft publication", () => {
  it.each(["accepted", "rejected", "rejected after a new reference"] as const)(
    "clears previous conversations immediately and reconciles the draft when %s",
    async (outcome) => {
      const scopeKey = draftKey("agent-a");
      const history = ["Design", "Pose", "Lighting"].map((title) => ({
        kind: "chat_history" as const,
        id: `chat_history:${title}`,
        attachment: {
          type: "text" as const,
          mimeType: "text/plain" as const,
          contextKind: "chat_history" as const,
          title,
          text: `Notes on ${title}`,
        },
        source: { serverId, agentId: title },
      }));
      const store = useWorkspaceAttachmentsStore.getState();
      store.setWorkspaceAttachments({ scopeKey, attachments: history });
      seed("agent-a", initialAttachments);
      await show();
      const pills = () =>
        container.querySelectorAll('[data-testid="composer-chat-history-attachment-pill"]');
      expect(pills()).toHaveLength(3);
      act(() => enter());
      expect(submissions[0]?.payload.attachments).toEqual([...initialAttachments, ...history]);
      expect(container.querySelector('[data-testid="composer-attachment-tray"]')).toBeNull();

      if (outcome !== "rejected") {
        // A fresh reference to the same conversation belongs to the next message.
        act(() => store.addWorkspaceAttachment({ scopeKey, attachment: { ...history[0]! } }));
        expect(pills()).toHaveLength(1);
        if (outcome === "accepted") {
          await accept();
        } else {
          vi.spyOn(console, "error").mockImplementation(() => {});
          await act(async () => submissions[0]!.reject(new Error("Send failed")));
          expect(textarea().value).toBe("");
          expect(draft.attachments).toEqual([]);
        }
        expect(pills()).toHaveLength(1);
        expect(pills()[0]?.textContent).toContain("Design");
      } else {
        vi.spyOn(console, "error").mockImplementation(() => {});
        await act(async () => submissions[0]!.reject(new Error("Send failed")));
        expect(textarea().value).toBe("Earlier edit");
        expect(pills()).toHaveLength(3);
        act(() => enter());
        expect(submissions[1]?.payload.attachments).toEqual([...initialAttachments, ...history]);
        await act(async () => submissions[1]!.accept());
      }
    },
  );

  it.each<{ name: string; attachments: UserComposerAttachment[] }>([
    { name: "images and uploaded files", attachments: initialAttachments },
    { name: "an empty attachment array", attachments: [] },
  ])(
    "clears $name and live text before acceptance without a delayed edit reviving the sent draft",
    async ({ attachments }) => {
      await startSend(attachments);
      publishAfterPaint();
      expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toBeUndefined();
      expect(textarea().value).toBe("");
      await accept();
      publishAfterPaint();
      expect(textarea().value).toBe("");
      expect(draft.attachments).toEqual([]);
      expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toBeUndefined();
      await act(async () => {
        await userEvent.click(textarea());
        await userEvent.keyboard("{Enter}");
      });
      expect(submissions).toHaveLength(1);
    },
  );

  it.each([false, true])(
    "preserves a real new DOM edit (already published: %s)",
    async (published) => {
      await startSend();
      publishAfterPaint();
      act(() => edit("The next message"));
      expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toBeUndefined();
      if (published) publishAfterPaint();
      await accept();
      expect(textarea().value).toBe("The next message");
      expect(draft.attachments).toEqual([]);
      publishAfterPaint();
      expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toEqual({
        text: "The next message",
        attachments: [],
      });
    },
  );

  it.each(["accepted", "rejected"] as const)(
    "preserves attachment-only edits after the previous send is %s",
    async (outcome) => {
      await startSend();
      publishAfterPaint();
      const next: UserComposerAttachment[] = [{ kind: "directory", path: "/new" }];
      act(() => draft.setAttachments(next));
      vi.spyOn(console, "error").mockImplementation(() => {});
      if (outcome === "accepted") await accept();
      else {
        await act(async () => {
          submissions[0]!.reject(new Error("Parent rejected submission"));
        });
      }
      expect(textarea().value).toBe("");
      expect(draft.attachments).toEqual(next);
      expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toEqual({
        text: "",
        attachments: next,
      });
    },
  );

  it("does not clear either draft after the Composer changes target", async () => {
    await startSend();
    publishAfterPaint();
    seed("agent-b", [file], "Other target draft");
    await show("agent-b");
    await accept();
    expect(textarea().value).toBe("Other target draft");
    expect(draft.attachments).toEqual([file]);
    expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toBeUndefined();
    expect(useDraftStore.getState().getDraftInput(draftKey("agent-b"))).toEqual({
      text: "Other target draft",
      attachments: [file],
    });
  });

  it("retains text, images and files on rejection and retries only when requested", async () => {
    await startSend();
    publishAfterPaint();
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => {
      submissions[0]!.reject(new Error("Parent rejected submission"));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Parent rejected submission",
    );
    expect(errorLog).toHaveBeenCalled();
    expect(textarea().value).toBe("Final DOM edit");
    expect(draft.attachments).toEqual(initialAttachments);
    publishAfterPaint();
    expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toEqual({
      text: "Final DOM edit",
      attachments: initialAttachments,
    });
    expect(submissions).toHaveLength(1);
    await act(async () => {
      await userEvent.click(textarea());
      await userEvent.keyboard("{Enter}");
    });
    expect(submissions).toHaveLength(2);
    expect(submissions[1]!.payload).toEqual(submissions[0]!.payload);
    await act(async () => {
      submissions[1]!.accept();
    });
    expect(textarea().value).toBe("");
    expect(draft.attachments).toEqual([]);
  });

  it("does not restore the submitted payload over a new draft on rejection", async () => {
    await startSend();
    publishAfterPaint();
    act(() => {
      edit("New draft after send");
      draft.setAttachments([file]);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => {
      submissions[0]!.reject(new Error("Parent rejected submission"));
    });
    expect(textarea().value).toBe("New draft after send");
    expect(draft.attachments).toEqual([file]);
    publishAfterPaint();
    expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))).toEqual({
      text: "New draft after send",
      attachments: [file],
    });
  });
});

function setPredictionEnabled(enabled: boolean, provider: "omp" | "antigravity" = "omp") {
  if (provider === "antigravity") sendSettings.antigravityComposerPrediction = enabled;
  else sendSettings.composerPrediction = enabled;
  for (const notify of preferenceListeners) notify();
}

function predictionHost({
  supportsCurrentTurn = true,
  provider = "omp",
  team = false,
  labels = {},
}: {
  supportsCurrentTurn?: boolean;
  provider?: "omp" | "antigravity";
  team?: boolean;
  labels?: Agent["labels"];
} = {}) {
  const listeners = new Map<string, Set<(message: SessionOutboundMessage) => void>>();
  const connectionListeners = new Set<() => void>();
  const responses: ((text: string | null) => void)[] = [];
  const available = new Map<string, string>();
  const results = new Map<string, Promise<string | null>>();
  let nextDelivery: Promise<void> | undefined;
  const generate = vi.fn(() => {
    const { promise, resolve } = Promise.withResolvers<string | null>();
    responses.push(resolve);
    return promise;
  });
  const predict = vi.fn(async (agentId: string, options: AgentComposerPredictionOptions = {}) => {
    const delivery = nextDelivery;
    nextDelivery = undefined;
    const turnId = available.get(agentId);
    if (!turnId || turnId === options.excludeTurnId) return null;
    if (options.turnId !== undefined && turnId !== options.turnId) return null;
    const key = `${agentId}:${turnId}`;
    let result = results.get(key);
    if (!result) results.set(key, (result = generate()));
    const text = await result;
    const response = available.get(agentId) === turnId ? { turnId, text } : null;
    // The host can no longer revoke a response once it is on the wire.
    if (delivery) await delivery;
    return response;
  });
  const client = {
    isConnected: true,
    supportsCurrentComposerPrediction: () => supportsCurrentTurn,
    predictAgentNextMessage: predict,
    on(type: string, listener: (message: SessionOutboundMessage) => void) {
      let matching = listeners.get(type);
      if (!matching) listeners.set(type, (matching = new Set()));
      matching.add(listener);
      return () => matching.delete(listener);
    },
    subscribeConnectionStatus(listener: () => void) {
      connectionListeners.add(listener);
      listener();
      return () => connectionListeners.delete(listener);
    },
  };
  host.client = client as unknown as DaemonClient;
  host.desktop = true;
  const store = useSessionStore.getState();
  store.initializeSession(serverId, host.client);
  const now = new Date();
  const agent = { ...fixtureAgent(now), provider, labels, features: team ? teamFeatures() : [] };
  store.setAgents(
    serverId,
    new Map([
      [agent.id, agent],
      ["agent-b", { ...agent, id: "agent-b" }],
    ]),
  );
  function emit(message: SessionOutboundMessage) {
    for (const handle of listeners.get(message.type) ?? []) handle(message);
  }
  function stream(event: AgentStreamEventPayload, agentId = agent.id) {
    if (event.type === "turn_completed" && event.turnId && event.composerPrediction) {
      available.set(agentId, event.turnId);
    } else if (
      event.type === "turn_started" ||
      event.type === "turn_failed" ||
      event.type === "turn_canceled" ||
      event.type === "thread_started" ||
      (event.type === "timeline" &&
        (event.item.type === "compaction" || event.item.type === "system_notice"))
    ) {
      available.delete(agentId);
    }
    emit({ type: "agent_stream", payload: { agentId, event, timestamp: now.toISOString() } });
  }
  return {
    predict,
    generate,
    delayNextDelivery() {
      const { promise, resolve } = Promise.withResolvers<void>();
      nextDelivery = promise;
      return resolve;
    },
    forget: (agentId: string) => available.delete(agentId),
    completeSilently(turnId: string, agentId = agent.id) {
      available.set(agentId, turnId);
    },
    stream,
    complete(turnId: string, agentId = agent.id) {
      stream({ type: "turn_completed", provider, turnId, composerPrediction: true }, agentId);
    },
    connect(connected: boolean) {
      client.isConnected = connected;
      for (const listener of connectionListeners) listener();
    },
    rewind(agentId: string) {
      available.delete(agentId);
      emit({
        type: "agent.rewind.response",
        payload: { requestId: "rewind", agentId, ok: true, error: null },
      });
    },
    respond(text: string | null) {
      const next = responses.shift();
      if (!next) throw new Error("No prediction request to resolve");
      next(text);
    },
  };
}

const predictionGhost = () => page.getByTestId("composer-prediction");

describe("Composer next-message prediction", () => {
  it.each([
    { provider: "omp", team: false, key: "Tab" },
    { provider: "omp", team: false, key: "ArrowRight" },
    { provider: "antigravity", team: false, key: "Tab" },
    { provider: "antigravity", team: true, key: "ArrowRight" },
  ] as const)(
    "accepts $provider suggestions with $key without sending (Team lead: $team)",
    async ({ provider, team, key }) => {
      const fixture = predictionHost({ provider, team });
      setPredictionEnabled(true, provider);
      await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
      expect(fixture.generate).not.toHaveBeenCalled();
      const suggestion = "Please include a timeline.\nList any risks.\nShow the test command.";
      await act(async () => {
        fixture.complete("finished");
        fixture.complete("finished");
        fixture.respond(suggestion);
      });
      expect(fixture.generate).toHaveBeenCalledOnce();
      await expect.element(predictionGhost()).toBeVisible();
      expect(textarea().value).toBe("");
      expect(submissions).toHaveLength(0);
      await act(async () => {
        textarea().focus();
        edit("Please");
        textarea().setSelectionRange(6, 6);
        textarea().dispatchEvent(new Event("selectionchange"));
      });
      expect(predictionGhost().element().lastElementChild?.textContent).toBe(suggestion.slice(6));
      await act(async () => {
        textarea().setSelectionRange(0, 1);
        textarea().dispatchEvent(new Event("selectionchange"));
      });
      await expect.element(predictionGhost()).not.toBeInTheDocument();
      await act(async () => {
        textarea().setSelectionRange(6, 6);
        textarea().dispatchEvent(new Event("selectionchange"));
        textarea().dispatchEvent(
          new KeyboardEvent("keydown", { key, shiftKey: true, bubbles: true }),
        );
      });
      expect(textarea().value).toBe("Please");
      await act(async () => userEvent.keyboard(`{${key}}`));
      expect(textarea().value).toBe(suggestion);
      expect(textarea().selectionStart).toBe(suggestion.length);
      await expect.element(predictionGhost()).not.toBeInTheDocument();
      publishAfterPaint();
      expect(useDraftStore.getState().getDraftInput(draftKey("agent-a"))?.text).toBe(suggestion);
      expect(submissions).toHaveLength(0);
    },
  );

  it("restores Antigravity suggestions on opt-in and clears them on the next turn", async () => {
    const fixture = predictionHost({ provider: "antigravity" });
    setPredictionEnabled(true, "omp");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("missed"));
    expect(fixture.predict).not.toHaveBeenCalled();
    await act(async () => setPredictionEnabled(true, "antigravity"));
    await act(async () => fixture.respond("Recovered suggestion"));
    expect(predictionGhost().element().textContent).toBe("Recovered suggestion");
    act(() => fixture.stream({ type: "turn_started", provider: "antigravity", turnId: "next" }));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    expect(textarea().value).toBe("");
    await act(async () => setPredictionEnabled(false, "antigravity"));
    fixture.predict.mockClear();
    act(() => fixture.complete("after-opt-out"));
    expect(fixture.predict).not.toHaveBeenCalled();
  });

  it("never requests suggestions for an Antigravity Team worker", async () => {
    const fixture = predictionHost({
      provider: "antigravity",
      labels: { [TEAM_WORKER_LABEL]: "lead" },
    });
    setPredictionEnabled(true, "antigravity");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("worker-turn"));
    expect(fixture.predict).not.toHaveBeenCalled();
  });

  it("does not generate while opted out, composing, or using a nonempty draft or attachments", async () => {
    const fixture = predictionHost();
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("opted-out"));
    expect(fixture.generate).not.toHaveBeenCalled();
    await act(async () => setPredictionEnabled(true));
    await act(async () => fixture.respond(null));
    fixture.predict.mockClear();
    fixture.generate.mockClear();
    act(() => {
      fixture.stream({ type: "turn_completed", provider: "omp", turnId: "unmarked" });
      fixture.stream({ type: "turn_completed", provider: "omp", composerPrediction: true });
      fixture.stream({
        type: "turn_completed",
        provider: "claude",
        turnId: "wrong",
        composerPrediction: true,
      });
      fixture.stream(
        { type: "turn_completed", provider: "omp", turnId: "other", composerPrediction: true },
        "agent-b",
      );
      textarea().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      fixture.complete("while-composing");
      textarea().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      edit(" ");
      fixture.complete("whitespace-draft");
      edit("");
      draft.setAttachments([file]);
    });
    act(() => fixture.complete("attachment-only"));
    expect(fixture.predict).not.toHaveBeenCalled();
    act(() => draft.setAttachments([]));
    await act(async () => {
      fixture.complete("new");
      fixture.respond(null);
    });
    expect(fixture.generate).toHaveBeenCalledOnce();
    await expect.element(predictionGhost()).not.toBeInTheDocument();
  });

  it("discards stale predictions across edits, new turns, reconnect, and opt-out", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => {
      fixture.complete("before-edit");
      edit("a");
      edit("");
      fixture.respond("An obsolete edit");
    });
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => {
      fixture.complete("old-turn");
      fixture.stream({ type: "turn_started", provider: "omp", turnId: "next-turn" });
      fixture.respond("An obsolete turn");
    });
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => {
      fixture.complete("pre-disconnect");
      fixture.connect(false);
      fixture.connect(true);
      fixture.respond("An obsolete connection");
    });
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => {
      fixture.complete("pre-disable");
      fixture.respond("A visible suggestion");
    });
    await expect.element(predictionGhost()).toBeVisible();
    act(() => setPredictionEnabled(false));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    expect(textarea().value).toBe("");
    expect(submissions).toHaveLength(0);
  });

  it("restores each conversation's suggestion and matching draft without generating again", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => {
      fixture.complete("turn-a");
      fixture.respond("Please explain A");
    });
    act(() => edit("Please"));
    publishAfterPaint();
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => {
      fixture.complete("turn-b", "agent-b");
      fixture.respond("Please explain B");
    });
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => {
      textarea().focus();
      await userEvent.keyboard("{End}");
    });
    await expect.element(predictionGhost()).toBeVisible();
    expect(predictionGhost().element().textContent).toBe("Please explain A");
    expect(textarea().value).toBe("Please");
    expect(fixture.generate).toHaveBeenCalledTimes(2);
    await act(async () => userEvent.keyboard("{Tab}"));
    expect(textarea().value).toBe("Please explain A");
    expect(submissions).toHaveLength(0);
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    expect(predictionGhost().element().textContent).toBe("Please explain B");
    expect(textarea().value).toBe("");
    expect(fixture.generate).toHaveBeenCalledTimes(2);
  });

  it.each(["extend", "switch again"])(
    "keeps a matching draft when I %s during revalidation",
    async (action) => {
      const fixture = predictionHost();
      setPredictionEnabled(true);
      await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
      await act(async () => {
        fixture.complete("turn-a");
        fixture.respond("Please explain A");
      });
      act(() => edit("Please"));
      publishAfterPaint();
      await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
      const deliver = fixture.delayNextDelivery();
      await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
      if (action === "extend") {
        act(() => edit("Please ex"));
        await expect.element(predictionGhost()).not.toBeInTheDocument();
      } else {
        await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
        await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
      }
      await act(async () => deliver());
      await act(async () => {
        textarea().focus();
        await userEvent.keyboard("{End}");
      });
      expect(textarea().value).toBe(action === "extend" ? "Please ex" : "Please");
      expect(predictionGhost().element().textContent).toBe("Please explain A");
      await act(async () => userEvent.keyboard("{Tab}"));
      expect(textarea().value).toBe("Please explain A");
      expect(submissions).toHaveLength(0);
      expect(fixture.generate).toHaveBeenCalledOnce();
    },
  );

  it("revalidates the known turn on older hosts without sending an unpinned request", async () => {
    const fixture = predictionHost({ supportsCurrentTurn: false });
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    expect(fixture.predict).not.toHaveBeenCalled();
    await act(async () => {
      fixture.complete("turn-a");
      fixture.respond("An older host");
    });
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    expect(predictionGhost().element().textContent).toBe("An older host");
    for (const [, options] of fixture.predict.mock.calls) {
      expect(options?.turnId).toBe("turn-a");
    }
    expect(fixture.generate).toHaveBeenCalledOnce();
  });

  it("retains in-flight results across unmounts without putting them in another editor", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness key="a" agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("pending-a"));
    await act(async () => root.render(<Harness key="b" agentId="agent-b" liveAgentComposer />));
    await act(async () => fixture.respond("A delayed suggestion"));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    expect(textarea().value).toBe("");
    await act(async () => root.render(<Harness key="a" agentId="agent-a" liveAgentComposer />));
    expect(predictionGhost().element().textContent).toBe("A delayed suggestion");
    expect(fixture.generate).toHaveBeenCalledTimes(1);
  });

  it("shares model generation when returning before the result arrives", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness key="a" agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("pending-a"));
    await act(async () => root.render(<Harness key="b" agentId="agent-b" liveAgentComposer />));
    await act(async () => root.render(<Harness key="a" agentId="agent-a" liveAgentComposer />));
    await act(async () => fixture.respond("One shared result"));
    expect(predictionGhost().element().textContent).toBe("One shared result");
    expect(fixture.generate).toHaveBeenCalledOnce();
  });

  it("ignores an already dispatched response when a newer completion was missed", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    const deliverOld = fixture.delayNextDelivery();
    act(() => fixture.complete("old-a"));
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    await act(async () => fixture.respond("Already on the wire"));
    fixture.completeSilently("new-a");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => deliverOld());
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => fixture.respond("Latest result"));
    expect(predictionGhost().element().textContent).toBe("Latest result");
  });

  it("recovers a missed completion after seeing the new turn start with an old request pending", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("old-a"));
    act(() => fixture.stream({ type: "turn_started", provider: "omp", turnId: "new-a" }));
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    fixture.completeSilently("new-a");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => fixture.respond("Obsolete result"));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => fixture.respond("Latest result"));
    expect(predictionGhost().element().textContent).toBe("Latest result");
    expect(fixture.generate).toHaveBeenCalledTimes(2);
  });

  it("keeps pane-hidden results and defers new suggestions until the pane is active", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => fixture.complete("before-blur"));
    await act(async () =>
      root.render(<Harness agentId="agent-a" liveAgentComposer isPaneFocused={false} />),
    );
    await act(async () => fixture.respond("Still belongs to A"));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    expect(predictionGhost().element().textContent).toBe("Still belongs to A");
    await act(async () =>
      root.render(<Harness agentId="agent-a" liveAgentComposer isPaneFocused={false} />),
    );
    act(() => fixture.complete("while-blurred"));
    expect(fixture.generate).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => fixture.respond("Generated on return"));
    expect(predictionGhost().element().textContent).toBe("Generated on return");
    expect(fixture.generate).toHaveBeenCalledTimes(2);
  });

  it("keeps a missed turn dismissed if the user edits before its ID arrives", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    fixture.completeSilently("missed-a");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => edit("My own draft"));
    act(() => edit(""));
    publishAfterPaint();
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => fixture.respond("Late suggestion"));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    expect(fixture.generate).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "recovers a missed completion, host result already cached: %s",
    async (cached) => {
      const fixture = predictionHost();
      setPredictionEnabled(true);
      await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
      await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
      fixture.completeSilently("missed-a");
      expect(fixture.generate).not.toHaveBeenCalled();
      if (cached) {
        const result = fixture.predict("agent-a");
        fixture.respond("Recovered suggestion");
        await result;
      }
      await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
      if (!cached) await act(async () => fixture.respond("Recovered suggestion"));
      expect(predictionGhost().element().textContent).toBe("Recovered suggestion");
      expect(fixture.generate).toHaveBeenCalledOnce();
      expect(textarea().value).toBe("");
      expect(submissions).toHaveLength(0);
    },
  );

  it("replaces an old cached turn when a newer completion was missed", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => {
      fixture.complete("old-a");
      fixture.respond("Old suggestion");
    });
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    fixture.completeSilently("new-a");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    await act(async () => fixture.respond("New suggestion"));
    expect(predictionGhost().element().textContent).toBe("New suggestion");
    expect(fixture.generate).toHaveBeenCalledTimes(2);
  });

  it("does not restore a suggestion dismissed by editing after returning to an empty draft", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => {
      fixture.complete("dismissed-a");
      fixture.respond("Original suggestion");
    });
    act(() => edit("Different question"));
    act(() => edit(""));
    publishAfterPaint();
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    expect(fixture.generate).toHaveBeenCalledOnce();
  });

  it("skips generation for a dismissed turn without suppressing a newer missed turn", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    act(() => edit("My own reply"));
    act(() => fixture.complete("dismissed"));
    act(() => edit(""));
    publishAfterPaint();
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    expect(fixture.generate).not.toHaveBeenCalled();
    await act(async () => root.render(<Harness agentId="agent-b" liveAgentComposer />));
    fixture.completeSilently("new-a");
    await act(async () => root.render(<Harness agentId="agent-a" liveAgentComposer />));
    await act(async () => fixture.respond("New reply"));
    expect(predictionGhost().element().textContent).toBe("New reply");
    expect(fixture.generate).toHaveBeenCalledOnce();
  });

  it("recovers only the focused pane after returning offline and reconnecting", async () => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    act(() => fixture.connect(false));
    fixture.completeSilently("missed-a");
    fixture.completeSilently("missed-b", "agent-b");
    await act(async () =>
      root.render(
        <>
          <Harness agentId="agent-a" liveAgentComposer />
          <Harness agentId="agent-b" liveAgentComposer isPaneFocused={false} />
        </>,
      ),
    );
    expect(fixture.generate).not.toHaveBeenCalled();
    await act(async () => fixture.connect(true));
    expect(fixture.generate).toHaveBeenCalledOnce();
    await act(async () => fixture.respond("Recovered on reconnect"));
    expect(predictionGhost().element().textContent).toBe("Recovered on reconnect");
  });

  it.each([
    "new-turn",
    "model",
    "thinking",
    "compaction",
    "rewind",
    "disconnect",
    "opt-out",
    "host-rejects",
  ])("does not resurrect a hidden suggestion after %s", async (boundary) => {
    const fixture = predictionHost();
    setPredictionEnabled(true);
    await act(async () => root.render(<Harness key="a" agentId="agent-a" liveAgentComposer />));
    await act(async () => {
      fixture.complete("old");
      fixture.respond("An old suggestion");
    });
    await act(async () => root.render(<Harness key="b" agentId="agent-b" liveAgentComposer />));
    act(() => {
      if (boundary === "new-turn") {
        fixture.stream({ type: "turn_started", provider: "omp", turnId: "new" });
      } else if (boundary === "model" || boundary === "thinking") {
        fixture.stream({
          type: "timeline",
          provider: "omp",
          item:
            boundary === "model"
              ? { type: "system_notice", notice: "model_changed", modelId: "other" }
              : { type: "system_notice", notice: "thinking_changed", thinkingOptionId: "high" },
        });
      } else if (boundary === "compaction") {
        fixture.stream({
          type: "timeline",
          provider: "omp",
          item: { type: "compaction", status: "loading" },
        });
      } else if (boundary === "rewind") {
        fixture.rewind("agent-a");
      } else if (boundary === "disconnect") {
        fixture.connect(false);
        fixture.connect(true);
      } else if (boundary === "opt-out") {
        setPredictionEnabled(false);
      } else {
        fixture.forget("agent-a");
      }
    });
    if (boundary === "opt-out") act(() => setPredictionEnabled(true));
    await act(async () => root.render(<Harness key="a" agentId="agent-a" liveAgentComposer />));
    await expect.element(predictionGhost()).not.toBeInTheDocument();
    expect(textarea().value).toBe("");
    expect(fixture.generate).toHaveBeenCalledTimes(1);
  });
});
