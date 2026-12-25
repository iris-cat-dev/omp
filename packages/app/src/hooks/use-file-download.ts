import { useCallback, useMemo } from "react";
import { useHosts } from "@/runtime/host-runtime";
import { getDirectDownloadConnection, useDownloadStore } from "@/stores/download-store";
import { useSaveLocalFile } from "@/hooks/use-save-local-file";
import { useFileExplorerActions } from "@/hooks/use-file-explorer-actions";

interface UseFileDownloadParams {
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
}

interface WorkspaceFile {
  fileName: string;
  path: string;
}

export function useFileDownload({ serverId, workspaceId, workspaceRoot }: UseFileDownloadParams) {
  const daemons = useHosts();
  const daemonProfile = useMemo(
    () => daemons.find((daemon) => daemon.serverId === serverId),
    [daemons, serverId],
  );
  const normalizedWorkspaceRoot = useMemo(() => workspaceRoot.trim(), [workspaceRoot]);
  const workspaceScopeId = useMemo(
    () => workspaceId?.trim() || normalizedWorkspaceRoot,
    [normalizedWorkspaceRoot, workspaceId],
  );
  const { client, requestFileDownloadToken } = useFileExplorerActions({
    serverId,
    workspaceId,
    workspaceRoot: normalizedWorkspaceRoot,
  });
  const startDownload = useDownloadStore((state) => state.startDownload);

  const save = useSaveLocalFile(client);
  const saveAsLocal = useCallback(
    ({ fileName, path }: WorkspaceFile) => {
      void save?.(normalizedWorkspaceRoot, path, fileName);
    },
    [normalizedWorkspaceRoot, save],
  );
  const downloadFile = useCallback(
    ({ fileName, path }: WorkspaceFile) => {
      if (!workspaceScopeId) {
        return;
      }
      void startDownload({
        serverId,
        scopeId: workspaceScopeId,
        fileName,
        path,
        daemonProfile,
        requestFileDownloadToken: (targetPath) => requestFileDownloadToken(targetPath),
      });
    },
    [daemonProfile, requestFileDownloadToken, serverId, startDownload, workspaceScopeId],
  );
  return {
    downloadFile: getDirectDownloadConnection(daemonProfile) ? downloadFile : undefined,
    saveAsLocal: save && normalizedWorkspaceRoot ? saveAsLocal : undefined,
  };
}
