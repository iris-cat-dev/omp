import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  readPluginAttachmentFile,
  resolvePluginAttachmentItem,
  searchPluginAttachments,
} from "@omp-desktop/plugin/host";
import {
  PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
  type PluginAttachmentItem,
  type PluginFileAttachmentItem,
  type PluginResolvedAttachmentBundle,
  type PluginResolvedImageAsset,
} from "@omp-desktop/plugin";
import type {
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import type { ExternalTextComposerAttachment, UserComposerAttachment } from "@/attachments/types";
import { MAX_FILE_ATTACHMENT_SIZE_BYTES } from "@/attachments/file-types";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { deleteAttachments, persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMenuItem } from "@/composer/input/input";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { AttachmentFrame, AttachmentLabel, AttachmentPill } from "@/components/attachment-pill";
import { Button } from "@/components/ui/button";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { useReplicaQuery } from "@/data/query";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  canCommitResolvedBundle,
  formatAttachmentByteSize,
  getDefaultSelectedResolvedImageIds,
  getNormalizedBundleQuotedText,
  resolveActiveModelSupportsImages,
  ResolvedImageValidationError,
  stageResolvedAttachmentBundle,
} from "./attachment-bundle";
import { usePluginContributions } from "./hooks";
import { resolvePluginIcon } from "./icons";

type PreviewModel =
  | { modelId: string; models: readonly AgentModelDefinition[] }
  | { modelId: string | null; provider: string | null };

const imageErrorKeys = {
  empty: "plugins.attachments.errors.imageEmpty",
  too_large: "plugins.attachments.errors.imageTooLarge",
  unsupported_format: "plugins.attachments.errors.imageInvalidFormat",
} as const;

interface ResolvedPreviewState {
  item: PluginAttachmentItem | PluginFileAttachmentItem;
  status: "loading" | "ready" | "error";
  bundle: PluginResolvedAttachmentBundle | null;
  error: string | null;
  selectedImageIds: Set<string>;
}

