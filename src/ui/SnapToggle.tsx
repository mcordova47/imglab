import { useObservable } from "../app/observable";
import { snappingOn } from "../app/snapping";
import { runCommand } from "../commands/registry";

/** The toolbar's magnet: snapping on (accent) or off (dim, struck through). ⌘; does the same. */
export function SnapToggle() {
  const on = useObservable(snappingOn);
  return (
    <button
      className={`icon-button snap-toggle ${on ? "on" : ""}`}
      onClick={() => runCommand("view.toggle-snapping")}
      title={`Snapping ${on ? "on" : "off"} (⌘;). Hold ⌘ while dragging to skip it once.`}
      aria-pressed={on}
    >
      <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden>
        {/* A horseshoe magnet, tilted, with its poles marked off. */}
        <g transform="rotate(-45 8 8)">
          <path d="M3.6 8.2V6.6a4.4 4.4 0 0 1 8.8 0v1.6" fill="none" stroke="currentColor" strokeWidth="2.8" />
          <path d="M2.2 9.4h2.8v3.2H2.2zM11 9.4h2.8v3.2H11z" fill="currentColor" />
        </g>
        {!on && <path d="M2.5 13.5l11-11" stroke="var(--panel)" strokeWidth="3.2" strokeLinecap="round" />}
        {!on && <path d="M2.5 13.5l11-11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
      </svg>
    </button>
  );
}
