import { findLayer, type Document, type TextStyle } from "../doc/document";

/**
 * A font tried on a text layer without editing the document: hovering (or
 * arrowing through) the open fonts list shows the selected text in that font on
 * the canvas. It lives in editor state, never in the document or its history;
 * the editor renders `withFontPreview(doc, preview)` instead of `doc`.
 */
export interface FontPreview {
  layerId: string;
  /** A family the canvas can draw (for open fonts, the preview file's alias). */
  fontFamily: string;
  fontWeight: number;
  italic: boolean;
}

type EditText = (doc: Document, id: string, props: Partial<TextStyle>) => Document;

/**
 * The document as shown with `preview` applied: the layer restyled through `edit`
 * (editTextLayer, which keeps the text's anchor where it is, as the real edit
 * will). The same document when there's nothing to preview. Pure.
 */
export function withFontPreview(doc: Document, preview: FontPreview | null, edit: EditText): Document {
  if (!preview) return doc;
  const layer = findLayer(doc.root, preview.layerId);
  if (layer?.kind !== "text") return doc;
  const { fontFamily, fontWeight, italic } = preview;
  if (layer.fontFamily === fontFamily && layer.fontWeight === fontWeight && layer.italic === italic) return doc;
  return edit(doc, layer.id, { fontFamily, fontWeight, italic });
}