export function usePluginAttachmentPicker({
  hostId,
  draftId,
  disabled,
  model,
  onAttach,
  onAttachBatch,
  onAttachFile,
}: {
  hostId: string;
  draftId?: string;
  disabled: boolean;
  model?: PreviewModel;
  onAttach: (attachment: ExternalTextComposerAttachment) => void;
  onAttachBatch?: (attachments: UserComposerAttachment[]) => void;
  onAttachFile?: (
    file: { fileName: string; mimeType: string; bytes: Uint8Array },
    signal: AbortSignal,
  ) => Promise<void>;
}) {
  const contributions = usePluginContributions("attachment");
  const sources = useMemo(
    () =>
      contributions.filter(({ instance, contribution }) => {
        const isLocalDesktop = instance.installation.owner === "desktop";
        if (!isLocalDesktop && instance.hostId !== hostId) return false;
        if (contribution.resolveAttachment) {
          return isLocalDesktop && Boolean(onAttachBatch);
        }
        if (contribution.readFile) {
          return isLocalDesktop && Boolean(onAttachFile);
        }
        return true;
      }),
    [contributions, hostId, onAttachBatch, onAttachFile],
  );
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Array<PluginAttachmentItem | PluginFileAttachmentItem>>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("ready");
  const [error, setError] = useState<string | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [preview, setPreview] = useState<ResolvedPreviewState | null>(null);
  const pending = useRef<AbortController | null>(null);
  const sessionTokenRef = useRef(0);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const selected = sources.find((entry) => entry.key === selectedKey);
  const selectedInstance = selected?.instance;
  const selectedContribution = selected?.contribution;
  const previousSelectedInstanceRef = useRef(selectedInstance);
  const close = useCallback(() => {
    sessionTokenRef.current += 1;
    pending.current?.abort();
    pending.current = null;
    setReadingFile(false);
    setCommitting(false);
    setError(null);
    setPreview(null);
    setSelectedKey(null);
  }, []);
  const backToSearch = useCallback(() => {
    sessionTokenRef.current += 1;
    pending.current?.abort();
    pending.current = null;
    setReadingFile(false);
    setCommitting(false);
    setError(null);
    setQuery("");
    setPreview(null);
  }, []);
  useLayoutEffect(() => {
    close();
    return () => {
      sessionTokenRef.current += 1;
      pending.current?.abort();
    };
  }, [hostId, draftId, close]);
  useLayoutEffect(() => {
    if (previousSelectedInstanceRef.current === selectedInstance) return;
    previousSelectedInstanceRef.current = selectedInstance;
    sessionTokenRef.current += 1;
    pending.current?.abort();
    pending.current = null;
    setReadingFile(false);
    setCommitting(false);
    setError(null);
    setPreview(null);
  }, [selectedInstance]);
  useLayoutEffect(() => {
    if (disabled && pending.current) close();
  }, [disabled, close]);
  useEffect(() => {
    if (!selectedKey) return;
    let cancelled = false;
    setItems([]);
    setError(null);
    if (!selectedInstance || !selectedContribution) {
      setStatus("unavailable");
      return;
    }
    setStatus("loading");
    const instance = selectedInstance;
    const contribution = selectedContribution;
    const allowFileItems =
      instance.installation.owner === "desktop" &&
      Boolean(contribution.readFile || contribution.resolveAttachment);
    async function search() {
      try {
        const result = await searchPluginAttachments(contribution, instance.invoke, query);
        if (cancelled || instance.scope.signal.aborted) return;
        setItems(allowFileItems ? result.items : result.items.filter((item) => !("kind" in item)));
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
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedKey, selectedInstance, selectedContribution, query]);

  const attachFile = useCallback(
    async (item: PluginFileAttachmentItem) => {
      if (
        !selected ||
        selected.instance.installation.owner !== "desktop" ||
        !onAttachFile ||
        disabled ||
        pending.current
      ) {
        return;
      }
      const token = sessionTokenRef.current;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, selected.instance.scope.signal]);
      pending.current = controller;
      setReadingFile(true);
      setError(null);
      try {
        const bytes = await readPluginAttachmentFile(
          selected.contribution,
          selected.instance.invoke,
          item,
          signal,
          MAX_FILE_ATTACHMENT_SIZE_BYTES,
        );
        signal.throwIfAborted();
        if (sessionTokenRef.current !== token) return;
        await onAttachFile({ fileName: item.fileName, mimeType: item.mimeType, bytes }, signal);
        if (!signal.aborted && sessionTokenRef.current === token) close();
      } catch (failure) {
        if (!signal.aborted && sessionTokenRef.current === token) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (pending.current === controller) {
          pending.current = null;
          setReadingFile(false);
        }
      }
    },
    [selected, onAttachFile, disabled, close],
  );

  const resolveItem = useCallback(
    async (item: PluginAttachmentItem | PluginFileAttachmentItem) => {
      if (
        !selected ||
        selected.instance.installation.owner !== "desktop" ||
        !selected.contribution.resolveAttachment ||
        disabled
      ) {
        return;
      }
      pending.current?.abort();
      sessionTokenRef.current += 1;
      const token = sessionTokenRef.current;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, selected.instance.scope.signal]);
      pending.current = controller;
      setError(null);
      setCommitting(false);
      setPreview({
        item,
        status: "loading",
        bundle: null,
        error: null,
        selectedImageIds: new Set(),
      });
      try {
        const bundle = await resolvePluginAttachmentItem(
          selected.contribution,
          selected.instance.invoke,
          item.id,
          signal,
        );
        if (signal.aborted || sessionTokenRef.current !== token) return;
        setPreview({
          item,
          status: "ready",
          bundle,
          error: null,
          selectedImageIds: getDefaultSelectedResolvedImageIds(bundle),
        });
      } catch (failure) {
        if (signal.aborted || sessionTokenRef.current !== token) return;
        setPreview({
          item,
          status: "error",
          bundle: null,
          error: failure instanceof Error ? failure.message : String(failure),
          selectedImageIds: new Set(),
        });
      } finally {
        if (pending.current === controller) {
          pending.current = null;
        }
      }
    },
    [selected, disabled],
  );

  const retryResolve = useCallback(() => {
    if (preview) void resolveItem(preview.item);
  }, [preview, resolveItem]);

  const toggleImageSelection = useCallback((imageId: string) => {
    setPreview((current) => {
      if (!current || current.status !== "ready" || !current.bundle) return current;
      const next = new Set(current.selectedImageIds);
      if (next.has(imageId)) next.delete(imageId);
      else next.add(imageId);
      return { ...current, selectedImageIds: next };
    });
  }, []);

  const selectAllImages = useCallback(() => {
    setPreview((current) => {
      if (!current || current.status !== "ready" || !current.bundle) return current;
      return {
        ...current,
        selectedImageIds: new Set(current.bundle.images.map((image) => image.id)),
      };
    });
  }, []);

  const deselectAllImages = useCallback(() => {
    setPreview((current) => {
      if (!current || current.status !== "ready" || !current.bundle) return current;
      return { ...current, selectedImageIds: new Set() };
    });
  }, []);

  const commitBundle = useCallback(async () => {
    if (
      !selected ||
      selected.instance.installation.owner !== "desktop" ||
      !onAttachBatch ||
      disabled ||
      pending.current ||
      committing ||
      !preview ||
      preview.status !== "ready" ||
      !preview.bundle
    ) {
      return;
    }
    if (!canCommitResolvedBundle(preview.bundle, preview.selectedImageIds)) {
      return;
    }
    const token = sessionTokenRef.current;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, selected.instance.scope.signal]);
    pending.current = controller;
    setCommitting(true);
    setError(null);
    try {
      await stageResolvedAttachmentBundle({
        bundle: preview.bundle,
        selectedImageIds: preview.selectedImageIds,
        readImageBytes: (asset, abortSignal) =>
          readPluginAttachmentFile(
            selected.contribution,
            selected.instance.invoke,
            asset,
            abortSignal,
            PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
          ),
        persistImageBytes: persistAttachmentFromBytes,
        deletePersistedImages: deleteAttachments,
        retainImageForGc: retainAttachmentForGarbageCollection,
        signal,
        canCommit: () =>
          !signal.aborted &&
          sessionTokenRef.current === token &&
          !disabledRef.current &&
          !selected.instance.scope.signal.aborted,
        commitToDraft: onAttachBatch,
      });
      if (!signal.aborted && sessionTokenRef.current === token) {
        close();
      }
    } catch (failure) {
      if (!signal.aborted && sessionTokenRef.current === token) {
        if (failure instanceof ResolvedImageValidationError) {
          setError(t(imageErrorKeys[failure.code], { fileName: failure.fileName }));
        } else {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setCommitting(false);
      }
    }
  }, [selected, onAttachBatch, disabled, committing, preview, close, t]);

  const menuItems = useMemo<AttachmentMenuItem[]>(
    () =>
      sources.map(({ key, instance, contribution }) => {
        const Icon = resolvePluginIcon(contribution.icon);
        return {
          id: key,
          label: contribution.title,
          icon: <Icon size={16} color={theme.colors.foregroundMuted} />,
          disabled,
          onSelect() {
            instance.scope.assertCurrent();
            setQuery("");
            setPreview(null);
            setError(null);
            setSelectedKey(key);
          },
        };
      }),
    [sources, disabled, theme.colors.foregroundMuted],
  );

  const sheetHeader = useMemo<SheetHeader>(() => {
    const previewBundle = preview?.bundle;
    return preview
      ? {
          title: previewBundle?.title ?? preview.item.title,
          subtitle: previewBundle?.subtitle ? (
            <Text style={styles.hint}>{previewBundle.subtitle}</Text>
          ) : undefined,
          back: {
            onPress: backToSearch,
            label: t("plugins.attachments.back"),
            accessibilityLabel: t("plugins.attachments.back"),
          },
        }
      : {
          title: selectedContribution?.pickerTitle ?? t("plugins.unavailable"),
          search: selectedContribution
            ? {
                onChange: setQuery,
                resetKey: selectedKey ?? undefined,
                placeholder: selectedContribution.searchPlaceholder,
                autoFocus: true,
                testID: "plugin-attachment-search",
              }
            : undefined,
        };
  }, [preview, backToSearch, selectedContribution, selectedKey, t]);

  const rawFile = preview?.bundle?.rawFile;
  const attachRawFile = useCallback(() => {
    if (rawFile) void attachFile(rawFile);
  }, [attachFile, rawFile]);

  const sheetFooter = useMemo(() => {
    if (!preview) return;
    const { bundle, selectedImageIds } = preview;
    const local = selected?.instance.installation.owner === "desktop";
    const canAddToDraft = Boolean(
      local && onAttachBatch && bundle && canCommitResolvedBundle(bundle, selectedImageIds),
    );
    return (
      <ResolvedAttachmentPreviewFooter
        hasBundle={Boolean(bundle)}
        canAttachRawFile={Boolean(
          local && rawFile && selected?.contribution.readFile && onAttachFile,
        )}
        canAddToDraft={canAddToDraft}
        disabled={disabled}
        readingFile={readingFile}
        committing={committing}
        onBack={backToSearch}
        onAttachRawFile={attachRawFile}
        onCommit={commitBundle}
      />
    );
  }, [
    preview,
    selected,
    rawFile,
    attachRawFile,
    onAttachBatch,
    onAttachFile,
    disabled,
    readingFile,
    committing,
    backToSearch,
    commitBundle,
  ]);

  const picker = (
    <AdaptiveModalSheet
      visible={selectedKey !== null}
      onClose={close}
      testID="plugin-attachment-picker"
      header={sheetHeader}
      footer={sheetFooter}
    >
      {preview ? (
        <ResolvedAttachmentPreviewBody
          preview={preview}
          selected={Boolean(selected)}
          error={error}
          disabled={disabled}
          busy={committing || readingFile}
          hostId={hostId}
          model={model}
          onRetry={retryResolve}
          onBack={backToSearch}
          onToggleImage={toggleImageSelection}
          onSelectAll={selectAllImages}
          onDeselectAll={deselectAllImages}
        />
      ) : (
        <View style={styles.searchResults}>
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          {status === "unavailable" ? (
            <Text style={styles.hint}>{t("plugins.unavailable")}</Text>
          ) : null}
          {status === "loading" || readingFile ? (
            <Text style={styles.hint}>{t("plugins.attachments.searching")}</Text>
          ) : null}
          {status === "ready" && !error && !items.length ? (
            <Text style={styles.hint}>{t("plugins.attachments.empty")}</Text>
          ) : null}
          {selected &&
            items.map((item) => (
              <Pressable
                key={item.id}
                disabled={disabled || readingFile || committing}
                accessibilityRole="button"
                testID={`plugin-attachment-result-${item.id}`}
                style={styles.row}
                onPress={() => {
                  if (
                    selected.instance.installation.owner === "desktop" &&
                    selected.contribution.resolveAttachment
                  ) {
                    void resolveItem(item);
                    return;
                  }
                  if ("kind" in item) {
                    void attachFile(item);
                    return;
                  }
                  selected.instance.scope.assertCurrent();
                  onAttach({
                    kind: "external_text",
                    id: JSON.stringify([
                      selected.instance.installation.owner,
                      selected.instance.hostId,
                      selected.instance.installation.id,
                      selected.contribution.id,
                      item.id,
                    ]),
                    title: item.title,
                    subtitle: item.subtitle,
                    text: item.text,
                    externalResource: {
                      provider: `${selected.instance.installation.id}/${selected.contribution.id}`,
                      providerLabel: selected.contribution.title,
                      resourceType: item.resourceType,
                      id: item.id,
                      identifier: item.identifier,
                      title: item.title,
                      url: item.url,
                    },
                  });
                  close();
                }}
              >
                <Text style={styles.title}>
                  {item.identifier} · {item.title}
                </Text>
                {item.subtitle ? <Text style={styles.hint}>{item.subtitle}</Text> : null}
              </Pressable>
            ))}
        </View>
      )}
    </AdaptiveModalSheet>
  );
  return { menuItems, picker };
}

