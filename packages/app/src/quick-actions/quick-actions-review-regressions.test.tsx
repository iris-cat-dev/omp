/**
 * @vitest-environment jsdom
 */
import { i18n as testI18n } from "@/i18n/i18next";
import React from "react";
import { act, fireEvent } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { ActionEvent, ActionFile, RunSummary } from "@omp-desktop/protocol/quick-actions";
import {
  mergeEventsBySeq,
  mergeRunPageIntoCache,
  mergeRunSummaryIntoCache,
  type QuickActionRunsCache,
} from "@/quick-actions/quick-action-runs-cache";
import {
  buildInitialFormDraft,
  parseStrictQuickActionYamlDraft,
  serializeDraftToYaml,
} from "@/quick-actions/editor-draft";
import { QuickActionEditorModal } from "@/quick-actions/quick-action-editor-modal";

type SaveQuickActionInput = Parameters<DaemonClient["saveQuickAction"]>[0];

void testI18n;

const { theme } = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16, 6: 24 },
    borderWidth: { 1: 1 },
    borderRadius: { sm: 4, md: 6, lg: 8 },
    fontSize: { xs: 11, sm: 13, base: 14 },
    fontFamily: { mono: "monospace", sans: "sans-serif" },
    fontWeight: { normal: "400", medium: "500", semibold: "600" },
    colors: {
      foreground: "#fff",
      foregroundMuted: "#aaa",
      surface0: "#111",
      surface1: "#181818",
      surface2: "#222",
      border: "#333",
      borderAccent: "#444",
    },
  },
}));

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
}));

vi.mock("lucide-react-native", () => {
  const icon = (name: string) => () => React.createElement("span", { "data-icon": name });
  return {
    ArrowDown: icon("ArrowDown"),
    ArrowUp: icon("ArrowUp"),
    Plus: icon("Plus"),
    Trash2: icon("Trash2"),
  };
});

vi.mock("@/components/adaptive-modal-sheet", () => ({
  SHEET_HORIZONTAL_PADDING_SCALE: 6,
  AdaptiveModalSheet: ({
    visible,
    children,
    footer,
    testID,
  }: {
    visible: boolean;
    children: React.ReactNode;
    footer?: React.ReactNode;
    testID?: string;
  }) => (visible ? React.createElement("div", { "data-testid": testID }, children, footer) : null),
}));

vi.mock("@/components/combined-model-selector", () => ({
  CombinedModelSelector: () => React.createElement("div", { "data-testid": "model-selector" }),
}));

vi.mock("@/composer/agent-controls/model-settings-panel", () => ({
  ModelSettingsPanel: () => null,
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [],
    isLoading: false,
    isRefreshing: false,
    refetchIfStale: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    title,
    description,
    children,
    testID,
  }: {
    title?: string;
    description?: string;
    children?: React.ReactNode;
    testID?: string;
  }) =>
    React.createElement(
      "div",
      { "data-testid": testID },
      title ? React.createElement("strong", null, title) : null,
      description ? React.createElement("p", null, description) : null,
      children,
    ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", "data-testid": testID, disabled: Boolean(disabled), onClick: onPress },
      children,
    ),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "spinner" }),
}));

vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    options,
    value,
    onValueChange,
    testID,
  }: {
    options: Array<{ value: string; label: string; disabled?: boolean }>;
    value: string;
    onValueChange: (val: string) => void;
    testID?: string;
  }) =>
    React.createElement(
      "div",
      { "data-testid": testID, "data-value": value },
      options.map((opt) =>
        React.createElement(
          "button",
          {
            key: opt.value,
            type: "button",
            "data-testid": `${testID}-${opt.value}`,
            disabled: Boolean(opt.disabled),
            onClick: () => onValueChange(opt.value),
          },
          opt.label,
        ),
      ),
    ),
}));

vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: React.forwardRef(
    (
      {
        initialValue,
        onChangeText,
        testID,
        multiline,
      }: {
        initialValue?: string;
        onChangeText?: (text: string) => void;
        testID?: string;
        multiline?: boolean;
      },
      ref: React.ForwardedRef<{ replaceText: (text: string) => void }>,
    ) => {
      const [val, setVal] = React.useState(initialValue ?? "");
      React.useImperativeHandle(ref, () => ({
        replaceText: (next: string) => setVal(next),
      }));
      const Tag = multiline ? "textarea" : "input";
      return React.createElement(Tag, {
        "data-testid": testID,
        value: val,
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          setVal(e.target.value);
          onChangeText?.(e.target.value);
        },
      });
    },
  ),
}));

