import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { SourceFile } from "../app/sources";
import {
  addLayer,
  documentFromImage,
  groupLayers,
  imageLayer,
  newUid,
  reserveUids,
  setCrop,
  setLayerProps,
  setParam,
  type Document,
  type Layer,
} from "../doc/document";
import { decodeProject, encodeProject, migrate, PROJECT_VERSION } from "./project";

const photo = { id: "src1", name: "photo.HEIC", width: 400, height: 300 };
const sourceBytes = new Uint8Array([1, 2, 3, 4, 5, 250]);
const sources = new Map<string, SourceFile>([["src1", { name: "photo.HEIC", bytes: sourceBytes, mime: "image/heic" }]]);

function sampleDoc(): Document {
  let doc = documentFromImage(photo);
  const copy = { ...imageLayer(photo, doc.canvas!), opacity: 0.5, blend: "multiply" };
  doc = addLayer(doc, copy);
  const { doc: grouped, groupId } = groupLayers(doc, [copy.id]);
  doc = setLayerProps(grouped, groupId!, { opacity: 0.8 });
  const exposure = doc.root.ops.find((o) => o.opId === "exposure")!;
  doc = setParam(doc, exposure.uid, "stops", 0.5);
  return setCrop(doc, { x: 10, y: 20, width: 200, height: 150 });
}

describe("project files", () => {
  it("round-trips the document and the original source bytes", () => {
    const doc = sampleDoc();
    const { doc: loaded, sources: loadedSources } = decodeProject(encodeProject(doc, sources));
    expect(loaded).toEqual(doc);
    expect(loadedSources.get("src1")?.bytes).toEqual(sourceBytes);
    expect(loadedSources.get("src1")?.mime).toBe("image/heic");
  });

  it("stores each source once, under sources/<id>.<ext>", () => {
    const files = unzipSync(encodeProject(sampleDoc(), sources));
    expect(Object.keys(files).sort()).toEqual(["document.json", "sources/src1.heic"]);
  });

  it("round-trips layer kinds it doesn't know about", () => {
    const text = { ...imageLayer(photo, { width: 1, height: 1 }), kind: "text", text: "Monolith" } as unknown as Layer;
    const doc = addLayer(documentFromImage(photo), text);
    expect(decodeProject(encodeProject(doc, sources)).doc).toEqual(doc);
  });

  it("refuses to save without an image layer's source", () => {
    expect(() => encodeProject(sampleDoc(), new Map())).toThrow(/photo\.HEIC/);
  });

  it("rejects a wrong format, a newer version, and files that aren't projects", () => {
    const zipOf = (json: unknown) => zipSync({ "document.json": strToU8(JSON.stringify(json)) });
    const document = documentFromImage(photo);
    expect(() => decodeProject(zipOf({ format: "other", version: 1, document }))).toThrow(/Not an imglab project/);
    expect(() => decodeProject(zipOf({ format: "imglab", version: PROJECT_VERSION + 1, document }))).toThrow(
      /newer imglab/,
    );
    expect(() => migrate({ format: "imglab", version: "1", document })).toThrow(/version/);
    expect(() => migrate({ format: "imglab", version: 1, document: { name: "x" } })).toThrow(/damaged/);
    expect(() => decodeProject(new Uint8Array([1, 2, 3]))).toThrow(/Not an imglab project/);
    // A valid document whose image is missing from the zip.
    expect(() => decodeProject(zipOf({ format: "imglab", version: 1, document }))).toThrow(/missing/);
  });
});

describe("reserveUids", () => {
  it("makes new uids larger than every id in a loaded document", () => {
    const doc = sampleDoc();
    const json = JSON.parse(JSON.stringify(doc));
    json.root.children[0].id = "layer9000";
    json.root.ops[0].uid = "op9500";
    reserveUids(json);
    expect(Number(newUid("layer").replace(/\D/g, ""))).toBeGreaterThan(9500);
  });
});
