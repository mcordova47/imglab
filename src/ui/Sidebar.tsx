import { resetOps, setParam, type OpInstance } from "../doc/document";
import { docStore } from "../doc/store";
import { getOp } from "../ops/registry";
import type { ParamDef } from "../ops/types";

function ParamSlider({ op, param }: { op: OpInstance; param: ParamDef }) {
  const value = op.params[param.key] ?? param.default;
  const set = (v: number) => docStore.update((d) => setParam(d, op.uid, param.key, v));
  return (
    <label className="param" onDoubleClick={() => set(param.default)} title="Double-click to reset">
      <span className="param-label">{param.label}</span>
      <span className="param-value">{value}</span>
      <input
        type="range"
        min={param.min}
        max={param.max}
        step={param.step ?? 1}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
      />
    </label>
  );
}

export function Sidebar({ ops, disabled }: { ops: readonly OpInstance[]; disabled: boolean }) {
  return (
    <aside className={`sidebar ${disabled ? "disabled" : ""}`}>
      <div className="sidebar-header">
        <h2>Adjustments</h2>
        <button className="link" onClick={() => docStore.update(resetOps)}>
          Reset all
        </button>
      </div>
      {ops.map((op) => (
        <section key={op.uid} className="op">
          {getOp(op.opId).params.map((p) => (
            <ParamSlider key={p.key} op={op} param={p} />
          ))}
        </section>
      ))}
    </aside>
  );
}
