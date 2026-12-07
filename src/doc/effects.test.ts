import { describe, expect, it } from "vitest";
import { migrate } from "../io/project";
import { offsetFor } from "../effects/types";
import { addLayer, documentFromImage, findLayer, imageLayer, type Document } from "./document";
import { addEffect, removeEffect, setEffectKindEnabled, updateEffect } from "./effects";
import { docStore } from "./store";

const photo = { id: "p", name: "p.jpg", width: 100, height: 80 };

function twoLayers(): { doc: Document; top: string; bottom: string } {
  const doc = documentFromImage(photo);
  const top = imageLayer(photo, doc.canvas!);
  return { doc: addLayer(doc, top), top: top.id, bottom: doc.root.children[0].id };
}

describe("layer effects", () => {
  it("new layers have no effects", () => {
    const { doc } = twoLayers();
    expect(doc.root.effects).toEqual([]);
    expect(doc.root.children.every((c) => c.effects.length === 0)).toBe(true);
  });

  it("adds a drop shadow with its defaults, touching only the path to the layer", () => {
    const { doc, top, bottom } = twoLayers();
    const { doc: next, id } = addEffect(doc, top, "drop-shadow");
    const fx = findLayer(next.root, top)!.effects;
    expect(fx).toEqual([
      {
        id,
        kind: "drop-shadow",
        enabled: true,
        opacity: 0.5,
        blend: "multiply",
        params: { color: "#000000", angle: 120, distance: 10, size: 10, spread: 0 },
      },
    ]);
    expect(findLayer(next.root, bottom)).toBe(findLayer(doc.root, bottom));
  });

  it("updates, toggles and removes, and a no-op returns the same document", () => {
    const { doc: start, top } = twoLayers();
    const { doc, id } = addEffect(start, top, "drop-shadow");
    const moved = updateEffect(doc, top, id, { opacity: 0.8 }, { distance: 25 });
    const e = findLayer(moved.root, top)!.effects[0];
    expect(e.opacity).toBe(0.8);
    expect(e.params.distance).toBe(25);
    expect(e.params.size).toBe(10);
    expect(updateEffect(moved, top, id, { opacity: 0.8 }, { distance: 25 })).toBe(moved);
    expect(updateEffect(moved, top, "nope", { opacity: 0.1 })).toBe(moved);

    const off = setEffectKindEnabled(moved, top, "drop-shadow", false);
    expect(findLayer(off.root, top)!.effects[0]).toMatchObject({ enabled: false, opacity: 0.8 });
    const on = setEffectKindEnabled(off, top, "drop-shadow", true);
    expect(findLayer(on.root, top)!.effects).toHaveLength(1);
    expect(findLayer(on.root, top)!.effects[0].enabled).toBe(true);

    expect(findLayer(removeEffect(on, top, id).root, top)!.effects).toEqual([]);
    expect(removeEffect(on, top, "nope")).toBe(on);
  });

  it("switching on a kind the layer lacks adds one; switching it off does nothing", () => {
    const { doc, top } = twoLayers();
    expect(setEffectKindEnabled(doc, top, "drop-shadow", false)).toBe(doc);
    expect(findLayer(setEffectKindEnabled(doc, top, "drop-shadow", true).root, top)!.effects).toHaveLength(1);
  });

  it("a slider drag over an effect is one undo step", () => {
    const { doc: start, top } = twoLayers();
    const { doc, id } = addEffect(start, top, "drop-shadow");
    docStore.reset(doc);
    for (let v = 10; v <= 40; v += 5) {
      docStore.update((d) => updateEffect(d, top, id, {}, { size: v }), { group: `fx:${id}:size` });
    }
    docStore.endGroup();
    expect(findLayer(docStore.get().root, top)!.effects[0].params.size).toBe(40);
    docStore.undo();
    expect(docStore.get()).toBe(doc);
  });

  it("projects saved before effects existed load with empty effect lists", () => {
    const { doc } = twoLayers();
    const old = JSON.parse(JSON.stringify(doc));
    delete old.root.effects;
    for (const c of old.root.children) delete c.effects;
    const loaded = migrate({ format: "imglab", version: 1, document: old });
    expect(loaded.root.effects).toEqual([]);
    expect(loaded.root.children.map((c) => c.effects)).toEqual([[], []]);
    expect(loaded).toEqual(doc);
  });

  it("casts shadows away from the light (Photoshop's angle)", () => {
    const o = offsetFor(120, 10);
    expect(o.x).toBeCloseTo(5);
    expect(o.y).toBeCloseTo(8.66, 2);
    expect(offsetFor(90, 4).y).toBeCloseTo(4); // light from above → shadow below
  });
});
