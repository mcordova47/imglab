import { useEffect, useState } from "react";
import { editor } from "../app/editor";
import { MAX_EXPORT_SIDE } from "../app/exportSize";
import { useObservable } from "../app/observable";

const PRESETS = [
  { id: "cover", label: "Album cover", width: 3000, height: 3000 },
  { id: "square", label: "Square", width: 1080, height: 1080 },
] as const;

/** Asks for a canvas size, then starts a blank document. */
export function NewCanvasPopover() {
  const open = useObservable(editor.newCanvasPrompt);
  return open ? <NewCanvasForm /> : null;
}

function NewCanvasForm() {
  const [mode, setMode] = useState<string>("cover");
  const [width, setWidth] = useState(3000);
  const [height, setHeight] = useState(3000);
  const preset = PRESETS.find((p) => p.id === mode);
  const size = preset ?? { width, height };
  const valid = size.width >= 1 && size.height >= 1 && size.width <= MAX_EXPORT_SIDE && size.height <= MAX_EXPORT_SIDE;
  const create = () => valid && editor.newCanvas(Math.round(size.width), Math.round(size.height));
  const cancel = () => editor.newCanvasPrompt.set(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
      else if (e.key === "Enter") create();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const num = (value: number, set: (n: number) => void) => (
    <input
      type="number"
      min={1}
      max={MAX_EXPORT_SIDE}
      value={value}
      onFocus={() => setMode("custom")}
      onChange={(e) => set(Number(e.target.value))}
    />
  );

  return (
    <div className="export-popover" role="dialog" aria-label="New canvas">
      {PRESETS.map((p) => (
        <label key={p.id} className="export-row">
          <input type="radio" checked={mode === p.id} onChange={() => setMode(p.id)} />
          <span>{p.label}</span>
          <span className="meta">
            {p.width}×{p.height}
          </span>
        </label>
      ))}
      <label className="export-row">
        <input type="radio" checked={mode === "custom"} onChange={() => setMode("custom")} />
        <span>Custom</span>
        {num(width, setWidth)}
        <span className="meta">×</span>
        {num(height, setHeight)}
      </label>
      <div className="export-actions">
        <span className="meta">Transparent</span>
        <span className="spacer" />
        <button onClick={cancel}>Cancel</button>
        <button className="primary" onClick={create} disabled={!valid}>
          Create
        </button>
      </div>
    </div>
  );
}
