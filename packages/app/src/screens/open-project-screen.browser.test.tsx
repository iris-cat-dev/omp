import React, { act, createElement } from "react";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { View as NativeView } from "react-native";
import {
  BaseNavigationContainer,
  createNavigationContainerRef,
  createNavigatorFactory,
  StackActions,
  StackRouter,
  useNavigationBuilder,
} from "@react-navigation/native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  APP_SETTINGS_KEY,
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_CLIENT_SETTINGS,
} from "@/hooks/use-settings/storage";
import type { AppSettings } from "@/hooks/use-settings/storage";
import { darkTheme, lightTheme } from "@/styles/theme";
import type { Theme } from "@/styles/theme";
import { returnFromSettings } from "@/navigation/settings-navigation";
import {
  navigateToHostWorkspaceRoute,
  registerWorkspaceRouteNavigationRef,
} from "@/navigation/workspace-route-navigation";
import { OpenProjectScreen } from "./open-project-screen";

const state = vi.hoisted(() => ({
  values: new Map<string, string>(),
  pendingRead: null as Promise<string | null> | null,
  theme: null as Theme | null,
  backgroundStatus: "idle" as "idle" | "loading" | "ready" | "error",
  backgroundListeners: new Set<() => void>(),
  openPicker: vi.fn(),
  openAgentList: vi.fn(),
  push: vi.fn(),
  hasWorkspace: false,
  renderPoster: vi.fn(),
  initPoster: vi.fn(async () => undefined),
  createStencil: vi.fn(),
  freeStencil: vi.fn(),
}));

// Keep the real settings hook, persistence path, homepage, switch and tiles. Only the
// desktop/runtime boundaries and GPU renderer are replaced for this browser regression.
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => state.pendingRead ?? state.values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      state.values.set(key, value);
    },
    removeItem: async (key: string) => {
      state.values.delete(key);
    },
  },
}));
vi.mock("@/desktop/host", () => ({
  isElectronRuntime: () => false,
  isElectronRuntimeMac: () => false,
  getDesktopHost: () => null,
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  DEFAULT_DESKTOP_SETTINGS: {},
  loadDesktopSettings: vi.fn(),
  migrateLegacyDesktopSettings: vi.fn(),
  useDesktopSettings: vi.fn(),
}));
vi.mock("@/plugins/background", () => ({
  usePluginBackgroundState: () => ({
    status: React.useSyncExternalStore(
      (listener) => {
        state.backgroundListeners.add(listener);
        return () => {
          state.backgroundListeners.delete(listener);
        };
      },
      () => state.backgroundStatus,
      () => state.backgroundStatus,
    ),
    opacity: 0.85,
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => (key === "openProject.motion.accessibilityLabel" ? "Home animations" : key),
  }),
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: state.push }),
  router: {
    dismissTo: (path: string) => navigation.dispatch(StackActions.popTo(path)),
    replace: (path: string) => navigation.dispatch(StackActions.replace(path)),
  },
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToLastWorkspace: () => {
    if (!state.hasWorkspace) return false;
    navigateToHostWorkspaceRoute("/h/local-test/workspace/last");
    return true;
  },
}));
vi.mock("@/hooks/use-open-add-project", () => ({ useOpenAddProject: () => state.openPicker }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => "local-test" }));
vi.mock("@/hooks/use-open-project", () => ({ useOpenProject: () => vi.fn() }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostRuntimeClient: () => null,
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: (selector: (store: { openDesktopAgentList: () => void }) => unknown) =>
    selector({ openDesktopAgentList: state.openAgentList }),
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/components/import-session-sheet", () => ({ ImportSessionSheet: () => null }));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: (props: React.ComponentProps<typeof NativeView>) => createElement(NativeView, props),
  },
  Easing: { ease: "ease", inOut: (value: unknown) => value },
  interpolateColor: (value: number, _input: number[], output: string[]) =>
    value >= 1 ? output[1] : output[0],
  useAnimatedStyle: (factory: () => unknown) => factory(),
  useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
  withTiming: (value: unknown) => value,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: <T extends object>(styles: T | ((theme: Theme) => T)): T => {
      if (typeof styles !== "function") return styles;
      // Defer theme evaluation until render, after the test selects a real app theme.
      const factory = styles as (theme: Theme) => T;
      return new Proxy({} as T, {
        get: (_target, property) => Reflect.get(factory(state.theme!), property),
      });
    },
  },
  useUnistyles: () => ({ theme: state.theme!, rt: { breakpoint: "md" } }),
  withUnistyles:
    <Props extends object>(
      Component: ComponentType<Props>,
      mapTheme?: (theme: Theme) => Partial<Props>,
    ) =>
    (props: Props) =>
      createElement(Component, { ...mapTheme?.(state.theme!), ...props }),
}));

