import React, { type CSSProperties, type ReactNode } from "react";
import {
  renderRules as defaultRenderRules,
  type ASTNode,
  type RenderRules,
} from "react-native-markdown-display";
import type { TextStyle } from "react-native";
import { markdownCopyTableCellDataSet } from "@/assistant-selection-copy/markup";
import { getMarkdownListMarker, getMarkdownListSpacing } from "@/utils/markdown-list";
import type { MarkdownStyles } from "./renderer";
import "./structure.web.css";

type MarkdownCss = CSSProperties & Record<`--omp-md-${string}`, string | number | undefined>;

function cssLength(value: unknown): string | undefined {
  if (typeof value === "number") return `${value}px`;
  return typeof value === "string" ? value : undefined;
}

function cssColor(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

const tableStyles = new WeakMap<MarkdownStyles, MarkdownCss>();

function getTableStyle(styles: MarkdownStyles): MarkdownCss {
  const cached = tableStyles.get(styles);
  if (cached) return cached;
  const { table, th, td, body } = styles;
  const style: MarkdownCss = {
    borderRadius: cssLength(table.borderRadius),
    marginBlock: cssLength(table.marginVertical),
    color: cssColor(td.color),
    fontSize: td.fontSize,
    fontWeight: body.fontWeight,
    lineHeight: cssLength(body.lineHeight),
    "--omp-md-table-border": cssColor(table.borderColor),
    "--omp-md-cell-padding-y": cssLength(td.paddingVertical),
    "--omp-md-cell-padding-x": cssLength(td.paddingHorizontal),
    "--omp-md-heading-weight": th.fontWeight,
  };
  tableStyles.set(styles, style);
  return style;
}

function renderTable(
  node: ASTNode,
  children: ReactNode[],
  _parent: ASTNode[],
  styles: MarkdownStyles,
) {
  return (
    <table
      key={node.key}
      className="omp-md-table"
      style={getTableStyle(styles)}
      data-paseo-markdown-tag="table"
    >
      {children}
    </table>
  );
}

function renderTableSection(node: ASTNode, children: ReactNode[]) {
  const Tag = node.type === "thead" ? "thead" : "tbody";
  return (
    <Tag key={node.key} data-paseo-markdown-tag={Tag}>
      {children}
    </Tag>
  );
}

function renderTableRow(node: ASTNode, children: ReactNode[]) {
  return (
    <tr key={node.key} data-paseo-markdown-tag="tr">
      {children}
    </tr>
  );
}

function renderTableCell(node: ASTNode, children: ReactNode[]) {
  const Tag = node.type === "th" ? "th" : "td";
  // markdown-it emits these exact values. The attribute also describes alignment to rich copy.
  const style = node.attributes?.style;
  let align: string | undefined;
  switch (style) {
    case undefined:
      break;
    case "text-align:left":
      align = "left";
      break;
    case "text-align:center":
      align = "center";
      break;
    case "text-align:right":
      align = "right";
      break;
    default:
      align = markdownCopyTableCellDataSet(Tag, style).paseoMarkdownAlign;
  }
  return (
    <Tag
      key={node.key}
      scope={Tag === "th" ? "col" : undefined}
      data-paseo-markdown-tag={Tag}
      data-paseo-markdown-align={align}
    >
      {children}
    </Tag>
  );
}

function getListStyle(
  styles: MarkdownStyles,
  ordered: boolean,
  spacing: Pick<CSSProperties, "marginTop" | "marginBottom">,
): MarkdownCss {
  const icon = ordered ? styles.ordered_list_icon : styles.bullet_list_icon;
  return {
    ...spacing,
    "--omp-md-list-space": cssLength(styles.list_item.marginBottom),
    "--omp-md-marker-color": cssColor(icon.color),
    "--omp-md-marker-weight": icon.fontWeight ?? "normal",
    "--omp-md-marker-size": cssLength(icon.fontSize),
    "--omp-md-marker-line": cssLength(icon.lineHeight),
    "--omp-md-marker-width": cssLength(icon.minWidth) ?? "0px",
    "--omp-md-marker-before": cssLength(icon.marginLeft),
    "--omp-md-marker-after": cssLength(icon.marginRight),
  };
}

function renderList(
  node: ASTNode,
  children: ReactNode[],
  parent: ASTNode[],
  styles: MarkdownStyles,
) {
  const ordered = node.type === "ordered_list";
  // Keep the visual marker selectable: starting a selection after it copies only the text.
  // Copy also needs neutral tags so partially selected items can be unwrapped as prose.
  return (
    <div
      key={node.key}
      role="list"
      className="omp-md-list"
      style={getListStyle(styles, ordered, getMarkdownListSpacing(node, parent))}
      data-paseo-markdown-tag={ordered ? "ol" : "ul"}
      data-paseo-markdown-list-start={ordered ? String(node.attributes?.start ?? 1) : undefined}
    >
      {children}
    </div>
  );
}

function renderListItem(node: ASTNode, children: ReactNode[], parent: ASTNode[]) {
  const { marker } = getMarkdownListMarker(node, parent);
  return (
    <div key={node.key} role="listitem" className="omp-md-list-item" data-paseo-markdown-tag="li">
      <span
        className="omp-md-list-marker"
        data-paseo-markdown-ignore="true"
        data-paseo-markdown-list-marker="true"
      >
        {marker}
      </span>
      {children}
    </div>
  );
}

function isPlainTextGroup(node: ASTNode | undefined): boolean {
  return (
    node?.type === "textgroup" && node.children.length === 1 && node.children[0].type === "text"
  );
}

function isTableCell(type: string | undefined): boolean {
  return type === "td" || type === "th";
}

function plainListTextStyle(inherited: TextStyle): CSSProperties {
  return {
    color: cssColor(inherited.color),
    fontSize: inherited.fontSize,
    fontWeight: inherited.fontWeight,
    lineHeight: cssLength(inherited.lineHeight),
  };
}

export function withMarkdownStructureRules(rules: RenderRules): RenderRules {
  const renderText = rules.text ?? defaultRenderRules.text;
  const renderTextGroup = rules.textgroup ?? defaultRenderRules.textgroup;
  return {
    ...rules,
    table: renderTable,
    thead: renderTableSection,
    tbody: renderTableSection,
    tr: renderTableRow,
    th: renderTableCell,
    td: renderTableCell,
    bullet_list: renderList,
    ordered_list: renderList,
    list_item: renderListItem,
    text(node, children, parent, styles, inherited: TextStyle = {}) {
      // Leave rich groups (links, emphasis, code, etc.) on the caller's inline rules.
      const host = parent[1]?.type;
      if ((host === "list_item" || isTableCell(host)) && isPlainTextGroup(parent[0])) {
        if (isTableCell(host)) return node.content;
        return (
          <span key={node.key} dir="auto" style={plainListTextStyle(inherited)}>
            {node.content}
          </span>
        );
      }
      return renderText?.(node, children, parent, styles, inherited);
    },
    textgroup(node, children, parent, styles, inherited) {
      const host = parent[0]?.type;
      if ((host === "list_item" || isTableCell(host)) && isPlainTextGroup(node)) {
        return children[0];
      }
      return renderTextGroup?.(node, children, parent, styles, inherited);
    },
  };
}
