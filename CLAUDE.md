# imglab

A Mac image editor (a personal replacement for the parts of Affinity I use) built with Tauri 2 (Rust) and a TypeScript/React UI that renders with WebGPU. The roadmap and its reasoning are in [PLAN.md](PLAN.md). Build in thin, usable increments: each step should be something I can try on a real image. Keep the UX as simple as possible, and only as complicated as necessary.

## Commands

- `npm run tauri dev`: run the app (hot-reloads the UI, rebuilds Rust on change)
- `npm run check`: type-check and unit tests together (run this, not just one of them)
- `npx tsc --noEmit`: type-check
- `npm run test:unit`: unit tests (vitest) for pure logic such as the undo history. Tests sit next to the code as `*.test.ts`.
- `npm run test:golden`: render every op on a fixed test image and compare with `tests/golden/*.png`. It exits non-zero on failure and writes `<name>.actual.png` next to the reference. A new op's references are written on its first run. **Look at new or changed references before committing them.** After an intentional visual change, run `npm run test:golden:update`.
- Self-test on a real photo (load, simulated slider drag, export, timings):
  ```
  IMGLAB_SELFTEST_IN=/path/photo.heic IMGLAB_SELFTEST_OUT=/path/out.jpg npm run selftest 2>&1 | grep '\[imglab\]'
  ```
  Run it after renderer changes, and look at the output image.

Tests run inside the real app because they need the GPU. A window briefly opens and closes. Test scripts launch through [scripts/dev.mjs](scripts/dev.mjs), which picks a free port, so several worktrees can run tests at once. To run the app from a worktree, use `node scripts/dev.mjs` instead of `npm run tauri dev`.

## Where things go (extension points)

Each feature should mostly add files, not edit shared ones. This is what lets several branches work in parallel without conflicts.

| To add… | Create… | Registered by |
|---|---|---|
| An adjustment or filter | `src/ops/<name>.op.ts` (contract in [src/ops/types.ts](src/ops/types.ts)) | [src/ops/registry.ts](src/ops/registry.ts), automatic |
| A keyboard shortcut or action | `src/commands/<area>.command.ts` (see [src/commands/types.ts](src/commands/types.ts)) | [src/commands/registry.ts](src/commands/registry.ts), automatic |
| A canvas tool (crop, brush, selection…) | `src/tools/<name>.tool.ts(x)` (see [src/tools/types.ts](src/tools/types.ts)) | [src/tools/registry.ts](src/tools/registry.ts), automatic |
| A blend mode | one entry in [src/render/blendModes.ts](src/render/blendModes.ts) | the table itself |
| A paint op type or fill region | a variant in [src/doc/paint.ts](src/doc/paint.ts) | a case in `drawOp` (or the region shader) in [src/render/paint.ts](src/render/paint.ts) |