// Keep inactive screens mounted, as Expo's web stack does. Use the real stack
// reducer and focus context so both the route history and the DOM are observable.
const navigation = createNavigationContainerRef();
const Stack = createNavigatorFactory(function TestStack({ children }: React.PropsWithChildren) {
  const {
    state: stack,
    descriptors,
    NavigationContent,
  } = useNavigationBuilder(StackRouter, {
    children,
  });
  return (
    <NavigationContent>
      {stack.routes.map((route) => descriptors[route.key].render())}
    </NavigationContent>
  );
})();
const EmptyScreen = () => null;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let gpuDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.values.clear();
  state.pendingRead = null;
  state.theme = darkTheme;
  state.backgroundStatus = "idle";
  state.hasWorkspace = false;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  state.createStencil.mockImplementation(() => ({
    free: state.freeStencil,
    render: state.renderPoster,
    resize: vi.fn(),
  }));
  window.__OMP_POSTER_MODULE__ = {
    init: state.initPoster,
    createStencil: state.createStencil,
  };
  gpuDescriptor = Object.getOwnPropertyDescriptor(navigator, "gpu");
  Object.defineProperty(navigator, "gpu", { configurable: true, value: {} });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  container.style.cssText = "width: 1000px; height: 800px; display: flex";
  document.body.append(container);
  root = createRoot(container);
  return registerWorkspaceRouteNavigationRef(navigation);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await queryClient.cancelQueries();
  queryClient.clear();
  container.remove();
  delete window.__OMP_POSTER_MODULE__;
  if (gpuDescriptor) Object.defineProperty(navigator, "gpu", gpuDescriptor);
  else Reflect.deleteProperty(navigator, "gpu");
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderHome(settings?: Partial<AppSettings>): Promise<void> {
  if (settings) {
    const initialSettings = { ...DEFAULT_CLIENT_SETTINGS, ...settings };
    state.values.set(APP_SETTINGS_KEY, JSON.stringify(initialSettings));
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, initialSettings);
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BaseNavigationContainer ref={navigation}>
          <Stack.Navigator>
            <Stack.Screen name="/open-project" component={OpenProjectScreen} />
            <Stack.Screen name="/settings" component={EmptyScreen} />
            <Stack.Screen name="h/[serverId]" component={EmptyScreen} />
          </Stack.Navigator>
        </BaseNavigationContainer>
      </QueryClientProvider>,
    );
  });
}

async function advanceFrames(count = 3) {
  for (let i = 0; i < count; i++) {
    const { promise, resolve } = Promise.withResolvers<number>();
    window.requestAnimationFrame(resolve);
    await promise;
  }
}

function stackRoutes() {
  return navigation.getRootState()!.routes;
}

async function pushScreen(name: string) {
  await act(async () => navigation.dispatch(StackActions.push(name)));
}

it("pops settings back to the original chooser without retaining animated pages", async () => {
  await renderHome({ homeAnimationsEnabled: true });
  await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());
  const initialRoutes = stackRoutes();
  const canvas = container.querySelector("canvas");
  for (let i = 0; i < 3; i++) {
    await pushScreen("/settings");
    expect(container.querySelector("canvas")).toBe(canvas);
    state.renderPoster.mockClear();
    await advanceFrames();
    expect(state.renderPoster).not.toHaveBeenCalled();

    await act(async () => returnFromSettings({ kind: "root" }));
    expect(stackRoutes()).toEqual(initialRoutes);
    await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(state.createStencil).toHaveBeenCalledOnce();
    expect(state.freeStencil).not.toHaveBeenCalled();
  }
});

it("returns past Home to an existing workspace without reviving hidden posters", async () => {
  await renderHome({ homeAnimationsEnabled: true });
  await act(async () => navigation.dispatch(StackActions.replace("h/[serverId]")));
  state.hasWorkspace = true;
  const workspaceKey = stackRoutes()[0].key;
  for (let i = 0; i < 2; i++) {
    await pushScreen("/open-project");
    await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());
    await pushScreen("/settings");
    await act(async () => returnFromSettings({ kind: "root" }));
    expect(stackRoutes()).toMatchObject([{ key: workspaceKey }]);
    state.renderPoster.mockClear();
    await advanceFrames();
    expect(state.renderPoster).not.toHaveBeenCalled();
    expect(container.querySelector("canvas")).toBeNull();
  }
});

