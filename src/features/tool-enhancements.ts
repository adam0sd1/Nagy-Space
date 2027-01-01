import { rnd, uid } from '../core/dom';
import { bump, dropToScene, elBox } from '../core/scene';
import { api, canStudentEditElement, lastAppState } from '../core/state';
import { uiPrefs } from '../core/storage';
import type { NbAppState, NbElement } from '../types/board';

/**
 * Tool enhancements layered over the native Excalidraw tools:
 *  - Eraser: hover ring in both modes; 'partial' mode intercepts the pointer
 *    and clips freedraw points inside the eraser radius, splitting strokes
 *    into segment elements. Other element types are untouched in partial mode.
 *  - Laser: pointer-events:none overlay (dot / fading trail / spotlight).
 *    The native laser is never blocked, so realtime sync keeps working.
 *  - Pen: captures pointer pressure while drawing freedraw; once a stroke is
 *    finalized it is Chaikin-smoothed / pressure-scaled exactly once and
 *    stamped with customData.nbPen.
 */

const clamp = (v: number, min: number, max: number): number =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;

/** Eraser radius in scene units (uiPrefs.eraserSize is the diameter). */
const eraserRadius = (): number => clamp(uiPrefs.eraserSize ?? 24, 4, 200) / 2;
const laserSize = (): number => clamp(uiPrefs.laserSize ?? 14, 2, 80);
const laserFadeMs = (): number => clamp(uiPrefs.laserFadeMs ?? 900, 100, 5000);
const laserColor = (): string => uiPrefs.laserColor || '#ff3b3b';
const activeTool = (): string => lastAppState?.activeTool?.type || '';

function isCanvasTarget(e: PointerEvent): boolean {
  const t = e.target as Element | null;
  if (!t || typeof t.closest !== 'function') return false;
  if (!t.closest('#excal-root')) return false;
  if (
    t.closest(
      'button, input, textarea, select, a, .popover, .excalidraw-wysiwyg, ' +
        '.excalidraw__embeddable-container, .excalidraw-hyperlinkContainer, .sidebar, .Stats'
    )
  ) {
    return false;
  }
  return t.tagName === 'CANVAS' || !!t.closest('.excalidraw-container');
}

/* ------------------------------------------------------------------ */
/* Overlay DOM                                                         */
/* ------------------------------------------------------------------ */

let fxHost: HTMLDivElement | null = null;
let ringEl: HTMLDivElement | null = null;
let laserDotEl: HTMLDivElement | null = null;
let laserSpotEl: HTMLDivElement | null = null;
let trailCanvas: HTMLCanvasElement | null = null;
let trailCtx: CanvasRenderingContext2D | null = null;

let lastClient: { x: number; y: number; inside: boolean } | null = null;
let fxRaf = 0;

interface TrailPoint {
  x: number;
  y: number;
  t: number;
}
let trail: TrailPoint[] = [];
let trailRaf = 0;

function ensureFxHost(): void {
  if (fxHost && fxHost.isConnected) return;
  fxHost = document.createElement('div');
  fxHost.id = 'nb-tool-fx';
  fxHost.setAttribute('aria-hidden', 'true');

  laserSpotEl = document.createElement('div');
  laserSpotEl.className = 'nb-laser-spot';
  trailCanvas = document.createElement('canvas');
  trailCanvas.className = 'nb-laser-trail';
  laserDotEl = document.createElement('div');
  laserDotEl.className = 'nb-laser-dot';
  ringEl = document.createElement('div');
  ringEl.className = 'nb-eraser-ring';

  fxHost.append(laserSpotEl, trailCanvas, laserDotEl, ringEl);
  document.body.appendChild(fxHost);
  trailCtx = trailCanvas.getContext('2d');
  sizeTrailCanvas();
}

