import {
  TEAM_MESSAGE_MAX_BYTES,
  teamTextBytes,
  type TeamActivity,
  type TeamMessage,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { Send } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { setCssColorAlpha } from "@/appearance/color";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { isWeb } from "@/constants/platform";
import { toErrorMessage } from "@/utils/error-messages";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import { teamWorkerDisplayName } from "./worker-name";

interface TeamMessageComposerProps {
  workers: readonly TeamWorkerView[];
  leadName?: string | null;
  draftPrefill?: string | null;
  onDraftPrefillConsumed?: () => void;
  onSendMessage: (input: {
    to: TeamMessage["to"];
    text: string;
    urgent?: boolean;
  }) => Promise<TeamActivity>;
  onActivity: (page: TeamActivity) => void;
}

interface Recipient {
  id: TeamMessage["to"];
  label: string;
  aliases: string[];
}

type WebKeyPressEvent = NativeSyntheticEvent<
  TextInputKeyPressEventData & { shiftKey?: boolean; isComposing?: boolean; keyCode?: number }
>;

const MessageInput = withUnistyles(EditingTextInput, (theme) => ({
  // Muted text on surface1 needs extra contrast in the light theme.
  placeholderTextColor:
    theme.colorScheme === "light"
      ? setCssColorAlpha(theme.colors.foreground, 0.65)
      : theme.colors.foregroundMuted,
}));

function resolveDraft(draft: string, literal: boolean, selected: string, options: Recipient[]) {
  const start = draft.trimStart();
  if (literal || !start.startsWith("@")) {
    const target = options.find((option) => option.id === selected);
    return { target, text: draft, suggestions: null, invalid: !target };
  }

  const query = start.slice(1).toLowerCase();
  // Don't commit a shorter name while the user is still typing a longer one with spaces.
  const partial = options.filter((option) => option.aliases.some((name) => name.startsWith(query)));
  if (partial.length) {
    return { target: undefined, text: "", suggestions: partial, invalid: false };
  }

  let longest = "";
  for (const option of options) {
    for (const name of option.aliases) {
      if (
        name.length > longest.length &&
        query.startsWith(name) &&
        /\s/.test(query[name.length] ?? "")
      ) {
        longest = name;
      }
    }
  }
  if (!longest) {
    return { target: undefined, text: draft, suggestions: options, invalid: true };
  }
  const matches = options.filter((option) => option.aliases.includes(longest));
  const text = start.slice(1 + longest.length).trimStart();
  const target = matches.length === 1 ? matches[0] : undefined;
  return { target, text, suggestions: target && text ? null : matches, invalid: !target };
}

function RecipientOption({
  option,
  selected,
  onSelect,
}: {
  option: Recipient;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const state = useMemo(() => ({ selected }), [selected]);
  const handlePress = useCallback(() => onSelect(option.id), [onSelect, option.id]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={state}
      onPress={handlePress}
      style={[styles.option, selected && styles.selected]}
      testID={`team-channel-target-${option.id}`}
    >
      <Text style={styles.label} numberOfLines={1}>
        {option.label}
      </Text>
    </Pressable>
  );
}

export function TeamByteBudget({ bytes, limit }: { bytes: number; limit: number }) {
  const { t } = useTranslation();
  if (bytes === 0) return null;
  const overBudget = bytes > limit;
  return (
    <Text
      style={overBudget ? styles.error : styles.budget}
      accessibilityRole={overBudget ? "alert" : undefined}
    >
      {t(overBudget ? "teamTrack.channel.overByteBudget" : "teamTrack.channel.byteBudget", {
        bytes,
        limit,
      })}
    </Text>
  );
}

export function TeamMessageComposer({
  workers,
  leadName,
  draftPrefill,
  onDraftPrefillConsumed,
  onSendMessage,
  onActivity,
}: TeamMessageComposerProps) {
  const { t } = useTranslation();
  const input = useRef<EditingTextInputHandle>(null);
  const appliedPrefill = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [literal, setLiteral] = useState(false);
  const [selected, setSelected] = useState("lead");
  const [wake, setWake] = useState<{ id: string; value: boolean } | null>(null);
  const [pickerOpen, setPickerOpen] = useState<boolean | null>(null);

  const options = useMemo(() => {
    const lead = t("teamTrack.channel.toLead");
    const all = t("teamTrack.channel.toAll");
    const recipients: Recipient[] = [
      { id: "lead", label: lead, aliases: [lead, t("teamTrack.lead"), "lead", leadName ?? ""] },
      { id: "all", label: all, aliases: [all, t("teamTrack.all"), "all", "everyone"] },
    ];
    for (const worker of workers) {
      if (worker.phase === "canceled") continue;
      const label = teamWorkerDisplayName(worker).trim() || worker.id;
      recipients.push({ id: worker.id, label, aliases: [label, worker.name] });
    }
    for (const recipient of recipients) {
      recipient.aliases = recipient.aliases
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean);
    }
    for (const worker of recipients.slice(2)) {
      const name = worker.label.toLowerCase();
      if (recipients.some((other) => other !== worker && other.aliases.includes(name))) {
        worker.label = `${worker.label} · ${worker.id.slice(0, 8)}`;
      }
    }
    return recipients;
  }, [leadName, t, workers]);

  const { target, text, suggestions, invalid } = resolveDraft(draft, literal, selected, options);
  const expanded = pickerOpen ?? (suggestions !== null || invalid);
  const pickerState = useMemo(() => ({ expanded }), [expanded]);
  const to = target?.id;
  const urgent = wake && wake.id === to ? wake.value : to === "lead";
  const message = text.trim();
  const bytes = useMemo(() => teamTextBytes(message), [message]);
  const overBudget = bytes > TEAM_MESSAGE_MAX_BYTES;

  const replaceDraft = useCallback((next: string, isLiteral: boolean) => {
    setDraft(next);
    setLiteral(isLiteral);
    setPickerOpen(null);
    setError(null);
    input.current?.replaceText(next, { start: next.length, end: next.length });
  }, []);

  useEffect(() => {
    if (!draftPrefill) {
      appliedPrefill.current = null;
      return;
    }
    if (sending || appliedPrefill.current === draftPrefill) return;
    appliedPrefill.current = draftPrefill;
    const current = input.current?.getText().trimEnd();
    setSelected("lead");
    setWake(null);
    // Feedback mentions the worker as context for the lead, not as a routing directive.
    replaceDraft(current ? `${current} ${draftPrefill}` : draftPrefill, true);
    input.current?.focus();
    onDraftPrefillConsumed?.();
  }, [draftPrefill, onDraftPrefillConsumed, replaceDraft, sending]);

  const handleChange = useCallback((next: string) => {
    setDraft(next);
    if (!next.trim()) setLiteral(false);
    setPickerOpen(null);
    setError(null);
  }, []);
  const togglePicker = useCallback(() => setPickerOpen(!expanded), [expanded]);
  const selectTarget = useCallback(
    (id: string) => {
      setSelected(id);
      setWake(null);
      replaceDraft(text, text.trimStart().startsWith("@"));
      input.current?.focus();
    },
    [replaceDraft, text],
  );
  const toggleWake = useCallback(
    (value: boolean) => {
      if (to === "lead" || to === "all") setWake({ id: to, value });
    },
    [to],
  );

  const send = useCallback(() => {
    if (!to || !message || overBudget || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    setPickerOpen(false);
    void (async () => {
      try {
        const page = await onSendMessage({ to, text: message, urgent });
        setSelected(to);
        replaceDraft("", false);
        onActivity(page);
      } catch (failure) {
        setError(toErrorMessage(failure));
      } finally {
        inFlight.current = false;
        setSending(false);
      }
    })();
  }, [message, onActivity, onSendMessage, overBudget, replaceDraft, to, urgent]);

  const handleKeyPress = useCallback(
    (event: WebKeyPressEvent) => {
      if (!isWeb || isImeComposingKeyboardEvent(event.nativeEvent)) return;
      if (event.nativeEvent.key === "Escape" && expanded) {
        event.preventDefault();
        event.stopPropagation();
        setPickerOpen(false);
      } else if (event.nativeEvent.key === "Enter" && !event.nativeEvent.shiftKey) {
        event.preventDefault();
        send();
      }
    },
    [expanded, send],
  );

  return (
    <View style={styles.composer} testID="team-channel-composer">
      {expanded ? (
        <ScrollView
          style={styles.picker}
          contentContainerStyle={styles.options}
          keyboardShouldPersistTaps="handled"
        >
          {(pickerOpen ? options : (suggestions ?? options)).map((option) => (
            <RecipientOption
              key={option.id}
              option={option}
              selected={option.id === to}
              onSelect={selectTarget}
            />
          ))}
          {to === "lead" || to === "all" ? (
            <View style={styles.wakeRow}>
              <Text style={styles.label}>{t("teamTrack.channel.urgentWake")}</Text>
              <Switch
                accessibilityLabel={t("teamTrack.channel.urgentWake")}
                value={urgent}
                onValueChange={toggleWake}
                testID="team-channel-urgent-switch"
              />
            </View>
          ) : null}
        </ScrollView>
      ) : null}
      {invalid || error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error ?? t("teamTrack.channel.chooseRecipient")}
        </Text>
      ) : null}
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={pickerState}
          accessibilityLabel={`${t("teamTrack.channel.toLabel")}: ${target?.label ?? "@"}`}
          disabled={sending}
          onPress={togglePicker}
          style={styles.target}
          testID="team-channel-target-picker"
        >
          <Text style={styles.targetText} numberOfLines={1}>
            @{target?.label}
          </Text>
        </Pressable>
        <MessageInput
          ref={input}
          multiline
          numberOfLines={1}
          editable={!sending}
          accessibilityLabel={t("teamTrack.channel.sendTitle")}
          placeholder={t("teamTrack.channel.messagePlaceholder")}
          onChangeText={handleChange}
          onKeyPress={handleKeyPress}
          style={styles.input}
          testID="team-channel-message-input"
        />
        <Button
          size="sm"
          variant="default"
          leftIcon={Send}
          accessibilityLabel={
            sending ? t("teamTrack.channel.sending") : t("teamTrack.channel.send")
          }
          disabled={!to || !message || overBudget}
          loading={sending}
          onPress={send}
          testID="team-channel-send-button"
        />
      </View>
      <TeamByteBudget bytes={bytes} limit={TEAM_MESSAGE_MAX_BYTES} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  composer: {
    gap: theme.spacing[2],
    padding: theme.spacing[2],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  picker: {
    position: "absolute",
    bottom: "100%",
    left: theme.spacing[2],
    right: theme.spacing[2],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface0,
    ...theme.shadow.sm,
    maxHeight: 140,
  },
  options: {
    padding: theme.spacing[2],
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  option: {
    maxWidth: "100%",
    justifyContent: "center",
    minHeight: 32,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  selected: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  label: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  wakeRow: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    padding: theme.spacing[1],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    padding: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  target: {
    maxWidth: "32%",
    minHeight: 34,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  targetText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    maxHeight: 96,
    paddingHorizontal: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  budget: {
    alignSelf: "flex-end",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));
