import { memo, useCallback, useMemo, useRef, type ReactElement } from "react";
import { ScrollView, View } from "react-native";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  type Modifier,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { DraggableListProps, DraggableRenderItemInfo } from "./draggable-list.types";
import { getDragActivationConstraints, useDragReorderState } from "./drag-reorder";

export type { DraggableListProps, DraggableRenderItemInfo };

const restrictToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0,
});

const DND_MODIFIERS = [restrictToVerticalAxis];
const DRAG_ACTIVATION_CONFIG = {
  movementDistance: 6,
  touchHoldDelayMs: 180,
  touchHoldTolerance: 8,
};
const IMMEDIATE_TOUCH_DRAG_CONSTRAINT = {
  distance: 4,
};

// dnd-kit suppresses clicks only after activation. A sideways cancellation
// happens earlier, while the mouse is still down on a clickable row.
class ReorderMouseSensor extends MouseSensor {
  constructor(props: ConstructorParameters<typeof MouseSensor>[0]) {
    super({
      ...props,
      onCancel() {
        const row = props.activeNode.node.current;
        if (row) suppressCancelledRowClick(row);
        props.onCancel();
      },
    });
  }
}

function suppressCancelledRowClick(row: HTMLElement) {
  const doc = row.ownerDocument;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const clear = () => controller.abort();
  row.addEventListener(
    "click",
    (event) => {
      if (event.detail === 0) return; // Keyboard activation.
      event.preventDefault();
      event.stopPropagation();
      clear();
    },
    options,
  );
  // The click follows mouseup in the same task, unless released outside.
  doc.addEventListener("mouseup", () => setTimeout(clear, 0), options);
  doc.addEventListener("mousedown", clear, options);
  doc.defaultView?.addEventListener("blur", clear, options);
}

function areRecordsEqual(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.is(left[key], right[key]));
}

function useShallowStableRecord(
  value: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const stableRef = useRef(value);
  if (!areRecordsEqual(stableRef.current, value)) {
    stableRef.current = value;
  }
  return stableRef.current;
}

function useStableListenerRecord(
  listeners: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const latestListenersRef = useRef(listeners);
  latestListenersRef.current = listeners;
  const listenerKeys = Object.keys(listeners ?? {}).sort();
  const listenerKeySignature = listenerKeys.join("\u0000");
  const stableListenersRef = useRef<{
    keySignature: string;
    listeners: Record<string, unknown> | undefined;
  }>(undefined);
  if (stableListenersRef.current?.keySignature !== listenerKeySignature) {
    stableListenersRef.current = {
      keySignature: listenerKeySignature,
      listeners:
        listenerKeys.length === 0
          ? undefined
          : Object.fromEntries(
              listenerKeys.map((key) => [
                key,
                (...args: unknown[]) => {
                  const listener = latestListenersRef.current?.[key];
                  if (typeof listener === "function") {
                    return Reflect.apply(listener, undefined, args);
                  }
                },
              ]),
            ),
    };
  }
  return stableListenersRef.current.listeners;
}

interface SortableItemProps<T> {
  id: string;
  item: T;
  index: number;
  renderItem: (info: DraggableRenderItemInfo<T>) => ReactElement;
  activeId: string | null;
  useDragHandle: boolean;
}

function SortableItemInner<T>({
  id,
  item,
  index,
  renderItem,
  activeId,
  useDragHandle,
}: SortableItemProps<T>) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const dragRef = useRef<(() => void) | null>(null);

  const drag = useCallback(() => {
    // dnd-kit handles drag initiation via listeners
    // This is a no-op but matches the mobile API
  }, []);

  // Store listeners in ref so drag handle can access them
  dragRef.current = () => {
    // Trigger drag - handled by dnd-kit's listeners
  };

  // dnd-kit can set `scaleX/scaleY` on the active item when dragging over a
  // differently-sized droppable. For variable-height rows this can look like
  // the "ghost" stretches. Keep the dragged item's size stable by zeroing
  // out the dnd-kit scaling component. Scaling full-width rows can also
  // create horizontal overflow that dnd-kit tries to auto-scroll.
  const itemTransform = CSS.Transform.toString(
    transform && isDragging ? { ...transform, scaleX: 1, scaleY: 1 } : transform,
  );

  const style = useMemo(
    () => ({
      transform: itemTransform,
      transition,
      opacity: isDragging ? 0.9 : 1,
      zIndex: isDragging ? 1000 : 1,
    }),
    [itemTransform, transition, isDragging],
  );
  const stableAttributes = useShallowStableRecord(attributes as unknown as Record<string, unknown>);
  const stableListeners = useStableListenerRecord(
    listeners as unknown as Record<string, unknown> | undefined,
  );
  const dragHandleProps = useMemo(
    () =>
      useDragHandle
        ? {
            attributes: stableAttributes,
            listeners: stableListeners,
            setActivatorNodeRef: setActivatorNodeRef as unknown as (node: unknown) => void,
          }
        : undefined,
    [setActivatorNodeRef, stableAttributes, stableListeners, useDragHandle],
  );

  const info: DraggableRenderItemInfo<T> = {
    item,
    index,
    drag,
    isActive: activeId === id,
    dragHandleProps,
  };

  const wrapperProps = useDragHandle
    ? { ref: setNodeRef }
    : { ref: setNodeRef, ...attributes, ...listeners };

  return (
    <div {...wrapperProps} style={style}>
      {renderItem(info)}
    </div>
  );
}

