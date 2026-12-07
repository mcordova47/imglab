import { cutoutBusy, removeBackground } from "../app/cutout";
import { useObservable } from "../app/observable";
import type { Layer } from "../doc/layers";

/** "Remove background", under an image layer's Mask line, with a spinner while Vision works. */
export function RemoveBackgroundButton({ layer }: { layer: Layer }) {
  const busy = useObservable(cutoutBusy);
  if (layer.kind !== "image") return null;
  const running = busy === layer.id;
  return (
    <div className="remove-background-row">
      <button
        className="link remove-background"
        disabled={!!busy}
        title="Hide everything but the subject (paint on the mask afterwards to refine it)"
        onClick={() => removeBackground(layer.id)}
      >
        {running && <span className="spinner" aria-hidden="true" />}
        {running ? "Removing…" : "Remove background"}
      </button>
    </div>
  );
}
