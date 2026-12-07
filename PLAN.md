# imglab plan

A Mac image editor that covers the parts of Affinity (Pixel, Vector, Export/Slice studios) that I actually use, mostly for album artwork.

## What I actually do (from my own work)

| Piece | Techniques |
|---|---|
| **The Sum** | Photo collage, figures cut out of paintings, ornate frame pieces, catacomb photo, painterly texture, color grading, text on a shape |
| **Monolith** | Texture photo overlaid with a blend mode, desaturated grade, serif type repeated as an "echo" with fading opacity and offsets |
| **Red Cedar** | iPhone photo, warm grade, spaced lowercase serif text, gradient-colored text |
| **Normal Folk** | iPhone photo of an ink drawing, cleaned up, paper background removed |
| **Animation** | One layer per frame, layer opacity for onion-skinning, each layer exported separately |

Output is usually a square cover (around 3000×3000). Input is usually iPhone photos (HEIC or JPEG).

## Architecture

**Tauri 2 desktop app, with a TypeScript UI and WebGPU rendering. Rust handles native Mac work.**

```
┌──────────── Tauri window (WKWebView) ────────────┐
│  UI panels (React)    Canvas (WebGPU)            │
│        │                   ▲                     │
│        ▼                   │                     │
│  Document store ──► Renderer: composites layers, │
│  (immutable data)   runs op shaders, caches      │
│        ▲                                         │
│  Tools: brush, select, transform, crop…          │
└────────┬─────────────────────────────────────────┘
         │ commands
┌────────▼──────── Rust (native) ──────────────────┐
│ File open/save · HEIC decode (ImageIO) ·          │
│ subject cutout (Apple Vision) · export            │
└───────────────────────────────────────────────────┘
```

### Why this stack, and what it doesn't lock us into

- **Performance.** Pixel work happens in GPU shaders, which run at the same speed whether a web page or a native app launches them. JavaScript only orchestrates. Photopea and Figma show that web-based editors work at this scale.
- **WebGPU, not WebGL.** It has compute shaders, which liquify, flood fill (magic wand), large blurs and histograms need. Safari and WKWebView support it on current macOS.
- **Tauri from day one, not later.** It's cheap to set up and gives native HEIC decoding, Apple Vision's "lift subject" (background removal for free), real file dialogs, and an escape hatch: anything too slow in the browser moves to Rust.
- **What is hard to change** is the document model and rendering design, not the language. Those get decided up front, below.
- **Memory is the real limit,** not speed. Pixel layers are stored as 8-bit RGBA (about 36 MB at 3000×3000). Compositing happens in 16-bit float. If many large layers ever become a problem, tiling can be added behind the renderer interface without touching features.

### Design rules (also go in CLAUDE.md)

1. **The document is plain, immutable data.** `Document → Layer[]`. Each layer has a type (`pixel`, `vector`, `text`, `adjustment`, `group`) plus opacity, blend mode, visibility, an optional mask and a transform.
2. **Undo and redo are a history of documents.** Pixel data is referenced by ID and changes only through new snapshots, so this stays cheap.
3. **Adjustments and filters are plugins.** One file in `src/ops/` declares an id, a name, its parameters and a WGSL shader. The UI builds the controls from the parameters. Adding an op touches no other file.
4. **Tools are plugins too.** One file in `src/tools/` handles pointer events and emits document changes.
5. **Blend modes** live in one shared shader table.
6. **The renderer is the only code that touches the GPU.**

## Process

- **Milestones are real pieces, not feature lists.** Each stage ends when I can make (an approximation of) one of my real pieces in imglab, from start to finish.
- **Each step is the thinnest working version.** I use it on a real image, note what's annoying, and re-rank the backlog.
- **Golden-image tests** for ops: a fixed input must produce a fixed output.
- **The skateboard is also a risk test.** It proves WebGPU in Tauri, HEIC loading and 48 MP performance before anything is built on top.

## Stages

