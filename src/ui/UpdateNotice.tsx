import { useObservable } from "../app/observable";
import { installUpdate, updateState, type UpdateState } from "../app/updates";

function label(s: UpdateState): string {
  switch (s.kind) {
    case "available":
      return "Update available, restart to install";
    case "downloading":
      return s.percent === null ? "Downloading update…" : `Downloading update… ${s.percent}%`;
    case "installed":
      return "Update installed, restart to finish";
    case "failed":
      return "Update failed, click to try again";
  }
}

/** The toolbar's offer of a newer version (see src/app/updates.ts). Hidden when there's none. */
export function UpdateNotice() {
  const state = useObservable(updateState);
  if (!state) return null;
  return (
    <button
      className="update-notice"
      onClick={() => void installUpdate()}
      disabled={state.kind === "downloading"}
      title={state.kind === "failed" ? state.message : `imglab ${state.version}`}
    >
      {label(state)}
    </button>
  );
}
