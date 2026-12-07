import React from "react";
import type * as Reanimated from "react-native-reanimated";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { OmpPluginManagement } from "@omp-desktop/protocol/messages";
import { NativePluginDetails } from "./native-plugin-details";

// Hoisted mock factories run before static imports initialize react-native, so load it here.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  const { View } = await import("react-native");
  return {
    ...actual,
    default: { ...actual.default, View },
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
    withTiming: (value: unknown) => value,
  };
});

type ManagementClient = Pick<DaemonClient, "getOmpPluginManagement" | "updateOmpPluginManagement">;

function createManagement(overrides: Partial<OmpPluginManagement> = {}): OmpPluginManagement {
  return {
    name: "seedadapter",
    scope: "user",
    schema: {},
    settings: {},
    secretConfigured: {},
    enabledFeatures: ["trae", "super-relay"],
    availableFeatures: {
      trae: { description: "TRAE provider", default: true },
      ttadk: { description: "TTADK provider", default: true },
      "super-relay": { description: "Super Relay provider", default: true },
    },
    effectiveFeatures: ["trae", "super-relay"],
    secretInput: "unavailable",
    appliesTo: "new-or-resumed-sessions",
    overriddenSettings: [],
    featuresOverridden: false,
    ...overrides,
  };
}

function createClient(initial: OmpPluginManagement) {
  let current = initial;
  const getOmpPluginManagement = vi.fn<ManagementClient["getOmpPluginManagement"]>(async () => ({
    requestId: "get-1",
    management: current,
  }));
  const updateOmpPluginManagement = vi.fn<ManagementClient["updateOmpPluginManagement"]>(
    async (input) => {
      const nextEnabled =
        input.patch.enabledFeatures !== undefined
          ? input.patch.enabledFeatures
          : current.enabledFeatures;
      const nextSettings = { ...current.settings, ...(input.patch.settings ?? {}) };
      for (const deletedKey of input.patch.deleteSettings ?? []) {
        delete nextSettings[deletedKey];
      }
      current = {
        ...current,
        enabledFeatures: nextEnabled,
        effectiveFeatures:
          nextEnabled ??
          Object.entries(current.availableFeatures)
            .filter(([, feature]) => Boolean(feature.default))
            .map(([key]) => key),
        settings: nextSettings,
      };
      return { requestId: "update-1", management: current };
    },
  );
  return {
    client: { getOmpPluginManagement, updateOmpPluginManagement } as unknown as DaemonClient,
    getOmpPluginManagement,
    updateOmpPluginManagement,
  };
}

afterEach(() => {
  cleanup();
});

