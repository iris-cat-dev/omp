import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { createInstance } from "i18next";
import { lightTheme } from "@/styles/theme";
import { initReactI18next } from "react-i18next";
import { en } from "@/i18n/resources/en";
import type { FileEditorModel } from "./editor/model";
import { FilePane } from "./pane";

const client = vi.hoisted(() => ({
  readFile: vi.fn(),
  subscribeFile: vi.fn(),
  readFileBinary: vi.fn(),
  writeFile: vi.fn(),
}));
const session = { client, serverInfo: { features: { workspaceFileEditing: true } } };
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: { sessions: { remote: typeof session } }) => unknown) =>
    select({ sessions: { remote: session } }),
}));
vi.mock("react-native-unistyles", async (importOriginal) => {
  const styles = await importOriginal<{ UnistylesRuntime: object }>();
  return {
    ...styles,
    UnistylesRuntime: { ...styles.UnistylesRuntime, getTheme: () => lightTheme },
  };
});
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { vimKeybindings: false } }),
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => true }));
vi.mock("@/panels/panel-instance-attributes", () => ({
  usePublishPanelInstanceAttributes: vi.fn(),
}));
vi.mock("./tree-toggle", () => ({ FileTreeToggle: () => null }));
vi.mock("@/attachments/service", () => ({ persistAttachmentFromBytes: vi.fn() }));
vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: () => null,
}));
vi.mock("@/attachments/preview-resource", () => ({ recordImagePreviewDimensions: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <p>{text}</p>,
}));
// Drive the real editor model without racing its 800 ms autosave in a slow browser.
vi.mock("./editor/view", () => ({
  FileEditorView: ({ model }: { model: FileEditorModel }) => {
    const edit = React.useCallback(
      (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        model.edit(event.target.value);
        model.suspendAutosave();
      },
      [model],
    );
    return <textarea value={model.getSnapshot().content} onChange={edit} />;
  },
}));

await createInstance()
  .use(initReactI18next)
  .init({ lng: "en", resources: { en: { translation: en } } });

let root: Root;
let container: HTMLDivElement;
const begin = vi.fn();
const commit = vi.fn();
const remote = new Uint8Array([0xef, 0xbb, 0xbf, 65, 13, 10]);

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("paseoDesktop", {
    beginSaveLocalFile: begin.mockResolvedValue({ saveId: "target", fileName: "copy" }),
    commitSaveLocalFile: commit.mockResolvedValue(undefined),
    abortSaveLocalFile: vi.fn(),
  });
  client.readFileBinary.mockResolvedValue(remote);
  container = document.createElement("div");
  container.style.height = "500px";
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(location: { path: string }, kind: string, mime: string, cwd: string) {
  const { path } = location;
  const bytes = new TextEncoder().encode("# Original");
  const version = {
    path,
    size: bytes.length,
    modifiedAt: "2026-07-30T00:00:00.000Z",
    revision: "v1",
  };
  client.readFile.mockResolvedValue({ ...version, kind, mime, bytes });
  client.subscribeFile.mockResolvedValue({
    initial: { ...version, status: "ready", cwd },
    unsubscribe: vi.fn(),
  });
  await act(async () =>
    root.render(
      <FilePane
        serverId="remote"
        workspaceRoot="/workspace"
        location={location}
        navigationRevision={0}
      />,
    ),
  );
}

function saveButton() {
  return container.querySelector<HTMLElement>('[aria-label="Save as local file"]');
}

it("saves fresh remote bytes from Markdown preview without writing or replacing the source draft", async () => {
  await open({ path: "docs/notes.md" }, "text", "text/markdown", "/workspace");
  await act(async () =>
    userEvent.click(container.querySelector<HTMLElement>('[data-testid="file-mode-source"]')!),
  );
  await act(async () => userEvent.fill(container.querySelector("textarea")!, "# Draft"));
  expect(saveButton()).not.toBeNull();
  await act(async () =>
    userEvent.click(container.querySelector<HTMLElement>('[data-testid="file-mode-preview"]')!),
  );
  expect(container.textContent).toContain("Draft");
  const dialog = Promise.withResolvers<{ saveId: string; fileName: string }>();
  begin.mockReturnValueOnce(dialog.promise);
  await act(async () => userEvent.click(saveButton()!));
  expect(begin).toHaveBeenCalledExactlyOnceWith("notes.md");
  expect(client.readFileBinary).not.toHaveBeenCalled();
  dialog.resolve({ saveId: "markdown", fileName: "copy.md" });
  await expect.poll(() => commit.mock.calls).toEqual([["markdown", remote]]);
  expect(client.readFileBinary).toHaveBeenCalledExactlyOnceWith("/workspace", "docs/notes.md");
  expect(client.writeFile).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Draft");
});

it.each([
  ["image", "image/png", "~/logo.png", "~", "logo.png"],
  ["binary", "application/octet-stream", "/outside/raw.bin", "/", "raw.bin"],
])(
  "saves the resolved remote %s target independently of the rendered resource",
  async (kind, mime, path, cwd, name) => {
    await open({ path }, kind, mime, cwd);
    await act(async () => userEvent.click(saveButton()!));
    expect(begin).toHaveBeenCalledExactlyOnceWith(name);
    expect(client.readFileBinary).toHaveBeenCalledExactlyOnceWith(cwd, path);
    expect(commit).toHaveBeenCalledExactlyOnceWith("target", remote);
  },
);
