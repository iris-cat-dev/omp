export type PointerActivationConstraint =
  | { distance: number }
  | { delay: number; tolerance: number };

export interface DragActivationConfig {
  movementDistance: number;
  touchHoldDelayMs: number;
  touchHoldTolerance: number;
}

export interface DragActivationConstraints {
  mouse: { distance: { y: number }; tolerance: { x: number } };
  touch: PointerActivationConstraint;
}

export function getDragActivationConstraints(
  useDragHandle: boolean,
  config: DragActivationConfig,
): DragActivationConstraints {
  return {
    // Cancel sideways gestures before later vertical drift can start a reorder.
    mouse: {
      distance: { y: config.movementDistance },
      tolerance: { x: config.movementDistance * 2 },
    },
    touch: useDragHandle
      ? { delay: config.touchHoldDelayMs, tolerance: config.touchHoldTolerance }
      : { distance: config.movementDistance },
  };
}