describe("NativePluginDetails", () => {
  it("aligns each feature switch horizontally with its own label and saves toggled features", async () => {
    const { client, updateOmpPluginManagement } = createClient(createManagement());
    const onChanged = vi.fn();

    render(<NativePluginDetails client={client} name="seedadapter" onChanged={onChanged} />);

    const ttadkRow = await screen.findByTestId("native-plugin-feature-ttadk");
    const ttadkSwitch = screen.getByTestId("native-plugin-feature-ttadk-switch");
    const superRelayRow = screen.getByTestId("native-plugin-feature-super-relay");
    const superRelaySwitch = screen.getByTestId("native-plugin-feature-super-relay-switch");

    const ttadkRowBox = ttadkRow.getBoundingClientRect();
    const ttadkSwitchBox = ttadkSwitch.getBoundingClientRect();
    const superRelayRowBox = superRelayRow.getBoundingClientRect();
    const superRelaySwitchBox = superRelaySwitch.getBoundingClientRect();

    // Each switch must stay within its own row vertically and sit to the right of the text column.
    expect(ttadkSwitchBox.top).toBeGreaterThanOrEqual(ttadkRowBox.top);
    expect(ttadkSwitchBox.bottom).toBeLessThanOrEqual(ttadkRowBox.bottom);
    expect(ttadkSwitchBox.left).toBeGreaterThan(ttadkRowBox.left + ttadkRowBox.width * 0.5);

    expect(superRelayRowBox.top).toBeGreaterThanOrEqual(ttadkRowBox.bottom - 1);
    expect(superRelaySwitchBox.top).toBeGreaterThanOrEqual(superRelayRowBox.top);
    expect(superRelaySwitchBox.bottom).toBeLessThanOrEqual(superRelayRowBox.bottom);

    // Re-clicking custom mode while already in custom mode must not wipe existing selections.
    fireEvent.click(screen.getByTestId("native-plugin-features-mode-custom"));
    fireEvent.click(ttadkSwitch);
    fireEvent.click(screen.getByTestId("native-plugin-save"));

    await waitFor(() => expect(updateOmpPluginManagement).toHaveBeenCalledTimes(1));
    expect(updateOmpPluginManagement).toHaveBeenCalledWith({
      name: "seedadapter",
      scope: "user",
      cwd: undefined,
      patch: {
        settings: {},
        deleteSettings: [],
        enabledFeatures: ["trae", "super-relay", "ttadk"],
      },
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("lets users toggle directly out of default mode without wiping other default features", async () => {
    const { client, updateOmpPluginManagement } = createClient(
      createManagement({
        enabledFeatures: null,
        effectiveFeatures: ["trae", "ttadk", "super-relay"],
      }),
    );

    render(<NativePluginDetails client={client} name="seedadapter" />);

    const superRelaySwitch = await screen.findByTestId("native-plugin-feature-super-relay-switch");
    fireEvent.click(superRelaySwitch);
    const saveButton = screen.getByTestId("native-plugin-save");
    fireEvent.click(saveButton);

    await waitFor(() => expect(updateOmpPluginManagement).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(saveButton.getAttribute("aria-disabled")).toBe("true"));
    expect(updateOmpPluginManagement).toHaveBeenCalledWith({
      name: "seedadapter",
      scope: "user",
      cwd: undefined,
      patch: {
        settings: {},
        deleteSettings: [],
        enabledFeatures: ["trae", "ttadk"],
      },
    });

    // All features can still be turned off in custom mode to persist an empty selection.
    fireEvent.click(screen.getByTestId("native-plugin-feature-trae-switch"));
    fireEvent.click(screen.getByTestId("native-plugin-feature-ttadk-switch"));
    fireEvent.click(saveButton);

    await waitFor(() => expect(updateOmpPluginManagement).toHaveBeenCalledTimes(2));
    expect(updateOmpPluginManagement).toHaveBeenLastCalledWith({
      name: "seedadapter",
      scope: "user",
      cwd: undefined,
      patch: {
        settings: {},
        deleteSettings: [],
        enabledFeatures: [],
      },
    });
  });

  it("validates numeric settings and renders boolean settings with inline switches", async () => {
    const { client, updateOmpPluginManagement } = createClient(
      createManagement({
        availableFeatures: {},
        enabledFeatures: null,
        effectiveFeatures: [],
        schema: {
          enableCache: { type: "boolean", description: "Cache responses" },
          maxRetries: { type: "number", description: "Retry limit", min: 0, max: 5 },
        },
        settings: {
          enableCache: false,
          maxRetries: 2,
        },
      }),
    );

    render(<NativePluginDetails client={client} name="seedadapter" />);

    const boolRow = await screen.findByTestId("native-plugin-setting-enableCache");
    const boolSwitch = screen.getByTestId("native-plugin-setting-enableCache-switch");
    expect(boolSwitch.getBoundingClientRect().left).toBeGreaterThan(
      boolRow.getBoundingClientRect().left + boolRow.getBoundingClientRect().width * 0.5,
    );

    // Invalid number blocks save and surfaces an alert.
    const input = screen.getByDisplayValue("2");
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.click(screen.getByTestId("native-plugin-save"));

    await screen.findByRole("alert");
    expect(updateOmpPluginManagement).not.toHaveBeenCalled();

    // Valid edit + boolean toggle saves cleanly.
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.click(boolSwitch);
    fireEvent.click(screen.getByTestId("native-plugin-save"));

    await waitFor(() => expect(updateOmpPluginManagement).toHaveBeenCalledTimes(1));
    expect(updateOmpPluginManagement).toHaveBeenCalledWith({
      name: "seedadapter",
      scope: "user",
      cwd: undefined,
      patch: {
        settings: { maxRetries: 3, enableCache: true },
        deleteSettings: [],
      },
    });
  });
});
