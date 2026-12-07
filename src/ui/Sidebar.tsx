import { layerLabel, resetOps, setParam, type Layer, type OpInstance } from "../doc/document";
import { docStore } from "../doc/store";
import { getOp } from "../ops/registry";
import type { CurvesValue } from "../ops/spline";
import type { CurveParamDef, NumberParamDef, ParamDef } from "../ops/types";
import { AdjustmentSection } from "./AdjustmentSection";
import { ColorParam } from "./ColorParam";
import { CurveEditor } from "./CurveEditor";
import { hasHistogram, OpHistogram } from "./OpHistogram";

function ParamSlider({ op, param, hideLabel }: { op: OpInstance; param: NumberParamDef; hideLabel?: boolean }) {
  const value = (op.params[param.key] as number | undefined) ?? param.default;
  const set = (v: number) => docStore.update((d) => setParam(d, op.uid, param.key, v));
  // A drag, or a run of arrow-key nudges, on one slider is one undo step. The step
  // ends when the pointer is released or the slider loses focus.
  const group = `param:${op.uid}:${param.key}`;
  const drag = (v: number) => docStore.update((d) => setParam(d, op.uid, param.key, v), { group });
  const startDrag = () => {
    docStore.endGroup();
    window.addEventListener("pointerup", docStore.endGroup, { once: true });
  };
  return (
    <label className="param" onDoubleClick={() => set(param.default)} title="Double-click to reset">
      <span className="param-label">{hideLabel ? "" : param.label}</span>
      <span className="param-value">{value}</span>
      <input
        type="range"
        min={param.min}
        max={param.max}
        step={param.step ?? 1}
        value={value}
        onChange={(e) => drag(Number(e.target.value))}
        onPointerDown={startDrag}
        onBlur={docStore.endGroup}
      />
    </label>
  );
}

function CurveParam({ op, param }: { op: OpInstance; param: CurveParamDef }) {
  const value = (op.params[param.key] as CurvesValue | undefined) ?? param.default;
  // The only place curve edits reach the document: one update per pointermove, grouped
  // so a whole press (adding a point and dragging it) is one undo step.
  const group = `curve:${op.uid}:${param.key}`;
  const set = (v: CurvesValue) => docStore.update((d) => setParam(d, op.uid, param.key, v), { group });
  const startGesture = () => {
    docStore.endGroup();
    window.addEventListener("pointerup", docStore.endGroup, { once: true });
  };
  return (
    <div onPointerDownCapture={startGesture}>
      <CurveEditor label={param.label} value={value} onChange={set} />
    </div>
  );
}

/** Picks the control for a param by its kind. A lone slider named like its section needs no label. */
function ParamControl({ op, param }: { op: OpInstance; param: ParamDef }) {
  if (param.kind === "color") return <ColorParam op={op} param={param} />;
  if (param.kind === "curve") return <CurveParam op={op} param={param} />;
  const def = getOp(op.opId);
  return <ParamSlider op={op} param={param} hideLabel={def.params.length === 1 && param.label === def.name} />;
}

/** The adjustments of one layer, group, or the whole image. */
export function Adjustments({ layer, disabled }: { layer: Layer | null; disabled: boolean }) {
  return (
    <section className={`adjustments ${disabled || !layer ? "disabled" : ""}`}>
      <div className="sidebar-header">
        <h2>
          Adjustments{layer && <span className="for-layer"> · {layerLabel(layer)}</span>}
        </h2>
        {layer && (
          <button className="link" onClick={() => docStore.update((d) => resetOps(d, layer.id))}>
            Reset all
          </button>
        )}
      </div>
      {layer?.ops.map((op) => (
        <AdjustmentSection key={op.uid} layerId={layer.id} op={op}>
          {hasHistogram(op.opId) && <OpHistogram layer={layer} op={op} />}
          {getOp(op.opId).params.map((p) => (
            <ParamControl key={p.key} op={op} param={p} />
          ))}
        </AdjustmentSection>
      ))}
    </section>
  );
}
