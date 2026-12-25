import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type MutableRefObject,
  type ReactNode,
} from "react";
import React from "react";
import type { ToastApi } from "@/components/toast-host";
import type { OpenFileDisposition } from "@/workspace/file-open";
import type { InlinePathTarget } from "./parse";
import type { AssistantFileLinkContext, GetDirectorySuggestions, TurnFileLinks } from "./resolver";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";

export interface AssistantFileLinkDaemonClient {
  getDirectorySuggestions: GetDirectorySuggestions;
}

export interface AssistantFileLinkResolverConfig {
  client?: AssistantFileLinkDaemonClient | null;
  serverId?: string;
  workspaceRoot?: string;
  onOpenWorkspaceFile?: (target: InlinePathTarget, disposition: OpenFileDisposition) => void;
  toast?: ToastApi | null;
}

export interface AssistantFileLinkResolverProviderProps extends AssistantFileLinkResolverConfig {
  children: ReactNode;
}

export interface AssistantFileLinkResolverContextValue {
  configRef: MutableRefObject<AssistantFileLinkResolverConfig>;
  getDirectorySuggestions: GetDirectorySuggestions;
  localDaemon: boolean;
  turnFiles?: TurnFileLinks;
}

export const AssistantFileLinkTurnContext = createContext<TurnFileLinks | undefined>(undefined);

const AssistantFileLinkResolverContext =
  createContext<AssistantFileLinkResolverContextValue | null>(null);

export function AssistantFileLinkResolverProvider({
  client,
  serverId,
  workspaceRoot,
  onOpenWorkspaceFile,
  toast,
  children,
}: AssistantFileLinkResolverProviderProps) {
  const localDaemon = useIsLocalDaemon(serverId ?? "");
  const configRef = useRef<AssistantFileLinkResolverConfig>({
    client,
    serverId,
    workspaceRoot,
    onOpenWorkspaceFile,
    toast,
  });
  configRef.current = {
    client,
    serverId,
    workspaceRoot,
    onOpenWorkspaceFile,
    toast,
  };

  const getDirectorySuggestions = useCallback<GetDirectorySuggestions>(
    async (input) => {
      // Keep both stages of a pending lookup on the daemon that started it.
      if (!client) {
        return { entries: [], error: null };
      }

      const result = await client.getDirectorySuggestions(input);
      return { entries: result.entries, error: result.error };
    },
    [client],
  );

  const value = useMemo<AssistantFileLinkResolverContextValue>(
    () => ({ configRef, getDirectorySuggestions, localDaemon }),
    [getDirectorySuggestions, localDaemon],
  );

  return (
    <AssistantFileLinkResolverContext.Provider value={value}>
      {children}
    </AssistantFileLinkResolverContext.Provider>
  );
}

export function useAssistantFileLinkResolverContext(): AssistantFileLinkResolverContextValue {
  const context = useContext(AssistantFileLinkResolverContext);
  const turnFiles = useContext(AssistantFileLinkTurnContext);
  const scoped = useMemo(
    () => (context && turnFiles ? { ...context, turnFiles } : context),
    [context, turnFiles],
  );
  if (!scoped) {
    throw new Error("AssistantFileLinkResolverProvider is required for assistant file links.");
  }
  return scoped;
}

export type { AssistantFileLinkContext };