function ResolvedImageOptionRow({
  image,
  selected,
  disabled,
  onToggle,
}: {
  image: PluginResolvedImageAsset;
  selected: boolean;
  disabled: boolean;
  onToggle: (imageId: string) => void;
}) {
  const dimensionLabel = image.width && image.height ? `${image.width}×${image.height}` : null;
  const metaParts = [
    image.label && image.label !== image.fileName ? image.fileName : null,
    dimensionLabel,
    formatAttachmentByteSize(image.size),
  ].filter((part): part is string => Boolean(part));
  const handlePress = useCallback(() => {
    onToggle(image.id);
  }, [image.id, onToggle]);
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);

  return (
    <Pressable
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityState={accessibilityState}
      testID={`plugin-attachment-preview-image-${image.id}`}
      style={[styles.imageRow, selected ? styles.imageRowSelected : null]}
      onPress={handlePress}
    >
      <View style={[styles.checkbox, selected ? styles.checkboxChecked : null]}>
        {selected ? <Text style={styles.checkboxMark}>✓</Text> : null}
      </View>
      <View style={styles.imageMeta}>
        <Text style={styles.title} numberOfLines={1}>
          {image.label ?? image.fileName}
        </Text>
        <Text style={styles.hint} numberOfLines={1}>
          {metaParts.join(" · ")}
        </Text>
      </View>
    </Pressable>
  );
}

