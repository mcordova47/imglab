import { useEffect, useRef, useState } from "react";
import {
  canvasFontsChanged,
  canvasFontStatus,
  fontFamilies,
  installedFamily,
  loadFontFamilies,
  nearestFace,
  weightOptions,
} from "../app/fonts";
import { useObservable } from "../app/observable";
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

/** A font family field with a filterable list of the installed families, each shown in its own face. */
function FontPicker({ value, onPick }: { value: string; onPick: (family: string) => void }) {
  const families = useObservable(fontFamilies);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => void loadFontFamilies(), []);

  const q = query.trim().toLowerCase();
  const names = families.map((f) => f.family);
  const matches = (q ? names.filter((f) => f.toLowerCase().includes(q)) : names).slice(0, 300);

  useEffect(() => {
    listRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const pick = (family: string) => {
    setOpen(false);
    setQuery("");
    if (family && family !== value) onPick(family);
  };

  if (!open) {
    return (
      <button
        className="font-button"
        style={{ fontFamily: `"${value}"` }}
        onClick={() => {
          setOpen(true);
          setActive(Math.max(0, names.indexOf(value)));
        }}
        title="Font"
      >
        {value}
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
            setActive((a) => Math.max(0, Math.min(matches.length - 1, a + d)));
          } else if (e.key === "Enter") {
            pick(matches[active] ?? query.trim());
          } else if (e.key === "Escape") {
            setOpen(false);
            setQuery("");
          }
        }}
      />
      <div className="font-list" ref={listRef}>
        {matches.map((f, i) => (
          <div
            key={f}
            className={`font-item ${i === active ? "active" : ""} ${f === value ? "current" : ""}`}
            style={{ fontFamily: `"${f}"` }}
            onPointerDown={(e) => e.preventDefault() /* keep the search field focused */}
            onClick={() => pick(f)}
            onPointerEnter={() => setActive(i)}
          >
            {f}
          </div>
        ))}
        {!matches.length && <div className="font-item none">{families.length ? "No match" : "Loading fonts…"}</div>}
      </div>
    </div>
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
      <FontPicker value={layer.fontFamily} onPick={pickFamily} />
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