describe("Quick Actions review regressions — P2-4: daemon restart interrupted state vs client cache", () => {
    it("transitions cached active run to interrupted even when recovered version is lower than pre-restart streamed version", () => {
      const baseSummary: RunSummary = {
        runId: "run-restart-1",
        workspaceId: "ws-1",
        projectId: "proj-1",
        actionId: "checks",
        name: "Checks",
        mode: "fallback",
        version: 5,
        state: "running",
        startedAt: "2026-12-21T00:00:00.000Z",
        currentStep: 1,
        totalSteps: 1,
        activity: "Checks",
      };

      const preRestartCache: QuickActionRunsCache = {
        active: [baseSummary],
        history: [],
        nextBefore: null,
        errors: [],
        versionByRunId: { [baseSummary.runId]: 5 },
      };

      const postRestartPage = {
        runs: [
          {
            ...baseSummary,
            state: "interrupted" as const,
            endedAt: "2026-12-21T00:01:00.000Z",
            version: 3, // Lower than pre-restart in-memory stream version 5!
          },
        ],
        nextBefore: null,
        errors: [],
      };

      const merged = mergeRunPageIntoCache(preRestartCache, postRestartPage, "initial");
      expect(merged.active).toHaveLength(0);
      expect(merged.history).toHaveLength(1);
      expect(merged.history[0]?.state).toBe("interrupted");

      // Stale active push cannot resurrect the already-terminal interrupted run.
      const stalePush = mergeRunSummaryIntoCache(merged, {
        ...baseSummary,
        state: "running",
        version: 9,
      });
      expect(stalePush.accepted).toBe(false);
      expect(stalePush.cache.active).toHaveLength(0);
      expect(stalePush.cache.history[0]?.state).toBe("interrupted");
    });
  });

  describe("P1-3: client-side retained event cap", () => {
    it("evicts oldest events beyond 1 MiB during continuous incremental streaming without reset", () => {
      const payload = "X".repeat(16 * 1024);
      let retained: ActionEvent[] = [];
      for (let seq = 1; seq <= 100; seq += 1) {
        retained = mergeEventsBySeq(
          retained,
          [
            {
              seq,
              at: "2026-12-21T00:00:00.000Z",
              kind: "log",
              step: 1,
              stream: "stdout",
              text: payload,
            },
          ],
          false,
        );
      }

      const retainedBytes = retained.reduce((sum, ev) => sum + JSON.stringify(ev).length + 1, 0);
      expect(retainedBytes).toBeLessThanOrEqual(1024 * 1024);
      expect(retained[0]!.seq).toBeGreaterThan(1);
      expect(retained.at(-1)!.seq).toBe(100);
    });
  });

  describe("P2-5: single authoritative draft, bidirectional Form <-> YAML sync, and conflict protection", () => {
    let container: HTMLDivElement | null = null;
    let root: ReturnType<typeof createRoot> | null = null;

    beforeEach(() => {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      container?.remove();
      container = null;
    });

    it("preserves comments in serializeDraftToYaml and validates strict YAML in parseStrictQuickActionYamlDraft", () => {
      const action: ActionFile = {
        id: "checks",
        revision: "rev-1",
        definition: { name: "Checks", command: "npm test" },
      };
      const baseYaml = "# Project check comment\nname: Checks\ncommand: npm test\n";
      const draft = buildInitialFormDraft({ kind: "edit", action }, ["checks"]);
      draft.command = "npm run lint";

      const yaml = serializeDraftToYaml(draft, baseYaml, "checks.yaml");
      expect(yaml).toContain("# Project check comment");
      expect(yaml).toContain("command: npm run lint");

      const invalid = parseStrictQuickActionYamlDraft("name: [unclosed", "checks.yaml");
      expect(invalid.ok).toBe(false);
    });

    it("preserves edits across Form <-> YAML round-trips, blocks switching on invalid YAML, and saves all edits", async () => {
      const diskYaml = "# Top comment\nname: Checks\ncommand: npm test\n";
      const action: ActionFile = {
        id: "checks",
        revision: "rev-1",
        definition: { name: "Checks", command: "npm test" },
      };
      const saveMock = vi.fn<(input: SaveQuickActionInput) => Promise<ActionFile>>(async () => ({
        ...action,
        revision: "rev-2",
        definition: { name: "Updated Checks", command: "npm run lint", description: "Fast lint" },
      }));
      const mockClient = {
        readQuickAction: vi.fn(async () => ({ yaml: diskYaml, revision: "rev-1" })),
        saveQuickAction: saveMock,
        listQuickActions: vi.fn(async () => ({ files: [action], watchPath: ".agent/actions" })),
      } as unknown as DaemonClient;
      const onSaved = vi.fn();

      await act(async () => {
        root!.render(
          <QuickActionEditorModal
            visible
            serverId="srv-1"
            projectId="proj-1"
            client={mockClient}
            target={{ kind: "edit", action }}
            existingIds={["checks"]}
            latestDiskRevision="rev-1"
            onClose={vi.fn()}
            onSaved={onSaved}
          />,
        );
      });
      await act(async () => {});

      // 1. Edit command in Form: npm test -> npm run lint
      const cmdInput = container!.querySelector(
        '[data-testid="quick-action-command-input"]',
      ) as HTMLTextAreaElement;
      expect(cmdInput.value).toBe("npm test");
      await act(async () => {
        fireEvent.change(cmdInput, { target: { value: "npm run lint" } });
      });

      // 2. Switch to Raw YAML -> MUST reflect npm run lint AND preserve # Top comment
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-tab-yaml"]')!);
      });
      const yamlInput = container!.querySelector(
        '[data-testid="quick-action-yaml-input"]',
      ) as HTMLTextAreaElement;
      expect(yamlInput.value).toContain("# Top comment");
      expect(yamlInput.value).toContain("command: npm run lint");
      expect(yamlInput.value).not.toContain("npm test");

      // 3. Enter invalid YAML and attempt switching to Form -> stays on YAML & preserves input
      await act(async () => {
        fireEvent.change(yamlInput, { target: { value: "name: [broken" } });
      });
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-tab-form"]')!);
      });
      expect(container!.querySelector('[data-testid="quick-action-validation-error"]')).not.toBeNull();
      expect(
        (container!.querySelector('[data-testid="quick-action-yaml-input"]') as HTMLTextAreaElement)
          .value,
      ).toBe("name: [broken");

      // 4. Write valid YAML with comment + renamed title and switch to Form -> synced to Form
      const editedYaml = "# Top comment\n# YAML note\nname: Updated Checks\ncommand: npm run lint\n";
      await act(async () => {
        fireEvent.change(container!.querySelector('[data-testid="quick-action-yaml-input"]')!, {
          target: { value: editedYaml },
        });
      });
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-tab-form"]')!);
      });
      const nameInput = container!.querySelector(
        '[data-testid="quick-action-name-input"]',
      ) as HTMLInputElement;
      expect(nameInput.value).toBe("Updated Checks");

      // 5. Also edit description in Form and save -> preserves YAML note + all edits!
      const descInput = container!.querySelector(
        '[data-testid="quick-action-description-input"]',
      ) as HTMLInputElement;
      await act(async () => {
        fireEvent.change(descInput, { target: { value: "Fast lint" } });
      });
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-save"]')!);
      });

      expect(saveMock).toHaveBeenCalledTimes(1);
      const saveArg = saveMock.mock.calls[0]![0];
      expect(saveArg.expectedRevision).toBe("rev-1");
      expect("yaml" in saveArg).toBe(true);
      if ("yaml" in saveArg) {
        expect(saveArg.yaml).toContain("# Top comment");
        expect(saveArg.yaml).toContain("# YAML note");
        expect(saveArg.yaml).toContain("name: Updated Checks");
        expect(saveArg.yaml).toContain("command: npm run lint");
        expect(saveArg.yaml).toContain("description: Fast lint");
      }
      expect(onSaved).toHaveBeenCalledTimes(1);
    });

    it("keeps expectedRevision pinned on external file change until explicit reload and triggers stale conflict on save", async () => {
      const action: ActionFile = {
        id: "checks",
        revision: "rev-1",
        definition: { name: "Checks", command: "npm test" },
      };
      const updatedActionOnDisk: ActionFile = {
        id: "checks",
        revision: "rev-2",
        definition: { name: "Checks", command: "npm run external-edit" },
      };
      const staleErr = Object.assign(new Error("Action file changed on disk."), {
        code: "action_stale",
      });
      const saveMock = vi
        .fn<(input: SaveQuickActionInput) => Promise<ActionFile>>()
        .mockRejectedValueOnce(staleErr)
        .mockResolvedValueOnce({ ...updatedActionOnDisk, revision: "rev-3" });
      const mockClient = {
        // Disk was ALREADY modified externally to rev-2 while the editor opened rev-1
        readQuickAction: vi.fn(async () => ({
          yaml: "name: Checks\ncommand: npm run external-edit\n",
          revision: "rev-2",
        })),
        saveQuickAction: saveMock,
        listQuickActions: vi.fn(async () => ({
          files: [updatedActionOnDisk],
          watchPath: ".agent/actions",
        })),
      } as unknown as DaemonClient;

      await act(async () => {
        root!.render(
          <QuickActionEditorModal
            visible
            serverId="srv-1"
            projectId="proj-1"
            client={mockClient}
            target={{ kind: "edit", action }}
            existingIds={["checks"]}
            latestDiskRevision="rev-2"
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />,
        );
      });
      await act(async () => {});

      // External change warning is visible, AND switching to YAML keeps user's draft (npm test),
      // NOT silently overwriting expectedRevision to rev-2!
      expect(container!.querySelector('[data-testid="quick-action-external-change"]')).not.toBeNull();
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-tab-yaml"]')!);
      });
      expect(
        (container!.querySelector('[data-testid="quick-action-yaml-input"]') as HTMLTextAreaElement)
          .value,
      ).toContain("command: npm test");

      // Saving MUST send pinned rev-1, triggering action_stale instead of overwriting rev-2!
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-save"]')!);
      });
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(saveMock.mock.calls[0]![0].expectedRevision).toBe("rev-1");
      expect(container!.querySelector('[data-testid="quick-action-stale-conflict"]')).not.toBeNull();

      // Explicit Reload from disk updates baseline + revision to rev-2, allowing save to proceed.
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-stale-reload"]')!);
      });
      await act(async () => {});
      expect(
        (container!.querySelector('[data-testid="quick-action-yaml-input"]') as HTMLTextAreaElement)
          .value,
      ).toContain("command: npm run external-edit");

      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-save"]')!);
      });
      expect(saveMock).toHaveBeenCalledTimes(2);
      expect(saveMock.mock.calls[1]![0].expectedRevision).toBe("rev-2");
    });

    it("allows switching back from YAML to Form on an untouched incomplete create draft even after a validation error", async () => {
      const mockClient = {
        readQuickAction: vi.fn(),
        saveQuickAction: vi.fn(),
        listQuickActions: vi.fn(async () => ({ files: [], watchPath: ".agent/actions" })),
      } as unknown as DaemonClient;

      await act(async () => {
        root!.render(
          <QuickActionEditorModal
            visible
            serverId="srv-1"
            projectId="proj-1"
            client={mockClient}
            target={{ kind: "create" }}
            existingIds={[]}
            latestDiskRevision={null}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />,
        );
      });

      // Switch to AI execution mode with empty name/prompt, then open Raw YAML.
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-mode-control-agent"]')!);
      });
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-tab-yaml"]')!);
      });
      expect(
        (container!.querySelector('[data-testid="quick-action-yaml-input"]') as HTMLTextAreaElement)
          .value,
      ).toContain('name: ""');

      // Saving untouched empty YAML shows the validation error.
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-save"]')!);
      });
      expect(container!.querySelector('[data-testid="quick-action-validation-error"]')).not.toBeNull();

      // Switching back to Form MUST succeed, clear the error, and keep agent mode selected.
      await act(async () => {
        fireEvent.click(container!.querySelector('[data-testid="quick-action-editor-tab-form"]')!);
      });
      expect(
        container!.querySelector('[data-testid="quick-action-editor-tab"]')?.getAttribute("data-value"),
      ).toBe("form");
      expect(container!.querySelector('[data-testid="quick-action-validation-error"]')).toBeNull();
      expect(
        container!.querySelector('[data-testid="quick-action-mode-control"]')?.getAttribute("data-value"),
      ).toBe("agent");
    });
  });
