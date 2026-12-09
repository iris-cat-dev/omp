// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { SubagentRow } from "./select";
import { SubagentsTrack } from "./track";

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null,
}));
vi.mock("@/composer/tracks", () => ({
  ComposerTrackPill: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ComposerTrackMark: () => null,
  ComposerTrackRow: ({
    accessibilityLabel,
    children,
    onPress,
  }: {
    accessibilityLabel?: string;
    children: React.ReactNode | ((state: { active: boolean }) => React.ReactNode);
    onPress: () => void;
  }) => (
    <div role="button" aria-label={accessibilityLabel} onClick={onPress}>
      {typeof children === "function" ? children({ active: true }) : children}
    </div>
  ),
  ComposerTrackActions: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const managed: SubagentRow = {
  kind: "paseo",
  id: "managed",
  provider: "omp",
  title: "Managed task",
  description: null,
  model: null,
  status: "running",
  requiresAttention: false,
  createdAt: new Date("2026-09-01T00:00:00Z"),
};
const provider: SubagentRow = {
  kind: "provider",
  id: "native",
  parentAgentId: "parent",
  provider: "omp",
  title: "Explore",
  description: "Inspect code",
  model: null,
  status: "running",
  requiresAttention: false,
  createdAt: managed.createdAt,
};

beforeEach(async () => {
  vi.stubGlobal("React", React);
  if (!i18n.isInitialized) await i18n.init();
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows the task and localized metadata and opens the matching child", async () => {
  await i18n.changeLanguage("zh-CN");
  const onOpenProviderSubagent = vi.fn();
  render(
    <SubagentsTrack
      rows={[
        { ...provider, title: "reviewer", model: "openai-codex/gpt-6.2-sol:high" },
        {
          ...provider,
          id: "another-child",
          title: "reviewer",
          description: "Inspect another module",
          model: "openai-codex/gpt-6.2-sol:high",
        },
      ]}
      onOpenSubagent={vi.fn()}
      onOpenProviderSubagent={onOpenProviderSubagent}
      onStopSubagent={vi.fn(async () => {})}
      onStopProviderSubagent={vi.fn(async () => {})}
      onArchiveSubagent={vi.fn()}
    />,
  );

  const child = screen.getByRole("button", {
    name: "Inspect another module, 运行中, 代码审查, gpt-6.2-sol",
  });
  expect(within(child).getByText("Inspect another module")).toBeTruthy();
  expect(within(child).getByText("运行中")).toBeTruthy();
  expect(within(child).getByText("代码审查")).toBeTruthy();
  expect(within(child).getByText("gpt-6.2-sol")).toBeTruthy();
  fireEvent.click(child);
  expect(onOpenProviderSubagent).toHaveBeenCalledExactlyOnceWith("parent", "another-child");
});

describe("SubagentsTrack stop controls", () => {
  it("opens a running Antigravity native child without offering Stop", () => {
    const openProvider = vi.fn();
    const stopProvider = vi.fn(async () => {});
    render(
      <SubagentsTrack
        rows={[
          {
            ...provider,
            id: "agy-child",
            provider: "antigravity",
            title: "Explore",
            description: "Workspace scout",
            model: "gemini-3-pro",
          },
        ]}
        onOpenSubagent={vi.fn()}
        onOpenProviderSubagent={openProvider}
        onStopSubagent={vi.fn(async () => {})}
        onStopProviderSubagent={stopProvider}
        onArchiveSubagent={vi.fn()}
      />,
    );

    const child = screen.getByRole("button", {
      name: "Workspace scout, Working, Explore, gemini-3-pro",
    });
    expect(within(child).queryByRole("button", { name: /^Stop/ })).toBeNull();
    fireEvent.click(child);
    expect(openProvider).toHaveBeenCalledExactlyOnceWith("parent", "agy-child");
    expect(stopProvider).not.toHaveBeenCalled();
  });

  it("allows one pending stop per running row and keeps it until server status changes", async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const stopManaged = vi.fn(() => pending);
    const stopProvider = vi.fn(async () => {});
    const openManaged = vi.fn();
    const openProvider = vi.fn();
    render(
      <SubagentsTrack
        rows={[
          managed,
          provider,
          { ...provider, id: "finished", status: "completed" },
          { ...managed, id: "finished-managed", title: "Finished task", status: "idle" },
        ]}
        onOpenSubagent={openManaged}
        onOpenProviderSubagent={openProvider}
        onStopSubagent={stopManaged}
        onStopProviderSubagent={stopProvider}
        onArchiveSubagent={vi.fn()}
      />,
    );
    const managedStop = screen.getByRole("button", { name: "Stop Managed task" });
    expect(screen.getByRole("button", { name: "Stop Inspect code" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop Explore" })).toBeNull();
    expect(screen.queryByTestId("subagents-track-stop-finished")).toBeNull();
    expect(screen.queryByTestId("subagents-track-stop-finished-managed")).toBeNull();
    expect(screen.getByTestId("subagents-track-archive-finished-managed")).toBeTruthy();
    expect(screen.queryByTestId("subagents-track-archive-native")).toBeNull();
    fireEvent.click(managedStop);
    fireEvent.click(managedStop);
    await act(async () => {});
    expect(stopManaged).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Stopping Managed task" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop Inspect code" }));
    expect(stopProvider).toHaveBeenCalledWith("parent", "native");
    expect(openManaged).not.toHaveBeenCalled();
    expect(openProvider).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(screen.queryByRole("button", { name: "Stopping Managed task" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop Managed task" })).toBeTruthy();
  });

  it("allows stopping a resumed child without an old stop response clearing the new pending state", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const stopProvider = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const props = {
      onOpenSubagent: vi.fn(),
      onOpenProviderSubagent: vi.fn(),
      onStopSubagent: vi.fn(async () => {}),
      onStopProviderSubagent: stopProvider,
      onArchiveSubagent: vi.fn(),
    };
    const view = render(<SubagentsTrack {...props} rows={[{ ...provider, runVersion: 0 }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop Inspect code" }));
    expect(screen.getByRole("button", { name: "Stopping Inspect code" })).toBeTruthy();
    view.rerender(
      <SubagentsTrack {...props} rows={[{ ...provider, status: "canceled", runVersion: 0 }]} />,
    );
    expect(screen.queryByTestId("subagents-track-stop-native")).toBeNull();
    view.rerender(<SubagentsTrack {...props} rows={[{ ...provider, runVersion: 1 }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop Inspect code" }));
    expect(stopProvider).toHaveBeenCalledTimes(2);
    await act(async () => first.resolve());
    expect(screen.getByRole("button", { name: "Stopping Inspect code" })).toBeTruthy();
    await act(async () => second.resolve());
    expect(screen.getByRole("button", { name: "Stop Inspect code" })).toBeTruthy();
  });

  it("does not transfer a pending stop to a different parent using the same native child id", () => {
    const pending = Promise.withResolvers<void>();
    const props = {
      onOpenSubagent: vi.fn(),
      onOpenProviderSubagent: vi.fn(),
      onStopSubagent: vi.fn(async () => {}),
      onStopProviderSubagent: vi.fn(() => pending.promise),
      onArchiveSubagent: vi.fn(),
    };
    const view = render(<SubagentsTrack {...props} rows={[provider]} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop Inspect code" }));
    view.rerender(
      <SubagentsTrack
        {...props}
        rows={[{ ...provider, parentAgentId: "other-parent", description: "Inspect another task" }]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop Inspect another task" }));
    expect(props.onStopProviderSubagent).toHaveBeenNthCalledWith(1, "parent", "native");
    expect(props.onStopProviderSubagent).toHaveBeenNthCalledWith(2, "other-parent", "native");
    pending.resolve();
  });
});
