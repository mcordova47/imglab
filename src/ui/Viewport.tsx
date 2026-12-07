import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef, useState } from "react";
import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import { useDocument } from "../doc/store";
import { isImagePath, isProjectPath } from "../io/files";
import { runTestsIfRequested } from "../testing/run";
import { getTool } from "../tools/registry";
import { SelectionAnts } from "./SelectionAnts";

/** The canvas: GPU setup, resizing, trackpad zoom/pan, drag-and-drop, and the active tool. */
export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const doc = useDocument();
  const fatal = useObservable(editor.fatal);
  const tool = getTool(useObservable(editor.activeTool));
  const [dropHover, setDropHover] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const sizeCanvas = () => {
      canvas.width = Math.round(canvas.clientWidth * window.devicePixelRatio);
      canvas.height = Math.round(canvas.clientHeight * window.devicePixelRatio);
      editor.renderer.get()?.canvasResized();
    };
    sizeCanvas();
    const observer = new ResizeObserver(sizeCanvas);
    observer.observe(canvas);
    editor.attach(canvas).then((r) => r && runTestsIfRequested(r));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    // Trackpad: pinch (reported as ctrl+wheel) or ⌘+scroll zooms; two-finger scroll pans.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = canvas.getBoundingClientRect();
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
        editor.zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
      } else {
        editor.panBy(-e.deltaX, -e.deltaY);
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      setDropHover(p.type === "enter" || p.type === "over");
      if (p.type === "drop") {
        const project = p.paths.find(isProjectPath);
        // A project replaces the document (after asking about unsaved changes).
        if (project) editor.confirmDiscard().then((ok) => ok && editor.openProject(project));
        // Images onto an open document: add as layers. Otherwise open the first one.
        else editor.placePaths(p.paths.filter(isImagePath));
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  // True while a tool's drag is in progress: hover moves aren't routed meanwhile.
  const dragging = useRef(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!doc.canvas || e.button !== 0) return;
    const handlers = tool.onPointerDown?.(e.nativeEvent);
    if (!handlers) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    dragging.current = true;
    const move = (ev: PointerEvent) => handlers.move?.(ev);
    const up = (ev: PointerEvent) => {
      dragging.current = false;
      handlers.up?.(ev);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const Overlay = tool.Overlay;
  return (
    <div
      className="canvas-wrap"
      style={{ cursor: tool.cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => {
        if (doc.canvas && !dragging.current) tool.onPointerMove?.(e.nativeEvent);
      }}
      onPointerLeave={(e) => tool.onPointerLeave?.(e.nativeEvent)}
    >
      <canvas ref={canvasRef} />
      {doc.canvas && <SelectionAnts />}
      {doc.canvas && Overlay && (
        <div className="overlay">
          <Overlay />
        </div>
      )}
      {!doc.canvas && !fatal && (
        <div className="empty">Drop a photo here, press ⌘O to open one, or ⌘N for a blank canvas. Drop more photos to add them as layers.</div>
      )}
      {dropHover && <div className="drop-hover">{doc.canvas ? "Drop to add as a layer" : "Drop to open"}</div>}
      {fatal && <div className="empty error">{fatal}</div>}
    </div>
  );
}
