import { snappingOn } from "../app/snapping";
import { defineCommand } from "./types";

export default [
  defineCommand({
    id: "view.toggle-snapping",
    label: "Snapping",
    shortcut: "Mod+;",
    run: () => snappingOn.set(!snappingOn.get()),
  }),
];
