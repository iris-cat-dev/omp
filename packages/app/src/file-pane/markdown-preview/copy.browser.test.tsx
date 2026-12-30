import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { FileMarkdownPreview } from "./index";

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("@/hooks/use-fine-pointer", () => ({ useShowPersistentActions: () => true }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/constants/layout", () => ({
  MAX_CONTENT_WIDTH: 800,
  useIsCompactFormFactor: () => false,
}));

let root: Root;
let container: HTMLDivElement;

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function preview(source: string) {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<FileMarkdownPreview source={source} />));
}

function text(value: string): Text {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (walker.currentNode.textContent === value) return walker.currentNode as Text;
  }
  throw new Error(`Missing preview text: ${value}`);
}

function copy(start: Text, end: Text, from = 0, to = end.length) {
  window.getSelection()!.setBaseAndExtent(start, from, end, to);
  const clipboardData = new DataTransfer();
  const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData });
  start.parentElement!.dispatchEvent(event);
  return {
    handled: event.defaultPrevented,
    plain: clipboardData.getData("text/plain"),
    html: new DOMParser().parseFromString(clipboardData.getData("text/html"), "text/html").body,
  };
}

it("copies rendered document structure and Markdown, not visual markers or controls", async () => {
  await preview(
    [
      "# Danger Zones",
      "",
      "## Warnings",
      "",
      "Read **bold** 和*斜体*字 ~~old~~ `flags` [guide](https://example.org/guide).",
      "",
      "- Amber",
      "- **精简**、**标准**",
      "",
      "  4. Inside",
      "     - Deep",
      "- Last",
      "",
      "> Caution",
      "",
      "| Name | Count |",
      "| --- | ---: |",
      "| Red | 42 |",
      "",
      "```ts",
      "const x = 1;",
      "  if (x < 2) go();",
      "```",
      "",
      "End",
    ].join("\n"),
  );
  const { handled, html, plain } = copy(text("Danger Zones"), text("End"));
  expect(handled).toBe(true);
  expect(html.querySelector("h1")?.textContent).toBe("Danger Zones");
  expect(html.querySelector("h2")?.textContent).toBe("Warnings");
  expect(html.querySelector("p strong")?.textContent).toBe("bold");
  expect(html.querySelector("p em")?.textContent).toBe("斜体");
  expect(html.querySelector("p s")?.textContent).toBe("old");
  expect(html.querySelector("p code")?.textContent).toBe("flags");
  expect(html.querySelector("a")?.href).toBe("https://example.org/guide");
  expect(html.querySelector("ul > li strong")?.textContent).toBe("精简");
  expect(html.querySelector('ul > li > ol[start="4"] > li > ul > li')?.textContent).toBe("Deep");
  expect(html.querySelector("blockquote")?.textContent?.trim()).toBe("Caution");
  expect(html.querySelector("table tbody td:last-child")?.textContent).toBe("42");
  expect(html.querySelector("pre > code.language-ts")?.textContent).toBe(
    "const x = 1;\n  if (x < 2) go();\n",
  );
  expect(plain).toContain("- Amber\n- **精简**、**标准**");
  expect(plain).toContain("```ts\nconst x = 1;\n  if (x < 2) go();\n```\n\nEnd");
  expect(plain).not.toContain("•");
  expect(html.textContent).not.toContain("•");
});

it("clips text without losing formatting or numbering when a drag starts inside a list", async () => {
  await preview("7. Before\n8. **Optional**\n9. Second item\n10. After");
  const { html, plain } = copy(text("Optional"), text("Second item"), 3, 6);
  expect(plain).toBe("8. **ional**\n9. Second");
  expect(html.querySelector('ol[start="8"] > li strong')?.textContent).toBe("ional");
  expect(html.querySelector("ol > li:last-child")?.textContent).toBe("Second");
});

it("keeps just the selected nested list, without an empty parent bullet", async () => {
  await preview("- Outer\n  1. First\n  2. **Second**\n- After");
  const { html, plain } = copy(text("Second"), text("Second"));
  expect(plain).toBe("2. **Second**");
  expect(html.querySelector(':scope > ol[start="2"] > li > strong')?.textContent).toBe("Second");
});

it("keeps selected table cells separate without bringing in an unselected header", async () => {
  await preview("| Name | Count |\n| --- | --- |\n| Red | 42 |");
  const { html, plain } = copy(text("Red"), text("42"));
  expect(Array.from(html.querySelectorAll("td"), (cell) => cell.textContent)).toEqual([
    "Red",
    "42",
  ]);
  expect(plain).toContain("| Red | 42 |");
  expect(plain).not.toContain("Name");
});

it("limits Select All to the focused document and leaves surrounding controls out", async () => {
  await preview("# Heading\n\n- Last item");
  container.prepend("Toolbar");
  const last = text("Last item");
  await userEvent.click(last.parentElement!);
  await userEvent.keyboard("{Control>}a{/Control}");
  const selection = window.getSelection()!;
  expect(selection.toString()).toContain("Heading");
  expect(selection.toString()).toContain("Last item");
  expect(selection.toString()).not.toContain("Toolbar");
});

it("does not take over selections extending outside the preview", async () => {
  await preview("A **word**");
  const outside = document.createTextNode("outside");
  container.append(outside);
  expect(copy(text("word"), outside).handled).toBe(false);
});
