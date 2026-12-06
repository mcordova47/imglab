import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import { useDocument } from "../doc/store";
import { ExportPopover } from "./ExportPopover";
import { useKeyboardShortcuts } from "./keyboard";
import { LayersPanel } from "./LayersPanel";
import { NewCanvasPopover } from "./NewCanvasPopover";
import { Adjustments } from "./Sidebar";
import { Toolbar } from "./Toolbar";
import { Viewport } from "./Viewport";

export function App() {
  useKeyboardShortcuts();
  const doc = useDocument();
  useObservable(editor.selection); // the adjustments follow the selection
  const status = useObservable(editor.status);
  const showOriginal = useObservable(editor.showOriginal);
  const multiple = editor.selectedLayers().length > 1;
  return (
    <div className="app">
      <Toolbar />
      <ExportPopover />
      <NewCanvasPopover />
      <main className="workspace">
        <Viewport />
        <aside className="sidebar">
          <LayersPanel disabled={!doc.canvas} />
          <Adjustments layer={multiple ? null : editor.focusedLayer()} disabled={!doc.canvas} />
        </aside>
      </main>
      <footer className="statusbar">
        {showOriginal && <span className="status-hint">Original</span>}
        {status}
      </footer>
    </div>
  );
}
