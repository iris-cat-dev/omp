import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setImmediate as waitForImmediate } from "node:timers/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentRunResult, AgentTimelineItem } from "../../agent-sdk-types.js";
import type { OmpNoTurnScheduler, OmpProviderIdleScheduler } from "./agent.js";
import type { OmpUsagePollScheduler } from "./usage-poller.js";
import { createToolCatalog, OmpHarness } from "./test-utils/omp-harness.js";
import type { OmpAgentMessage, OmpRpcSlashCommand, OmpSessionState } from "./rpc-types.js";
import { OmpRuntimeEventSchema } from "./rpc-types.js";
import { OmpReadyTimeoutError } from "./cli-runtime.js";
import { JsonlRpcRequestRejectedError } from "../jsonl-rpc-process.js";
import { getOmpWorkflowDisplayText } from "./workflow-prompt.js";

const GROUPED_ASK_QUESTIONS = [
  {
    id: "deployment",
    header: "Choice",
    question: "Where should we deploy?",
    options: [{ label: "East, West (Recommended)" }, { label: "Staging" }],
    recommended: 0,
  },
  {
    id: "features",
    header: "Choice",
    question: "Which features should ship?",
    options: [{ label: "Search" }, { label: "Export, CSV" }],
    multi: true,
  },
];

let profileDirectory: string;
beforeEach(async () => {
  profileDirectory = await mkdtemp(join(tmpdir(), "omp-agent-test-profile-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", profileDirectory);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(profileDirectory, { recursive: true, force: true });
});

function workflowDisplayRequests(requests: Array<{ message: string; imageCount: number }>) {
  return requests.map((request) => ({
    ...request,
    message: getOmpWorkflowDisplayText(request.message),
  }));
}

function nativeRetryItems(omp: OmpHarness) {
  return omp
    .timeline()
    .flatMap((item) => (item.type === "tool_call" && item.name === "omp_auto_retry" ? [item] : []));
}

function nativeRetryCard(item: Extract<AgentTimelineItem, { type: "tool_call" }>) {
  return { callId: item.callId, status: item.status, error: item.error };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class ManualIdleScheduler implements OmpProviderIdleScheduler {
  private readonly retries: Array<() => void> = [];
  private readonly waiters: Array<{ count: number; resolve: () => void }> = [];
  private waitCount = 0;

  waitForRetry(): Promise<void> {
    this.waitCount += 1;
    for (const waiter of this.waiters.splice(0)) {
      if (this.waitCount >= waiter.count) waiter.resolve();
      else this.waiters.push(waiter);
    }
    return new Promise((resolve) => this.retries.push(resolve));
  }

  waitForWaits(count: number): Promise<void> {
    if (this.waitCount >= count) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ count, resolve }));
  }

  retry(): void {
    const resolve = this.retries.shift();
    if (!resolve) throw new Error("OMP has not requested an idle-state retry");
    resolve();
  }
}

class ManualNoTurnScheduler implements OmpNoTurnScheduler {
  private settleResolve: (() => void) | null = null;
  private aborted = false;

  waitForSettle(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      this.aborted = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.settleResolve = resolve;
      signal.addEventListener(
        "abort",
        () => {
          this.aborted = true;
          this.settleResolve = null;
          resolve();
        },
        { once: true },
      );
    });
  }

  settle(): void {
    const resolve = this.settleResolve;
    if (!resolve) throw new Error("OMP has not requested a no-turn settle wait");
    this.settleResolve = null;
    resolve();
  }

  wasAborted(): boolean {
    return this.aborted;
  }
}

class ManualUsagePollScheduler implements OmpUsagePollScheduler {
  private readonly polls: Array<{ active: boolean; callback: () => void }> = [];

  schedulePoll(callback: () => void): () => void {
    const poll = { active: true, callback };
    this.polls.push(poll);
    return () => {
      poll.active = false;
    };
  }

  poll(): void {
    const poll = this.polls.shift();
    if (!poll) throw new Error("OMP has not scheduled a context usage poll");
    if (poll.active) poll.callback();
  }

  activePollCount(): number {
    return this.polls.filter((poll) => poll.active).length;
  }
}

