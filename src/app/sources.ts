/** The original encoded bytes of an image source (a HEIC or JPEG as read from disk). */
export interface SourceFile {
  name: string;
  bytes: Uint8Array;
  mime: string;
}

/**
 * Source id → original file bytes, for every image the editor has opened or placed
 * since the current document was started. Projects save these instead of decoded
 * pixels: smaller, and lossless. The renderer holds the decoded pixels under the
 * same ids. Sources made in the app (not read from a file) aren't here.
 */
export const sourceFiles = new Map<string, SourceFile>();
