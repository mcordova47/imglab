import { useEffect, useRef, useState, type RefObject } from "react";
import { editor } from "../app/editor";
import { installedFamily, nearestFace } from "../app/fonts";
import { useObservable } from "../app/observable";
import {
  catalog,
  catalogError,
  CATEGORIES,
  downloading,
  facesOf,
  filterCatalog,
  licenseInfo,
  loadCatalog,
  loadPreviewFace,
  previewFamily,
  previewLoaded,
  rowFace,
  type OpenFont,
  type OpenFontCategory,
} from "../app/openFonts";
import type { TextLayer } from "../doc/document";

/**
 * The font picker's "Open fonts" tab: Google Fonts' families, filtered by the
 * search field and a category, each row showing the text layer's text in that
 * font (preview files load only for rows on screen). Hovering a row, or arrowing
 * to it, shows the layer in that font on the canvas (editor.fontPreview) until
 * the pointer leaves the list or the picker closes.
 */

/** Rows listed at most (search to narrow). */
const MAX_ROWS = 600;
const FALLBACK_SAMPLE = "Album Title";

/**
 * The open fonts matching the search and category (what the list shows, in
 * order). The catalogue is loaded once `shown` (the tab is open), not before.
 */
export function useOpenFontMatches(query: string, category: OpenFontCategory | null, shown: boolean): OpenFont[] {
  const list = useObservable(catalog);
  useEffect(() => void (shown && loadCatalog()), [shown]);
  if (!shown) return [];
  return filterCatalog(list ?? [], query, category).slice(0, MAX_ROWS);
}

let previewRequest = 0;
/** While a picked font downloads, its preview stays on the canvas after the picker closes. */
let holdPreview = false;

/** Show `layer` in `font` on the canvas (once its preview file is loaded). */
function tryOn(font: OpenFont | undefined, layer: TextLayer) {
  const n = ++previewRequest;
  if (!font) return editor.fontPreview.set(null);
  const face = nearestFace(facesOf(font), layer.fontWeight, layer.italic);
  void loadPreviewFace(font, face.weight, face.italic).then((ok) => {
    if (ok && n === previewRequest) {
      editor.fontPreview.set({ layerId: layer.id, fontFamily: previewFamily(font.id), fontWeight: face.weight, italic: face.italic });
    }
  });
}

function endPreview() {
  if (holdPreview) return;
  previewRequest++;
  editor.fontPreview.set(null);
}

/** Use a font: download it if needed (its preview stays on the canvas meanwhile), then apply it. */
export async function pickOpenFont(font: OpenFont, apply: (family: string) => void, ensure: (f: OpenFont) => Promise<string | null>) {
  holdPreview = true;
  try {
    const family = await ensure(font);
    if (family) apply(family);
  } finally {
    holdPreview = false;
    endPreview();
  }
}

function OpenFontRow({
  font,
  sample,
  tracking,
  active,
  current,
  root,
  onHover,
  onPick,
}: {
  font: OpenFont;
  sample: string;
  tracking: number;
  active: boolean;
  current: boolean;
  root: RefObject<HTMLDivElement | null>;
  onHover: () => void;
  onPick: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const face = rowFace(font);
  const [ready, setReady] = useState(() => previewLoaded(font, face.weight, face.italic));
  const busy = useObservable(downloading) === font.family;

  // Load the preview file once the row is (nearly) on screen.
  useEffect(() => {
    if (ready) return;
    let visible = false;
    let gone = false;
    const wanted = () => visible && !gone;
    const load = async () => {
      // Skipped while scrolled away (or loading for another row that went): ask again.
      while (wanted() && !(await loadPreviewFace(font, face.weight, face.italic, wanted)));
      if (!gone && previewLoaded(font, face.weight, face.italic)) setReady(true);
    };
    const observer = new IntersectionObserver(
      ([e]) => {
        const was = visible;
        visible = e.isIntersecting;
        if (visible && !was) void load();
      },
      { root: root.current, rootMargin: "120px 0px" },
    );
    observer.observe(ref.current!);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [font, ready]);

  const license = licenseInfo(font.license).name;
  const have = !!installedFamily(font.family);
  return (
    <div
      ref={ref}
      className={`font-item open-font-item ${active ? "active" : ""} ${current ? "current" : ""}`}
      title={`${font.family}: ${license}${have ? " (on this Mac)" : ""}`}
      onPointerDown={(e) => e.preventDefault() /* keep the search field focused */}
      onPointerEnter={onHover}
      onClick={onPick}
    >
      <div
        className={`open-font-sample ${ready ? "" : "loading"}`}
        style={{
          fontFamily: `"${previewFamily(font.id)}", -apple-system, sans-serif`,
          fontWeight: face.weight,
          fontStyle: face.italic ? "italic" : "normal",
          letterSpacing: `${Math.max(-0.1, Math.min(0.5, tracking / 1000))}em`,
        }}
      >
        {sample}
      </div>
      <div className="open-font-meta">
        <span>{font.family}</span>
        {busy ? <span className="spinner" aria-label="Downloading" /> : have && <span className="open-font-have">✓</span>}
      </div>
    </div>
  );
}

export function OpenFontList({
  layer,
  fonts,
  active,
  category,
  current,
  onCategory,
  onActive,
  onPick,
}: {
  layer: TextLayer;
  fonts: OpenFont[];
  active: number;
  category: OpenFontCategory | null;
  current: string;
  onCategory: (c: OpenFontCategory | null) => void;
  onActive: (i: number) => void;
  onPick: (font: OpenFont) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const list = useObservable(catalog);
  const error = useObservable(catalogError);
  const [hovering, setHovering] = useState(false);
  const firstLine = layer.text.split("\n").find((l) => l.trim()) ?? "";
  const sample = firstLine.trim().slice(0, 40) || FALLBACK_SAMPLE;

  // The active row (hovered, or reached with the arrow keys) is tried on the canvas.
  const activeFont = fonts[active];
  const [keyed, setKeyed] = useState(false);
  useEffect(() => {
    if (hovering || keyed) tryOn(activeFont, layer);
  }, [activeFont?.id, hovering, keyed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => (e.key === "ArrowDown" || e.key === "ArrowUp") && setKeyed(true);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => endPreview, []);
  useEffect(() => {
    listRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <>
      <div className="font-chips">
        {/* One category at a time; clicking the chosen one again shows all. */}
        {CATEGORIES.map(([c, label]) => (
          <button
            key={label}
            className={`chip ${category === c ? "on" : ""}`}
            title={category === c ? "Show all" : undefined}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => onCategory(category === c ? null : c)}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        className="font-list open-font-list"
        ref={listRef}
        onPointerEnter={() => setHovering(true)}
        onPointerLeave={() => {
          setHovering(false);
          setKeyed(false);
          endPreview();
        }}
      >
        {fonts.map((f, i) => (
          <OpenFontRow
            key={f.id}
            font={f}
            sample={sample}
            tracking={layer.tracking}
            active={i === active}
            current={f.family === current}
            root={listRef}
            onHover={() => {
              setKeyed(false);
              onActive(i);
            }}
            onPick={() => onPick(f)}
          />
        ))}
        {!fonts.length && (
          <div className="font-item none">
            {list ? "No match" : error ? `Couldn't load the open fonts list. ${error}` : "Loading open fonts…"}
          </div>
        )}
      </div>
    </>
  );
}