function sizeTrailCanvas(): void {
  if (!trailCanvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  trailCanvas.width = Math.round(window.innerWidth * dpr);
  trailCanvas.height = Math.round(window.innerHeight * dpr);
  trailCtx?.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function hideFx(): void {
  if (ringEl) ringEl.style.display = 'none';
  if (laserDotEl) laserDotEl.style.display = 'none';
  if (laserSpotEl) laserSpotEl.style.display = 'none';
  if (trail.length) {
    trail = [];
    trailCtx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }
}

/** Position ring / laser overlays from the last known pointer position. */
function renderFx(): void {
  if (!fxHost) return;
  const tool = activeTool();
  if (!lastClient?.inside || (tool !== 'eraser' && tool !== 'laser')) {
    hideFx();
    return;
  }
  const { x, y } = lastClient;
  const zoom = lastAppState?.zoom?.value || 1;

  if (ringEl) {
    if (tool === 'eraser') {
      const d = eraserRadius() * 2 * zoom;
      ringEl.style.display = 'block';
      ringEl.style.width = `${d}px`;
      ringEl.style.height = `${d}px`;
      ringEl.style.transform = `translate(${x - d / 2}px, ${y - d / 2}px)`;
      ringEl.classList.toggle('partial', uiPrefs.eraserMode === 'partial');
      scheduleRingHighlight();
    } else {
      ringEl.style.display = 'none';
    }
  }

  const mode = uiPrefs.laserMode || 'trail';
  const size = laserSize();
  const col = laserColor();

  if (laserDotEl) {
    if (tool === 'laser' && mode !== 'trail') {
      const d = mode === 'spotlight' ? Math.max(6, size * 0.6) : size;
      laserDotEl.style.display = 'block';
      laserDotEl.style.width = `${d}px`;
      laserDotEl.style.height = `${d}px`;
      laserDotEl.style.background = col;
      laserDotEl.style.boxShadow = `0 0 ${Math.max(8, d)}px ${col}, 0 0 3px #fff inset`;
      laserDotEl.style.transform = `translate(${x - d / 2}px, ${y - d / 2}px)`;
    } else {
      laserDotEl.style.display = 'none';
    }
  }

  if (laserSpotEl) {
    if (tool === 'laser' && mode === 'spotlight') {
      const r = Math.max(70, size * 7);
      laserSpotEl.style.display = 'block';
      laserSpotEl.style.background =
        `radial-gradient(circle ${r}px at ${x}px ${y}px, ` +
        `transparent 0, transparent ${Math.round(r * 0.68)}px, ` +
        `rgba(2,6,16,.58) ${r}px, rgba(2,6,16,.58) 100%)`;
    } else {
      laserSpotEl.style.display = 'none';
    }
  }

  if (tool !== 'laser' || mode !== 'trail') {
    if (trail.length) {
      trail = [];
      trailCtx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
    }
  }
}

function scheduleRenderFx(): void {
  if (fxRaf) return;
  fxRaf = requestAnimationFrame(() => {
    fxRaf = 0;
    renderFx();
  });
}

/* Laser trail -------------------------------------------------------- */

function drawTrail(): void {
  trailRaf = 0;
  if (!trailCtx || !trailCanvas) return;
  const now = performance.now();
  const fade = laserFadeMs();
  trail = trail.filter((p) => now - p.t < fade);
  trailCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  if (trail.length) {
    const col = laserColor();
    trailCtx.lineCap = 'round';
    trailCtx.lineJoin = 'round';
    trailCtx.strokeStyle = col;
    trailCtx.shadowColor = col;
    trailCtx.shadowBlur = Math.max(6, laserSize() * 0.9);
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1];
      const b = trail[i];
      const age = (now - b.t) / fade;
      trailCtx.globalAlpha = Math.max(0, 1 - age);
      trailCtx.lineWidth = Math.max(1.5, laserSize() * 0.55 * (1 - age * 0.55));
      trailCtx.beginPath();
      trailCtx.moveTo(a.x, a.y);
      trailCtx.lineTo(b.x, b.y);
      trailCtx.stroke();
    }
    const head = trail[trail.length - 1];
    trailCtx.globalAlpha = 1;
    trailCtx.fillStyle = col;
    trailCtx.beginPath();
    trailCtx.arc(head.x, head.y, Math.max(2.5, laserSize() * 0.34), 0, Math.PI * 2);
    trailCtx.fill();
    trailCtx.globalAlpha = 1;
    trailCtx.shadowBlur = 0;
    trailRaf = requestAnimationFrame(drawTrail);
  }
}

