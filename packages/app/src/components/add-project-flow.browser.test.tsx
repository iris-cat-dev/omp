import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { AddProjectFlow } from "./add-project-flow";
import { i18n } from "@/i18n/i18next";

interface MockClient {
  getFilesystemRoots: Mock;
  getDirectorySuggestions: Mock;
  directoryExists: Mock;
  searchGithubRepositories: Mock;
  createProjectDirectory: Mock;
}

const mockState = vi.hoisted(() => ({
  hosts: [{ serverId: "win-host", label: "DESKTOP-UADDAIT" }],
  connectionStatuses: new Map([["win-host", "online" as const]]),
  enabledFeatureMap: new Map([["win-host", true]]),
  disabledFeatureMap: new Map([["win-host", false]]),
  emptyRecommendedPaths: [] as string[],
  supportsFilesystemRoots: true,
  client: null as MockClient | null,
  openProject: vi.fn(),
  openProjectWorkspaceDraft: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  onClose: vi.fn(),
}));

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
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("@/git/github-auth-callout", () => ({ GitHubAuthCallout: () => null }));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => false,
}));
vi.mock("@/hooks/use-open-project", () => ({
  useOpenProject: () => mockState.openProject,
  useCloneGithubProject: () => vi.fn(),
}));
vi.mock("@/utils/open-project-workspace-draft", () => ({
  openProjectWorkspaceDraft: (...args: unknown[]) => mockState.openProjectWorkspaceDraft(...args),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => null,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useRecommendedProjectPaths: () => mockState.emptyRecommendedPaths,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mockState.hosts,
  useHostRuntimeClient: () => mockState.client,
  useHostRuntimeConnectionStatuses: () => mockState.connectionStatuses,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeatureMap: (_hostIds: readonly string[], feature: string) => {
    const enabled =
      feature === "projectAdd" ||
      feature === "stableProjectIdentity" ||
      (feature === "filesystemRoots" && mockState.supportsFilesystemRoots);
    return enabled ? mockState.enabledFeatureMap : mockState.disabledFeatureMap;
  },
}));

const WINDOWS_TREE: Record<string, string[]> = {
  "~": ["Desktop", "Documents"],
  "C:\\Users\\Alice": ["Desktop", "Documents"],
  "C:\\Users": ["Alice", "Public"],
  "C:\\": ["Program Files", "Users", "Windows"],
  "D:\\": ["Projects", "Work"],
  "D:\\Projects": ["omp-desktop"],
  "E:\\": ["Games", "Archive"],
};

function createWindowsMockClient(): MockClient {
  return {
    getFilesystemRoots: vi.fn(async () => ({
      homePath: "C:\\Users\\Alice",
      roots: ["C:\\", "D:\\", "E:\\"],
      error: null,
      requestId: "req-roots",
    })),
    getDirectorySuggestions: vi.fn(
      async (input: { cwd?: string; query: string; matchMode?: string }) => {
        if (!input.cwd && input.query === "~/." && input.matchMode === "suffix") {
          return {
            directories: ["C:\\Users\\Alice"],
            entries: [{ path: "C:\\Users\\Alice", kind: "directory" }],
            error: null,
            requestId: "req-home",
          };
        }
        const children = (input.cwd ? WINDOWS_TREE[input.cwd] : undefined) ?? [];
        return {
          directories: children,
          entries: children.map((name) => ({ path: name, kind: "directory" })),
          error: null,
          requestId: "req-browse",
        };
      },
    ),
    directoryExists: vi.fn(async (cwd: string) => Object.hasOwn(WINDOWS_TREE, cwd)),
    searchGithubRepositories: vi.fn(async () => ({
      repositories: [],
      available: false,
      error: null,
    })),
    createProjectDirectory: vi.fn(),
  };
}

let mounted: { root: Root; container: HTMLDivElement; queryClient: QueryClient } | null = null;

const FLOW_REQUEST = { id: 1, preferredHostId: "win-host" };

function mountFlow(): void {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(container);
  root.render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <AddProjectFlow request={FLOW_REQUEST} onClose={mockState.onClose} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  mounted = { root, container, queryClient };
}

async function waitForSelector(selector: string): Promise<HTMLElement> {
  let found: HTMLElement | null = null;
  await vi.waitFor(() => {
    found = document.querySelector(selector) as HTMLElement | null;
    expect(found).not.toBeNull();
  });
  return found!;
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  mockState.supportsFilesystemRoots = true;
  mockState.client = createWindowsMockClient();
  mockState.onClose.mockReset();
  mockState.openProjectWorkspaceDraft.mockReset();
  mockState.openProject.mockReset().mockImplementation(async (projectPath: string) => ({
    ok: true,
    project: {
      projectId: "proj-1",
      projectRootPath: projectPath,
    },
  }));
});

