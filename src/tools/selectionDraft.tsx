import { editor } from "../app/editor";
import { Observable, useObservable } from "../app/observable";
import type { Point } from "../doc/geometry";

/**
 * What the marquee and lasso tools share: the shape being dragged (in view
 * pixels, drawn as a dashed outline until the drag ends and it joins the
 * selection), and the mapping between pointer, view and canvas positions.
 */

export type SelectionDraft =
  | { kind: "rect" | "ellipse"; a: Point; b: Point }
  | { kind: "lasso"; points: readonly Point[] };

export const selectionDraft = new Observable<SelectionDraft | null>(null);

/**
 * A pointer's position in view pixels (CSS px from the canvas's top-left), and a
 * view → canvas mapping, from one pointer event: the view position is the
 * canvas position mapped back, so the two always agree.
 */
export function pointerMapping(e: { clientX: number; clientY: number }) {
  const v = editor.canvasToView(editor.clientToCanvas(e.clientX, e.clientY));
  const left = e.clientX - v.x;
  const top = e.clientY - v.y;
  return {
    view: (ev: { clientX: number; clientY: number }): Point => ({ x: ev.clientX - left, y: ev.clientY - top }),
    toCanvas: (p: Point): Point => editor.clientToCanvas(p.x + left, p.y + top),
  };
}

/** The dragged shape's outline, in the tool's overlay. */
export function DraftOutline() {
  const d = useObservable(selectionDraft);
  if (!d) return null;
  // White under black dashes, so it shows on any image.
  const shape = (className: string) => {
    if (d.kind === "lasso") return <polyline className={className} points={d.points.map((p) => `${p.x},${p.y}`).join(" ")} />;
    const x = Math.min(d.a.x, d.b.x);
    const y = Math.min(d.a.y, d.b.y);
    const w = Math.abs(d.b.x - d.a.x);
    const h = Math.abs(d.b.y - d.a.y);
    return d.kind === "rect" ? (
      <rect className={className} x={x} y={y} width={w} height={h} />
    ) : (
      <ellipse className={className} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />
    );
  };
  return (
    <svg className="selection-draft-svg">
      {shape("selection-draft-under")}
      {shape("selection-draft")}
    </svg>
  );
}
