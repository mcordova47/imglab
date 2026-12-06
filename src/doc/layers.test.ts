import { describe, expect, it } from "vitest";
import {
  addLayer,
  blankDocument,
  deleteLayers,
  findLayer,
  findParent,
  groupLayers,
  imageLayer,
  moveLayer,
  ROOT_ID,
  setLayerProps,
  setParam,
  ungroup,
  type Document,
  type GroupLayer,
} from "./document";

const src = (name: string) => ({ id: name, name, width: 10, height: 10 });

/** A canvas with layers a, b, c, d (bottom to top), named by their source. */
function fourLayers(): Document {
  let doc = blankDocument(10, 10);
  for (const n of ["a", "b", "c", "d"]) doc = addLayer(doc, imageLayer(src(n), doc.canvas!));
  return doc;
}

const names = (g: GroupLayer): string[] =>
  g.children.map((c) => (c.kind === "group" ? `[${names(c).join(" ")}]` : c.name));
const id = (doc: Document, name: string) => doc.root.children.find((c) => c.name === name)!.id;

describe("layer tree edits", () => {
  it("adds layers on top", () => {
    expect(names(fourLayers().root)).toEqual(["a", "b", "c", "d"]);
  });

  it("moves a layer within its group, counting indexes from before the move", () => {
    const doc = fourLayers();
    // a to just below d (index 3 before the move) → b c a d
    expect(names(moveLayer(doc, id(doc, "a"), ROOT_ID, 3).root)).toEqual(["b", "c", "a", "d"]);
    // d to the bottom → d a b c
    expect(names(moveLayer(doc, id(doc, "d"), ROOT_ID, 0).root)).toEqual(["d", "a", "b", "c"]);
    // to where it already is: same document
    expect(moveLayer(doc, id(doc, "b"), ROOT_ID, 1)).toBe(doc);
  });

  it("groups siblings at the topmost one's place, keeping their order", () => {
    const doc = fourLayers();
    const { doc: grouped, groupId } = groupLayers(doc, [id(doc, "b"), id(doc, "d")]);
    expect(names(grouped.root)).toEqual(["a", "c", "[b d]"]);
    expect(findLayer(grouped.root, groupId!)?.kind).toBe("group");
    // and ungrouping puts them back in that place
    expect(names(ungroup(grouped, groupId!).root)).toEqual(["a", "c", "b", "d"]);
  });

  it("moves a layer into a group and won't move a group into itself", () => {
    const doc = fourLayers();
    const { doc: grouped, groupId } = groupLayers(doc, [id(doc, "c"), id(doc, "d")]);
    const into = moveLayer(grouped, id(doc, "a"), groupId!, 2);
    expect(names(into.root)).toEqual(["b", "[c d a]"]);
    expect(moveLayer(into, groupId!, groupId!, 0)).toBe(into);
  });

  it("deletes layers but never the whole image", () => {
    const doc = fourLayers();
    expect(names(deleteLayers(doc, [id(doc, "b"), ROOT_ID]).root)).toEqual(["a", "c", "d"]);
  });

  it("copies only the path to a change, so untouched layers keep their identity", () => {
    const doc = fourLayers();
    const { doc: grouped, groupId } = groupLayers(doc, [id(doc, "c"), id(doc, "d")]);
    const group = findLayer(grouped.root, groupId!) as GroupLayer;
    const c = group.children[0];
    const after = setParam(grouped, c.ops[0].uid, "stops", 1);
    expect(findLayer(after.root, id(doc, "a"))).toBe(findLayer(grouped.root, id(doc, "a")));
    expect(findLayer(after.root, c.id)).not.toBe(c);
    expect(findParent(after.root, c.id)?.parent).not.toBe(group);
    // a no-op edit returns the same document
    expect(setLayerProps(after, c.id, { opacity: 1 })).toBe(after);
  });
});
