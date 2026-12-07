import { editor } from "../app/editor";
import { deleteLayers, groupLayers, ROOT_ID, ungroup } from "../doc/document";
import { docStore } from "../doc/store";
import { hasSelection } from "../app/selection";
import { defineCommand } from "./types";

/** Selected layers other than the whole image. */
const selectedIds = () =>
  editor
    .selectedLayers()
    .map((l) => l.id)
    .filter((id) => id !== ROOT_ID);

const focusedGroup = () => {
  const l = editor.focusedLayer();
  return l.kind === "group" && l.id !== ROOT_ID ? l : null;
};

const deleteSelected = () => {
  docStore.update((d) => deleteLayers(d, selectedIds()));
  editor.select([ROOT_ID]);
};

export default [
  defineCommand({
    id: "layer.group",
    label: "Group",
    shortcut: "Mod+G",
    run: () => {
      let groupId: string | null = null;
      docStore.update((d) => {
        const r = groupLayers(d, selectedIds());
        groupId = r.groupId;
        return r.doc;
      });
      if (groupId) editor.select([groupId]);
    },
    enabled: () => selectedIds().length > 0,
  }),
  defineCommand({
    id: "layer.ungroup",
    label: "Ungroup",
    shortcut: "Mod+Shift+G",
    run: () => {
      const group = focusedGroup();
      if (!group) return;
      docStore.update((d) => ungroup(d, group.id));
      editor.select(group.children.map((c) => c.id));
    },
    enabled: () => !!focusedGroup(),
  }),
  defineCommand({
    id: "layer.delete",
    label: "Delete layer",
    shortcut: "Backspace",
    run: deleteSelected,
    // With pixels selected, Delete clears them instead (select.command.ts).
    enabled: () => selectedIds().length > 0 && !hasSelection(),
  }),
  defineCommand({
    id: "layer.delete-forward",
    label: "Delete layer",
    shortcut: "Delete",
    run: deleteSelected,
    // With pixels selected, Delete clears them instead (select.command.ts).
    enabled: () => selectedIds().length > 0 && !hasSelection(),
  }),
];
