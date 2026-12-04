import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Text, View } from "react-native";
import { page, userEvent } from "vitest/browser";
import { expect, it, vi } from "vitest";
import type * as Reanimated from "react-native-reanimated";
import { useMenuContext } from "./menu-context";
import { AnchoredSurface, MenuOverlay } from "./menu-overlay";
import { MenuRoot, MenuTrigger } from "./menu-root";

vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  const { View } = await import("react-native");
  return { ...actual, default: { ...actual.default, View } };
});
it("captures a press trigger's browser bounds before opening its menu", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let anchor: { x: number; y: number; width: number; height: number } | null = null;
  let open = false;
  function AnchorSnapshot() {
    const context = useMenuContext("AnchorSnapshot");
    anchor = context.anchorRect;
    open = context.open;
    return null;
  }
  try {
    await act(async () =>
      root.render(
        <MenuRoot compactMode="popover">
          <MenuTrigger accessibilityRole="button" testID="menu-trigger">
            <Text>More</Text>
          </MenuTrigger>
          <AnchorSnapshot />
        </MenuRoot>,
      ),
    );

    const trigger = container.querySelector<HTMLElement>('[data-testid="menu-trigger"]')!;
    const rect = trigger.getBoundingClientRect();
    await userEvent.click(trigger);
    await expect.poll(() => open && anchor !== null).toBe(true);
    expect(anchor).toEqual({
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("repositions an open anchored surface when the window maximizes and restores", async () => {
  await page.viewport(900, 640);
  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.inset = "0";
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.justifyContent = "flex-end";
  container.style.alignItems = "flex-start";
  container.style.padding = "24px";
  container.style.paddingLeft = "20%";
  document.body.appendChild(container);
  const root = createRoot(container);

  function LiveSurface() {
    const ctx = useMenuContext("LiveSurface");
    return (
      <MenuOverlay visible={ctx.open} onClose={() => ctx.setOpen(false)}>
        <AnchoredSurface
          open={ctx.open}
          onClose={() => ctx.setOpen(false)}
          anchorRect={ctx.anchorRect}
          anchorRef={ctx.triggerRef}
          side="top"
          align="start"
          offset={12}
          backdrop={false}
          testID="floating-surface"
        >
          <View style={{ width: 220, height: 120 }}>
            <Text>Team members</Text>
          </View>
        </AnchoredSurface>
      </MenuOverlay>
    );
  }

  try {
    await act(async () =>
      root.render(
        <MenuRoot compactMode="popover">
          <MenuTrigger accessibilityRole="button" testID="floating-trigger">
            <Text>Team</Text>
          </MenuTrigger>
          <LiveSurface />
        </MenuRoot>,
      ),
    );

    const trigger = container.querySelector<HTMLElement>('[data-testid="floating-trigger"]')!;
    const surface = () => document.querySelector<HTMLElement>('[data-testid="floating-surface"]');
    const isAlignedAbove = () => {
      const node = surface();
      if (!node) return false;
      const t = trigger.getBoundingClientRect();
      const s = node.getBoundingClientRect();
      return Math.abs(s.left - t.left) <= 2 && Math.abs(t.top - s.bottom - 12) <= 3;
    };

    await userEvent.click(trigger);
    await expect.poll(isAlignedAbove).toBe(true);
    const initialTrigger = trigger.getBoundingClientRect();

    // Maximize viewport: trigger moves down and right with the window edge.
    await page.viewport(1280, 900);
    await expect
      .poll(() => {
        const t = trigger.getBoundingClientRect();
        return (
          t.top > initialTrigger.top + 100 &&
          t.left > initialTrigger.left + 40 &&
          isAlignedAbove()
        );
      })
      .toBe(true);

    // Restore viewport: trigger moves back up and left; surface follows back.
    await page.viewport(900, 640);
    await expect
      .poll(() => {
        const t = trigger.getBoundingClientRect();
        return (
          Math.abs(t.top - initialTrigger.top) <= 2 &&
          Math.abs(t.left - initialTrigger.left) <= 2 &&
          isAlignedAbove()
        );
      })
      .toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
