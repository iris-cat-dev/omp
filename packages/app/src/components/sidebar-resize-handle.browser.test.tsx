import React, { act, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text, View } from "react-native";
import { Gesture, GestureHandlerRootView } from "react-native-gesture-handler";
import { cdp, commands } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetRuntimePointerModalityForTests, useHasFinePointer } from "@/hooks/use-fine-pointer";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { SidebarResizeHandle } from "./sidebar-resize-handle";
import {
  POINTER_HANDLE_WIDTH,
  SIDEBAR_RESIZE_ACTIVATION_OFFSET,
  SIDEBAR_RESIZE_FAIL_OFFSET,
  TOUCH_HANDLE_WIDTH,
} from "./sidebar-resize-handle-layout";

const mounted: { root: Root; container: HTMLDivElement }[] = [];
const containerStyle = { width: 600, height: 300, flexDirection: "row" as const };
const contentStyle = { flex: 1 };

beforeEach(() => {
  resetRuntimePointerModalityForTests();
  useSidebarViewStore.setState({ touchMode: "auto" });
});

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

async function mountSidebar(finalize = vi.fn()) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  function Sidebar() {
    const finePointer = useHasFinePointer();
    const [pressed, setPressed] = useState(false);
    const [width, setWidth] = useState(250);
    const startWidth = useRef(width);
    const gesture = useMemo(
      () =>
        Gesture.Pan()
          .runOnJS(true)
          .hitSlop({ left: finePointer ? 8 : 0, right: 8, top: 0, bottom: 0 })
          .activeOffsetX([-SIDEBAR_RESIZE_ACTIVATION_OFFSET, SIDEBAR_RESIZE_ACTIVATION_OFFSET])
          .failOffsetY([-SIDEBAR_RESIZE_FAIL_OFFSET, SIDEBAR_RESIZE_FAIL_OFFSET])
          .onBegin(() => setPressed(true))
          .onStart((event) => {
            startWidth.current = width - event.translationX;
          })
          .onUpdate((event) => setWidth(startWidth.current + event.translationX))
          .onFinalize((_event, success) => {
            setPressed(false);
            finalize(success);
          }),
      [finePointer, width],
    );
    const sidebarStyle = useMemo(() => ({ width, zIndex: 1 }), [width]);
    return (
      <GestureHandlerRootView>
        <View style={containerStyle}>
          <View testID="sidebar" style={sidebarStyle}>
            <SidebarResizeHandle
              edge="right"
              gesture={gesture}
              pressed={pressed}
              testID="sidebar-handle"
            />
          </View>
          <View style={contentStyle}>
            <Text testID="content-text" selectable>
              Selectable text next to the sidebar
            </Text>
          </View>
        </View>
      </GestureHandlerRootView>
    );
  }
  await act(async () => {
    root.render(<Sidebar />);
  });
  return container;
}

