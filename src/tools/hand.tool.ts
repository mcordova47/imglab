import { editor } from "../app/editor";
import { defineTool } from "./types";

/** Drag to pan. The default tool. */
export default defineTool({
  id: "hand",
  label: "Hand",
  shortcut: "h",
  cursor: "grab",
  order: 0,
  onPointerDown(e) {
    let last = { x: e.clientX, y: e.clientY };
    return {
      move(ev) {
        editor.panBy(ev.clientX - last.x, ev.clientY - last.y);
        last = { x: ev.clientX, y: ev.clientY };
      },
    };
  },
});
