import { useCallback, useSyncExternalStore } from "react";
import { findPaneContainingTab, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildDeterministicWorkspaceTabId } from "@/workspace-tabs/identity";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTabTarget } from "@/workspace-tabs/model";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";

export interface PendingAgentBtwCommand {
  question: string;
  quotedTexts?: string[];
}

type MountedBtwHandler = (command: PendingAgentBtwCommand) => boolean;

const handlersByKey = new Map<string, MountedBtwHandler>();
const pendingCommandByKey = new Map<string, PendingAgentBtwCommand>();
const runningKeys = new Set<string>();
const runningListenersByKey = new Map<string, Set<() => void>>();

function buildBtwKey(serverId: string, agentId: string): string {
  return JSON.stringify([serverId, agentId]);
}

export function registerAgentBtwPanelHandler(
  serverId: string,
  agentId: string,
  handler: MountedBtwHandler,
): () => void {
  const key = buildBtwKey(serverId, agentId);
  handlersByKey.set(key, handler);
  return () => {
    if (handlersByKey.get(key) === handler) {
      handlersByKey.delete(key);
    }
  };
}

export function dispatchAgentBtwCommand(input: {
  serverId: string;
  agentId: string;
  question: string;
  quotedText?: string;
  connected: boolean;
}): boolean {
  const key = buildBtwKey(input.serverId, input.agentId);
  const quotedText = input.quotedText?.trim() ? input.quotedText : undefined;
  const command: PendingAgentBtwCommand = {
    question: input.question,
    ...(quotedText ? { quotedTexts: [quotedText] } : {}),
  };
  const handler = handlersByKey.get(key);
  if (handler) {
    return handler(command);
  }
  if (input.question.length > 0 && !input.connected) {
    return false;
  }
  const existing = pendingCommandByKey.get(key);
  if (quotedText && existing && existing.question.length === 0 && input.question.length === 0) {
    pendingCommandByKey.set(key, {
      question: "",
      quotedTexts: [...(existing.quotedTexts ?? []), quotedText],
    });
    return true;
  }
  pendingCommandByKey.set(key, command);
  return true;
}

export function peekPendingAgentBtwCommand(
  serverId: string,
  agentId: string,
): PendingAgentBtwCommand | undefined {
  return pendingCommandByKey.get(buildBtwKey(serverId, agentId));
}

export function consumePendingAgentBtwCommand(
  serverId: string,
  agentId: string,
): PendingAgentBtwCommand | undefined {
  const key = buildBtwKey(serverId, agentId);
  const pending = pendingCommandByKey.get(key);
  if (pending) {
    pendingCommandByKey.delete(key);
  }
  return pending;
}

export function setAgentBtwRunning(serverId: string, agentId: string, running: boolean): void {
  const key = buildBtwKey(serverId, agentId);
  const had = runningKeys.has(key);
  if (had === running) return;
  if (running) runningKeys.add(key);
  else runningKeys.delete(key);
  for (const listener of runningListenersByKey.get(key) ?? []) {
    listener();
  }
}

export function useAgentBtwIsRunning(serverId: string, agentId: string): boolean {
  const key = buildBtwKey(serverId, agentId);
  const subscribe = useCallback(
    (listener: () => void) => {
      let listeners = runningListenersByKey.get(key);
      if (!listeners) {
        listeners = new Set();
        runningListenersByKey.set(key, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners?.delete(listener);
        if (listeners?.size === 0) {
          runningListenersByKey.delete(key);
        }
      };
    },
    [key],
  );
  const getSnapshot = useCallback(() => runningKeys.has(key), [key]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface OpenAgentBtwSplitTabInput {
  serverId: string;
  agentId: string;
  workspaceId?: string;
  paneWorkspaceId?: string;
  sourceTabId: string;
  compactFormFactor: boolean;
}

function resolveBtwLayoutKey(
  serverId: string,
  layoutWorkspaceId: string | undefined,
  layoutByWorkspace: Record<string, unknown>,
): string | null {
  if (!layoutWorkspaceId) {
    return null;
  }
  const resolvedKey = resolveProjectLayoutKey({
    serverId,
    workspaceId: layoutWorkspaceId,
  });
  if (resolvedKey) {
    return resolvedKey;
  }
  const legacyKey = buildWorkspaceTabPersistenceKey({
    serverId,
    workspaceId: layoutWorkspaceId,
  });
  return legacyKey && layoutByWorkspace[legacyKey] ? legacyKey : null;
}

export function openAgentBtwSplitTab(input: OpenAgentBtwSplitTabInput): boolean {
  const layoutStore = useWorkspaceLayoutStore.getState();
  const workspaceKey = resolveBtwLayoutKey(
    input.serverId,
    input.paneWorkspaceId ?? input.workspaceId,
    layoutStore.layoutByWorkspace,
  );
  if (!workspaceKey) {
    return false;
  }

  const targetWorkspaceId = input.workspaceId ?? input.paneWorkspaceId;
  const target: WorkspaceTabTarget = {
    kind: "agent_btw",
    agentId: input.agentId,
    ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
  };
  const btwTabId = buildDeterministicWorkspaceTabId(target);
  const layout = layoutStore.layoutByWorkspace[workspaceKey];
  const sourcePane = layout ? findPaneContainingTab(layout.root, input.sourceTabId) : null;
  const existingPane = layout ? findPaneContainingTab(layout.root, btwTabId) : null;

  if (existingPane) {
    if (sourcePane && existingPane.id === sourcePane.id && !input.compactFormFactor) {
      const splitPaneId = layoutStore.splitPane(workspaceKey, {
        tabId: btwTabId,
        targetPaneId: sourcePane.id,
        position: "right",
      });
      if (splitPaneId) {
        return true;
      }
    }
    return Boolean(layoutStore.openTab({ workspaceKey, target, intent: "reveal" }));
  }

  if (!sourcePane) {
    return Boolean(layoutStore.openTab({ workspaceKey, target, intent: "reveal" }));
  }

  const openedTabId = layoutStore.openTab({
    workspaceKey,
    target,
    intent: "background",
    placement: { mode: "pane", paneId: sourcePane.id },
  });
  if (!openedTabId) {
    return false;
  }

  if (!input.compactFormFactor) {
    const splitPaneId = layoutStore.splitPane(workspaceKey, {
      tabId: openedTabId,
      targetPaneId: sourcePane.id,
      position: "right",
    });
    if (splitPaneId) {
      return true;
    }
  }

  return Boolean(
    layoutStore.openTab({
      workspaceKey,
      target,
      intent: "reveal",
      placement: { mode: "pane", paneId: sourcePane.id },
    }),
  );
}

export function __resetAgentBtwControllerForTests(): void {
  handlersByKey.clear();
  pendingCommandByKey.clear();
  runningKeys.clear();
  runningListenersByKey.clear();
}
