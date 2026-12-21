import { userEvent } from "vitest/browser";
import React from "react";
import type * as Reanimated from "react-native-reanimated";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalPluginSnapshot } from "@omp-desktop/protocol/desktop-local-plugins";
import type { DesktopPluginsBridge } from "@/desktop/host";
import {
  LocalPluginCatalogBridge,
  reloadLocalPluginCatalog,
  useLocalPluginCatalog,
} from "@/plugins/local-runtime";
import { pluginClientRegistry } from "@/plugins/registry";
import { AppearanceSection } from "./appearance/appearance-section";
import { BackgroundProviderCard } from "./background-provider-card";

vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // The hoisted mock runs before static React Native imports initialize.
  const { View } = await import("react-native");
  return { ...actual, default: { ...actual.default, View } };
});
const host = vi.hoisted(() => ({
  snapshot: null as LocalPluginSnapshot | null,
  selectBackground: vi.fn<DesktopPluginsBridge["selectBackground"]>(),
  openClientScope: vi.fn<DesktopPluginsBridge["openClientScope"]>(),
}));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectronRuntime: () => true,
  getDesktopHost: () => ({
    plugins: {
      getSnapshot: async () => host.snapshot,
      selectBackground: host.selectBackground,
      openClientScope: host.openClientScope,
      releaseClientScope: async () => undefined,
    },
  }),
}));
vi.mock("@/desktop/electron/events", () => ({ listenToDesktopEvent: async () => () => {} }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => null }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  getHostRuntimeStore: () => {
    throw new Error("Background selection must not access a daemon");
  },
}));
vi.mock("@/plugins/icons", () => ({ resolvePluginIcon: () => undefined }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/appearance/provider", () => ({
  useContributedThemes: () => ({ sources: [], selected: null }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { theme: "light" } }),
  DEFAULT_THEME_PREFERENCE: "light",
  MAX_CODE_FONT_SIZE: 32,
  MAX_CONTENT_FONT_SIZE: 32,
  MAX_UI_BASE_FONT_SIZE: 32,
  MIN_CODE_FONT_SIZE: 10,
  MIN_CONTENT_FONT_SIZE: 10,
  MIN_UI_BASE_FONT_SIZE: 10,
  parseClampedFontSize: Number,
  sanitizeFontFamily: String,
}));
vi.mock("./appearance/appearance-preview", () => ({ AppearancePreview: () => null }));
vi.mock("@/components/ui/text-input", () => ({ EditingTextInput: () => null }));

const provider = { installationId: "sky", extensionId: "night" };
function installation(id: string, enabled = true): LocalPluginSnapshot["installations"][number] {
  return {
    id,
    packageId: id,
    owner: "desktop",
    version: "1.0.0",
    generation: 3,
    enabled,
    installed: true,
    source: { type: "local", identity: `/fixture/${id}` },
    trusted: true,
    config: {},
    declaredCapabilities: ["ui.background"],
    grantedCapabilities: ["ui.background"],
    revision: 2,
    migrationVersion: 1,
    format: "package",
    metadata: null,
    status: enabled ? "active" : "disabled",
    error: null,
    clientBundle: `() => (ctx) => {
      for (const id of ["day", "night"]) ctx.addBackground({ id, title: id.toUpperCase(), subscribe: () => () => {}, getSnapshot: () => null });
    }`,
  };
}
function Detail() {
  const entry = useLocalPluginCatalog().snapshot?.installations[0];
  return entry ? <BackgroundProviderCard entry={entry} /> : null;
}
beforeEach(() => {
  host.snapshot = {
    revision: (host.snapshot?.revision ?? 10) + 1,
    installations: [installation("sky")],
    backgroundProvider: null,
  };
  host.openClientScope.mockReset().mockResolvedValue(undefined);
  host.selectBackground
    .mockReset()
    .mockImplementation(async ({ provider: choice, expectedRevision }) => {
      if (expectedRevision !== host.snapshot!.revision) throw Error("stale profile");
      host.snapshot = {
        ...host.snapshot!,
        revision: expectedRevision + 1,
        backgroundProvider: choice,
      };
      return host.snapshot;
    });
});
afterEach(async () => {
  cleanup();
  await Promise.all(
    pluginClientRegistry.getSnapshot().instances.map((item) => item.scope.dispose()),
  );
});

