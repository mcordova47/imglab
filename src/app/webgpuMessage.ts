/**
 * What the canvas says when the GPU can't be started, in plain language. The app
 * needs WebGPU, which Apple's web view only has from macOS 26 Tahoe on: Safari 26
 * installed on an older macOS doesn't add it (see CLAUDE.md, "Minimum macOS").
 */
export function gpuStartupMessage(error: unknown, gpuApiPresent: boolean): string {
  const detail = String((error as Error)?.message ?? error);
  if (gpuApiPresent && !/webgpu|adapter/i.test(detail)) return `imglab couldn't start the graphics card.\n\n(${detail})`;
  return [
    "imglab can't draw on this Mac.",
    "It needs WebGPU, which comes with macOS 26 Tahoe or later. A newer Safari on an older macOS isn't enough.",
    "To update, open System Settings → General → Software Update.",
    `(${detail})`,
  ].join("\n\n");
}
