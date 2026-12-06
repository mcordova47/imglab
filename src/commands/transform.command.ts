import { editor } from "../app/editor";
import { duplicateLayers, ROOT_ID, setTransform, type Document, type Layer, type Transform } from "../doc/document";
import { docStore } from "../doc/store";
import { fitTransform, flipTransform, layerBox, type LayerBox } from "../doc/transform";
import { defineCommand } from "./types";

/** Selected layers other than the whole image. */
const selectedIds = () =>
  editor
    .selectedLayers()
    .map((l) => l.id)
    .filter((id) => id !== ROOT_ID);

/** Selected layers placed by a transform (not groups). */
const placedSelection = () => editor.selectedLayers().filter((l) => layerBox(l));

/** One undo step that changes the transform of every placed, selected layer. */
function editTransforms(fn: (box: LayerBox, doc: Document, layer: Layer) => Transform) {
  const layers = placedSelection();
  docStore.update((d) =>
    layers.reduce((doc, l) => {
      const box = layerBox(l);
      return box ? setTransform(doc, l.id, fn(box, doc, l)) : doc;
    }, d),
  );
}

export default [
  defineCommand({
    id: "layer.duplicate",
    label: "Duplicate",
    shortcut: "Mod+J",
    run: () => {
      let copies: string[] = [];
      docStore.update((d) => {
        const r = duplicateLayers(d, selectedIds());
        copies = r.ids;
        return r.doc;
      });
      if (copies.length) editor.select(copies);
    },
    enabled: () => selectedIds().length > 0,
  }),
  defineCommand({
    id: "layer.flip-horizontal",
    label: "Flip Horizontal",
    run: () => editTransforms((b) => flipTransform(b.transform, "horizontal")),
    enabled: () => placedSelection().length > 0,
  }),
  defineCommand({
    id: "layer.flip-vertical",
    label: "Flip Vertical",
    run: () => editTransforms((b) => flipTransform(b.transform, "vertical")),
    enabled: () => placedSelection().length > 0,
  }),
  defineCommand({
    id: "layer.reset-transform",
    label: "Reset transform",
    // Text goes back to upright and 1:1 where it is (its size is its font size); images fit the canvas.
    run: () =>
      editTransforms((b, d, l) =>
        l.kind === "text"
          ? { ...b.transform, scaleX: 1, scaleY: 1, rotation: 0 }
          : d.canvas
            ? fitTransform(b.width, b.height, d.canvas)
            : b.transform,
      ),
    enabled: () => placedSelection().length > 0,
  }),
];
