import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { withUnistyles } from "react-native-unistyles";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { AgentStreamEventPayload } from "@omp-desktop/protocol/messages";
import type { EditingTextInputHandle } from "@/components/ui/text-input";

interface PredictionOptions {
  client: DaemonClient | null;
  agentId: string | undefined;
  model: string | null | undefined;
  enabled: boolean;
  blocked: boolean;
  readOnly: boolean;
  textInputRef: RefObject<EditingTextInputHandle | null>;
}

export interface PredictionGhost {
  textarea: HTMLTextAreaElement;
  text: string;
  prefix: string;
}

function invalidatesPrediction(event: AgentStreamEventPayload): boolean {
  switch (event.type) {
    case "thread_started":
    case "turn_started":
    case "turn_failed":
    case "turn_canceled":
      return true;
    case "timeline":
      return (
        event.item.type === "compaction" ||
        (event.item.type === "system_notice" &&
          (event.item.notice === "model_changed" || event.item.notice === "thinking_changed"))
      );
    default:
      return false;
  }
}

function prefixAtEnd(textarea: HTMLTextAreaElement, suggestion: string): string | null {
  const prefix = textarea.value;
  return prefix.length < suggestion.length &&
    suggestion.startsWith(prefix) &&
    textarea.selectionStart === prefix.length &&
    textarea.selectionEnd === prefix.length
    ? prefix
    : null;
}

export function useComposerPrediction({
  client,
  agentId,
  enabled,
  blocked,
  readOnly,
  model,
  textInputRef,
}: PredictionOptions) {
  const [ghost, setGhost] = useState<PredictionGhost | null>(null);
  const composing = useRef(false);
  const candidate = useRef<string | null>(null);
  const generation = useRef(0);
  const blockedRef = useRef(blocked);
  const lastCompleted = useRef<{ client: DaemonClient; agentId: string; turnId: string } | null>(
    null,
  );
  const invalidate = useCallback(() => {
    generation.current++;
    candidate.current = null;
    setGhost(null);
  }, []);

  useLayoutEffect(() => {
    blockedRef.current = blocked;
    if (blocked) invalidate();
  }, [blocked, invalidate]);

  // Watch composition independently of opt-in: enabling the setting cannot make
  // an already-active IME session look like an empty editor.
  useLayoutEffect(() => {
    if (!agentId || readOnly) return;
    const textarea = textInputRef.current?.getNativeRef();
    if (!(textarea instanceof HTMLTextAreaElement)) return;
    const start = () => {
      composing.current = true;
      invalidate();
    };
    const end = () => {
      composing.current = false;
    };
    textarea.addEventListener("compositionstart", start);
    textarea.addEventListener("compositionend", end);
    return () => {
      composing.current = false;
      textarea.removeEventListener("compositionstart", start);
      textarea.removeEventListener("compositionend", end);
    };
  }, [agentId, invalidate, readOnly, textInputRef]);

  useLayoutEffect(() => {
    if (!enabled || !client || !agentId || readOnly) return;
    const textarea = textInputRef.current?.getNativeRef();
    if (!(textarea instanceof HTMLTextAreaElement)) return;

    const canRequest = () =>
      client.isConnected &&
      !textarea.ownerDocument.hidden &&
      !blockedRef.current &&
      !composing.current &&
      textarea.value === "";
    const updateGhost = () => {
      const text = candidate.current;
      if (text === null) return;
      const prefix = prefixAtEnd(textarea, text);
      setGhost((previous) => {
        if (prefix === null) return null;
        if (previous?.text === text && previous.prefix === prefix) return previous;
        return { textarea, text, prefix };
      });
    };
    const edit = () => {
      const text = candidate.current;
      if (text === null || text === textarea.value || !text.startsWith(textarea.value)) {
        invalidate();
      } else {
        updateGhost();
      }
    };
    const requestPrediction = async (turnId: string) => {
      const requested = generation.current;
      // A prediction is optional; transport errors must not affect the composer.
      const text = await client.predictAgentNextMessage(agentId, turnId).catch(() => null);
      if (!text || requested !== generation.current || !canRequest()) return;
      candidate.current = text;
      updateGhost();
    };
    const unsubscribeStream = client.on("agent_stream", (message) => {
      if (message.type !== "agent_stream" || message.payload.agentId !== agentId) return;
      const { event } = message.payload;
      if (event.provider !== "omp") return;
      if (invalidatesPrediction(event)) {
        invalidate();
        return;
      }
      if (event.type !== "turn_completed" || !event.composerPrediction || !event.turnId) return;
      const { turnId } = event;
      const previous = lastCompleted.current;
      if (
        previous?.client === client &&
        previous.agentId === agentId &&
        previous.turnId === turnId
      ) {
        return;
      }
      lastCompleted.current = { client, agentId, turnId };
      invalidate();
      if (!canRequest()) return;
      void requestPrediction(turnId);
    });
    const unsubscribeConnection = client.subscribeConnectionStatus(invalidate);
    const unsubscribeRewind = client.on("agent.rewind.response", (message) => {
      if (
        message.type === "agent.rewind.response" &&
        message.payload.agentId === agentId &&
        message.payload.ok
      ) {
        invalidate();
      }
    });
    textarea.addEventListener("input", edit);
    textarea.addEventListener("selectionchange", updateGhost);
    textarea.ownerDocument.addEventListener("visibilitychange", invalidate);
    return () => {
      invalidate();
      unsubscribeRewind();
      unsubscribeConnection();
      unsubscribeStream();
      textarea.removeEventListener("input", edit);
      textarea.removeEventListener("selectionchange", updateGhost);
      textarea.ownerDocument.removeEventListener("visibilitychange", invalidate);
    };
  }, [agentId, client, enabled, invalidate, model, readOnly, textInputRef]);

  function getAcceptableText(): string | null {
    if (!enabled || blocked || composing.current || !ghost || candidate.current !== ghost.text) {
      return null;
    }
    if (prefixAtEnd(ghost.textarea, ghost.text) === null) return null;
    return ghost.text;
  }

  return { ghost: enabled && !blocked ? ghost : null, getAcceptableText, invalidate };
}

