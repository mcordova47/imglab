import { editor } from "../app/editor";
import { docStore } from "../doc/store";
import { defineCommand } from "./types";

const hasImage = () => !!docStore.get().image;

export default [
  defineCommand({ id: "view.fit", label: "Fit", shortcut: "Mod+0", run: () => editor.fit(), enabled: hasImage }),
  defineCommand({
    id: "view.actual",
    label: "100%",
    shortcut: "Mod+1",
    run: () => editor.actualSize(),
    enabled: hasImage,
  }),
];
