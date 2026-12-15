import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RenderRules } from "react-native-markdown-display";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { createAssistantSelectionClipboardContent } from "@/assistant-selection-copy/content.web";
import { MarkdownRenderer } from "./renderer";

vi.mock("@/hooks/use-fine-pointer", () => ({
  useShowPersistentActions: () => false,
  useTouchInteraction: () => false,
  useSupportsHover: () => true,
  useHasFinePointer: () => true,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
});

async function mountMarkdown(text: string, rules?: RenderRules) {
  const container = document.createElement("div");
  container.dataset.testid = "assistant-message";
  container.style.width = "360px";
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => root.render(<MarkdownRenderer text={text} rules={rules} />));
  return container;
}

function copiedMarkdown(range: Range) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return createAssistantSelectionClipboardContent(selection)?.plainText;
}

describe("browser Markdown structure", () => {
  it("renders aligned semantic cells without text wrappers and invokes custom link rules", async () => {
    const openLink = vi.fn();
    const onLegacyCell = vi.fn();
    const rules: RenderRules = {
      // The live assistant supplies its own cell and link rules. Only the structural rules change.
      td: onLegacyCell,
      link: (node, children) => (
        <a
          key={node.key}
          href={node.attributes.href}
          onClick={(event) => {
            event.preventDefault();
            openLink(node.attributes.href);
          }}
        >
          {children}
        </a>
      ),
    };
    const container = await mountMarkdown(
      [
        "| Name | Count | Notes |",
        "| :--- | ---: | :---: |",
        "| Plain cell | 42 | [Open guide](https://example.com/guide) |",
        ...Array.from({ length: 40 }, (_, index) => `| Row ${index} | ${index} | Another cell |`),
      ].join("\n"),
      rules,
    );
    const table = container.querySelector("table")!;
    const headers = Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th"));
    const body = table.tBodies[0];
    expect(body.rows.length).toBe(41);
    expect(headers.map((cell) => getComputedStyle(cell).textAlign)).toEqual([
      "left",
      "right",
      "center",
    ]);
    expect(headers.map((cell) => cell.scope)).toEqual(["col", "col", "col"]);
    expect(headers.map((cell) => cell.childElementCount)).toEqual([0, 0, 0]);
    expect(body.rows[0].cells[0].childElementCount).toBe(0);
    expect(getComputedStyle(body.rows[0].cells[1]).textAlign).toBe("right");
    expect(getComputedStyle(body.rows[0].cells[0]).borderRightWidth).toBe("1px");
    expect(getComputedStyle(body.rows[0].cells[2]).borderRightWidth).toBe("0px");
    expect(getComputedStyle(body.rows[40].cells[0]).borderBottomWidth).toBe("0px");
    expect(headers[1].getBoundingClientRect().left).toBeCloseTo(
      body.rows[0].cells[1].getBoundingClientRect().left,
    );

    await userEvent.click(table.querySelector("a")!);
    expect(openLink).toHaveBeenCalledWith("https://example.com/guide");

    const range = document.createRange();
    range.selectNodeContents(table);
    expect(copiedMarkdown(range)).toContain("| :-- | --: | :-: |");
  });

  it("preserves nested list indentation, ordered markers and partial selection without content wrappers", async () => {
    const container = await mountMarkdown(
      [
        "8) First item with a long line that wraps at this width when placed beside its marker.",
        "   - Nested item",
        "9) Second item",
        ...Array.from({ length: 30 }, (_, index) => `${index + 10}) Another item`),
      ].join("\n"),
    );
    const ordered = container.querySelector('[role="list"][data-paseo-markdown-tag="ol"]')!;
    const items = Array.from(ordered.children);
    expect(items).toHaveLength(32);
    const [first, second] = items;
    expect(first.getAttribute("role")).toBe("listitem");
    const nested = first.querySelector('[role="list"]')!;
    const [marker, text] = Array.from(second.children);
    expect(second.childElementCount).toBe(2);
    expect(marker.textContent).toBe("9)");
    expect(text.textContent).toBe("Second item");
    expect(text.childElementCount).toBe(0);
    expect(nested.getBoundingClientRect().left).toBeCloseTo(
      first.children[1].getBoundingClientRect().left,
    );
    expect(nested.firstElementChild!.children[1].getBoundingClientRect().left).toBeGreaterThan(
      nested.getBoundingClientRect().left,
    );

    const range = document.createRange();
    range.setStart(text.firstChild!, 0);
    range.setEnd(text.firstChild!, 6);
    expect(copiedMarkdown(range)).toBe("Second");

    range.setStart(marker.firstChild!, 0);
    expect(copiedMarkdown(range)).toBe("9. Second");
  });
});
