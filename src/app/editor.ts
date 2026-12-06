import { withImage } from "../doc/document";
import {
  cropOutput,
  frameOf,
  frameOutput,
  straightenedBounds,
  type Geometry,
  type Rect,
} from "../doc/geometry";
import { docStore } from "../doc/store";
import {
  decodeImage,
  fileName,
  log,
  pickExportPath,
  pickImagePath,
  writeImage,
} from "../io/files";
import { Renderer, type View } from "../render/Renderer";
import { actualSizeView, fitView, panBy, zoomAt, type Size } from "./viewMath";
import { Observable } from "./observable";
import { exportSize, saveExportChoice, type ExportSizeChoice } from "./exportSize";

/** CSS pixels kept free at the top and bottom when fitting in the crop tool. */
const CROP_STRIP_SPACE = 56;

/**
 * Editor-wide state and actions that aren't part of the document: the renderer,
 * the view (zoom/pan), the active tool, and the status line. Commands, tools and
 * UI components all go through this, so none of them need to know about each other.
 */
class Editor {
  readonly renderer = new Observable<Renderer | null>(null);
  readonly view = new Observable<View>({ zoom: 1, cx: 0, cy: 0 });
  readonly activeTool = new Observable<string>("hand");
  readonly status = new Observable<string>("");
  readonly fatal = new Observable<string | null>(null);
  /**
   * While set (by the crop tool), the canvas shows the whole image turned and
   * straightened by this geometry, unclipped, in frame coordinates, instead of the
   * document's cropped result.
   */
  readonly geometryPreview = new Observable<Geometry | null>(null);
  /** True while the export size popover is open. */
  readonly exportPrompt = new Observable(false);
  /** True while the original (no adjustments) is shown for comparison. */
  readonly showOriginal = new Observable<boolean>(false);

  private canvas: HTMLCanvasElement | null = null;
  /** What Fit frames, in output coordinates, and what it was last fitted for. */
  private fitRect: Rect | null = null;
  private fitKey = "";

  /** Called once by the Viewport with its canvas. Resolves to null if WebGPU fails. */
  async attach(canvas: HTMLCanvasElement): Promise<Renderer | null> {
    this.canvas = canvas;
    try {
      const r = await Renderer.create(canvas);
      r.device.lost.then((info) => this.fatal.set(`The GPU device was lost: ${info.message}`));
      r.device.addEventListener("uncapturederror", (e) =>
        log(`GPU error: ${(e as GPUUncapturedErrorEvent).error.message}`),
      );
      r.setOps(docStore.get().ops);
      docStore.subscribe(() => {
        r.setOps(docStore.get().ops);
        this.syncOutput();
      });
      this.geometryPreview.subscribe(() => this.syncOutput());
      this.renderer.set(r);
      return r;
    } catch (e) {
      this.fatal.set(String((e as Error)?.message ?? e));
      return null;
    }
  }

  // ── View ────────────────────────────────────────────────────────────────

  canvasSize(): Size {
    return { width: this.canvas?.clientWidth ?? 1, height: this.canvas?.clientHeight ?? 1 };
  }

  setView(view: View) {
    this.view.set(view);
    this.renderer.get()?.setView(view);
  }

  fit() {
    const r = this.fitRect;
    if (!r || !this.renderer.get()?.imageSize) return;
    const canvas = this.canvasSize();
    // Keep the crop tool's strip (along the bottom edge) clear of the image.
    if (this.geometryPreview.get()) canvas.height = Math.max(1, canvas.height - 2 * CROP_STRIP_SPACE);
    const { zoom } = fitView(r, canvas);
    this.setView({ zoom, cx: r.x + r.width / 2, cy: r.y + r.height / 2 });
  }

  /**
   * Point the renderer at the document's crop, or at the crop tool's whole-image
   * preview. Refits the view when what's shown changes shape.
   */
  private syncOutput() {
    const renderer = this.renderer.get();
    const image = docStore.get().image;
    if (!renderer || !image) return;
    const { width, height } = image;
    const preview = this.geometryPreview.get();
    const output = preview
      ? frameOutput(preview, width, height)
      : cropOutput(docStore.get().geometry, width, height);
    renderer.setOutput(output);
    this.fitRect = preview
      ? straightenedBounds(frameOf(preview, width, height))
      : { x: 0, y: 0, width: output.width, height: output.height };
    const key = `${image.id}:${preview ? "frame" : "crop"}:${output.width}x${output.height}`;
    if (key !== this.fitKey) {
      this.fitKey = key;
      this.fit();
    }
  }

  actualSize() {
    this.setView(actualSizeView(this.view.get()));
  }

  zoomAt(factor: number, x: number, y: number) {
    this.setView(zoomAt(this.view.get(), factor, x, y, this.canvasSize()));
  }

  panBy(dx: number, dy: number) {
    this.setView(panBy(this.view.get(), dx, dy));
  }

  /**
   * Convert a pointer position (client coordinates) to output pixel coordinates:
   * the cropped image normally, frame coordinates while `geometryPreview` is set.
   */
  clientToImage(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas!.getBoundingClientRect();
    const { zoom, cx, cy } = this.view.get();
    return {
      x: (clientX - rect.left - rect.width / 2) / zoom + cx,
      y: (clientY - rect.top - rect.height / 2) / zoom + cy,
    };
  }

  setShowOriginal(on: boolean) {
    this.showOriginal.set(on);
    this.renderer.get()?.setShowOriginal(on);
  }

  // ── Files ───────────────────────────────────────────────────────────────

  async openPath(path: string) {
    const renderer = this.renderer.get();
    if (!renderer) return;
    this.status.set(`Opening ${fileName(path)}…`);
    try {
      const bitmap = await decodeImage(path);
      renderer.setImage(bitmap);
      // A new image starts a fresh history; opening isn't undoable.
      docStore.reset(
        withImage(docStore.get(), { id: path, name: fileName(path), width: bitmap.width, height: bitmap.height }),
      );
      bitmap.close();
      this.fit();
      this.status.set("");
    } catch (e) {
      this.status.set(`Couldn't open ${fileName(path)}: ${e}`);
    }
  }

  async openDialog() {
    const path = await pickImagePath();
    if (path) await this.openPath(path);
  }

  /** Start an export: asks for the output size first (see ExportPopover). */
  exportImage() {
    // Exporting mid-crop: apply the crop tool's draft first (leaving a tool applies it).
    if (this.geometryPreview.get()) this.activeTool.set("hand");
    if (this.renderer.get() && docStore.get().image) this.exportPrompt.set(true);
  }

  /** Export at the chosen size, after asking where to save. */
  async exportWithSize(choice: ExportSizeChoice) {
    this.exportPrompt.set(false);
    saveExportChoice(choice);
    const renderer = this.renderer.get();
    const image = docStore.get().image;
    const output = renderer?.outputSize;
    if (!renderer || !image || !output) return;
    const path = await pickExportPath(image.name);
    if (!path) return;
    const size = exportSize(choice, output);
    this.status.set("Exporting…");
    try {
      await writeImage(path, await renderer.exportRGBA(size));
      this.status.set(`Exported ${fileName(path)} (${size.width}×${size.height})`);
    } catch (e) {
      this.status.set(`Export failed: ${e}`);
    }
  }
}

export const editor = new Editor();
