export type PointerActivationConstraint =
  | { distance: number }
  | { delay: number; tolerance: number };

export interface DragActivationConfig {
  movementDistance: number;
  touchHoldDelayMs: number;
  touchHoldTolerance: number;
}

export interface DragActivationConstraints {
  mouse: { distance: { y: number } };
  touch: PointerActivationConstraint;
}

export function getDragActivationConstraints(
  useDragHandle: boolean,
  config: DragActivationConfig,
): DragActivationConstraints {
  return {
    // Sorting is vertical; the transform modifier only runs after activation.
    mouse: { distance: { y: config.movementDistance } },
    touch: useDragHandle
      ? { delay: config.touchHoldDelayMs, tolerance: config.touchHoldTolerance }
      : { distance: config.movementDistance },
  };
}
