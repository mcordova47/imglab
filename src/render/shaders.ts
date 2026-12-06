import { numberParams, type OpDef } from "../ops/types";

const COLOR_FNS = /* wgsl */ `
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

/** One pass's full shader: prelude, numeric param accessors, the pass's `apply`, main. */
export function opShader(def: OpDef, wgsl: string = def.wgsl!): string {
  const accessors = numberParams(def)
    .map((p, i) => `fn p_${p.key}() -> f32 { return P[${i >> 2}][${i & 3}]; }`)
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

/** Linear working texture → sRGB-encoded 8-bit, for export. */
export const ENCODE_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
${COLOR_FNS}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(src)))) { return; }
  let c = clamp(textureLoad(src, px, 0), vec4f(0.0), vec4f(1.0));
  textureStore(dst, px, vec4f(to_srgb(c.rgb), c.a));
}
`;

const FULLSCREEN_VS = /* wgsl */ `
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
 * Draws the working texture into the canvas with the current view (zoom/pan).
 * View uniform layout (12 floats): canvas.xy, image.xy, center.xy, scale, pad, bg.rgba
 */
export const DISPLAY_SHADER = /* wgsl */ `
struct View {
  canvas: vec2f,
  image: vec2f,
  center: vec2f,
  scale: f32,
  _pad: f32,
  bg: vec4f,
};
@group(0) @binding(0) var tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> v: View;
${COLOR_FNS}
${FULLSCREEN_VS}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let img = (pos.xy - v.canvas * 0.5) / v.scale + v.center;
  let uv = img / v.image;
  let c = textureSample(tex, samp, uv);
  let inside = all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
  let rgb = to_srgb(clamp(c.rgb, vec3f(0.0), vec3f(1.0)));
  return vec4f(select(v.bg.rgb, rgb, inside), 1.0);
}
`;
