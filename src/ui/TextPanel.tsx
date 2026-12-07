import { useEffect, useRef, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { editor } from "../app/editor";
import {
  canvasFontsChanged,
  canvasFontStatus,
  cssFontFamily,
  fontFamilies,
  installedFamily,
  loadFontFamilies,
  nearestFace,
  weightOptions,
} from "../app/fonts";
import { useObservable } from "../app/observable";
import {
  downloadError,
  downloading,
  ensureOpenFont,
  installForAllApps,
  licenseInfo,
  openFamily,
  openLicense,
  type OpenFont,
  type OpenFontCategory,
} from "../app/openFonts";
import { OpenFontList, pickOpenFont, useOpenFontMatches } from "./OpenFontList";
import { applyTextStyle } from "../app/textEditing";
import type { TextAlign, TextFill, TextLayer, TextStyle } from "../doc/document";
import { docStore } from "../doc/store";

/**
 * The sidebar's Text section, for the focused text layer (or the text being
 * typed): font, weight and italic, size, tracking, line height, alignment, fill.
 * A slider drag, a run of typing in a number field, or a session in the colour
 * panel is one undo step.
 */

/** Start of a gesture: close any open step, and close this one on release. */
const startGesture = () => {
  docStore.endGroup();
  window.addEventListener("pointerup", docStore.endGroup, { once: true });
};

function TextSlider({
  label,
  value,
  min,
  max,
  step = 1,
  group,
  set,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  group: string;
  set: (v: number, group: string) => void;
}) {
  return (
    <label className="param text-slider">
      <span className="param-label">{label}</span>
      <input
        className="text-number"
        type="number"
        min={min}
        step={step}
        value={Number(value.toFixed(3))}
        onChange={(e) => {
          const v = e.target.valueAsNumber;
          if (Number.isFinite(v)) set(v, group);
        }}
        onFocus={docStore.endGroup}
        onBlur={docStore.endGroup}
      />
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(Number(e.target.value), group)}
        onPointerDown={startGesture}
        onBlur={docStore.endGroup}
      />
    </label>
  );
}

/** A colour swatch: the native picker (the macOS colour panel), one undo step per visit. */
function Swatch({ value, group, onChange, title }: { value: string; group: string; onChange: (v: string, group: string) => void; title: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // "change" fires when the panel commits; "input" (React's onChange) on every move.
    const el = ref.current!;
    el.addEventListener("change", docStore.endGroup);
    return () => el.removeEventListener("change", docStore.endGroup);
  }, []);
  return (
    <input
      ref={ref}
      className="text-swatch"
      type="color"
      title={title}
      value={value}
      onClick={docStore.endGroup}
      onChange={(e) => onChange(e.target.value, group)}
      onBlur={docStore.endGroup}
    />
  );
}

type FontTab = "installed" | "open";

/**
 * A font family field with a filterable list in two tabs: the installed families
 * (and downloaded open fonts), each shown in its own face, and open fonts to
 * browse (see OpenFontList).
 */
