import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { useToast } from "@/contexts/toast-context";
import { getDesktopHost } from "@/desktop/host";

// The tree, diff and previews share the same window's single pending save.
let saving = false;

function saveErrorKey(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("FILE_TOO_LARGE")) return "downloads.saveLocalTooLarge";
  if (message.includes("FILE_SAVE_CONFLICT")) return "downloads.saveLocalConflict";
  if (
    message.includes("BINARY_TRANSFER_REQUIRED") ||
    message.includes("EXACT_FILE_PATH_REQUIRED")
  ) {
    return "downloads.saveLocalUnsupported";
  }
  return "downloads.saveLocalFailed";
}

export function useSaveLocalFile(client: DaemonClient | null | undefined) {
  const { t } = useTranslation();
  const toast = useToast();
  const host = getDesktopHost();
  return useMemo(() => {
    const { beginSaveLocalFile, commitSaveLocalFile, abortSaveLocalFile } = host ?? {};
    if (!client || !beginSaveLocalFile || !commitSaveLocalFile || !abortSaveLocalFile) {
      return undefined;
    }
    return async (cwd: string, path: string, fileName: string) => {
      if (saving) {
        toast.show(t("downloads.saveLocalPending"), { variant: "info" });
        return;
      }
      saving = true;
      try {
        const target = await beginSaveLocalFile(fileName);
        if (!target) return;
        let committed = false;
        try {
          toast.show(t("downloads.saveLocalPending"), { variant: "info", durationMs: null });
          // Never serialize the editor draft or preview: read the saved file after confirmation.
          const bytes = await client.readFileBinary(cwd, path);
          await commitSaveLocalFile(target.saveId, bytes);
          committed = true;
        } finally {
          if (!committed) {
            await abortSaveLocalFile(target.saveId).catch((error: unknown) => {
              console.warn("Failed to abort local file save", error);
            });
          }
        }
        toast.show(t("downloads.saveLocalSuccess", { fileName: target.fileName }), {
          variant: "success",
        });
      } catch (error) {
        toast.error(t(saveErrorKey(error)));
      } finally {
        saving = false;
      }
    };
  }, [client, host, t, toast]);
}
