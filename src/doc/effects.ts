import { findEffect } from "../effects/registry";
import type { EffectParamValue } from "../effects/types";
import type { Document } from "./document";
import { findLayer, newUid, updateLayer, type Effect, type GroupLayer, type Layer } from "./layers";

/**
 * Pure edits of layer effects (see `Effect` in layers.ts and src/effects/).
 * Each returns `doc` unchanged when nothing changes, so a no-op isn't an undo step.
 */

/** A new effect of `kind` with the kind's defaults, switched on. */
export function createEffect(kind: string): Effect {
  const def = findEffect(kind);
  if (!def) throw new Error(`unknown effect "${kind}"`);
  return {
    id: newUid("fx"),
    kind,
    enabled: true,
    opacity: def.opacity,
    blend: def.blend,
    params: Object.fromEntries(def.params.map((p) => [p.key, p.default])),
  };
}

function editEffects(doc: Document, layerId: string, fn: (effects: readonly Effect[]) => readonly Effect[]): Document {
  const layer = findLayer(doc.root, layerId);
  if (!layer) return doc;
  const effects = fn(layer.effects);
  if (effects === layer.effects) return doc;
  return { ...doc, root: updateLayer(doc.root, layerId, (l) => ({ ...l, effects })) };
}

/** Add an effect to a layer (returns the document and the new effect's id). */
export function addEffect(doc: Document, layerId: string, kind: string): { doc: Document; id: string } {
  const effect = createEffect(kind);
  return { doc: editEffects(doc, layerId, (fx) => [...fx, effect]), id: effect.id };
}

export function removeEffect(doc: Document, layerId: string, effectId: string): Document {
  return editEffects(doc, layerId, (fx) => (fx.some((e) => e.id === effectId) ? fx.filter((e) => e.id !== effectId) : fx));
}

export type EffectProps = Partial<Pick<Effect, "enabled" | "opacity" | "blend">>;

/** Change an effect's opacity, blend mode or on/off, and/or some of its params. */
export function updateEffect(
  doc: Document,
  layerId: string,
  effectId: string,
  props: EffectProps,
  params: Readonly<Record<string, EffectParamValue>> = {},
): Document {
  return editEffects(doc, layerId, (fx) => {
    const i = fx.findIndex((e) => e.id === effectId);
    if (i < 0) return fx;
    const e = fx[i];
    const propsChanged = (Object.keys(props) as (keyof EffectProps)[]).some((k) => props[k] !== e[k]);
    const paramsChanged = Object.keys(params).some((k) => params[k] !== e.params[k]);
    if (!propsChanged && !paramsChanged) return fx;
    const next: Effect = { ...e, ...props, params: paramsChanged ? { ...e.params, ...params } : e.params };
    return [...fx.slice(0, i), next, ...fx.slice(i + 1)];
  });
}

/**
 * Switch the layer's effect of `kind` on or off: the checkbox in the Effects
 * section. Switching on a kind the layer doesn't have yet adds one with defaults;
 * switching off keeps its settings.
 */
export function setEffectKindEnabled(doc: Document, layerId: string, kind: string, enabled: boolean): Document {
  const layer = findLayer(doc.root, layerId);
  if (!layer) return doc;
  const existing = layer.effects.find((e) => e.kind === kind);
  if (existing) return updateEffect(doc, layerId, existing.id, { enabled });
  return enabled ? addEffect(doc, layerId, kind).doc : doc;
}

/**
 * Give every layer an `effects` list (older documents and projects have none).
 * Returns `root` itself if nothing was missing.
 */
export function normalizeEffects(root: GroupLayer): GroupLayer {
  const visit = (l: Layer): Layer => {
    const withFx = Array.isArray(l.effects) ? l : { ...l, effects: [] };
    if (withFx.kind !== "group") return withFx;
    const children = withFx.children.map(visit);
    const same = children.every((c, i) => c === withFx.children[i]);
    return same ? withFx : { ...withFx, children };
  };
  return visit(root) as GroupLayer;
}
