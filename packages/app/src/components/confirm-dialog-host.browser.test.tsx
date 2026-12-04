import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogHost } from "./confirm-dialog-host";
import { i18n } from "@/i18n/i18next";
import { useConfirmDialogStore } from "@/stores/confirm-dialog-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildWorkspaceDeleteConfirmation } from "@/workspace/workspace-delete";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
  },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, text: string) => text,
}));
vi.mock("expo-router", () => ({
  router: { navigate: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  useRouter: () => ({ navigate: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
}));

interface MountedHost {
  root: Root;
  container: HTMLDivElement;
}

const mountedHosts: MountedHost[] = [];

function dismissAllDialogs(): void {
  while (useConfirmDialogStore.getState().request) {
    useConfirmDialogStore.getState().respond(false);
  }
}

function mountHost(): void {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <ConfirmDialogHost />
      </I18nextProvider>,
    ),
  );
  mountedHosts.push({ root, container });
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
});

afterEach(() => {
  dismissAllDialogs();
  for (const mounted of mountedHosts.splice(0)) {
    act(() => mounted.root.unmount());
    mounted.container.remove();
  }
  document.getElementById("overlay-root")?.remove();
});

describe("ConfirmDialogHost", () => {
  it("renders local workspace delete confirmation with subject block and resolves on confirm", async () => {
    mountHost();
    let resultPromise!: Promise<boolean>;
    act(() => {
      resultPromise = confirmDialog(
        buildWorkspaceDeleteConfirmation(
          {
            name: "main",
            title: "🐋 FLASH: 为 deepseek-v4 配置 Tavern 生成器与提示词优化方案",
            workspaceKind: "local_checkout",
          },
          i18n.t.bind(i18n),
        ),
      );
    });

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("删除对话？");
    expect(dialog?.textContent).toContain(
      "🐋 FLASH: 为 deepseek-v4 配置 Tavern 生成器与提示词优化方案",
    );
    expect(dialog?.textContent).toContain("磁盘上的文件不会被更改");
    expect(dialog?.textContent).not.toContain("工作树");
    expect(document.querySelector('[data-testid="confirm-dialog-details"]')).toBeNull();

    const confirmButton = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]',
    ) as HTMLElement | null;
    expect(confirmButton).not.toBeNull();
    act(() => confirmButton!.click());
    await expect(resultPromise).resolves.toBe(true);
  });

  it("renders managed worktree delete confirmation with branch metadata and git risk callout", async () => {
    mountHost();
    let resultPromise!: Promise<boolean>;
    act(() => {
      resultPromise = confirmDialog(
        buildWorkspaceDeleteConfirmation(
          {
            name: "feat/tavern",
            title: "🐋 FLASH: 为 deepseek-v4 配置 Tavern 生成器与提示词优化方案",
            workspaceKind: "worktree",
            worktreeSlug: "tavern-wt",
            currentBranch: "feat/tavern-v4",
            archiveHasUncommittedChanges: true,
            archiveUnpushedCommitCount: 2,
            diffStat: { additions: 12, deletions: 3 },
          },
          i18n.t.bind(i18n),
        ),
      );
    });

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("删除对话和 worktree？");
    expect(dialog?.textContent).toContain("feat/tavern-v4");
    expect(document.querySelector('[data-testid="confirm-dialog-details"]')?.textContent).toContain(
      "未 commit 的变更",
    );

    const cancelButton = document.querySelector(
      '[data-testid="confirm-dialog-cancel"]',
    ) as HTMLElement | null;
    expect(cancelButton).not.toBeNull();
    act(() => cancelButton!.click());
    await expect(resultPromise).resolves.toBe(false);
  });
});
