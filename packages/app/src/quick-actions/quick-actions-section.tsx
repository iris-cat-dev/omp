import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, MoreVertical, Plus, Sparkles, Terminal } from "lucide-react-native";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  isActionFile,
  normalizeQuickActionSteps,
  resolveQuickActionMode,
  type ActionFile,
  type InvalidFile,
} from "@omp-desktop/protocol/quick-actions";
import { Alert } from "@/components/ui/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useToast } from "@/contexts/toast-context";
import {
  QuickActionEditorModal,
  type QuickActionEditorTarget,
} from "@/quick-actions/quick-action-editor-modal";
import {
  invalidateQuickActionsQuery,
  useQuickActions,
} from "@/quick-actions/use-quick-actions";
import { SettingsGroup } from "@/screens/settings/settings-group";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";

const ICON_SIZE = 14;

export interface LegacyScriptCopySeed {
  requestKey: number;
  name: string;
  command: string;
}

export interface QuickActionsSectionProps {
  serverId: string;
  projectId: string;
  repoRoot: string;
  client: DaemonClient;
  copySeed?: LegacyScriptCopySeed | null;
  onCopySeedConsumed?: () => void;
}

export function QuickActionsSection({
  serverId,
  projectId,
  repoRoot,
  client,
  copySeed,
  onCopySeedConsumed,
}: QuickActionsSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editorTarget, setEditorTarget] = useState<QuickActionEditorTarget | null>(null);
  const [editorSessionId, setEditorSessionId] = useState(0);

  const { supported, files, isLoading, error, refetch } = useQuickActions({
    serverId,
    projectId,
    projectRootPath: repoRoot,
    visible: true,
    editing: editorTarget !== null,
  });

  useFocusEffect(
    useCallback(() => {
      if (supported) {
        void refetch();
      }
    }, [refetch, supported]),
  );

  // Reset modal when switching project or host.
  useEffect(() => {
    setEditorTarget(null);
  }, [projectId, serverId]);

  // Open copy modal when triggered from legacy script list.
  useEffect(() => {
    if (!copySeed || !supported) return;
    setEditorSessionId((id) => id + 1);
    setEditorTarget({
      kind: "copy",
      suggestedName: copySeed.name,
      command: copySeed.command,
    });
    onCopySeedConsumed?.();
  }, [copySeed, onCopySeedConsumed, supported]);

  const existingIds = useMemo(() => files.map((entry) => entry.id), [files]);

  const openEditor = useCallback((nextTarget: QuickActionEditorTarget) => {
    setEditorSessionId((id) => id + 1);
    setEditorTarget(nextTarget);
  }, []);

  const handleCloseEditor = useCallback(() => {
    setEditorTarget(null);
  }, []);

  const handleSaved = useCallback(async () => {
    setEditorTarget(null);
    toast.show(t("quickActions.settings.saved"), { variant: "success" });
    await invalidateQuickActionsQuery(queryClient, serverId, projectId);
  }, [projectId, queryClient, serverId, t, toast]);

  const handleDelete = useCallback(
    async (entry: ActionFile | InvalidFile) => {
      if (!entry.revision) return;
      const fileName = `${entry.id}.yaml`;
      const confirmed = await confirmDialog({
        title: t("quickActions.settings.deleteConfirmTitle"),
        message: t("quickActions.settings.deleteConfirmMessage", { fileName }),
        confirmLabel: t("quickActions.settings.actions.delete"),
        cancelLabel: t("quickActions.editor.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      try {
        await client.deleteQuickAction({
          projectId,
          id: entry.id,
          expectedRevision: entry.revision,
        });
        toast.show(t("quickActions.settings.deleted"), { variant: "success" });
        await invalidateQuickActionsQuery(queryClient, serverId, projectId);
      } catch (err) {
        toast.show(err instanceof Error ? err.message : "Failed to delete quick action.", {
          variant: "error",
        });
      }
    },
    [client, projectId, queryClient, serverId, t, toast],
  );

  const latestDiskRevision = useMemo(() => {
    if (!editorTarget) return undefined;
    const id =
      editorTarget.kind === "edit"
        ? editorTarget.action.id
        : editorTarget.kind === "repair"
          ? editorTarget.id
          : null;
    if (!id) return undefined;
    return files.find((entry) => entry.id === id)?.revision ?? null;
  }, [editorTarget, files]);

  if (!supported) {
    return (
      <View style={styles.legacyAlertWrap}>
        <Alert
          testID="quick-actions-legacy-host-alert"
          variant="info"
          title={t("quickActions.settings.legacyHostTitle")}
          description={t("quickActions.settings.legacyHostDescription")}
        />
      </View>
    );
  }

  const trailing = (
    <Pressable
      onPress={() => openEditor({ kind: "create" })}
      hitSlop={8}
      style={settingsStyles.sectionHeaderLink}
      accessibilityRole="button"
      accessibilityLabel={t("quickActions.settings.add")}
      testID="quick-actions-add-button"
    >
      <Plus size={ICON_SIZE} color={styles.iconColor.color} />
    </Pressable>
  );

  return (
    <View>
      <SettingsGroup
        title={t("quickActions.settings.title")}
        info={t("quickActions.settings.info")}
        trailing={trailing}
        testID="quick-actions-group"
      >
        <View style={settingsStyles.card} testID="quick-actions-list">
          {isLoading ? (
            <View style={styles.centered}>
              <LoadingSpinner color={styles.iconColor.color} />
            </View>
          ) : error ? (
            <View style={settingsStyles.row}>
              <Text style={styles.errorText}>{error.message}</Text>
            </View>
          ) : files.length === 0 ? (
            <View style={settingsStyles.row}>
              <Text style={styles.emptyText}>{t("quickActions.settings.empty")}</Text>
            </View>
          ) : (
            files.map((entry, index) => {
              const rowStyle = index === 0 ? styles.actionRow : styles.actionRowWithBorder;
              if (isActionFile(entry)) {
                const mode = resolveQuickActionMode(entry.definition);
                const steps = normalizeQuickActionSteps(entry.definition);
                const subtitleParts = [
                  mode === "agent"
                    ? t("quickActions.modes.agent")
                    : t("quickActions.modes.fallback"),
                  ...(mode === "fallback"
                    ? [
                        steps.length > 1
                          ? t("quickActions.settings.stepCount", { count: steps.length })
                          : t("quickActions.settings.singleCommand"),
                      ]
                    : []),
                  entry.definition.description ?? `${entry.id}.yaml`,
                ];
                return (
                  <View key={entry.id} style={rowStyle} testID={`quick-action-row-${entry.id}`}>
                    <Pressable
                      style={styles.rowMain}
                      onPress={() => openEditor({ kind: "edit", action: entry })}
                    >
                      <View style={styles.rowTitleLine}>
                        {mode === "agent" ? (
                          <Sparkles size={13} color={styles.iconColor.color} />
                        ) : (
                          <Terminal size={13} color={styles.iconColor.color} />
                        )}
                        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
                          {entry.definition.name}
                        </Text>
                      </View>
                      <Text style={settingsStyles.rowHint} numberOfLines={1}>
                        {subtitleParts.join(" · ")}
                      </Text>
                    </Pressable>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        accessibilityLabel={entry.definition.name}
                        testID={`quick-action-menu-${entry.id}`}
                        style={styles.kebab}
                      >
                        <MoreVertical size={ICON_SIZE} color={styles.iconColor.color} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" minWidth={160}>
                        <DropdownMenuItem
                          testID={`quick-action-edit-${entry.id}`}
                          onSelect={() => openEditor({ kind: "edit", action: entry })}
                        >
                          {t("quickActions.settings.actions.edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          testID={`quick-action-yaml-${entry.id}`}
                          onSelect={() =>
                            openEditor({ kind: "edit", action: entry, initialTab: "yaml" })
                          }
                        >
                          {t("quickActions.settings.actions.viewYaml")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          testID={`quick-action-delete-${entry.id}`}
                          destructive
                          onSelect={() => void handleDelete(entry)}
                        >
                          {t("quickActions.settings.actions.delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </View>
                );
              }

              // Invalid YAML entry
              return (
                <View key={entry.id} style={rowStyle} testID={`quick-action-invalid-${entry.id}`}>
                  <Pressable
                    style={styles.rowMain}
                    disabled={entry.revision === null}
                    onPress={() =>
                      openEditor({
                        kind: "repair",
                        id: entry.id,
                        revision: entry.revision,
                        error: entry.error,
                      })
                    }
                  >
                    <View style={styles.rowTitleLine}>
                      <AlertTriangle size={13} color={styles.errorColor.color} />
                      <Text style={styles.invalidTitle} numberOfLines={1}>
                        {entry.id}.yaml
                      </Text>
                      <Text style={styles.invalidBadge}>
                        {t("quickActions.settings.invalidBadge")}
                      </Text>
                    </View>
                    <Text style={styles.invalidError} numberOfLines={2}>
                      {entry.error}
                    </Text>
                  </Pressable>
                  {entry.revision !== null ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        accessibilityLabel={`${entry.id}.yaml`}
                        testID={`quick-action-invalid-menu-${entry.id}`}
                        style={styles.kebab}
                      >
                        <MoreVertical size={ICON_SIZE} color={styles.iconColor.color} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" minWidth={160}>
                        <DropdownMenuItem
                          testID={`quick-action-repair-${entry.id}`}
                          onSelect={() =>
                            openEditor({
                              kind: "repair",
                              id: entry.id,
                              revision: entry.revision,
                              error: entry.error,
                            })
                          }
                        >
                          {t("quickActions.settings.actions.repairYaml")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          testID={`quick-action-delete-${entry.id}`}
                          destructive
                          onSelect={() => void handleDelete(entry)}
                        >
                          {t("quickActions.settings.actions.delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
      </SettingsGroup>

      {editorTarget ? (
        <QuickActionEditorModal
          key={`${serverId}:${projectId}:${editorSessionId}`}
          visible
          serverId={serverId}
          projectId={projectId}
          client={client}
          target={editorTarget}
          existingIds={existingIds}
          latestDiskRevision={latestDiskRevision}
          onClose={handleCloseEditor}
          onSaved={() => void handleSaved()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  legacyAlertWrap: {
    marginBottom: theme.spacing[3],
  },
  centered: {
    padding: theme.spacing[4],
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  errorText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  actionRowWithBorder: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  rowTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  invalidTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  invalidBadge: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.palette.red[300],
    fontWeight: theme.fontWeight.medium,
  },
  invalidError: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  kebab: {
    padding: theme.spacing[1],
  },
  iconColor: {
    color: theme.colors.foregroundMuted,
  },
  errorColor: {
    color: theme.colors.palette.red[300],
  },
}));