Shared pieces:
- [src/doc/paint.ts](src/doc/paint.ts): paint as data. Paint layers (`kind: "paint"`, canvas-size, no transform) and layer masks (`layer.mask`, on any layer but the whole image) are lists of paint ops: `stroke` (paint or erase, colour, size, hardness, opacity, spacing, flat `points`), `fill` (a `FillRegion`) and `raster` (a stored source at a transform). A `PaintTarget` (`{ layerId, mask }`) names where ops go; edit through `appendPaintOp` / `replacePaintOp` / `removePaintOp` / `setPaintOps`, and masks through `addMask` / `deleteMask` / `setMaskEnabled` / `setMaskInverted`. On a mask, colours are grey levels (white reveals, black hides) over its starting state (`base`: reveal or hide), and erase goes back to that state. The mask multiplies the layer's alpha when its parent composites it (a group's composite, for groups); effects are made from the masked shape. Masks of image and text layers are **linked**: their ops are in the layer's own space (`maskFrame` in transform.ts), so moving, scaling, rotating or flipping the layer carries the mask with it; masks of paint layers and groups are in canvas pixels. Tools always draw in canvas pixels: `appendPaintOp` / `replacePaintOp` store an op with `space`, the affine from its coordinates into the mask's space, and the renderer draws each op through `space` and the layer's placement at canvas resolution. Code that builds a mask's ops directly (like the cutout) works in the layer's space.
  - **Painting tools** (brush, eraser): on pointerdown `appendPaintOp(target, strokeOp(style, x, y))` with `{ group: "<key>" }`, on each move `replacePaintOp(target, extendStroke(op, x, y))` with the same group, and `docStore.endGroup()` on pointerup. The renderer redraws only the last op while it changes, so keep the stroke being drawn last.
  - **Selections** ([src/app/selection.ts](src/app/selection.ts)): `pixelSelection` is UI state (not undone): a list of region steps in canvas pixels (add or subtract a rect, ellipse or lasso polygon, or invert), which is exactly a `{ kind: "combined" }` `FillRegion`. Applying it ([src/doc/selectionEdits.ts](src/doc/selectionEdits.ts)) is one `fill` op: erase on a paint layer, hide on a mask, or "mask from selection" (`addMask` with `"hide"`, then a white fill). [src/doc/region.ts](src/doc/region.ts) has the region maths on the CPU, matching the region shader. Where fills and brushes go is `paintTarget` ([src/app/paintTarget.ts](src/app/paintTarget.ts)), set by clicking a mask's badge; ⌥-click shows the mask as greyscale (`maskView`, display only). New shapes add a `ShapeRegion` variant, a case in `region.ts` and one in the region shader.
  - **Pixels made in the app** (a subject cutout's mask, colour-to-alpha results): `editor.addPixels(imageData, name)` uploads them and keeps a PNG in the source store, so projects save them; then a `rasterOp(ref, transform)` draws them (on a mask, as grey levels).
- [src/doc/layers.ts](src/doc/layers.ts): the layer tree. Every node (image or group) has adjustments (`ops`), opacity, blend mode and visibility. The root group is "Whole image". Image layers have a `source` (pixels, by id) and a `transform` (centre, scale, rotation on the canvas). Children are stored bottom to top. Edits copy only the path to the changed node, so untouched nodes keep their identity: the renderer caches by it.
- [src/doc/document.ts](src/doc/document.ts): the document (name, canvas size, root, crop geometry) and the pure edit functions (layers, grouping, moving, params, crop).
- [src/doc/store.ts](src/doc/store.ts): the current document and its undo history. Every `docStore.update` is one undo step. For a continuous gesture (a drag), pass `{ group: "<key>" }` on each update and call `docStore.endGroup()` when it ends, so the whole gesture is one step.
- [src/app/editor.ts](src/app/editor.ts): non-document state (renderer, view, active tool, layer selection, status) and actions (open, new canvas, export, zoom). The selection isn't in the document, so it isn't undone. `editor.focusedLayer()` is what the adjustments panel edits.
- [src/ui/](src/ui/): Toolbar, Viewport (canvas and pointer routing to the active tool), LayersPanel, Adjustments (Sidebar.tsx), popovers, keyboard routing.
- [src/render/](src/render/): the only code that touches the GPU. Sources are uploaded with `renderer.addSource(id, pixels)`. The editor passes every document change to `renderer.setScene`. An image layer's ops run on its source, a group composites its visible children and then runs its own ops, and the root is displayed and exported through the crop. Paint layers and masks are drawn by [src/render/paint.ts](src/render/paint.ts), which caches every op but the last per target; `lastPaintPasses`, `lastPaintRebuilds` and `paintTextures` let tests check the cost (layers without paint or masks must show 0).
- [src-tauri/src/lib.rs](src-tauri/src/lib.rs): file I/O, encoding, test hooks, macOS APIs.

## Architecture rules

1. **The document is immutable plain data.** Every edit is a pure function `Document → Document` applied through `docStore.update`. Never mutate. Pixel data lives in the renderer; the document only references it by id.
2. **Only `src/render/` touches the GPU.**
3. **Color:** the working space is linear-light sRGB in `rgba16float`. Sources are 8-bit. Ops that should feel perceptual (brightness, contrast, saturation) convert with `to_srgb`/`to_linear` internally.
4. **Rust handles file I/O, encoding and macOS APIs.** Binary data crosses the boundary as raw IPC bodies (`ipc::Response` / `InvokeBody::Raw`), never JSON arrays. Long work runs in `spawn_blocking`.
5. **Compositing** blends in sRGB-encoded space with straight alpha (the W3C model), as Photoshop and Affinity do by default. Op results stay in linear light.
6. **Tool overlays** sit in a layer with `pointer-events: none`. Their interactive children get pointer events back and should `stopPropagation()` on pointerdown, so the tool's own canvas drag doesn't also start.

## Conventions

- Tools are installed with Homebrew, not curl|sh installers.
- Name the measured numbers (from self-test) when claiming something is fast enough.
- CI (.github/workflows/ci.yml) runs `npm run check`, `cargo fmt --check` and `cargo clippy -D warnings` on every pull request. It can't run the GPU tests (no GPU on GitHub's runners), so run `npm run test:golden` and the self-test locally. Run `cargo fmt` after editing Rust.
- Every pull request fills in the template's **Release note**: one line for the release's "What's new", written for people who use the app, starting with New, Improved or Fixed, or "none" for changes they won't notice (CONTRIBUTING.md).
- One branch and one pull request per feature. Run `npx tsc --noEmit`, `npm run test:unit` and `npm run test:golden` before opening it, and the self-test after renderer or UI changes. During tests, any UI error (React, uncaught, WGSL) fails the run. The self-test exercises the UI; the golden tests drive the renderer directly (see [src/testing/scene.ts](src/testing/scene.ts)).

