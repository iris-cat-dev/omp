import { setImmediate as waitForImmediate } from "node:timers/promises";
import { describe, expect, test } from "vitest";

import type { AgentUsage } from "../../agent-sdk-types.js";
import type { OmpSessionStats } from "./rpc-types.js";
import { OmpUsagePoller, type OmpUsagePollScheduler } from "./usage-poller.js";

class ManualPollScheduler implements OmpUsagePollScheduler {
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
    if (!poll) throw new Error("No context usage poll is scheduled");
    if (poll.active) poll.callback();
  }

  activePollCount(): number {
    return this.polls.filter((poll) => poll.active).length;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("OMP usage poller", () => {
  test("emits only changed usage while active", async () => {
    const scheduler = new ManualPollScheduler();
    const updates: AgentUsage[] = [];
    let stats: OmpSessionStats = {
      tokens: { input: 100, cacheRead: 10, output: 20 },
      cost: 0.01,
      contextUsage: { contextWindow: 200_000, tokens: 130 },
    };
    const poller = new OmpUsagePoller({
      scheduler,
      readStats: async () => stats,
      onUsage: (update) => updates.push(update),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    scheduler.poll();
    await waitForImmediate();
    scheduler.poll();
    await waitForImmediate();
    stats = { ...stats, contextUsage: { contextWindow: 200_000, tokens: 150 } };
    scheduler.poll();
    await waitForImmediate();

    expect(updates).toEqual([
      {
        scope: "session",
        inputTokens: 100,
        cachedInputTokens: 10,
        outputTokens: 20,
        totalCostUsd: 0.01,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 130,
      },
      {
        scope: "session",
        inputTokens: 100,
        cachedInputTokens: 10,
        outputTokens: 20,
        totalCostUsd: 0.01,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 150,
      },
    ]);
    expect(scheduler.activePollCount()).toBe(1);
    poller.stopTurn();
    expect(scheduler.activePollCount()).toBe(0);
  });

  test("publishes cache-write-only changes and keeps missing counters unknown", async () => {
    let stats: OmpSessionStats = {};
    const updates: AgentUsage[] = [];
    const poller = new OmpUsagePoller({
      readStats: async () => stats,
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });
    await poller.refresh();
    stats = { tokens: { output: 0 }, cost: 0 };
    await poller.refresh();
    stats = { tokens: { cacheWrite: 0 } };
    await poller.refresh();
    stats = { tokens: { cacheWrite: 500 } };
    await poller.refresh();
    await poller.refresh();
    stats = { tokens: { input: 0, cacheRead: 0 } };
    await poller.refresh();
    expect(updates).toStrictEqual([
      { scope: "session", cacheWriteTokens: 0, outputTokens: 0, totalCostUsd: 0 },
      { scope: "session", cacheWriteTokens: 500, outputTokens: 0, totalCostUsd: 0 },
      { scope: "session", inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalCostUsd: 0 },
    ]);
  });

  test("publishes compaction changes even when token usage is unchanged", async () => {
    const updates: AgentUsage[] = [];
    let stats: OmpSessionStats = { compactionCount: 0 };
    const poller = new OmpUsagePoller({
      readStats: async () => stats,
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });
    try {
      await poller.refresh();
      stats = { compactionCount: 2 };
      await poller.refresh();
      await poller.refresh();
      stats = { compactionCount: 1 };
      await poller.refresh();
      expect(updates.map((usage) => usage.compactionCount)).toEqual([0, 2, 1]);
    } finally {
      poller.close();
    }
  });

  test("refreshes without waiting for another timer tick when a response ends during a read", async () => {
    const scheduler = new ManualPollScheduler();
    const inFlightStats = deferred<OmpSessionStats>();
    const cacheReads: (number | undefined)[] = [];
    let stats: OmpSessionStats | Promise<OmpSessionStats> = inFlightStats.promise;
    const poller = new OmpUsagePoller({
      scheduler,
      readStats: async () => stats,
      onUsage: (usage) => cacheReads.push(usage.cachedInputTokens),
      onPollError: (error) => {
        throw error;
      },
    });
    try {
      poller.startTurn();
      scheduler.poll();
      stats = { tokens: { cacheRead: 210 } };
      poller.refreshActiveTurn();
      inFlightStats.resolve({ tokens: { cacheRead: 0 } });
      await waitForImmediate();

      expect(cacheReads).toEqual([0, 210]);
    } finally {
      poller.close();
    }
  });

  test("drops an in-flight poll without hiding the final refresh", async () => {
    const scheduler = new ManualPollScheduler();
    const inFlightStats = deferred<OmpSessionStats>();
    const finalStats = { contextUsage: { contextWindow: 200_000, tokens: 150 } };
    const finalUsage: AgentUsage = {
      scope: "session",
      outputTokens: 0,
      totalCostUsd: 0,
      contextWindowMaxTokens: 200_000,
      contextWindowUsedTokens: 150,
    };
    const updates: AgentUsage[] = [];
    let readCount = 0;
    const poller = new OmpUsagePoller({
      scheduler,
      readStats: async () => {
        readCount += 1;
        return readCount === 1 ? inFlightStats.promise : finalStats;
      },
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    scheduler.poll();
    await expect(poller.completeTurn()).resolves.toBeUndefined();
    inFlightStats.resolve({
      contextUsage: { contextWindow: 200_000, tokens: 130 },
    });
    await waitForImmediate();

    expect(updates).toEqual([finalUsage]);
    await expect(poller.completeTurn()).resolves.toBeUndefined();
    expect(updates).toEqual([finalUsage]);
  });

  test("drops a final refresh when a newer turn starts", async () => {
    const scheduler = new ManualPollScheduler();
    const finalStats = deferred<OmpSessionStats>();
    const updates: AgentUsage[] = [];
    const poller = new OmpUsagePoller({
      scheduler,
      readStats: () => finalStats.promise,
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    const completion = poller.completeTurn();
    poller.startTurn();
    finalStats.resolve({ contextUsage: { contextWindow: 200_000, tokens: 150 } });

    await expect(completion).resolves.toBeUndefined();
    expect(updates).toEqual([]);
    expect(scheduler.activePollCount()).toBe(1);
    poller.stopTurn();
  });

  test("close permanently suppresses pending usage", async () => {
    const scheduler = new ManualPollScheduler();
    const finalStats = deferred<OmpSessionStats>();
    const updates: AgentUsage[] = [];
    const poller = new OmpUsagePoller({
      scheduler,
      readStats: () => finalStats.promise,
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    const completion = poller.completeTurn();
    poller.close();
    poller.startTurn();
    finalStats.resolve({ contextUsage: { contextWindow: 200_000, tokens: 150 } });

    await expect(completion).resolves.toBeUndefined();
    expect(updates).toEqual([]);
    expect(scheduler.activePollCount()).toBe(0);
  });
});