it("completes the first resize when switching from mouse to touch and back", async () => {
  const finalize = vi.fn();
  const container = await mountSidebar(finalize);
  const handleSelector = '[data-testid="sidebar-handle"]';
  const getHandle = () => container.querySelector<HTMLElement>(handleSelector)!;
  const handle = getHandle();
  const sidebar = container.querySelector('[data-testid="sidebar"]')!;
  const width = () => sidebar.getBoundingClientRect().width;
  const before = width();
  const rect = handle.getBoundingClientRect();
  expect(rect.width).toBe(POINTER_HANDLE_WIDTH);
  // Start outside the future centered grip. The event must still begin on the
  // full-height mouse target that the browser hit-tested.
  const startX = rect.left + rect.width / 2;
  const startY = rect.top + 30;
  expect(document.elementFromPoint(startX, startY)).toBe(handle);

  // The CDP session dispatches browser input in the host page's CSS pixels.
  const frame = window.frameElement;
  const frameRect = frame?.getBoundingClientRect();
  const scaleX = frameRect && frame ? frameRect.width / frame.clientWidth : 1;
  const scaleY = frameRect && frame ? frameRect.height / frame.clientHeight : 1;
  const touchPoint = (dx: number) => ({
    x: (frameRect?.left ?? 0) + (startX + dx) * scaleX,
    y: (frameRect?.top ?? 0) + startY * scaleY,
  });
  const browser = cdp();
  await browser.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [touchPoint(0)],
  });
  try {
    await expect.poll(() => getHandle().getBoundingClientRect().width).toBe(TOUCH_HANDLE_WIDTH);
    expect(getHandle()).toBe(handle);
    const grip = handle.querySelector('[data-testid="sidebar-handle-grip"]')!;
    await expect.poll(() => getComputedStyle(grip).opacity).toBe("0.3");
    for (const dx of [16, 32, 48, 64]) {
      await browser.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [touchPoint(dx)],
      });
    }
    await expect.poll(width).toBeGreaterThan(before);
    expect(finalize).not.toHaveBeenCalled();
  } finally {
    await browser.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await expect.poll(() => finalize.mock.calls).toEqual([[true]]);

  const text = container.querySelector('[data-testid="content-text"]')!;
  const textRect = text.getBoundingClientRect();
  expect(document.elementFromPoint(textRect.left + 2, textRect.top + textRect.height / 2)).toBe(
    text,
  );

  const afterTouch = width();
  const captureMouse = vi.fn();
  handle.addEventListener("gotpointercapture", (event) => captureMouse(event.pointerType), {
    once: true,
  });
  // This command starts at 75% of the current 24px grip, outside the next 10px strip.
  await commands.dragPointerWithinElement(handleSelector, -60, 0);
  await expect.poll(width).toBeLessThan(afterTouch);
  await expect.poll(() => finalize.mock.calls).toEqual([[true], [true]]);
  expect(captureMouse).toHaveBeenCalledExactlyOnceWith("mouse");
  expect(getHandle()).toBe(handle);
  await expect.poll(() => handle.getBoundingClientRect().width).toBe(POINTER_HANDLE_WIDTH);
});

it.each(["blur", "focus"] as const)(
  "releases the sidebar pan on window %s and permits another drag",
  async (interrupt) => {
    const finalize = vi.fn();
    const container = await mountSidebar(finalize);
    const sidebar = container.querySelector('[data-testid="sidebar"]')!;
    const handle = container.querySelector('[data-testid="sidebar-handle"]') as HTMLElement;
    const width = () => sidebar.getBoundingClientRect().width;
    const before = width();
    let interruptedWidth = before;
    const rememberWidth = () => {
      interruptedWidth = width();
    };
    window.addEventListener(interrupt, rememberWidth);
    try {
      await commands.dragPointerWithinElement('[data-testid="sidebar-handle"]', 60, 0, interrupt);
      expect(interruptedWidth).toBeGreaterThan(before);
      expect(width()).toBe(interruptedWidth);
      expect(handle.hasPointerCapture(1)).toBe(false);
      expect(finalize).toHaveBeenCalledExactlyOnceWith(false);
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 180);
      await promise;
      expect(container.querySelector('[data-testid="sidebar-handle-highlight"]')).toBeNull();
      await commands.dragPointerWithinElement('[data-testid="sidebar-handle"]', -60, 0);
      expect(width()).toBeLessThan(interruptedWidth);
      expect(finalize).toHaveBeenLastCalledWith(true);
    } finally {
      window.removeEventListener(interrupt, rememberWidth);
    }
  },
);

it.each([false, true])(
  "clears sidebar hover and its pending timer on blur (already highlighted: %s)",
  async (alreadyHighlighted) => {
    const container = await mountSidebar();
    const handle = container.querySelector('[data-testid="sidebar-handle"]')!;
    act(() => handle.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" })));
    if (alreadyHighlighted) {
      await expect
        .poll(() => container.querySelector('[data-testid="sidebar-handle-highlight"]'))
        .not.toBeNull();
    }
    act(() => window.dispatchEvent(new Event("blur")));
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 180);
    await promise;
    expect(container.querySelector('[data-testid="sidebar-handle-highlight"]')).toBeNull();
  },
);
