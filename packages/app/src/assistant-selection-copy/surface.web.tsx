import type { ClipboardEvent, CSSProperties, KeyboardEvent, ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import {
  createAssistantSelectionClipboardContent,
  createPreviewSelectionClipboardContent,
} from "./content.web";
import type { MarkdownClipboardContent } from "@/utils/rich-clipboard";

interface MarkdownSelectionCopySurfaceProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

const DISPLAY_CONTENTS: CSSProperties = { display: "contents" };

function selectPreview(event: KeyboardEvent<HTMLDivElement>) {
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "a"
  ) {
    event.preventDefault();
    window.getSelection()?.selectAllChildren(event.currentTarget);
  }
}

function writeSelection(
  event: ClipboardEvent<HTMLDivElement>,
  content: MarkdownClipboardContent | null,
) {
  if (!content) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", content.plainText);
  event.clipboardData.setData("text/html", content.html);
}

function copyAssistant(event: ClipboardEvent<HTMLDivElement>) {
  writeSelection(event, createAssistantSelectionClipboardContent(window.getSelection()));
}

function copyPreview(event: ClipboardEvent<HTMLDivElement>) {
  writeSelection(
    event,
    createPreviewSelectionClipboardContent(window.getSelection(), event.currentTarget),
  );
}

export function AssistantSelectionCopySurface({
  children,
  style,
}: MarkdownSelectionCopySurfaceProps) {
  return (
    <div onCopy={copyAssistant} style={DISPLAY_CONTENTS}>
      <View style={style}>{children}</View>
    </div>
  );
}

export function MarkdownPreviewCopySurface({ children, style }: MarkdownSelectionCopySurfaceProps) {
  return (
    <div onCopy={copyPreview} onKeyDown={selectPreview} style={DISPLAY_CONTENTS}>
      <View style={style} tabIndex={-1}>
        {children}
      </View>
    </div>
  );
}
