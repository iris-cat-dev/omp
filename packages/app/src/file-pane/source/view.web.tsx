import { lazy, Suspense } from "react";
import type { WorkspaceFileLocation } from "@/workspace/file-open";
import type { EditorVisualTheme } from "../editor/theme-types";
import { selectSourcePresentation } from "./presentation";

// Cold-start bundle split: share one async entry with syntax highlighting so Metro
// keeps CodeMirror and Lezer grammars out of index.js and __common.js.
const LazyReadonlyCodeMirror = lazy(() =>
  import("../code-bundle.web").then((mod) => ({ default: mod.ReadonlyCodeMirror })),
);

interface FileSourceViewProps {
  content: string;
  filename: string;
  location: WorkspaceFileLocation;
  navigationRevision: number;
  size: number;
  theme: EditorVisualTheme;
  tooLargeMessage: string;
  workspaceRoot?: string;
}

export function FileSourceView({
  content,
  filename,
  location,
  navigationRevision,
  size,
  theme,
  tooLargeMessage,
  workspaceRoot,
}: FileSourceViewProps) {
  const presentation = selectSourcePresentation({ size, platform: "web" });
  if (presentation === "unsupported") {
    return (
      <div data-testid="file-source-too-large" style={UNSUPPORTED_STYLE}>
        {tooLargeMessage}
      </div>
    );
  }
  return (
    <Suspense fallback={<div style={HOST_STYLE} />}>
      <LazyReadonlyCodeMirror
        content={content}
        filename={filename}
        location={location}
        navigationRevision={navigationRevision}
        presentation={presentation}
        theme={theme}
        workspaceRoot={workspaceRoot ?? ""}
      />
    </Suspense>
  );
}

const HOST_STYLE = { flex: 1, minHeight: 0, overflow: "hidden" } as const;
const UNSUPPORTED_STYLE = {
  alignItems: "center",
  display: "flex",
  flex: 1,
  justifyContent: "center",
} as const;
