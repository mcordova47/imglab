import { isColorParam, uniformSlots, type OpDef } from "../ops/types";
import { blendFnWgsl } from "./blendModes";

export const COLOR_FNS = /* wgsl */ `
fn to_linear(s: vec3f) -> vec3f {
  return select(pow((s + 0.055) / 1.055, vec3f(2.4)), s / 12.92, s <= vec3f(0.04045));
}
fn to_srgb(l: vec3f) -> vec3f {
  return select(1.055 * pow(l, vec3f(1.0 / 2.4)) - 0.055, l * 12.92, l <= vec3f(0.0031308));
}
fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
`;

/**
 * Shared by every op: one input texture, one param block, one output texture, and
 * a curve lookup table (N×1 RGBA: R, G, B curves, master in A; identity by default).
 */
const OP_PRELUDE = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> P: array<vec4f, 4>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var curve_lut: texture_2d<f32>;
${COLOR_FNS}
fn size() -> vec2i { return vec2i(textureDimensions(src)); }
fn out_size() -> vec2i { return vec2i(textureDimensions(dst)); }
fn load(px: vec2i) -> vec4f { return textureLoad(src, clamp(px, vec2i(0), size() - 1), 0); }
// The four curves at x (clamped to 0..1), interpolating linearly between LUT entries.
fn curve_lookup(x: f32) -> vec4f {
  let last = f32(textureDimensions(curve_lut).x - 1u);
  let f = clamp(x, 0.0, 1.0) * last;
  let i = u32(floor(f));
  let j = min(i + 1u, u32(last));
  return mix(textureLoad(curve_lut, vec2u(i, 0u), 0), textureLoad(curve_lut, vec2u(j, 0u), 0), f - floor(f));
}
// Applies the per-channel curves, then the master curve, to a color in 0..1.
fn curve(c: vec3f) -> vec3f {
  let r = curve_lookup(c.r).r;
  let g = curve_lookup(c.g).g;
  let b = curve_lookup(c.b).b;
  return vec3f(curve_lookup(r).a, curve_lookup(g).a, curve_lookup(b).a);
}
`;

const OP_MAIN = /* wgsl */ `
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= out_size())) { return; }
  textureStore(dst, px, apply(px));
}
`;

/** One float of the param block. */
const slot = (i: number) => `P[${i >> 2}][${i & 3}]`;

/** One pass's full shader: prelude, param accessors, the pass's `apply`, main. */
export function opShader(def: OpDef, wgsl: string = def.wgsl!): string {
  const accessors = uniformSlots(def)
    .map(({ param: p, offset: i }) =>
      isColorParam(p)
        ? `fn p_${p.key}() -> vec3f { return vec3f(${slot(i)}, ${slot(i + 1)}, ${slot(i + 2)}); }`
        : `fn p_${p.key}() -> f32 { return ${slot(i)}; }`,
    )
    .join("\n");
  return `${OP_PRELUDE}\n${accessors}\n${wgsl}\n${OP_MAIN}`;
}

/** sRGB-encoded 8-bit source → linear f16 working texture. */
export const IMPORT_SHADER = opShader({
  id: "__import",
  name: "import",
  params: [],
  wgsl: `fn apply(px: vec2i) -> vec4f { let c = load(px); return vec4f(to_linear(c.rgb), c.a); }`,
});

/** Bilinear read of mip `level` at a continuous pixel position (centres at +0.5), clamped to the edges. */
const BILINEAR_FN = /* wgsl */ `
fn bilinear(t: texture_2d<f32>, p: vec2f, level: i32) -> vec4f {
  let q = p - 0.5;
  let i = vec2i(floor(q));
  let f = q - floor(q);
  let m = vec2i(textureDimensions(t, level)) - 1;
  let a = textureLoad(t, clamp(i, vec2i(0), m), level);
  let b = textureLoad(t, clamp(i + vec2i(1, 0), vec2i(0), m), level);
  let c = textureLoad(t, clamp(i + vec2i(0, 1), vec2i(0), m), level);
  let d = textureLoad(t, clamp(i + vec2i(1, 1), vec2i(0), m), level);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
`;

/**
 * The output transform for export: crop, quarter turns, straighten and resize,
 * applied to the linear working texture, encoded as sRGB 8-bit.
 *
 * Each output pixel is the average of taps × taps bilinear reads spread evenly over
 * its footprint in the source (a box filter, in linear light), read from mip `level`
 * when shrinking a lot. At 1:1 there's one tap at the pixel centre; on an
 * unrotated crop that lands exactly on a source pixel centre, so pixels are copied
 * unchanged.
 * Uniform: m = (a, b, c, d), t = (e, f): src = m.xy·u + m.zw·v + t (level-0 pixels).
 */
export const OUTPUT_SHADER = /* wgsl */ `
struct Out { m: vec4f, t: vec2f, taps: f32, level: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> o: Out;
${COLOR_FNS}
${BILINEAR_FN}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(dst)))) { return; }
  let n = i32(o.taps);
  let level = i32(o.level);
  let to_level = 1.0 / exp2(o.level);
  var sum = vec4f(0.0);
  for (var j = 0; j < n; j++) {
    for (var i = 0; i < n; i++) {
      let u = vec2f(px) + (vec2f(f32(i), f32(j)) + 0.5) / o.taps;
      let p = o.m.xy * u.x + o.m.zw * u.y + o.t;
      sum += bilinear(src, p * to_level, level);
    }
  }
  let c = clamp(sum / f32(n * n), vec4f(0.0), vec4f(1.0));
  textureStore(dst, px, vec4f(to_srgb(c.rgb), c.a));
}
`;

/**
 * `composite(below, layer, mode)`: one straight-alpha colour over another with a
 * blend mode, following the W3C compositing model (colours blended in
 * sRGB-encoded space). Inputs and output are linear.
 */
export const COMPOSITE_FN = /* wgsl */ `
${blendFnWgsl()}
fn composite(b: vec4f, s: vec4f, mode: i32) -> vec4f {
  if (s.a <= 0.0) { return b; }
  let cb = to_srgb(max(b.rgb, vec3f(0.0)));
  let cs = to_srgb(max(s.rgb, vec3f(0.0)));
  let mixed = (1.0 - b.a) * cs + b.a * blend_fn(cb, cs, mode);
  let ao = s.a + b.a * (1.0 - s.a);
  let co = s.a * mixed + b.a * (1.0 - s.a) * cb;
  return vec4f(to_linear(co / ao), ao);
}
`;

/**
 * Composites one layer onto the group's result so far ("below"), writing a new
 * result. The layer is placed by an affine map from canvas pixels to layer pixels
 * (`m`, `t`); with `exact` set (whole-pixel offset, no scaling or rotation) it's
 * copied without filtering, otherwise sampled from mip `lod` with antialiased
 * edges. Then opacity, then the blend mode, following the W3C compositing model
 * (straight alpha; colours blended in sRGB-encoded space).
 * Uniform (16 floats): m.abcd, t.ef, layer size, opacity, mode, lod, exact, edge,
 * mask, mask_base, mask_invert.
 * `edge` is canvas pixels per layer pixel, for the antialiased edge width.
 *
 * A layer mask (see LayerMask in src/doc/layers.ts) multiplies the layer's alpha
 * at canvas pixel px: `mask` 0 = none, 1 = only its starting state `mask_base`
 * (no ops drawn yet), 2 = `mask_tex`, the ops drawn over that state (RGBA, read
 * as sRGB grey; transparent shows the starting state). `mask_invert` swaps it.
 */
export const COMPOSITE_SHADER = /* wgsl */ `
struct C {
  m: vec4f,
  t: vec2f,
  layer_size: vec2f,
  opacity: f32,
  mode: f32,
  lod: f32,
  exact: f32,
  edge: f32,
  mask: f32,
  mask_base: f32,
  mask_invert: f32,
};
@group(0) @binding(0) var below: texture_2d<f32>;
@group(0) @binding(1) var layer: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<uniform> c: C;
@group(0) @binding(5) var mask_tex: texture_2d<f32>;
${COLOR_FNS}
${COMPOSITE_FN}
fn mask_value(px: vec2i) -> f32 {
  var m = c.mask_base;
  if (c.mask > 1.5) {
    let t = textureLoad(mask_tex, px, 0);
    m = mix(m, clamp(to_srgb(vec3f(luma(max(t.rgb, vec3f(0.0))))).x, 0.0, 1.0), clamp(t.a, 0.0, 1.0));
  }
  return select(m, 1.0 - m, c.mask_invert > 0.5);
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(dst)))) { return; }
  let b = textureLoad(below, px, 0);
  let p = vec2f(px) + 0.5;
  let q = c.m.xy * p.x + c.m.zw * p.y + c.t;
  var s: vec4f;
  if (c.exact > 0.5) {
    let i = vec2i(floor(q));
    let size = vec2i(c.layer_size);
    let inside = all(i >= vec2i(0)) && all(i < size);
    s = select(vec4f(0.0), textureLoad(layer, clamp(i, vec2i(0), size - 1), 0), inside);
  } else {
    s = textureSampleLevel(layer, samp, q / c.layer_size, c.lod);
    let d = min(q, c.layer_size - q);
    s.a *= clamp(min(d.x, d.y) * c.edge + 0.5, 0.0, 1.0);
  }
  s.a *= c.opacity;
  if (c.mask > 0.5) { s.a *= mask_value(px); }
  textureStore(dst, px, composite(b, s, i32(c.mode)));
}
`;

/**
 * Draws one layer effect (see src/effects/types.ts): the effect's mask, from its
 * shape (the layer's placed alpha, blurred, in `.a`), read `offset` canvas pixels
 * back, optionally inverted, then spread; filled with `color` at `color.a` × mask.
 *
 * - behind (`inside` 0): composited over `below`, the group's result so far, with
 *   the effect's blend mode.
 * - inside (`inside` 1): `below` is the layer's own pixels (in canvas space). The
 *   fill is blended onto them as if they were opaque, and the layer's alpha is
 *   kept, so the effect is clipped to the layer.
 *
 * Uniform (12 floats): color.rgba (linear rgb, opacity), offset.xy, spread, invert,
 * mode, inside, pad×2.
 */
export const EFFECT_SHADER = /* wgsl */ `
struct E {
  color: vec4f,
  offset: vec2f,
  spread: f32,
  invert: f32,
  mode: f32,
  inside: f32,
  // 0: flat colour; 1: linear gradient; 2: radial (see GradientFill in src/effects/types.ts).
  gradient: f32,
  // Gradient stops, sRGB with straight alpha.
  stop0: vec4f,
  stop1: vec4f,
  // In canvas px: the gradient's centre, and its axis divided by its length
  // (linear: t = dot(p - centre, axis) + 0.5; radial: t = length(p - centre) * axis.x).
  centre: vec2f,
  axis: vec2f,
};
@group(0) @binding(0) var below: texture_2d<f32>;
@group(0) @binding(1) var shape: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> e: E;
${COLOR_FNS}
${BILINEAR_FN}
${COMPOSITE_FN}
fn fill_color(px: vec2i) -> vec4f {
  if (e.gradient < 0.5) { return e.color; }
  let d = vec2f(px) + 0.5 - e.centre;
  let t = clamp(select(dot(d, e.axis) + 0.5, length(d) * e.axis.x, e.gradient > 1.5), 0.0, 1.0);
  let c = mix(e.stop0, e.stop1, t);
  return vec4f(to_linear(c.rgb), c.a * e.color.a);
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(dst)))) { return; }
  let b = textureLoad(below, px, 0);
  var a = clamp(bilinear(shape, vec2f(px) + 0.5 - e.offset, 0).a, 0.0, 1.0);
  if (e.invert > 0.5) { a = 1.0 - a; }
  let m = clamp(a / max(1.0 - e.spread, 1e-4), 0.0, 1.0);
  let c = fill_color(px);
  let fill = vec4f(c.rgb, c.a * m);
  if (e.inside > 0.5) {
    if (b.a <= 0.0) { textureStore(dst, px, b); return; }
    textureStore(dst, px, vec4f(composite(vec4f(b.rgb, 1.0), fill, i32(e.mode)).rgb, b.a));
  } else {
    textureStore(dst, px, composite(b, fill, i32(e.mode)));
  }
}
`;

export const FULLSCREEN_VS = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
`;

