// src/app/paintTarget.ts
import { Observable } from "./observable";
/** Where brush strokes and selection fills go: a layer's own pixels or its mask. Null means "the focused layer". */
export interface PaintTarget { layerId: string; mask: boolean }
export const paintTarget = new Observable<PaintTarget | null>(null);