function ResolvedAttachmentPreviewFooter({
  hasBundle,
  canAttachRawFile,
  canAddToDraft,
  disabled,
  readingFile,
  committing,
  onBack,
  onAttachRawFile,
  onCommit,
}: {
  hasBundle: boolean;
  canAttachRawFile: boolean;
  canAddToDraft: boolean;
  disabled: boolean;
  readingFile: boolean;
  committing: boolean;
  onBack: () => void;
  onAttachRawFile: () => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.footerRow}>
      <View style={styles.footerGroup}>
        <Button variant="ghost" size="sm" testID="plugin-attachment-preview-back" onPress={onBack}>
          {t("plugins.attachments.back")}
        </Button>
        {canAttachRawFile ? (
          <Button
            variant="outline"
            size="sm"
            testID="plugin-attachment-preview-attach-raw"
            disabled={disabled || readingFile || committing}
            loading={readingFile}
            onPress={onAttachRawFile}
          >
            {t("plugins.attachments.attachRawFile")}
          </Button>
        ) : null}
      </View>
      {hasBundle ? (
        <Button
          variant="default"
          size="sm"
          testID="plugin-attachment-preview-confirm"
          disabled={disabled || readingFile || committing || !canAddToDraft}
          loading={committing}
          onPress={onCommit}
        >
          {committing
            ? t("plugins.attachments.addingToDraft")
            : t("plugins.attachments.addToDraft")}
        </Button>
      ) : null}
    </View>
  );
}

