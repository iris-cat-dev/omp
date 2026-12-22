import { memo, useCallback, useMemo, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, Files, FileText } from "lucide-react-native";
import {
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { getDesktopHost } from "@/desktop/host";
import { normalizeInlinePathTarget } from "@/assistant-file-links";
import { FileChangeIcon } from "@/components/file-change-icon";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { useToolCallSheet } from "@/components/tool-call-sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type Theme } from "@/styles/theme";
import type { StreamItem } from "@/types/stream";
import { collectTurnFileChangesForBar, type TurnFileChange } from "./turn-file-changes";

const MutedFile = withUnistyles(FileText);
const MutedFiles = withUnistyles(Files);
const MutedChevron = withUnistyles(ChevronDown);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const externalFileStyle = { minWidth: 0, flexShrink: 1 } as const;

function capsuleStyle({
  hovered,
  pressed,
  open,
}: PressableStateCallbackType & {
  hovered?: boolean;
  open?: boolean;
}) {
  return [styles.capsule, (hovered || pressed || open) && styles.highlight];
}

function canOpenChange(change: TurnFileChange, canOpenFile: boolean): boolean {
  return change.kind === "deleted" ? change.oldText !== undefined : canOpenFile;
}

function filename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export const TurnFileChanges = memo(function TurnFileChanges({
  items,
  startIndex,
  rawItems,
  onOpenFile,
  workspaceRoot,
  localDaemon,
  compact,
}: {
  items: readonly StreamItem[];
  startIndex: number;
  rawItems?: readonly StreamItem[] | null;
  onOpenFile?: (path: string) => void;
  workspaceRoot?: string;
  localDaemon?: boolean;
  compact: boolean;
}) {
  const changes = useMemo(
    () => collectTurnFileChangesForBar(items, startIndex, rawItems, workspaceRoot),
    [items, startIndex, rawItems, workspaceRoot],
  );
  if (changes.length === 0) return null;
  return (
    <FileChangesCapsule
      changes={changes}
      onOpenFile={onOpenFile}
      workspaceRoot={workspaceRoot}
      localDaemon={localDaemon}
      compact={compact}
    />
  );
});

function FileChangesCapsule({
  changes,
  onOpenFile,
  workspaceRoot,
  localDaemon,
  compact,
}: {
  changes: TurnFileChange[];
  onOpenFile?: (path: string) => void;
  workspaceRoot?: string;
  localDaemon?: boolean;
  compact: boolean;
}) {
  const { t } = useTranslation();
  const { openToolCall } = useToolCallSheet();
  const { width: viewportWidth } = useWindowDimensions();
  const first = changes[0]!;
  const single = changes.length === 1;
  const count = t("agentStream.turnFileChanges.count", { count: changes.length });
  const title = t("agentStream.turnFileChanges.title");

  const openChange = useCallback(
    (change: TurnFileChange) => {
      if (change.kind !== "deleted") {
        onOpenFile?.(change.path);
        return;
      }
      if (change.oldText === undefined) return;
      openToolCall({
        displayName: t("agentStream.turnFileChanges.deleted", { name: filename(change.path) }),
        summary: change.path,
        icon: FileText,
        detail: { type: "edit", filePath: change.path, oldString: change.oldText, newString: "" },
      });
    },
    [onOpenFile, openToolCall, t],
  );
  const handleOpenSingle = useCallback(() => openChange(first), [first, openChange]);

  const label = single && !compact ? filename(first.path) : count;
  const Icon = single ? MutedFile : MutedFiles;
  const capsuleLabel = (
    <>
      <Icon size={14} uniProps={mutedIcon} aria-hidden />
      <Text style={styles.capsuleText} numberOfLines={1} ellipsizeMode="middle">
        {label}
      </Text>
    </>
  );

  if (single && canOpenChange(first, Boolean(onOpenFile))) {
    return (
      <FilePathActions change={first} workspaceRoot={workspaceRoot} localDaemon={localDaemon}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(`agentStream.turnFileChanges.${first.kind}`, { name: first.path })}
          onPress={handleOpenSingle}
          style={capsuleStyle}
          testID="turn-file-changes-trigger"
        >
          {capsuleLabel}
        </Pressable>
      </FilePathActions>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        accessibilityRole="button"
        accessibilityLabel={`${title} · ${count}`}
        style={capsuleStyle}
        testID="turn-file-changes-trigger"
      >
        {({ open }) => (
          <>
            {capsuleLabel}
            <View style={open ? styles.up : undefined}>
              <MutedChevron size={13} uniProps={mutedIcon} aria-hidden />
            </View>
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        offset={8}
        width={Math.min(370, viewportWidth - 16)}
        minWidth={0}
        maxHeight={296}
        scrollable
        sheetTitle={title}
        testID="turn-file-changes-menu"
      >
        <DropdownMenuLabel>{`${title} · ${count}`}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <FileChangeRows
          changes={changes}
          workspaceRoot={workspaceRoot}
          localDaemon={localDaemon}
          canOpenFile={Boolean(onOpenFile)}
          onSelect={openChange}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FileChangeRows({
  changes,
  workspaceRoot,
  localDaemon,
  canOpenFile,
  onSelect,
}: {
  changes: readonly TurnFileChange[];
  workspaceRoot?: string;
  localDaemon?: boolean;
  canOpenFile: boolean;
  onSelect: (change: TurnFileChange) => void;
}) {
  return changes.map((change) => (
    <FileChangeRow
      key={change.path}
      change={change}
      workspaceRoot={workspaceRoot}
      localDaemon={localDaemon}
      canOpenFile={canOpenFile}
      onSelect={onSelect}
    />
  ));
}

function FileChangeRow({
  change,
  workspaceRoot,
  localDaemon,
  canOpenFile,
  onSelect,
}: {
  change: TurnFileChange;
  workspaceRoot?: string;
  localDaemon?: boolean;
  canOpenFile: boolean;
  onSelect: (change: TurnFileChange) => void;
}) {
  const { t } = useTranslation();
  const { path, kind } = change;
  const base = filename(path);
  const directory = path.slice(0, -base.length);
  const leading = useMemo(() => <MaterialFileIcon fileName={base} size={16} />, [base]);
  const trailing = useMemo(
    () => (
      <View style={styles.status}>
        {kind !== "changed" ? (
          <View aria-hidden>
            <FileChangeIcon change={kind} />
          </View>
        ) : null}
        <Text style={styles.secondary}>{t(`agentStream.turnFileChanges.status.${kind}`)}</Text>
      </View>
    ),
    [kind, t],
  );
  const selectChange = useCallback(() => onSelect(change), [change, onSelect]);
  return (
    <FilePathActions change={change} workspaceRoot={workspaceRoot} localDaemon={localDaemon}>
      <DropdownMenuItem
        leading={leading}
        trailing={trailing}
        disabled={!canOpenChange(change, canOpenFile)}
        onSelect={selectChange}
        tooltip={path}
        testID={`turn-file-change-${kind}`}
      >
        {base}
        {directory ? <Text style={styles.secondary}>{`  ${directory}`}</Text> : null}
      </DropdownMenuItem>
    </FilePathActions>
  );
}

function FilePathActions({
  change,
  workspaceRoot,
  localDaemon,
  children,
}: {
  change: TurnFileChange;
  workspaceRoot?: string;
  localDaemon?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (change.kind === "deleted" || !workspaceRoot || typeof document === "undefined")
    return children;
  const file = normalizeInlinePathTarget(change.path, workspaceRoot)?.file;
  if (!file || !/^(?:[A-Za-z]:\/|\/)/.test(file)) return children;
  const desktop = localDaemon ? getDesktopHost() : null;
  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void (async () => {
      const action = await desktop?.menu?.showContextMenu?.({
        kind: "assistant-file-link",
        revealLabel: t("workspace.fileActions.revealIn", { target: "Explorer" }),
        copyPath: { path: file, label: t("workspace.fileActions.copyPath") },
      });
      if (action === "reveal-in-file-manager") {
        await desktop?.opener?.revealPath?.({ path: file, workspaceRoot });
      }
    })().catch(console.warn);
  };
  const hasFileActions = desktop?.menu?.showContextMenu && desktop.opener?.revealPath;
  return (
    <div
      title={file}
      style={externalFileStyle}
      onContextMenu={hasFileActions ? handleContextMenu : undefined}
    >
      {children}
    </div>
  );
}

const styles = StyleSheet.create((theme) => ({
  capsule: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    minHeight: 24,
    maxWidth: 148,
    minWidth: 0,
    flexShrink: 1,
    borderRadius: theme.borderRadius.full,
    borderColor: theme.colors.border,
    borderWidth: 1,
    backgroundColor: theme.colors.surface2,
  },
  capsuleText: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: 13,
    lineHeight: 18,
  },
  highlight: { backgroundColor: theme.colors.surface3 },
  up: { transform: [{ rotate: "180deg" }] },
  status: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  secondary: { color: theme.colors.foregroundMuted, fontSize: 12 },
}));
