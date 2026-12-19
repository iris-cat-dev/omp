/**
 * @vitest-environment jsdom
 */
import React, { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraggableListDragHandleProps, DraggableListProps } from "./draggable-list.types";
import { DraggableList, type DraggableRenderItemInfo } from "./draggable-list.web";

interface Item {
  id: string;
}

const items: Item[] = [{ id: "one" }];

function keyExtractor(item: Item): string {
  return item.id;
}

function onDragEnd() {}

let root: Root | null = null;
let container: HTMLElement | null = null;
let rowRenderCount = 0;

const Row = memo(function Row({
  dragHandleProps: _dragHandleProps,
}: {
  dragHandleProps?: DraggableListDragHandleProps;
}) {
  rowRenderCount += 1;
  return <div>row</div>;
});

function renderRow(info: DraggableRenderItemInfo<Item>) {
  return <Row dragHandleProps={info.dragHandleProps} />;
}

function renderReplacementRow(info: DraggableRenderItemInfo<Item>) {
  return <Row dragHandleProps={info.dragHandleProps} />;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  rowRenderCount = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe("DraggableList web row stability", () => {
  it("keeps drag handle props stable when the render callback changes", () => {
    act(() => {
      root?.render(
        <DraggableList
          data={items}
          keyExtractor={keyExtractor}
          renderItem={renderRow}
          onDragEnd={onDragEnd}
          useDragHandle
        />,
      );
    });
    expect(rowRenderCount).toBe(1);

    act(() => {
      root?.render(
        <DraggableList
          data={items}
          keyExtractor={keyExtractor}
          renderItem={renderReplacementRow}
          onDragEnd={onDragEnd}
          useDragHandle
        />,
      );
    });

    expect(rowRenderCount).toBe(1);
  });
});

function renderDragHandle({ item, isActive, dragHandleProps }: DraggableRenderItemInfo<Item>) {
  return (
    <button type="button" {...dragHandleProps?.attributes} {...dragHandleProps?.listeners}>
      {isActive ? "Dragging" : item.id}
    </button>
  );
}

function startMouseGesture(
  callbacks: Pick<DraggableListProps<Item>, "onDragBegin" | "onDragEnd" | "onReorder"> = {},
) {
  act(() => {
    root?.render(
      <DraggableList
        data={[{ id: "one" }, { id: "two" }]}
        {...callbacks}
        keyExtractor={keyExtractor}
        renderItem={renderDragHandle}
        scrollEnabled={false}
        useDragHandle
      />,
    );
  });

  const handle = container!.querySelectorAll("button")[1]!;
  function mouse(type: string, clientX: number, clientY: number) {
    act(() => {
      handle.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          buttons: type === "mouseup" ? 0 : 1,
          clientX,
          clientY,
        }),
      );
    });
  }

  mouse("mousedown", 20, 20);
  return { mouse, handle };
}

it.each([0, 12])("starts only beyond 6px vertically with %ipx of horizontal drift", (dx) => {
  const onDragBegin = vi.fn();
  const { mouse, handle } = startMouseGesture({ onDragBegin });
  mouse("mousemove", 20 + dx, 26);
  expect(handle.textContent).toBe("two");
  expect(onDragBegin).not.toHaveBeenCalled();
  mouse("mousemove", 20 + dx, 27);
  expect(handle.textContent).toBe("Dragging");
  expect(onDragBegin).toHaveBeenCalledTimes(1);
  mouse("mouseup", 20 + dx, 27);
  expect(handle.textContent).toBe("two");
});

describe.each(["onDragEnd", "onReorder"] as const)("horizontal drag with %s", (callback) => {
  it.each([
    [13, 0],
    [13, 7],
    [-13, 7],
  ])("cancels the entire gesture after an initial move of (%i, %i)", (dx, dy) => {
    const onDragBegin = vi.fn();
    const commit = vi.fn();
    const { mouse, handle } = startMouseGesture({ onDragBegin, [callback]: commit });
    mouse("mousemove", 20 + dx, 20 + dy);
    expect(handle.textContent).toBe("two");
    mouse("mousemove", 400, 27);
    mouse("mousemove", 500, 180);
    mouse("mousemove", 20, 180);
    expect(handle.textContent).toBe("two");
    mouse("mouseup", 20, 180);
    expect(onDragBegin).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });
});