function pushTrailPoint(x: number, y: number): void {
  trail.push({ x, y, t: performance.now() });
  if (trail.length > 600) trail.splice(0, trail.length - 600);
  if (!trailRaf) trailRaf = requestAnimationFrame(drawTrail);
}

/* ------------------------------------------------------------------ */
/* Eraser geometry                                                     */
/* ------------------------------------------------------------------ */

function isErasableFreedraw(e: NbElement): boolean {
  return (
    e.type === 'freedraw' &&
    !e.isDeleted &&
    !e.locked &&
    !!e.points?.length &&
    canStudentEditElement(e)
  );
}

/** Absolute (scene) points, honouring element rotation about its centre. */
function absPoints(e: NbElement): number[][] {
  const pts = (e.points || []).map((p) => [e.x + p[0], e.y + p[1]]);
  const angle = e.angle || 0;
  if (!angle) return pts;
  const cx = e.x + (e.width || 0) / 2;
  const cy = e.y + (e.height || 0) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return pts.map(([px, py]) => {
    const dx = px - cx;
    const dy = py - cy;
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
  });
}

function distToSegment(px: number, py: number, a: number[], b: number[]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((px - a[0]) * dx + (py - a[1]) * dy) / len2, 0, 1) : 0;
  return Math.hypot(px - (a[0] + dx * t), py - (a[1] + dy * t));
}

let highlightRaf = 0;
function scheduleRingHighlight(): void {
  if (highlightRaf || !ringEl || !lastClient || !api) return;
  highlightRaf = requestAnimationFrame(() => {
    highlightRaf = 0;
    if (!ringEl || !lastClient || !api || activeTool() !== 'eraser') return;
    const r = eraserRadius();
    const c = dropToScene(lastClient.x, lastClient.y);
    let hit = false;
    for (const e of api.getSceneElements()) {
      if (!isErasableFreedraw(e)) continue;
      const box = elBox(e);
      const pad = r + Math.max(e.width || 0, e.height || 0) * (e.angle ? 0.75 : 0);
      if (c.x < box.x1 - pad || c.x > box.x2 + pad || c.y < box.y1 - pad || c.y > box.y2 + pad)
        continue;
      const pts = absPoints(e);
      for (let i = 0; i < pts.length && !hit; i++) {
        if (Math.hypot(pts[i][0] - c.x, pts[i][1] - c.y) <= r) hit = true;
        else if (i > 0 && distToSegment(c.x, c.y, pts[i - 1], pts[i]) <= r) hit = true;
      }
      if (hit) break;
    }
    ringEl.classList.toggle('hit', hit);
  });
}

