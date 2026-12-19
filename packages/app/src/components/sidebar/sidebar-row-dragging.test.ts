import { expect, it } from "vitest";
import { SIDEBAR_ROW_DRAGGING_BASE } from "./sidebar-row-dragging";

it("raises full-width sidebar rows without changing their geometry", () => {
  expect(SIDEBAR_ROW_DRAGGING_BASE).toEqual({ zIndex: 3 });
});
