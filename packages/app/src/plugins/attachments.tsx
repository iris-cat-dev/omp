import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { readPluginAttachmentFile, searchPluginAttachments } from "@omp-desktop/plugin/host";
import type { PluginAttachmentItem, PluginFileAttachmentItem } from "@omp-desktop/plugin";
import type { ExternalTextComposerAttachment } from "@/attachments/types";
import { MAX_FILE_ATTACHMENT_SIZE_BYTES } from "@/attachments/file-types";
import type { AttachmentMenuItem } from "@/composer/input/input";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { AttachmentFrame, AttachmentLabel, AttachmentPill } from "@/components/attachment-pill";
import { Button } from "@/components/ui/button";
import { openExternalUrl } from "@/utils/open-external-url";
import { usePluginContributions } from "./hooks";
import { resolvePluginIcon } from "./icons";

export function usePluginAttachmentPicker({ hostId, draftId, disabled, onAttach, onAttachFile }: {
  hostId: string;
  draftId?: string;
  disabled: boolean;
  onAttach: (attachment: ExternalTextComposerAttachment) => void;
  onAttachFile?: (file: { fileName: string; mimeType: string; bytes: Uint8Array }, signal: AbortSignal) => Promise<void>;
}) {
  const contributions = usePluginContributions("attachment");
  const sources = useMemo(() => contributions.filter(({ instance, contribution }) =>
    (instance.installation.owner === "desktop" || instance.hostId === hostId) &&
    (!contribution.readFile || (instance.installation.owner === "desktop" && onAttachFile)),
  ), [contributions, hostId, onAttachFile]);
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Array<PluginAttachmentItem | PluginFileAttachmentItem>>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("ready");
  const [error, setError] = useState<string | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const selected = sources.find((entry) => entry.key === selectedKey);
  const close = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setReadingFile(false);
    setSelectedKey(null);
  }, []);
  useLayoutEffect(() => {
    close();
    return () => pending.current?.abort();
  }, [hostId, draftId, close]);
  useLayoutEffect(() => {
    if (disabled && pending.current) close();
  }, [disabled, close]);
  useEffect(() => {
    if (!selectedKey) return;
    let cancelled = false;
    setItems([]); setError(null);
    if (!selected) { setStatus("unavailable"); return; }
    setStatus("loading");
    const { contribution, instance } = selected;
    async function search() {
      try {
        const result = await searchPluginAttachments(contribution, instance.invoke, query);
        if (cancelled || instance.scope.signal.aborted) return;
        setItems(
          contribution.readFile ? result.items : result.items.filter((item) => !("kind" in item)),
        );
        setStatus("ready");
      } catch (failure) {
        if (cancelled || instance.scope.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus("ready");
      }
    }
    const timer = setTimeout(() => {
      void search();
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [selectedKey, selected?.instance, selected?.contribution, query]);
  const attachFile = async (item: PluginFileAttachmentItem) => {
    if (!selected || !onAttachFile || disabled || pending.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, selected.instance.scope.signal]);
    pending.current = controller;
    setReadingFile(true);
    setError(null);
    try {
      const bytes = await readPluginAttachmentFile(selected.contribution, selected.instance.invoke, item, signal, MAX_FILE_ATTACHMENT_SIZE_BYTES);
      signal.throwIfAborted();
      await onAttachFile({ fileName: item.fileName, mimeType: item.mimeType, bytes }, signal);
      if (!signal.aborted) close();
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setReadingFile(false);
      }
    }
  };
  const menuItems = useMemo<AttachmentMenuItem[]>(() => sources.map(({ key, instance, contribution }) => {
    const Icon = resolvePluginIcon(contribution.icon);
    return { id: key, label: contribution.title, icon: <Icon size={16} color={theme.colors.foregroundMuted} />, disabled,
      onSelect() { instance.scope.assertCurrent(); setQuery(""); setSelectedKey(key); },
    };
  }), [sources, disabled, theme.colors.foregroundMuted]);
  const picker = <AdaptiveModalSheet visible={selectedKey !== null} onClose={close} testID="plugin-attachment-picker" header={{ title: selected?.contribution.pickerTitle ?? t("plugins.unavailable"), search: selected ? { onChange: setQuery, resetKey: selectedKey ?? undefined, placeholder: selected.contribution.searchPlaceholder, autoFocus: true, testID: "plugin-attachment-search" } : undefined }}>
    <View style={{ gap: 8 }}>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {status === "unavailable" ? <Text style={styles.hint}>{t("plugins.unavailable")}</Text> : null}
      {status === "loading" || readingFile ? <Text style={styles.hint}>{t("plugins.attachments.searching")}</Text> : null}
      {status === "ready" && !error && !items.length ? <Text style={styles.hint}>{t("plugins.attachments.empty")}</Text> : null}
      {selected && items.map((item) => <Pressable key={item.id} disabled={disabled || readingFile} accessibilityRole="button" testID={`plugin-attachment-result-${item.id}`} style={styles.row} onPress={() => {
        if ("kind" in item) { void attachFile(item); return; }
        selected.instance.scope.assertCurrent();
        onAttach({ kind: "external_text", id: JSON.stringify([selected.instance.installation.owner, selected.instance.hostId, selected.instance.installation.id, selected.contribution.id, item.id]), title: item.title, subtitle: item.subtitle, text: item.text,
          externalResource: { provider: `${selected.instance.installation.id}/${selected.contribution.id}`, providerLabel: selected.contribution.title, resourceType: item.resourceType, id: item.id, identifier: item.identifier, title: item.title, url: item.url } });
        close();
      }}><Text style={styles.title}>{item.identifier} · {item.title}</Text>{item.subtitle ? <Text style={styles.hint}>{item.subtitle}</Text> : null}</Pressable>)}
    </View>
  </AdaptiveModalSheet>;
  return { menuItems, picker };
}

export function ExternalTextAttachmentPill({ attachment, index, disabled, onRemove }: { attachment: ExternalTextComposerAttachment; index: number; disabled: boolean; onRemove: (index: number) => void }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return <>
    <AttachmentPill testID="composer-external-text-attachment-pill" disabled={disabled} onOpen={() => setOpen(true)} onRemove={() => onRemove(index)} openAccessibilityLabel={attachment.title} removeAccessibilityLabel={t("plugins.attachments.remove")}>
      <AttachmentLabel title={attachment.externalResource.identifier} subtitle={attachment.title} />
    </AttachmentPill>
    <ExternalTextAttachmentPreview title={attachment.title} text={attachment.text} externalResource={attachment.externalResource} visible={open} onClose={() => setOpen(false)} />
  </>;
}

interface ExternalTextSnapshotProps {
  title: string;
  text: string;
  externalResource: ExternalTextComposerAttachment["externalResource"];
}

function ExternalTextAttachmentPreview({ title, text, externalResource, visible, onClose }: ExternalTextSnapshotProps & { visible: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return <AdaptiveModalSheet visible={visible} onClose={onClose} testID="plugin-attachment-preview" header={{ title, subtitle: externalResource.providerLabel }} footer={<Button variant="outline" onPress={() => openExternalUrl(externalResource.url)}>{t("plugins.attachments.openSource")}</Button>}>
    <Text selectable style={styles.text}>{text}</Text>
  </AdaptiveModalSheet>;
}

export function ExternalTextAttachmentFrame({ title, text, externalResource, children }: ExternalTextSnapshotProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <AttachmentFrame onPress={() => setOpen(true)} accessibilityLabel={title}>{children}</AttachmentFrame>
    <ExternalTextAttachmentPreview title={title} text={text} externalResource={externalResource} visible={open} onClose={() => setOpen(false)} />
  </>;
}

const styles = StyleSheet.create((theme) => ({
  row: { paddingVertical: theme.spacing[3], gap: theme.spacing[1], borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
