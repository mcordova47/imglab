# imglab

A Mac image editor (a personal replacement for the parts of Affinity I use) built with Tauri 2 (Rust) and a TypeScript/React UI that renders with WebGPU. The roadmap and its reasoning are in [PLAN.md](PLAN.md). Build in thin, usable increments: each step should be something I can try on a real image.

## Commands

- `npm run tauri dev`: run the app (hot-reloads the UI, rebuilds Rust on change)
- `npx tsc --noEmit`: type-check
- Self-test (headless-ish end-to-end check: load, adjust, simulated slider drag, export, timings, quit):
  ```
  IMGLAB_SELFTEST_IN=/path/photo.heic IMGLAB_SELFTEST_OUT=/path/out.png npm run tauri dev 2>&1 | grep '\[imglab\]'
  ```
  Run it after any renderer or op change, and look at the output image.

## Architecture rules

1. **The document is immutable plain data** ([src/doc/document.ts](src/doc/document.ts)). Every edit is a pure function `Document → Document` applied through `docStore.update`. Never mutate. Pixel data lives in the renderer; the document only references it by id.
2. **Adjustments and filters are plugins.** Add one `src/ops/<name>.op.ts` that default-exports `defineOp({...})`. The registry discovers it, and the sidebar builds its controls from `params`. Adding an op must not require edits elsewhere. See [src/ops/types.ts](src/ops/types.ts) for the WGSL contract.
3. **Only [src/render/](src/render/) touches the GPU.**
4. **Color:** the working space is linear-light sRGB in `rgba16float`. Sources are 8-bit. Ops that should feel perceptual (brightness, contrast, saturation) convert with `to_srgb`/`to_linear` internally.
5. **Rust ([src-tauri/src/lib.rs](src-tauri/src/lib.rs)) handles file I/O, encoding and macOS APIs.** Binary data crosses the boundary as raw IPC bodies (`ipc::Response` / `InvokeBody::Raw`), never JSON arrays. Long work runs in `spawn_blocking`.
6. **Coming next:** tools (brush, crop, selection) will be plugins in `src/tools/` that turn pointer events into document edits, the same way ops do.

## Conventions

- Tools are installed with Homebrew, not curl|sh installers.
- Name the measured numbers (from self-test) when claiming something is fast enough.
