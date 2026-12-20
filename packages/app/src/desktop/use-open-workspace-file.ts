import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getDesktopHost } from "@/desktop/host";
import { buildAbsoluteExplorerPath } from "@/utils/explorer-paths";

export function useOpenDesktopWorkspaceFile(workspaceRoot: string, isLocalDaemon: boolean) {
  const { t } = useTranslation();
  const toast = useToast();
  const openFile = useCallback(
    (path: string) => {
      const open = async () => {
        const opener = getDesktopHost()?.opener;
        if (!opener?.openPath) throw new Error("Local desktop file opening is unavailable.");
        await opener.openPath({
          path: buildAbsoluteExplorerPath({ workspaceRoot, entryPath: path }),
          workspaceRoot,
        });
      };
      void open().catch((cause: unknown) => {
        toast.show(
          t("common.errors.linkOpenFailed", {
            token: path,
            reason: cause instanceof Error ? cause.message : String(cause),
          }),
          { variant: "error" },
        );
      });
    },
    [t, toast, workspaceRoot],
  );
  return isLocalDaemon && getDesktopHost() ? openFile : undefined;
}
