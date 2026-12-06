import { documentFromImage, type Document, type OpInstance } from "../doc/document";
import { identityOutput } from "../doc/geometry";
import type { Renderer } from "../render/Renderer";
import { syncTextRasters } from "../app/textRaster";

/**
 * For GPU tests: a one-photo document shown directly on the renderer (bypassing
 * the editor and undo history). `useOps` replaces that photo layer's adjustments.
 */
let current: Document | null = null;

export function useImage(renderer: Renderer, bitmap: ImageBitmap | ImageData, id = "test"): Document {
  renderer.clearSources();
  renderer.addSource(id, bitmap);
  current = documentFromImage({ id, name: id, width: bitmap.width, height: bitmap.height });
  renderer.setScene({ canvas: current.canvas, root: current.root });
  renderer.setOutput(identityOutput(bitmap.width, bitmap.height));
  return current;
}

export function useOps(renderer: Renderer, ops: OpInstance[]) {
  if (!current) throw new Error("useImage first");
  const [layer] = current.root.children;
  current = { ...current, root: { ...current.root, children: [{ ...layer, ops }] } };
  renderer.setScene({ canvas: current.canvas, root: current.root });
}

export function useDocument(renderer: Renderer, doc: Document) {
  syncTextRasters(renderer, doc.root);
  current = doc;
  renderer.setScene({ canvas: doc.canvas, root: doc.root });
  if (doc.canvas) renderer.setOutput(identityOutput(doc.canvas.width, doc.canvas.height));
}
