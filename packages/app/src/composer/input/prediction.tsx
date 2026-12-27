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
import { getComposerPredictionCache, type ComposerPredictionCache } from "./prediction-cache";
import type { EditingTextInputHandle } from "@/components/ui/text-input";

interface PredictionOptions {
  client: DaemonClient | null;
  agentId: string | undefined;
  model: string | null | undefined;
  enabled: boolean;
  active: boolean;
  blocked: boolean;
  readOnly: boolean;
  textInputRef: RefObject<EditingTextInputHandle | null>;
}

export interface PredictionGhost {
  textarea: HTMLTextAreaElement;
  text: string;
  prefix: string;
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
  active,
  blocked,
  readOnly,
  model,
  textInputRef,
}: PredictionOptions) {
  const [ghost, setGhost] = useState<PredictionGhost | null>(null);
  const cacheRef = useRef<ComposerPredictionCache | null>(null);
  const composing = useRef(false);
  const blockedRef = useRef(blocked);
  const invalidate = useCallback(() => {
    if (agentId) cacheRef.current?.invalidate(agentId);
    setGhost(null);
  }, [agentId]);

  useLayoutEffect(() => {
    blockedRef.current = blocked;
    if (blocked) invalidate();
  }, [blocked, invalidate]);

  useLayoutEffect(() => {
    if (!enabled && agentId) cacheRef.current?.clear();
  }, [agentId, enabled]);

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
    setGhost(null);
    if (!enabled || !client || !agentId || readOnly) return;
    const textarea = textInputRef.current?.getNativeRef();
    if (!(textarea instanceof HTMLTextAreaElement)) return;
    const cache = getComposerPredictionCache(client);
    cacheRef.current = cache;

    const canShow = () =>
      active &&
      client.isConnected &&
      !textarea.ownerDocument.hidden &&
      !blockedRef.current &&
      !composing.current;
    const updateGhost = () => {
      const text = cache.text(agentId);
      const prefix = text !== null && canShow() ? prefixAtEnd(textarea, text) : null;
      setGhost((previous) => {
        if (text === null || prefix === null) return null;
        if (
          previous?.textarea === textarea &&
          previous.text === text &&
          previous.prefix === prefix
        ) {
          return previous;
        }
        return { textarea, text, prefix };
      });
    };
    const restore = () => {
      if (!canShow()) {
        setGhost(null);
        return;
      }
      const text = cache.text(agentId);
      if (textarea.value === "" || text?.startsWith(textarea.value)) {
        void cache.request(agentId, textarea.value === "");
      } else {
        invalidate();
      }
    };
    const unsubscribe = cache.subscribe(agentId, model, (change) => {
      if (change === "restore") {
        restore();
      } else if (change === "completion") {
        if (!active || textarea.ownerDocument.hidden) return;
        if (canShow() && textarea.value === "") void cache.request(agentId);
        else invalidate();
      } else {
        updateGhost();
      }
    });
    const edit = () => {
      const text = cache.text(agentId);
      if (text === null || text === textarea.value || !text.startsWith(textarea.value)) {
        invalidate();
      } else {
        updateGhost();
      }
    };
    textarea.addEventListener("input", edit);
    textarea.addEventListener("selectionchange", updateGhost);
    textarea.ownerDocument.addEventListener("visibilitychange", restore);
    restore();
    return () => {
      unsubscribe();
      textarea.removeEventListener("input", edit);
      textarea.removeEventListener("selectionchange", updateGhost);
      textarea.ownerDocument.removeEventListener("visibilitychange", restore);
    };
  }, [active, agentId, client, enabled, invalidate, model, readOnly, textInputRef]);

  function getAcceptableText(): string | null {
    if (
      !enabled ||
      !active ||
      blocked ||
      composing.current ||
      !ghost ||
      !client ||
      !agentId ||
      cacheRef.current?.text(agentId) !== ghost.text
    ) {
      return null;
    }
    if (prefixAtEnd(ghost.textarea, ghost.text) === null) return null;
    return ghost.text;
  }

  return { ghost: enabled && active && !blocked ? ghost : null, getAcceptableText, invalidate };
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