it("holds a stencil that finishes loading under Settings until Home actually regains focus", async () => {
  const stencil = { free: vi.fn(), render: vi.fn(), resize: vi.fn() };
  const pending = Promise.withResolvers<typeof stencil>();
  state.createStencil.mockReturnValueOnce(pending.promise);
  await renderHome({ homeAnimationsEnabled: true });
  await vi.waitFor(() => expect(state.createStencil).toHaveBeenCalledOnce());
  await pushScreen("/settings");

  pending.resolve(stencil);
  window.dispatchEvent(new Event("pageshow"));
  await advanceFrames();
  expect(stencil.resize).not.toHaveBeenCalled();
  expect(stencil.render).not.toHaveBeenCalled();
  expect(stencil.free).not.toHaveBeenCalled();

  await act(async () => returnFromSettings({ kind: "root" }));
  await advanceFrames();
  expect(stencil.render).toHaveBeenCalled();
  expect(state.createStencil).toHaveBeenCalledOnce();
});

it("frees a late stencil without disturbing the next focused home", async () => {
  const stale = { free: vi.fn(), render: vi.fn(), resize: vi.fn() };
  const late = Promise.withResolvers<typeof stale>();
  state.createStencil.mockReturnValueOnce(late.promise);
  await renderHome({ homeAnimationsEnabled: true });
  await vi.waitFor(() => expect(state.createStencil).toHaveBeenCalledOnce());
  await act(async () => navigation.dispatch(StackActions.replace("/open-project")));
  await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());

  state.renderPoster.mockClear();
  late.resolve(stale);
  await advanceFrames();
  expect(stale.render).not.toHaveBeenCalled();
  expect(stale.free).toHaveBeenCalledOnce();
  expect(state.renderPoster).toHaveBeenCalled();
  expect(state.freeStencil).not.toHaveBeenCalled();
  expect(container.querySelectorAll("canvas")).toHaveLength(1);
});

it("does not restart a covered poster on app activation or when preferences change", async () => {
  await renderHome({ homeAnimationsEnabled: true });
  await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());
  await pushScreen("h/[serverId]");
  state.hasWorkspace = true;
  await pushScreen("/settings");
  await act(async () => returnFromSettings({ kind: "root" }));
  expect(stackRoutes().map((route) => route.name)).toEqual(["/open-project", "h/[serverId]"]);
  state.renderPoster.mockClear();

  await setBackgroundActive(true);
  expect(state.freeStencil).toHaveBeenCalledOnce();
  await setBackgroundActive(false);
  window.dispatchEvent(new Event("pageshow"));
  await advanceFrames();
  expect(state.renderPoster).not.toHaveBeenCalled();
  expect(state.createStencil).toHaveBeenCalledOnce();

  await act(async () => navigation.goBack());
  await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());
  expect(state.createStencil).toHaveBeenCalledTimes(2);
});

it("pauses drawing on blur, page hide and document hide, even on resize or motion changes", async () => {
  const focused = vi.spyOn(document, "hasFocus");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const reduced = vi.spyOn(motion, "matches", "get").mockReturnValue(false);
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === motion.media ? motion : matchMedia(query),
  );
  await renderHome({ homeAnimationsEnabled: true });
  await vi.waitFor(() => expect(state.renderPoster).toHaveBeenCalled());

  focused.mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event("blur"));
  });
  state.renderPoster.mockClear();
  container.style.width = "900px";
  await advanceFrames();
  expect(state.renderPoster).not.toHaveBeenCalled();

  act(() => {
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    focused.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
  });
  reduced.mockReturnValue(true);
  motion.dispatchEvent(new Event("change"));
  container.style.width = "850px";
  await advanceFrames();
  expect(state.renderPoster).not.toHaveBeenCalled();

  act(() => {
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await advanceFrames();
  expect(state.renderPoster).toHaveBeenCalledOnce();
  reduced.mockReturnValue(false);
  motion.dispatchEvent(new Event("change"));
  state.renderPoster.mockClear();
  await advanceFrames();
  expect(state.renderPoster.mock.calls.length).toBeGreaterThan(1);

  window.dispatchEvent(new Event("pagehide"));
  state.renderPoster.mockClear();
  await advanceFrames();
  expect(state.renderPoster).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("pageshow"));
  await advanceFrames();
  expect(state.renderPoster).toHaveBeenCalled();
  expect(state.createStencil).toHaveBeenCalledOnce();
});

function homeBackground(): string {
  return getComputedStyle(container.firstElementChild!).backgroundImage;
}

function motionSwitch(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[role="switch"][aria-label="Home animations"]');
}

async function setBackgroundActive(active: boolean): Promise<void> {
  await act(async () => {
    state.backgroundStatus = active ? "ready" : "idle";
    for (const listener of state.backgroundListeners) listener();
  });
  await vi.waitFor(() => {
    expect(motionSwitch() !== null).toBe(!active);
  });
}

