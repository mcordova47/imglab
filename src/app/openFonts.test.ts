import { describe, expect, it } from "vitest";
import { addLayer, blankDocument, setTextProps, textLayer, type TextStyle } from "../doc/document";
import { withFontPreview } from "./fontPreview";
import { mergeFamilies, type InstalledFamily } from "./fonts";
import { facesOf, filterCatalog, licenseInfo, parseCatalog, rowFace, usedFontFamilies } from "./openFonts";

// Entries as Fontsource's https://api.fontsource.org/v1/fonts lists them.
const raw = [
  {
    id: "playfair-display",
    family: "Playfair Display",
    subsets: ["cyrillic", "latin", "latin-ext", "vietnamese"],
    weights: [900, 400, 500, 600, 700, 800],
    styles: ["italic", "normal"],
    defSubset: "latin",
    variable: true,
    lastModified: "2025-09-11",
    category: "serif",
    license: "OFL-1.1",
    type: "google",
  },
  { id: "poiret-one", family: "Poiret One", subsets: ["latin"], weights: [400], styles: ["normal"], defSubset: "latin", category: "display", license: "OFL-1.1", type: "google" },
  { id: "0xproto", family: "0xProto", weights: [400, 700], styles: ["normal", "italic"], defSubset: "latin", category: "monospace", license: "OFL-1.1", type: "other" },
  { id: "material-icons", family: "Material Icons", weights: [400], styles: ["normal"], category: "icons", license: "Apache-2.0", type: "google" },
  { id: "Bad Id", family: "Bad", weights: [400], styles: ["normal"], category: "serif", type: "google" },
  { id: "noto-serif-kr", family: "Noto Serif KR", weights: [200, 900], styles: ["normal"], defSubset: "korean", category: "serif", license: "OFL-1.1", type: "google" },
  { id: "space-mono", family: "Space Mono", weights: [400, 700], styles: ["italic"], defSubset: "latin", category: "monospace", license: "OFL-1.1", type: "google" },
  null,
  "junk",
];

describe("open font catalogue", () => {
  const list = parseCatalog(raw);

  it("keeps Google's families with a category, sorted, and skips the rest", () => {
    expect(list.map((f) => f.family)).toEqual(["Noto Serif KR", "Playfair Display", "Poiret One", "Space Mono"]);
    expect(parseCatalog({ not: "a list" })).toEqual([]);
  });

  it("reads weights, styles, licence and the preview subset", () => {
    const playfair = list.find((f) => f.id === "playfair-display")!;
    expect(playfair).toEqual({
      id: "playfair-display",
      family: "Playfair Display",
      category: "serif",
      weights: [400, 500, 600, 700, 800, 900],
      italic: true,
      upright: true,
      license: "OFL-1.1",
      subset: "latin",
    });
    expect(list.find((f) => f.id === "noto-serif-kr")!.subset).toBe("korean");
    expect(list.find((f) => f.id === "space-mono")!.category).toBe("mono");
  });

  it("filters by name and category", () => {
    expect(filterCatalog(list, "PLAY", null).map((f) => f.id)).toEqual(["playfair-display"]);
    expect(filterCatalog(list, "", "serif").map((f) => f.id)).toEqual(["noto-serif-kr", "playfair-display"]);
    expect(filterCatalog(list, "one", "serif")).toEqual([]);
  });

  it("lists faces and picks the row's face: regular, else the nearest", () => {
    const poiret = list.find((f) => f.id === "poiret-one")!;
    expect(facesOf(poiret)).toEqual([{ weight: 400, italic: false }]);
    expect(rowFace(list.find((f) => f.id === "noto-serif-kr")!)).toEqual({ weight: 200, italic: false });
    expect(rowFace(list.find((f) => f.id === "space-mono")!)).toEqual({ weight: 400, italic: true });
  });

  it("names licences and links them", () => {
    expect(licenseInfo("OFL-1.1").name).toBe("SIL Open Font License 1.1");
    expect(licenseInfo("OFL-1.1").url).toMatch(/^https:\/\//);
    expect(licenseInfo("CC0-1.0")).toEqual({ name: "CC0-1.0", url: null });
  });
});

describe("font families", () => {
  const fam = (family: string, open?: InstalledFamily["open"]): InstalledFamily => ({ family, faces: [], open });

  it("lists open fonts with the system's, the open one winning a name clash", () => {
    const merged = mergeFamilies([fam("Times"), fam("Poiret One")], [fam("poiret one", { id: "poiret-one", license: "OFL-1.1" }), fam("Fraunces", { license: "OFL-1.1" })]);
    expect(merged.map((f) => [f.family, !!f.open])).toEqual([
      ["Fraunces", true],
      ["poiret one", true],
      ["Times", false],
    ]);
  });
});

const style: TextStyle = {
  text: "red cedar",
  fontFamily: "Times New Roman",
  fontWeight: 400,
  italic: false,
  fontSize: 100,
  tracking: 300,
  lineHeight: 1.2,
  align: "center",
  fill: { kind: "solid", color: "#ffffff" },
};

describe("font preview override", () => {
  const layer = textLayer(style, 50, 50);
  const doc = addLayer(blankDocument(500, 500), layer);
  const calls: unknown[] = [];
  // Stands in for editTextLayer (which measures text, and needs a canvas).
  const edit = (d: typeof doc, id: string, props: Partial<TextStyle>) => {
    calls.push([id, props]);
    return setTextProps(d, id, props);
  };
  const preview = { layerId: layer.id, fontFamily: "imglab-preview fraunces", fontWeight: 700, italic: true };

  it("leaves the document alone with no preview, a missing layer, or the same font", () => {
    expect(withFontPreview(doc, null, edit)).toBe(doc);
    expect(withFontPreview(doc, { ...preview, layerId: "nope" }, edit)).toBe(doc);
    expect(withFontPreview(doc, { ...preview, fontFamily: "Times New Roman", fontWeight: 400, italic: false }, edit)).toBe(doc);
    expect(calls).toEqual([]);
  });

  it("restyles the layer in a new document, without touching the original", () => {
    const shown = withFontPreview(doc, preview, edit);
    expect(shown).not.toBe(doc);
    const l = shown.root.children.find((c) => c.id === layer.id);
    expect(l).toMatchObject({ fontFamily: "imglab-preview fraunces", fontWeight: 700, italic: true, text: "red cedar", tracking: 300 });
    expect(doc.root.children.find((c) => c.id === layer.id)).toMatchObject({ fontFamily: "Times New Roman", fontWeight: 400 });
    expect(calls).toEqual([[layer.id, { fontFamily: "imglab-preview fraunces", fontWeight: 700, italic: true }]]);
  });

  it("finds the families text layers use", () => {
    const two = addLayer(addLayer(doc, textLayer({ ...style, fontFamily: "Fraunces" }, 0, 0)), textLayer({ ...style, fontFamily: "fraunces" }, 0, 0));
    expect(usedFontFamilies(two).sort()).toEqual(["Times New Roman", "fraunces"]);
  });
});
