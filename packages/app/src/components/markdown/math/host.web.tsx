import React, { lazy, Suspense, useMemo, type CSSProperties } from "react";
import { MARKDOWN_COPY_MATH_SOURCE_ATTRIBUTE } from "@/assistant-selection-copy/markup";
import type { MarkdownMathProps } from "./types";

// Cold-start bundle split: defer KaTeX and its font assets until math is rendered.
const LazyMarkdownMath = lazy(() => import("./host-impl.web"));

function fallbackCssTextStyle({
  inheritedStyles,
  textStyle,
}: Pick<MarkdownMathProps, "inheritedStyles" | "textStyle">): CSSProperties {
  const color = inheritedStyles.color ?? textStyle.color;
  const fontSize = inheritedStyles.fontSize ?? textStyle.fontSize;
  const lineHeight = inheritedStyles.lineHeight ?? textStyle.lineHeight;
  return {
    ...(typeof color === "string" ? { color } : {}),
    ...(typeof fontSize === "number" ? { fontSize } : {}),
    ...(typeof lineHeight === "number" ? { lineHeight: `${lineHeight}px` } : {}),
  };
}

export function MarkdownMath(props: MarkdownMathProps) {
  const { tex, displayMode, inheritedStyles, textStyle } = props;
  const style = useMemo(
    () => fallbackCssTextStyle({ inheritedStyles, textStyle }),
    [inheritedStyles, textStyle],
  );
  const source = displayMode ? `\\[\n${tex}\n\\]` : `\\(${tex}\\)`;
  const commonProps = {
    "aria-label": tex,
    [MARKDOWN_COPY_MATH_SOURCE_ATTRIBUTE]: source,
    role: "math",
    style,
  } as const;

  const fallback = displayMode ? (
    <div className="omp-math-block" {...commonProps}>
      {tex}
    </div>
  ) : (
    <span className="omp-math-inline" {...commonProps}>
      {tex}
    </span>
  );

  return (
    <Suspense fallback={fallback}>
      <LazyMarkdownMath {...props} />
    </Suspense>
  );
}