it.each([true, false])(
  "hides wallpaper-conflicting effects and restores the saved animation choice (%s)",
  async (storedPreference) => {
    await renderHome({ homeAnimationsEnabled: storedPreference });
    expect(motionSwitch()?.getAttribute("aria-checked")).toBe(String(storedPreference));
    const initialBackground = homeBackground();
    expect(initialBackground).not.toBe("none");
    if (storedPreference) {
      await vi.waitFor(() => expect(state.createStencil).toHaveBeenCalledOnce());
    }
    expect(container.querySelector("canvas") !== null).toBe(storedPreference);

    // Exercise the actual switch and save path, not just an injected render prop.
    await act(async () => userEvent.click(motionSwitch()!));
    const chosenPreference = !storedPreference;
    await vi.waitFor(() => {
      expect(motionSwitch()?.getAttribute("aria-checked")).toBe(String(chosenPreference));
      expect(JSON.parse(state.values.get(APP_SETTINGS_KEY)!).homeAnimationsEnabled).toBe(
        chosenPreference,
      );
    });
    if (chosenPreference) {
      await vi.waitFor(() => expect(state.createStencil).toHaveBeenCalledOnce());
    }
    expect(container.querySelector("canvas") !== null).toBe(chosenPreference);
    expect(homeBackground()).toBe(initialBackground);

    await setBackgroundActive(true);
    expect(motionSwitch()).toBeNull();
    expect(container.querySelector("canvas")).toBeNull();
    expect(homeBackground()).toBe("none");
    expect(state.freeStencil).toHaveBeenCalledOnce();
    expect(JSON.parse(state.values.get(APP_SETTINGS_KEY)!).homeAnimationsEnabled).toBe(
      chosenPreference,
    );

    const addProject = container.querySelector<HTMLElement>('[data-testid="open-project-submit"]')!;
    const providers = container.querySelector<HTMLElement>(
      '[data-testid="open-project-providers"]',
    )!;
    await act(async () => userEvent.hover(addProject));
    expect(getComputedStyle(addProject).transitionProperty).not.toContain("transform");
    await act(async () => userEvent.click(addProject));
    await act(async () => userEvent.click(providers));
    await act(async () => userEvent.unhover(providers));
    expect(state.openPicker).toHaveBeenCalledOnce();
    expect(state.push).toHaveBeenCalledOnce();

    await setBackgroundActive(false);
    expect(motionSwitch()?.getAttribute("aria-checked")).toBe(String(chosenPreference));
    expect(homeBackground()).toBe(initialBackground);
    expect(getComputedStyle(addProject).transitionProperty.includes("transform")).toBe(
      chosenPreference,
    );
    await vi.waitFor(() => {
      expect(container.querySelector("canvas") !== null).toBe(chosenPreference);
      expect(state.createStencil).toHaveBeenCalledTimes(chosenPreference ? 2 : 1);
    });

    await setBackgroundActive(true);
    expect(motionSwitch()).toBeNull();
    expect(container.querySelector("canvas")).toBeNull();
    expect(homeBackground()).toBe("none");
    expect(JSON.parse(state.values.get(APP_SETTINGS_KEY)!).homeAnimationsEnabled).toBe(
      chosenPreference,
    );
  },
);

it("does not flash a switch or initialize the poster before wallpaper settings load", async () => {
  const { promise, resolve: finishRead } = Promise.withResolvers<string | null>();
  state.pendingRead = promise;
  await renderHome();
  expect(motionSwitch()).toBeNull();
  expect(homeBackground()).toBe("none");
  expect(container.querySelector("canvas")).toBeNull();
  expect(state.initPoster).not.toHaveBeenCalled();

  await act(async () => {
    state.backgroundStatus = "ready";
    for (const listener of state.backgroundListeners) listener();
    finishRead(JSON.stringify(DEFAULT_CLIENT_SETTINGS));
  });
  await vi.waitFor(() => {
    expect(
      queryClient.getQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY)?.homeAnimationsEnabled,
    ).toBe(true);
  });
  expect(motionSwitch()).toBeNull();
  expect(homeBackground()).toBe("none");
  expect(state.initPoster).not.toHaveBeenCalled();
  state.pendingRead = null;
  await setBackgroundActive(false);
  expect(motionSwitch()?.getAttribute("aria-checked")).toBe("true");
});

it("retains light-theme behavior when wallpaper is disabled again", async () => {
  state.theme = lightTheme;
  state.backgroundStatus = "ready";
  await renderHome({ homeAnimationsEnabled: true });
  expect(motionSwitch()).toBeNull();
  await setBackgroundActive(false);
  expect(motionSwitch()?.getAttribute("aria-checked")).toBe("true");
  expect(container.querySelector("canvas")).toBeNull();
  expect(homeBackground()).toBe("none");
  expect(state.initPoster).not.toHaveBeenCalled();
});
