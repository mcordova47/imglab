# How imglab works

A short tour of the ideas behind imglab. Once these click, the rest of the app follows. If you know Affinity or Photoshop, most of it will feel familiar; the differences are called out.

## 1. Nothing touches your photos

Everything you do is a **setting**, not a change to pixels. Your original photos are kept exactly as they were. Adjustments, crops, masks, even erasing a photo, can all be changed or undone later. That's why there's no "Apply" step anywhere, and why ⌘Z can always take things back.

## 2. The document: canvas, layers and "Whole image"

A document is a **canvas** (for example 3000×3000 for a cover) with **layers** stacked on it. The Layers panel shows them top to bottom, like the stack on your screen.

- **Whole image** is the top row and is always there. It's the finished picture: anything you set on it applies to everything.
- **Photo layers:** open a photo (⌘O), or drop or Place (⌘⇧O) more onto a document.
- **Text layers:** made with the Text tool (T).
- **Paint layers:** transparent layers you paint on (⌘⇧N, or the brush makes one for you).
- **Groups:** select layers and press ⌘G. A group is a folder whose settings apply to everything inside it.

Click a row to select it; ⌘-click or Shift-click to select several. Drag rows to reorder, or drop onto a group to move a layer into it. The eye hides a layer. Double-click a name to rename it.

## 3. What each kind of setting does

Every layer, group and the Whole image has the same four kinds of settings. The sidebar shows them for whatever is selected.

| Setting | What it does | Examples |
|---|---|---|
| **Adjustments** | Change the layer's own colours and tones | Exposure, Brightness, Contrast, Levels, Curves, Shadows & Highlights, White balance, Saturation, Blur, Threshold, Invert, Colour to alpha |
| **Effects** | Add something around or inside the layer's shape | Drop shadow, Outer glow, Inner shadow, Inner glow, Outline, Colour overlay, Gradient overlay |
| **Opacity and Blend** | How the layer mixes with what's underneath | 50% opacity; Multiply, Screen, Overlay, Soft Light… |
| **Mask** | *Where* the layer shows | Cut out a figure, fade an edge, show a photo only inside a shape |

**Which layer gets the setting matters:**
- Settings on a **photo** affect only that photo.
- Settings on a **group** affect the group as a whole: everything inside, combined.
- Settings on **Whole image** affect the finished picture.

So to warm up a whole cover, use Whole image. To grade just the texture, select the texture layer.

**Adjustments** are folded away until you use them; a blue dot marks the ones you've changed. Hover over a header to reset it. Hold **\\** to see the picture without any adjustments, and let go to return.

**This is the main difference from Affinity:** there are no separate "adjustment layers". Instead, each layer carries its own adjustments, and groups carry adjustments for everything inside them. An Affinity adjustment layer that affects everything below it is the same as putting those layers in a group and adjusting the group.

## 4. Masks

A mask decides where a layer is visible. **White shows, black hides, and grey is in between,** so edges can be soft.

- **Add one:** select a layer, then use **Add mask** on the Mask line under Opacity and Blend.
- **Paint on it:** click the small **mask badge** on the layer's row, so it's outlined. Brush and fills now go into the mask: paint black to hide and white to show. **X** swaps black and white while you're painting a mask. Click the row itself to go back to painting the layer.
- **From a selection:** draw a selection, then **From selection** on the Mask line. The layer shows only inside it.
- **Remove background:** on a photo layer, finds the subject (on your Mac, nothing is uploaded) and makes the mask for you. Refine it afterwards with the brush.
- **See the mask:** ⌥-click the badge to view it in black and white; click again to return.
- **Masks move with their layer.** Cut out a figure, then move, scale, rotate or flip it freely.

**Not yet possible:** using a mask to apply *adjustments* to only part of a layer, for example blurring only the background of one photo. For now: duplicate the layer (⌘J), adjust the copy, and mask the copy. Proper adjustment masks are planned.

## 5. Painting

- **Brush (B)** and **Eraser (E).** The strip at the top sets size, hardness (soft to crisp edge) and opacity. **[ ]** change the size, and **Shift [ ]** the hardness. **Shift-click** draws a straight line from your last stroke.
- **Stabilizer:** turn it on in the strip for smooth lines. **Rope** makes the brush trail the pointer on an invisible string; **Window** averages your movement. Strength sets how much.
- Painting on a photo or text automatically makes a **paint layer** above it, so the photo itself is never painted on.
- The **eraser on a photo** hides it through its mask rather than destroying anything, so you can bring it back by painting the mask white.
- Colour comes from the **foreground swatch** in the toolbar. The **Eyedropper (I)** picks a colour from the canvas: hover to preview, click to pick.

## 6. Selections

- **Marquee (M)** draws rectangles or ellipses (**Shift+M** switches). **Lasso (L)** draws freehand.
- **Shift** adds to the selection, **⌥** subtracts. **Shift while dragging** makes a square or circle.
- **⌘A** selects all, **⌘D** deselects, **⌘⇧I** inverts. **Esc** also deselects while Marquee or Lasso is active.
- **With a selection you can:**
  - **Delete** the selected area (on a photo this hides it through the mask)
  - **⌥Delete** to fill it with the foreground colour
  - **Mask from selection**
  - **copy, cut and paste** it (section 8)