### 🛹 Skateboard: "edit a photo" (built 2026-12-06)
- Tauri app, open an iPhone photo (HEIC or JPEG), zoom and pan
- Brightness, contrast and saturation with live sliders
- Export as PNG or JPEG
- **Risk checks passed:** WebGPU works in the WKWebView. A 48 MP HEIC decodes in about 150 ms, and a full re-render per slider step takes about 16 ms (60 fps).
- **Known slow spot:** encoding 48 MP takes 2 s for PNG and 4 s for JPEG. A 3000×3000 cover is much faster. If it bothers me, switch to macOS ImageIO or a faster JPEG crate.
- **Known shortcut:** iPhone photos are Display P3 but get converted to sRGB on load. Wide-gamut color can come later.

### 🛴 Scooter: "Red Cedar, minus the text" (done 2026-12-06)
- Undo and redo, hold `\` to compare with the original
- Crop (Free, Original, Square), rotate 90°, straighten, export size
- Exposure, white balance, shadows and highlights, blur, curves
- Changed from the original plan: no add/reorder UI for adjustments, since every layer carries a fixed list. The eyedropper moved to the bike stage.

### 🚲 Bike: "Monolith" (done 2026-12-07)
- **Layers foundation (done):** a layer tree where every layer and group has its own adjustments, opacity, blend mode and visibility, and "Whole image" is the root group. Group and ungroup, drag to reorder, a new blank canvas (⌘N). This replaced Affinity-style adjustment layers. Groups give the same control with a simpler model (see the decision below).
- Drop or Place (⌘⇧O) images as layers. The move tool (V) moves, scales, rotates and flips any layer, text included. ⌘J duplicates (for the echo effect).
- Text layers (T): any installed font (including ones the canvas can't load natively), exact tracking, line height, solid or gradient fill. Scaling changes the font size, so text stays sharp.
- The full set of 25 blend modes, checked against the W3C formulas. Eyedropper (I) with a hover loupe, and a foreground colour.
- Save and open projects (`.imglab`: a zip of the document and the original image bytes), with an unsaved-changes dot and prompts.
- CI on every pull request: type-check, unit tests, rustfmt, clippy.

### 🛵 Between stages: layout, type and effects
- **Snapping:** while moving or scaling, a layer's edges and centres snap to the canvas's and to other layers', with guide lines. Rotation snaps gently to 0° and 90°. Hold ⌘ to skip snapping for a drag; a toolbar toggle turns it off.
- **Open fonts:** browse open-licensed fonts (Google Fonts and the like) in the font picker, previewed in your own text, with live preview on the cover. A picked font is cached for imglab and embedded in projects that use it. Optionally install it for all apps.
- **Layer effects:** drop shadow, outer and inner glow, inner shadow, outline and colour or gradient overlay, on any layer or group, not just text. They're computed in canvas space, so they extend past the layer and keep their angle when it rotates. Each has its own opacity and blend mode. No bevel: not needed. First the pipeline plus drop shadow, then the others in parallel.

**Decision: groups instead of adjustment layers.** An adjustment layer that affects everything below it is the same as a group around those layers with the adjustment on the group. What we give up: in Photoshop each adjustment has its own opacity, blend mode and mask (per-adjustment opacity and blend can be added later; masks come with the motorbike stage), and changing scope is one drag rather than regrouping. Blend modes inside a group only blend with the group's other contents. A "pass-through" group option would fix that if it ever matters.

### 🏍️ Motorbike: "The Sum" and "Normal Folk"
- Brush and eraser (pressure-sensitive later)
- Layer masks: paint on a mask, mask from a selection
- Selections: rectangle, ellipse, freehand lasso
- Subject cutout (Apple Vision) and color-to-alpha (removes paper from a drawing)
- Levels and threshold for cleaning up ink drawings

### 🚗 Car
- Vector shapes and a pen tool (Bézier paths)
- Text on a path
- Liquify, perspective and mesh warp
- Smart selection: magic wand, then refine edge
- Animation: onion-skin view, "export each layer as a frame", slices
- Painterly and texture filters

## Decisions
- **Animation export:** PNG frames first. GIF comes later, as a small encoder on top of the same frames.
- **Pressure input:** no tablet for now. The brush is mouse-first, with pressure support kept possible but not built.
