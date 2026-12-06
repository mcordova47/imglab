import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useCallback, useEffect, useRef, useState } from "react";
import { withImage } from "../doc/document";
import { docStore, useDocument } from "../doc/store";
import {
  decodeImage,
  fileName,
  isImagePath,
  log,
  pickExportPath,
  pickImagePath,
  writeImage,
} from "../io/files";
import { Renderer, type View } from "../render/Renderer";
import { runSelfTestIfRequested } from "../selftest";
import { Sidebar } from "./Sidebar";
import { actualSizeView, fitView, panBy, zoomAt, type Size } from "./viewport";

export function App() {
  const doc = useDocument();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [renderer, setRenderer] = useState<Renderer | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [dropHover, setDropHover] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);
  const viewRef = useRef<View>({ zoom: 1, cx: 0, cy: 0 });

  // ── GPU setup ───────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    Renderer.create(canvasRef.current!)
      .then((r) => {
        if (cancelled) return;
        r.device.lost.then((info) => setFatal(`The GPU device was lost: ${info.message}`));
        r.device.addEventListener("uncapturederror", (e) =>
          log(`GPU error: ${(e as GPUUncapturedErrorEvent).error.message}`),
        );
        setRenderer(r);
        runSelfTestIfRequested(r);
      })
      .catch((e) => setFatal(String(e?.message ?? e)));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    renderer?.setOps(doc.ops);
  }, [renderer, doc.ops]);

  // ── View (zoom / pan) ──────────────────────────────────────────────────
  const canvasSize = (): Size => {
    const c = canvasRef.current!;
    return { width: c.clientWidth, height: c.clientHeight };
  };

  const setView = useCallback(
    (view: View) => {
      viewRef.current = view;
      renderer?.setView(view);
      setZoomPercent(Math.round(view.zoom * window.devicePixelRatio * 100));
    },
    [renderer],
  );

  const fit = useCallback(() => {
    const size = renderer?.imageSize;
    if (size) setView(fitView(size, canvasSize()));
  }, [renderer, setView]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const observer = new ResizeObserver(() => {
      canvas.width = Math.round(canvas.clientWidth * window.devicePixelRatio);
      canvas.height = Math.round(canvas.clientHeight * window.devicePixelRatio);
      renderer?.canvasResized();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [renderer]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    // Trackpad: pinch (reported as ctrl+wheel) or ⌘+scroll zooms; two-finger scroll pans.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
        setView(zoomAt(viewRef.current, factor, e.clientX - rect.left, e.clientY - rect.top, canvasSize()));
      } else {
        setView(panBy(viewRef.current, -e.deltaX, -e.deltaY));
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [setView]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    canvas.setPointerCapture(e.pointerId);
    let last = { x: e.clientX, y: e.clientY };
    const move = (ev: PointerEvent) => {
      setView(panBy(viewRef.current, ev.clientX - last.x, ev.clientY - last.y));
      last = { x: ev.clientX, y: ev.clientY };
    };
    const up = () => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
  };

  // ── Open / export ──────────────────────────────────────────────────────
  const openPath = useCallback(
    async (path: string) => {
      if (!renderer) return;
      setStatus(`Opening ${fileName(path)}…`);
      try {
        const bitmap = await decodeImage(path);
        renderer.setImage(bitmap);
        docStore.update((d) =>
          withImage(d, { id: path, name: fileName(path), width: bitmap.width, height: bitmap.height }),
        );
        bitmap.close();
        setView(fitView({ width: bitmap.width, height: bitmap.height }, canvasSize()));
        setStatus("");
      } catch (e) {
        setStatus(`Couldn't open ${fileName(path)}: ${e}`);
      }
    },
    [renderer, setView],
  );

  const openDialog = useCallback(async () => {
    const path = await pickImagePath();
    if (path) openPath(path);
  }, [openPath]);

  const exportImage = useCallback(async () => {
    const image = docStore.get().image;
    if (!renderer || !image) return;
    const path = await pickExportPath(image.name);
    if (!path) return;
    setStatus("Exporting…");
    try {
      await writeImage(path, await renderer.exportRGBA());
      setStatus(`Exported ${fileName(path)}`);
    } catch (e) {
      setStatus(`Export failed: ${e}`);
    }
  }, [renderer]);

  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDropHover(true);
      else setDropHover(false);
      if (p.type === "drop") {
        const path = p.paths.find(isImagePath);
        if (path) openPath(path);
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, [openPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) return;
      const actions: Record<string, () => void> = {
        o: openDialog,
        e: exportImage,
        "0": fit,
        "1": () => setView(actualSizeView(viewRef.current)),
      };
      const action = actions[e.key.toLowerCase()];
      if (action) {
        e.preventDefault();
        action();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openDialog, exportImage, fit, setView]);

  // ── Layout ─────────────────────────────────────────────────────────────
  const image = doc.image;
  return (
    <div className="app">
      <header className="toolbar">
        <button onClick={openDialog} disabled={!renderer} title="⌘O">
          Open
        </button>
        <button onClick={exportImage} disabled={!image} title="⌘E">
          Export
        </button>
        <span className="spacer" />
        {image && (
          <>
            <span className="meta">
              {image.name} · {image.width}×{image.height}
            </span>
            <button onClick={fit} title="⌘0">
              Fit
            </button>
            <button onClick={() => setView(actualSizeView(viewRef.current))} title="⌘1">
              100%
            </button>
            <span className="meta zoom">{zoomPercent}%</span>
          </>
        )}
      </header>
      <main className="workspace">
        <div className="canvas-wrap">
          <canvas ref={canvasRef} onPointerDown={onPointerDown} />
          {!image && !fatal && (
            <div className="empty">Drop a photo here, or press ⌘O</div>
          )}
          {dropHover && <div className="drop-hover">Drop to open</div>}
          {fatal && <div className="empty error">{fatal}</div>}
        </div>
        <Sidebar ops={doc.ops} disabled={!image} />
      </main>
      <footer className="statusbar">{status}</footer>
    </div>
  );
}
