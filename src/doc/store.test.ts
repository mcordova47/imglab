import { expect, it } from "vitest";
import { documentFromImage, setParam, type ImageLayer } from "./document";
import { docStore } from "./store";

it("groups a gesture, ends it, and resets history on a new image", () => {
  const image = { id: "a", name: "a.jpg", width: 1, height: 1 };
  docStore.reset(documentFromImage(image));
  const brightness = () => (docStore.get().root.children[0] as ImageLayer).ops.find((o) => o.opId === "brightness")!;
  const uid = brightness().uid;
  const set = (v: number, group?: string) => docStore.update((d) => setParam(d, uid, "amount", v), { group });

  for (let v = 1; v <= 20; v++) set(v, "drag");
  docStore.endGroup();
  for (let v = 21; v <= 30; v++) set(v, "drag");

  docStore.undo();
  expect(brightness().params.amount).toBe(20);
  docStore.undo();
  expect(brightness().params.amount).toBe(0);
  expect(docStore.canUndo()).toBe(false);
  docStore.redo();
  expect(brightness().params.amount).toBe(20);

  docStore.reset(documentFromImage({ ...image, id: "b", name: "b.jpg" }));
  expect(docStore.canUndo()).toBe(false);
  expect(docStore.canRedo()).toBe(false);
  expect(docStore.get().name).toBe("b.jpg");
});
