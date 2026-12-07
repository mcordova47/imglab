import { useEffect, useRef, useState } from "react";
import { setEffectKindEnabled, updateEffect, type EffectProps } from "../doc/effects";
import type { Effect, Layer } from "../doc/layers";
import { docStore } from "../doc/store";
import { effectDefs } from "../effects/registry";
import { paramValue, type EffectDef, type EffectParamDef, type EffectParamValue, type GradientStops } from "../effects/types";
import { BLEND_GROUPS, BLEND_MODES } from "../render/blendModes";

/**
 * The sidebar's Effects section for the focused layer or group: one row per
 * effect kind (a checkbox, its name, and a disclosure for its controls). The
 * controls come from the kind's params (src/effects/*.effect.ts), plus opacity
 * and blend mode, which every effect has. A slider or dial drag is one undo step.
 */

/** Start of a gesture: close any open step, and close this one on release. */
const startGesture = () => {
  docStore.endGroup();
  window.addEventListener("pointerup", docStore.endGroup, { once: true });
};

type Set = (props: EffectProps, params?: Record<string, EffectParamValue>, group?: string) => void;

function FxSlider({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="param fx-slider">
      <span className="param-label">{label}</span>
      <span className="fx-number">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={Number(value.toFixed(2))}
          onChange={(e) => {
            const v = e.target.valueAsNumber;
            if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
          }}
          onFocus={docStore.endGroup}
          onBlur={docStore.endGroup}
        />
        {unit && <span className="fx-unit">{unit}</span>}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerDown={startGesture}
        onBlur={docStore.endGroup}
      />
    </label>
  );
}

/** Direction of the light, in degrees (0 = right, counter-clockwise): a small dial and a number. */
function AngleDial({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const fromPointer = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    let a = Math.round((Math.atan2(-dy, dx) * 180) / Math.PI);
    if (e.shiftKey) a = Math.round(a / 15) * 15;
    onChange(((a % 360) + 360) % 360);
  };
  const rad = (value * Math.PI) / 180;
  return (
    <div className="param fx-angle">
      <span className="param-label">{label}</span>
      <svg
        ref={ref}
        className="fx-dial"
        viewBox="-10 -10 20 20"
        width="22"
        height="22"
        onPointerDown={(e) => {
          startGesture();
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => e.buttons && fromPointer(e)}
      >
        <circle r="8.5" />
        <line x1="0" y1="0" x2={Math.cos(rad) * 8} y2={-Math.sin(rad) * 8} />
      </svg>
      <span className="fx-number">
        <input
          type="number"
          step={1}
          value={Math.round(value)}
          onChange={(e) => {
            const v = e.target.valueAsNumber;
            if (Number.isFinite(v)) onChange(((v % 360) + 360) % 360);
          }}
          onFocus={docStore.endGroup}
          onBlur={docStore.endGroup}
        />
        <span className="fx-unit">°</span>
      </span>
    </div>
  );
}

/** A colour swatch: the native picker (the macOS colour panel), one undo step per visit. */
function FxSwatch({ value, onChange, title = "Colour" }: { value: string; onChange: (v: string) => void; title?: string }) {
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
      onChange={(e) => onChange(e.target.value)}
      onBlur={docStore.endGroup}
    />
  );
}

/** "#rrggbb" and 0..1 → a CSS colour. */
const cssColor = (hex: string, opacity: number) => {
  const n = parseInt(hex.slice(1), 16) || 0;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
};

/** A stop's opacity in %, a small number field. */
function StopOpacity({ title, value, onChange }: { title: string; value: number; onChange: (v: number) => void }) {
  return (
    <span className="fx-number">
      <input
        type="number"
        title={title}
        min={0}
        max={100}
        step={1}
        value={Math.round(value * 100)}
        onChange={(e) => {
          const v = e.target.valueAsNumber;
          if (Number.isFinite(v)) onChange(Math.min(100, Math.max(0, v)) / 100);
        }}
        onFocus={docStore.endGroup}
        onBlur={docStore.endGroup}
      />
      <span className="fx-unit">%</span>
    </span>
  );
}

/** Two stops, as the text panel shows a gradient fill: start swatch, preview, end swatch; each stop's opacity below. */
function GradientControl({ value, onChange }: { value: GradientStops; onChange: (v: GradientStops, part: string) => void }) {
  const from = cssColor(value.from, value.fromOpacity);
  const to = cssColor(value.to, value.toOpacity);
  return (
    <div className="fx-gradient">
      <div className="text-row">
        <FxSwatch title="Start colour" value={value.from} onChange={(v) => onChange({ ...value, from: v }, "from")} />
        <span
          className="gradient-preview"
          style={{ background: `linear-gradient(90deg, ${from}, ${to}), repeating-conic-gradient(#9e9e9e 0 25%, #c7c7c7 0 50%) 0 0 / 8px 8px` }}
        />
        <FxSwatch title="End colour" value={value.to} onChange={(v) => onChange({ ...value, to: v }, "to")} />
      </div>
      <div className="fx-gradient-opacity">
        <StopOpacity title="Start opacity" value={value.fromOpacity} onChange={(v) => onChange({ ...value, fromOpacity: v }, "fromOpacity")} />
        <span className="param-label">Opacity</span>
        <StopOpacity title="End opacity" value={value.toOpacity} onChange={(v) => onChange({ ...value, toOpacity: v }, "toOpacity")} />
      </div>
    </div>
  );
}

function BlendSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className="fx-blend" value={value} onChange={(e) => onChange(e.target.value)} title="Blend mode">
      {BLEND_GROUPS.map((g) => {
        const options = BLEND_MODES.filter((m) => m.group === g.id).map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ));
        return g.label ? (
          <optgroup key={g.id} label={g.label}>
            {options}
          </optgroup>
        ) : (
          options
        );
      })}
    </select>
  );
}

function ParamControl({ param, effect, set }: { param: EffectParamDef; effect: Effect; set: Set }) {
  const group = `fx:${effect.id}:${param.key}`;
  switch (param.kind) {
    case "color":
      return null; // shown in the colour row
    case "gradient":
      return (
        <GradientControl
          value={paramValue(effect.params, param)}
          onChange={(v, part) => set({}, { [param.key]: v }, `${group}:${part}`)}
        />
      );
    case "angle":
      return (
        <AngleDial
          label={param.label}
          value={paramValue(effect.params, param)}
          onChange={(v) => set({}, { [param.key]: v }, group)}
        />
      );
    case "choice": {
      const value = paramValue(effect.params, param);
      return (
        <div className="text-row fx-choice">
          <span className="param-label">{param.label}</span>
          <div className="segmented" role="radiogroup">
            {param.options.map((o) => (
              <button
                key={o.value}
                role="radio"
                aria-checked={o.value === value}
                className={o.value === value ? "on" : ""}
                onClick={() => set({}, { [param.key]: o.value })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      );
    }
    case "number":
      return (
        <FxSlider
          label={param.label}
          value={paramValue(effect.params, param)}
          min={param.min}
          max={param.max}
          step={param.step}
          unit={param.unit}
          onChange={(v) => set({}, { [param.key]: v }, group)}
        />
      );
  }
}

function EffectControls({ def, effect, set }: { def: EffectDef; effect: Effect; set: Set }) {
  const color = def.params.find((p) => p.kind === "color");
  return (
    <div className="fx-controls">
      <div className="text-row">
        {color && color.kind === "color" && (
          <FxSwatch
            value={paramValue(effect.params, color)}
            onChange={(v) => set({}, { [color.key]: v }, `fx:${effect.id}:${color.key}`)}
          />
        )}
        <BlendSelect value={effect.blend} onChange={(blend) => set({ blend })} />
      </div>
      <FxSlider
        label="Opacity"
        value={Math.round(effect.opacity * 100)}
        min={0}
        max={100}
        unit="%"
        onChange={(v) => set({ opacity: v / 100 }, {}, `fx:${effect.id}:opacity`)}
      />
      {def.params.map((p) => (
        <ParamControl key={p.key} param={p} effect={effect} set={set} />
      ))}
    </div>
  );
}

export function EffectsPanel({ layer }: { layer: Layer }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggleOpen = (kind: string, on = !open.has(kind)) => {
    const next = new Set(open);
    if (on) next.add(kind);
    else next.delete(kind);
    setOpen(next);
  };
  return (
    <section className="effects-panel">
      <div className="sidebar-header">
        <h2>Effects</h2>
      </div>
      {effectDefs().map((def) => {
        const effect = layer.effects.find((e) => e.kind === def.kind);
        const on = !!effect?.enabled;
        const expanded = open.has(def.kind) && !!effect;
        const set: Set = (props, params = {}, group) => {
          if (!effect) return;
          docStore.update((d) => updateEffect(d, layer.id, effect.id, props, params), group ? { group } : undefined);
        };
        return (
          <div key={def.kind} className={`fx-row ${on ? "on" : ""}`}>
            <div className="fx-head">
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    docStore.update((d) => setEffectKindEnabled(d, layer.id, def.kind, enabled));
                    if (enabled && !effect) toggleOpen(def.kind, true);
                  }}
                />
                <span>{def.name}</span>
              </label>
              {effect && (
                <button
                  className={`icon-button fx-disclosure ${expanded ? "open" : ""}`}
                  title={expanded ? "Hide settings" : "Show settings"}
                  onClick={() => toggleOpen(def.kind)}
                >
                  <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden>
                    <path d="M3 2l4 3-4 3z" fill="currentColor" />
                  </svg>
                </button>
              )}
            </div>
            {expanded && effect && <EffectControls def={def} effect={effect} set={set} />}
          </div>
        );
      })}
    </section>
  );
}
