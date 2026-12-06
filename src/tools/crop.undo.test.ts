import { expect, it } from "vitest";
import { editor } from "../app/editor";
import { emptyDocument, withImage } from "../doc/document";
import { docStore } from "../doc/store";
import "./crop.tool";

const crop = () => docStore.get().geometry.crop;

it("undo while cropping updates the draft instead of being overwritten by it", () => {
  docStore.reset(withImage(emptyDocument(), { id: "a", name: "a.jpg", width: 100, height: 50 }));

  // Crop to the left square and apply it by leaving the tool.
  editor.activeTool.set("crop");
  editor.geometryPreview.set({ ...editor.geometryPreview.get()!, crop: { x: 0, y: 0, width: 50, height: 50 } });
  editor.activeTool.set("hand");
  expect(crop()).toEqual({ x: 0, y: 0, width: 50, height: 50 });

  // Re-enter, start changing the draft, then undo the first crop.
  editor.activeTool.set("crop");
  editor.geometryPreview.set({ ...editor.geometryPreview.get()!, crop: { x: 10, y: 10, width: 20, height: 20 } });
  docStore.undo();

  // The draft now follows the undone document (the whole image)…
  expect(crop()).toBeNull();
  expect(editor.geometryPreview.get()!.crop).toEqual({ x: 0, y: 0, width: 100, height: 50 });

  // …and leaving the tool doesn't write over the undo: no new step, redo still works.
  editor.activeTool.set("hand");
  expect(crop()).toBeNull();
  expect(docStore.canRedo()).toBe(true);
  docStore.redo();
  expect(crop()).toEqual({ x: 0, y: 0, width: 50, height: 50 });
});
