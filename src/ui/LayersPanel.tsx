import { useRef, useState } from "react";
import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import {
  findParent,
  layerLabel,
  moveLayer,
  ROOT_ID,
  setLayerProps,
  type GroupLayer,
  type Layer,
  type LayerMask,
} from "../doc/document";
import { addMask, deleteMask, setMaskEnabled } from "../doc/paint";
import { RemoveBackgroundButton } from "./RemoveBackgroundButton";
import { addPaintLayer } from "../commands/paint.command";
import { maskFromSelection } from "../commands/select.command";
import { paintTarget } from "../app/paintTarget";
import { maskView } from "../app/maskView";
import { pixelSelection } from "../app/selection";
import { docStore, useDocument } from "../doc/store";
import { BLEND_GROUPS, BLEND_MODES } from "../render/blendModes";

/** A row of the panel: the tree flattened top-first, with nesting depth. */
interface Row {
  layer: Layer;
  depth: number;
}

function rowsOf(root: GroupLayer, collapsed: ReadonlySet<string>): Row[] {
  const rows: Row[] = [{ layer: root, depth: 0 }];
  const visit = (g: GroupLayer, depth: number) => {
    for (const child of [...g.children].reverse()) {
      rows.push({ layer: child, depth });
      if (child.kind === "group" && !collapsed.has(child.id)) visit(child, depth + 1);
    }
  };
  visit(root, 1);
  return rows;
}

/** Where a dragged layer would land: into `parentId` at `index` (bottom = 0). */
interface DropTarget {
  parentId: string;
  index: number;
  /** For the indicator: the row and which part of it. */
  rowId: string;
  where: "above" | "below" | "into";
}

function dropTargetFor(root: GroupLayer, row: Layer, fraction: number): DropTarget | null {
  if (row.id === ROOT_ID) return { parentId: ROOT_ID, index: root.children.length, rowId: row.id, where: "into" };
  const place = findParent(root, row.id);
  if (!place) return null;
  if (row.kind === "group" && fraction > 0.3 && fraction < 0.7) {
    return { parentId: row.id, index: row.children.length, rowId: row.id, where: "into" };
  }
  // The panel is top-first, so "above" a row means one index higher in its group.
  return fraction < 0.5
    ? { parentId: place.parent.id, index: place.index + 1, rowId: row.id, where: "above" }
    : { parentId: place.parent.id, index: place.index, rowId: row.id, where: "below" };
}

/** Pixels the pointer must move before a press on a row becomes a drag. */
const DRAG_THRESHOLD = 4;

