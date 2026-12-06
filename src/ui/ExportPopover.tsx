import { useEffect, useState } from "react";
import { editor } from "../app/editor";
import {
  exportSize,
  heightForWidth,
  loadExportChoice,
  MAX_EXPORT_SIDE,
  widthForHeight,
  type ExportSizeChoice,
} from "../app/exportSize";
import { useObservable } from "../app/observable";

/** Asks for the output size before the save dialog. Remembers the last choice. */
export function ExportPopover() {
  const open = useObservable(editor.exportPrompt);
  if (!open) return null;
  const output = editor.renderer.get()?.outputSize;
  return output ? <ExportSizeForm output={output} /> : null;
}

function ExportSizeForm({ output }: { output: { width: number; height: number } }) {
  const remembered = loadExportChoice();
  const original = Math.max(output.width, output.height);
  const [mode, setMode] = useState<ExportSizeChoice["mode"]>(remembered.mode);
  const [longEdge, setLongEdge] = useState(remembered.mode === "longEdge" ? remembered.longEdge : original);
  const [width, setWidth] = useState(remembered.mode === "exact" ? remembered.width : output.width);

  const choice: ExportSizeChoice =
    mode === "longEdge" ? { mode, longEdge } : mode === "exact" ? { mode, width } : { mode: "original" };
  const result = exportSize(choice, output);
  const save = () => editor.exportWithSize(choice);
  const cancel = () => editor.exportPrompt.set(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
      else if (e.key === "Enter") save();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const num = (value: number, set: (n: number) => void, onFocus: () => void) => (
    <input
      type="number"
      min={1}
      max={MAX_EXPORT_SIDE}
      value={value}
      onFocus={onFocus}
      onChange={(e) => set(Number(e.target.value))}
    />
  );

  return (
    <div className="export-popover" role="dialog" aria-label="Export size">
      <label className="export-row">
        <input type="radio" checked={mode === "original"} onChange={() => setMode("original")} />
        <span>Original</span>
        <span className="meta">
          {output.width}×{output.height}
        </span>
      </label>
      <label className="export-row">
        <input type="radio" checked={mode === "longEdge"} onChange={() => setMode("longEdge")} />
        <span>Long edge</span>
        {num(longEdge, setLongEdge, () => setMode("longEdge"))}
        <span className="meta">px</span>
      </label>
      <label className="export-row">
        <input type="radio" checked={mode === "exact"} onChange={() => setMode("exact")} />
        <span>Size</span>
        {num(width, setWidth, () => setMode("exact"))}
        <span className="meta">×</span>
        {num(heightForWidth(width, output), (h) => setWidth(widthForHeight(h, output)), () => setMode("exact"))}
      </label>
      <div className="export-actions">
        <span className="meta">
          {result.width}×{result.height}
        </span>
        <span className="spacer" />
        <button onClick={cancel}>Cancel</button>
        <button className="primary" onClick={save}>
          Save…
        </button>
      </div>
    </div>
  );
}
