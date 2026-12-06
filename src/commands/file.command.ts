import { editor } from "../app/editor";
import { docStore } from "../doc/store";
import { defineCommand } from "./types";

export default [
  defineCommand({
    id: "file.new",
    label: "New",
    shortcut: "Mod+N",
    run: () => editor.newDialog(),
    enabled: () => !!editor.renderer.get(),
  }),
  defineCommand({
    id: "file.open",
    label: "Open",
    shortcut: "Mod+O",
    run: () => editor.openDialog(),
    enabled: () => !!editor.renderer.get(),
  }),
  defineCommand({
    id: "file.save",
    label: "Save",
    shortcut: "Mod+S",
    run: async () => void (await editor.save()),
    enabled: () => !!docStore.get().canvas,
  }),
  defineCommand({
    id: "file.saveAs",
    label: "Save As",
    shortcut: "Mod+Shift+S",
    run: async () => void (await editor.saveAs()),
    enabled: () => !!docStore.get().canvas,
  }),
  defineCommand({
    id: "file.place",
    label: "Place",
    shortcut: "Mod+Shift+O",
    run: () => editor.placeDialog(),
    enabled: () => !!docStore.get().canvas,
  }),
  defineCommand({
    id: "file.export",
    label: "Export",
    shortcut: "Mod+E",
    run: () => editor.exportImage(),
    enabled: () => !!docStore.get().canvas,
  }),
];