/** Insert interpolated points so long segments clip cleanly at the circle. */
function densify(pts: number[][], step: number): number[][] {
  if (pts.length < 2) return pts.map((p) => [p[0], p[1]]);
  const out: number[][] = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const segs = Math.min(400, Math.max(1, Math.ceil(dist / step)));
    for (let s = 1; s <= segs; s++) {
      const t = s / segs;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * Build a segment element from a run of local points. Unrotated strokes get a
 * recomputed x/y/width/height with points relative to the new origin; rotated
 * strokes keep their frame (rotation pivot) and only subset the points.
 */
function segmentElement(src: NbElement, localPts: number[][], keepId: boolean): NbElement {
  const base: NbElement = {
    ...src,
    id: keepId ? src.id : uid(),
    seed: keepId ? src.seed : rnd(),
    boundElements: keepId ? src.boundElements : null,
    customData: src.customData ? { ...src.customData } : src.customData
  };
  if (src.angle) {
    base.points = localPts;
  } else {
    const abs = localPts.map((p) => [src.x + p[0], src.y + p[1]]);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of abs) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    base.x = minX;
    base.y = minY;
    base.width = Math.max(0.01, maxX - minX);
    base.height = Math.max(0.01, maxY - minY);
    base.points = abs.map(([px, py]) => [px - minX, py - minY]);
  }
  const out = bump(base);
  if (!keepId) out.version = 1;
  return out;
}

/**
 * Clip one freedraw element against eraser sample circles.
 * Returns replacement elements, or null when nothing was erased.
 */
function clipFreedraw(e: NbElement, samples: number[][], r: number): NbElement[] | null {
  const box = elBox(e);
  const pad = r + Math.max(e.width || 0, e.height || 0) * (e.angle ? 0.75 : 0);
  const near = samples.some(
    ([sx, sy]) => sx >= box.x1 - pad && sx <= box.x2 + pad && sy >= box.y1 - pad && sy <= box.y2 + pad
  );
  if (!near) return null;

  const local = densify(e.points || [], Math.max(2, r / 3));
  // Absolute position of each densified local point (rotation-aware).
  const probe: NbElement = { ...e, points: local };
  const abs = absPoints(probe);

  const kept: boolean[] = abs.map(
    ([px, py]) => !samples.some(([sx, sy]) => Math.hypot(px - sx, py - sy) <= r)
  );
  if (kept.every(Boolean)) return null;
  if (!kept.some(Boolean)) return [bump({ ...e, isDeleted: true })];

  const runs: number[][][] = [];
  let run: number[][] = [];
  for (let i = 0; i < local.length; i++) {
    if (kept[i]) run.push(local[i]);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);

  const segments = runs.filter((pts) => pts.length >= 2);
  if (!segments.length) return [bump({ ...e, isDeleted: true })];
  // First segment keeps the original id (stable for sync/layers); the rest
  // are clones with fresh ids.
  return segments.map((pts, i) => segmentElement(e, pts, i === 0));
}

/** Erase along the scene-space segment from->to. Returns true if changed. */
function eraseAlong(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  if (!api) return false;
  const r = eraserRadius();
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.min(64, Math.max(1, Math.ceil(dist / Math.max(2, r / 2))));
  const samples: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    samples.push([from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t]);
  }

  let changed = false;
  const next: NbElement[] = [];
  for (const e of api.getSceneElements()) {
    if (!isErasableFreedraw(e)) {
      next.push(e);
      continue;
    }
    const replacement = clipFreedraw(e, samples, r);
    if (!replacement) next.push(e);
    else {
      changed = true;
      next.push(...replacement);
    }
  }
  if (changed) api.updateScene({ elements: next, commitToHistory: false });
  return changed;
}

interface EraseDrag {
  pointerId: number;
  last: { x: number; y: number };
  changed: boolean;
  ac: AbortController;
}
let eraseDrag: EraseDrag | null = null;

function endEraseDrag(commit: boolean): void {
  if (!eraseDrag) return;
  const { changed, ac } = eraseDrag;
  eraseDrag = null;
  ac.abort();
  if (commit && changed && api) {
    // Single history entry for the whole drag; moves used commitToHistory:false.
    api.updateScene({ elements: api.getSceneElements(), commitToHistory: true });
  }
  scheduleRenderFx();
}