function FontPicker({ layer, onPick }: { layer: TextLayer; onPick: (family: string) => void }) {
  const value = layer.fontFamily;
  const families = useObservable(fontFamilies);
  const busy = useObservable(downloading);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<FontTab>("installed");
  const [category, setCategory] = useState<OpenFontCategory | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => void loadFontFamilies(), []);

  const q = query.trim().toLowerCase();
  const names = families.map((f) => f.family);
  const matches = (q ? names.filter((f) => f.toLowerCase().includes(q)) : names).slice(0, 300);
  const openMatches = useOpenFontMatches(query, category, open && tab === "open");
  const count = tab === "open" ? openMatches.length : matches.length;

  useEffect(() => {
    if (tab === "installed") listRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active, open, tab]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const pick = (family: string) => {
    close();
    if (family && family !== value) onPick(family);
  };
  const pickOpen = (font: OpenFont | undefined) => {
    if (!font) return;
    // Starts before the list closes, so the preview stays on the canvas while it downloads.
    void pickOpenFont(font, (family) => family !== value && onPick(family), ensureOpenFont);
    close();
  };
  const switchTab = (t: FontTab) => {
    setTab(t);
    setActive(t === "installed" ? Math.max(0, names.indexOf(value)) : 0);
  };

  if (!open) {
    return (
      <button
        className="font-button"
        style={{ fontFamily: cssFontFamily(value) }}
        onClick={() => {
          setOpen(true);
          setActive(tab === "installed" ? Math.max(0, names.indexOf(value)) : 0);
        }}
        title="Font"
      >
        {busy ? (
          <span className="font-busy">
            <span className="spinner" /> Downloading {busy}…
          </span>
        ) : (
          value
        )}
      </button>
    );
  }
  return (
    <div className="font-picker">
      <input
        className="font-search"
        autoFocus
        placeholder={value}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const d = e.key === "ArrowDown" ? 1 : -1;
            setActive((a) => Math.max(0, Math.min(count - 1, a + d)));
          } else if (e.key === "Enter") {
            if (tab === "open") pickOpen(openMatches[active]);
            else pick(matches[active] ?? query.trim());
          } else if (e.key === "Escape") {
            close();
          }
        }}
      />
      <div className="font-dropdown">
        <div className="font-tabs segmented">
          {(
            [
              ["installed", "Installed"],
              ["open", "Open fonts"],
            ] as const
          ).map(([t, label]) => (
            <button key={t} className={tab === t ? "on" : ""} onPointerDown={(e) => e.preventDefault()} onClick={() => switchTab(t)}>
              {label}
            </button>
          ))}
        </div>
        {tab === "open" ? (
          <OpenFontList
            layer={layer}
            fonts={openMatches}
            active={active}
            category={category}
            current={value}
            onCategory={(c) => {
              setCategory(c);
              setActive(0);
            }}
            onActive={setActive}
            onPick={pickOpen}
          />
        ) : (
          <div className="font-list" ref={listRef}>
            {matches.map((f, i) => {
              // A downloaded open font is drawn from its files, loaded on demand.
              if (openFamily(f)) canvasFontStatus(f);
              return (
                <div
                  key={f}
                  className={`font-item ${i === active ? "active" : ""} ${f === value ? "current" : ""}`}
                  style={{ fontFamily: cssFontFamily(f) }}
                  onPointerDown={(e) => e.preventDefault() /* keep the search field focused */}
                  onClick={() => pick(f)}
                  onPointerEnter={() => setActive(i)}
                >
                  {f}
                </div>
              );
            })}
            {!matches.length && <div className="font-item none">{families.length ? "No match" : "Loading fonts…"}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

/** For an open font: its licence (linked), and copying it into ~/Library/Fonts for other apps. */
function OpenFontInfo({ family }: { family: string }) {
  const error = useObservable(downloadError);
  useObservable(fontFamilies);
  const open = openFamily(family)?.open;
  const install = async (id: string) => {
    const yes = await ask(`Copy ${family}'s font files into ~/Library/Fonts, so other apps (Affinity, say) can use it too?`, {
      title: "Install for all apps",
      kind: "info",
      okLabel: "Install",
      cancelLabel: "Cancel",
    });
    if (!yes) return;
    try {
      const files = await installForAllApps(id);
      editor.status.set(`Installed ${family} for all apps (${files.length} file${files.length === 1 ? "" : "s"} in ~/Library/Fonts)`);
    } catch (e) {
      editor.status.set(`Couldn't install ${family}: ${e}`);
    }
  };
  return (
    <>
      {error && <p className="text-warning">{error}</p>}
      {open && (
        <p className="text-note open-font-info">
          Open font ·{" "}
          <button className="link" title={`${licenseInfo(open.license).name} (opens in your browser)`} onClick={() => openLicense(open.license)}>
            {open.license || "licence unknown"}
          </button>
          {open.id ? (
            <>
              {" · "}
              <button className="link" onClick={() => install(open.id!)}>
                Install for all apps
              </button>
            </>
          ) : (
            " · from this project"
          )}
        </p>
      )}
    </>
  );
}

function AlignIcon({ align }: { align: TextAlign }) {
  const rows = [12, 8, 12, 6];
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      {rows.map((w, i) => {
        const x = align === "left" ? 2 : align === "right" ? 14 - w : 8 - w / 2;
        return <rect key={i} x={x} y={2.5 + i * 3.2} width={w} height={1.4} rx={0.6} fill="currentColor" />;
      })}
    </svg>
  );
}

export function TextPanel({ layer }: { layer: TextLayer }) {
  const set = (props: Partial<TextStyle>, group?: string) => applyTextStyle(props, group);
  const g = (key: string) => `text-style:${layer.id}:${key}`;
  const fill = layer.fill;
  const setFill = (next: TextFill, group?: string) => set({ fill: next }, group);
  const solidColor = fill.kind === "solid" ? fill.color : fill.from;

  // Weights and italic from the faces actually installed (all of them until the list loads).
  useObservable(fontFamilies);
  useObservable(canvasFontsChanged);
  useEffect(() => void loadFontFamilies(), []);
  const faces = installedFamily(layer.fontFamily)?.faces ?? [];
  const weights = weightOptions(faces, layer.fontWeight);
  const hasItalic = !faces.length || faces.some((f) => f.italic);
  const canvasStatus = canvasFontStatus(layer.fontFamily);
  const pickFamily = (fontFamily: string) => {
    const next = installedFamily(fontFamily)?.faces ?? [];
    set({ fontFamily, ...nearestFace(next, layer.fontWeight, layer.italic) });
  };

  return (
    <section className="text-panel">
      <div className="sidebar-header">
        <h2>Text</h2>
      </div>
      <FontPicker layer={layer} onPick={pickFamily} />
      <OpenFontInfo family={layer.fontFamily} />
      {canvasStatus === "unavailable" && (
        <p className="text-warning">
          {layer.fontFamily} can't be drawn here (its files couldn't be loaded), so the text shows in a fallback font.
        </p>
      )}
      {canvasStatus === "loading" && <p className="text-note">Loading {layer.fontFamily}…</p>}
      <div className="text-row">
        <select
          className="text-weight"
          value={layer.fontWeight}
          onChange={(e) => set(nearestFace(faces, Number(e.target.value), layer.italic))}
          title="Weight"
        >
          {weights.map(([w, name]) => (
            <option key={w} value={w}>
              {name}
            </option>
          ))}
        </select>
        <button
          className={`icon-toggle italic ${layer.italic ? "on" : ""}`}
          title={hasItalic ? "Italic" : `${layer.fontFamily} has no italic`}
          disabled={!hasItalic && !layer.italic}
          onClick={() => set(nearestFace(faces, layer.fontWeight, !layer.italic))}
        >
          I
        </button>
        <div className="segmented text-align">
          {(["left", "center", "right"] as const).map((a) => (
            <button key={a} className={layer.align === a ? "on" : ""} title={`Align ${a}`} onClick={() => set({ align: a })}>
              <AlignIcon align={a} />
            </button>
          ))}
        </div>
      </div>
      <TextSlider label="Size" value={layer.fontSize} min={4} max={1000} group={g("size")} set={(fontSize, gr) => set({ fontSize: Math.max(1, fontSize) }, gr)} />
      <TextSlider label="Tracking" value={layer.tracking} min={-200} max={1000} step={5} group={g("tracking")} set={(tracking, gr) => set({ tracking }, gr)} />
      <TextSlider label="Line height" value={layer.lineHeight} min={0.5} max={3} step={0.05} group={g("lineHeight")} set={(lineHeight, gr) => set({ lineHeight: Math.max(0.1, lineHeight) }, gr)} />
      <div className="text-row text-fill">
        <span className="param-label">Fill</span>
        <div className="segmented">
          <button
            className={fill.kind === "solid" ? "on" : ""}
            onClick={() => fill.kind !== "solid" && setFill({ kind: "solid", color: fill.from })}
          >
            Solid
          </button>
          <button
            className={fill.kind === "gradient" ? "on" : ""}
            onClick={() =>
              fill.kind !== "gradient" && setFill({ kind: "gradient", from: fill.color, to: fill.color === "#000000" ? "#ffffff" : "#000000", angle: 0 })
            }
          >
            Gradient
          </button>
        </div>
      </div>
      {fill.kind === "solid" ? (
        <div className="text-row">
          <Swatch title="Colour" value={solidColor} group={g("color")} onChange={(color, gr) => setFill({ kind: "solid", color }, gr)} />
          <span className="text-swatch-hex">{solidColor}</span>
        </div>
      ) : (
        <>
          <div className="text-row">
            <Swatch title="Start colour" value={fill.from} group={g("from")} onChange={(from, gr) => setFill({ ...fill, from }, gr)} />
            <span className="gradient-preview" style={{ background: `linear-gradient(90deg, ${fill.from}, ${fill.to})` }} />
            <Swatch title="End colour" value={fill.to} group={g("to")} onChange={(to, gr) => setFill({ ...fill, to }, gr)} />
          </div>
          <TextSlider label="Angle" value={fill.angle} min={0} max={360} group={g("angle")} set={(angle, gr) => setFill({ ...fill, angle }, gr)} />
        </>
      )}
    </section>
  );
}
