import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, Send, StickyNote, Trash2 } from "lucide-react-native";
import {
  TEAM_USER_SENDER_ID,
  type TeamActivity,
  type TeamMessage,
  type TeamNote,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { setCssColorAlpha } from "@/appearance/color";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import type { Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";

export interface TeamChannelPanelProps {
  leadId: string;
  leadName?: string | null;
  cycleNumber: number | null;
  revision: number;
  workers: readonly TeamWorkerView[];
  online: boolean;
  canCollaborate: boolean;
  draftPrefill?: string | null;
  onDraftPrefillConsumed?: () => void;
  onReadActivity: (cycle: number, after?: number) => Promise<TeamActivity>;
  onSendMessage: (input: {
    to: TeamMessage["to"];
    text: string;
    urgent?: boolean;
  }) => Promise<TeamActivity>;
  onSetNote: (input: { key: string; value: string }) => Promise<TeamActivity>;
  onDeleteNote: (key: string) => Promise<TeamActivity>;
}

interface NoteDraftState {
  mode: "create" | "edit";
  key: string;
  value: string;
  resetKey: number;
}

const ThemedStickyNote = withUnistyles(StickyNote);
const TeamMessageInput = withUnistyles(EditingTextInput, (theme) => ({
  // Light theme's muted text falls below 4.5:1 on the composer's surface1.
  placeholderTextColor:
    theme.colorScheme === "light"
      ? setCssColorAlpha(theme.colors.foreground, 0.65)
      : theme.colors.foregroundMuted,
}));
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function NoteCardItem({
  note,
  canCollaborate,
  disabled,
  deleting,
  onEdit,
  onDelete,
}: {
  note: TeamNote;
  canCollaborate: boolean;
  disabled: boolean;
  deleting: boolean;
  onEdit: (note: TeamNote) => void;
  onDelete: (key: string) => void;
}) {
  const { t } = useTranslation();
  const handleEdit = useCallback(() => onEdit(note), [note, onEdit]);
  const handleDelete = useCallback(() => onDelete(note.key), [note.key, onDelete]);

  return (
    <View style={styles.noteCard} testID={`team-note-${note.key}`}>
      <View style={styles.noteCardHeader}>
        <Text style={styles.noteKey} selectable>
          {note.key}
        </Text>
        {canCollaborate ? (
          <View style={styles.noteActions}>
            <Button
              size="xs"
              variant="ghost"
              leftIcon={Pencil}
              accessibilityLabel={t("teamTrack.channel.editNote")}
              disabled={disabled}
              onPress={handleEdit}
              testID={`team-note-edit-${note.key}`}
            />
            <Button
              size="xs"
              variant="ghost"
              leftIcon={Trash2}
              accessibilityLabel={t("teamTrack.channel.deleteNote")}
              disabled={disabled}
              loading={deleting}
              onPress={handleDelete}
              testID={`team-note-delete-${note.key}`}
            />
          </View>
        ) : null}
      </View>
      <Text style={styles.noteValue} selectable>
        {note.value}
      </Text>
    </View>
  );
}

function NoteEditorCard({
  draft,
  saving,
  error,
  onChangeKey,
  onChangeValue,
  onSave,
  onCancel,
}: {
  draft: NoteDraftState;
  saving: boolean;
  error: string | null;
  onChangeKey: (text: string) => void;
  onChangeValue: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.noteEditorCard} testID="team-note-editor">
      <EditingTextInput
        key={`note-key-${draft.resetKey}`}
        initialValue={draft.key}
        onChangeText={onChangeKey}
        editable={draft.mode === "create" && !saving}
        placeholder={t("teamTrack.channel.noteKeyPlaceholder")}
        style={[styles.input, draft.mode === "edit" ? styles.inputDisabled : null]}
        maxLength={80}
        testID="team-note-key-input"
      />
      <EditingTextInput
        key={`note-val-${draft.resetKey}`}
        initialValue={draft.value}
        onChangeText={onChangeValue}
        editable={!saving}
        multiline
        placeholder={t("teamTrack.channel.noteValuePlaceholder")}
        style={[styles.input, styles.multilineInput]}
        testID="team-note-value-input"
      />
      {error ? (
        <Text style={styles.errorText} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <View style={styles.editorActions}>
        <Button
          size="xs"
          onPress={onSave}
          disabled={saving || !draft.key.trim() || !draft.value.trim()}
          loading={saving}
          testID="team-note-save-button"
        >
          {t("teamTrack.channel.saveNote")}
        </Button>
        <Button size="xs" variant="ghost" disabled={saving} onPress={onCancel}>
          {t("teamTrack.channel.cancelEdit")}
        </Button>
      </View>
    </View>
  );
}

function MessageCardItem({
  message,
  leadId,
  senderLabel,
  recipientLabel,
}: {
  message: TeamMessage;
  leadId: string;
  senderLabel: string;
  recipientLabel: string;
}) {
  const { t } = useTranslation();
  const isUser = message.senderId === TEAM_USER_SENDER_ID;
  const isLead = message.senderId === leadId;
  let badgeStyle = styles.workerBadge;
  if (isUser) badgeStyle = styles.userBadge;
  else if (isLead) badgeStyle = styles.leadBadge;

  return (
    <View
      style={[styles.messageCard, isUser ? styles.userMessageCard : null]}
      testID={`team-message-${message.seq}`}
    >
      <View style={styles.messageHeader}>
        <View style={styles.messageRoute}>
          <View style={[styles.senderBadge, badgeStyle]}>
            <Text style={[styles.senderBadgeText, isUser ? styles.userBadgeText : null]}>
              {senderLabel}
            </Text>
          </View>
          <Text style={styles.arrow}>→</Text>
          <Text style={styles.recipientText} numberOfLines={1}>
            {recipientLabel}
          </Text>
        </View>
        {message.urgent ? (
          <View style={styles.urgentBadge}>
            <Text style={styles.urgentText}>{t("teamTrack.urgent")}</Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.messageText} selectable>
        {message.text}
      </Text>
    </View>
  );
}

function RecipientChip({
  id,
  label,
  selected,
  onSelect,
}: {
  id: TeamMessage["to"];
  label: string;
  selected: boolean;
  onSelect: (target: TeamMessage["to"]) => void;
}) {
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const handlePress = useCallback(() => onSelect(id), [id, onSelect]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={handlePress}
      style={[styles.chip, selected ? styles.chipSelected : null]}
      testID={`team-channel-target-${id}`}
    >
      <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function TeamChannelPanel({
  leadId,
  leadName,
  cycleNumber,
  revision,
  workers,
  online,
  canCollaborate,
  draftPrefill,
  onDraftPrefillConsumed,
  onReadActivity,
  onSendMessage,
  onSetNote,
  onDeleteNote,
}: TeamChannelPanelProps) {
  const { t } = useTranslation();
  const [activity, setActivity] = useState<TeamActivity | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [recipient, setRecipient] = useState<TeamMessage["to"]>("lead");
  const [urgent, setUrgent] = useState(true);
  const [messageText, setMessageText] = useState("");
  const [sendingMessage, setSendingMessage] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const messageInputRef = useRef<EditingTextInputHandle>(null);

  const [noteEditor, setNoteEditor] = useState<NoteDraftState | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const noteResetCounter = useRef(0);

  useEffect(() => {
    if (!draftPrefill) return;
    setRecipient("lead");
    setUrgent(true);
    setMessageText((current) => {
      const next = current.trim().length > 0 ? `${current.trimEnd()} ${draftPrefill}` : draftPrefill;
      messageInputRef.current?.replaceText(next);
      return next;
    });
    onDraftPrefillConsumed?.();
  }, [draftPrefill, onDraftPrefillConsumed]);

  useEffect(() => {
    if (cycleNumber === null) {
      setActivity(null);
      setLoadError(null);
      return undefined;
    }
    if (!online) return undefined;
    const seq = ++requestSeq.current;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const next = await onReadActivity(cycleNumber);
        if (!cancelled && requestSeq.current === seq) setActivity(next);
      } catch (failure) {
        if (!cancelled && requestSeq.current === seq) setLoadError(toErrorMessage(failure));
      } finally {
        if (!cancelled && requestSeq.current === seq) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cycleNumber, onReadActivity, online, reloadNonce, revision]);

  const activeWorkers = useMemo(
    () => workers.filter((worker) => worker.phase !== "canceled"),
    [workers],
  );

  useEffect(() => {
    if (
      recipient !== "lead" &&
      recipient !== "all" &&
      !activeWorkers.some((worker) => worker.id === recipient)
    ) {
      setRecipient("lead");
      setUrgent(true);
    }
  }, [activeWorkers, recipient]);

  const memberName = useCallback(
    (id: string) => {
      if (id === TEAM_USER_SENDER_ID) return t("teamTrack.you");
      if (id === leadId || id === "lead") return leadName?.trim() || t("teamTrack.lead");
      if (id === "all") return t("teamTrack.all");
      return workers.find((worker) => worker.id === id)?.name ?? id;
    },
    [leadId, leadName, t, workers],
  );

  const handleRetry = useCallback(() => setReloadNonce((n) => n + 1), []);
  const handleSelectRecipient = useCallback((target: TeamMessage["to"]) => {
    setRecipient(target);
    if (target === "lead") setUrgent(true);
    else if (target !== "all") setUrgent(false);
  }, []);

  const handleLoadMore = useCallback(() => {
    if (cycleNumber === null || !activity?.hasMore || activity.nextCursor === null || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setLoadError(null);
    const cursor = activity.nextCursor;
    void (async () => {
      try {
        const page = await onReadActivity(cycleNumber, cursor);
        setActivity((current) => {
          if (!current || current.cycle !== page.cycle) return page;
          const seen = new Set(current.messages.map((item) => item.seq));
          return {
            ...page,
            messages: [...current.messages, ...page.messages.filter((item) => !seen.has(item.seq))],
          };
        });
      } catch (failure) {
        setLoadError(toErrorMessage(failure));
      } finally {
        setLoadingMore(false);
      }
    })();
  }, [activity, cycleNumber, loadingMore, onReadActivity]);

  const canWakeLead = recipient === "lead" || recipient === "all";

  const handleSendMessage = useCallback(() => {
    const trimmed = messageText.trim();
    if (!trimmed || !canCollaborate || sendingMessage) return;
    setSendingMessage(true);
    setComposerError(null);
    void (async () => {
      try {
        const next = await onSendMessage({
          to: recipient,
          text: trimmed,
          urgent: canWakeLead ? urgent : false,
        });
        setActivity(next);
        setMessageText("");
        messageInputRef.current?.replaceText("");
      } catch (failure) {
        setComposerError(toErrorMessage(failure));
      } finally {
        setSendingMessage(false);
      }
    })();
  }, [canCollaborate, canWakeLead, messageText, onSendMessage, recipient, sendingMessage, urgent]);

  const handleOpenAddNote = useCallback(() => {
    setNoteError(null);
    setNoteEditor({ mode: "create", key: "", value: "", resetKey: ++noteResetCounter.current });
  }, []);
  const handleEditNote = useCallback((note: TeamNote) => {
    setNoteError(null);
    setNoteEditor({
      mode: "edit",
      key: note.key,
      value: note.value,
      resetKey: ++noteResetCounter.current,
    });
  }, []);
  const handleChangeNoteKey = useCallback((key: string) => {
    setNoteEditor((prev) => (prev ? { ...prev, key } : null));
  }, []);
  const handleChangeNoteValue = useCallback((value: string) => {
    setNoteEditor((prev) => (prev ? { ...prev, value } : null));
  }, []);
  const handleCancelNote = useCallback(() => {
    setNoteEditor(null);
    setNoteError(null);
  }, []);

  const handleSaveNote = useCallback(() => {
    if (!noteEditor || !canCollaborate || savingNote) return;
    const key = noteEditor.key.trim();
    const value = noteEditor.value.trim();
    if (!key || !value) return;
    setSavingNote(true);
    setNoteError(null);
    void (async () => {
      try {
        const next = await onSetNote({ key, value });
        setActivity(next);
        setNoteEditor(null);
      } catch (failure) {
        setNoteError(toErrorMessage(failure));
      } finally {
        setSavingNote(false);
      }
    })();
  }, [canCollaborate, noteEditor, onSetNote, savingNote]);

  const handleDeleteNote = useCallback(
    (key: string) => {
      if (!canCollaborate || deletingKey !== null) return;
      setDeletingKey(key);
      setNoteError(null);
      void (async () => {
        try {
          const next = await onDeleteNote(key);
          setActivity(next);
          setNoteEditor((current) => (current?.key === key ? null : current));
        } catch (failure) {
          setNoteError(toErrorMessage(failure));
        } finally {
          setDeletingKey(null);
        }
      })();
    },
    [canCollaborate, deletingKey, onDeleteNote],
  );

  const recipientOptions = useMemo<Array<{ id: TeamMessage["to"]; label: string }>>(
    () => [
      { id: "lead", label: t("teamTrack.channel.toLead") },
      { id: "all", label: t("teamTrack.channel.toAll") },
      ...activeWorkers.map((worker) => ({ id: worker.id, label: worker.name })),
    ],
    [activeWorkers, t],
  );

  if (cycleNumber === null) {
    return (
      <View style={styles.emptyContainer} testID="team-channel-empty">
        <Text style={styles.muted}>{t("teamTrack.channel.readOnlyHint")}</Text>
      </View>
    );
  }

  const messages = activity?.messages ?? [];
  const notes: readonly TeamNote[] = activity?.notes ?? [];
  const noteControlsDisabled = savingNote || deletingKey !== null;

  return (
    <View style={styles.root} testID="team-channel-panel">
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {loadError ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText} accessibilityRole="alert">
              {loadError}
            </Text>
            <Button size="xs" variant="ghost" disabled={!online} onPress={handleRetry}>
              {t("common.actions.retry")}
            </Button>
          </View>
        ) : null}

        <View style={styles.section} testID="team-channel-notes-section">
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitleRow}>
              <ThemedStickyNote size={14} uniProps={mutedIconProps} />
              <Text style={styles.sectionTitle}>
                {t("teamTrack.notes")} ({notes.length})
              </Text>
            </View>
            {canCollaborate && noteEditor?.mode !== "create" ? (
              <Button
                size="xs"
                variant="secondary"
                leftIcon={Plus}
                onPress={handleOpenAddNote}
                testID="team-note-add-button"
              >
                {t("teamTrack.channel.addNote")}
              </Button>
            ) : null}
          </View>
          <Text style={styles.sectionHint}>{t("teamTrack.channel.notesHint")}</Text>

          {noteEditor ? (
            <NoteEditorCard
              draft={noteEditor}
              saving={savingNote}
              error={noteError}
              onChangeKey={handleChangeNoteKey}
              onChangeValue={handleChangeNoteValue}
              onSave={handleSaveNote}
              onCancel={handleCancelNote}
            />
          ) : null}

          {notes.length === 0 && !noteEditor ? (
            <Text style={styles.muted}>{t("teamTrack.noNotes")}</Text>
          ) : (
            <View style={styles.cardList}>
              {notes.map((note) => (
                <NoteCardItem
                  key={note.key}
                  note={note}
                  canCollaborate={canCollaborate}
                  disabled={noteControlsDisabled}
                  deleting={deletingKey === note.key}
                  onEdit={handleEditNote}
                  onDelete={handleDeleteNote}
                />
              ))}
            </View>
          )}
        </View>

        <View
          style={[styles.section, styles.sectionDivider]}
          testID="team-channel-messages-section"
        >
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              {t("teamTrack.messages")} ({messages.length})
            </Text>
            {loading && !activity ? (
              <Text style={styles.muted}>{t("teamTrack.loading")}</Text>
            ) : null}
          </View>

          {messages.length === 0 ? (
            <Text style={styles.muted}>{t("teamTrack.noMessages")}</Text>
          ) : (
            <View style={styles.cardList}>
              {messages.map((message) => (
                <MessageCardItem
                  key={message.seq}
                  message={message}
                  leadId={leadId}
                  senderLabel={memberName(message.senderId)}
                  recipientLabel={memberName(message.to)}
                />
              ))}
              {activity?.hasMore ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!online || loadingMore}
                  loading={loadingMore}
                  onPress={handleLoadMore}
                >
                  {t("teamTrack.loadMore")}
                </Button>
              ) : null}
            </View>
          )}
        </View>
      </ScrollView>

      {canCollaborate ? (
        <View style={styles.composer} testID="team-channel-composer">
          <View style={styles.recipientRow}>
            <Text style={styles.recipientLabel}>{t("teamTrack.channel.toLabel")}</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.recipientChips}
            >
              {recipientOptions.map((option) => (
                <RecipientChip
                  key={option.id}
                  id={option.id}
                  label={option.label}
                  selected={recipient === option.id}
                  onSelect={handleSelectRecipient}
                />
              ))}
            </ScrollView>
          </View>

          {canWakeLead ? (
            <View style={styles.wakeRow}>
              <Text style={styles.wakeLabel}>{t("teamTrack.channel.urgentWake")}</Text>
              <Switch
                accessibilityLabel={t("teamTrack.channel.urgentWake")}
                value={urgent}
                onValueChange={setUrgent}
                disabled={sendingMessage}
                testID="team-channel-urgent-switch"
              />
            </View>
          ) : null}

          <View style={styles.composerInputRow}>
            <TeamMessageInput
              ref={messageInputRef}
              initialValue=""
              onChangeText={setMessageText}
              editable={!sendingMessage}
              multiline
              placeholder={t("teamTrack.channel.messagePlaceholder")}
              style={[styles.input, styles.composerInput]}
              testID="team-channel-message-input"
            />
            <Button
              size="sm"
              leftIcon={Send}
              disabled={!messageText.trim() || sendingMessage}
              loading={sendingMessage}
              onPress={handleSendMessage}
              testID="team-channel-send-button"
            >
              {sendingMessage ? t("teamTrack.channel.sending") : t("teamTrack.channel.send")}
            </Button>
          </View>
          {composerError ? (
            <Text style={styles.errorText} accessibilityRole="alert">
              {composerError}
            </Text>
          ) : null}
        </View>
      ) : (
        <View style={styles.readOnlyBar}>
          <Text style={styles.muted}>{t("teamTrack.channel.readOnlyHint")}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
  },
  emptyContainer: {
    flex: 1,
    padding: theme.spacing[4],
    justifyContent: "center",
    alignItems: "center",
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[4],
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionDivider: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[3],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  sectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  sectionHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  cardList: {
    gap: theme.spacing[2],
  },
  noteEditorCard: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface0,
  },
  noteCard: {
    gap: theme.spacing[1],
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  noteCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  noteKey: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  noteActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  noteValue: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  messageCard: {
    gap: theme.spacing[1],
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  userMessageCard: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
  },
  messageHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  messageRoute: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  senderBadge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
  },
  userBadge: {
    backgroundColor: theme.colors.accent,
  },
  leadBadge: {
    backgroundColor: theme.colors.surface2,
  },
  workerBadge: {
    backgroundColor: theme.colors.surface2,
  },
  senderBadgeText: {
    color: theme.colors.foreground,
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
  },
  userBadgeText: {
    color: theme.colors.accentForeground,
  },
  arrow: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  recipientText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  urgentBadge: {
    paddingHorizontal: theme.spacing[1],
    paddingVertical: 1,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusWarning,
  },
  urgentText: {
    color: theme.colors.statusWarning,
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
  },
  messageText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  composer: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  recipientRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  recipientLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  recipientChips: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  chip: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    maxWidth: 140,
  },
  chipSelected: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  chipText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  chipTextSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  wakeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  wakeLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  composerInputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: theme.spacing[2],
  },
  input: {
    minHeight: 34,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  inputDisabled: {
    opacity: 0.65,
  },
  multilineInput: {
    minHeight: 72,
    textAlignVertical: "top",
  },
  composerInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 40,
    maxHeight: 110,
    textAlignVertical: "top",
  },
  editorActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  readOnlyBar: {
    padding: theme.spacing[3],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.destructive,
  },
  errorText: {
    flexShrink: 1,
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