A selection is a temporary tool, not part of the picture: it isn't saved, and ⌘Z doesn't undo it. Its edges are smooth but sharp; **feathered (soft) selections aren't available yet.**

## 7. Moving and arranging

- **Move (V):** click a layer on the canvas to select it.
  - **Drag** to move it.
  - **Corners** scale; Shift frees the proportions.
  - **Edges** stretch; Shift keeps the proportions.
  - **Just outside a corner** rotates; Shift snaps to 15°.
  - **Arrow keys** nudge it (Shift for 10 px).
- **Snapping:** edges and centres snap to the canvas and to other layers, and magenta lines show what lined up. Hold **⌘** to skip snapping for one drag. The **magnet** in the toolbar, or **⌘;**, turns it off.
- **Several layers:**
  - **Shift-click** them on the canvas, or drag a box on empty canvas to select those inside it (⌥ also catches ones it touches).
  - They move, scale and rotate together.
  - The strip's **align** and **distribute** buttons line them up or space them evenly.
- **⌘J** duplicates; **Flip** and **Reset** are in the strip.
- **Text** scales by font size, so it stays sharp.

## 8. Copy, cut and paste

- **With a selection:**
  - **⌘C** copies that area of the layer.
  - **⌘⇧C** copies everything you see.
  - **⌘X** cuts.
- **Without a selection,** ⌘C/⌘X copy or cut the selected **layers**, settings and all, even into another document.
- **⌘V** pastes as a new layer at the spot it came from, and **⌘⇧V** pastes in place exactly.
- **Other apps:** images copied in other apps paste in as new layers, and what you copy in imglab pastes into other apps.

## 9. Text

- **Text (T):** click to type. Click existing text, or double-click it with the Move tool, to edit it.
- The **Text** section sets the font, weight, size, **tracking** (letter spacing), line height, alignment, and a solid or gradient fill.
- **Open fonts:** the font picker's second tab browses about 2,000 free fonts. Hover one to see your text in it on the cover; click to download and use it. Projects keep the fonts they use, so they open the same on another Mac.

## 10. Crop, export and saving

- **Crop (C):** Free, Original or Square, plus 90° turns and straighten. **Return** applies, **Esc** cancels. The full picture is kept, so you can loosen a crop later.
- **Export (⌘E):** pick the size (original, long edge or exact), then JPEG or PNG. Transparent areas become white in a JPEG.
- **Save (⌘S):** saves an `.imglab` file containing everything: your original photos, fonts, layers and settings. A **•** after the name means unsaved changes.

## 11. Recipes

**Echo text (Monolith)**
1. Add your text.
2. ⌘J to duplicate, then nudge the copy down with the arrow keys.
3. Lower the copy's opacity.
4. Repeat, lowering the opacity each time.
5. Select them all and use **distribute** to even out the spacing.

**Cutout collage (The Sum)**
1. Place each photo (⌘⇧O).
2. On each figure: **Remove background**, then refine the mask with the brush.
3. Arrange with the Move tool; masks follow.
4. Add a **Drop shadow** to the figures, and a texture on top with **Multiply** or **Overlay**.
5. Grade everything on **Whole image**.

**Ink drawing off paper (Normal Folk)**
1. Open the iPhone photo of the drawing.
2. Use **Levels** to make the paper white and the ink black, then **Threshold** with a little softness for crisp lines.
3. Use **Colour to alpha** (pick the paper colour with its pipette) to make the paper transparent.
4. Place it over your background.

## 12. Shortcuts

| Keys | Action |
|---|---|
| ⌘N / ⌘O / ⌘⇧O | New / Open / Place an image as a layer |
| ⌘S / ⌘⇧S / ⌘E | Save / Save As / Export |
| ⌘Z / ⌘⇧Z | Undo / Redo |
| \\ (hold) | Show without adjustments |
| ⌘0 / ⌘1 | Fit / 100% |
| H V C T B E I M L | Hand, Move, Crop, Text, Brush, Eraser, Eyedropper, Marquee, Lasso |
| ⌘G / ⌘⇧G | Group / Ungroup |
| ⌘J | Duplicate |
| ⌘⇧N | New paint layer |
| Delete | Delete layer (or the selected area, when there's a selection) |
| ⌘A / ⌘D / ⌘⇧I | Select all / Deselect / Invert selection |
| ⌥Delete | Fill selection |
| ⌘C / ⌘⇧C / ⌘X / ⌘V / ⌘⇧V | Copy / Copy merged / Cut / Paste / Paste in place |
| ⌘; | Snapping on or off |
| [ ] / Shift [ ] | Brush size / hardness |
| X | Swap black and white (painting a mask) |

## 13. Not there yet

- **Adjustments on only part of a layer:** use the duplicate-and-mask approach in section 4 for now.
- **Feathered (soft-edged) selections,** and a feather slider on masks.
- **Locking layers,** so a box-select can start over a full-canvas background.
- **Shapes and a pen tool, text on a path, liquify and warp,** and the other "car stage" items in [PLAN.md](../PLAN.md).