const SortableItem = memo(SortableItemInner) as typeof SortableItemInner;

export function DraggableList<T>({
  data,
  keyExtractor,
  renderItem,
  onDragEnd,
  onReorder,
  style,
  containerStyle,
  contentContainerStyle,
  testID,
  ListFooterComponent,
  ListHeaderComponent,
  ListEmptyComponent,
  showsVerticalScrollIndicator = true,
  scrollEnabled = true,
  extraData: _extraData,
  useDragHandle = false,
  immediateTouchDrag = false,
  // simultaneousGestureRef is native-only, ignored on web
  onDragBegin,
  nestable: _nestable = false,
}: DraggableListProps<T>) {
  const { activeId, items, handlers } = useDragReorderState({
    data,
    keyExtractor,
    onDragEnd,
    onReorder,
    onDragBegin,
  });
  const activationConstraints = getDragActivationConstraints(useDragHandle, DRAG_ACTIVATION_CONFIG);

  const sensors = useSensors(
    useSensor(ReorderMouseSensor, {
      activationConstraint: activationConstraints.mouse,
    }),
    useSensor(TouchSensor, {
      activationConstraint: immediateTouchDrag
        ? IMMEDIATE_TOUCH_DRAG_CONSTRAINT
        : activationConstraints.touch,
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const ids = useMemo(
    () => items.map((item, index) => keyExtractor(item, index)),
    [items, keyExtractor],
  );
  const wrapperStyle = useMemo(
    () => [
      { position: "relative" as const },
      scrollEnabled ? { flex: 1, minHeight: 0 } : null,
      containerStyle,
    ],
    [scrollEnabled, containerStyle],
  );

  return (
    <View style={wrapperStyle}>
      {scrollEnabled ? (
        <ScrollView
          testID={testID}
          style={style}
          contentContainerStyle={contentContainerStyle}
          showsVerticalScrollIndicator={showsVerticalScrollIndicator}
        >
          {ListHeaderComponent}
          {items.length === 0 && ListEmptyComponent}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={DND_MODIFIERS}
            onDragStart={handlers.onDragStart}
            onDragCancel={handlers.onDragCancel}
            onDragEnd={handlers.onDragEnd}
          >
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              {items.map((item, index) => {
                const id = keyExtractor(item, index);
                return (
                  <SortableItem
                    key={id}
                    id={id}
                    item={item}
                    index={index}
                    renderItem={renderItem}
                    activeId={activeId}
                    useDragHandle={useDragHandle}
                  />
                );
              })}
            </SortableContext>
          </DndContext>
          {ListFooterComponent}
        </ScrollView>
      ) : (
        <>
          {ListHeaderComponent}
          {items.length === 0 && ListEmptyComponent}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={DND_MODIFIERS}
            onDragStart={handlers.onDragStart}
            onDragCancel={handlers.onDragCancel}
            onDragEnd={handlers.onDragEnd}
          >
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              {items.map((item, index) => {
                const id = keyExtractor(item, index);
                return (
                  <SortableItem
                    key={id}
                    id={id}
                    item={item}
                    index={index}
                    renderItem={renderItem}
                    activeId={activeId}
                    useDragHandle={useDragHandle}
                  />
                );
              })}
            </SortableContext>
          </DndContext>
          {ListFooterComponent}
        </>
      )}
    </View>
  );
}
