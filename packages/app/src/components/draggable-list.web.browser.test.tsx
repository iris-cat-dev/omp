import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Pressable, View } from "react-native";
import { expect, it, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { DraggableList, type DraggableRenderItemInfo } from "./draggable-list.web";

const items = ["one", "two"];
const onPress = vi.fn();
const rowStyle = { width: 320, height: 28 };
const keyExtractor = (item: string) => item;

function renderItem({ item, dragHandleProps }: DraggableRenderItemInfo<string>) {
  return (
    <View {...dragHandleProps?.listeners}>
      <Pressable testID={item} style={rowStyle} onPress={onPress} />
    </View>
  );
}

it("does not press a row on horizontal cancellation or swallow the next click", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  onPress.mockClear();
  const onDragBegin = vi.fn();
  try {
    flushSync(() => {
      root.render(
        <DraggableList
          data={items}
          keyExtractor={keyExtractor}
          useDragHandle
          scrollEnabled={false}
          onDragBegin={onDragBegin}
          renderItem={renderItem}
        />,
      );
    });
    const selector = '[data-testid="one"]';
    await commands.dragPointerWithinElement(selector, 60, 8);
    expect(onDragBegin).not.toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();

    // Releasing outside produces no click on the original row.
    await commands.dragPointerWithinElement(selector, 60, 28);
    await userEvent.click(container.querySelector(selector)!);
    expect(onPress).toHaveBeenCalledTimes(1);
  } finally {
    root.unmount();
    container.remove();
  }
});