function onErasePointerDown(e: PointerEvent): void {
  if (!api || eraseDrag) return;
  if (activeTool() !== 'eraser' || uiPrefs.eraserMode !== 'partial') return;
  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if (lastAppState?.viewModeEnabled) return;
  if (!isCanvasTarget(e)) return;

  // Prevent the native whole-object eraser from ever seeing this stroke.
  e.preventDefault();
  e.stopPropagation();

  const start = dropToScene(e.clientX, e.clientY);
  const ac = new AbortController();
  eraseDrag = { pointerId: e.pointerId, last: start, changed: eraseAlong(start, start), ac };
  lastClient = { x: e.clientX, y: e.clientY, inside: true };
  scheduleRenderFx();

  window.addEventListener(
    'pointermove',
    (ev: PointerEvent) => {
      if (!eraseDrag || ev.pointerId !== eraseDrag.pointerId) return;
      ev.preventDefault();
      ev.stopPropagation();
      const cur = dropToScene(ev.clientX, ev.clientY);
      const moved = Math.hypot(cur.x - eraseDrag.last.x, cur.y - eraseDrag.last.y);
      if (moved >= Math.max(1, eraserRadius() / 4)) {
        if (eraseAlong(eraseDrag.last, cur)) eraseDrag.changed = true;
        eraseDrag.last = cur;
      }
      lastClient = { x: ev.clientX, y: ev.clientY, inside: true };
      scheduleRenderFx();
    },
    { capture: true, signal: ac.signal }
  );
  const finish = (ev: PointerEvent) => {
    if (!eraseDrag || ev.pointerId !== eraseDrag.pointerId) return;
    ev.preventDefault();
    ev.stopPropagation();
    // Final clip at the release point, then one history commit.
    const cur = dropToScene(ev.clientX, ev.clientY);
    if (eraseAlong(eraseDrag.last, cur)) eraseDrag.changed = true;
    endEraseDrag(true);
  };
  window.addEventListener('pointerup', finish, { capture: true, signal: ac.signal });
  window.addEventListener('pointercancel', finish, { capture: true, signal: ac.signal });
}

/* ------------------------------------------------------------------ */
/* Pen: pressure capture + smoothing                                   */
/* ------------------------------------------------------------------ */

interface PenSession {
  pointerId: number;
  pointerType: string;
  samples: number[];
}
let penSession: PenSession | null = null;
/** Completed local freedraw strokes awaiting their finalized element. */
const penStrokeQueue: Array<{ endAt: number; avgPressure: number | null }> = [];

function finishPenSession(): void {
  if (!penSession) return;
  const { pointerType, samples } = penSession;
  penSession = null;
  const usable = samples.filter((p) => p > 0);
  let avg: number | null = null;
  if (usable.length) {
    avg = usable.reduce((a, b) => a + b, 0) / usable.length;
    // Touch devices that only report 0/1 carry no real pressure signal.
    if (pointerType === 'touch' && usable.every((p) => p >= 0.99)) avg = null;
  }
  penStrokeQueue.push({ endAt: Date.now(), avgPressure: avg });
  if (penStrokeQueue.length > 8) penStrokeQueue.splice(0, penStrokeQueue.length - 8);
}

function chaikin(pts: number[][], smoothing: number): number[][] {
  let work = pts.map((p) => [p[0], p[1]]);
  if (work.length > 1500) {
    // Decimate very dense strokes first so iterations stay bounded.
    const dec: number[][] = [work[0]];
    for (let i = 1; i < work.length - 1; i++) {
      const last = dec[dec.length - 1];
      if (Math.hypot(work[i][0] - last[0], work[i][1] - last[1]) >= 1.5) dec.push(work[i]);
    }
    dec.push(work[work.length - 1]);
    work = dec;
  }
  const iterations = smoothing < 34 ? 1 : smoothing < 67 ? 2 : 3;
  const cut = 0.15 + 0.2 * (smoothing / 100); // 0.15 .. 0.35
  for (let it = 0; it < iterations && work.length >= 3; it++) {
    const out: number[][] = [work[0]];
    for (let i = 0; i < work.length - 1; i++) {
      const a = work[i];
      const b = work[i + 1];
      out.push([a[0] + (b[0] - a[0]) * cut, a[1] + (b[1] - a[1]) * cut]);
      out.push([a[0] + (b[0] - a[0]) * (1 - cut), a[1] + (b[1] - a[1]) * (1 - cut)]);
    }
    out.push(work[work.length - 1]);
    work = out;
  }
  return work;
}