describe("OMP agent client and session", () => {
  test("retries conversation startup once after OMP readiness times out", async () => {
    const omp = new OmpHarness();
    omp.failNextStart(new OmpReadyTimeoutError(30_000));

    await expect(omp.start()).resolves.toBeUndefined();
    expect(omp.launchCount()).toBe(1);
  });

  test("reports an actionable error after two conversation startup timeouts", async () => {
    const omp = new OmpHarness();
    omp.failNextStart(new OmpReadyTimeoutError(30_000));
    omp.failNextStart(new OmpReadyTimeoutError(30_000));

    await expect(omp.start()).rejects.toThrow(
      "OMP could not start the conversation after two attempts. Restart OMP and try again.",
    );
    expect(omp.launchCount()).toBe(0);
  });

  test("exposes and pins a selected stored OAuth account when multiple accounts exist", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        {
          credentialId: 5,
          provider: "anthropic",
          identityKey: "email:other@example.com",
        },
        {
          credentialId: 41,
          provider: "openai-codex",
          identityKey: "email:alice@example.com|org:personal",
        },
        {
          credentialId: 42,
          provider: "openai-codex",
          identityKey: "email:bob@example.com|org:team",
        },
      ],
    });
    await omp.start({ model: "openai-codex/gpt-5.6" });

    expect(omp.features().find(({ id }) => id === "oauth_account_credential")).toEqual(
      expect.objectContaining({
        id: "oauth_account_credential",
        type: "select",
        value: "automatic",
        effectiveValue: null,
        options: [
          expect.objectContaining({ id: "automatic" }),
          { id: "41", label: "alice@example.com · org:personal" },
          { id: "42", label: "bob@example.com · org:team" },
        ],
      }),
    );
    omp.runtime().queueStateReports([
      {
        ...omp.runtime().state,
        activeCredential: { provider: "openai-codex", credentialId: 41 },
      },
    ]);
    await omp.setFeature("oauth_account_credential", "41");

    expect(omp.recordedPrompts()).toEqual([
      { message: "/session pin OAuth credential #41", imageCount: 0 },
    ]);
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "41",
        }),
      ]),
    );
  });

  test("keeps the actual account visible when native account selection did not take effect", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      initialActiveCredential: { provider: "openai-codex", credentialId: 41 },
    });
    await omp.start({ model: "openai-codex/gpt-5.6" });
    omp.runtime().promptAck = { agentInvoked: false };

    await expect(omp.setFeature("oauth_account_credential", "42")).rejects.toThrow(
      "could not confirm OAuth account '42'",
    );
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: "41",
        }),
      ]),
    );
  });

  test("confirms an initially pinned account from native sticky storage when RPC omits it", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      sessionCredentialReader: () => 42,
    });
    await omp.start({
      model: "openai-codex/gpt-5.6",
      featureValues: { oauth_account_credential: "42" },
    });

    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "42",
          effectiveValue: "42",
        }),
      ]),
    );
  });

  test("does not replace an explicit empty runtime binding with a stale sticky account", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      initialActiveCredential: { provider: "openai-codex", credentialId: 41 },
      sessionCredentialReader: () => 42,
    });
    await omp.start({ model: "openai-codex/gpt-5.6" });
    omp.runtime().state.activeCredential = null;

    await expect(omp.setFeature("oauth_account_credential", "42")).rejects.toThrow(
      "could not confirm OAuth account '42'",
    );
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: null,
        }),
      ]),
    );
  });

  test("aborts an account selection command that unexpectedly starts a model turn", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
    });
    await omp.start({ model: "openai-codex/gpt-5.6" });
    omp.runtime().promptAck = { agentInvoked: true };

    await expect(omp.setFeature("oauth_account_credential", "42")).rejects.toThrow(
      "account selection unexpectedly started an agent",
    );
    expect(omp.wasAborted()).toBe(true);
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "oauth_account_credential", value: "automatic" }),
      ]),
    );
  });

  test("reports OMP automatic OAuth accounts without repinning them", async () => {
    let selectedCredentialId = 40;
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      sessionCredentialReader: (providerId, sessionId) => {
        expect(providerId).toBe("openai-codex");
        expect(sessionId).toBe("omp-session-1");
        selectedCredentialId += 1;
        return selectedCredentialId;
      },
    });

    await omp.start({ model: "openai-codex/gpt-5.6" });
    expect(omp.recordedPrompts()).toEqual([]);
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: "41",
        }),
      ]),
    );

    await omp.start({ model: "openai-codex/gpt-5.6" });
    expect(omp.recordedPrompts()).toEqual([]);
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: "automatic",
          effectiveValue: "42",
        }),
      ]),
    );
  });

  test("retries a delayed automatic OAuth account selection during session startup", async () => {
    let credentialReadCount = 0;
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      sessionCredentialReader: () => {
        credentialReadCount += 1;
        return credentialReadCount < 3 ? undefined : 42;
      },
    });

    await omp.start({ model: "openai-codex/gpt-5.6" });

    expect(credentialReadCount).toBe(3);
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: "42",
        }),
      ]),
    );
  });

  test("publishes a credential selected after an automatic turn starts", async () => {
    let credentialReadCount = 0;
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      sessionCredentialReader: () => {
        credentialReadCount += 1;
        return credentialReadCount <= 5 ? undefined : 42;
      },
    });
    await omp.start({ model: "openai-codex/gpt-5.6" });

    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: null,
        }),
      ]),
    );

    await omp.runPrompt("hello", "world");
    await waitForImmediate();

    expect(credentialReadCount).toBeGreaterThan(5);
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: "42",
        }),
      ]),
    );
    expect(omp.eventTypes()).toContain("features_changed");
  });

  test("lists draft OAuth choices without starting OMP or reading a session credential", async () => {
    let credentialReadCount = 0;
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
      sessionCredentialReader: () => {
        credentialReadCount += 1;
        return 42;
      },
    });
    const features = await omp.listFeatures({ model: "openai-codex/gpt-5.6" });
    expect(features).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: null,
        }),
      ]),
    );
    expect(credentialReadCount).toBe(0);
    expect(omp.launchCount()).toBe(0);
  });

  test("reports the effective OAuth account selected by the runtime", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
    });
    await omp.start({ model: "openai-codex/gpt-5.6" });

    omp.emitCredentialChanged("openai-codex", 42);

    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "oauth_account_credential",
          value: "automatic",
          effectiveValue: "42",
        }),
      ]),
    );
    expect(omp.eventTypes()).toContain("features_changed");

    omp.emitCredentialChanged("openai-codex", 41);

    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: "automatic",
          effectiveValue: "41",
        }),
      ]),
    );
  });

  describe("live request OAuth identity", () => {
    let omp: OmpHarness;
    let stickyCredentialId: number;
    const message = (
      responseId: string,
      credentialId?: number,
      provider = "openai-codex",
      model = "gpt-6.1-sol",
    ): Extract<OmpAgentMessage, { role: "assistant" }> => ({
      role: "assistant",
      content: [],
      provider,
      model,
      responseId,
      ...(credentialId === undefined ? {} : { credentialId }),
    });
    const account = () =>
      omp.features().find((feature) => feature.id === "oauth_account_credential");

    beforeEach(async () => {
      stickyCredentialId = 8;
      omp = new OmpHarness({
        oauthAccounts: [
          { credentialId: 5, provider: "openai-codex" },
          { credentialId: 8, provider: "openai-codex" },
          { credentialId: 15, provider: "anthropic" },
          { credentialId: 18, provider: "anthropic" },
        ],
        sessionCredentialReader: (provider) => (provider === "anthropic" ? 18 : stickyCredentialId),
      });
      await omp.start({ model: "openai-codex/gpt-6.1-sol" });
    });

    afterEach(async () => {
      await omp.close();
    });

    test("replaces startup affinity on every successful tool-use continuation", () => {
      expect(account()).toMatchObject({ value: "automatic", effectiveValue: "8" });
      omp.runtime().beginTurn();
      expect(account()).toMatchObject({ effectiveValue: null });
      for (let index = 0; index < 5; index += 1) {
        const frame = { ...message(`request-${index}`, 5), stopReason: "toolUse" };
        omp.runtime().emit({ type: "message_start", message: frame });
        omp.runtime().emit({ type: "message_end", message: { ...frame } });
        expect(account()).toMatchObject({ value: "automatic", effectiveValue: "5" });
      }
      expect(omp.eventTypes()).toContain("features_changed");
      expect(omp.recordedPrompts()).toEqual([]);
    });

    test("orders native changes and later request frames without freezing native authority", () => {
      omp.runtime().beginTurn();
      omp.emitCredentialChanged("openai-codex", 8);
      const first = message("first");
      omp.runtime().emit({ type: "message_start", message: first });
      expect(account()).toMatchObject({ effectiveValue: "8" });
      omp.runtime().emit({
        type: "message_update",
        message: { ...first, credentialId: 5 },
        assistantMessageEvent: { type: "text_delta", delta: "reply" },
      });
      expect(account()).toMatchObject({ effectiveValue: "5" });
      omp.emitCredentialChanged("openai-codex", 8);
      expect(account()).toMatchObject({ effectiveValue: "8" });
      omp.runtime().emit({ type: "message_end", message: { ...first, credentialId: 5 } });
      expect(account()).toMatchObject({ effectiveValue: "5" });
      omp.runtime().emit({ type: "message_start", message: message("second", 8) });
      expect(account()).toMatchObject({ effectiveValue: "8" });
    });

    test("keeps unknown and explicit null bindings empty instead of reviving stale affinity", async () => {
      omp.runtime().beginTurn();
      const known = message("known", 5);
      omp.runtime().emit({ type: "message_start", message: known });
      omp.runtime().emit({ type: "message_end", message: known });
      const unknown = message("unknown");
      omp.runtime().emit({ type: "message_start", message: unknown });
      expect(account()).toMatchObject({ effectiveValue: null });
      omp.runtime().state.activeCredential = { provider: "openai-codex", credentialId: 8 };
      await omp.runtimeInfo();
      expect(account()).toMatchObject({ effectiveValue: null });
      omp.runtime().emit({ type: "message_end", message: unknown });
      await waitForImmediate();
      expect(account()).toMatchObject({ effectiveValue: null });
      omp.runtime().state.activeCredential = null;
      await omp.runtimeInfo();
      expect(account()).toMatchObject({ effectiveValue: null });
      delete omp.runtime().state.activeCredential;
      await omp.runtimeInfo();
      expect(account()).toMatchObject({ effectiveValue: null });
      const afterNull = message("after-null");
      omp.runtime().emit({ type: "message_start", message: afterNull });
      omp.runtime().emit({ type: "message_end", message: afterNull });
      await waitForImmediate();
      expect(account()).toMatchObject({ effectiveValue: null });
      omp.runtime().emit({ type: "message_start", message: message("later-known", 5) });
      expect(account()).toMatchObject({ effectiveValue: "5" });
    });

    test("allows changed legacy affinity on a later unknown request after native evidence", async () => {
      omp.runtime().beginTurn();
      const known = message("known", 5);
      omp.runtime().emit({ type: "message_start", message: known });
      omp.runtime().emit({ type: "message_end", message: known });
      const unknown = message("legacy");
      omp.runtime().emit({ type: "message_start", message: unknown });
      stickyCredentialId = 5;
      omp.runtime().emit({ type: "message_end", message: unknown });
      await waitForImmediate();
      expect(account()).toMatchObject({ effectiveValue: "5" });
    });

    test("resets identity context for same-provider and cross-provider model changes", async () => {
      omp.emitCredentialChanged("openai-codex", 5);
      stickyCredentialId = 8;
      await omp.setModel("openai-codex", "gpt-5.6");
      expect(account()).toMatchObject({ effectiveValue: "8" });
      omp.runtime().beginTurn();
      omp.runtime().emit({ type: "message_start", message: message("old-model", 5) });
      expect(account()).toMatchObject({ effectiveValue: null });
      const current = message("current-model", 5, "openai-codex", "gpt-5.6");
      omp.runtime().emit({ type: "message_start", message: current });
      expect(account()).toMatchObject({ effectiveValue: "5" });
      await omp.setModel("anthropic", "claude-test");
      expect(account()).toBeUndefined();
      omp.emitCredentialChanged("openai-codex", 8);
      omp.runtime().emit({ type: "message_end", message: current });
      await omp.setModel("openai-codex", "gpt-6.1-sol");
      expect(account()).toMatchObject({ effectiveValue: "8" });
      omp.runtime().emit({
        type: "message_start",
        message: message("other-provider", 15, "anthropic", "claude-test"),
      });
      expect(account()).toMatchObject({ effectiveValue: "8" });
    });

    test("does not bind the main session to a subagent's model or output identity", () => {
      omp.runtime().beginTurn();
      omp.runtime().emit({ type: "message_start", message: message("main", 5) });
      omp.runtime().emit({
        type: "subagent_progress",
        payload: {
          id: "child-1",
          agent: "worker",
          index: 0,
          progress: {
            id: "child-1",
            status: "running",
            resolvedModel: "openai-codex/gpt-6.1-sol",
            recentOutput: [message("child", 8)],
          },
        },
      });
      expect(account()).toMatchObject({ effectiveValue: "5" });
    });

    test("ignores history, unstarted frames, and late ends from earlier requests or turns", async () => {
      const old = message("old", 8);
      omp.runtime().emit({ type: "message_end", message: old });
      omp.runtime().emit({ type: "message_start", message: old });
      expect(account()).toMatchObject({ effectiveValue: "8" });
      omp.runtime().beginTurn();
      omp.runtime().emit({ type: "message_start", message: old });
      omp.runtime().emit({ type: "message_start", message: message("current", 5) });
      omp.runtime().emit({ type: "message_end", message: old });
      expect(account()).toMatchObject({ effectiveValue: "5" });
      omp.runtime().beginTurn();
      omp.runtime().emit({ type: "message_end", message: message("current", 8) });
      expect(account()).toMatchObject({ effectiveValue: "5" });
      await omp.interrupt();
      omp.runtime().emit({ type: "message_end", message: old });
      expect(account()).toMatchObject({ effectiveValue: "5" });
    });

    test.each([null, { provider: "openai-codex", credentialId: 8 }])(
      "rejects a snapshot started before new request evidence: %j",
      async (activeCredential) => {
        const stale = { ...omp.runtime().state, activeCredential };
        const pending = deferred<OmpSessionState>();
        vi.spyOn(omp.runtime(), "getState").mockReturnValueOnce(pending.promise);
        const refresh = omp.runtimeInfo();
        omp.runtime().beginTurn();
        omp.runtime().emit({ type: "message_start", message: message("current", 5) });
        pending.resolve(stale);
        await refresh;
        expect(account()).toMatchObject({ effectiveValue: "5" });
      },
    );

    test("rejects an in-flight sticky result when a newer native event arrives", async () => {
      omp.runtime().beginTurn();
      const unknown = message("unknown");
      omp.runtime().emit({ type: "message_start", message: unknown });
      stickyCredentialId = 5;
      omp.runtime().emit({
        type: "message_update",
        message: unknown,
        assistantMessageEvent: { type: "text_delta", delta: "reply" },
      });
      omp.emitCredentialChanged("openai-codex", 8);
      await waitForImmediate();
      expect(account()).toMatchObject({ effectiveValue: "8" });
    });

    test("keeps the manual pin policy while reporting the actual request identity", async () => {
      await omp.setFeature("oauth_account_credential", "8");
      expect(account()).toMatchObject({ value: "8", effectiveValue: "8" });
      omp.runtime().beginTurn();
      const unknown = message("manual");
      omp.runtime().emit({ type: "message_start", message: unknown });
      expect(account()).toMatchObject({ value: "8", effectiveValue: null });
      omp.runtime().emit({ type: "message_end", message: { ...unknown, credentialId: 5 } });
      expect(account()).toMatchObject({ value: "8", effectiveValue: "5" });
      expect(omp.recordedPrompts()).toEqual([
        { message: "/session pin OAuth credential #8", imageCount: 0 },
      ]);
    });
  });

  test("refreshes OAuth account selection immediately when the model provider changes", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 41, provider: "openai-codex" },
        { credentialId: 42, provider: "openai-codex" },
      ],
    });
    await omp.start({
      model: "custom-openai/model",
      featureValues: { oauth_account_credential: "42" },
    });

    expect(omp.features()).toEqual([expect.objectContaining({ id: "workflow_mode" })]);

    omp.runtime().state.activeCredential = { provider: "openai-codex", credentialId: 42 };
    await omp.setModel("openai-codex", "gpt-5.6");

    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode" }),
      expect.objectContaining({
        id: "fast_mode",
        type: "toggle",
        value: false,
      }),
      expect.objectContaining({
        id: "oauth_account_credential",
        type: "select",
        value: "42",
        effectiveValue: "42",
        options: [
          expect.objectContaining({ id: "automatic" }),
          expect.objectContaining({ id: "41" }),
          expect.objectContaining({ id: "42" }),
        ],
      }),
    ]);
    expect(omp.recordedPrompts()).toEqual([
      { message: "/session pin OAuth credential #42", imageCount: 0 },
    ]);

    await omp.setModel("custom-openai", "model");

    expect(omp.features()).toEqual([expect.objectContaining({ id: "workflow_mode" })]);
  });

  test("hides OAuth account selection for a single account", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [{ credentialId: 7, provider: "openai-codex" }],
    });
    await omp.start({
      model: "openai-codex/gpt-5.6",
      featureValues: { oauth_account_credential: "7" },
    });

    expect(omp.features().find(({ id }) => id === "oauth_account_credential")).toBeUndefined();
    expect(omp.recordedPrompts()).toEqual([]);
  });

  test.each(["claude-opus-4-8", "claude-opus-5", "claude-opus-5-5"])(
    "offers fast mode for direct Anthropic %s after explicit session activation",
    async (id) => {
      const omp = new OmpHarness({
        initialModel: { provider: "anthropic", id, api: "anthropic-messages" },
      });
      const model = `anthropic/${id}`;
      const feature = expect.objectContaining({ id: "fast_mode", type: "toggle", value: false });

      await omp.start({ model });
      expect(omp.features()).toEqual(expect.arrayContaining([feature]));
      await omp.setFeature("fast_mode", true);
      expect(omp.features()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: true })]),
      );
    },
  );

  test.each([
    { provider: "anthropic", id: "claude-opus-4-6", api: "anthropic-messages" },
    { provider: "anthropic", id: "claude-opus-4-7", api: "anthropic-messages" },
    { provider: "anthropic", id: "claude-sonnet-4-6", api: "anthropic-messages" },
    { provider: "anthropic", id: "claude-haiku-4-5", api: "anthropic-messages" },
    { provider: "amazon-bedrock", id: "claude-opus-5-5", api: "bedrock-converse-stream" },
    { provider: "google-vertex", id: "claude-opus-5-5", api: "anthropic-messages" },
    { provider: "openrouter", id: "anthropic/claude-opus-5-5", api: "openai-completions" },
    { provider: "custom-claude", id: "claude-opus-5-5", api: "anthropic-messages" },
    { provider: "anthropic", id: "claude-opus-5-5", api: "openai-responses" },
    { provider: "anthropic", id: "not-opus", name: "Claude Opus 5.5", api: "anthropic-messages" },
  ])("does not offer Claude fast mode for $provider/$id on $api", async (initialModel) => {
    const omp = new OmpHarness({ initialModel });
    const config = {
      model: `${initialModel.provider}/${initialModel.id}`,
      featureValues: { fast_mode: true },
    };

    await omp.start(config);
    expect(omp.features()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "fast_mode" })]),
    );
    await expect(omp.setFeature("fast_mode", true)).rejects.toThrow(
      "OMP fast mode is unavailable for the current model",
    );
  });

  test("uses the resolved Claude model rather than a stale configured model for fast mode", async () => {
    const omp = new OmpHarness({
      initialModel: {
        provider: "anthropic",
        id: "claude-sonnet-4-6",
        api: "anthropic-messages",
      },
    });
    await omp.start({ model: "anthropic/claude-opus-5-5" });

    expect(omp.features()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "fast_mode" })]),
    );
  });

  test("reapplies fast mode after switching to a family with a different native tier", async () => {
    const omp = new OmpHarness();
    await omp.start({
      model: "openai-codex/gpt-5.6",
      featureValues: { fast_mode: true },
    });
    // OMP stores separate service tiers for OpenAI and Anthropic.
    omp.runtime().state.fastModeEnabled = false;
    omp.runtime().state.fastModeActive = false;

    await omp.setModel("anthropic", "claude-opus-5-5", { api: "anthropic-messages" });

    expect(omp.runtime().state.fastModeEnabled).toBe(true);
    expect(omp.features()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: true })]),
    );
  });

  test("reads the selected family's native fast state when no preference was configured", async () => {
    const omp = new OmpHarness();
    await omp.start({ model: "openai-codex/gpt-5.6" });
    omp.runtime().state.fastModeEnabled = true;
    omp.runtime().state.fastModeActive = true;

    await omp.setModel("anthropic", "claude-opus-5-5", { api: "anthropic-messages" });

    expect(omp.features()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: true })]),
    );
  });

  test("records a model switch only after the conversation has a user message", async () => {
    const omp = new OmpHarness({
      initialModel: { provider: "custom-openai", id: "initial" },
    });
    await omp.start({ model: "custom-openai/initial" });
    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);

    await omp.setModel("custom-openai", "draft");
    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);

    await omp.runPrompt("Hello", "Hi");
    await omp.setModel("custom-openai", "final");
    await omp.setModel("custom-openai", "final");

    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([
      { type: "system_notice", notice: "model_changed", modelId: "custom-openai/final" },
    ]);
  });

  test("records a model switch in a resumed conversation with prior user messages", async () => {
    const omp = new OmpHarness({
      initialModel: { provider: "custom-openai", id: "initial" },
    });
    await omp.resume(
      {
        user: { id: "user-1", text: "Earlier request" },
        assistant: { id: "assistant-1", text: "Earlier reply" },
      },
      { model: "custom-openai/initial" },
    );
    omp.runtime().messages = [{ role: "user", content: "Earlier request" }];

    await omp.setModel("custom-openai", "final");

    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([
      { type: "system_notice", notice: "model_changed", modelId: "custom-openai/final" },
    ]);
  });

  test("records thinking changes only after successful transitions, without duplicate notices", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.setThinkingOption("low");
    await omp.setThinkingOption("low");
    const setter = vi
      .spyOn(omp.runtime(), "setThinkingLevel")
      .mockRejectedValueOnce(new Error("Thinking update failed"));

    await expect(omp.setThinkingOption("high")).rejects.toThrow("Thinking update failed");
    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([
      { type: "system_notice", notice: "thinking_changed", thinkingOptionId: "low" },
    ]);
    expect(await omp.runtimeInfo()).toMatchObject({ thinkingOptionId: "low" });

    setter.mockRestore();
    await omp.setThinkingOption("high");

    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([
      { type: "system_notice", notice: "thinking_changed", thinkingOptionId: "low" },
      { type: "system_notice", notice: "thinking_changed", thinkingOptionId: "high" },
    ]);
    expect(await omp.runtimeInfo()).toMatchObject({ thinkingOptionId: "high" });
  });

  const persistentModel = {
    provider: "openai-codex",
    id: "codex",
    reasoning: true,
    thinking: { efforts: ["high", "persistent"], defaultLevel: "high" },
  };

  test("explicit Persistent wins over a runtime default of High at launch", async () => {
    const omp = new OmpHarness({ initialModel: persistentModel, initialThinkingLevel: "high" });
    await omp.start({ model: "openai-codex/codex", thinkingOptionId: "persistent" });

    expect(omp.runtime().setThinkingLevelRequests).toEqual(["persistent"]);
    expect(omp.launchConfiguration().argv).not.toContain("persistent");
    expect(await omp.runtimeInfo()).toMatchObject({ thinkingOptionId: "persistent" });
  });

  test("does not keep an implicit Persistent default or carry Persistent across a model change", async () => {
    const omp = new OmpHarness({
      initialModel: persistentModel,
      initialThinkingLevel: "persistent",
    });
    await omp.start();

    expect(omp.runtime().setThinkingLevelRequests).toEqual(["high"]);
    await omp.setThinkingOption("persistent");
    await omp.setModel("openai-codex", "different-codex", persistentModel);
    expect(await omp.runtimeInfo()).toMatchObject({
      model: "openai-codex/different-codex",
      thinkingOptionId: "high",
    });
    expect(omp.runtime().setThinkingLevelRequests).toEqual(["high", "persistent", "high"]);

    await omp.setThinkingOption("persistent");
    expect(await omp.runtimeInfo()).toMatchObject({ thinkingOptionId: "persistent" });
  });

  test("rejects Persistent without live model evidence or when the runtime clamps it", async () => {
    const unsupported = new OmpHarness();
    await expect(unsupported.start({ thinkingOptionId: "persistent" })).rejects.toThrow(
      "Persistent thinking is unavailable for the current model",
    );
    expect(unsupported.runtime().setThinkingLevelRequests).toEqual([]);

    const omp = new OmpHarness({ initialModel: persistentModel, initialThinkingLevel: "high" });
    await omp.start();
    const setter = vi.spyOn(omp.runtime(), "setThinkingLevel").mockResolvedValueOnce(undefined);
    await expect(omp.setThinkingOption("persistent")).rejects.toThrow(
      "OMP did not confirm Persistent thinking",
    );
    expect(setter).toHaveBeenCalledWith("persistent");
    expect(await omp.runtimeInfo()).toMatchObject({ thinkingOptionId: "high" });
    expect(omp.timeline()).toEqual([]);
  });

  const fastModels = [
    { provider: "openai-codex", id: "gpt-5.6", api: "openai-codex-responses" },
    { provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" },
  ] as const;

  test.each(fastModels)(
    "records only successful fast-mode transitions as system notices for $provider/$id",
    async (initialModel) => {
      const { provider, id } = initialModel;
      const omp = new OmpHarness({ initialModel });
      await omp.start({ model: `${provider}/${id}` });

      await omp.setFeature("fast_mode", true);
      expect(omp.features()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: true })]),
      );
      await omp.setFeature("fast_mode", true);
      await expect(omp.setFeature("fast_mode", "on")).rejects.toThrow("Invalid OMP fast mode");

      await omp.setModel("custom-openai", "model");
      expect(omp.features()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "fast_mode" })]),
      );

      await omp.setModel(provider, id, initialModel);
      expect(omp.features()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: true })]),
      );

      await omp.setFeature("fast_mode", false);
      expect(omp.features()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: false })]),
      );
      expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([
        { type: "system_notice", notice: "fast_mode_enabled" },
        { type: "system_notice", notice: "fast_mode_disabled" },
      ]);
    },
  );

  test.each(fastModels)(
    "applies a persisted fast-mode preference without adding a switch notice for $provider/$id",
    async (initialModel) => {
      const omp = new OmpHarness({ initialModel });
      await omp.start({
        model: `${initialModel.provider}/${initialModel.id}`,
        featureValues: { fast_mode: true },
      });

      expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);
      expect(omp.features()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "fast_mode", value: true })]),
      );
    },
  );

  const ultrafastModel = {
    provider: "openai-codex",
    id: "gpt-6.1-sol",
    api: "openai-codex-responses",
    serviceTiers: ["priority", "ultrafast"],
  };
  const apiUltrafastModel = {
    provider: "custom-openai",
    id: "gpt-api",
    identity: { class: "openai" },
    api: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
  };
  const ultrafastModels = [
    ultrafastModel,
    apiUltrafastModel,
    { ...apiUltrafastModel, api: "openai-completions" },
    {
      ...apiUltrafastModel,
      baseUrl: "https://gateway.example/v1",
      serviceTiers: ["priority", "ultrafast"],
    },
  ];

  test.each([false, true])(
    "normalizes legacy Fast %s for an explicitly activated Ultrafast-capable session",
    async (enabled) => {
      const omp = new OmpHarness({ initialModel: ultrafastModel, ultrafastSupported: true });
      const config = {
        model: "openai-codex/gpt-6.1-sol",
        featureValues: { fast_mode: enabled },
      };
      const feature = expect.objectContaining({
        id: "fast_mode",
        type: "select",
        value: enabled ? "on" : "off",
        options: [
          expect.objectContaining({ id: "off" }),
          expect.objectContaining({ id: "on" }),
          expect.objectContaining({ id: "ultrafast" }),
        ],
      });
      await omp.start(config);
      expect(omp.features()).toEqual(expect.arrayContaining([feature]));
      expect(omp.fastModeRequests()).toEqual([]);
      expect(omp.runtime().setFastModeTierRequests).toEqual(enabled ? ["on"] : []);
    },
  );

  test.each(ultrafastModels)(
    "selects native speed without user turns: $provider/$api/$baseUrl",
    async (candidate) => {
      const omp = new OmpHarness({ initialModel: candidate, ultrafastSupported: true });
      await omp.start({ model: `${candidate.provider}/${candidate.id}` });
      for (const [value, expectedTier] of [
        ["ultrafast", "ultrafast"],
        ["on", "priority"],
        ["off", null],
      ] as const) {
        await omp.setFeature("fast_mode", value);
        expect(omp.runtime().state.fastModeTier).toBe(expectedTier);
        expect(omp.features()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: "fast_mode", type: "select", value }),
          ]),
        );
      }
      expect(omp.runtime().setFastModeTierRequests).toEqual(["ultrafast", "on", "off"]);
      expect(omp.fastModeRequests()).toEqual([]);
      expect(omp.recordedPrompts()).toEqual([]);
      expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([
        { type: "system_notice", notice: "ultrafast_mode_enabled" },
        { type: "system_notice", notice: "fast_mode_enabled" },
        { type: "system_notice", notice: "fast_mode_disabled" },
      ]);
    },
  );

  test.each(ultrafastModels)(
    "keeps resumed native Ultra through a legacy true preference: $provider/$api",
    async (candidate) => {
      const omp = new OmpHarness({
        initialModel: candidate,
        ultrafastSupported: true,
        initialFastModeTier: "ultrafast",
      });
      await omp.resume(
        {
          user: { id: "earlier-user", text: "Earlier request" },
          assistant: { id: "earlier-assistant", text: "Earlier response" },
        },
        {
          model: `${candidate.provider}/${candidate.id}`,
          featureValues: { fast_mode: true },
        },
      );
      expect(omp.features()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "fast_mode", type: "select", value: "ultrafast" }),
        ]),
      );
      expect(omp.runtime().setFastModeTierRequests).toEqual([]);
      expect(omp.fastModeRequests()).toEqual([]);
    },
  );

  test.each(
    ultrafastModels.flatMap((candidate) => ["new", "resume"].map((kind) => ({ candidate, kind }))),
  )(
    "applies saved Ultra without a switch notice on $kind $candidate.api sessions",
    async ({ candidate, kind }) => {
      const omp = new OmpHarness({ initialModel: candidate, ultrafastSupported: true });
      const config = {
        model: `${candidate.provider}/${candidate.id}`,
        featureValues: { fast_mode: "ultrafast" },
      };
      if (kind === "resume") {
        await omp.resume(
          {
            user: { id: "prior-user", text: "Prior request" },
            assistant: { id: "prior-assistant", text: "Prior answer" },
          },
          config,
        );
      } else {
        await omp.start(config);
      }
      expect(omp.runtime().setFastModeTierRequests).toEqual(["ultrafast"]);
      expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);
    },
  );

  test.each([
    { model: ultrafastModel, supported: false, fast: true },
    { model: { ...ultrafastModel, serviceTiers: ["priority"] }, supported: true, fast: true },
    { model: apiUltrafastModel, supported: false, fast: true },
    { model: { ...apiUltrafastModel, serviceTiers: [] }, supported: true, fast: false },
    {
      model: { ...apiUltrafastModel, baseUrl: "https://gateway.example/v1" },
      supported: true,
      fast: true,
    },
  ])(
    "never aliases a saved Ultrafast preference to boolean Fast without both capabilities",
    async ({ model, supported, fast }) => {
      const omp = new OmpHarness({ initialModel: model, ultrafastSupported: supported });
      const config = {
        model: `${model.provider}/${model.id}`,
        featureValues: { fast_mode: "ultrafast" },
      };
      await omp.start(config);
      const speed = omp.features().find((feature) => feature.id === "fast_mode");
      if (fast) expect(speed).toMatchObject({ type: "toggle", value: false });
      else expect(speed).toBeUndefined();
      expect(omp.timeline()).toContainEqual({
        type: "extension_notification",
        level: "warning",
        message:
          "OMP Ultrafast is unavailable for this session. Your speed preference has been kept.",
      });
      await expect(omp.setFeature("fast_mode", "ultrafast")).rejects.toThrow("unavailable");
      expect(omp.fastModeRequests()).toEqual([]);
      expect(omp.runtime().setFastModeTierRequests).toEqual([]);
    },
  );

  test.each(ultrafastModels)(
    "preserves Ultra across unsupported models: $provider/$api",
    async (candidate) => {
      const omp = new OmpHarness({ initialModel: candidate, ultrafastSupported: true });
      await omp.start({ model: `${candidate.provider}/${candidate.id}` });
      await omp.setFeature("fast_mode", "ultrafast");
      await omp.setModel("openai-codex", "older", {
        api: "openai-codex-responses",
        serviceTiers: ["priority"],
      });
      expect(omp.features()).toContainEqual(
        expect.objectContaining({ id: "fast_mode", type: "toggle", value: false }),
      );
      expect(omp.runtime().state.fastModeTier).toBe("ultrafast");
      expect(omp.runtime().state.fastModeActive).toBe(false);
      expect(omp.timeline()).toContainEqual(
        expect.objectContaining({ type: "extension_notification", level: "warning" }),
      );
      await omp.setModel("anthropic", "claude-opus-5-5", { api: "anthropic-messages" });
      expect(omp.features()).toContainEqual(
        expect.objectContaining({ id: "fast_mode", type: "toggle", value: false }),
      );
      await omp.setModel(candidate.provider, candidate.id, candidate);
      expect(omp.features()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "fast_mode", type: "select", value: "ultrafast" }),
        ]),
      );
      expect(omp.runtime().setFastModeTierRequests).toEqual(["ultrafast"]);
      expect(omp.fastModeRequests()).toEqual([]);
    },
  );

  test("shows only the live native tiers when priority is not declared", async () => {
    const model = { ...ultrafastModel, serviceTiers: ["ultrafast"] };
    const omp = new OmpHarness({ initialModel: model, ultrafastSupported: true });
    await omp.start({
      model: `${model.provider}/${model.id}`,
      featureValues: { fast_mode: "on" },
    });
    expect(omp.features().find((feature) => feature.id === "fast_mode")).toMatchObject({
      type: "select",
      value: "off",
      options: [{ id: "off" }, { id: "ultrafast" }],
    });
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({ type: "extension_notification", level: "warning" }),
    );
    await expect(omp.setFeature("fast_mode", "on")).rejects.toThrow("Fast is unavailable");
    await omp.setFeature("fast_mode", "ultrafast");
    expect(omp.runtime().setFastModeTierRequests).toEqual(["ultrafast"]);
    expect(omp.fastModeRequests()).toEqual([]);
  });

  test("keeps rejected and failed native tier selections out of values and notices", async () => {
    const omp = new OmpHarness({ initialModel: ultrafastModel, ultrafastSupported: true });
    await omp.start({ model: "openai-codex/gpt-6.1-sol" });
    const setter = vi.spyOn(omp.runtime(), "setFastModeTier");
    setter.mockRejectedValueOnce(new Error("Native tier update failed"));
    await expect(omp.setFeature("fast_mode", "ultrafast")).rejects.toThrow(
      "Native tier update failed",
    );
    setter.mockResolvedValueOnce({ enabled: true, active: true, tier: "priority" });
    await expect(omp.setFeature("fast_mode", "ultrafast")).rejects.toThrow("did not apply");
    await expect(omp.setFeature("fast_mode", "ultra")).rejects.toThrow("Invalid OMP fast mode");
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "fast_mode", type: "select", value: "off" }),
      ]),
    );
    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);
    await omp.setModel(ultrafastModel.provider, ultrafastModel.id, ultrafastModel);
    expect(omp.runtime().setFastModeTierRequests).toEqual([]);
    setter.mockRestore();
  });

  test("reports native truth after an unknown-outcome tier update without claiming success", async () => {
    const omp = new OmpHarness({ initialModel: ultrafastModel, ultrafastSupported: true });
    await omp.start({ model: "openai-codex/gpt-6.1-sol" });
    const setter = vi.spyOn(omp.runtime(), "setFastModeTier").mockImplementationOnce(async () => {
      omp.runtime().state.fastModeTier = "ultrafast";
      omp.runtime().state.fastModeEnabled = true;
      omp.runtime().state.fastModeActive = true;
      throw new Error("Lost native response");
    });
    await expect(omp.setFeature("fast_mode", "ultrafast")).rejects.toThrow("Lost native response");
    expect(omp.features()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "fast_mode", type: "select", value: "ultrafast" }),
      ]),
    );
    expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);
    setter.mockRestore();
  });

  test("does not present inherited native Flex as Standard", async () => {
    const omp = new OmpHarness({
      initialModel: ultrafastModel,
      ultrafastSupported: true,
      initialFastModeTier: "flex",
    });
    await omp.start({ model: "openai-codex/gpt-6.1-sol" });
    expect(omp.features()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "fast_mode" })]),
    );
    expect(omp.runtime().state.fastModeTier).toBe("flex");
    expect(omp.runtime().setFastModeTierRequests).toEqual([]);
  });

  test.each([
    { enabled: false, active: false },
    { enabled: true, active: false },
  ])(
    "rejects a boolean Fast RPC that acknowledges an unavailable tier: $enabled/$active",
    async (result) => {
      const omp = new OmpHarness({ initialModel: fastModels[0] });
      await omp.start({ model: "openai-codex/gpt-5.6" });
      const setter = vi.spyOn(omp.runtime(), "setFastMode").mockResolvedValueOnce(result);
      await expect(omp.setFeature("fast_mode", true)).rejects.toThrow("did not apply");
      expect(omp.features()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "fast_mode", type: "toggle", value: false }),
        ]),
      );
      expect(omp.timeline().filter((item) => item.type === "system_notice")).toEqual([]);
      setter.mockRestore();
    },
  );

  test("serializes tier choices with model switches before checking capability", async () => {
    const omp = new OmpHarness({ initialModel: ultrafastModel, ultrafastSupported: true });
    await omp.start({ model: "openai-codex/gpt-6.1-sol" });
    const held = Promise.withResolvers<void>();
    const original = omp.runtime().setFastModeTier.bind(omp.runtime());
    const setter = vi
      .spyOn(omp.runtime(), "setFastModeTier")
      .mockImplementationOnce(async (value, model) => {
        await held.promise;
        return original(value, model);
      });
    const select = omp.setFeature("fast_mode", "ultrafast");
    const switchModel = omp.setModel("anthropic", "claude-opus-5-5", { api: "anthropic-messages" });
    await Promise.resolve();
    expect(omp.runtime().setModelRequests).toEqual([]);
    held.resolve();
    await select;
    await switchModel;
    expect(omp.features()).toContainEqual(
      expect.objectContaining({ id: "fast_mode", type: "toggle", value: false }),
    );
    expect(omp.runtime().setFastModeTierRequests).toEqual(["ultrafast"]);
    expect(omp.fastModeRequests()).toEqual([]);
    setter.mockRestore();
  });

  test("enables fast mode for custom GPT models on OpenAI wire APIs", async () => {
    const omp = new OmpHarness({
      initialModel: {
        provider: "mintcat-1",
        id: "gpt-5.6-sol",
        name: "GPT-5.6-Sol",
        api: "openai-responses",
      },
    });
    await omp.start({ model: "mintcat-1/gpt-5.6-sol" });

    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode" }),
      expect.objectContaining({
        id: "fast_mode",
        type: "toggle",
        value: false,
      }),
    ]);

    await omp.setFeature("fast_mode", true);
    expect(omp.fastModeRequests()).toEqual([true]);
  });

  test("hides fast mode for non-GPT models that only reuse an OpenAI wire format", async () => {
    const omp = new OmpHarness({
      initialModel: {
        provider: "kimi",
        id: "kimi-k3",
        name: "Kimi K3",
        api: "openai-completions",
      },
    });
    await omp.start({ model: "kimi/kimi-k3" });

    expect(omp.features()).toEqual([expect.objectContaining({ id: "workflow_mode" })]);
    await expect(omp.setFeature("fast_mode", true)).rejects.toThrow(
      "OMP fast mode is unavailable for the current model",
    );
  });

  test.each(["openai-codex/gpt-5.6", "anthropic/claude-opus-5-5"])(
    "hides fast mode when the installed OMP RPC does not support it for %s",
    async (model) => {
      const omp = new OmpHarness({ fastModeSupported: false });
      await omp.start({
        model,
        featureValues: { fast_mode: true },
      });

      expect(omp.features()).toEqual([expect.objectContaining({ id: "workflow_mode" })]);
      expect(omp.fastModeRequests()).toEqual([]);
      await expect(omp.setFeature("fast_mode", true)).rejects.toThrow(
        "OMP fast mode is unavailable for the current model",
      );
    },
  );

  test("hides OAuth account selection for custom providers", async () => {
    const omp = new OmpHarness({
      oauthAccounts: [
        { credentialId: 7, provider: "custom-openai" },
        { credentialId: 8, provider: "custom-openai" },
      ],
    });
    await omp.start({
      model: "custom-openai/model",
      featureValues: { oauth_account_credential: "7" },
    });

    expect(omp.features()).toEqual([expect.objectContaining({ id: "workflow_mode" })]);
    expect(omp.recordedPrompts()).toEqual([]);
  });

  test("registers native host tools and exposes their capabilities", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" }, createToolCatalog());

    expect(omp.registeredHostTools()).toEqual([
      [expect.objectContaining({ name: "create_agent" })],
    ]);
    expect(omp.capabilities()).toMatchObject({
      supportsMcpServers: false,
      supportsNativePaseoTools: true,
    });
  });

  test("preserves max as the selected thinking option", async () => {
    const omp = new OmpHarness();
    await omp.start({ thinkingOptionId: "max" });

    expect(omp.launchConfiguration().argv).toEqual(expect.arrayContaining(["--thinking", "max"]));
  });

  test("keeps the first Plan prompt inside the native read-only workflow", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask", featureValues: { workflow_mode: "plan" } });
    await omp.runPrompt("design the change", "ready");
    expect(omp.runtime().planState.enabled).toBe(true);
    await expect(omp.currentMode()).resolves.toBe("ask");
  });

  test("rejects unknown workflows before starting or changing a session", async () => {
    const omp = new OmpHarness();
    await expect(omp.start({ featureValues: { workflow_mode: "unknown" } })).rejects.toThrow(
      "Invalid OMP workflow",
    );
    expect(omp.launchCount()).toBe(0);

    await omp.start({ featureValues: { workflow_mode: "chat" } });
    await expect(omp.setFeature("workflow_mode", "unknown")).rejects.toThrow(
      "Invalid OMP workflow",
    );
    expect(omp.features()).toContainEqual(
      expect.objectContaining({ id: "workflow_mode", value: "chat" }),
    );
  });

  test("restricts active tools to read/glob/grep in chat workflow and restores them on exit", async () => {
    const omp = new OmpHarness();
    await omp.start({
      modeId: "full",
      featureValues: { workflow_mode: "chat" },
    });

    expect(omp.runtime().activeToolSetRequests).toEqual([["read", "glob", "grep"]]);
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "chat" }),
    ]);

    await omp.runPrompt("explain architecture", "summary");
    expect(omp.recordedPrompts()[0]?.message).toContain("Chat mode active for this turn.");
    expect(omp.recordedPrompts()[0]?.message).toContain("explain architecture");
    expect(
      omp
        .timeline()
        .filter((item) => item.type === "user_message")
        .map((item) => item.text),
    ).toEqual(["explain architecture"]);

    await omp.setFeature("workflow_mode", "standard");
    expect(omp.runtime().activeToolSetRequests).toEqual([["read", "glob", "grep"], null]);

    await omp.runPrompt("now apply the edit", "done");
    expect(omp.recordedPrompts()[1]?.message).toContain("Chat mode is inactive for this turn.");
    expect(omp.recordedPrompts()[1]?.message).toContain("now apply the edit");
  });

  test("starts a saved Goal on the first prompt and drops it before entering Chat or Plan", async () => {
    const omp = new OmpHarness();
    await omp.start({
      modeId: "ask",
      featureValues: { workflow_mode: "goal", goal_objective: "Ship the feature" },
    });
    expect(omp.features()).toContainEqual(
      expect.objectContaining({
        id: "workflow_mode",
        value: "goal",
        options: expect.arrayContaining([{ id: "goal", label: "Goal" }]),
      }),
    );
    expect(omp.runtime().goalRequests).toEqual([]);
    await omp.runPrompt("finish feature", "working");
    expect(omp.runtime().state.goal?.goal).toMatchObject({
      objective: "Ship the feature",
      status: "active",
    });
    expect(omp.runtime().setThinkingLevelRequests).toEqual([]);

    await omp.setFeature("workflow_mode", "chat");
    expect(omp.runtime().state.goal).toBeNull();
    await omp.runPrompt("just answer a question", "answer");
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual([
      "finish feature",
      expect.stringContaining("Chat mode active for this turn."),
    ]);

    await omp.setFeature("workflow_mode", "plan");
    expect(omp.runtime().activeToolSetRequests).toEqual([["read", "glob", "grep"], null]);
  });

  test("does not persist chat workflow when runtime rejects setActiveTools", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" });
    omp.runtime().setActiveToolsError = new Error("Unsupported command: set_active_tools");

    await expect(omp.setFeature("workflow_mode", "chat")).rejects.toThrow(
      "Unsupported command: set_active_tools",
    );
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    ]);
  });

  test("suppresses desktop plugin prompts while chat workflow is active", async () => {
    const omp = new OmpHarness();
    await omp.start({
      modeId: "full",
      featureValues: { workflow_mode: "chat" },
    });

    omp.runtime().emit({ type: "desktop_plugin_prompt_request", id: "plugin-req-1" });
    expect(omp.runtime().pluginPromptResults).toEqual([{ id: "plugin-req-1", contributions: [] }]);
  });

  test("switches native Plan to Team and exposes only trusted lead tools until exit", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    const ordinary = createToolCatalog();
    const team = createToolCatalog("team_list");
    const executeTeamTool = vi.spyOn(team, "executeTool");
    await omp.start(
      { modeId: "ask", featureValues: { workflow_mode: "plan", workflow_locale: "en" } },
      ordinary,
      { available: true, tools: team },
    );
    const runtime = omp.runtime();
    expect(runtime.hostToolSetRequests.flat().map((tool) => tool.name)).toEqual(["create_agent"]);

    await omp.setFeature("workflow_mode", "team");
    expect(runtime.planModeChanges).toEqual([true, false]);
    expect(runtime.hostToolSetRequests.at(-1)).toEqual([
      expect.objectContaining({ name: "team_list", loadMode: "essential" }),
    ]);
    expect(runtime.activeToolSetRequests.at(-1)).toEqual([
      "read",
      "glob",
      "grep",
      "ask",
      "team_list",
    ]);
    expect(runtime.activeToolRoles.at(-1)).toBe("lead");
    await expect(omp.commands()).resolves.toEqual([]);
    await expect(omp.runOutOfBand("/compact")).rejects.toThrow("did not recognize");
    await expect(omp.startTurn("not admitted")).rejects.toThrow("trusted Desktop admission");

    const prompt = "/skill:review keep this as user text";
    await omp.requireStartTurn(prompt, { desktopTeamBrief: "Lead-only team instructions" });
    const nativePrompt = omp.recordedPrompts()[0]!.message;
    expect(nativePrompt).not.toMatch(/^\s*\//);
    expect(nativePrompt).toContain("Lead-only team instructions");
    expect(getOmpWorkflowDisplayText(nativePrompt)).toBe(prompt);

    runtime.emit({ type: "desktop_plugin_prompt_request", id: "team-plugin" });
    expect(runtime.pluginPromptResults).toEqual([{ id: "team-plugin", contributions: [] }]);
    const invokeHostTool = (toolName: string) => {
      const result = runtime.nextHostToolResult();
      runtime.emit({
        type: "host_tool_call",
        id: toolName,
        toolCallId: toolName,
        toolName,
        arguments: {},
      });
      return result;
    };
    await expect(invokeHostTool("create_agent")).resolves.toMatchObject({ isError: true });
    await expect(invokeHostTool("team_list")).resolves.toMatchObject({ id: "team_list" });
    expect(executeTeamTool).toHaveBeenCalledOnce();

    runtime.beginTurn();
    runtime.acceptPrompt(nativePrompt, "team-user");
    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      responseId: "team-assistant",
    });
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
    await omp.setFeature("workflow_mode", "chat");
    expect(runtime.hostToolSetRequests.at(-1)?.map((tool) => tool.name)).toEqual(["create_agent"]);
    expect(runtime.activeToolSetRequests.at(-1)).toEqual(["read", "glob", "grep"]);
    expect(runtime.activeToolRoles.at(-1)).toBeUndefined();
    await expect(invokeHostTool("team_list")).resolves.toMatchObject({ isError: true });
  });

  test("publishes the selected workflow when native state refreshes during the Team switch", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    await omp.start({ featureValues: { workflow_mode: "standard" } }, undefined, {
      available: true,
      tools: createToolCatalog("team_list"),
    });
    const runtime = omp.runtime();
    const setActiveTools = runtime.setActiveTools.bind(runtime);
    vi.spyOn(runtime, "setActiveTools").mockImplementation(async (...args) => {
      await omp.runtimeInfo();
      return setActiveTools(...args);
    });
    await omp.setFeature("workflow_mode", "team");
    expect(omp.features()).toContainEqual(
      expect.objectContaining({ id: "workflow_mode", value: "team" }),
    );
    await omp.setFeature("workflow_mode", "standard");
    expect(omp.features()).toContainEqual(
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    );
  });

  test.each([
    { role: "lead", worker: undefined },
    { role: "read-only worker", worker: { readOnly: true } },
    { role: "writable worker", worker: { readOnly: false } },
  ])(
    "retains the $role allowlist across turns while native cleanup is pending",
    async ({ worker }) => {
      const omp = new OmpHarness({ teamAvailable: true });
      await omp.start(
        { modeId: "full", featureValues: { workflow_mode: worker ? "standard" : "team" } },
        createToolCatalog(),
        { available: true, worker, tools: createToolCatalog("team_list") },
      );
      const runtime = omp.runtime();
      const activate = vi.spyOn(runtime, "setActiveTools");
      const register = vi.spyOn(runtime, "setHostTools");
      // Terminal output and get_state can report idle before native prompt cleanup
      // releases its snapshot-mutation gate. Prompt admission itself remains supported.
      runtime.holdNextPrompt();
      await omp.requireStartTurn("first", { desktopTeamBrief: "Trusted Team instructions" });
      runtime.beginTurn();
      runtime.acceptPrompt(runtime.prompts.at(-1)!.message, "first-user");
      runtime.finishTurn({ role: "assistant", content: [{ type: "text", text: "first done" }] });
      await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
      runtime.setActiveToolsError = new Error("Desktop Team tool presentation denied");

      for (const input of ["second", "third"]) {
        await omp.requireStartTurn(input, { desktopTeamBrief: "Trusted Team instructions" });
        runtime.beginTurn();
        runtime.acceptPrompt(runtime.prompts.at(-1)!.message, `${input}-user`);
        runtime.finishTurn({
          role: "assistant",
          content: [{ type: "text", text: `${input} done` }],
        });
        await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(input === "second" ? 2 : 3));
      }
      await runtime.releaseHeldPrompt();
      expect(runtime.prompts).toHaveLength(3);
      expect(activate).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(runtime.activeToolRoles).toEqual([worker ? "worker" : "lead"]);
      expect(runtime.activeToolSetRequests).toHaveLength(1);
    },
  );

  test("refreshes Team registration when catalog names or same-name schemas change", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    const team = createToolCatalog("team_list");
    await omp.start({ featureValues: { workflow_mode: "team" } }, undefined, {
      available: true,
      tools: team,
    });
    const runtime = omp.runtime();
    team.tools = new Map([...team.tools, ...createToolCatalog("team_read_mailbox").tools]);
    await omp.requireStartTurn("read mailbox", { desktopTeamBrief: "Lead" });
    expect(runtime.hostToolSetRequests.at(-1)?.map((tool) => tool.name)).toEqual([
      "team_list",
      "team_read_mailbox",
    ]);
    expect(runtime.activeToolSetRequests.at(-1)).toContain("team_read_mailbox");
    runtime.beginTurn();
    runtime.acceptPrompt(runtime.prompts.at(-1)!.message, "mailbox-user");
    runtime.finishTurn({ role: "assistant", content: [{ type: "text", text: "done" }] });
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));

    team.tools.get("team_read_mailbox")!.inputJsonSchema = {
      type: "object",
      properties: { after: { type: "integer" } },
    };
    await omp.requireStartTurn("read next page", { desktopTeamBrief: "Lead" });
    expect(runtime.hostToolSetRequests).toHaveLength(3);
    expect(runtime.hostToolSetRequests.at(-1)).toContainEqual(
      expect.objectContaining({
        name: "team_read_mailbox",
        parameters: team.tools.get("team_read_mailbox")!.inputJsonSchema,
      }),
    );
    expect(runtime.activeToolSetRequests).toHaveLength(3);
  });

  test("preserves confirmed Team tools when a preflight state read fails without mutation", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    await omp.start({ featureValues: { workflow_mode: "team" } }, undefined, {
      available: true,
      tools: createToolCatalog("team_list"),
    });
    const runtime = omp.runtime();
    runtime.getStateError = new Error("State read unavailable");
    await expect(omp.startTurn("first", { desktopTeamBrief: "Lead" })).rejects.toThrow(
      "State read unavailable",
    );
    expect(runtime.prompts).toEqual([]);
    runtime.getStateError = null;
    await omp.requireStartTurn("second", { desktopTeamBrief: "Lead" });
    expect(runtime.activeToolSetRequests).toHaveLength(1);
    expect(runtime.prompts).toHaveLength(1);
  });

  test.each(["extra tool", "missing tool", "changed session", "missing inventory"] as const)(
    "does not reuse Team confirmation after native %s",
    async (change) => {
      const omp = new OmpHarness({ teamAvailable: true });
      await omp.start({ featureValues: { workflow_mode: "team" } }, undefined, {
        available: true,
        tools: createToolCatalog("team_list"),
      });
      const runtime = omp.runtime();
      if (change === "extra tool") runtime.state.dumpTools!.push({ name: "task" });
      if (change === "missing tool") {
        runtime.state.dumpTools = runtime.state.dumpTools!.filter(
          (tool) => tool.name !== "team_list",
        );
      }
      if (change === "changed session") runtime.state.sessionId = "different-native-session";
      if (change === "missing inventory") delete runtime.state.dumpTools;
      runtime.setActiveToolsError = new Error("Desktop Team tool presentation denied");
      await expect(omp.startTurn("dispatch", { desktopTeamBrief: "Lead" })).rejects.toThrow(
        "Desktop Team tool presentation denied",
      );
      await expect(omp.startTurn("dispatch", { desktopTeamBrief: "Lead" })).rejects.toThrow(
        "Team tool configuration is not ready",
      );
      expect(runtime.prompts).toEqual([]);
    },
  );

  test("reconfigures the native allowlist when a Worker's read-only policy changes", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    const worker = { readOnly: false };
    await omp.start({ modeId: "full" }, undefined, {
      available: true,
      worker,
      tools: createToolCatalog("team_list"),
    });
    const runtime = omp.runtime();
    expect(runtime.activeToolSetRequests[0]).toContain("write");
    worker.readOnly = true;
    await omp.requireStartTurn("inspect", { desktopTeamBrief: "Read-only Worker" });
    expect(runtime.activeToolSetRequests).toHaveLength(2);
    expect(runtime.activeToolSetRequests.at(-1)).toEqual([
      "read",
      "glob",
      "grep",
      "ask",
      "team_list",
    ]);
  });

  test("does not reuse a Lead presentation on a native Worker session", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    await omp.start({ featureValues: { workflow_mode: "team" } }, undefined, {
      available: true,
      tools: createToolCatalog("team_list"),
    });
    const runtime = omp.runtime();
    runtime.state.desktopTeamWorker = true;
    await expect(omp.startTurn("dispatch", { desktopTeamBrief: "Lead" })).rejects.toThrow(
      "Team Worker support",
    );
    expect(runtime.prompts).toEqual([]);
  });

  test("requires native Team Worker capability and YOLO before prompting", async () => {
    const context = {
      available: true,
      worker: { readOnly: true },
      tools: createToolCatalog("team_list"),
    };
    const unsupported = new OmpHarness({ teamAvailable: true, teamWorkerAvailable: false });
    await expect(unsupported.start({ modeId: "full" }, undefined, context)).rejects.toThrow(
      "Team Worker support",
    );
    expect(unsupported.runtime().prompts).toEqual([]);
    expect(unsupported.runtime().hostToolSetRequests).toEqual([]);

    const omp = new OmpHarness({ teamAvailable: true });
    await omp.start({ modeId: "full" }, createToolCatalog(), context);
    const runtime = omp.runtime();
    expect(omp.features()[0]).toMatchObject({
      options: expect.not.arrayContaining([expect.objectContaining({ id: "goal" })]),
    });
    await expect(omp.controlGoal("start")).rejects.toThrow("not selected");
    expect(runtime.activeToolRoles).toEqual(["worker"]);
    expect(runtime.activeToolSetRequests).toEqual([["read", "glob", "grep", "ask", "team_list"]]);
    expect(runtime.hostToolSetRequests.flat().map((tool) => tool.name)).toEqual(["team_list"]);
    await expect(omp.setMode("ask")).rejects.toThrow("Worker's approval mode");
    expect(runtime.state).toMatchObject({ desktopTeamWorker: true, approvalMode: "yolo" });
    runtime.state.approvalMode = "write";
    await expect(omp.startTurn("read", { desktopTeamBrief: "Inspect only" })).rejects.toThrow(
      "Team Worker support",
    );
    expect(runtime.prompts).toEqual([]);
  });

  test("rejects a Worker if the live model lacks Persistent or the SDK lowered the level", async () => {
    const context = {
      available: true,
      worker: { readOnly: true },
      tools: createToolCatalog("team_list"),
    };
    const config = { modeId: "full", model: "openai-codex/codex", thinkingOptionId: "persistent" };
    const unsupported = new OmpHarness({ teamAvailable: true });
    await expect(unsupported.start(config, undefined, context)).rejects.toThrow(
      /Persistent thinking is unavailable/,
    );

    const clamped = new OmpHarness({
      teamAvailable: true,
      initialModel: persistentModel,
      initialThinkingLevel: "high",
    });
    await expect(clamped.start(config, undefined, context)).rejects.toThrow(/Persistent/);
    expect(clamped.runtime().setThinkingLevelRequests).toEqual([]);
  });

  test("does not send a Worker prompt after losing its Persistent assignment", async () => {
    const omp = new OmpHarness({
      teamAvailable: true,
      initialModel: persistentModel,
      initialThinkingLevel: "persistent",
    });
    await omp.start(
      { modeId: "full", model: "openai-codex/codex", thinkingOptionId: "persistent" },
      undefined,
      { available: true, worker: { readOnly: false }, tools: createToolCatalog("team_list") },
    );
    omp.runtime().state.thinkingLevel = "high";
    await expect(omp.startTurn("edit", { desktopTeamBrief: "Implement" })).rejects.toThrow(
      /Persistent/,
    );
    expect(omp.recordedPrompts()).toEqual([]);
    await omp.close();
  });

  test("keeps the native tier untouched without a Worker speed assignment", async () => {
    const omp = new OmpHarness({
      teamAvailable: true,
      initialModel: ultrafastModel,
      ultrafastSupported: true,
      initialFastModeTier: "ultrafast",
    });
    await omp.start({ modeId: "full", model: "openai-codex/gpt-6.1-sol" }, undefined, {
      available: true,
      worker: { readOnly: false },
      tools: createToolCatalog("team_list"),
    });
    expect(omp.runtime().state.fastModeTier).toBe("ultrafast");
    expect(omp.runtime().setFastModeTierRequests).toEqual([]);
    expect(omp.fastModeRequests()).toEqual([]);
    await expect(omp.setFeature("fast_mode", "off")).rejects.toThrow(/Worker/);
    await omp.close();
  });

  test("matches explicit Fast on a toggle-only Worker and fails closed if it stops being active", async () => {
    const omp = new OmpHarness({ teamAvailable: true, initialModel: fastModels[1] });
    await omp.start(
      { modeId: "full", model: "anthropic/claude-opus-5-5", featureValues: { fast_mode: "on" } },
      undefined,
      { available: true, worker: { readOnly: true }, tools: createToolCatalog("team_list") },
    );
    expect(omp.runtime().state).toMatchObject({ fastModeEnabled: true, fastModeActive: true });
    omp.runtime().state.fastModeActive = false;
    await expect(omp.startTurn("read", { desktopTeamBrief: "Inspect only" })).rejects.toThrow(
      /Worker speed/,
    );
    expect(omp.recordedPrompts()).toEqual([]);
    await omp.close();
  });

  test("keeps Team reconfiguration fail-closed on extra tools and recovers only after confirmation", async () => {
    const omp = new OmpHarness({ teamAvailable: true });
    await omp.start({ featureValues: { workflow_mode: "team" } }, undefined, {
      available: true,
      tools: createToolCatalog("team_list"),
    });
    const runtime = omp.runtime();
    vi.spyOn(runtime, "setActiveTools").mockResolvedValueOnce(["read", "team_list", "task"]);
    await expect(omp.setFeature("workflow_mode", "team")).rejects.toThrow("Team tool allowlist");
    await expect(omp.startTurn("dispatch", { desktopTeamBrief: "Lead" })).rejects.toThrow(
      "Team tool configuration is not ready",
    );
    expect(runtime.prompts).toEqual([]);
    await omp.setFeature("workflow_mode", "team");
    await omp.requireStartTurn("dispatch", { desktopTeamBrief: "Lead" });
    expect(runtime.activeToolSetRequests).toHaveLength(2);
    expect(runtime.hostToolSetRequests).toHaveLength(3);
    expect(runtime.prompts).toHaveLength(1);
  });

  test("steers a running turn without aborting it", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("keep working");

    await expect(omp.steerActiveTurn("ACK", turnId)).resolves.toEqual({
      status: "accepted",
      userMessageEcho: "provider",
    });

    expect(omp.runtime().steerRequests).toEqual([{ message: "ACK", imageCount: 0 }]);
    expect(omp.wasAborted()).toBe(false);
  });

  test("explicit Stop withdraws queued steering once and accepts a later continuation", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("keep working");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt("keep working", "initial-message");
    const onConsumed = vi.fn();
    await omp.steerActiveTurn("继续", turnId, { clientMessageId: "queued-client", onConsumed });
    runtime.restoredQueue = { steering: [{ text: "继续" }], followUp: [] };

    await omp.interrupt();

    expect(runtime.abortAndRestoreQueueRequested).toBe(true);
    expect(onConsumed).not.toHaveBeenCalled();
    expect(
      omp.timeline().filter((item) => item.type === "user_message" && item.text === "继续"),
    ).toEqual([expect.objectContaining({ clientMessageId: "queued-client" })]);
    await omp.runPrompt("continue after Stop", "visible answer");
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: "visible answer",
      }),
    );
  });

  test("forced runtime termination waits for actual host execution settlement and fences late events", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const cleanup = Promise.withResolvers<void>();
    const catalog = createToolCatalog();
    catalog.executeTool = async (_name, _input, context = {}) => {
      started.resolve(context.signal!);
      await cleanup.promise;
      return { content: [{ type: "text", text: "late host result" }] };
    };
    const omp = new OmpHarness();
    await omp.start({}, catalog);
    await omp.requireStartTurn("perform host operation");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({
      type: "host_tool_call",
      id: "recovery-host",
      toolCallId: "recovery-operation",
      toolName: "create_agent",
      arguments: {},
    });
    const signal = await started.promise;
    vi.useFakeTimers();
    try {
      const recovery = expect(omp.terminate()).rejects.toThrow("host tool work has not settled");
      await vi.advanceTimersByTimeAsync(2_000);
      await recovery;
      expect(runtime.closed).toBe(true);
      expect(signal.aborted).toBe(true);
      const before = omp.timeline();
      runtime.emit({
        type: "extension_error",
        extensionPath: "/home/user/plugin.ts",
        event: "session_start",
        error: "stale",
      });
      runtime.emit({ type: "agent_start" });
      runtime.streamAssistantText("stale output");
      expect(omp.timeline()).toEqual(before);
      cleanup.resolve();
      await Promise.resolve();
      await omp.terminate();
      expect(runtime.hostToolResults).toEqual([]);
      const promptCount = runtime.prompts.length;
      await expect(omp.startTurn("cannot reuse a dead runtime")).rejects.toBeInstanceOf(Error);
      expect(runtime.prompts).toHaveLength(promptCount);
    } finally {
      cleanup.resolve();
      vi.useRealTimers();
    }
  });

  test("forced termination does not claim success when the provider cannot confirm process exit", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();
    const close = runtime.close.bind(runtime);
    runtime.close = async () => {
      throw new Error("process exit could not be confirmed");
    };
    await expect(omp.terminate()).rejects.toThrow("process exit could not be confirmed");
    const promptCount = runtime.prompts.length;
    await expect(omp.startTurn("unsafe new work")).rejects.toBeInstanceOf(Error);
    expect(runtime.prompts).toHaveLength(promptCount);
    runtime.close = close;
    await expect(omp.terminate()).resolves.toBeUndefined();
  });

  test.each(["user", "replacement"] as const)(
    "%s cancellation waits for canceled host tool execution to finish before acknowledging",
    async (reason) => {
      const started = deferred<AbortSignal>();
      const cleanup = deferred<void>();
      const catalog = createToolCatalog();
      catalog.executeTool = async (_name, _input, context = {}) => {
        started.resolve(context.signal!);
        await cleanup.promise;
        return { content: [] };
      };
      const omp = new OmpHarness();
      await omp.start({}, catalog);
      await omp.requireStartTurn("perform host operation");
      const runtime = omp.runtime();
      runtime.beginTurn();
      runtime.emit({
        type: "host_tool_call",
        id: "host-stop",
        toolCallId: "host-operation",
        toolName: "create_agent",
        arguments: {},
      });
      const signal = await started.promise;
      runtime.onAbort = () => {
        runtime.emit({
          type: "host_tool_cancel",
          id: "cancel-stop",
          targetId: "host-stop",
        });
        runtime.finishTurn({ role: "assistant", content: [], stopReason: "aborted" });
      };
      let acknowledged = false;
      const stopped = omp.interrupt(reason).then(() => {
        acknowledged = true;
        return undefined;
      });
      try {
        await waitForImmediate();
        expect(signal.aborted).toBe(true);
        expect(acknowledged).toBe(false);
        expect(omp.canceledTurnCount()).toBe(0);
        runtime.finishTurnWithEmptyAgentEnd({
          role: "assistant",
          content: [],
          stopReason: "length",
        });
        expect(runtime.followUpRequests).toEqual([]);
        cleanup.resolve();
        await stopped;
        expect(omp.canceledTurnCount()).toBe(1);
        expect(runtime.hostToolResults).toEqual([]);
        await omp.runPrompt("continue after cleanup", "continued");
        expect(omp.timeline()).toContainEqual(
          expect.objectContaining({
            type: "assistant_message",
            text: "continued",
          }),
        );
      } finally {
        cleanup.resolve();
        await stopped;
        await omp.close();
      }
    },
  );

  test("retains repeated original steering on a truncated Stop receipt without duplicating consumed input", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("keep working");
    const runtime = omp.runtime();
    runtime.beginTurn();
    await omp.steerActiveTurn("consumed", turnId, { clientMessageId: "consumed-client" });
    runtime.acceptPrompt("consumed", "consumed-native");
    await omp.steerActiveTurn("继续", turnId, { clientMessageId: "queued-one" });
    await omp.steerActiveTurn("继续", turnId, { clientMessageId: "queued-two" });
    runtime.restoredQueue = {
      steering: [{ text: "继续" }],
      followUp: [],
      truncated: true,
      imagesDropped: true,
    };

    await omp.interrupt();

    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      expect.objectContaining({ text: "consumed", clientMessageId: "consumed-client" }),
      expect.objectContaining({ text: "继续", clientMessageId: "queued-one" }),
      expect.objectContaining({ text: "继续", clientMessageId: "queued-two" }),
    ]);
  });

  test.each(["replacement", "reload", "rewind"] as const)(
    "%s interrupt preserves ordinary native abort semantics",
    async (reason) => {
      const omp = new OmpHarness();
      await omp.start();
      await omp.requireStartTurn("keep working");
      await omp.interrupt(reason);
      expect(omp.runtime().abortRequested).toBe(true);
      expect(omp.runtime().abortAndRestoreQueueRequested).toBe(false);
    },
  );

  test("does not queue a length continuation while Stop is aborting", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("keep working");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.onAbort = () =>
      runtime.finishTurnWithEmptyAgentEnd({
        role: "assistant",
        content: [],
        stopReason: "length",
      });

    await omp.interrupt();

    expect(runtime.followUpRequests).toEqual([]);
  });

  test("distinguishes absent and mismatched steering targets", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.steerActiveTurn("too early", "missing-turn")).resolves.toEqual({
      status: "unavailable",
      reason: "no_active_turn",
    });

    const turnId = await omp.requireStartTurn("keep working");
    await expect(omp.steerActiveTurn("wrong target", `${turnId}-stale`)).resolves.toEqual({
      status: "unavailable",
      reason: "turn_mismatch",
    });
    expect(omp.runtime().steerRequests).toEqual([]);
  });

  test("keeps a parent steerable while a native subagent continues", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("delegate slow work");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt("delegate slow work", "initial-message");
    runtime.emit({
      type: "subagent_lifecycle",
      payload: {
        id: "child-1",
        agent: "task",
        status: "started",
        parentToolCallId: "task-1",
        index: 0,
      },
    });
    runtime.streamAssistantText("waiting for child", "assistant-before-yield");
    runtime.emit({
      type: "agent_end",
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "waiting for child" }],
          responseId: "assistant-before-yield",
        },
      ],
      isTerminal: false,
    });
    await waitForImmediate();

    await expect(
      omp.steerActiveTurn("change direction", turnId, {
        clientMessageId: "steer-client-message",
      }),
    ).resolves.toEqual({ status: "accepted", userMessageEcho: "provider" });
    runtime.acceptPrompt("change direction", "steer-native-message");

    expect(runtime.steerRequests).toEqual([{ message: "change direction", imageCount: 0 }]);
    expect(omp.timeline()).toContainEqual({
      type: "user_message",
      text: "change direction",
      messageId: "steer-native-message",
      clientMessageId: "steer-client-message",
    });
    expect(omp.subagentUpserts()).toEqual([{ id: "child-1", status: "running" }]);
    expect(omp.completedTurnCount()).toBe(0);
    expect(omp.wasAborted()).toBe(false);
  });

  test("correlates queued steered user messages when the provider consumes them", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("keep working", {
      clientMessageId: "initial-client-message",
    });
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt("keep working", "initial-native-message");

    await expect(
      omp.steerActiveTurn("change direction", turnId, {
        clientMessageId: "first-steer-client-message",
      }),
    ).resolves.toEqual({ status: "accepted", userMessageEcho: "provider" });
    await expect(
      omp.steerActiveTurn("add regression coverage", turnId, {
        clientMessageId: "second-steer-client-message",
      }),
    ).resolves.toEqual({ status: "accepted", userMessageEcho: "provider" });
    runtime.acceptPrompt("change direction", "first-steer-native-message");
    runtime.acceptPrompt("add regression coverage", "second-steer-native-message");

    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "keep working",
        messageId: "initial-native-message",
        clientMessageId: "initial-client-message",
      },
      {
        type: "user_message",
        text: "change direction",
        messageId: "first-steer-native-message",
        clientMessageId: "first-steer-client-message",
      },
      {
        type: "user_message",
        text: "add regression coverage",
        messageId: "second-steer-native-message",
        clientMessageId: "second-steer-client-message",
      },
    ]);
  });

  test("resumes a saved switch out of Plan in Standard mode", async () => {
    const omp = new OmpHarness({ initialPlanState: { enabled: true } });
    await omp.resume(
      {
        user: { id: "user-plan-history", text: "draft a plan" },
        assistant: { id: "assistant-plan-history", text: "ready" },
      },
      { featureValues: { workflow_mode: "enhanced", omp_workflow_resume_from: "plan" } },
    );
    await omp.runPrompt("implement it", "done");

    expect(omp.runtime().planState.enabled).toBe(false);
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(["implement it"]);
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    ]);
  });

  test("continues a standard turn when DeepSeek exhausts its output on reasoning", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "standard", workflow_locale: "zh-CN" } });
    await omp.requireStartTurn("finish the task");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt("finish the task", "user-1");
    const message = {
      role: "assistant" as const,
      content: [{ type: "thinking" as const, thinking: "working through the task" }],
      responseId: "reasoning-only",
      stopReason: "length",
    };
    runtime.emit({ type: "message_start", message });
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_delta", delta: "working through the task" },
    });
    runtime.finishTurn(message);
    await waitForImmediate();

    expect(omp.completedTurnCount()).toBe(0);
    expect(workflowDisplayRequests(runtime.followUpRequests)).toEqual([
      { message: "继续", imageCount: 0 },
    ]);
    runtime.beginTurn();
    runtime.streamAssistantText("task completed", "answer");
    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "task completed" }],
      responseId: "answer",
      stopReason: "stop",
    });
    await waitForImmediate();
    expect(omp.completedTurnCount()).toBe(1);
    expect(omp.timeline()).toContainEqual({ type: "reasoning", text: "working through the task" });
    expect(omp.timeline()).toContainEqual({
      type: "assistant_message",
      text: "task completed",
      messageId: "answer",
    });
  });

  test("automatically continues length-limited responses by default", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_locale: "zh-CN" } });

    const { completedBeforeContinuation, result } = await omp.runPromptAfterLengthContinuations(
      "finish the task",
      ["partial output", " more output"],
      " completed output",
    );

    expect(completedBeforeContinuation).toBe(false);
    expect(result).toMatchObject({
      finalText: "partial output more output completed output",
    });
    expect(workflowDisplayRequests(omp.runtime().followUpRequests)).toEqual([
      { message: "继续", imageCount: 0 },
      { message: "继续", imageCount: 0 },
    ]);
    expect(
      omp
        .timeline()
        .filter((item) => item.type === "user_message")
        .map((item) => item.text),
    ).toEqual(["finish the task", "继续"]);
    expect(omp.completedTurnCount()).toBe(1);
  });

  test.each([
    ["ar", "تابع"],
    ["en", "Continue"],
    ["es", "Continúa"],
    ["fr", "Continue"],
    ["ja", "続けて"],
    ["ko", "계속해"],
    ["pt-BR", "Continue"],
    ["ru", "Продолжай"],
    ["zh-CN", "继续"],
  ] as const)("uses the selected %s locale for length continuation", async (locale, expected) => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.setFeature("workflow_locale", locale);

    await omp.runPromptAfterLengthContinuations("finish the task", ["partial"], "done");

    expect(workflowDisplayRequests(omp.runtime().followUpRequests)).toEqual([
      { message: expected, imageCount: 0 },
    ]);
    expect(omp.runtime().followUpRequests[0]?.message).toContain(
      `Desktop tool intent locale: ${locale}`,
    );
  });

  test("surfaces a sanitized proxy rejection and keeps the session retryable", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const failure = await omp
      .runPromptWithTerminalAssistant("finish the task", "", {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorStatus: 407,
        errorMessage:
          "Proxy http://alice:secret@proxy.example refused to open a tunnel: 407 Auth Failed (code: ip_forbidden)",
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      "Provider request failed: proxy tunnel rejected (HTTP 407, ip_forbidden)",
    );
    expect((failure as Error).message).not.toContain("alice");
    expect((failure as Error).message).not.toContain("secret");

    await expect(omp.runPrompt("retry after proxy recovery", "recovered")).resolves.toBeDefined();
    expect(omp.failedTurnCount()).toBe(1);
    expect(omp.completedTurnCount()).toBe(1);
  });

  describe("OMP model request recovery", () => {
    const sessions = new Set<OmpHarness>();

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    afterEach(async () => {
      try {
        for (const session of sessions) await session.close();
      } finally {
        sessions.clear();
        vi.useRealTimers();
      }
    });

    async function startDefaultTurn(): Promise<OmpHarness> {
      const omp = new OmpHarness();
      sessions.add(omp);
      await omp.start();
      await omp.requireStartTurn("finish the task");
      omp.runtime().beginTurn();
      omp.runtime().acceptPrompt("finish the task", "user-1");
      return omp;
    }

    const streamError = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "Provider stream stalled while waiting for the next event",
    } satisfies OmpAgentMessage;

    function startNativeRetry(omp: OmpHarness) {
      const runtime = omp.runtime();
      runtime.emit({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 500,
        errorMessage: streamError.errorMessage,
      });
      runtime.emit({ type: "agent_end", messages: [streamError], isTerminal: false });
    }

    test("keeps the turn active during native retry and completes without adding a user message", async () => {
      const omp = await startDefaultTurn();
      const runtime = omp.runtime();
      startNativeRetry(omp);
      await waitForImmediate();
      expect(omp.failedTurnCount()).toBe(0);
      expect(omp.completedTurnCount()).toBe(0);
      expect(omp.runningToolCallIds()).toContain("omp-auto-retry:1");

      runtime.beginTurn();
      runtime.streamAssistantText("recovered", "recovery");
      runtime.emit({ type: "auto_retry_end", attempt: 1, success: true });
      runtime.finishTurn({
        role: "assistant",
        content: [{ type: "text", text: "recovered" }],
        stopReason: "stop",
      });
      await waitForImmediate();

      expect(omp.completedTurnCount()).toBe(1);
      expect(omp.failedTurnCount()).toBe(0);
      expect(omp.runningToolCallIds()).toEqual([]);
      expect(runtime.followUpRequests).toEqual([]);
      expect(
        omp.timeline().flatMap((item) => (item.type === "user_message" ? [item.text] : [])),
      ).toEqual(["finish the task"]);
    });

    test("reports a native retry budget exhaustion exactly once without starting another request", async () => {
      const omp = await startDefaultTurn();
      const runtime = omp.runtime();
      startNativeRetry(omp);
      runtime.emit({
        type: "auto_retry_end",
        attempt: 1,
        success: false,
        finalError: streamError.errorMessage,
      });
      runtime.finishTurn(streamError);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(omp.failedTurnCount()).toBe(1);
      expect(omp.completedTurnCount()).toBe(0);
      expect(omp.runningToolCallIds()).toEqual([]);
      expect(runtime.followUpRequests).toEqual([]);
      expect(omp.streamEvents()).toContainEqual(
        expect.objectContaining({
          type: "turn_failed",
          error: expect.stringContaining(streamError.errorMessage),
        }),
      );
    });

    test.each([
      ["success", true, "completed", 1, 0],
      ["exhaustion", false, "failed", 0, 1],
    ] as const)(
      "settles superseded native retry cards before the final answer on %s",
      async (_outcome, success, status, completedTurns, failedTurns) => {
        const omp = await startDefaultTurn();
        const runtime = omp.runtime();
        runtime.emit({
          type: "tool_execution_start",
          toolCallId: "unrelated-tool",
          toolName: "bash",
          args: { command: "sleep 30" },
        });
        startNativeRetry(omp);
        expect(omp.runningToolCallIds()).toEqual(["unrelated-tool", "omp-auto-retry:1"]);

        runtime.beginTurn();
        runtime.emit({
          type: "auto_retry_start",
          attempt: 2,
          maxAttempts: 3,
          delayMs: 500,
          errorMessage: streamError.errorMessage,
        });

        expect(omp.runningToolCallIds()).toEqual(["unrelated-tool", "omp-auto-retry:2"]);
        expect(nativeRetryItems(omp).map(nativeRetryCard)).toEqual([
          { callId: "omp-auto-retry:1", status: "running", error: null },
          {
            callId: "omp-auto-retry:1",
            status: "failed",
            error: "Superseded by OMP retry attempt 2",
          },
          { callId: "omp-auto-retry:2", status: "running", error: null },
        ]);
        expect(omp.completedTurnCount()).toBe(0);
        expect(omp.failedTurnCount()).toBe(0);

        runtime.emit({
          type: "auto_retry_end",
          attempt: 2,
          success,
          ...(success ? {} : { finalError: streamError.errorMessage }),
        });

        expect(omp.runningToolCallIds()).toEqual(["unrelated-tool"]);
        expect(nativeRetryItems(omp).at(-1)).toMatchObject({
          callId: "omp-auto-retry:2",
          status,
        });
        const retryItemsBeforeCompletion = nativeRetryItems(omp);

        runtime.emit({
          type: "tool_execution_end",
          toolCallId: "unrelated-tool",
          toolName: "bash",
          result: { content: [{ type: "text", text: "done" }] },
        });
        if (success) runtime.streamAssistantText("recovered", "recovery");
        runtime.finishTurn(
          success
            ? {
                role: "assistant",
                content: [{ type: "text", text: "recovered" }],
                stopReason: "stop",
              }
            : streamError,
        );
        await waitForImmediate();

        expect(nativeRetryItems(omp)).toEqual(retryItemsBeforeCompletion);
        expect(omp.runningToolCallIds()).toEqual([]);
        expect(omp.completedTurnCount()).toBe(completedTurns);
        expect(omp.failedTurnCount()).toBe(failedTurns);
        expect(runtime.followUpRequests).toEqual([]);
      },
    );

    test("settles an unobserved native retry end and allows attempt counts in a later independent sequence", async () => {
      const omp = await startDefaultTurn();
      const runtime = omp.runtime();
      startNativeRetry(omp);
      runtime.emit({ type: "auto_retry_end", attempt: 2, success: true });

      expect(omp.runningToolCallIds()).toEqual([]);
      expect(nativeRetryItems(omp).map(nativeRetryCard)).toEqual([
        { callId: "omp-auto-retry:1", status: "running", error: null },
        {
          callId: "omp-auto-retry:1",
          status: "failed",
          error: "OMP retry sequence ended at attempt 2",
        },
        { callId: "omp-auto-retry:2", status: "completed", error: null },
      ]);
      runtime.streamAssistantText("first recovery", "first-recovery");
      runtime.finishTurn({
        role: "assistant",
        content: [{ type: "text", text: "first recovery" }],
        stopReason: "stop",
      });
      await waitForImmediate();
      expect(omp.completedTurnCount()).toBe(1);
      expect(nativeRetryItems(omp)).toHaveLength(3);

      await omp.requireStartTurn("another request");
      runtime.beginTurn();
      runtime.acceptPrompt("another request", "user-2");
      startNativeRetry(omp);
      expect(omp.runningToolCallIds()).toEqual(["omp-auto-retry:1"]);
      runtime.beginTurn();
      runtime.emit({ type: "auto_retry_end", attempt: 1, success: true });
      expect(omp.runningToolCallIds()).toEqual([]);
      const retryItemsBeforeCompletion = nativeRetryItems(omp);
      runtime.streamAssistantText("second recovery", "second-recovery");
      runtime.finishTurn({
        role: "assistant",
        content: [{ type: "text", text: "second recovery" }],
        stopReason: "stop",
      });
      await waitForImmediate();

      expect(nativeRetryItems(omp)).toEqual(retryItemsBeforeCompletion);
      expect(nativeRetryItems(omp).slice(3)).toMatchObject([
        { callId: "omp-auto-retry:1", status: "running" },
        { callId: "omp-auto-retry:1", status: "completed" },
      ]);
      expect(omp.completedTurnCount()).toBe(2);
      expect(omp.failedTurnCount()).toBe(0);
      expect(omp.runningToolCallIds()).toEqual([]);
      expect(runtime.followUpRequests).toEqual([]);
    });

    test.each([
      ["invalid image", { errorStatus: 400, errorMessage: "Image data cannot be decoded" }],
      ["authentication failure", { errorStatus: 401 }],
      ["disconnected local source", { provider: "desktop-local", errorStatus: 410 }],
      ["failure without diagnostics", {}],
    ] as const)(
      "settles a terminal %s and accepts the next prompt",
      async (_label, diagnostics) => {
        const omp = await startDefaultTurn();
        const runtime = omp.runtime();
        runtime.finishTurnWithEmptyAgentEnd({
          role: "assistant",
          content: [],
          stopReason: "error",
          ...diagnostics,
        });
        await vi.advanceTimersByTimeAsync(10_000);

        expect(omp.failedTurnCount()).toBe(1);
        expect(omp.completedTurnCount()).toBe(0);
        expect(runtime.followUpRequests).toEqual([]);
        expect(omp.streamEvents()).toContainEqual(
          expect.objectContaining({
            type: "turn_failed",
            error: expect.stringContaining("stopReason=error"),
          }),
        );
        await omp.runPrompt("try a different request", "done");
        expect(omp.completedTurnCount()).toBe(1);
      },
    );

    test("stops native retry without restarting the canceled turn", async () => {
      const omp = await startDefaultTurn();
      const runtime = omp.runtime();
      startNativeRetry(omp);
      runtime.onAbort = () => {
        runtime.emit({
          type: "auto_retry_end",
          attempt: 1,
          success: false,
          finalError: "Retry cancelled",
        });
        runtime.finishTurn({ role: "assistant", content: [], stopReason: "aborted" });
      };
      await omp.interrupt();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(omp.canceledTurnCount()).toBe(1);
      expect(omp.completedTurnCount()).toBe(0);
      expect(omp.failedTurnCount()).toBe(0);
      expect(omp.runningToolCallIds()).toEqual([]);
      expect(runtime.followUpRequests).toEqual([]);
    });
  });

  test("separates planning conversation from the submitted artifact and approves its exact ID", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask", featureValues: { workflow_mode: "plan" } });
    const runtime = omp.runtime();

    await omp.runPrompt("design the change", "I checked the migration; the plan is ready.");
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.timeline().filter((item) => item.type === "assistant_message")).toEqual([
      {
        type: "assistant_message",
        text: "I checked the migration; the plan is ready.",
        messageId: "omp-assistant-1",
      },
    ]);

    const review = {
      id: "review-a",
      title: "Migration",
      path: "local://migration-plan.md",
      markdown: "# Migration\n\n1. Inspect\n2. Edit",
    };
    runtime.submitPlan(review);
    expect(omp.timeline().at(-1)).toEqual({
      type: "tool_call",
      callId: review.id,
      name: "plan",
      status: "completed",
      error: null,
      detail: { type: "plan", text: review.markdown, title: review.title, path: review.path },
    });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({
        id: review.id,
        kind: "plan",
        input: { plan: review.markdown },
        metadata: { planReviewId: review.id },
      }),
    ]);

    await omp.runPrompt("Add rollback steps.", "I revised the plan.");
    expect(omp.pendingPermissions()).toEqual([]);
    const revision = { ...review, id: "review-b", markdown: `${review.markdown}\n3. Roll back` };
    runtime.submitPlan(revision);
    await expect(omp.respondToPermission(review.id, { behavior: "allow" })).rejects.toThrow(
      "No pending permission",
    );
    await expect(
      omp.respondToPermission(revision.id, { behavior: "allow", selectedActionId: "implement" }),
    ).resolves.toBeUndefined();

    expect(runtime.planDecisions).toEqual([
      { reviewId: review.id, choice: "refine" },
      { reviewId: revision.id, choice: "approve" },
    ]);
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual([
      "design the change",
      "Add rollback steps.",
    ]);
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    ]);
    await expect(omp.currentMode()).resolves.toBe("ask");
  });

  test("leaving Plan dismisses the pending review without starting implementation", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "plan" } });
    const runtime = omp.runtime();
    runtime.submitPlan({
      id: "old",
      title: "Draft",
      path: "local://draft-plan.md",
      markdown: "# Draft",
    });
    await omp.setFeature("workflow_mode", "standard");
    await omp.runPrompt("continue normally", "done");

    expect(runtime.planState).toEqual({ enabled: false });
    expect(runtime.planDecisions).toEqual([]);
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(["continue normally"]);
  });

  test("consumes an approved plan even if implementation could not start", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "plan" } });
    const runtime = omp.runtime();
    runtime.submitPlan({
      id: "approved-review",
      title: "Draft",
      path: "local://draft-plan.md",
      markdown: "# Draft",
    });
    const resolvePlan = runtime.plan.resolve;
    vi.spyOn(runtime.plan, "resolve").mockImplementation(async (...args) => ({
      ...(await resolvePlan(...args)),
      executionError: "Plan approved, but execution did not start: model unavailable",
    }));
    await omp.respondToPermission("approved-review", { behavior: "allow" });
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.timeline().at(-1)).toEqual({
      type: "error",
      message: "Plan approved, but execution did not start: model unavailable",
    });
    await expect(omp.respondToPermission("approved-review", { behavior: "allow" })).rejects.toThrow(
      "No pending permission request",
    );
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    ]);
  });

  const goalLimits = {
    maxIterations: 8,
    tokenBudget: 12000,
    timeBudgetSeconds: 90,
    acceptanceCommand: "npm run check",
  };

  test("excludes Goal from sandbox and internal drafts and live internal sessions", async () => {
    const omp = new OmpHarness();
    const unavailable = {
      value: "standard",
      options: expect.not.arrayContaining([expect.objectContaining({ id: "goal" })]),
    };
    const sandbox = await omp.listFeatures({ sandbox: { root: profileDirectory } });
    expect(sandbox[0]).toMatchObject(unavailable);
    expect((await omp.listFeatures({ internal: true }))[0]).toMatchObject(unavailable);
    expect(omp.launchCount()).toBe(0);
    await omp.start({ internal: true });
    expect(omp.features()[0]).toMatchObject(unavailable);
    await expect(omp.setFeature("workflow_mode", "goal")).rejects.toThrow("persistent Desktop");
    expect(omp.runtime().goalRequests).toEqual([]);
  });

  test("arms the original first prompt once without changing Persistent or replaying user input", async () => {
    const omp = new OmpHarness({ initialModel: persistentModel, initialThinkingLevel: "high" });
    await omp.start({
      model: "openai-codex/codex",
      thinkingOptionId: "persistent",
      featureValues: { workflow_mode: "goal", workflow_locale: "zh-CN", goal_limits: goalLimits },
    });
    const runtime = omp.runtime();
    const objective = "完成迁移\n验证现有行为";
    await omp.requireStartTurn(objective, { clientMessageId: "goal-input" });
    expect(runtime.goalRequests).toEqual([
      expect.objectContaining({ op: "get" }),
      { op: "create", objective, limits: goalLimits, deferContinuation: true },
    ]);
    expect(workflowDisplayRequests(omp.recordedPrompts())).toEqual([
      { message: objective, imageCount: 0 },
    ]);
    expect(runtime.promptUserMessageOptions).toEqual([{ clientMessageId: "goal-input" }]);
    expect(runtime.followUpRequests).toEqual([]);
    expect(runtime.setThinkingLevelRequests).toEqual(["persistent"]);
    expect(await omp.runtimeInfo()).toMatchObject({ thinkingOptionId: "persistent" });
    await omp.interrupt();
  });

  test.each([false, true])("controls a native goal with a busy session = %s", async (busy) => {
    const omp = new OmpHarness();
    await omp.start();
    if (busy) {
      await omp.requireStartTurn("existing work");
      omp.runtime().beginTurn();
    }
    await omp.setFeature("workflow_mode", "goal");
    await omp.updateGoalObjective("  完成 A\n再处理 B  ", goalLimits);
    const runtime = omp.runtime();
    expect(runtime.goalRequests).toEqual([]);
    const active = await omp.controlGoal("start");
    expect(active).toEqual({
      id: expect.any(String),
      objective: "完成 A\n再处理 B",
      status: "active",
      ...goalLimits,
    });
    expect(runtime.goalRequests.at(-1)).toMatchObject({ op: "create", deferContinuation: false });
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(
      busy ? ["existing work"] : [],
    );
    expect(runtime.followUpRequests).toEqual([]);
    expect(runtime.abortRequested).toBe(false);
    await expect(omp.updateGoalObjective("Change objective")).rejects.toThrow("Pause");
    expect(await omp.controlGoal("pause")).toEqual({ ...active, status: "paused" });
    expect(await omp.controlGoal("start")).toEqual(active);
    expect(runtime.goalRequests.at(-1)?.op).toBe("resume");
    await omp.controlGoal("delete");
    expect(runtime.state.goal).toBeNull();
    expect(omp.features()[0]?.value).toBe("standard");
    await omp.setFeature("workflow_mode", "goal");
    await expect(omp.controlGoal("start")).rejects.toThrow("objective is required");
    if (busy) await omp.interrupt();
  });

  test("keeps saved edits inert until explicit Start replaces the paused goal", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.runPrompt("Earlier question", "Earlier reply");
    await omp.setFeature("workflow_mode", "goal");
    await omp.updateGoalObjective("Run the checks", goalLimits);
    await omp.runPrompt("Discuss only", "Discussion");
    expect(omp.runtime().goalRequests).toEqual([]);
    const first = await omp.controlGoal("start");
    await omp.controlGoal("pause");
    await omp.updateGoalObjective("Run the checks", { maxIterations: 1 });
    expect(omp.runtime().state.goal?.goal).toMatchObject({
      id: first?.id,
      status: "paused",
      ...goalLimits,
    });
    const second = await omp.controlGoal("start");
    expect(second?.id).not.toBe(first?.id);
    expect(second).toMatchObject({ maxIterations: 1, status: "active" });
    expect(second?.acceptanceCommand).toBeUndefined();
    expect(
      omp
        .runtime()
        .goalRequests.slice(-3)
        .map((request) => request.op),
    ).toEqual(["get", "drop", "create"]);
    expect(omp.features()[0]?.value).toBe("goal");
  });

  test("honors a cold switch to Goal but doesn't auto-arm a restored saved draft", async () => {
    const history = {
      user: { id: "u1", text: "Earlier question" },
      assistant: { id: "a1", text: "Earlier reply" },
    };
    const cold = new OmpHarness();
    await cold.resume(history, {
      featureValues: { workflow_mode: "goal", omp_workflow_resume_from: "standard" },
    });
    expect(cold.runtime().goalRequests).toEqual([]);
    await cold.runPrompt("Fresh goal", "Working");
    expect(cold.runtime().state.goal?.goal).toMatchObject({
      objective: "Fresh goal",
      status: "active",
    });
    const restored = new OmpHarness();
    await restored.resume(history, {
      featureValues: {
        workflow_mode: "goal",
        goal_objective: "Earlier draft",
        goal_limits: goalLimits,
      },
    });
    await restored.runPrompt("Follow-up", "Reply");
    expect(restored.runtime().goalRequests).toEqual([]);
    expect(await restored.controlGoal("start")).toMatchObject({
      objective: "Earlier draft",
      ...goalLimits,
    });
  });

  test("pauses a restored active native goal without losing its journal or rearming it on a prompt", async () => {
    const goal = { id: "old-goal", objective: "完成迁移", status: "active" as const };
    const omp = new OmpHarness({ initialGoal: { enabled: true, goal } });
    await omp.resume(
      {
        user: { id: "old-user", text: "Original request" },
        assistant: { id: "old-assistant", text: "Original response" },
      },
      {
        featureValues: {
          workflow_mode: "goal",
          omp_workflow_resume_from: "goal",
          goal_objective: goal.objective,
          goal_status: "active",
        },
      },
    );

    expect(omp.features()).toContainEqual(
      expect.objectContaining({ id: "workflow_mode", value: "goal" }),
    );
    const paused = { enabled: false, goal: { ...goal, status: "paused" } };
    expect(omp.runtime().state.goal).toMatchObject(paused);
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({ goalId: goal.id, goalStatus: "paused" }),
      }),
    );
    await expect(omp.history()).resolves.toEqual([
      expect.objectContaining({ type: "user_message", text: "Original request" }),
      expect.objectContaining({ type: "assistant_message", text: "Original response" }),
    ]);

    await omp.runPrompt("An ordinary Desktop prompt", "An ordinary reply");
    expect(omp.runtime().state.goal).toMatchObject(paused);
    expect(omp.runtime().setThinkingLevelRequests).toEqual([]);
    expect(await omp.controlGoal("start")).toEqual(goal);
    expect(omp.runtime().goalRequests.map((request) => request.op)).toEqual([
      "pause",
      "get",
      "resume",
    ]);
  });

  test("accepts a disabled budget stop while disarming an old journal on the first prompt", async () => {
    const goal = {
      id: "old-goal",
      objective: "Old objective",
      status: "budget-limited" as const,
      tokenBudget: 20,
      tokensUsed: 20,
      stopReason: "tokens",
    };
    const omp = new OmpHarness({ initialGoal: { enabled: true, goal } });
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    const runtime = omp.runtime();
    const control = runtime.controlGoal.bind(runtime);
    const requests = vi.spyOn(runtime, "controlGoal").mockImplementation(async (...args) => {
      if (args[0] !== "pause") return await control(...args);
      const state = { enabled: false, goal };
      runtime.emit({ type: "goal_updated", goal, state });
      return { goal, state };
    });
    await omp.runPrompt("An ordinary question", "Answer");
    expect(requests.mock.calls.map(([op]) => op)).toEqual(["get", "pause"]);
    expect(runtime.state.goal).toMatchObject({ enabled: false, goal });
    expect(omp.recordedPrompts()).toEqual([{ message: "An ordinary question", imageCount: 0 }]);
  });

  test("keeps exhausted native budgets stopped until the user changes the draft", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    await omp.updateGoalObjective("Run checks", { maxIterations: 1 });
    const active = await omp.controlGoal("start");
    omp.runtime().emit({
      type: "goal_updated",
      goal: { ...active, status: "budget-limited", iterations: 1, stopReason: "iterations" },
    });
    await expect(omp.controlGoal("start")).rejects.toThrow("budget is exhausted");
    await omp.runPrompt("Explain", "Stopped");
    expect(omp.runtime().goalRequests.map((request) => request.op)).toEqual([
      "get",
      "create",
      "get",
    ]);
    await omp.updateGoalObjective("Run checks", { maxIterations: 3 });
    expect(await omp.controlGoal("start")).toMatchObject({ status: "active", maxIterations: 3 });
  });

  test("keeps one Desktop turn across native continuations without a duplicate length retry", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler });
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    const runtime = omp.runtime();
    const turnId = await omp.requireStartTurn("Verify the fix");
    runtime.beginTurn();
    runtime.acceptPrompt("Verify the fix");
    const goal = { ...runtime.state.goal?.goal, iterations: 1, tokensUsed: 120 };
    runtime.emit({ type: "goal_updated", goal });
    runtime.state.isSettled = false;
    runtime.finishTurn();
    await scheduler.waitForWaits(1);
    expect(omp.completedTurnCount()).toBe(0);
    runtime.beginTurn();
    scheduler.retry();
    runtime.emit({
      type: "goal_updated",
      goal: { ...goal, status: "complete", iterations: 2, tokensUsed: 234 },
    });
    runtime.state.isSettled = true;
    runtime.finishTurn({ role: "assistant", content: [], stopReason: "length" });
    await waitForImmediate();
    expect(omp.completedTurnCount()).toBe(1);
    expect(omp.streamEvents().filter((event) => event.type === "turn_started")).toEqual([
      expect.objectContaining({ turnId }),
      expect.objectContaining({ turnId }),
    ]);
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        metadata: expect.objectContaining({
          source: "omp_goal_updated",
          goalStatus: "complete",
          goalIterations: 2,
          goalTokensUsed: 234,
        }),
      }),
    );
    expect(omp.features()[0]?.value).toBe("standard");
    expect(runtime.followUpRequests).toEqual([]);
    expect(omp.recordedPrompts()).toHaveLength(1);
  });

  test("emits native-only turns after a previous interrupt without replaying a user prompt", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.interruptActiveTurn("Stop");
    await omp.setFeature("workflow_mode", "goal");
    await omp.updateGoalObjective("Inspect this repository");
    const active = await omp.controlGoal("start");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({
      type: "goal_updated",
      goal: { ...active, status: "paused", stopReason: "blocked" },
    });
    runtime.finishTurn();
    await waitForImmediate();
    expect(omp.completedTurnCount()).toBe(1);
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(["Stop"]);
    expect(omp.features()[0]?.value).toBe("goal");
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({ goalStatus: "paused", goalStopReason: "blocked" }),
      }),
    );
  });

  test("serializes native start with switching to another workflow", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal", goal_objective: "Test changes" } });
    const [first, duplicate] = await Promise.all([
      omp.controlGoal("start"),
      omp.controlGoal("start"),
      omp.setFeature("workflow_mode", "plan"),
    ]);
    expect(duplicate).toEqual(first);
    expect(omp.runtime().goalRequests.map((request) => request.op)).toEqual([
      "get",
      "create",
      "get",
      "drop",
    ]);
    expect(omp.features()[0]?.value).toBe("plan");
    expect(omp.runtime().state.goal).toBeNull();
    expect(omp.runtime().planState.enabled).toBe(true);
  });

  test("rejects an incompatible runtime before starting a goal or sending the user's prompt", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal", goal_objective: "Test changes" } });
    omp.runtime().state.goalReviewSupported = false;
    await omp.runtimeInfo();
    await expect(omp.controlGoal("start")).rejects.toThrow("completion review");
    await expect(omp.startTurn("Test changes")).rejects.toThrow("completion review");
    expect(omp.runtime().goalRequests).toEqual([]);
    expect(omp.recordedPrompts()).toEqual([]);
  });

  test("does not let a non-model or rejected prompt leave an armed goal behind", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    await omp.runPromptWithoutTurn("Handled locally");
    expect(omp.runtime().state.goal?.goal?.status).toBe("paused");
    const rejected = new OmpHarness();
    await rejected.start({ featureValues: { workflow_mode: "goal" } });
    rejected.runtime().holdNextPrompt();
    await rejected.requireStartTurn("Not admitted");
    await rejected.runtime().failHeldPrompt(new Error("Prompt rejected"));
    expect(rejected.runtime().state.goal?.goal?.status).toBe("paused");
    expect(rejected.failedTurnCount()).toBe(1);
  });

  test("cancels prompt admission even if the deferred native create is already in flight", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    const runtime = omp.runtime();
    const control = runtime.controlGoal.bind(runtime);
    const entered = deferred<void>();
    const release = deferred<void>();
    vi.spyOn(runtime, "controlGoal").mockImplementation(async (...args) => {
      if (args[0] === "create") {
        entered.resolve();
        await release.promise;
      }
      return await control(...args);
    });
    const admission = omp.startTurn("Cancel this goal");
    await entered.promise;
    await omp.interrupt("replacement");
    release.resolve();
    await admission;
    await waitForImmediate();
    expect(runtime.state.goal?.goal?.status).toBe("paused");
    expect(omp.recordedPrompts()).toEqual([]);
    expect(omp.completedTurnCount()).toBe(0);
  });

  test("allows retry after definite rejection but not after an ambiguous create", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    await omp.updateGoalObjective("Test changes");
    const runtime = omp.runtime();
    const control = runtime.controlGoal.bind(runtime);
    let creates = 0;
    vi.spyOn(runtime, "controlGoal").mockImplementation(async (...args) => {
      if (args[0] !== "create") return await control(...args);
      if (++creates === 1) throw new JsonlRpcRequestRejectedError("Goal mode is disabled");
      throw new Error("Lost create reply");
    });
    await expect(omp.controlGoal("start")).rejects.toThrow("Goal mode is disabled");
    await expect(omp.controlGoal("start")).rejects.toThrow("Lost create reply");
    await expect(omp.controlGoal("start")).rejects.toThrow("will not be submitted again");
    expect(creates).toBe(2);
    expect(omp.recordedPrompts()).toEqual([]);
  });

  test("keeps a completed journal event authoritative when the create reply is lost", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal" } });
    await omp.updateGoalObjective("Test changes");
    const runtime = omp.runtime();
    const control = runtime.controlGoal.bind(runtime);
    vi.spyOn(runtime, "controlGoal").mockImplementation(async (...args) => {
      const result = await control(...args);
      if (args[0] !== "create") return result;
      runtime.emit({ type: "goal_updated", goal: { ...result.goal, status: "complete" } });
      throw new Error("Lost create reply");
    });
    expect(await omp.controlGoal("start")).toMatchObject({ status: "complete" });
    expect(omp.features()[0]?.value).toBe("standard");
    await expect(omp.controlGoal("start")).rejects.toThrow("not selected");
    expect(runtime.goalRequests.filter((request) => request.op === "create")).toHaveLength(1);
  });

  test("streams a prompt through completion", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPrompt("hello OMP", "hello from OMP")).resolves.toMatchObject({
      finalText: "hello from OMP",
    });
    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "hello OMP", messageId: "user-1" },
      {
        type: "assistant_message",
        text: "hello from OMP",
        messageId: "omp-assistant-1",
      },
    ]);
    expect(omp.eventTypes().slice(0, 2)).toEqual(["turn_started", "timeline"]);
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("resolves the current composer prediction without a completion event and shares generation", async () => {
    const omp = new OmpHarness();
    await omp.start();
    try {
      const pending = deferred<string | null>();
      const generate = vi.fn(() => pending.promise);
      Object.assign(omp.runtime(), { predictNextMessage: generate });
      await expect(omp.predictNextMessage()).resolves.toBeNull();
      await omp.runPrompt("finish this task", "Done");
      const turn = omp.streamEvents().findLast((event) => event.type === "turn_completed");
      if (!turn?.turnId) throw new Error("Missing completed turn");
      await expect(omp.predictNextMessage({ turnId: "another-turn" })).resolves.toBeNull();
      const current = omp.predictNextMessage();
      const pinned = omp.predictNextMessage({ turnId: turn.turnId });
      pending.resolve("Explain the result");
      const result = { turnId: turn.turnId, text: "Explain the result" };
      await expect(current).resolves.toEqual(result);
      await expect(pinned).resolves.toEqual(result);
      await expect(omp.predictNextMessage()).resolves.toEqual(result);
      expect(generate).toHaveBeenCalledOnce();
    } finally {
      await omp.close();
    }
  });

  test("excludes a dismissed composer prediction before generation but allows the next turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    try {
      const generate = vi.fn(async () => "Explain the second result");
      Object.assign(omp.runtime(), { predictNextMessage: generate });
      await omp.runPrompt("first", "Done");
      const first = omp.streamEvents().findLast((event) => event.type === "turn_completed");
      if (!first?.turnId) throw new Error("Missing first turn");
      const filter = { excludeTurnId: first.turnId };
      await expect(omp.predictNextMessage(filter)).resolves.toBeNull();
      expect(generate).not.toHaveBeenCalled();

      await omp.runPrompt("second", "Also done");
      const second = omp.streamEvents().findLast((event) => event.type === "turn_completed");
      await expect(omp.predictNextMessage(filter)).resolves.toEqual({
        turnId: second?.turnId,
        text: "Explain the second result",
      });
      expect(generate).toHaveBeenCalledOnce();
    } finally {
      await omp.close();
    }
  });

  test("rejects a late current-turn prediction after the model changes", async () => {
    const omp = new OmpHarness();
    await omp.start();
    try {
      const pending = deferred<string | null>();
      const generate = vi.fn(() => pending.promise);
      Object.assign(omp.runtime(), { predictNextMessage: generate });
      await omp.runPrompt("finish", "Done");
      const prediction = omp.predictNextMessage();
      await omp.setModel("custom-openai", "other");
      pending.resolve("Stale suggestion");
      await expect(prediction).resolves.toBeNull();
      await expect(omp.predictNextMessage()).resolves.toBeNull();
      expect(generate).toHaveBeenCalledOnce();
    } finally {
      await omp.close();
    }
  });

  test("does not offer a composer prediction while a Goal is active", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_mode: "goal", goal_objective: "Run checks" } });
    try {
      const generate = vi.fn(async () => "Review the result");
      Object.assign(omp.runtime(), { predictNextMessage: generate });
      await omp.runPrompt("Run the checks", "Working");
      expect(omp.runtime().state.goal?.goal?.status).toBe("active");
      const turn = omp.streamEvents().findLast((event) => event.type === "turn_completed");
      expect(turn?.composerPrediction).toBeUndefined();
      await expect(omp.predictNextMessage()).resolves.toBeNull();
      expect(generate).not.toHaveBeenCalled();
    } finally {
      await omp.close();
    }
  });

  test.each([undefined, true, false])(
    "only the Team lead can generate a composer prediction, worker readOnly: %s",
    async (readOnly) => {
      const omp = new OmpHarness({ teamAvailable: true });
      await omp.start(
        {
          modeId: "full",
          featureValues: { workflow_mode: readOnly === undefined ? "team" : "standard" },
        },
        undefined,
        {
          available: true,
          worker: readOnly === undefined ? undefined : { readOnly },
          tools: createToolCatalog("team_list"),
        },
      );
      try {
        const generate = vi.fn(async () => "Review the result");
        const runtime = omp.runtime();
        Object.assign(runtime, { predictNextMessage: generate });
        await omp.requireStartTurn("complete the task", { desktopTeamBrief: "Trusted Team task" });
        runtime.beginTurn();
        runtime.acceptPrompt(runtime.prompts.at(-1)!.message, "team-user");
        runtime.finishTurn({ role: "assistant", content: [{ type: "text", text: "Done" }] });
        await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
        const prediction = await omp.predictNextMessage();
        if (readOnly === undefined) {
          expect(prediction?.text).toBe("Review the result");
          expect(generate).toHaveBeenCalledOnce();
        } else {
          expect(prediction).toBeNull();
          expect(generate).not.toHaveBeenCalled();
        }
      } finally {
        await omp.close();
      }
    },
  );

  test("streams OMP advisor messages as distinct tool-call blocks", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runPromptWithCustomMessage(
      "review this",
      {
        role: "custom",
        content: '<advisory severity="concern">Exercise the failure path.</advisory>',
        customType: "advisor",
        id: "advisor-live-1",
        display: true,
        details: {
          notes: [{ note: "Exercise the failure path.", severity: "concern" }],
        },
      },
      "fixed",
    );

    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "review this", messageId: "user-1" },
      {
        type: "tool_call",
        callId: "omp-advisor:advisor-live-1",
        name: "advisor",
        status: "completed",
        detail: {
          type: "plain_text",
          label: "Advisor · 1 note",
          text: "[concern] Exercise the failure path.",
          icon: "brain",
        },
        metadata: {
          synthetic: true,
          source: "omp_advisor",
          noteCount: 1,
          blockerCount: 0,
        },
        error: null,
      },
      {
        type: "assistant_message",
        text: "fixed",
        messageId: "omp-assistant-1",
      },
    ]);
  });

  test("completes a streamed assistant turn when agent_end omits messages", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const { completion } = await omp.startPromptWithEmptyAgentEnd(
      "hello OMP",
      "empty terminal payload recovered",
    );
    await expect(completion).resolves.toMatchObject({
      finalText: "empty terminal payload recovered",
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("probes native session counters and context once when a historical session opens", async () => {
    const omp = new OmpHarness({
      initialStats: {
        tokens: { input: 1_000, cacheRead: 2_000, cacheWrite: 400 },
        contextUsage: { tokens: 48_000, contextWindow: 272_000 },
      },
    });

    await omp.resume({
      user: { id: "user-history", text: "continue the audit" },
      assistant: { id: "assistant-history", text: "audit context restored" },
    });
    await waitForImmediate();

    expect(omp.usageUpdates()).toEqual([
      {
        scope: "session",
        inputTokens: 1_000,
        cachedInputTokens: 2_000,
        cacheWriteTokens: 400,
        outputTokens: 0,
        totalCostUsd: 0,
        contextWindowMaxTokens: 272_000,
        contextWindowUsedTokens: 48_000,
      },
    ]);
  });

  test("publishes Cursor session cache as soon as a model response ends while the turn is active", async () => {
    const scheduler = new ManualUsagePollScheduler();
    const omp = new OmpHarness({
      usagePollScheduler: scheduler,
      initialStats: { tokens: { input: 100, cacheRead: 0, cacheWrite: 20 } },
    });
    await omp.start();
    try {
      await omp.requireStartTurn("check the files");
      const runtime = omp.runtime();
      runtime.beginTurn();
      runtime.acceptPrompt("check the files", "cursor-user");
      scheduler.poll();
      await waitForImmediate();
      const message: Extract<OmpAgentMessage, { role: "assistant" }> = {
        role: "assistant",
        provider: "cursor",
        api: "cursor-agent",
        model: "cursor-composer-2.5",
        content: [{ type: "text", text: "Checking the files." }],
        usage: { input: 30, output: 12, cacheRead: 210, cacheWrite: 10 },
      };
      runtime.stats = { tokens: { input: 130, output: 12, cacheRead: 210, cacheWrite: 30 } };
      runtime.emit({ type: "message_end", message });
      await waitForImmediate();

      expect(omp.completedTurnCount()).toBe(0);
      expect(omp.usageUpdates().filter((usage) => usage.scope === "session")).toMatchObject([
        { inputTokens: 100, cachedInputTokens: 0, cacheWriteTokens: 20 },
        { inputTokens: 130, cachedInputTokens: 210, cacheWriteTokens: 30 },
      ]);
    } finally {
      await omp.close();
    }
  });

  test("starts and stops context usage polling with the active turn", async () => {
    const scheduler = new ManualUsagePollScheduler();
    const omp = new OmpHarness({ usagePollScheduler: scheduler });
    await omp.start();
    omp.runtime().stats = {
      contextUsage: { tokens: 130, contextWindow: 200_000 },
    };
    omp.runtime().state.contextUsage = { tokens: 99, contextWindow: 100_000 };
    await omp.requireStartTurn("keep working");
    expect(scheduler.activePollCount()).toBe(1);
    scheduler.poll();
    await waitForImmediate();
    expect(omp.usageUpdates()).toEqual([
      {
        scope: "session",
        outputTokens: 0,
        totalCostUsd: 0,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 130,
      },
    ]);
    expect(scheduler.activePollCount()).toBe(1);
    omp.runtime().abortError = new Error("abort unavailable");
    await expect(omp.interrupt()).rejects.toThrow("abort unavailable");
    expect(scheduler.activePollCount()).toBe(1);
    omp.runtime().abortError = null;
    await omp.interrupt();
    expect(scheduler.activePollCount()).toBe(0);

    await omp.runPrompt("finish normally", "done");
    expect(scheduler.activePollCount()).toBe(0);

    await omp.requireStartTurn("close the session");
    expect(scheduler.activePollCount()).toBe(1);
    await omp.close();
    expect(scheduler.activePollCount()).toBe(0);
  });

  test("does not accept a follow-up until OMP reports stable idle", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runPrompt("first", "first done", [
      { isStreaming: true, isCompacting: false },
      { isStreaming: false, isCompacting: false },
      { isStreaming: false, isCompacting: false },
    ]);
    await expect(omp.runPrompt("follow-up", "follow-up done")).resolves.toMatchObject({
      finalText: "follow-up done",
    });
  });

  test("stays active while OMP remains busy", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler });
    await omp.start();

    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await omp.waitForProviderStateChecks(2);
    await scheduler.waitForWaits(1);

    expect(omp.completedTurnCount()).toBe(0);
    scheduler.retry();
    await omp.waitForProviderStateChecks(3);
    await scheduler.waitForWaits(2);
    expect(omp.completedTurnCount()).toBe(0);

    omp.reportProviderState({ isStreaming: false, isCompacting: false });
    scheduler.retry();
    await expect(completion).resolves.toMatchObject({
      finalText: "first done",
    });
  });

  test("stays active when OMP state checks fail", async () => {
    const scheduler = new ManualIdleScheduler();
    const omp = new OmpHarness({ providerIdleScheduler: scheduler });
    await omp.start();
    omp.failProviderStateChecks(new Error("state unavailable"));

    const { completion } = await omp.startPromptUntilProviderIdle("first", "first done", {
      isStreaming: true,
      isCompacting: false,
    });
    await omp.waitForProviderStateChecks(2);
    await scheduler.waitForWaits(1);
    expect(omp.completedTurnCount()).toBe(0);

    omp.failProviderStateChecks(null);
    omp.reportProviderState({ isStreaming: false, isCompacting: false });
    scheduler.retry();
    await expect(completion).resolves.toMatchObject({
      finalText: "first done",
    });
  });

  test("does not let a deferred terminal state response settle a replacement turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();
    const { promise: stateRequested, resolve: markStateRequested } = Promise.withResolvers<void>();
    const { promise: staleState, resolve: releaseStaleState } =
      Promise.withResolvers<OmpSessionState>();
    const getState = runtime.getState.bind(runtime);
    let deferNextState = true;
    runtime.getState = async () => {
      if (!deferNextState) return await getState();
      deferNextState = false;
      markStateRequested();
      return await staleState;
    };

    await omp.requireStartTurn("turn A");
    runtime.beginTurn();
    runtime.streamAssistantText("A done", "assistant-a");
    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "A done" }],
      responseId: "assistant-a",
    });
    await stateRequested;

    await omp.interrupt("replacement");
    const turnB = await omp.requireStartTurn("turn B");
    releaseStaleState({ ...runtime.state, isStreaming: false, isCompacting: false });
    await waitForImmediate();

    expect(omp.completedTurnCount()).toBe(0);
    expect(omp.canceledTurnCount()).toBe(1);
    await expect(omp.steerActiveTurn("continue B", turnB)).resolves.toEqual({
      status: "accepted",
      userMessageEcho: "provider",
    });

    runtime.beginTurn();
    runtime.streamAssistantText("B done", "assistant-b");
    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "B done" }],
      responseId: "assistant-b",
    });
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
  });

  test("invalidates an idle check when OMP continues the same Desktop turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();
    const { promise: stateRequested, resolve: markStateRequested } = Promise.withResolvers<void>();
    const { promise: staleState, resolve: releaseStaleState } =
      Promise.withResolvers<OmpSessionState>();
    const getState = runtime.getState.bind(runtime);
    let deferNextState = true;
    runtime.getState = async () => {
      if (!deferNextState) return await getState();
      deferNextState = false;
      markStateRequested();
      return await staleState;
    };

    const turnId = await omp.requireStartTurn("work through both cycles");
    runtime.beginTurn();
    runtime.streamAssistantText("first cycle", "assistant-first");
    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "first cycle" }],
      responseId: "assistant-first",
    });
    await stateRequested;

    runtime.beginTurn();
    runtime.streamAssistantText("second cycle", "assistant-second");
    releaseStaleState({ ...runtime.state, isStreaming: false, isCompacting: false });
    await waitForImmediate();
    expect(omp.completedTurnCount()).toBe(0);

    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "second cycle" }],
      responseId: "assistant-second",
    });
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
    expect(
      omp
        .streamEvents()
        .filter((event) => event.type === "turn_started")
        .map((event) => event.turnId),
    ).toEqual([turnId, turnId]);
  });

  test("ignores a deferred terminal state response after close", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();
    const { promise: stateRequested, resolve: markStateRequested } = Promise.withResolvers<void>();
    const { promise: staleState, resolve: releaseStaleState } =
      Promise.withResolvers<OmpSessionState>();
    runtime.getState = async () => {
      markStateRequested();
      return await staleState;
    };

    await omp.requireStartTurn("close while settling");
    runtime.beginTurn();
    runtime.streamAssistantText("too late");
    runtime.finishTurn();
    await stateRequested;

    await omp.close();
    releaseStaleState({ ...runtime.state, isStreaming: false, isCompacting: false });
    await waitForImmediate();

    expect(
      omp
        .streamEvents()
        .filter(
          (event) =>
            event.type === "turn_completed" ||
            event.type === "turn_canceled" ||
            event.type === "turn_failed",
        ),
    ).toEqual([]);
  });

  test("does not complete on OMP's extension-notice agent_end", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptAfterExtensionNotice("hello OMP", "model turn completed"),
    ).resolves.toMatchObject({
      finalText: expect.stringContaining("model turn completed"),
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test.each(["fresh", "resumed"] as const)(
    "retains an idle plugin original in a %s session without a model turn",
    async (phase) => {
      const omp = new OmpHarness();
      if (phase === "resumed") {
        await omp.resume({
          user: { id: "previous-user", text: "previous request" },
          assistant: { id: "previous-answer", text: "previous answer" },
        });
      } else {
        await omp.start();
      }
      const text = '{\n  "state": "stopped",\n  "upstreamEnabled": false\n}\n';
      const details = { event: "status", schemaVersion: 1 };
      omp.runtime().emit({
        type: "message_end",
        message: {
          role: "custom",
          customType: "omp-workbuddy-plugin",
          content: text,
          display: true,
          entryId: "native-idle-status",
          details,
        },
      });
      expect(omp.timeline()).toEqual([
        {
          type: "assistant_message",
          text,
          messageId: "native-idle-status",
          customMessage: { customType: "omp-workbuddy-plugin", details },
        },
      ]);
      expect(omp.recordedPrompts()).toEqual([]);
      expect(omp.completedTurnCount()).toBe(0);
    },
  );

  test("a plugin original cannot finish a foreground prompt before its native acknowledgement", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("unrelated foreground task");
    omp.runtime().emit({
      type: "message_end",
      message: {
        role: "custom",
        customType: "omp-workbuddy-plugin",
        content: "background service is stopped",
        display: true,
        entryId: "native-late-status",
      },
    });
    await waitForImmediate();
    expect(omp.timeline()).toContainEqual({
      type: "assistant_message",
      text: "background service is stopped",
      messageId: "native-late-status",
      customMessage: { customType: "omp-workbuddy-plugin" },
    });
    expect(omp.completedTurnCount()).toBe(0);
    await omp.interrupt();
  });

  test("omits live custom messages when display is false", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptAfterExtensionNotice("hello OMP", "model turn completed", false),
    ).resolves.toMatchObject({
      finalText: expect.stringContaining("model turn completed"),
    });
    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "hello OMP", messageId: "user-1" },
      {
        type: "assistant_message",
        text: "model turn completed",
        messageId: "omp-assistant-1",
      },
    ]);
  });

  test("omits live skill prompt custom messages", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptWithCustomMessage(
        "/skill:bric-cli inspect this link",
        {
          role: "custom",
          customType: "skill-prompt",
          content:
            '[IMPORTANT: User invoked the "bric-cli" skill; follow its instructions. Full skill below.]\n\nSECRET SKILL BODY',
        },
        "model turn completed",
      ),
    ).resolves.toMatchObject({
      finalText: expect.stringContaining("model turn completed"),
    });
    expect(omp.timeline()).toEqual([
      {
        type: "user_message",
        text: "/skill:bric-cli inspect this link",
        messageId: "user-1",
      },
      {
        type: "assistant_message",
        text: "model turn completed",
        messageId: "omp-assistant-1",
      },
    ]);
  });

  test("renders a live system-notice custom message as a synthetic tool call", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.runPrompt("hello OMP", "done");
    omp
      .runtime()
      .acceptCustomMessage(
        [
          "<system-notice>",
          "Background job DocsSmokeTwo has completed.",
          '<task-result id="DocsSmokeTwo" agent="explore" status="completed" duration="21.6s">',
          "<output>done</output>",
          "</task-result>",
          "</system-notice>",
        ].join("\n"),
      );
    omp
      .runtime()
      .acceptCustomMessage(
        [
          "<irc>",
          "Incoming IRC message from agent DataflowRepair:",
          "All writes released for build.",
          "</irc>",
        ].join("\n"),
      );
    omp.runtime().acceptCustomMessage("plain custom status text");

    expect(omp.timeline().filter((item) => item.type === "tool_call")).toMatchObject([
      {
        callId: "omp-notice:DocsSmokeTwo",
        name: "task_notification",
        status: "completed",
      },
      {
        callId: expect.stringMatching(/^omp-irc:[0-9a-f]{12}$/),
        name: "irc_notification",
        status: "completed",
        detail: { label: "Message from DataflowRepair" },
      },
    ]);
    // Non-notice custom messages still fall through as assistant messages.
    expect(omp.timeline().filter((item) => item.type === "assistant_message")).toMatchObject([
      { text: "done" },
      { text: "plain custom status text" },
    ]);
  });

  test("does not complete a queued model turn from OMP's local-only hint", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(
      omp.runPromptAfterFalseLocalOnlyHint("hello OMP", "queued model turn completed"),
    ).resolves.toMatchObject({ finalText: "queued model turn completed" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("completes a local-only prompt when no OMP turn begins", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPromptWithoutTurn("/model")).resolves.toMatchObject({
      finalText: "",
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("waits for the real local submission annotation before completion", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const { promise, resolve: release } = Promise.withResolvers<void>();
    omp.runtime().annotationBarrier = promise;
    const attachment = {
      type: "text" as const,
      mimeType: "text/plain",
      title: "External snapshot",
      text: "Full snapshot\nSurvives source removal",
      externalResource: {
        provider: "fixture/source",
        providerLabel: "Fixture",
        resourceType: "document",
        id: "42",
        identifier: "DOC-42",
        title: "External snapshot",
        url: "https://example.com/42",
      },
    };
    let completed = false;
    const completion = omp
      .runPromptWithoutTurn([{ type: "text", text: "/local save" }, attachment])
      .then((result) => {
        completed = true;
        return result;
      });
    await vi.waitFor(() => expect(omp.runtime().annotationCalls).toBe(1));
    expect(completed).toBe(false);
    expect(omp.completedTurnCount()).toBe(0);
    release();
    await completion;
    expect(omp.runtime().sessionAnnotations).toEqual([
      {
        customType: "desktop-local-submission",
        data: {
          type: "user_message",
          text: "/local save",
          rewindStatus: "unavailable",
          attachments: [attachment],
        },
      },
    ]);
    expect(omp.timeline()).toContainEqual({
      type: "user_message",
      text: "/local save",
      rewindStatus: "unavailable",
      attachments: [attachment],
    });
    await omp.close();
  });

  test("reports local submission persistence failure without a successful completion", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.runtime().annotationError = new Error("Local annotation write failed");
    await expect(omp.runPromptWithoutTurn("/local save")).rejects.toThrow(
      "Local annotation write failed",
    );
    expect(omp.completedTurnCount()).toBe(0);
    expect(omp.runtime().sessionAnnotations).toEqual([]);
    await omp.close();
  });
  test("keeps workflow directives out of local-only timeline messages", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start({ featureValues: { workflow_mode: "plan" } });

    const planPrompt = await omp.startPromptWithFalseLocalOnlyResult("draft locally");
    scheduler.settle();
    await planPrompt.completion;

    await omp.setFeature("workflow_mode", "standard");
    const standardPrompt = await omp.startPromptWithFalseLocalOnlyResult("implement locally");
    scheduler.settle();
    await standardPrompt.completion;

    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual([
      "draft locally",
      "implement locally",
    ]);
    expect(
      omp
        .timeline()
        .filter((item) => item.type === "user_message")
        .map((item) => item.text),
    ).toEqual(["draft locally", "implement locally"]);
  });

  test("waits for a delayed queued model turn after OMP's local-only result", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const completion = await omp.runPromptAfterDelayedFalseLocalOnlyResult(
      "hello OMP",
      "delayed queued model turn completed",
    );

    expect(completion.completedBeforeTurn).toBe(false);
    expect(completion.result).toMatchObject({
      finalText: "delayed queued model turn completed",
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("completes an async local-only result after the settle window", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start();
    const prompt = await omp.startPromptWithFalseLocalOnlyResult("local-only");

    expect(prompt.completed()).toBe(false);
    scheduler.settle();
    await expect(prompt.completion).resolves.toMatchObject({ finalText: "" });
    expect(omp.completedTurnCount()).toBe(1);
  });

  test("cancels an async local-only settle when the OMP session closes", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start();
    const prompt = await omp.startPromptWithFalseLocalOnlyResult("local-only");

    await omp.close();

    expect(scheduler.wasAborted()).toBe(true);
    expect(prompt.completed()).toBe(false);
    expect(omp.completedTurnCount()).toBe(0);
  });

  test("preserves a correlated invoked result over a local-only prompt ack", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const completion = await omp.runPromptAfterCorrelatedTrueResult(
      "hello OMP",
      "correlated model turn completed",
    );

    expect(completion.completedBeforeTurn).toBe(false);
    expect(completion.result).toMatchObject({
      finalText: "correlated model turn completed",
    });
    expect(omp.completedTurnCount()).toBe(1);
  });

  describe("correlated prompt results", () => {
    const diagnostic = "Trae provider failed after the upstream request was aborted";
    const terminalEvents = (omp: OmpHarness) =>
      omp
        .streamEvents()
        .filter(
          (event) =>
            event.type === "turn_failed" ||
            event.type === "turn_canceled" ||
            event.type === "turn_completed",
        );

    test.each([
      ["before", "error", false],
      ["before", "error", true],
      ["after", "error", false],
      ["after", "error", true],
      ["before", "aborted", false],
      ["before", "aborted", true],
      ["after", "aborted", false],
      ["after", "aborted", true],
    ] as const)(
      "preserves %s-ack %s with agentInvoked=%s",
      async (timing, status, agentInvoked) => {
        const scheduler = new ManualNoTurnScheduler();
        const omp = new OmpHarness({ noTurnScheduler: scheduler });
        await omp.start();
        try {
          const runtime = omp.runtime();
          runtime.promptAck = {
            requestId: "failed-prompt",
            ...(timing === "before" ? { agentInvoked: false } : {}),
          };
          runtime.holdNextPrompt();
          const promptStarted = runtime.nextPrompt();
          let settled = false;
          function recordSuccess(result: AgentRunResult) {
            settled = true;
            return { status: "resolved" as const, result };
          }
          function recordFailure(error: Error) {
            settled = true;
            return { status: "rejected" as const, error };
          }
          const completion = omp.run("hi").then(recordSuccess, recordFailure);
          await promptStarted;
          if (timing === "after") await runtime.releaseHeldPrompt();
          runtime.emit(
            OmpRuntimeEventSchema.parse({
              type: "prompt_result",
              id: "unrelated-prompt",
              agentInvoked: false,
              status: "completed",
            }),
          );
          runtime.emit(
            OmpRuntimeEventSchema.parse({
              type: "prompt_result",
              id: "failed-prompt",
              agentInvoked,
              status,
              ...(status === "error"
                ? { error: { message: diagnostic, provider: "trae", retryable: false } }
                : {}),
            }),
          );
          if (timing === "before") {
            expect(settled).toBe(false);
            expect(terminalEvents(omp)).toEqual([]);
            // A duplicate with a conflicting outcome must not overwrite the first same-id result.
            runtime.emit(
              OmpRuntimeEventSchema.parse({
                type: "prompt_result",
                id: "failed-prompt",
                agentInvoked: false,
                status: "completed",
              }),
            );
            await runtime.releaseHeldPrompt();
          }
          const outcome = await completion;
          if (status === "error") {
            expect(outcome.status).toBe("rejected");
            if (outcome.status === "rejected") expect(outcome.error.message).toBe(diagnostic);
            expect(terminalEvents(omp)).toEqual([
              expect.objectContaining({
                type: "turn_failed",
                error: diagnostic,
                turnId: expect.any(String),
              }),
            ]);
          } else {
            expect(outcome).toMatchObject({ status: "resolved", result: { finalText: "" } });
            expect(terminalEvents(omp)).toEqual([
              expect.objectContaining({
                type: "turn_canceled",
                reason: "provider_aborted",
                turnId: expect.any(String),
              }),
            ]);
          }
          const firstTerminal = terminalEvents(omp)[0]!;
          expect(runtime.sessionAnnotations).toEqual([]);

          // Stale frames while idle and before a different prompt's acknowledgement cannot own it.
          const stale = OmpRuntimeEventSchema.parse({
            type: "prompt_result",
            id: "failed-prompt",
            agentInvoked: false,
            status: "error",
            error: { message: diagnostic, retryable: false },
          });
          runtime.emit(stale);
          runtime.promptAck = { requestId: "next-prompt" };
          runtime.holdNextPrompt();
          const nextStarted = runtime.nextPrompt();
          const nextCompletion = omp.run("/local success");
          await nextStarted;
          runtime.emit(stale);
          runtime.emit(
            OmpRuntimeEventSchema.parse({
              type: "prompt_result",
              agentInvoked: false,
              status: "aborted",
            }),
          );
          await runtime.releaseHeldPrompt();
          runtime.emit(stale);
          expect(terminalEvents(omp)).toEqual([firstTerminal]);
          runtime.emit(
            OmpRuntimeEventSchema.parse({
              type: "prompt_result",
              id: "next-prompt",
              agentInvoked: false,
              status: "completed",
            }),
          );
          scheduler.settle();
          await expect(nextCompletion).resolves.toMatchObject({ finalText: "" });
          const terminals = terminalEvents(omp);
          expect(terminals).toHaveLength(2);
          expect(terminals[0]).toEqual(firstTerminal);
          expect(terminals[1]).toMatchObject({ type: "turn_completed" });
          expect(terminals[1]!.turnId).not.toBe(firstTerminal.turnId);
        } finally {
          await omp.close();
        }
      },
    );

    test.each(["before", "after"] as const)(
      "completes a successful local-only result %s acknowledgement",
      async (timing) => {
        const scheduler = new ManualNoTurnScheduler();
        const omp = new OmpHarness({ noTurnScheduler: scheduler });
        await omp.start();
        try {
          const runtime = omp.runtime();
          runtime.promptAck = { requestId: "local-prompt" };
          runtime.holdNextPrompt();
          const promptStarted = runtime.nextPrompt();
          const completion = omp.run("/local success", { clientMessageId: "local-client" });
          await promptStarted;
          if (timing === "after") await runtime.releaseHeldPrompt();
          runtime.emit(
            OmpRuntimeEventSchema.parse({
              type: "prompt_result",
              id: "local-prompt",
              agentInvoked: false,
              status: "completed",
            }),
          );
          if (timing === "before") await runtime.releaseHeldPrompt();
          expect(terminalEvents(omp)).toEqual([]);
          scheduler.settle();
          await expect(completion).resolves.toMatchObject({
            finalText: "",
            timeline: [
              expect.objectContaining({
                type: "user_message",
                text: "/local success",
                clientMessageId: "local-client",
              }),
            ],
          });
          expect(terminalEvents(omp)).toEqual([
            expect.objectContaining({ type: "turn_completed" }),
          ]);
          expect(runtime.sessionAnnotations).toEqual([
            {
              customType: "desktop-local-submission",
              data: expect.objectContaining({
                type: "user_message",
                text: "/local success",
                clientMessageId: "local-client",
              }),
            },
          ]);
        } finally {
          await omp.close();
        }
      },
    );

    test("failure wins over a pending local-only acknowledgement persistence", async () => {
      const omp = new OmpHarness();
      await omp.start();
      const { promise, resolve } = Promise.withResolvers<void>();
      try {
        const runtime = omp.runtime();
        runtime.annotationBarrier = promise;
        runtime.promptAck = { requestId: "persisting-prompt", agentInvoked: false };
        const promptStarted = runtime.nextPrompt();
        const completion = omp.run("hi");
        const failed = expect(completion).rejects.toThrow(diagnostic);
        await promptStarted;
        await waitForImmediate();
        await waitForImmediate();
        expect(runtime.annotationCalls).toBe(1);
        runtime.emit(
          OmpRuntimeEventSchema.parse({
            type: "prompt_result",
            id: "persisting-prompt",
            agentInvoked: false,
            status: "error",
            error: { message: diagnostic, retryable: false },
          }),
        );
        await failed;
        resolve();
        await waitForImmediate();
        expect(terminalEvents(omp)).toEqual([
          expect.objectContaining({ type: "turn_failed", error: diagnostic }),
        ]);
      } finally {
        resolve();
        await omp.close();
      }
    });

    test.each(["before", "after"] as const)(
      "keeps native recovery active with a %s-ack failed result",
      async (timing) => {
        const omp = new OmpHarness();
        try {
          await omp.start();
          const runtime = omp.runtime();
          runtime.promptAck = { requestId: "model-prompt" };
          runtime.holdNextPrompt();
          const promptStarted = runtime.nextPrompt();
          const completion = omp.run("finish the task");
          await promptStarted;
          if (timing === "after") await runtime.releaseHeldPrompt();
          runtime.beginTurn();
          runtime.acceptPrompt("finish the task", "model-user");
          runtime.emit({
            type: "agent_end",
            isTerminal: false,
            messages: [
              { role: "assistant", content: [], stopReason: "error", errorMessage: diagnostic },
            ],
          });
          const failedResult = OmpRuntimeEventSchema.parse({
            type: "prompt_result",
            id: "model-prompt",
            agentInvoked: true,
            status: "error",
            error: { message: diagnostic, retryable: false },
          });
          runtime.emit(failedResult);
          if (timing === "before") await runtime.releaseHeldPrompt();
          expect(terminalEvents(omp)).toEqual([]);
          runtime.beginTurn();
          // A late result for the original prompt cannot terminate native recovery.
          runtime.emit(failedResult);
          runtime.emit(
            OmpRuntimeEventSchema.parse({
              type: "prompt_result",
              id: "model-prompt",
              agentInvoked: true,
              status: "aborted",
            }),
          );
          expect(terminalEvents(omp)).toEqual([]);
          runtime.streamAssistantText("recovered", "recovered-assistant");
          runtime.finishTurn({
            role: "assistant",
            content: [{ type: "text", text: "recovered" }],
            stopReason: "stop",
          });
          await expect(completion).resolves.toMatchObject({ finalText: "recovered" });
          expect(runtime.followUpRequests).toEqual([]);
          expect(terminalEvents(omp)).toEqual([
            expect.objectContaining({ type: "turn_completed" }),
          ]);
        } finally {
          await omp.close();
        }
      },
    );
  });

  test("owns and steers an autonomous OMP turn with one provider identity", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();

    runtime.emit({ type: "agent_start" });
    runtime.beginTurn();
    const started = omp.streamEvents().findLast((event) => event.type === "turn_started");
    expect(started?.turnId).toEqual(expect.any(String));
    if (!started?.turnId) throw new Error("Autonomous OMP turn did not publish an identity");
    const turnId = started.turnId;

    await expect(omp.steerActiveTurn("steer autonomous work", turnId)).resolves.toEqual({
      status: "accepted",
      userMessageEcho: "provider",
    });
    runtime.acceptPrompt("steer autonomous work", "autonomous-steer");
    runtime.streamAssistantText("autonomous turn completed");
    runtime.finishTurn();
    runtime.finishTurn();
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));

    expect(omp.timeline()).toContainEqual({
      type: "assistant_message",
      text: "autonomous turn completed",
      messageId: "omp-assistant-1",
    });
    expect(
      omp
        .streamEvents()
        .filter(
          (event) =>
            event.type === "turn_started" ||
            event.type === "turn_completed" ||
            (event.type === "timeline" && event.item.type === "assistant_message"),
        )
        .every((event) => event.turnId === turnId),
    ).toBe(true);
    await expect(omp.steerActiveTurn("too late", turnId)).resolves.toEqual({
      status: "unavailable",
      reason: "no_active_turn",
    });
  });

  test("rejects malformed OMP history before launching a runtime", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-omp-malformed-resume-"));
    const sessionFile = join(directory, "session.jsonl");
    await writeFile(sessionFile, '{"type":"title","title":"truncated"}\n', "utf8");
    const omp = new OmpHarness();

    await expect(omp.resumeFile(sessionFile)).rejects.toThrow(
      "OMP session file is missing a valid session header",
    );
    expect(omp.launchCount()).toBe(0);
  });

  test("resumes an OMP session and replays its history", async () => {
    const omp = new OmpHarness();
    await omp.resume(
      {
        user: { id: "user-history", text: "continue the audit" },
        assistant: { id: "assistant-history", text: "audit context restored" },
      },
      { cwd: "/workspace/resumed", modeId: "ask", thinkingOptionId: "high" },
    );

    await expect(omp.history()).resolves.toEqual([
      {
        type: "user_message",
        text: "continue the audit",
        messageId: "user-history",
      },
      {
        type: "assistant_message",
        text: "audit context restored",
        messageId: "assistant-history",
      },
    ]);
  });

  test.each(["standard", "plan", "goal"])(
    "native extension status remains a command rather than a %s workflow prompt",
    async (workflow) => {
      const omp = new OmpHarness();
      omp.queueCommands([{ name: "wechat", source: "extension" }]);
      await omp.start({ featureValues: { workflow_mode: workflow, workflow_locale: "zh-CN" } });
      await omp.runPromptWithoutTurn("/wechat status");
      expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(["/wechat status"]);
      expect(omp.runtime().goalRequests).toEqual([]);
      expect(omp.completedTurnCount()).toBe(1);
    },
  );

  test.each(["user", "replacement"] as const)(
    "settles a %s cancellation before native command discovery returns",
    async (reason) => {
      const commands: OmpRpcSlashCommand[] = [{ name: "wechat", source: "extension" }];
      const omp = new OmpHarness();
      omp.queueCommands(commands);
      await omp.start();
      const discovery = deferred<OmpRpcSlashCommand[]>();
      const enteredDiscovery = deferred<void>();
      const getCommands = vi.spyOn(omp.runtime(), "getCommands").mockImplementationOnce(() => {
        enteredDiscovery.resolve();
        return discovery.promise;
      });
      try {
        const admission = omp.startTurn("/wechat status");
        await enteredDiscovery.promise;
        await omp.interrupt(reason);
        const { turnId } = await admission;
        expect(omp.streamEvents().filter((event) => event.type === "turn_canceled")).toEqual([
          { type: "turn_canceled", provider: "omp", reason, turnId },
        ]);
        expect(omp.completedTurnCount()).toBe(0);
        expect(omp.failedTurnCount()).toBe(0);
        expect(omp.recordedPrompts()).toEqual([]);

        discovery.resolve(commands);
        await waitForImmediate();
        expect(omp.recordedPrompts()).toEqual([]);
        await omp.runPromptWithoutTurn("/wechat status");
        expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(["/wechat status"]);
      } finally {
        discovery.resolve(commands);
        getCommands.mockRestore();
        await omp.close();
      }
    },
  );

  test("a canceled discovery cannot register a ChatPro request or disturb its replacement", async () => {
    const commands: OmpRpcSlashCommand[] = [{ name: "chatpro", source: "extension" }];
    const requestId = "e15ab05a-b98c-4bca-9b05-09fed58f4e8c";
    const prompt = `/chatpro ask --json ${JSON.stringify({ requestId, text: "review" })}`;
    const omp = new OmpHarness();
    await omp.start();
    const oldDiscovery = deferred<OmpRpcSlashCommand[]>();
    const newDiscovery = deferred<OmpRpcSlashCommand[]>();
    const enteredOldDiscovery = deferred<void>();
    const enteredNewDiscovery = deferred<void>();
    const getCommands = vi
      .spyOn(omp.runtime(), "getCommands")
      .mockImplementationOnce(() => {
        enteredOldDiscovery.resolve();
        return oldDiscovery.promise;
      })
      .mockImplementationOnce(() => {
        enteredNewDiscovery.resolve();
        return newDiscovery.promise;
      });
    try {
      const oldAdmission = omp.startTurn(prompt);
      await enteredOldDiscovery.promise;
      await omp.interrupt("replacement");
      const oldTurn = await oldAdmission;
      const newAdmission = omp.startTurn(prompt);
      await enteredNewDiscovery.promise;

      oldDiscovery.resolve(commands);
      await waitForImmediate();
      expect(omp.recordedPrompts()).toEqual([]);
      await expect(omp.startTurn("overlapping turn")).rejects.toThrow(
        "An OMP turn is already active",
      );

      newDiscovery.resolve(commands);
      const newTurn = await newAdmission;
      expect(newTurn.turnId).not.toBe(oldTurn.turnId);
      expect(omp.recordedPrompts()).toHaveLength(1);
      const ask = JSON.parse(
        omp.recordedPrompts()[0]!.message.slice("/chatpro ask --json ".length),
      );
      expect(ask).toMatchObject({ requestId, origin: { turnId: newTurn.turnId } });
      await omp.interrupt();
      expect(omp.cancellationReasons()).toEqual(["replacement", "user"]);
      expect(omp.failedTurnCount()).toBe(0);
      expect(omp.completedTurnCount()).toBe(0);
    } finally {
      oldDiscovery.resolve(commands);
      newDiscovery.resolve(commands);
      getCommands.mockRestore();
      await omp.close();
    }
  });

  test("rejects overlapping admission and releases command discovery failures for retry", async () => {
    const commands: OmpRpcSlashCommand[] = [{ name: "wechat", source: "extension" }];
    const omp = new OmpHarness();
    omp.queueCommands(commands);
    await omp.start();
    const discovery = deferred<OmpRpcSlashCommand[]>();
    const enteredDiscovery = deferred<void>();
    const getCommands = vi.spyOn(omp.runtime(), "getCommands").mockImplementationOnce(() => {
      enteredDiscovery.resolve();
      return discovery.promise;
    });
    try {
      const admission = omp.startTurn("/wechat status");
      await enteredDiscovery.promise;
      await expect(omp.startTurn("overlapping turn")).rejects.toThrow(
        "An OMP turn is already active",
      );
      const rejected = expect(admission).rejects.toThrow("command discovery unavailable");
      discovery.reject(new Error("command discovery unavailable"));
      await rejected;
      expect(omp.recordedPrompts()).toEqual([]);
      await omp.runPromptWithoutTurn("/wechat status");
      expect(omp.recordedPrompts().map((prompt) => prompt.message)).toEqual(["/wechat status"]);
    } finally {
      discovery.resolve(commands);
      getCommands.mockRestore();
      await omp.close();
    }
  });

  test("restores the pending native revision and keeps subsequent feedback in Plan mode", async () => {
    const review = {
      id: "restored-review",
      title: "Migration",
      path: "local://migration-plan.md",
      markdown: "## Rollback\n\nRestore the previous schema.",
    };
    const omp = new OmpHarness({ initialPlanState: { enabled: true, review } });
    await omp.resume({
      user: { id: "user-plan-history", text: "draft the migration" },
      assistant: { id: "assistant-plan-history", text: "migration plan restored" },
    });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({ id: review.id, input: { plan: review.markdown } }),
    ]);
    expect(omp.timeline()).toEqual([]);
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "plan" }),
    ]);

    await omp.runPrompt("add rollback steps", "updated migration plan");
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.runtime().planState).toEqual({ enabled: true });
    expect(omp.recordedPrompts().at(-1)?.message).toBe("add rollback steps");
  });

  test("does not revive a stale Desktop plan preference after native approval", async () => {
    const omp = new OmpHarness();
    await omp.resume(
      {
        user: { id: "user-plan-history", text: "draft the migration" },
        assistant: { id: "assistant-plan-history", text: "migration plan restored" },
      },
      { featureValues: { workflow_mode: "plan" } },
    );
    expect(omp.features()).toEqual([
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    ]);
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.runtime().planModeChanges).toEqual([]);
  });

  test("maps permissions and sends the selected OMP response", async () => {
    const omp = new OmpHarness();
    await omp.start();

    omp.requestToolApproval({
      id: "approval-1",
      tool: "bash",
      detail: "git status",
    });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({ id: "approval-1", name: "bash", kind: "tool" }),
    ]);

    await omp.respondToPermission("approval-1", { behavior: "allow" });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "approval-1", response: { value: "Approve" } },
    ]);
  });

  test.each(["ask", "full"])(
    "keeps the whole business ask pending in %s mode and sends ordered answers",
    async (modeId) => {
      const omp = new OmpHarness();
      await omp.start({ modeId });
      omp.emitExtensionUiRequest({
        type: "extension_ui_request",
        id: "grouped-ask",
        method: "ask",
        questions: GROUPED_ASK_QUESTIONS,
      });
      expect(omp.extensionUiResponses()).toEqual([]);
      expect(omp.pendingPermissions()).toEqual([
        expect.objectContaining({
          id: "grouped-ask",
          kind: "question",
          input: {
            questions: [
              expect.objectContaining({ id: "deployment", header: "Choice", multiSelect: false }),
              expect.objectContaining({ id: "features", header: "Choice", multiSelect: true }),
            ],
          },
        }),
      ]);
      expect(
        omp.permissionEvents().filter((event) => event.type === "permission_requested"),
      ).toEqual([
        expect.objectContaining({
          request: expect.objectContaining({ id: "grouped-ask", kind: "question" }),
        }),
      ]);

      const answers = [
        { id: "deployment", selectedOptions: ["East, West (Recommended)"] },
        {
          id: "features",
          selectedOptions: ["Search", "Export, CSV"],
          customInput: "Live collaboration",
        },
      ];
      await omp.respondToPermission("grouped-ask", {
        behavior: "allow",
        updatedInput: { answers },
      });
      expect(omp.extensionUiResponses()).toEqual([{ id: "grouped-ask", response: { answers } }]);
      expect(omp.pendingPermissions()).toEqual([]);
      expect(
        omp.permissionEvents().filter((event) => event.type === "permission_resolved"),
      ).toEqual([
        expect.objectContaining({
          requestId: "grouped-ask",
          resolution: { behavior: "allow", updatedInput: { answers } },
        }),
      ]);
    },
  );

  test("leaves malformed answer groups pending and accepts a corrected complete response", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emitExtensionUiRequest({
      type: "extension_ui_request",
      id: "grouped-ask",
      method: "ask",
      questions: GROUPED_ASK_QUESTIONS,
    });
    const validAnswers = [
      { id: "deployment", selectedOptions: ["Staging"] },
      { id: "features", selectedOptions: ["Search"] },
    ];
    for (const answers of [
      { Choice: "Staging" },
      validAnswers.slice(0, 1),
      validAnswers.toReversed(),
      [validAnswers[0], { id: "features", selectedOptions: ["Search", "Search"] }],
      [validAnswers[0], { id: "features", selectedOptions: ["Unknown"] }],
      [{ id: "deployment", selectedOptions: [] }, validAnswers[1]],
      [{ id: "deployment", selectedOptions: ["Staging"], customInput: "Other" }, validAnswers[1]],
    ]) {
      await expect(
        omp.respondToPermission("grouped-ask", {
          behavior: "allow",
          updatedInput: { answers },
        }),
      ).rejects.toThrow();
      expect(omp.pendingPermissions()).toHaveLength(1);
      expect(omp.extensionUiResponses()).toEqual([]);
      expect(
        omp.permissionEvents().filter((event) => event.type === "permission_resolved"),
      ).toEqual([]);
    }
    await omp.respondToPermission("grouped-ask", {
      behavior: "allow",
      updatedInput: { answers: validAnswers },
    });
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "grouped-ask", response: { answers: validAnswers } },
    ]);
  });

  test.each(["deny", "withdraw"])("removes the entire grouped ask on %s", async (cancellation) => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emitExtensionUiRequest({
      type: "extension_ui_request",
      id: "grouped-ask",
      method: "ask",
      questions: GROUPED_ASK_QUESTIONS,
    });
    if (cancellation === "deny") {
      await omp.respondToPermission("grouped-ask", { behavior: "deny" });
      expect(omp.extensionUiResponses()).toEqual([
        { id: "grouped-ask", response: { cancelled: true } },
      ]);
    } else {
      omp.emitExtensionUiRequest({
        type: "extension_ui_request",
        id: "withdraw-ask",
        method: "cancel",
        targetId: "grouped-ask",
      });
      expect(omp.extensionUiResponses()).toEqual([]);
    }
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.permissionEvents().filter((event) => event.type === "permission_resolved")).toEqual([
      expect.objectContaining({
        requestId: "grouped-ask",
        resolution: expect.objectContaining({ behavior: "deny" }),
      }),
    ]);
    await expect(omp.respondToPermission("grouped-ask", { behavior: "allow" })).rejects.toThrow(
      "No pending permission request",
    );
  });

  test("all approval modes can change during a turn without replacing or interrupting it", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "full" });
    await omp.requireStartTurn("continue working");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.state = { ...runtime.state, isStreaming: true };
    const sessionId = runtime.state.sessionId;

    for (const modeId of ["ask", "full"]) {
      await omp.setMode(modeId);
      expect(await omp.runtimeInfo()).toMatchObject({ modeId, sessionId });
      expect(runtime.state.isStreaming).toBe(true);
    }
    expect(omp.wasAborted()).toBe(false);
    expect(runtime.closed).toBe(false);
    runtime.finishTurn();
    await omp.close();
  });

  test("native cancellation withdraws obsolete approvals without answering questions or bypassing explicit prompts", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" });
    omp.emitExtensionUiRequest({
      type: "extension_ui_request",
      id: "business-question",
      method: "select",
      title: "Which deployment region?",
      options: ["Production", "Staging"],
    });
    omp.requestToolApproval({ id: "pending-bash", tool: "bash", detail: "echo approved" });

    await omp.setMode("full");
    omp.emitExtensionUiRequest({
      type: "extension_ui_request",
      id: "cancel-message",
      method: "cancel",
      targetId: "pending-bash",
    });
    omp.requestToolApproval({ id: "explicit-edit", tool: "edit", detail: "fixture.txt" });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({ id: "business-question", kind: "question" }),
      expect.objectContaining({ id: "explicit-edit", kind: "tool" }),
    ]);
    expect(omp.extensionUiResponses()).toEqual([]);

    await expect(omp.respondToPermission("pending-bash", { behavior: "allow" })).rejects.toThrow(
      "No pending permission request",
    );
    await omp.respondToPermission("explicit-edit", { behavior: "deny" });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({ id: "business-question", kind: "question" }),
    ]);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "explicit-edit", response: { value: "Deny" } },
    ]);
    expect(omp.permissionEvents().filter((event) => event.type === "permission_resolved")).toEqual([
      expect.objectContaining({
        requestId: "pending-bash",
        resolution: { behavior: "deny", message: "Permission request withdrawn by OMP" },
      }),
      expect.objectContaining({ requestId: "explicit-edit", resolution: { behavior: "deny" } }),
    ]);
  });

  test("a failed native permission change leaves the current mode and approvals unchanged", async () => {
    const omp = new OmpHarness();
    await omp.start({ modeId: "ask" });
    omp.requestToolApproval({ id: "pending-bash", tool: "bash", detail: "echo approved" });
    omp.runtime().setApprovalModeError = new Error("native permission change failed");

    await expect(omp.setMode("full")).rejects.toThrow("native permission change failed");
    expect((await omp.runtimeInfo()).modeId).toBe("ask");
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({ id: "pending-bash", kind: "tool" }),
    ]);
    expect(omp.extensionUiResponses()).toEqual([]);
  });

  test("folds OMP ask custom input into the Other option", async () => {
    const omp = new OmpHarness();
    await omp.start();

    omp.emitExtensionUiRequest({
      type: "extension_ui_request",
      id: "ask-select-1",
      method: "select",
      title: "Which capability should ship first?",
      options: ["Task execution", "Blueprint editor", "Other (type your own)"],
    });
    expect(omp.pendingPermissions()).toEqual([
      expect.objectContaining({
        id: "ask-select-1",
        kind: "question",
        input: {
          questions: [
            {
              question: "Which capability should ship first?",
              header: "Response",
              options: [{ label: "Task execution" }, { label: "Blueprint editor" }],
              multiSelect: false,
              allowOther: true,
            },
          ],
        },
      }),
    ]);

    await omp.respondToPermission("ask-select-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Live collaboration" } },
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "ask-select-1", response: { value: "Other (type your own)" } },
    ]);

    omp.emitExtensionUiRequest({
      type: "extension_ui_request",
      id: "ask-editor-1",
      method: "editor",
      title: "Which capability should ship first?",
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "ask-select-1", response: { value: "Other (type your own)" } },
      { id: "ask-editor-1", response: { value: "Live collaboration" } },
    ]);
    expect(omp.pendingPermissions()).toEqual([]);
  });

  test.each([false, true])(
    "exposes OMP modes and commands (Team backend: %s)",
    async (teamAvailable) => {
      const omp = new OmpHarness({ teamAvailable });
      omp.queueCommands([{ name: "review", description: "Review changes", source: "skill" }]);
      await omp.start({}, undefined, { available: true, tools: createToolCatalog("team_list") });

      expect(omp.features()).toEqual([
        expect.objectContaining({
          id: "workflow_mode",
          type: "select",
          options: [
            { id: "standard", label: "Standard" },
            { id: "chat", label: "Chat" },
            { id: "plan", label: "Plan" },
            { id: "goal", label: "Goal" },
            ...(teamAvailable ? [{ id: "team", label: "Team" }] : []),
          ],
          value: "standard",
        }),
      ]);
      await expect(omp.commands()).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "handoff" }),
          expect.objectContaining({ name: "review", kind: "skill" }),
        ]),
      );
      await expect(omp.setMode("ask")).resolves.toBeUndefined();
    },
  );

  test("rewinds natively, interrupts, and shuts down", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.rewind("user-history", "from history");
    expect(omp.branchRequests()).toEqual(["user-history"]);

    await omp.interruptActiveTurn("stop me");
    expect(omp.wasAborted()).toBe(true);
    expect(omp.canceledTurnCount()).toBe(1);

    await omp.close();
    expect(omp.isClosed()).toBe(true);
  });

  test("preserves replacement as the cancellation source when abort rejects the prompt RPC", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();
    runtime.holdNextPrompt();
    await omp.requireStartTurn("keep working");
    const acknowledgeAbort = runtime.abort.bind(runtime);
    runtime.abort = async () => {
      const abortError = new Error("Request was aborted");
      abortError.name = "AbortError";
      await runtime.failHeldPrompt(abortError);
      await acknowledgeAbort();
    };

    await omp.interrupt("replacement");
    await waitForImmediate();

    expect(omp.canceledTurnCount()).toBe(1);
    expect(omp.failedTurnCount()).toBe(0);
    expect(omp.cancellationReasons()).toEqual(["replacement"]);
  });

  test("classifies an aborted terminal received before the abort acknowledgement as cancellation", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("keep working");
    const runtime = omp.runtime();
    runtime.beginTurn();
    const acknowledgeAbort = runtime.abort.bind(runtime);
    runtime.abort = async () => {
      runtime.finishTurn({
        role: "assistant",
        content: [],
        stopReason: "aborted",
        errorMessage: "Interrupted by user",
      });
      await waitForImmediate();
      await acknowledgeAbort();
    };

    await omp.interrupt("replacement");
    await waitForImmediate();

    expect(omp.canceledTurnCount()).toBe(1);
    expect(omp.failedTurnCount()).toBe(0);
    expect(omp.cancellationReasons()).toEqual(["replacement"]);
  });

  test("cancels an autonomous provider-owned turn and suppresses its late terminal events", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const runtime = omp.runtime();
    runtime.beginTurn();
    const started = omp.streamEvents().findLast((event) => event.type === "turn_started");
    expect(started?.turnId).toEqual(expect.any(String));

    await omp.interrupt();
    runtime.streamAssistantText("late autonomous output");
    runtime.finishTurn();
    await waitForImmediate();

    expect(omp.canceledTurnCount()).toBe(1);
    expect(omp.cancellationReasons()).toEqual(["user"]);
    expect(omp.completedTurnCount()).toBe(0);
    expect(omp.timeline()).not.toContainEqual(
      expect.objectContaining({ text: "late autonomous output" }),
    );
  });

  test("does not let late autonomous events wake an interrupted conversation", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.interruptActiveTurn("stop me");
    await omp.runAutonomousTurn("late background completion");

    expect(omp.completedTurnCount()).toBe(0);
    expect(omp.timeline()).not.toContainEqual(
      expect.objectContaining({ text: "late background completion" }),
    );

    await omp.runPrompt("continue explicitly", "continued");
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "continued" }),
    );
  });

  test("admits a new prompt while a queued continuation keeps OMP streaming after abort", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.interruptActiveTurn("stop me");
    const runtime = omp.runtime();
    // OMP's post-abort drain resumed the run on a queued message; the session is still busy.
    runtime.state = { ...runtime.state, isStreaming: true };

    await omp.requireStartTurn("user follow-up");
    await waitForImmediate();
    expect(omp.failedTurnCount()).toBe(0);
    expect(omp.recordedPrompts().map((prompt) => prompt.message)).toContain("user follow-up");

    runtime.acceptPrompt("user follow-up", "omp-user-follow-up");
    runtime.beginTurn();
    runtime.streamAssistantText("handled follow-up");
    runtime.state = { ...runtime.state, isStreaming: false };
    runtime.finishTurn({
      role: "assistant",
      content: [{ type: "text", text: "handled follow-up" }],
    });
    await vi.waitFor(() => expect(omp.completedTurnCount()).toBe(1));
    expect(omp.failedTurnCount()).toBe(0);
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "handled follow-up" }),
    );
  });

  test("publishes todo status/phase changes without losing the full plan on reminders", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("complete the plan");
    const runtime = omp.runtime();
    runtime.beginTurn();
    const publish = (status: "pending" | "in_progress", name: string) => {
      runtime.emit({
        type: "tool_execution_end",
        toolCallId: "todo-plan",
        toolName: "todo",
        result: {
          content: [],
          details: {
            phases: [
              { name, tasks: [{ content: "Shared", status }] },
              {
                name: "Tasks",
                tasks: [
                  { content: "Shared", status: "pending" },
                  { content: "Blocked", status: "blocked" },
                  { content: "Skipped", status: "abandoned" },
                  { content: "Done", status: "completed" },
                ],
              },
            ],
          },
        },
      });
    };
    publish("pending", "Tasks");
    runtime.emit({
      type: "todo_reminder",
      todos: [
        { content: "Shared", status: "in_progress" },
        { content: "Shared", status: "pending" },
      ],
      attempt: 1,
      maxAttempts: 3,
    });
    const reminded = omp.timeline().filter((item) => item.type === "todo");
    expect(reminded).toHaveLength(2);
    expect(reminded.at(-1)?.items).toEqual([
      {
        text: "Shared",
        completed: false,
        status: "in_progress",
        phase: { name: "Tasks", index: 0 },
      },
      { text: "Shared", completed: false, status: "pending", phase: { name: "Tasks", index: 1 } },
      { text: "Blocked", completed: false, status: "blocked", phase: { name: "Tasks", index: 1 } },
      {
        text: "Skipped",
        completed: false,
        status: "abandoned",
        phase: { name: "Tasks", index: 1 },
      },
      { text: "Done", completed: true, status: "completed", phase: { name: "Tasks", index: 1 } },
    ]);
    publish("in_progress", "Renamed");
    publish("pending", "Renamed");
    const changed = omp.timeline().filter((item) => item.type === "todo");
    expect(changed).toHaveLength(4);
    expect(changed.at(-1)?.items[0]).toEqual({
      text: "Shared",
      completed: false,
      status: "pending",
      phase: { name: "Renamed", index: 0 },
    });
    runtime.emit({
      type: "tool_execution_end",
      toolCallId: "todo-reset",
      toolName: "todo",
      result: { content: [], details: { phases: [] } },
    });
    expect(omp.timeline().findLast((item) => item.type === "todo")?.items).toEqual([]);
    await omp.close();
  });

  test("publishes latest streamed intent before execution without creating cards for hidden todo", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("inspect files");
    const runtime = omp.runtime();
    runtime.beginTurn();
    const message: Extract<OmpAgentMessage, { role: "assistant" }> = {
      role: "assistant",
      responseId: "intent-stream",
      content: [
        {
          type: "toolCall",
          id: "first",
          name: "read",
          arguments: { i: "Reading first file", path: "first.ts" },
        },
        {
          type: "toolCall",
          id: "second",
          name: "todo",
          arguments: { i: "  Updating task progress... ", op: "view" },
        },
        { type: "toolCall", id: "third", name: "read", arguments: { i: "...  " } },
      ],
    };
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "toolcall_delta" },
    });
    expect(omp.streamEvents().filter((event) => event.type === "working_intent")).toEqual([
      { type: "working_intent", provider: "omp", turnId, intent: "Updating task progress" },
    ]);
    expect(omp.timeline().filter((item) => item.type === "tool_call")).toEqual([]);
    runtime.beginTurn();
    runtime.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "toolcall_delta" },
    });
    expect(omp.streamEvents().filter((event) => event.type === "working_intent")).toHaveLength(1);

    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "first",
      toolName: "read",
      args: { path: "first.ts", i: "fallback" },
      intent: "Reading authoritative details.",
    });
    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "second",
      toolName: "todo",
      args: { op: "view", i: "Updating task progress" },
    });
    const beforeEnd = omp.streamEvents().filter((event) => event.type === "working_intent");
    expect(beforeEnd.map((event) => event.intent)).toEqual([
      "Updating task progress",
      "Reading authoritative details",
      "Updating task progress",
    ]);
    runtime.emit({
      type: "tool_execution_end",
      toolCallId: "second",
      toolName: "todo",
      result: "todos",
    });
    runtime.emit({
      type: "tool_execution_end",
      toolCallId: "first",
      toolName: "read",
      result: "source",
    });
    runtime.emit({ type: "message_end", message });
    expect(omp.streamEvents().filter((event) => event.type === "working_intent")).toEqual(
      beforeEnd,
    );
    const tools = omp.timeline().filter((item) => item.type === "tool_call");
    expect(tools.map((item) => item.callId)).toEqual(["first", "first"]);
    expect(tools.at(-1)).toMatchObject({
      status: "completed",
      detail: { type: "read", filePath: "first.ts", content: "source" },
      metadata: { intent: "Reading authoritative details" },
    });
    await omp.close();
  });

  test.each(["stop", "failure", "dispose", "terminal"] as const)(
    "ignores working intent updates after %s",
    async (ending) => {
      const omp = new OmpHarness();
      await omp.start();
      const runtime = omp.runtime();
      if (ending === "failure") runtime.holdNextPrompt();
      const turnId = await omp.requireStartTurn("generate tool args");
      runtime.beginTurn();
      const message: OmpAgentMessage = {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "pending",
            name: "read",
            arguments: { i: "Reading partial arguments" },
          },
        ],
      };
      runtime.emit({
        type: "message_update",
        message,
        assistantMessageEvent: { type: "toolcall_delta" },
      });
      expect(omp.runningToolCallIds()).toEqual([]);
      if (ending === "stop") await omp.interrupt();
      else if (ending === "failure")
        await runtime.failHeldPrompt(new Error("provider rejected prompt"));
      else if (ending === "dispose") await omp.close();
      else {
        runtime.finishTurn({ role: "assistant", content: [], stopReason: "aborted" });
        await waitForImmediate();
      }
      runtime.emit({
        type: "message_update",
        message,
        assistantMessageEvent: { type: "toolcall_delta" },
      });
      runtime.emit({
        type: "tool_execution_start",
        toolCallId: "late",
        toolName: "todo",
        args: { op: "view" },
        intent: "Late dispatch must not become working",
      });
      expect(omp.streamEvents().filter((event) => event.type === "working_intent")).toEqual([
        { type: "working_intent", provider: "omp", turnId, intent: "Reading partial arguments" },
      ]);
      if (ending !== "dispose") await omp.close();
    },
  );

  test("uses final native intent only as initial fallback and re-emits the same intent for a new Desktop turn", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const firstTurnId = await omp.requireStartTurn("first turn");
    const runtime = omp.runtime();
    runtime.beginTurn();
    const message: OmpAgentMessage = {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "native",
          name: "todo",
          arguments: { op: "view" },
          intent: "Reviewing task status.",
        },
      ],
    };
    runtime.emit({ type: "message_end", message });
    expect(omp.streamEvents().filter((event) => event.type === "working_intent")).toEqual([
      {
        type: "working_intent",
        provider: "omp",
        turnId: firstTurnId,
        intent: "Reviewing task status",
      },
    ]);
    await omp.interrupt();
    const secondTurnId = await omp.requireStartTurn("second turn");
    runtime.beginTurn();
    runtime.emit({
      type: "message_update",
      message: { role: "assistant", content: [] },
      assistantMessageEvent: {
        type: "toolcall_end",
        toolCall: {
          type: "toolCall",
          id: "new",
          name: "todo",
          arguments: { i: "Reviewing task status", op: "view" },
        },
      },
    });
    expect(omp.streamEvents().findLast((event) => event.type === "working_intent")).toEqual({
      type: "working_intent",
      provider: "omp",
      turnId: secondTurnId,
      intent: "Reviewing task status",
    });
    await omp.close();
  });

  test("preserves per-input subagent title locale and stop-restored prompt correlation", async () => {
    const omp = new OmpHarness();
    await omp.start({ featureValues: { workflow_locale: "zh-CN" } });
    const turnId = await omp.requireStartTurn("Keep this English request", {
      clientMessageId: "initial-client",
      workflowLocale: "zh-CN",
    });
    const runtime = omp.runtime();
    expect(getOmpWorkflowDisplayText(omp.recordedPrompts()[0]!.message)).toBe(
      "Keep this English request",
    );
    runtime.beginTurn();
    runtime.acceptPrompt("Keep this English request", "initial-native");
    await omp.setFeature("workflow_locale", "ja");
    await omp.steerActiveTurn("继续检查", turnId, {
      clientMessageId: "queued-client",
      workflowLocale: "en",
    });
    expect(getOmpWorkflowDisplayText(runtime.steerRequests[0]!.message)).toBe("继续检查");
    expect(runtime.promptUserMessageOptions).toEqual([
      { clientMessageId: "initial-client", subagentTitleLocale: "zh-CN" },
    ]);
    expect(runtime.steerUserMessageOptions).toEqual([
      { clientMessageId: "queued-client", subagentTitleLocale: "en" },
    ]);
    runtime.restoredQueue = { steering: [{ text: "继续检查" }], followUp: [], truncated: true };
    await omp.interrupt();
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "Keep this English request",
        messageId: "initial-native",
        clientMessageId: "initial-client",
      },
      {
        type: "user_message",
        text: "继续检查",
        clientMessageId: "queued-client",
        rewindStatus: "unavailable",
      },
    ]);
    await omp.close();
  });

  test("interrupt does not claim native subagents stopped; native cancellation acknowledges exactly one", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.requireStartTurn("run something slow");
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "sleep 30" },
    });
    runtime.emit({
      type: "subagent_lifecycle",
      payload: {
        id: "child-1",
        agent: "worker",
        status: "started",
        parentToolCallId: "tool-1",
        index: 0,
      },
    });
    runtime.emit({
      type: "auto_retry_start",
      attempt: 2,
      maxAttempts: 10,
      delayMs: 1_000,
      errorMessage: "rate limited",
    });
    expect(omp.runningToolCallIds()).toEqual(["tool-1", "omp-auto-retry:2"]);
    expect(omp.subagentUpserts()).toEqual([{ id: "child-1", status: "running" }]);

    await omp.interrupt();

    expect(omp.canceledTurnCount()).toBe(1);
    expect(omp.runningToolCallIds()).toEqual([]);
    expect(omp.subagentUpserts()).toEqual([{ id: "child-1", status: "running" }]);
    runtime.cancelSubagentError = new Error("native cancellation unavailable");
    await expect(omp.cancelProviderSubagent("child-1")).rejects.toThrow(
      "native cancellation unavailable",
    );
    expect(omp.subagentUpserts()).toEqual([{ id: "child-1", status: "running" }]);
    runtime.cancelSubagentError = null;
    await expect(omp.cancelProviderSubagent("child-1")).resolves.toBe(true);
    expect(runtime.canceledSubagentIds).toEqual(["child-1", "child-1"]);
    expect(omp.subagentUpserts()).toEqual([
      { id: "child-1", status: "running" },
      { id: "child-1", status: "canceled" },
    ]);
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "omp-auto-retry:2",
        status: "canceled",
      }),
    );

    // Late progress after interrupt must not resurrect a running card.
    runtime.emit({
      type: "subagent_progress",
      payload: {
        id: "child-1",
        agent: "worker",
        index: 0,
        progress: { id: "child-1", status: "running" },
        parentToolCallId: "tool-1",
      },
    });
    expect(omp.runningToolCallIds()).toEqual([]);
    expect(omp.subagentUpserts().at(-1)).toEqual({ id: "child-1", status: "canceled" });
  });

  test("runs Browser use as an out-of-band OMP command", async () => {
    const omp = new OmpHarness();
    omp.queueCommands([{ name: "browser", description: "Toggle browser mode" }]);
    await omp.start();
    omp.runtime().promptAck = { agentInvoked: false };

    const events = await omp.runOutOfBand("/browser visible");

    expect(omp.recordedPrompts()).toEqual([{ message: "/browser visible", imageCount: 0 }]);
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "assistant_message", text: "Browser mode: visible" },
      },
    ]);
  });

  test("runs structured Computer use input as an out-of-band OMP command", async () => {
    const omp = new OmpHarness();
    omp.queueCommands([{ name: "computer", description: "Toggle computer use" }]);
    await omp.start();
    omp.runtime().promptAck = { agentInvoked: false };

    const events = await omp.runOutOfBand([{ type: "text", text: "/computer on" }]);

    expect(omp.recordedPrompts()).toEqual([{ message: "/computer on", imageCount: 0 }]);
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "assistant_message",
          text: "Computer use enabled for this session.",
        },
      },
    ]);
  });

  test("manual compact completes from the RPC response without provider lifecycle events", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.runtime().emitCompactStart = false;
    omp.runtime().emitCompactEnd = false;

    const events = await omp.runOutOfBand("/compact preserve decisions");
    expect(omp.compactRequests()).toEqual([{ customInstructions: "preserve decisions" }]);
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "loading", trigger: "manual" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "completed", trigger: "manual" },
      },
    ]);
  });

  test("manual compact refreshes context usage after compaction", async () => {
    const scheduler = new ManualUsagePollScheduler();
    const omp = new OmpHarness({ usagePollScheduler: scheduler });
    await omp.start();
    omp.runtime().stats = {
      contextUsage: { tokens: 55_000, contextWindow: 272_000 },
    };
    await omp.requireStartTurn("prepare context");
    scheduler.poll();
    await waitForImmediate();
    await omp.interrupt();

    omp.runtime().stats = {
      contextUsage: { tokens: 8_000, contextWindow: 272_000 },
    };
    await omp.runOutOfBand("/compact");

    expect(omp.usageUpdates()).toEqual([
      {
        scope: "session",
        outputTokens: 0,
        totalCostUsd: 0,
        contextWindowMaxTokens: 272_000,
        contextWindowUsedTokens: 55_000,
      },
      {
        scope: "session",
        outputTokens: 0,
        totalCostUsd: 0,
        contextWindowMaxTokens: 272_000,
        contextWindowUsedTokens: 8_000,
      },
    ]);
  });

  test("manual compact deduplicates provider lifecycle events", async () => {
    const omp = new OmpHarness();
    await omp.start();

    const events = await omp.runOutOfBand("/compact");
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "loading", trigger: "manual" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "completed", trigger: "manual" },
      },
    ]);
  });

  test.each([
    { aborted: false, result: { tokensBefore: 48_000 } },
    { aborted: true, errorMessage: "Cancelled" },
    { aborted: false, skipped: true, errorMessage: "Already compacted" },
  ])("manual compaction progress works before any model turn: %j", async (outcome) => {
    const omp = new OmpHarness();
    await omp.start();
    omp.runtime().emit({ type: "manual_compaction_start" });
    omp.runtime().emit({ type: "manual_compaction_end", ...outcome });
    expect(omp.streamEvents().filter((event) => event.type === "timeline")).toEqual([
      expect.objectContaining({
        item: { type: "compaction", status: "loading", trigger: "manual" },
      }),
      expect.objectContaining({
        item: {
          type: "compaction",
          status: "completed",
          trigger: "manual",
          ...("result" in outcome ? { preTokens: 48_000 } : {}),
        },
      }),
    ]);
  });

  test("manual compact does not duplicate native progress with its synthetic marker or RPC result", async () => {
    const omp = new OmpHarness();
    await omp.start();
    vi.spyOn(omp.runtime(), "compact").mockImplementation(async () => {
      omp.runtime().emit({ type: "manual_compaction_start" });
      omp.runtime().emit({
        type: "manual_compaction_end",
        aborted: false,
        result: { tokensBefore: 48_000 },
      });
    });
    expect(await omp.runOutOfBand("/compact")).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "loading", trigger: "manual" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "completed", trigger: "manual", preTokens: 48_000 },
      },
    ]);
  });

  test("a resumed session does not re-emit replayed events as live timeline items", async () => {
    const omp = new OmpHarness();
    await omp.resume({
      user: { id: "user-history", text: "continue the audit" },
      assistant: { id: "assistant-history", text: "audit context restored" },
    });

    const runtime = omp.runtime();
    // OMP replays pre-existing conversation on startup with --session.
    runtime.acceptPrompt("continue the audit", "user-history");
    runtime.streamAssistantText("audit context restored", "assistant-history");
    expect(omp.timeline()).toEqual([]);

    // The first live prompt flows normally.
    await expect(omp.runPrompt("next step", "on it")).resolves.toMatchObject({
      finalText: "on it",
    });
    expect(omp.timeline()).toEqual([
      { type: "user_message", text: "next step", messageId: "user-1" },
      {
        type: "assistant_message",
        text: "on it",
        messageId: "omp-assistant-1",
      },
    ]);
  });

  test("re-emitted user message_end frames dedupe by native entry id", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPrompt("hello OMP", "hello from OMP")).resolves.toMatchObject({
      finalText: "hello from OMP",
    });
    // OMP can re-send message_end for an entry it already surfaced.
    omp.runtime().acceptPrompt("hello OMP", "user-1");
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      { type: "user_message", text: "hello OMP", messageId: "user-1" },
    ]);
  });

  test("image-only user frames retain bytes and resolve native and client identities", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("", { clientMessageId: "client-image-only" });
    const runtime = omp.runtime();
    const image = {
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aShoAAAAASUVORK5CYII=",
      mimeType: "image/png",
    };
    runtime.branchMessages = [{ entryId: "native-image-only", text: "" }];
    runtime.beginTurn();
    runtime.emit({
      type: "message_end",
      message: { role: "user", content: [{ type: "image", ...image }] },
    });
    await waitForImmediate();
    runtime.emit({
      type: "message_end",
      message: { role: "user", content: [{ type: "image", ...image }] },
    });
    await waitForImmediate();
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "",
        images: [image],
        messageId: "native-image-only",
        clientMessageId: "client-image-only",
      },
    ]);
    await omp.close();
  });

  test("late duplicate user frames dedupe by prompt text after a turn completes", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await expect(omp.runPrompt("describe this image", "done")).resolves.toMatchObject({
      finalText: "done",
    });
    omp.runtime().acceptPrompt("describe this image", "duplicate-image-entry");

    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "describe this image",
        messageId: "user-1",
      },
    ]);
  });

  test("late user frames retain the submitted client identity after turn completion", async () => {
    const omp = new OmpHarness();
    await omp.start();

    await omp.requireStartTurn("describe this image", {
      clientMessageId: "client-image-prompt",
    });
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.streamAssistantText("done");
    runtime.finishTurn();
    runtime.acceptPrompt("describe this image", "late-image-entry");

    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "describe this image",
        messageId: "late-image-entry",
        clientMessageId: "client-image-prompt",
      },
    ]);
  });

  test("structured identity keeps transformed native prompts attached to the original display text", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("original display", {
      clientMessageId: "prompt-client",
    });
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.acceptPrompt(
      "native input hook completely rewrote the prompt",
      "prompt-native",
      "prompt-client",
    );
    await omp.steerActiveTurn("same display", turnId, { clientMessageId: "steer-one" });
    await omp.steerActiveTurn("same display", turnId, { clientMessageId: "steer-two" });
    runtime.acceptPrompt("transformed second", "native-two", "steer-two");
    runtime.acceptPrompt("transformed first", "native-one", "steer-one");
    expect(runtime.promptUserMessageOptions).toEqual([{ clientMessageId: "prompt-client" }]);
    expect(runtime.steerUserMessageOptions).toEqual([
      { clientMessageId: "steer-one" },
      { clientMessageId: "steer-two" },
    ]);
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "original display",
        clientMessageId: "prompt-client",
        messageId: "prompt-native",
      },
      {
        type: "user_message",
        text: "same display",
        clientMessageId: "steer-two",
        messageId: "native-two",
      },
      {
        type: "user_message",
        text: "same display",
        clientMessageId: "steer-one",
        messageId: "native-one",
      },
    ]);
    await omp.close();
  });

  test("a late native ID enriches the existing client row after a failed lookup and turn completion", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("display", { clientMessageId: "late-client" });
    const runtime = omp.runtime();
    runtime.branchMessagesError = new Error("temporary history failure");
    runtime.beginTurn();
    runtime.emit({
      type: "message_end",
      message: { role: "user", content: "rewritten", clientMessageId: "late-client" },
    });
    await waitForImmediate();
    runtime.streamAssistantText("done");
    runtime.finishTurn();
    await waitForImmediate();
    runtime.acceptPrompt("rewritten", "late-native", "late-client");
    runtime.acceptPrompt("rewritten", "late-native", "late-client");
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "display",
        clientMessageId: "late-client",
        rewindStatus: "unavailable",
      },
      {
        type: "user_message",
        text: "display",
        clientMessageId: "late-client",
        messageId: "late-native",
        rewindStatus: "ready",
      },
    ]);
    await omp.close();
  });

  test("explicit synchronization recovers structured IDs after transient failure without cross-binding identical prompts", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("same", { clientMessageId: "first-client" });
    const runtime = omp.runtime();
    runtime.branchMessagesError = new Error("temporary history failure");
    runtime.beginTurn();
    runtime.emit({
      type: "message_end",
      message: { role: "user", content: "transformed", clientMessageId: "first-client" },
    });
    await waitForImmediate();
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "first-client", text: "same" }),
    ).rejects.toThrow("temporary history failure");
    await omp.steerActiveTurn("same", turnId, { clientMessageId: "second-client" });
    runtime.branchMessagesError = null;
    runtime.branchMessages = [{ entryId: "old-legacy", text: "same" }];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "first-client", text: "same" }),
    ).resolves.toBeNull();
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "second-client", text: "same" }),
    ).resolves.toBeNull();
    runtime.branchMessages = [
      { entryId: "native-first", text: "transformed", clientMessageId: "first-client" },
      { entryId: "native-second", text: "transformed", clientMessageId: "second-client" },
    ];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "first-client", text: "same" }),
    ).resolves.toBe("native-first");
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "second-client", text: "same" }),
    ).resolves.toBe("native-second");
    expect(runtime.branchRequests).toEqual([]);
    await omp.close();
  });

  test("legacy history lookup refuses duplicate text and recovers only an unambiguous accepted record", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("same", { clientMessageId: "legacy-client" });
    const runtime = omp.runtime();
    runtime.branchMessages = [
      { entryId: "old", text: "same" },
      { entryId: "new", text: "same" },
    ];
    runtime.beginTurn();
    runtime.emit({ type: "message_end", message: { role: "user", content: "same" } });
    await waitForImmediate();
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "same",
        clientMessageId: "legacy-client",
        rewindStatus: "unavailable",
      },
    ]);
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "legacy-client", text: "same" }),
    ).resolves.toBeNull();
    runtime.branchMessages = [{ entryId: "only", text: "same" }];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "legacy-client", text: "same" }),
    ).resolves.toBe("only");
    runtime.branchMessages = [
      { entryId: "legacy", text: "same" },
      { entryId: "identified-other", text: "same", clientMessageId: "other-client" },
    ];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "legacy-client", text: "same" }),
    ).resolves.toBeNull();
    runtime.branchMessages = [
      { entryId: "duplicate-one", text: "same", clientMessageId: "legacy-client" },
      { entryId: "duplicate-two", text: "rewritten", clientMessageId: "legacy-client" },
    ];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "legacy-client", text: "same" }),
    ).resolves.toBeNull();
    runtime.branchMessages = [];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "legacy-client", text: "same" }),
    ).resolves.toBeNull();
    await omp.close();
  });

  test("pending, withdrawn, and local-only input cannot bind an old identical native message", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const turnId = await omp.requireStartTurn("same", { clientMessageId: "local-client" });
    const runtime = omp.runtime();
    runtime.branchMessages = [{ entryId: "old", text: "same" }];
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "local-client", text: "same" }),
    ).resolves.toBeNull();
    runtime.beginTurn();
    await omp.steerActiveTurn("same", turnId, { clientMessageId: "queued-client" });
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "queued-client", text: "same" }),
    ).resolves.toBeNull();
    runtime.restoredQueue = {
      steering: [{ text: "same", clientMessageId: "queued-client" }],
      followUp: [],
    };
    await omp.interrupt();
    const beforeSync = runtime.branchMessageLookups;
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "queued-client", text: "same" }),
    ).resolves.toBeNull();
    expect(runtime.branchMessageLookups).toBe(beforeSync);
    expect(omp.timeline()).toContainEqual({
      type: "user_message",
      text: "same",
      clientMessageId: "queued-client",
      rewindStatus: "unavailable",
    });
    await omp.close();
  });

  test("an older failed lookup cannot downgrade a native-ID enrichment", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("same", { clientMessageId: "race-client" });
    const runtime = omp.runtime();
    const lookup = deferred<typeof runtime.branchMessages>();
    runtime.getBranchMessages = () => lookup.promise;
    runtime.beginTurn();
    runtime.emit({
      type: "message_end",
      message: { role: "user", content: "same", clientMessageId: "race-client" },
    });
    runtime.acceptPrompt("same", "race-native", "race-client");
    lookup.reject(new Error("late lookup failure"));
    await waitForImmediate();
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "same",
        clientMessageId: "race-client",
        messageId: "race-native",
      },
    ]);
    await omp.close();
  });

  test("legacy late-ID replay upgrades rather than suppresses an already-visible no-ID prompt", async () => {
    const omp = new OmpHarness();
    await omp.start();
    await omp.requireStartTurn("same", { clientMessageId: "legacy-late-client" });
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({ type: "message_end", message: { role: "user", content: "same" } });
    await waitForImmediate();
    runtime.streamAssistantText("done");
    runtime.finishTurn();
    await waitForImmediate();
    runtime.acceptPrompt("same", "legacy-late-native");
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "same",
        clientMessageId: "legacy-late-client",
        rewindStatus: "unavailable",
      },
      {
        type: "user_message",
        text: "same",
        clientMessageId: "legacy-late-client",
        messageId: "legacy-late-native",
        rewindStatus: "ready",
      },
    ]);
    await omp.close();
  });

  test("a completed local-only command remains unavailable for native ID synchronization", async () => {
    const scheduler = new ManualNoTurnScheduler();
    const omp = new OmpHarness({ noTurnScheduler: scheduler });
    await omp.start();
    const prompt = await omp.startPromptWithFalseLocalOnlyResult("local-only", {
      clientMessageId: "local-only-client",
    });
    omp.runtime().branchMessages = [{ entryId: "old-local", text: "local-only" }];
    scheduler.settle();
    await expect(prompt.completion).resolves.toMatchObject({ finalText: "" });
    const beforeSync = omp.runtime().branchMessageLookups;
    await expect(
      omp.resolveUserMessageId({ clientMessageId: "local-only-client", text: "local-only" }),
    ).resolves.toBeNull();
    expect(omp.runtime().branchMessageLookups).toBe(beforeSync);
    expect(omp.timeline()).toContainEqual({
      type: "user_message",
      text: "local-only",
      clientMessageId: "local-only-client",
      rewindStatus: "unavailable",
    });
    await omp.close();
  });

  test("structured native identity preserves original images despite native content rewriting", async () => {
    const image = { data: "original-image-bytes", mimeType: "image/png" };
    const omp = new OmpHarness({
      initialModel: {
        provider: "anthropic",
        id: "image-model",
        name: "Image model",
        input: ["text", "image"],
      },
    });
    await omp.start();
    await omp.requireStartTurn(
      [
        { type: "text", text: "original display" },
        { type: "image", ...image },
      ],
      { clientMessageId: "image-client" },
    );
    const runtime = omp.runtime();
    runtime.beginTurn();
    runtime.emit({
      type: "message_end",
      message: {
        role: "user",
        content: [
          { type: "text", text: "rewritten" },
          { type: "image", data: "normalized-image", mimeType: "image/jpeg" },
        ],
        clientMessageId: "image-client",
        entryId: "image-native",
      },
    });
    expect(omp.timeline().filter((item) => item.type === "user_message")).toEqual([
      {
        type: "user_message",
        text: "original display",
        images: [image],
        clientMessageId: "image-client",
        messageId: "image-native",
      },
    ]);
    await omp.close();
  });
});
