/**
 * @vitest-environment jsdom
 */
import React, { memo } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraggableListDragHandleProps } from "./draggable-list.types";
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

it("only starts a mouse reorder once vertical movement exceeds 6 pixels", () => {
  act(() => {
    root?.render(
      <DraggableList
        data={items}
        keyExtractor={keyExtractor}
        renderItem={renderDragHandle}
        scrollEnabled={false}
        useDragHandle
      />,
    );
  });

  const handle = container!.querySelector("button")!;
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
  mouse("mousemove", 50, 20);
  expect(handle.textContent).toBe("one");
  mouse("mousemove", 50, 26);
  expect(handle.textContent).toBe("one");
  mouse("mousemove", 50, 27);
  expect(handle.textContent).toBe("Dragging");
  mouse("mouseup", 50, 27);
  expect(handle.textContent).toBe("one");
});