function LiveModelImageWarning({
  hostId,
  provider,
  modelId,
}: {
  hostId: string;
  provider: string;
  modelId: string;
}) {
  const { data: supportsImages } = useReplicaQuery({
    queryKey: providersSnapshotQueryKey(hostId),
    pushEvent: "providers_snapshot_update",
    enabled: false,
    select: (snapshot: { entries?: ProviderSnapshotEntry[] }) =>
      resolveActiveModelSupportsImages({
        modelId,
        models: snapshot.entries?.find((entry) => entry.provider === provider)?.models,
      }),
  });
  return supportsImages === false ? <ModelImageWarning /> : null;
}

function ModelImageWarning() {
  const { t } = useTranslation();
  return (
    <View style={[styles.warningBanner, styles.warningBannerWarn]}>
      <Text style={styles.warningText}>{t("plugins.attachments.modelMayNotSupportImages")}</Text>
    </View>
  );
}

function PreviewImageWarning({ hostId, model }: { hostId: string; model: PreviewModel }) {
  if (!model.modelId) return null;
  if ("models" in model) {
    return resolveActiveModelSupportsImages(model) === false ? <ModelImageWarning /> : null;
  }
  if (!model.provider) return null;
  return (
    <LiveModelImageWarning hostId={hostId} provider={model.provider} modelId={model.modelId} />
  );
}