export function LayersPanel({ disabled }: { disabled: boolean }) {
  const doc = useDocument();
  const selection = useObservable(editor.selection);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const rowEls = useRef(new Map<string, HTMLElement>());
  const anchor = useRef<string | null>(null);

  const rows = rowsOf(doc.root, collapsed);
  const selected = new Set(selection.filter((id) => rows.some((r) => r.layer.id === id)));
  if (!selected.size) selected.add(ROOT_ID);

  const select = (e: React.MouseEvent | React.PointerEvent, id: string) => {
    if (e.metaKey) {
      const next = new Set(selected);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      next.delete(ROOT_ID);
      editor.select([...next]);
    } else if (e.shiftKey && anchor.current) {
      const ids = rows.map((r) => r.layer.id);
      const [a, b] = [ids.indexOf(anchor.current), ids.indexOf(id)].sort((x, y) => x - y);
      if (a >= 0) editor.select(ids.slice(a, b + 1).filter((x) => x !== ROOT_ID));
    } else {
      editor.select([id]);
      anchor.current = id;
    }
  };

  const toggleCollapsed = (id: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Press on a row: select it, and drag it to move it (not the whole image). */
  const onRowPointerDown = (e: React.PointerEvent, layer: Layer) => {
    if (e.button !== 0 || renaming) return;
    paintTarget.set(null); // the row means the layer itself, not its mask
    select(e, layer.id);
    if (layer.id === ROOT_ID || e.metaKey || e.shiftKey) return;
    const start = { x: e.clientX, y: e.clientY };
    let active = false;
    let target: DropTarget | null = null;
    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD) return;
      active = true;
      setDragging(layer.id);
      target = null;
      for (const r of rows) {
        const el = rowEls.current.get(r.layer.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (ev.clientY >= rect.top && ev.clientY < rect.bottom) {
          target = dropTargetFor(doc.root, r.layer, (ev.clientY - rect.top) / rect.height);
          break;
        }
      }
      setDrop(target);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrop(null);
      setDragging(null);
      if (active && target) {
        const t = target;
        docStore.update((d) => moveLayer(d, layer.id, t.parentId, t.index));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const focused = editor.focusedLayer();

  return (
    <section className={`layers ${disabled ? "disabled" : ""}`}>
      <div className="sidebar-header">
        <h2>Layers</h2>
        <button className="link" title="New paint layer (⌘⇧N)" onClick={addPaintLayer}>
          + Paint layer
        </button>
      </div>
      <div className="layer-list" role="tree">
        {rows.map(({ layer, depth }) => {
          const isRoot = layer.id === ROOT_ID;
          const indicator = drop?.rowId === layer.id ? `drop-${drop.where}` : "";
          return (
            <div
              key={layer.id}
              ref={(el) => {
                if (el) rowEls.current.set(layer.id, el);
                else rowEls.current.delete(layer.id);
              }}
              role="treeitem"
              aria-selected={selected.has(layer.id)}
              className={[
                "layer-row",
                selected.has(layer.id) ? "selected" : "",
                isRoot ? "root" : "",
                !layer.visible ? "hidden" : "",
                dragging === layer.id ? "dragging" : "",
                indicator,
              ].join(" ")}
              style={{ paddingLeft: 6 + depth * 14 }}
              onPointerDown={(e) => onRowPointerDown(e, layer)}
              onDoubleClick={() => !isRoot && setRenaming(layer.id)}
            >
              {/* Left: expand/collapse for groups, or an empty slot so names line up. */}
              {layer.kind === "group" && !isRoot ? (
                <button
                  className="icon-button layer-twisty"
                  title={collapsed.has(layer.id) ? "Expand" : "Collapse"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => toggleCollapsed(layer.id)}
                >
                  <Chevron open={!collapsed.has(layer.id)} />
                </button>
              ) : (
                <span
                  className={`layer-twisty ${layer.kind === "text" ? "layer-kind-text" : layer.kind === "paint" ? "layer-kind-paint" : ""}`}
                  title={layer.kind === "paint" ? "Paint layer" : undefined}
                >
                  {layer.kind === "text" ? "T" : layer.kind === "paint" ? <Brush /> : null}
                </span>
              )}
              {renaming === layer.id ? (
                <input
                  className="layer-rename"
                  autoFocus
                  defaultValue={layerLabel(layer)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name && name !== layerLabel(layer)) docStore.update((d) => setLayerProps(d, layer.id, { name }));
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenaming(null);
                    e.stopPropagation();
                  }}
                />
              ) : (
                <span className="layer-name">{layerLabel(layer)}</span>
              )}
              {!isRoot && layer.opacity < 1 && <span className="meta">{Math.round(layer.opacity * 100)}%</span>}
              {!isRoot && layer.blend !== "normal" && (
                <span className="meta">{BLEND_MODES.find((m) => m.id === layer.blend)?.name}</span>
              )}
              {layer.mask && <MaskBadge layerId={layer.id} mask={layer.mask} />}
              {/* Right: show/hide. */}
              {!isRoot && (
                <button
                  className={`icon-button layer-eye ${layer.visible ? "" : "off"}`}
                  title={layer.visible ? "Hide" : "Show"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => docStore.update((d) => setLayerProps(d, layer.id, { visible: !layer.visible }))}
                >
                  <Eye open={layer.visible} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {focused.id !== ROOT_ID && selected.size === 1 && <LayerProps layer={focused} />}
    </section>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path
        d={open ? "M4 6l4 4 4-4" : "M6 4l4 4-4 4"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Brush() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path d="M13.5 2.5l-6 6.5 1.5 1.5 6-6.5z" fill="currentColor" />
      <path d="M6.5 10c-1.6 0-2.6 1-2.6 2.3 0 .8-.6 1.4-1.4 1.7 2.8.6 5.2-.3 5.5-2.5z" fill="currentColor" />
    </svg>
  );
}

/**
 * A layer's mask, at a glance: white where everything starts shown, black where
 * it starts hidden, struck through while switched off. Clicking it selects the
 * layer with its mask as where brushes and selection fills go (highlighted);
 * clicking the row goes back to the layer. ⌥-click shows the mask itself on the
 * canvas, until it's clicked again.
 */
function MaskBadge({ layerId, mask }: { layerId: string; mask: LayerMask }) {
  const target = useObservable(paintTarget);
  const viewing = useObservable(maskView) === layerId;
  // Highlighted whenever brushes and fills go to this mask (planPaint in src/tools/brushCore.ts).
  const targeted = !!target?.mask && target.layerId === layerId;
  const shows = (mask.base === "reveal") !== !!mask.inverted;
  const state = mask.enabled ? "on" : "off";
  const onClick = (e: React.MouseEvent) => {
    if (e.altKey && !viewing) {
      maskView.set(layerId);
      editor.status.set("Showing the mask (white shows, black hides). Click its badge again to go back.");
      return;
    }
    if (viewing) editor.status.set("");
    maskView.set(null);
    editor.select([layerId]);
    paintTarget.set({ layerId, mask: true });
  };
  return (
    <button
      className={`layer-mask ${shows ? "reveal" : "hide"} ${state} ${targeted ? "targeted" : ""} ${viewing ? "viewing" : ""}`}
      title={`Mask${mask.enabled ? "" : " (off)"}: click to paint on it, ⌥-click to see it`}
      aria-label={`Mask ${state}`}
      aria-pressed={targeted}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
    />
  );
}

function Eye({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path
        d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      {open ? (
        <circle cx="8" cy="8" r="2" fill="currentColor" />
      ) : (
        <path d="M2.5 13.5l11-11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      )}
    </svg>
  );
}

/** Opacity and blend mode of the selected layer. */
function LayerProps({ layer }: { layer: Layer }) {
  const selecting = useObservable(pixelSelection).length > 0;
  const group = `opacity:${layer.id}`;
  const setOpacity = (v: number) =>
    docStore.update((d) => setLayerProps(d, layer.id, { opacity: v / 100 }), { group });
  return (
    <div className="layer-props">
      <label className="param">
        <span className="param-label">Opacity</span>
        <span className="param-value">{Math.round(layer.opacity * 100)}%</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(layer.opacity * 100)}
          onChange={(e) => setOpacity(Number(e.target.value))}
          onPointerDown={() => {
            docStore.endGroup();
            window.addEventListener("pointerup", docStore.endGroup, { once: true });
          }}
          onBlur={docStore.endGroup}
        />
      </label>
      <label className="blend">
        <span className="param-label">Blend</span>
        <select
          value={layer.blend}
          onChange={(e) => docStore.update((d) => setLayerProps(d, layer.id, { blend: e.target.value }))}
        >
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
      </label>
      <div className="layer-mask-props">
        <span className="param-label">Mask</span>
        {selecting && (
          <button
            className="link"
            title={layer.mask ? "Reveal the selected area in the mask" : "Mask from selection: show only the selected area"}
            onClick={maskFromSelection}
          >
            {layer.mask ? "+ Selection" : "From selection"}
          </button>
        )}
        {layer.mask ? (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={layer.mask.enabled}
                onChange={(e) => docStore.update((d) => setMaskEnabled(d, layer.id, e.target.checked))}
              />
              On
            </label>
            <button className="link" onClick={() => docStore.update((d) => deleteMask(d, layer.id))}>
              Delete mask
            </button>
          </>
        ) : (
          <button className="link" onClick={() => docStore.update((d) => addMask(d, layer.id))}>
            Add mask
          </button>
        )}
      </div>
      <RemoveBackgroundButton layer={layer} />
    </div>
  );
}
