import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import { useDocument } from "../doc/store";
import { useKeyboardShortcuts } from "./keyboard";
import { ExportPopover } from "./ExportPopover";
import { Sidebar } from "./Sidebar";
import { Toolbar } from "./Toolbar";
import { Viewport } from "./Viewport";

export function App() {
  useKeyboardShortcuts();
  const doc = useDocument();
  const status = useObservable(editor.status);
  return (
    <div className="app">
      <Toolbar />
      <ExportPopover />
      <main className="workspace">
        <Viewport />
        <Sidebar ops={doc.ops} disabled={!doc.image} />
      </main>
      <footer className="statusbar">{status}</footer>
    </div>
  );
}
