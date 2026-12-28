import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  Pin,
  Trash2,
} from "lucide-react-native";
import {
  TEAM_NOTE_MAX_BYTES,
  teamTextBytes,
  type TeamActivity,
  type TeamMessage,
  type TeamNote,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import type { Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";
import { TeamActivityFeed } from "./team-activity-feed";
import { TeamByteBudget, TeamMessageComposer } from "./team-message-composer";
import type { TeamMemberPresentation } from "./team-worker-views";
import type { TeamActivityState } from "./use-team-activity";

interface TeamChannelPanelProps {
  leadId: string;
  leadName: string;
  leadIntent?: string | null;
  liveWorkers?: ReadonlyMap<string, TeamMemberPresentation>;
  activity: TeamActivityState;
  workers: readonly TeamWorkerView[];
  online: boolean;
  canCollaborate: boolean;
  draftPrefill?: string | null;
  onDraftPrefillConsumed?: () => void;
  onSendMessage?: (input: {
    to: TeamMessage["to"];
    text: string;
    urgent?: boolean;
  }) => Promise<TeamActivity>;
  onSetNote?: (input: { key: string; value: string }) => Promise<TeamActivity>;
  onDeleteNote?: (key: string) => Promise<TeamActivity>;
}

interface NoteDraftState {
  mode: "create" | "edit";
  key: string;
  value: string;
  resetKey: number;
}

const ThemedPin = withUnistyles(Pin);
const ThemedActivity = withUnistyles(Activity);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const accentIconProps = (theme: Theme) => ({ color: theme.colors.accent });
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
  const bytes = useMemo(() => teamTextBytes(draft.value), [draft.value]);
  const overBudget = bytes > TEAM_NOTE_MAX_BYTES;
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
      <TeamByteBudget bytes={bytes} limit={TEAM_NOTE_MAX_BYTES} />
      {error ? (
        <Text style={styles.errorText} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <View style={styles.editorActions}>
        <Button
          size="xs"
          onPress={onSave}
          disabled={saving || overBudget || !draft.key.trim() || !draft.value.trim()}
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

function NotesToggle({
  notesOpen,
  notesChanged,
  toggleNotes,
  notes,
}: {
  notesOpen: boolean;
  notesChanged: boolean;
  toggleNotes: () => void;
  notes: readonly TeamNote[];
}) {
  const { t } = useTranslation();
  const disclosureState = useMemo(() => ({ expanded: notesOpen }), [notesOpen]);
  const notesLabel = t(notesChanged ? "teamTrack.notesChanged" : "teamTrack.notes");
  const noteIconProps = notesChanged ? accentIconProps : mutedIconProps;
  const Chevron = notesOpen ? ThemedChevronDown : ThemedChevronRight;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={disclosureState}
      accessibilityLabel={notesLabel}
      onPress={toggleNotes}
      style={styles.pin}
      testID="team-notes-toggle"
    >
      <ThemedPin size={13} uniProps={noteIconProps} />
      <Text style={[styles.muted, notesChanged && styles.updated]} numberOfLines={1}>
        {t("teamTrack.notes")} · {notes.length}
      </Text>
      <Chevron size={14} uniProps={mutedIconProps} />
    </Pressable>
  );
}

export function TeamChannelPanel({
  leadId,
  leadName,
  leadIntent,
  liveWorkers,
  activity,
  workers,
  online,
  canCollaborate,
  draftPrefill,
  onDraftPrefillConsumed,
  onSendMessage,
  onSetNote,
  onDeleteNote,
}: TeamChannelPanelProps) {
  const { t } = useTranslation();
  const { data, error: loadError, retry, onActivity, notesChanged, markNotesRead } = activity;
  const [notesOpen, setNotesOpen] = useState(false);
  const toggleNotes = useCallback(() => setNotesOpen((open) => !open), []);
  const notesScroll = useRef<ScrollView>(null);
  const [noteEditor, setNoteEditor] = useState<NoteDraftState | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);

  const noteResetCounter = useRef(0);

  useEffect(() => {
    if (notesOpen) markNotesRead();
  }, [markNotesRead, notesOpen]);

  const handleOpenAddNote = useCallback(() => {
    setNotesOpen(true);
    notesScroll.current?.scrollTo({ y: 0, animated: false });
    setNoteError(null);
    setNoteEditor({ mode: "create", key: "", value: "", resetKey: ++noteResetCounter.current });
  }, []);
  const handleEditNote = useCallback((note: TeamNote) => {
    notesScroll.current?.scrollTo({ y: 0, animated: false });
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
    if (!noteEditor || !canCollaborate || !onSetNote || savingNote) return;
    const key = noteEditor.key.trim();
    const value = noteEditor.value;
    if (!key || !value.trim()) return;
    setSavingNote(true);
    setNoteError(null);
    void (async () => {
      try {
        const next = await onSetNote({ key, value });
        onActivity(next);
        setNoteEditor(null);
      } catch (failure) {
        setNoteError(toErrorMessage(failure));
      } finally {
        setSavingNote(false);
      }
    })();
  }, [canCollaborate, noteEditor, onActivity, onSetNote, savingNote]);

  const handleDeleteNote = useCallback(
    (key: string) => {
      if (!canCollaborate || !onDeleteNote || deletingKey !== null) return;
      setDeletingKey(key);
      setNoteError(null);
      void (async () => {
        try {
          const next = await onDeleteNote(key);
          onActivity(next);
          setNoteEditor((current) => (current?.key === key ? null : current));
        } catch (failure) {
          setNoteError(toErrorMessage(failure));
        } finally {
          setDeletingKey(null);
        }
      })();
    },
    [canCollaborate, deletingKey, onActivity, onDeleteNote],
  );

  const notes = data?.notes ?? [];
  const noteControlsDisabled = savingNote || deletingKey !== null;

  return (
    <View style={styles.root} testID="team-channel-panel">
      <View style={styles.sectionHeader}>
        <ThemedActivity size={15} uniProps={online ? accentIconProps : mutedIconProps} />
        <Text style={styles.sectionTitle} numberOfLines={1}>
          {t("teamTrack.feed")}
        </Text>
        <NotesToggle
          notesOpen={notesOpen}
          notesChanged={notesChanged}
          toggleNotes={toggleNotes}
          notes={notes}
        />
        {canCollaborate ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={Plus}
            accessibilityLabel={t("teamTrack.channel.addNote")}
            disabled={noteControlsDisabled || Boolean(noteEditor)}
            onPress={handleOpenAddNote}
            testID="team-note-add-button"
          />
        ) : null}
      </View>
      {loadError ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText} accessibilityRole="alert">
            {loadError}
          </Text>
          <Button size="xs" variant="ghost" disabled={!online} onPress={retry}>
            {t("common.actions.retry")}
          </Button>
        </View>
      ) : null}

      {notesOpen ? (
        <ScrollView ref={notesScroll} style={styles.drawer} keyboardShouldPersistTaps="handled">
          <View style={styles.section} testID="team-channel-notes-section">
            <Text style={styles.sectionHint}>{t("teamTrack.channel.notesHint")}</Text>

            {noteEditor && canCollaborate ? (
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

            {noteError && !noteEditor ? (
              <Text style={styles.errorText} accessibilityRole="alert">
                {noteError}
              </Text>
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
        </ScrollView>
      ) : null}
      <TeamActivityFeed
        leadId={leadId}
        leadName={leadName}
        leadIntent={leadIntent}
        workers={workers}
        liveWorkers={liveWorkers}
        activity={activity}
      />
      {canCollaborate && onSendMessage ? (
        <TeamMessageComposer
          workers={workers}
          leadName={leadName}
          draftPrefill={draftPrefill}
          onDraftPrefillConsumed={onDraftPrefillConsumed}
          onSendMessage={onSendMessage}
          onActivity={onActivity}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
  },
  drawer: {
    maxHeight: "58%",
    flexGrow: 0,
    backgroundColor: theme.colors.surface0,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  section: {
    padding: theme.spacing[2],
    gap: theme.spacing[2],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  pin: {
    flexShrink: 1,
    paddingVertical: theme.spacing[1.5],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  updated: {
    color: theme.colors.accent,
    fontWeight: theme.fontWeight.semibold,
  },
  sectionTitle: {
    flex: 1,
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
  editorActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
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