function ResolvedAttachmentPreviewBody({
  preview,
  selected,
  error,
  disabled,
  busy,
  hostId,
  model,
  onRetry,
  onBack,
  onToggleImage,
  onSelectAll,
  onDeselectAll,
}: {
  preview: ResolvedPreviewState;
  selected: boolean;
  error: string | null;
  disabled: boolean;
  busy: boolean;
  hostId: string;
  model?: PreviewModel;
  onRetry: () => void;
  onBack: () => void;
  onToggleImage: (imageId: string) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
}) {
  const { t } = useTranslation();

  if (!selected) {
    return (
      <View style={styles.previewContainer} testID="plugin-attachment-resolved-preview">
        <Text style={styles.hint}>{t("plugins.unavailable")}</Text>
      </View>
    );
  }

  if (preview.status === "loading") {
    return (
      <View style={styles.previewContainer} testID="plugin-attachment-resolved-preview">
        <Text style={styles.hint} testID="plugin-attachment-preview-loading">
          {t("plugins.attachments.resolving")}
        </Text>
      </View>
    );
  }

  if (preview.status === "error") {
    return (
      <View style={styles.previewContainer} testID="plugin-attachment-resolved-preview">
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            {preview.error}
          </Text>
          <View style={styles.inlineActions}>
            <Button
              variant="secondary"
              size="sm"
              testID="plugin-attachment-preview-retry"
              disabled={disabled}
              onPress={onRetry}
            >
              {t("plugins.attachments.retry")}
            </Button>
            <Button variant="ghost" size="sm" onPress={onBack}>
              {t("plugins.attachments.back")}
            </Button>
          </View>
        </View>
      </View>
    );
  }

  const bundle = preview.bundle;
  if (!bundle) {
    return null;
  }
  const quotedText = getNormalizedBundleQuotedText(bundle);
  const selectedCount = preview.selectedImageIds.size;
  const selectedTotalBytes = bundle.images.reduce(
    (sum, image) => (preview.selectedImageIds.has(image.id) ? sum + image.size : sum),
    0,
  );
  const warnings = bundle.warnings ?? [];
  const warningOccurrences = new Map<string, number>();

  return (
    <View style={styles.previewContainer} testID="plugin-attachment-resolved-preview">
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      {warnings.length > 0 ? (
        <View style={styles.warningList} testID="plugin-attachment-preview-warnings">
          {warnings.map((warning) => {
            const key = `${warning.level}:${warning.message}`;
            const count = (warningOccurrences.get(key) ?? 0) + 1;
            warningOccurrences.set(key, count);
            return (
              <View
                key={`${key}#${count}`}
                style={[
                  styles.warningBanner,
                  warning.level === "warning" ? styles.warningBannerWarn : styles.warningBannerInfo,
                ]}
              >
                <Text style={styles.warningText}>{warning.message}</Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {bundle.images.length > 0 && model ? (
        <PreviewImageWarning hostId={hostId} model={model} />
      ) : null}

      {quotedText.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {bundle.quotedText?.label ?? t("plugins.attachments.quotedTextTitle")}
          </Text>
          <ScrollView
            style={styles.quoteScroll}
            nestedScrollEnabled
            testID="plugin-attachment-preview-quote"
          >
            <Text selectable style={styles.text}>
              {quotedText}
            </Text>
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionHeaderMeta}>
            <Text style={styles.sectionTitle}>{t("plugins.attachments.imagesSectionTitle")}</Text>
            {bundle.images.length > 0 ? (
              <Text style={styles.hint} testID="plugin-attachment-preview-image-summary">
                {t("plugins.attachments.imagesSummary", {
                  selected: selectedCount,
                  total: bundle.images.length,
                  size: formatAttachmentByteSize(selectedTotalBytes),
                })}
              </Text>
            ) : null}
          </View>
          {bundle.images.length > 0 ? (
            <View style={styles.inlineActions}>
              <Button
                variant="ghost"
                size="xs"
                testID="plugin-attachment-preview-select-all"
                disabled={disabled || busy || selectedCount === bundle.images.length}
                onPress={onSelectAll}
              >
                {t("plugins.attachments.selectAll")}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                testID="plugin-attachment-preview-deselect-all"
                disabled={disabled || busy || selectedCount === 0}
                onPress={onDeselectAll}
              >
                {t("plugins.attachments.deselectAll")}
              </Button>
            </View>
          ) : null}
        </View>

        {bundle.images.length === 0 ? (
          <Text style={styles.hint}>{t("plugins.attachments.noImages")}</Text>
        ) : (
          <View style={styles.imageList}>
            {bundle.images.map((image) => (
              <ResolvedImageOptionRow
                key={image.id}
                image={image}
                selected={preview.selectedImageIds.has(image.id)}
                disabled={disabled || busy}
                onToggle={onToggleImage}
              />
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

export function ExternalTextAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
}: {
  attachment: ExternalTextComposerAttachment;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <>
      <AttachmentPill
        testID="composer-external-text-attachment-pill"
        disabled={disabled}
        onOpen={() => setOpen(true)}
        onRemove={() => onRemove(index)}
        openAccessibilityLabel={attachment.title}
        removeAccessibilityLabel={t("plugins.attachments.remove")}
      >
        <AttachmentLabel
          title={attachment.externalResource.identifier}
          subtitle={attachment.title}
        />
      </AttachmentPill>
      <ExternalTextAttachmentPreview
        title={attachment.title}
        text={attachment.text}
        externalResource={attachment.externalResource}
        visible={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

interface ExternalTextSnapshotProps {
  title: string;
  text: string;
  externalResource: ExternalTextComposerAttachment["externalResource"];
}

function ExternalTextAttachmentPreview({
  title,
  text,
  externalResource,
  visible,
  onClose,
}: ExternalTextSnapshotProps & { visible: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onClose}
      testID="plugin-attachment-preview"
      header={{ title, subtitle: externalResource.providerLabel }}
      footer={
        <Button variant="outline" onPress={() => openExternalUrl(externalResource.url)}>
          {t("plugins.attachments.openSource")}
        </Button>
      }
    >
      <Text selectable style={styles.text}>
        {text}
      </Text>
    </AdaptiveModalSheet>
  );
}

export function ExternalTextAttachmentFrame({
  title,
  text,
  externalResource,
  children,
}: ExternalTextSnapshotProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <AttachmentFrame onPress={() => setOpen(true)} accessibilityLabel={title}>
        {children}
      </AttachmentFrame>
      <ExternalTextAttachmentPreview
        title={title}
        text={text}
        externalResource={externalResource}
        visible={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  searchResults: { gap: 8 },
  row: {
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  previewContainer: { gap: theme.spacing[3] },
  errorBox: { gap: theme.spacing[2] },
  warningList: { gap: theme.spacing[2] },
  warningBanner: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
  },
  warningBannerInfo: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.border,
  },
  warningBannerWarn: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.statusWarning,
  },
  warningText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  section: { gap: theme.spacing[2] },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  sectionHeaderMeta: {
    gap: theme.spacing[0.5],
    flexShrink: 1,
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  quoteScroll: {
    maxHeight: 160,
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  imageList: { gap: theme.spacing[2] },
  imageRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  imageRowSelected: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
  },
  checkboxChecked: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  checkboxMark: {
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  imageMeta: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[0.5],
  },
  inlineActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  footerRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  footerGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
}));
