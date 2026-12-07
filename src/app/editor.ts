import {
  addLayerAbove,
  blankDocument,
  documentFromImage,
  findLayer,
  newUid,
  placedImageLayer,
  ROOT_ID,
  type ImageRef,
  type Layer,
} from "../doc/document";
import {
  apply,
  cropOutput,
  frameOf,
  frameOutput,
  straightenedBounds,
  type Geometry,
  type OutputTransform,
  type Point,
  type Rect,
} from "../doc/geometry";
import { invert } from "../doc/transform";
import { docStore } from "../doc/store";
import {
  askSaveChanges,
  decodeBytes,
  fileName,
  isProjectPath,
  loadImage,
  log,
  pickExportPath,
  pickImagePath,
  pickOpenPath,
  pickProjectSavePath,
  readFile,
  writeFile,
  writeImage,
} from "../io/files";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { decodeProject, encodeProject } from "../io/project";
import { reserveUids } from "../doc/layers";
import { isDirty, markClean, projectName, projectPath } from "./project";
import { sourceFiles } from "./sources";
import { Renderer, type View } from "../render/Renderer";
import { actualSizeView, fitView, panBy, zoomAt, type Size } from "./viewMath";
import { Observable } from "./observable";
import { exportSize, saveExportChoice, type ExportSizeChoice } from "./exportSize";
import { editTextLayer, syncTextRasters } from "./textRaster";
import { canvasFontsChanged, canvasFontsSettled } from "./fonts";
import { withFontPreview, type FontPreview } from "./fontPreview";
import { fontsToEmbed, useEmbeddedFonts } from "./openFonts";
import { gpuStartupMessage } from "./webgpuMessage";
import { maskView, withMaskView } from "./maskView";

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
  /** True while the new canvas popover is open. */
  readonly newCanvasPrompt = new Observable(false);
  /**
   * Selected layer ids (UI state, not part of the document or its undo history).
   * The sidebar shows the adjustments of the selection when it's exactly one layer.
   * Ids that no longer exist (after undo, say) are ignored; nothing selected means
   * the whole image.
   */
  readonly selection = new Observable<readonly string[]>([ROOT_ID]);
  /**
   * A font tried on a text layer (hovering the open fonts list): the canvas shows
   * the layer in it, but the document and its history don't change.
   */
  readonly fontPreview = new Observable<FontPreview | null>(null);

  private canvas: HTMLCanvasElement | null = null;
  /** Changes whenever a different document is opened or created (for refitting). */
  private session = 0;
  /** What Fit frames, in output coordinates, and what it was last fitted for. */
  private fitRect: Rect | null = null;
  private fitKey = "";

  /** Called once by the Viewport with its canvas. Resolves to null if WebGPU fails. */
  async attach(canvas: HTMLCanvasElement): Promise<Renderer | null> {
    this.canvas = canvas;
    this.guardWindowClose();
    try {
      const r = await Renderer.create(canvas);
      r.device.lost.then((info) => this.fatal.set(`The GPU device was lost: ${info.message}`));
      r.device.addEventListener("uncapturederror", (e) =>
        log(`GPU error: ${(e as GPUUncapturedErrorEvent).error.message}`),
      );
      const sync = () => {
        const doc = withMaskView(withFontPreview(docStore.get(), this.fontPreview.get(), editTextLayer), maskView.get());
        syncTextRasters(r, doc.root);
        r.setScene({ canvas: doc.canvas, root: doc.root });
        this.syncOutput();
      };
      sync();
      docStore.subscribe(sync);
      canvasFontsChanged.subscribe(sync); // a user-installed font finished loading
      this.fontPreview.subscribe(sync);
      maskView.subscribe(sync);
      this.geometryPreview.subscribe(() => this.syncOutput());
      this.renderer.set(r);
      return r;
    } catch (e) {
      this.fatal.set(gpuStartupMessage(e, !!navigator.gpu));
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
    const canvas = docStore.get().canvas;
    if (!renderer || !canvas) return;
    const { width, height } = canvas;
    const preview = this.geometryPreview.get();
    const output = this.currentOutput()!;
    renderer.setOutput(output);
    this.fitRect = preview
      ? straightenedBounds(frameOf(preview, width, height))
      : { x: 0, y: 0, width: output.width, height: output.height };
    const key = `${this.session}:${preview ? "frame" : "crop"}:${output.width}x${output.height}`;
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

  /** What the canvas shows: the document's crop, or the crop tool's whole-image preview. */
  currentOutput(): OutputTransform | null {
    const canvas = docStore.get().canvas;
    if (!canvas) return null;
    const preview = this.geometryPreview.get();
    return preview
      ? frameOutput(preview, canvas.width, canvas.height)
      : cropOutput(docStore.get().geometry, canvas.width, canvas.height);
  }

  /** A pointer position (client coordinates) in canvas pixels, where layer transforms live. */
  clientToCanvas(clientX: number, clientY: number): Point {
    const output = this.currentOutput();
    const p = this.clientToImage(clientX, clientY);
    return output ? apply(output.toSource, p) : p;
  }

  /** A canvas pixel position in CSS pixels from the top-left of the canvas element (for overlays). */
  canvasToView(p: Point): Point {
    const output = this.currentOutput();
    const o = output ? apply(invert(output.toSource), p) : p;
    const { zoom, cx, cy } = this.view.get();
    // The same (fractional) size clientToImage uses, so the two are exact inverses.
    const size = this.canvas?.getBoundingClientRect() ?? this.canvasSize();
    return { x: size.width / 2 + (o.x - cx) * zoom, y: size.height / 2 + (o.y - cy) * zoom };
  }

  /** A direction on screen (e.g. an arrow-key nudge) as a canvas-pixel offset of the same length. */
  screenToCanvasVector(dx: number, dy: number): Point {
    const m = this.currentOutput()?.toSource;
    return m ? { x: m[0] * dx + m[2] * dy, y: m[1] * dx + m[3] * dy } : { x: dx, y: dy };
  }

  /** The selected layers that still exist. */
  selectedLayers(): Layer[] {
    const root = docStore.get().root;
    return this.selection
      .get()
      .map((id) => findLayer(root, id))
      .filter((l): l is Layer => !!l);
  }

  /** The one layer whose adjustments the sidebar shows: the selection, or the whole image. */
  focusedLayer(): Layer {
    const selected = this.selectedLayers();
    return selected.length === 1 ? selected[0] : docStore.get().root;
  }

  select(ids: readonly string[]) {
    this.selection.set(ids.length ? ids : [ROOT_ID]);
  }

  setShowOriginal(on: boolean) {
    this.showOriginal.set(on);
    this.renderer.get()?.setShowOriginal(on);
  }

  // ── Files ───────────────────────────────────────────────────────────────

  /** Open an image (as a new document) or an .imglab project. Doesn't ask about unsaved changes. */
  async openPath(path: string) {
    if (isProjectPath(path)) return this.openProject(path);
    const renderer = this.renderer.get();
    if (!renderer) return;
    this.status.set(`Opening ${fileName(path)}…`);
    try {
      const { bitmap, bytes, mime } = await loadImage(path);
      renderer.clearSources();
      sourceFiles.clear();
      const id = newUid("src");
      renderer.addSource(id, bitmap);
      sourceFiles.set(id, { name: fileName(path), bytes, mime });
      const doc = documentFromImage({ id, name: fileName(path), width: bitmap.width, height: bitmap.height });
      bitmap.close();
      // A new document starts a fresh history; opening isn't undoable.
      this.session++;
      docStore.reset(doc);
      markClean(doc, null);
      this.select([doc.root.children[0].id]);
      this.status.set("");
    } catch (e) {
      this.status.set(`Couldn't open ${fileName(path)}: ${e}`);
    }
  }

  /**
   * Add images as new layers above the selected layer (or on top), centred and
   * scaled down to fit the canvas. One undo step per image. With no document
   * open, the first image opens as one and the rest are placed on it.
   */
  async placePaths(paths: string[]) {
    const renderer = this.renderer.get();
    if (!renderer || !paths.length) return;
    let rest = paths;
    if (!docStore.get().canvas) {
      await this.openPath(paths[0]);
      rest = paths.slice(1);
    }
    for (const path of rest) {
      this.status.set(`Placing ${fileName(path)}…`);
      try {
        const { bitmap, bytes, mime } = await loadImage(path);
        const id = newUid("src");
        renderer.addSource(id, bitmap);
        sourceFiles.set(id, { name: fileName(path), bytes, mime });
        const source = { id, name: fileName(path), width: bitmap.width, height: bitmap.height };
        bitmap.close();
        const anchor = this.focusedLayer().id;
        const layer = placedImageLayer(docStore.get(), source);
        docStore.update((d) => addLayerAbove(d, layer, anchor));
        this.select([layer.id]);
        this.status.set("");
      } catch (e) {
        this.status.set(`Couldn't place ${fileName(path)}: ${e}`);
      }
    }
  }

  /**
   * Keep pixels made in the app (a subject cutout's mask, a rasterized layer) as
   * a source: uploaded to the renderer, and encoded as PNG into the source store
   * so a project saves them like a photo. Returns the ref for a raster paint op
   * (src/doc/paint.ts) to draw.
   */
  async addPixels(image: ImageData, name: string): Promise<ImageRef> {
    const renderer = this.renderer.get();
    if (!renderer) throw new Error("The renderer isn't ready.");
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext("2d")!.putImageData(image, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    const id = newUid("src");
    const file = `${name.replace(/\.[^.]+$/, "")}.png`;
    renderer.addSource(id, image);
    sourceFiles.set(id, { name: file, bytes, mime: "image/png" });
    return { id, name: file, width: image.width, height: image.height };
  }

  /** Start a new document from pixels made in the app (a paste with nothing open). */
  async openPixels(image: ImageData, name: string) {
    const renderer = this.renderer.get();
    if (!renderer) return;
    renderer.clearSources();
    sourceFiles.clear();
    const source = await this.addPixels(image, name);
    const doc = documentFromImage(source);
    this.session++;
    docStore.reset(doc);
    markClean(doc, null);
    this.select([doc.root.children[0].id]);
  }

  async placeDialog() {
    const path = await pickImagePath();
    if (path) await this.placePaths([path]);
  }

  /** Start a new, empty canvas (see NewCanvasPopover). */
  newCanvas(width: number, height: number) {
    this.newCanvasPrompt.set(false);
    const renderer = this.renderer.get();
    if (!renderer) return;
    renderer.clearSources();
    sourceFiles.clear();
    this.session++;
    const doc = blankDocument(width, height);
    docStore.reset(doc);
    markClean(doc, null);
    this.select([ROOT_ID]);
  }

  /** ⌘N: ask about unsaved changes, then ask for the canvas size. */
  async newDialog() {
    if (await this.confirmDiscard()) this.newCanvasPrompt.set(true);
  }

  /** ⌘O: an image or a project. */
  async openDialog() {
    if (!(await this.confirmDiscard())) return;
    const path = await pickOpenPath();
    if (path) await this.openPath(path);
  }

  // ── Projects (.imglab, see src/io/project.ts) ─────────────────────────────

  /**
   * If there are unsaved changes, ask whether to save them. False means stop
   * (cancelled, or the save didn't happen).
   */
  async confirmDiscard(): Promise<boolean> {
    if (!isDirty()) return true;
    const answer = await askSaveChanges(projectName(docStore.get()));
    if (answer === "cancel") return false;
    return answer === "discard" || (await this.save());
  }

  /** ⌘S: save in place, or ask where the first time. True if saved. */
  async save(): Promise<boolean> {
    const path = projectPath.get();
    return path ? this.saveTo(path) : this.saveAs();
  }

  /** ⌘⇧S. True if saved. */
  async saveAs(): Promise<boolean> {
    if (!docStore.get().canvas) return false;
    const path = await pickProjectSavePath(projectName(docStore.get()));
    return path ? this.saveTo(path) : false;
  }

  /** Write the current document to `path` without asking anything. True if saved. */
  async saveTo(path: string): Promise<boolean> {
    // Saving mid-crop: apply the crop tool's draft first (leaving a tool applies it).
    if (this.geometryPreview.get()) this.activeTool.set("hand");
    const doc = docStore.get();
    if (!doc.canvas) return false;
    this.status.set(`Saving ${fileName(path)}…`);
    try {
      await writeFile(path, encodeProject(doc, sourceFiles, await fontsToEmbed(doc)));
      markClean(doc, path);
      this.status.set(`Saved ${fileName(path)}`);
      return true;
    } catch (e) {
      this.status.set(`Couldn't save ${fileName(path)}: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  }

  /**
   * Ask about unsaved changes before the window closes: the close button, ⌘W, and
   * ⌘Q (lib.rs turns Quit into a window close). Closing the only window quits.
   */
  private guardWindowClose() {
    let asking = false;
    getCurrentWindow()
      .onCloseRequested(async (e) => {
        if (asking) return e.preventDefault();
        asking = true;
        try {
          if (!(await this.confirmDiscard())) e.preventDefault();
        } finally {
          asking = false;
        }
      })
      .catch((err) => log(`Couldn't watch for window close: ${err}`));
  }

  /** Open an .imglab project, replacing the current document. Doesn't ask about unsaved changes. */
  async openProject(path: string): Promise<boolean> {
    const renderer = this.renderer.get();
    if (!renderer) return false;
    this.status.set(`Opening ${fileName(path)}…`);
    try {
      const { doc, sources, fonts } = decodeProject(await readFile(path));
      // Decode everything before touching the current document, so a failure leaves it as it was.
      const bitmaps = await Promise.all(
        [...sources].map(async ([id, f]) => [id, await decodeBytes(f.bytes, f.mime)] as const),
      );
      renderer.clearSources();
      sourceFiles.clear();
      for (const [id, bitmap] of bitmaps) {
        renderer.addSource(id, bitmap);
        bitmap.close();
        sourceFiles.set(id, sources.get(id)!);
      }
      reserveUids(doc);
      await useEmbeddedFonts(fonts); // before its text is drawn
      this.session++;
      docStore.reset(doc);
      markClean(doc, path);
      this.select([ROOT_ID]);
      this.status.set("");
      return true;
    } catch (e) {
      this.status.set(`Couldn't open ${fileName(path)}: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  }

  /** Start an export: asks for the output size first (see ExportPopover). */
  exportImage() {
    // Exporting mid-crop: apply the crop tool's draft first (leaving a tool applies it).
    if (this.geometryPreview.get()) this.activeTool.set("hand");
    maskView.set(null); // export the image, not a mask being looked at
    if (this.renderer.get() && docStore.get().canvas) this.exportPrompt.set(true);
  }

  /** Export at the chosen size, after asking where to save. */
  async exportWithSize(choice: ExportSizeChoice) {
    this.exportPrompt.set(false);
    saveExportChoice(choice);
    const renderer = this.renderer.get();
    const doc = docStore.get();
    const output = renderer?.outputSize;
    if (!renderer || !doc.canvas || !output) return;
    const path = await pickExportPath(projectName(doc));
    if (!path) return;
    const size = exportSize(choice, output);
    this.status.set("Exporting…");
    try {
      await canvasFontsSettled(); // text in a font still loading is redrawn first
      await writeImage(path, await renderer.exportRGBA(size));
      this.status.set(`Exported ${fileName(path)} (${size.width}×${size.height})`);
    } catch (e) {
      this.status.set(`Export failed: ${e}`);
    }
  }
}

export const editor = new Editor();
