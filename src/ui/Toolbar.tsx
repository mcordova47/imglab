import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import { projectName, projectPath, useDirty } from "../app/project";
import { commands, isEnabled, runCommand } from "../commands/registry";
import { outputSize } from "../doc/geometry";
import { useDocument } from "../doc/store";
import { tools } from "../tools/registry";
import { ForegroundSwatch } from "./ForegroundSwatch";
import { SnapToggle } from "./SnapToggle";
import { UpdateNotice } from "./UpdateNotice";

/** A toolbar button for a registered command. Re-renders with the document, so `enabled` stays current. */
function CommandButton({ id }: { id: string }) {
  const c = commands.get(id);
  if (!c) return null;
  return (
    <button onClick={() => runCommand(id)} disabled={!isEnabled(id)} title={c.shortcut?.replace("Mod+", "⌘")}>
      {c.label}
    </button>
  );
}

export function Toolbar() {
  const doc = useDocument();
  useObservable(editor.renderer); // re-render once the GPU is ready
  const view = useObservable(editor.view);
  const activeTool = useObservable(editor.activeTool);
  const canvas = doc.canvas;
  const path = useObservable(projectPath);
  const dirty = useDirty();
  // The output size, live while the crop tool edits its draft.
  const geometry = useObservable(editor.geometryPreview) ?? doc.geometry;
  const size = canvas && outputSize(geometry, canvas.width, canvas.height);

  return (
    <header className="toolbar">
      <CommandButton id="file.new" />
      <CommandButton id="file.open" />
      <CommandButton id="file.save" />
      <CommandButton id="file.place" />
      <CommandButton id="file.export" />
      {/* Only show tool buttons once there's a choice to make. */}
      {tools.length > 1 && (
        <div className="tools">
          {tools.map((t) => (
            <button
              key={t.id}
              className={t.id === activeTool ? "active" : ""}
              onClick={() => editor.activeTool.set(t.id)}
              title={t.shortcut?.toUpperCase()}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <SnapToggle />
      <ForegroundSwatch />
      <span className="spacer" />
      {canvas && (
        <>
          <span className="meta">
            {projectName(doc, path)}
            {dirty && <span title="Unsaved changes"> •</span>} · {size!.width}×{size!.height}
          </span>
          <CommandButton id="view.fit" />
          <CommandButton id="view.actual" />
          <span className="meta zoom">{Math.round(view.zoom * window.devicePixelRatio * 100)}%</span>
        </>
      )}
      <UpdateNotice />
    </header>
  );
}