const penKnownIds = new Set<string>();
let penSeeded = false;
const penTimers = new Set<ReturnType<typeof setTimeout>>();

export function seedToolEnhancements(elements: NbElement[]): void {
  penKnownIds.clear();
  for (const e of elements) {
    if (!e.isDeleted && e.type === 'freedraw') penKnownIds.add(e.id);
  }
  penSeeded = true;
}

function processPenStrokes(ids: Set<string>, avgPressure: number | null): void {
  if (!api) return;
  const smoothing = clamp(uiPrefs.penSmoothing ?? 0, 0, 100);
  const usePressure = !!uiPrefs.penPressure;
  const nibAngle = clamp(uiPrefs.nibAngle ?? 0, -180, 180);
  let changed = false;
  const next = api.getSceneElements().map((e) => {
    if (!ids.has(e.id) || e.isDeleted || e.type !== 'freedraw') return e;
    if (e.customData?.nbPen?.processed || !canStudentEditElement(e)) return e;
    changed = true;
    let out: NbElement = {
      ...e,
      customData: {
        ...(e.customData || {}),
        nbPen: {
          smoothing,
          pressure: usePressure ? avgPressure : null,
          nibAngle,
          processed: true
        }
      }
    };
    if (smoothing > 0 && e.points && e.points.length >= 3) {
      // Reuse the segment builder to recompute the frame for smoothed points.
      out = { ...segmentElement(out, chaikin(e.points, smoothing), true), customData: out.customData };
    }
    if (usePressure && avgPressure !== null) {
      const scale = clamp(0.5 + avgPressure, 0.4, 1.8);
      out = { ...out, strokeWidth: Math.max(0.5, Math.round((e.strokeWidth || 1) * scale * 100) / 100) };
    }
    return bump(out);
  });
  // Stroke creation already committed history; post-processing must not add
  // another undo step, and must preserve any nbBrush stamp applied meanwhile.
  if (changed) api.updateScene({ elements: next, commitToHistory: false });
}

/**
 * Board-engine onChange hook: keeps overlays in sync with the active tool and
 * post-processes newly finalized local freedraw strokes exactly once.
 */
export function onToolEnhancementsChange(elements: NbElement[], appState: NbAppState): void {
  scheduleRenderFx();

  const liveFreeIds = new Set<string>();
  for (const e of elements) {
    if (!e.isDeleted && e.type === 'freedraw') liveFreeIds.add(e.id);
  }
  for (const id of penKnownIds) {
    if (!liveFreeIds.has(id)) penKnownIds.delete(id);
  }
  if (!penSeeded) {
    seedToolEnhancements(elements);
    return;
  }

  // Wait until the stroke is finalized (not the dragging/new element).
  const dragging = (appState as any).draggingElement as NbElement | null | undefined;
  const creating = (appState as any).newElement as NbElement | null | undefined;
  if (dragging?.type === 'freedraw' || creating?.type === 'freedraw') return;
  if (appState.viewModeEnabled) return;

  const candidates = elements.filter(
    (e) =>
      !e.isDeleted &&
      e.type === 'freedraw' &&
      !penKnownIds.has(e.id) &&
      !e.customData?.nbPen?.processed &&
      canStudentEditElement(e)
  );
  for (const id of liveFreeIds) penKnownIds.add(id);
  if (!candidates.length) return;

  const smoothing = clamp(uiPrefs.penSmoothing ?? 0, 0, 100);
  const nibAngle = clamp(uiPrefs.nibAngle ?? 0, -180, 180);
  if (smoothing <= 0 && !uiPrefs.penPressure && nibAngle === 0) return;

  // Only strokes drawn locally just now: remote/loaded strokes stay untouched.
  const now = Date.now();
  while (penStrokeQueue.length && now - penStrokeQueue[0].endAt > 3000) penStrokeQueue.shift();
  const session = penStrokeQueue.shift();
  if (!session) return;

  const ids = new Set(candidates.map((e) => e.id));
  // Slightly after brush-tips' commit (10ms) so both stamps compose on fresh data.
  const timer = setTimeout(() => {
    penTimers.delete(timer);
    processPenStrokes(ids, session.avgPressure);
  }, 40);
  penTimers.add(timer);
}

