import { expect, it } from "vitest";
import { documentFromImage, emptyDocument, setParam, type ImageLayer } from "../doc/document";
import { docStore } from "../doc/store";
import { isDirty, markClean, projectName } from "./project";

it("tracks unsaved changes by document identity, including undo back to the saved state", () => {
  const doc = documentFromImage({ id: "s", name: "photo.jpg", width: 1, height: 1 });
  docStore.reset(doc);
  markClean(doc, null);
  expect(isDirty()).toBe(false);

  const uid = (docStore.get().root.children[0] as ImageLayer).ops.find((o) => o.opId === "brightness")!.uid;
  docStore.update((d) => setParam(d, uid, "amount", 10));
  expect(isDirty()).toBe(true);
  docStore.undo();
  expect(isDirty()).toBe(false);
  docStore.redo();
  expect(isDirty()).toBe(true);

  // Saving makes the current version the clean one; undoing past it is a change again.
  markClean(docStore.get(), "/tmp/cover.imglab");
  expect(isDirty()).toBe(false);
  docStore.undo();
  expect(isDirty()).toBe(true);

  // An empty editor has nothing to lose.
  expect(isDirty(emptyDocument())).toBe(false);
});

it("names the project after its file, or the document before it's saved", () => {
  const doc = documentFromImage({ id: "s", name: "IMG_1.HEIC", width: 1, height: 1 });
  expect(projectName(doc, null)).toBe("IMG_1.HEIC");
  expect(projectName(doc, "/Users/me/Covers/Monolith.imglab")).toBe("Monolith");
});
