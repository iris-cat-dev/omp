import { lazy, Suspense } from "react";
import type { FileEditorViewProps } from "./view-impl.web";

// Cold-start bundle split: share one async entry with syntax highlighting so Metro
// keeps CodeMirror, Vim, and Lezer grammars out of index.js and __common.js.
const LazyFileEditorView = lazy(() =>
  import("../code-bundle.web").then((mod) => ({ default: mod.FileEditorViewImpl })),
);

export function FileEditorView(props: FileEditorViewProps) {
  return (
    <Suspense fallback={<div data-pmono="" style={HOST_STYLE} />}>
      <LazyFileEditorView {...props} />
    </Suspense>
  );
}

const HOST_STYLE = { flex: 1, minHeight: 0, overflow: "hidden" } as const;
