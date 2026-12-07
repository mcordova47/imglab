import { useEffect, useRef } from "react";
import { colorPick } from "../app/colors";
import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import { setParam, type OpInstance } from "../doc/document";
import { docStore } from "../doc/store";
import type { ColorParamDef } from "../ops/types";

/**
 * An op's colour param: a swatch (the system colour picker) and a pipette that
 * picks the colour from the canvas with the eyedropper, then goes back to the
 * tool that was active. Each pick, or each session in the colour panel, is one
 * undo step.
 */
export function ColorParam({ op, param }: { op: OpInstance; param: ColorParamDef }) {
  const value = (op.params[param.key] as string | undefined) ?? param.default;
  const pick = useObservable(colorPick);
  const picking = pick?.key === `${op.uid}:${param.key}`;
  const ref = useRef<HTMLInputElement>(null);
  const group = `color:${op.uid}:${param.key}`;
  useEffect(() => {
    // "change" fires when the panel commits; "input" (React's onChange) on every move.
    const el = ref.current!;
    el.addEventListener("change", docStore.endGroup);
    return () => el.removeEventListener("change", docStore.endGroup);
  }, []);
  const startPick = () => {
    if (picking) {
      colorPick.set(null);
      return;
    }
    const returnTo = editor.activeTool.get();
    colorPick.set({
      key: `${op.uid}:${param.key}`,
      returnTo: returnTo === "eyedropper" ? "hand" : returnTo,
      apply: (hex) => docStore.update((d) => setParam(d, op.uid, param.key, hex)),
    });
    editor.activeTool.set("eyedropper");
  };
  return (
    <div
      className="param param-color"
      onDoubleClick={() => docStore.update((d) => setParam(d, op.uid, param.key, param.default))}
      title="Double-click to reset"
    >
      <span className="param-label">{param.label}</span>
      <span className="param-color-controls">
        <span className="param-value">{value}</span>
        <input
          ref={ref}
          className="text-swatch"
          type="color"
          aria-label={param.label}
          value={value}
          onClick={docStore.endGroup}
          onChange={(e) => docStore.update((d) => setParam(d, op.uid, param.key, e.target.value), { group })}
          onBlur={docStore.endGroup}
        />
        <button
          className={`icon-button pipette ${picking ? "active" : ""}`}
          title={picking ? "Click the canvas to pick (click here to cancel)" : "Pick from the canvas"}
          aria-label="Pick from the canvas"
          aria-pressed={picking}
          onClick={startPick}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M10.5 2.5l3 3-1.5 1.5-.8-.8-5.7 5.7-2.6.6.6-2.6 5.7-5.7-.8-.8z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </span>
    </div>
  );
}
