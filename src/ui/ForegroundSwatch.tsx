import { foregroundColor } from "../app/colors";
import { useObservable } from "../app/observable";

/**
 * The foreground colour (what new text, shapes and brushes use). Clicking it opens
 * the system colour picker (the macOS colour panel); the eyedropper (I) sets it too.
 */
export function ForegroundSwatch() {
  const color = useObservable(foregroundColor);
  return (
    <label className="fg-swatch" title={`Foreground colour ${color}`} style={{ background: color }}>
      <input type="color" value={color} onChange={(e) => foregroundColor.set(e.target.value)} />
    </label>
  );
}