it("selects only on explicit detail actions, keeps a disabled choice and clears it using the latest profile revision", async () => {
  render(
    <>
      <LocalPluginCatalogBridge />
      <Detail />
    </>,
  );
  const night = await screen.findByTestId("plugin-background-select-night");
  expect(host.selectBackground).not.toHaveBeenCalled();
  const revision = host.snapshot!.revision;
  await userEvent.click(night);
  await screen.findByText(/plugins.background.active/);
  expect(host.selectBackground).toHaveBeenCalledWith({ provider, expectedRevision: revision });
  expect(pluginClientRegistry.getSnapshot().backgroundSelection).toContain("night");
  host.snapshot = {
    revision: revision + 2,
    backgroundProvider: provider,
    installations: [installation("sky", false), installation("other")],
  };
  await act(() => reloadLocalPluginCatalog());
  await screen.findByText("plugins.background.unavailable");
  expect(host.selectBackground).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByTestId("plugin-background-clear"));
  await screen.findByText("plugins.background.enable");
  expect(host.selectBackground).toHaveBeenLastCalledWith({
    provider: null,
    expectedRevision: revision + 2,
  });
  expect(pluginClientRegistry.getSnapshot().backgroundSelection).toBeNull();
});

it("can restore the theme after saving while an unrelated plugin is still activating", async () => {
  const started = Promise.withResolvers<void>();
  const activation = Promise.withResolvers<void>();
  host.snapshot!.installations.push(installation("other"));
  host.openClientScope.mockImplementation(async ({ installationId }) => {
    if (installationId !== "other") return;
    started.resolve();
    await activation.promise;
  });
  try {
    render(
      <>
        <LocalPluginCatalogBridge />
        <Detail />
      </>,
    );
    const night = await screen.findByTestId("plugin-background-select-night");
    await started.promise;
    await userEvent.click(night);
    const clear = await screen.findByTestId("plugin-background-clear");
    await waitFor(() => expect(clear.getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.click(clear);
    await screen.findByText("plugins.background.inactive");
    expect(host.snapshot!.backgroundProvider).toBeNull();
  } finally {
    activation.resolve();
  }
});

it("blocks duplicate writes while pending and displays rejected native changes without selecting a fallback", async () => {
  const pending = Promise.withResolvers<LocalPluginSnapshot>();
  host.selectBackground.mockReturnValueOnce(pending.promise);
  render(
    <>
      <LocalPluginCatalogBridge />
      <Detail />
    </>,
  );
  const night = await screen.findByTestId("plugin-background-select-night");
  await userEvent.click(night);
  fireEvent.click(screen.getByTestId("plugin-background-select-day"));
  expect(host.selectBackground).toHaveBeenCalledTimes(1);
  pending.reject(new Error("profile changed"));
  await screen.findByText("profile changed");
  expect(host.snapshot!.backgroundProvider).toBeNull();
  await userEvent.click(screen.getByTestId("plugin-background-select-night"));
  await screen.findByTestId("plugin-background-clear");
  expect(screen.queryByText("profile changed")).toBeNull();
});

it("offers explicit replacement and theme restoration for an unavailable appearance selection", async () => {
  host.snapshot!.backgroundProvider = { ...provider, installationId: "missing" };
  render(
    <>
      <LocalPluginCatalogBridge />
      <AppearanceSection />
    </>,
  );
  const row = within(await screen.findByTestId("appearance-background-provider"));
  await row.findByText("plugins.background.unavailable");
  expect(host.selectBackground).not.toHaveBeenCalled();
  await userEvent.click(row.getByTestId("appearance-background-trigger"));
  await userEvent.click(await screen.findByText("NIGHT · sky"));
  await waitFor(() => expect(host.snapshot!.backgroundProvider).toEqual(provider));
  await row.findByText("NIGHT · sky");
  await userEvent.click(row.getByTestId("appearance-background-trigger"));
  await userEvent.click(await screen.findByText("plugins.background.theme"));
  await waitFor(() => expect(host.snapshot!.backgroundProvider).toBeNull());
});

it("keeps the theme selected on an appearance write failure and hides the row when no providers remain", async () => {
  host.selectBackground.mockRejectedValueOnce(new Error("revision conflict"));
  render(
    <>
      <LocalPluginCatalogBridge />
      <AppearanceSection />
    </>,
  );
  const row = within(await screen.findByTestId("appearance-background-provider"));
  await userEvent.click(row.getByTestId("appearance-background-trigger"));
  await userEvent.click(await screen.findByText("DAY · sky"));
  await row.findByText("revision conflict");
  expect(row.getByTestId("appearance-background-trigger").textContent).toContain(
    "plugins.background.theme",
  );
  host.snapshot = {
    revision: host.snapshot!.revision + 1,
    backgroundProvider: null,
    installations: [],
  };
  await act(() => reloadLocalPluginCatalog());
  expect(screen.queryByTestId("appearance-background-provider")).toBeNull();
  expect(screen.queryByText("settings.sections.plugins")).toBeNull();
});