const ghostStyle: CSSProperties = {
  position: "absolute",
  inset: "0 auto auto 0",
  padding: 0,
  boxSizing: "border-box",
  whiteSpace: "pre-wrap",
  overflowWrap: "break-word",
  overflow: "hidden",
  pointerEvents: "none",
  userSelect: "none",
};
const hiddenPrefixStyle: CSSProperties = { visibility: "hidden" };

function PredictionGhostOverlay({ ghost, color }: { ghost: PredictionGhost; color?: string }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const { textarea, text, prefix } = ghost;
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const copyLayout = () => {
      const styles = getComputedStyle(textarea);
      Object.assign(overlay.style, {
        color,
        width: `${textarea.clientWidth}px`,
        height: `${textarea.clientHeight}px`,
        fontFamily: styles.fontFamily,
        fontSize: styles.fontSize,
        fontWeight: styles.fontWeight,
        fontStyle: styles.fontStyle,
        lineHeight: styles.lineHeight,
        letterSpacing: styles.letterSpacing,
        wordSpacing: styles.wordSpacing,
        textAlign: styles.textAlign,
        direction: styles.direction,
        tabSize: styles.tabSize,
        padding: styles.padding,
      });
    };
    const syncScroll = () => {
      overlay.scrollTop = textarea.scrollTop;
      overlay.scrollLeft = textarea.scrollLeft;
    };
    copyLayout();
    syncScroll();
    const observer = new ResizeObserver(copyLayout);
    observer.observe(textarea);
    textarea.addEventListener("scroll", syncScroll);
    return () => {
      observer.disconnect();
      textarea.removeEventListener("scroll", syncScroll);
    };
  }, [textarea, color]);

  return (
    <div ref={overlayRef} data-testid="composer-prediction" aria-hidden="true" style={ghostStyle}>
      <span style={hiddenPrefixStyle}>{prefix}</span>
      <span>{text.slice(prefix.length)}</span>
    </div>
  );
}

export const ComposerPredictionGhost = withUnistyles(PredictionGhostOverlay, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