afterEach(() => {
  if (mounted) {
    mounted.root.unmount();
    mounted.queryClient.clear();
    mounted.container.remove();
    mounted = null;
  }
  document.getElementById("overlay-root")?.remove();
});

describe("AddProjectFlow remote Windows directory browser", () => {
  it("switches Windows drives via quick-jump chips and selects a project on D:\\", async () => {
    mountFlow();

    const browseMethod = await waitForSelector('[data-testid="add-project-flow-method-browse"]');
    await userEvent.click(browseMethod);

    const dDriveChip = await waitForSelector(
      `[data-testid="add-project-flow-browser-shortcut-${encodeURIComponent("root:D:\\")}"]`,
    );
    const selectCurrent = await waitForSelector(
      '[data-testid="add-project-flow-browser-select-current"]',
    );
    expect(selectCurrent.textContent).toContain("C:\\Users\\Alice");

    await userEvent.click(dDriveChip);

    const projectsRow = await waitForSelector(
      `[data-testid="add-project-flow-path-${encodeURIComponent("D:\\Projects")}"]`,
    );
    await userEvent.click(projectsRow);

    await vi.waitFor(() => {
      const current = document.querySelector(
        '[data-testid="add-project-flow-browser-select-current"]',
      );
      expect(current?.textContent).toContain("D:\\Projects");
    });

    await userEvent.click(
      document.querySelector(
        '[data-testid="add-project-flow-browser-select-current"]',
      ) as HTMLElement,
    );

    await vi.waitFor(() => {
      expect(mockState.openProject).toHaveBeenCalledWith("D:\\Projects");
    });
  });

  it("navigates up to C:\\, into All drives, and supports typing a drive path or missing path", async () => {
    mountFlow();

    await userEvent.click(await waitForSelector('[data-testid="add-project-flow-method-browse"]'));

    // C:\Users\Alice -> C:\Users -> C:\ -> All drives
    await userEvent.click(await waitForSelector('[data-testid="add-project-flow-browser-parent"]'));
    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-testid="add-project-flow-browser-select-current"]')
          ?.textContent,
      ).toContain("C:\\Users");
    });

    await userEvent.click(await waitForSelector('[data-testid="add-project-flow-browser-parent"]'));
    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-testid="add-project-flow-browser-select-current"]')
          ?.textContent,
      ).toContain("C:\\");
    });

    await userEvent.click(
      await waitForSelector('[data-testid="add-project-flow-browser-all-drives"]'),
    );
    expect(
      await waitForSelector(`[data-testid="add-project-flow-path-${encodeURIComponent("D:\\")}"]`),
    ).not.toBeNull();
    expect(
      await waitForSelector(`[data-testid="add-project-flow-path-${encodeURIComponent("E:\\")}"]`),
    ).not.toBeNull();

    // Type bare Windows drive letter "e:" and jump straight to E:\
    const input = (await waitForSelector(
      '[data-testid="add-project-flow-input"]',
    )) as HTMLInputElement;
    await userEvent.type(input, "e:");
    const jumpRow = await waitForSelector('[data-testid="add-project-flow-browser-jump"]');
    expect(jumpRow.textContent).toContain("E:\\");
    await userEvent.click(jumpRow);

    await waitForSelector(
      `[data-testid="add-project-flow-path-${encodeURIComponent("E:\\Games")}"]`,
    );

    // Type a non-existent path and observe inline error without losing current location
    const freshInput = (await waitForSelector(
      '[data-testid="add-project-flow-input"]',
    )) as HTMLInputElement;
    await userEvent.type(freshInput, "Z:\\missing");
    await userEvent.click(await waitForSelector('[data-testid="add-project-flow-browser-jump"]'));

    const errorBanner = await waitForSelector('[data-testid="add-project-flow-error"]');
    expect(errorBanner.textContent).toContain("找不到目录");
  });

  it("discovers Windows drives on older daemons without filesystemRoots capability", async () => {
    mockState.supportsFilesystemRoots = false;
    mountFlow();

    await userEvent.click(await waitForSelector('[data-testid="add-project-flow-method-browse"]'));

    const dDriveChip = await waitForSelector(
      `[data-testid="add-project-flow-browser-shortcut-${encodeURIComponent("root:D:\\")}"]`,
    );
    expect(mockState.client?.getFilesystemRoots).not.toHaveBeenCalled();

    await userEvent.click(dDriveChip);
    await waitForSelector(
      `[data-testid="add-project-flow-path-${encodeURIComponent("D:\\Work")}"]`,
    );
  });
});