## Releasing

Friends install the app from GitHub Releases, for free: no Apple Developer Program, so no Developer ID or notarization. The app is ad-hoc signed (`signingIdentity: "-"`, which Apple Silicon requires), so the first launch needs System Settings → Privacy & Security → Open Anyway (README.md → Download and install). Updates are signed with Tauri's own key, not Apple's, and installed by `tauri-plugin-updater` from `releases/latest/download/latest.json`.

- **Minimum macOS: 26 Tahoe** (`bundle.macOS.minimumSystemVersion`). The renderer needs WebGPU, which WebKit only exposes on macOS 26 and later. Safari 26 also runs on macOS 15 and 14, but WebGPU stays off there, and WebKit hid its flag on those systems ([WebKit bug 299237](https://bugs.webkit.org/show_bug.cgi?id=299237): "navigator.gpu requires macOS Tahoe, iOS 26, visionOS 26 or later"; [web.dev](https://web.dev/blog/webgpu-supported-major-browsers): "WebGPU is available in macOS Tahoe 26…"). If WebGPU is missing anyway, the canvas says so in plain words (src/app/webgpuMessage.ts).
- **One-time updater setup:** run `node scripts/setup-updater.mjs` (needs `gh auth login`). It writes the key pair to `~/.tauri/imglab-updater.key`, puts the public key in tauri.conf.json (commit that), and sets the `TAURI_SIGNING_PRIVATE_KEY` secret (and `…_PASSWORD`, if you gave one). It refuses to overwrite an existing key. **Back up the key file**: without it, installed apps can't be updated again. Until this runs, update checks are off and releases ship the DMG without update files. Test the script only with `--dry-run --key-dir <tmp> --config <tmp copy>`.
- **Version:** package.json is the only source (tauri.conf.json reads it; Cargo.toml's version is unused). Bump with `npm run version:bump -- 0.2.0` (or `patch`/`minor`), which also updates package-lock.json and makes no commit or tag.
- **Cutting a release:** `npm run release -- 0.2.0` (or `patch`/`minor`; add `--dry-run` to only check). On a clean, up-to-date main, it bumps the version, commits "Release v0.2.0", tags it and pushes both atomically, after asking. It refuses if anything's off (wrong branch, uncommitted changes, behind GitHub, tag already exists). By hand: bump, commit, merge to main, then `git tag v0.2.0 && git push origin v0.2.0`. The Release workflow (.github/workflows/release.yml) builds a universal DMG and makes a **draft** release with the notes from .github/release-template.md. `npm run release` fills in "What's new": it reads the release note of each pull request squash-merged since the last tag (by the `(#N)` in the commit subject, with `gh`), groups them New, Improved, Fixed, shows them in its plan (with any PR that has no note), and stores them as the annotated tag's message; the workflow puts that in place of the template's placeholder, so the draft and `latest.json` both carry it. The parsing is in scripts/release-notes.mjs. Check "What's new" (edit the draft if needed), check the assets (`imglab_<version>_universal.dmg`, `imglab.app.tar.gz` and `.sig`, `latest.json`), and publish. Installed apps only see published releases, and **not pre-releases**: leave "Set as a pre-release" unticked, or GitHub has no latest release and `releases/latest/download/latest.json` is Not Found. The tag must match package.json's version, or the workflow stops.
- **Test build:** Actions → Release → Run workflow (or `gh workflow run release.yml --ref <branch>`) builds the same DMG as a workflow artifact, with no release.
- **Locally:** `npx tauri build --target universal-apple-darwin` needs the x86_64 Rust standard library, which Homebrew's Rust doesn't have; `npx tauri build` makes an Apple Silicon-only app and DMG under src-tauri/target/release/bundle/.
- **Update checks** happen on launch and at most once a day after a check that found nothing (src/app/updates.ts). They're off in dev builds, during automated tests (`IMGLAB_SELFTEST_IN`, `IMGLAB_TEST`), and without a public key (src-tauri/src/updates.rs). Installing always goes through the unsaved-changes prompt.
- **Icon:** `npm run icon -- path/to/icon-1024.png` (square PNG with transparency, or SVG) regenerates src-tauri/icons for the Mac.