/* ------------------------------------------------------------------ */
/* Init / destroy                                                      */
/* ------------------------------------------------------------------ */

let initialized = false;

export function initToolEnhancements(signal?: AbortSignal): void {
  if (initialized) destroyToolEnhancements();
  const root = document.getElementById('excal-root');
  if (!root) return;
  initialized = true;
  ensureFxHost();

  const opts = signal ? { signal } : undefined;
  const captureOpts = signal ? { capture: true, signal } : { capture: true };
  const passiveOpts = signal ? { passive: true, signal } : { passive: true };

  // Partial eraser intercepts before Excalidraw sees the pointer.
  root.addEventListener('pointerdown', onErasePointerDown, captureOpts);

  root.addEventListener(
    'pointerdown',
    (e: PointerEvent) => {
      if (activeTool() === 'freedraw' && e.isPrimary && isCanvasTarget(e)) {
        penSession = { pointerId: e.pointerId, pointerType: e.pointerType, samples: [e.pressure] };
      }
    },
    passiveOpts
  );

  root.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      lastClient = { x: e.clientX, y: e.clientY, inside: isCanvasTarget(e) };
      const tool = activeTool();
      if (tool === 'laser' && (uiPrefs.laserMode || 'trail') === 'trail' && lastClient.inside) {
        pushTrailPoint(e.clientX, e.clientY);
      }
      if (penSession && e.pointerId === penSession.pointerId && e.buttons > 0) {
        const coalesced =
          typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        for (const ev of coalesced.length ? coalesced : [e]) penSession.samples.push(ev.pressure);
        if (penSession.samples.length > 2000) penSession.samples.splice(0, 1000);
      }
      scheduleRenderFx();
    },
    passiveOpts
  );

  root.addEventListener(
    'pointerleave',
    () => {
      if (lastClient) lastClient.inside = false;
      scheduleRenderFx();
    },
    passiveOpts
  );

  // Capture phase so the stroke-end is recorded before Excalidraw finalizes
  // the element and fires onChange.
  const endPen = (e: PointerEvent) => {
    if (penSession && e.pointerId === penSession.pointerId) finishPenSession();
  };
  window.addEventListener('pointerup', endPen, { capture: true, passive: true, ...(signal ? { signal } : {}) });
  window.addEventListener('pointercancel', endPen, { capture: true, passive: true, ...(signal ? { signal } : {}) });
  window.addEventListener('resize', sizeTrailCanvas, passiveOpts);
  window.addEventListener(
    'blur',
    () => {
      if (lastClient) lastClient.inside = false;
      endEraseDrag(true);
      scheduleRenderFx();
    },
    opts
  );

  signal?.addEventListener('abort', () => destroyToolEnhancements(), { once: true });
}

export function destroyToolEnhancements(): void {
  initialized = false;
  endEraseDrag(false);
  penSession = null;
  penStrokeQueue.length = 0;
  penSeeded = false;
  penKnownIds.clear();
  penTimers.forEach((t) => clearTimeout(t));
  penTimers.clear();
  if (fxRaf) cancelAnimationFrame(fxRaf);
  if (trailRaf) cancelAnimationFrame(trailRaf);
  if (highlightRaf) cancelAnimationFrame(highlightRaf);
  fxRaf = 0;
  trailRaf = 0;
  highlightRaf = 0;
  trail = [];
  lastClient = null;
  fxHost?.remove();
  fxHost = null;
  ringEl = null;
  laserDotEl = null;
  laserSpotEl = null;
  trailCanvas = null;
  trailCtx = null;
}
