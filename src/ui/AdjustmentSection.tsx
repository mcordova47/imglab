import { useRef, type ReactNode } from "react";
import { isModified, isSectionOpen, sectionChoices, setSectionOpen } from "../app/adjustmentSections";
import { useObservable } from "../app/observable";
import { setParam, type OpInstance } from "../doc/document";
import { docStore } from "../doc/store";
import { getOp } from "../ops/registry";

/**
 * One adjustment in the Adjustments panel: a header row (disclosure chevron, name,
 * a dot while it's changed, and a reset button on hover) over its controls, which
 * show only while it's open. See src/app/adjustmentSections.ts for when it's open.
 */
export function AdjustmentSection({ op, layerId, children }: { op: OpInstance; layerId: string; children: ReactNode }) {
  const def = getOp(op.opId);
  const choices = useObservable(sectionChoices);
  const modified = isModified(op);
  // Mounted per op (and so per layer): once changed, it stays open while the layer
  // is in the panel, even if its sliders go back to their defaults.
  const wasModified = useRef(false);
  const open = isSectionOpen(choices, op.opId, modified, wasModified.current);
  if (modified) wasModified.current = true;

  const toggle = () => setSectionOpen(op.opId, !open);
  // Every param back to its default, as one undo step.
  const reset = () =>
    docStore.update((d) => def.params.reduce((doc, p) => setParam(doc, op.uid, p.key, p.default), d));

  return (
    <section className={`op ${open ? "open" : "closed"}`} data-op={op.opId} data-layer={layerId}>
      <div className="op-header" onClick={toggle}>
        <button className="icon-button op-twisty" title={open ? "Collapse" : "Expand"} aria-expanded={open}>
          <Chevron open={open} />
        </button>
        <h3 className="op-name">{def.name}</h3>
        {modified && <span className="op-changed" title="Changed" />}
        {modified && (
          <button
            className="icon-button op-reset"
            title={`Reset ${def.name}`}
            onClick={(e) => {
              e.stopPropagation();
              reset();
            }}
          >
            <ResetIcon />
          </button>
        )}
      </div>
      {open && <div className="op-body">{children}</div>}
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

function ResetIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path
        d="M3.5 8a4.5 4.5 0 1 0 1.4-3.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path d="M3 2.5v3h3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