/** Downsamples one mip level into the next (2×2 box filter via one bilinear tap). */
export const MIP_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
${FULLSCREEN_VS}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureSampleLevel(src, samp, pos.xy * 2.0 / vec2f(textureDimensions(src)), 0.0);
}
`;

/**
 * Draws the working texture into the canvas with the current view (zoom/pan) and
 * output transform (crop/rotation). The view is in output coordinates; `m`/`t` map
 * output → canvas pixels. With `clip` 0, the image beyond the output rect shows too.
 * Transparency shows as a checkerboard.
 * View uniform layout (20 floats):
 *   canvas.xy, output.xy, center.xy, scale, clip, bg.rgba, m.abcd, t.ef, source.xy
 */
export const DISPLAY_SHADER = /* wgsl */ `
struct View {
  canvas: vec2f,
  output: vec2f,
  center: vec2f,
  scale: f32,
  clip: f32,
  bg: vec4f,
  m: vec4f,
  t: vec2f,
  source: vec2f,
};
@group(0) @binding(0) var tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> v: View;
${COLOR_FNS}
${FULLSCREEN_VS}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let out = (pos.xy - v.canvas * 0.5) / v.scale + v.center;
  let uv = (v.m.xy * out.x + v.m.zw * out.y + v.t) / v.source;
  let c = textureSample(tex, samp, uv);
  let in_source = all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
  let in_output = all(out >= vec2f(0.0)) && all(out <= v.output);
  let inside = in_source && (in_output || v.clip == 0.0);
  let rgb = to_srgb(clamp(c.rgb, vec3f(0.0), vec3f(1.0)));
  // Transparent areas show a checkerboard.
  let cell = vec2i(floor(pos.xy / 10.0));
  let checker = select(0.62, 0.78, ((cell.x + cell.y) & 1) == 0);
  let shown = mix(vec3f(checker), rgb, clamp(c.a, 0.0, 1.0));
  return vec4f(select(v.bg.rgb, shown, inside), 1.0);
}
`;
