import { useCallback, useMemo, useRef, useState } from "react";
import type { LocalPluginSnapshot } from "@omp-desktop/protocol/desktop-local-plugins";
import { usePluginContributions } from "./hooks";
import { getLocalPluginControl } from "./local-control";
import { reloadLocalPluginCatalog, useLocalPluginCatalog } from "./local-runtime";

type Provider = LocalPluginSnapshot["backgroundProvider"];

/** Keep the profile's choice even if its client disappears. Only a user action writes it. */
export function useBackgroundSelection() {
  const catalog = useLocalPluginCatalog();
  const entries = usePluginContributions("background", "desktop", "desktop");
  const snapshot = catalog.environment === "native-desktop" ? catalog.snapshot : null;
  const current = snapshot?.backgroundProvider ?? null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const select = useCallback(
    async (provider: Provider) => {
      if (!snapshot || pending.current) return;
      pending.current = true;
      setSaving(true);
      setError(null);
      try {
        await getLocalPluginControl().selectBackground({
          provider,
          expectedRevision: snapshot.revision,
        });
        await reloadLocalPluginCatalog();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        pending.current = false;
        setSaving(false);
      }
    },
    [snapshot],
  );
  const clear = useCallback(() => void select(null), [select]);
  const providers = useMemo(
    () =>
      entries.flatMap(({ instance, contribution, key }) => {
        const installationId = instance.installation.id;
        const record = snapshot?.installations.find((item) => item.id === installationId);
        if (
          !record?.enabled ||
          record.status !== "active" ||
          record.generation !== instance.scope.generation
        )
          return [];
        const extensionId = contribution.id;
        const title = contribution.title?.trim() || extensionId;
        return [
          {
            select: () => void select({ installationId, extensionId }),
            key,
            installationId,
            extensionId,
            title,
            name: `${title} · ${installationId}`,
            selected:
              current?.installationId === installationId && current.extensionId === extensionId,
          },
        ];
      }),
    [entries, snapshot, current, select],
  );
  const active = providers.find((item) => item.selected);

  return { providers, current, active, select, clear, saving, error: error ?? catalog.error };
}
