import { bump } from '../core/scene';
import { api, classroomRuntime, lastAppState } from '../core/state';
import { uiPrefs } from '../core/storage';
import type { BrushTipId, NbAppState, NbElement } from '../types/board';
import { animOf, effectiveStroke } from './border-dynamics';
import { getElementEmbedZIndex } from './embed-layers';

export interface BrushTipMeta {
  id: BrushTipId;
  name: string;
  subtitle: string;
  badge: string;
}

export const BRUSH_TIPS: BrushTipMeta[] = [
  { id: 'classic', name: 'قلم قياسي', subtitle: 'رسم متوازن لجميع الأغراض', badge: 'قياسي' },
  { id: 'ruqah_qalam', name: 'قلم الرقعة', subtitle: 'قصبة خط عربي بزاوية ٤٥°', badge: 'خط عربي' },
  { id: 'naskh_qalam', name: 'قلم النسخ والثلث', subtitle: 'تباين خطي حاد بزاوية ٦٢°', badge: 'كاليغرافي' },
  { id: 'diwani_ribbon', name: 'قلم الديواني', subtitle: 'انسيابية رفيعة ٣٢° بنهايات مدببة', badge: 'خط انسيابي' },
  { id: 'fountain_pen', name: 'قلم حبر مدرسي', subtitle: 'سمك متغير تلقائياً مع حركة اليد', badge: 'للشرح' },
  { id: 'highlighter', name: 'قلم تمييز', subtitle: 'تظليل شفاف عريض دون طمس النص', badge: 'تظليل' },
  { id: 'marker_chisel', name: 'ماركر السبورة', subtitle: 'رأس مشطوف عريض للعناوين', badge: 'عريض' },
  { id: 'chalk', name: 'طباشير السبورة', subtitle: 'ملمس طباشيري مسامي عضوي', badge: 'طباشير' },
  { id: 'neon_brush', name: 'فرشاة نيون مضيئة', subtitle: 'قلب أبيض مضيء وهالة ملونة', badge: 'إشعاع' },
  { id: 'double_calligraphy', name: 'قلم مزدوج للشرح', subtitle: 'خطان متوازيان للتسطير والتزيين', badge: 'مزدوج' }
];

const VALID_TIPS = new Set<BrushTipId>(BRUSH_TIPS.map((b) => b.id));

export function isValidBrushTip(tip: unknown): tip is BrushTipId {
  return typeof tip === 'string' && VALID_TIPS.has(tip as BrushTipId);
}

export function brushOf(e: NbElement | null | undefined): BrushTipId {
  if (!e || e.type !== 'freedraw' || e.isDeleted) return 'classic';
  const t = e.customData?.nbBrush?.tip;
  return isValidBrushTip(t) ? t : 'classic';
}

const nf = (n: number): number => Math.round(n * 100) / 100;

function smoothSubdivide(raw: number[][], stepPx = 3.5): number[][] {
  if (!raw.length) return [[0, 0]];
  if (raw.length === 1) return [[raw[0][0], raw[0][1]]];
  // Chaikin-like light smoothing + resampling long segments
  const smooth: number[][] = [raw[0]];
  for (let i = 1; i < raw.length - 1; i++) {
    const prev = raw[i - 1];
    const cur = raw[i];
    const next = raw[i + 1];
    smooth.push([
      cur[0] * 0.65 + (prev[0] + next[0]) * 0.175,
      cur[1] * 0.65 + (prev[1] + next[1]) * 0.175
    ]);
  }
  smooth.push(raw[raw.length - 1]);

  const out: number[][] = [smooth[0]];
  for (let i = 1; i < smooth.length; i++) {
    const a = smooth[i - 1];
    const b = smooth[i];
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (dist > stepPx) {
      const segs = Math.min(24, Math.ceil(dist / stepPx));
      for (let s = 1; s <= segs; s++) {
        const t = s / segs;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    } else if (dist > 0.2) {
      out.push(b);
    }
  }
  return out;
}

function smoothCenterlinePath(pts: number[][]): string {
  if (pts.length < 2) return `M${nf(pts[0][0])},${nf(pts[0][1])} l0.1,0`;
  if (pts.length === 2) return `M${nf(pts[0][0])},${nf(pts[0][1])} L${nf(pts[1][0])},${nf(pts[1][1])}`;
  let d = `M${nf(pts[0][0])},${nf(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${nf(pts[i][0])},${nf(pts[i][1])} ${nf(mx)},${nf(my)}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${nf(last[0])},${nf(last[1])}`;
}

function nibStampedPath(
  pts: number[][],
  angleRad: number,
  halfLen: number,
  thicknessRatio: number,
  taperEnds = false
): string {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const perpX = -sin;
  const perpY = cos;
  const n = pts.length;

  const cornersAt = (p: number[], scale: number): [number, number][] => {
    const L = Math.max(0.45, halfLen * scale);
    const T = Math.max(0.35, L * thicknessRatio);
    return [
      [p[0] + cos * L + perpX * T, p[1] + sin * L + perpY * T],
      [p[0] - cos * L + perpX * T, p[1] - sin * L + perpY * T],
      [p[0] - cos * L - perpX * T, p[1] - sin * L - perpY * T],
      [p[0] + cos * L - perpX * T, p[1] + sin * L - perpY * T]
    ];
  };

  const scaleAt = (idx: number): number => {
    if (!taperEnds || n < 5) return 1;
    const edge = Math.min(idx, n - 1 - idx);
    const fadeWindow = Math.min(8, Math.floor(n / 3));
    if (fadeWindow <= 0 || edge >= fadeWindow) return 1;
    return 0.35 + 0.65 * (edge / fadeWindow);
  };

  if (n === 1) {
    const c = cornersAt(pts[0], 1);
    return `M${nf(c[0][0])},${nf(c[0][1])} L${nf(c[1][0])},${nf(c[1][1])} L${nf(c[2][0])},${nf(c[2][1])} L${nf(c[3][0])},${nf(c[3][1])} Z`;
  }

  let d = '';
  for (let i = 0; i < n - 1; i++) {
    const a = cornersAt(pts[i], scaleAt(i));
    const b = cornersAt(pts[i + 1], scaleAt(i + 1));
    // Convex hull (Graham/Andrew monotone chain) of the 8 corners of consecutive nib quads
    const cloud = [...a, ...b].sort((p, q) => (p[0] === q[0] ? p[1] - q[1] : p[0] - q[0]));
    const cross = (o: number[], u: number[], v: number[]) =>
      (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
    const lower: number[][] = [];
    for (const p of cloud) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper: number[][] = [];
    for (let k = cloud.length - 1; k >= 0; k--) {
      const p = cloud[k];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    upper.pop();
    lower.pop();
    const hull = lower.concat(upper);
    if (hull.length >= 3) {
      d += `M${nf(hull[0][0])},${nf(hull[0][1])}`;
      for (let h = 1; h < hull.length; h++) d += ` L${nf(hull[h][0])},${nf(hull[h][1])}`;
      d += ' Z ';
    }
  }
  return d;
}

function variableWidthPolygonPath(pts: number[][], baseW: number): string {
  const n = pts.length;
  if (n < 2) {
    const r = Math.max(1.2, baseW * 0.55);
    const p = pts[0] || [0, 0];
    return `M${nf(p[0] + r)},${nf(p[1])} A${nf(r)},${nf(r)} 0 1 1 ${nf(p[0] - r)},${nf(p[1])} A${nf(r)},${nf(r)} 0 1 1 ${nf(p[0] + r)},${nf(p[1])} Z`;
  }
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  let smoothR = baseW * 0.55;
  for (let i = 0; i < n; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(n - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    const segDist = i === 0 ? 3 : Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    // Slower motion => slightly fuller fountain ink; fast sweep => slender elegant stroke
    const targetFactor = Math.max(0.32, Math.min(1.22, 1.15 - segDist * 0.045));
    const endTaper =
      n >= 6
        ? Math.min(1, Math.min(i + 0.5, n - 0.5 - i) / Math.min(4.5, n * 0.25)) * 0.65 + 0.35
        : 1;
    const targetR = baseW * 0.58 * targetFactor * endTaper;
    smoothR = smoothR * 0.55 + targetR * 0.45;
    left.push([pts[i][0] + nx * smoothR, pts[i][1] + ny * smoothR]);
    right.push([pts[i][0] - nx * smoothR, pts[i][1] - ny * smoothR]);
  }
  let d = `M${nf(left[0][0])},${nf(left[0][1])}`;
  for (let i = 1; i < left.length; i++) d += ` L${nf(left[i][0])},${nf(left[i][1])}`;
  for (let i = right.length - 1; i >= 0; i--) d += ` L${nf(right[i][0])},${nf(right[i][1])}`;
  return d + ' Z';
}

function parallelOffsetPath(pts: number[][], offset: number): string {
  if (pts.length < 2) {
    const p = pts[0] || [0, 0];
    return `M${nf(p[0] + offset)},${nf(p[1])} l0.1,0`;
  }
  const shifted: number[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    shifted.push([pts[i][0] + (-dy / len) * offset, pts[i][1] + (dx / len) * offset]);
  }
  return smoothCenterlinePath(shifted);
}

function seededRand(seed: number): () => number {
  let s = (seed || 1234567) >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface ChalkSpeck {
  x: number;
  y: number;
  r: number;
  a: number;
}

function generateChalkSpecks(pts: number[][], w: number, seed: number): ChalkSpeck[] {
  const rng = seededRand(seed);
  const specks: ChalkSpeck[] = [];
  const step = Math.max(1, Math.floor(pts.length / 180));
  const countPerPt = Math.max(3, Math.min(7, Math.round(w * 0.55)));
  const spread = Math.max(2.2, w * 0.72);
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    for (let j = 0; j < countPerPt; j++) {
      const ang = rng() * Math.PI * 2;
      const dist = (0.15 + rng() * 0.85) * spread;
      specks.push({
        x: nf(p[0] + Math.cos(ang) * dist),
        y: nf(p[1] + Math.sin(ang) * dist),
        r: nf(Math.max(0.55, (0.28 + rng() * 0.45) * (w * 0.28))),
        a: nf(0.32 + rng() * 0.58)
      });
    }
  }
  return specks;
}

export interface BrushGeom {
  tip: BrushTipId;
  col: string;
  opacity: number;
  sw: number;
  baseW: number;
  minX: number;
  minY: number;
  bw: number;
  bh: number;
  rcx: number;
  rcy: number;
  pad: number;
  fillPaths: Array<{ d: string; fill?: string; opacity?: number }>;
  strokePaths: Array<{ d: string; color: string; width: number; cap?: 'round' | 'square' | 'butt'; opacity?: number; filterGlow?: boolean }>;
  specks: ChalkSpeck[];
}

export function buildBrushGeom(e: NbElement, overrideTip?: BrushTipId, nibOffsetDeg?: number): BrushGeom | null {
  const tip = overrideTip || brushOf(e);
  if (tip === 'classic') return null;

  const rawPts = e.points && e.points.length ? e.points : [[0, 0]];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of rawPts) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const rcx = (minX + maxX) / 2;
  const rcy = (minY + maxY) / 2;

  const sw = Math.max(0.5, e.strokeWidth || 1);
  const baseW = Math.max(3.5, sw * 3.4);
  const effCol = effectiveStroke(e);
  const col = !effCol || effCol === 'transparent' ? '#2E7CF6' : effCol;
  const opacity = (e.opacity == null ? 100 : e.opacity) / 100;
  const pts = smoothSubdivide(rawPts, tip === 'chalk' ? 4.5 : 3.2);

  // Nib angle offset: explicit (live stroke / preview) wins, else the angle
  // stamped on the element when it was drawn (customData.nbPen).
  const nibOff = ((nibOffsetDeg ?? e.customData?.nbPen?.nibAngle ?? 0) * Math.PI) / 180;
  const fillPaths: BrushGeom['fillPaths'] = [];
  const strokePaths: BrushGeom['strokePaths'] = [];
  let specks: ChalkSpeck[] = [];
  let pad = Math.max(18, baseW * 2.5);

  if (tip === 'ruqah_qalam') {
    fillPaths.push({ d: nibStampedPath(pts, -Math.PI / 4 + nibOff, baseW * 0.92, 0.25, false), fill: col });
  } else if (tip === 'naskh_qalam') {
    fillPaths.push({ d: nibStampedPath(pts, -(62 * Math.PI) / 180 + nibOff, baseW * 1.15, 0.16, false), fill: col });
  } else if (tip === 'diwani_ribbon') {
    fillPaths.push({ d: nibStampedPath(pts, -(32 * Math.PI) / 180 + nibOff, baseW * 0.88, 0.22, true), fill: col });
  } else if (tip === 'fountain_pen') {
    fillPaths.push({ d: variableWidthPolygonPath(pts, baseW * 1.1), fill: col });
  } else if (tip === 'highlighter') {
    const hw = Math.max(16, baseW * 3.1);
    pad = Math.max(24, hw * 1.5);
    strokePaths.push({
      d: smoothCenterlinePath(pts),
      color: col,
      width: hw,
      cap: 'square',
      opacity: 0.36
    });
  } else if (tip === 'marker_chisel') {
    pad = Math.max(22, baseW * 3.0);
    fillPaths.push({ d: nibStampedPath(pts, -(22 * Math.PI) / 180 + nibOff, baseW * 1.4, 0.42, false), fill: col });
  } else if (tip === 'chalk') {
    pad = Math.max(20, baseW * 2.8);
    strokePaths.push({
      d: smoothCenterlinePath(pts),
      color: col,
      width: baseW * 0.72,
      cap: 'round',
      opacity: 0.42
    });
    specks = generateChalkSpecks(pts, baseW, (e.seed || 7919) + rawPts.length);
  } else if (tip === 'neon_brush') {
    pad = Math.max(28, baseW * 4.2);
    strokePaths.push({
      d: smoothCenterlinePath(pts),
      color: col,
      width: baseW * 1.55,
      cap: 'round',
      opacity: 0.48,
      filterGlow: true
    });
    strokePaths.push({
      d: smoothCenterlinePath(pts),
      color: col,
      width: baseW * 0.95,
      cap: 'round',
      opacity: 0.9
    });
    strokePaths.push({
      d: smoothCenterlinePath(pts),
      color: '#ffffff',
      width: Math.max(1.5, baseW * 0.38),
      cap: 'round',
      opacity: 0.96
    });
  } else if (tip === 'double_calligraphy') {
    const sep = Math.max(2.4, baseW * 0.56);
    const lineW = Math.max(1.2, baseW * 0.34);
    pad = Math.max(20, sep + lineW * 2 + 8);
    strokePaths.push({ d: parallelOffsetPath(pts, sep), color: col, width: lineW, cap: 'round' });
    strokePaths.push({ d: parallelOffsetPath(pts, -sep), color: col, width: lineW, cap: 'round' });
  }

  return { tip, col, opacity, sw, baseW, minX, minY, bw, bh, rcx, rcy, pad, fillPaths, strokePaths, specks };
}

interface BrushRec {
  root: HTMLDivElement;
  svg: SVGSVGElement;
  sig: string;
  pos: string;
}

const brushNodes = new Map<string, BrushRec>();
let brushHost: HTMLDivElement | null = null;
let pendingStampTimer: ReturnType<typeof setTimeout> | null = null;
let stampingActive = false;

export function clearBrushNodes(): void {
  brushNodes.forEach((r) => r.root.remove());
  brushNodes.clear();
}

export function destroyBrushEngine(): void {
  if (pendingStampTimer) {
    clearTimeout(pendingStampTimer);
    pendingStampTimer = null;
  }
  clearBrushNodes();
  if (brushHost) {
    brushHost.remove();
    brushHost = null;
  }
}

function ensureBrushHost(): HTMLDivElement | null {
  const ic2 = document.querySelector('.excalidraw canvas.excalidraw__canvas.interactive');
  const parent = ic2?.parentNode as HTMLElement | null;
  if (!brushHost) {
    brushHost = document.createElement('div');
    brushHost.id = 'nb-brushes';
    brushHost.setAttribute('aria-hidden', 'true');
  }
  if (parent) {
    if (brushHost.parentNode !== parent) parent.insertBefore(brushHost, ic2);
    brushHost.classList.remove('nb-fixed');
  } else if (!brushHost.isConnected) {
    document.body.appendChild(brushHost);
    brushHost.classList.add('nb-fixed');
  }
  return brushHost;
}

function getLiveFreedrawElement(s?: NbAppState | null): NbElement | null {
  if (!s) return null;
  const drag = (s as any).draggingElement as NbElement | null | undefined;
  if (drag && !drag.isDeleted && drag.type === 'freedraw') return drag;
  const edit = s.editingElement as NbElement | null | undefined;
  if (edit && !edit.isDeleted && edit.type === 'freedraw') return edit;
  const newEl = (s as any).newElement as NbElement | null | undefined;
  if (newEl && !newEl.isDeleted && newEl.type === 'freedraw') return newEl;
  return null;
}

function isFreeDrawStrokeInProgress(s?: NbAppState | null): boolean {
  return getLiveFreedrawElement(s) !== null;
}

function brushSig(e: NbElement, tip: BrushTipId, isLive: boolean, nibDeg = 0): string {
  const pts = e.points || [];
  let sum = 0;
  for (let i = 0; i < pts.length; i++) sum += pts[i][0] * 1.13 + pts[i][1] * 0.77;
  return `${tip}|${effectiveStroke(e)}|${e.strokeWidth}|${e.opacity}|${e.seed}|${nf(e.width || 0)}x${nf(e.height || 0)}|${pts.length}:${sum.toFixed(2)}|${isLive ? 1 : 0}|${nibDeg}`;
}

function populateSvg(svg: SVGSVGElement, g: BrushGeom): void {
  const vx = g.minX - g.pad;
  const vy = g.minY - g.pad;
  const vw = g.bw + g.pad * 2;
  const vh = g.bh + g.pad * 2;
  svg.setAttribute('viewBox', `${nf(vx)} ${nf(vy)} ${nf(vw)} ${nf(vh)}`);
  svg.setAttribute('preserveAspectRatio', 'none');

  let inner = '';
  for (const fp of g.fillPaths) {
    const op = fp.opacity !== undefined ? ` fill-opacity="${fp.opacity}"` : '';
    inner += `<path d="${fp.d}" fill="${fp.fill || g.col}" fill-rule="nonzero"${op}/>`;
  }
  for (const sp of g.strokePaths) {
    const op = sp.opacity !== undefined ? ` stroke-opacity="${sp.opacity}"` : '';
    const glow = sp.filterGlow ? ` style="filter:drop-shadow(0 0 ${nf(Math.max(4, g.baseW * 1.2))}px ${sp.color})"` : '';
    inner += `<path d="${sp.d}" fill="none" stroke="${sp.color}" stroke-width="${nf(sp.width)}" stroke-linecap="${sp.cap || 'round'}" stroke-linejoin="round"${op}${glow}/>`;
  }
  if (g.specks.length) {
    inner += `<g fill="${g.col}">`;
    for (const k of g.specks) {
      inner += `<circle cx="${k.x}" cy="${k.y}" r="${k.r}" fill-opacity="${k.a}"/>`;
    }
    inner += `</g>`;
  }
  svg.innerHTML = inner;
}

export function syncBrushLayer(elements?: NbElement[] | null, appState?: NbAppState | null): void {
  const els = elements || [];
  const s = appState || lastAppState;
  if (!s) return;

  const host = ensureBrushHost();
  if (!host) return;

  const list: Array<{ el: NbElement; tip: BrushTipId; isLive: boolean }> = [];
  for (const e of els) {
    if (e.isDeleted || e.type !== 'freedraw' || e.opacity === 0) continue;
    if (e.customData?.nbHidden) continue;
    const tip = brushOf(e);
    if (tip !== 'classic') list.push({ el: e, tip, isLive: false });
  }

  // Live drag preview while user is actively drawing a freedraw stroke with a non-classic brush
  const liveEl = getLiveFreedrawElement(s);
  if (liveEl && liveEl.opacity !== 0 && uiPrefs.brushTip && uiPrefs.brushTip !== 'classic') {
    const liveTip = isValidBrushTip(uiPrefs.brushTip) ? uiPrefs.brushTip : 'classic';
    if (liveTip !== 'classic') {
      const idx = list.findIndex((x) => x.el.id === liveEl.id);
      if (idx >= 0) list[idx] = { el: liveEl, tip: liveTip, isLive: true };
      else list.push({ el: liveEl, tip: liveTip, isLive: true });
    }
  }

  const seen = new Set<string>();
  const fixed = host.classList.contains('nb-fixed');
  const z = s.zoom?.value || 1;
  const ox = fixed ? s.offsetLeft || 0 : 0;
  const oy = fixed ? s.offsetTop || 0 : 0;

  for (const { el: e, tip, isLive } of list) {
    seen.add(e.id);
    let rec = brushNodes.get(e.id);
    if (!rec) {
      const root = document.createElement('div');
      root.className = 'nb-brush-node';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg.style.width = '100%';
      svg.style.height = '100%';
      svg.style.display = 'block';
      svg.style.overflow = 'visible';
      root.appendChild(svg);
      host.appendChild(root);
      rec = { root, svg, sig: '', pos: '' };
      brushNodes.set(e.id, rec);
    } else if (rec.root.parentNode !== host) {
      host.appendChild(rec.root);
    }

    const zIdx = isLive ? '220' : String(getElementEmbedZIndex(e.id));
    if (rec.root.style.zIndex !== zIdx) rec.root.style.zIndex = zIdx;

    const nibDeg = isLive ? uiPrefs.nibAngle || 0 : e.customData?.nbPen?.nibAngle || 0;
    const sig = brushSig(e, tip, isLive, nibDeg);
    let geom: BrushGeom | null = null;
    if (rec.sig !== sig) {
      geom = buildBrushGeom(e, tip, nibDeg);
      if (!geom) continue;
      rec.sig = sig;
      populateSvg(rec.svg, geom);
      rec.root.style.opacity = String(geom.opacity);
      rec.pos = '';
    } else {
      geom = buildBrushGeom(e, tip, nibDeg);
      if (!geom) continue;
    }

    const W = (geom.bw + geom.pad * 2) * z;
    const H = (geom.bh + geom.pad * 2) * z;
    const Lx = (e.x + geom.minX - geom.pad + (s.scrollX || 0)) * z + ox;
    const Ty = (e.y + geom.minY - geom.pad + (s.scrollY || 0)) * z + oy;
    const pos = `${nf(Lx)}|${nf(Ty)}|${nf(W)}|${nf(H)}|${e.angle || 0}|${geom.opacity}`;
    if (rec.pos !== pos) {
      rec.pos = pos;
      rec.root.style.width = `${W}px`;
      rec.root.style.height = `${H}px`;
      rec.root.style.opacity = String(geom.opacity);
      rec.root.style.transform = `translate(${Lx}px, ${Ty}px) rotate(${e.angle || 0}rad)`;
      const margin = Math.max(W, H);
      const culled = Lx > s.width + margin || Ty > s.height + margin || Lx + W < -margin || Ty + H < -margin;
      rec.root.style.display = culled ? 'none' : '';
    }
  }

  brushNodes.forEach((rec, id) => {
    if (!seen.has(id)) {
      rec.root.remove();
      brushNodes.delete(id);
    }
  });
}

const stampedKnownIds = new Set<string>();

export function seedKnownFreedrawIds(elements: NbElement[]): void {
  stampedKnownIds.clear();
  for (const e of elements) {
    if (!e.isDeleted && e.type === 'freedraw') stampedKnownIds.add(e.id);
  }
}

export function scheduleCommitNewBrushStrokes(elements: NbElement[], appState: NbAppState): void {
  if (stampingActive || !api) return;

  // Prune deleted/removed freedraw IDs so undo->redo restores brush styling cleanly
  const liveFreeIds = new Set<string>();
  for (const e of elements) {
    if (!e.isDeleted && e.type === 'freedraw') liveFreeIds.add(e.id);
  }
  for (const id of stampedKnownIds) {
    if (!liveFreeIds.has(id)) stampedKnownIds.delete(id);
  }

  // Wait until Excalidraw finishes the active freedraw stroke (draggingElement/editingElement cleared)
  if (isFreeDrawStrokeInProgress(appState)) return;
  if (classroomRuntime.role === 'student' && appState?.viewModeEnabled) return;

  const tip = uiPrefs.brushTip;
  if (!isValidBrushTip(tip) || tip === 'classic') {
    for (const id of liveFreeIds) stampedKnownIds.add(id);
    return;
  }

  const candidates = elements.filter(
    (e) =>
      !e.isDeleted &&
      e.type === 'freedraw' &&
      !stampedKnownIds.has(e.id) &&
      !e.customData?.nbBrush &&
      !(classroomRuntime.role === 'student' && e.customData?.nbOwnerRole === 'teacher')
  );
  if (!candidates.length) {
    for (const id of liveFreeIds) stampedKnownIds.add(id);
    return;
  }

  if (pendingStampTimer) clearTimeout(pendingStampTimer);
  pendingStampTimer = setTimeout(() => {
    pendingStampTimer = null;
    if (!api || stampingActive) return;
    const curState = api.getAppState();
    if (isFreeDrawStrokeInProgress(curState)) return;
    const activeTip = uiPrefs.brushTip;
    if (!isValidBrushTip(activeTip) || activeTip === 'classic') return;

    const curEls = api.getSceneElements();
    const candIds = new Set(candidates.map((c) => c.id));
    let changed = false;
    const nextEls = curEls.map((e) => {
      if (!candIds.has(e.id) || e.isDeleted || e.customData?.nbBrush) return e;
      if (classroomRuntime.role === 'student' && e.customData?.nbOwnerRole === 'teacher') return e;
      changed = true;
      stampedKnownIds.add(e.id);
      const eff = effectiveStroke(e);
      const orig =
        eff && eff !== 'transparent'
          ? eff
          : curState.currentItemStrokeColor && curState.currentItemStrokeColor !== 'transparent'
            ? curState.currentItemStrokeColor
            : '#F4F7FF';
      return bump({
        ...e,
        strokeColor: 'transparent',
        customData: {
          ...(e.customData || {}),
          nbBrush: { tip: activeTip, origStroke: orig }
        }
      });
    });

    if (changed) {
      stampingActive = true;
      try {
        api.updateScene({ elements: nextEls, commitToHistory: false });
        syncBrushLayer(api.getSceneElements(), api.getAppState());
      } finally {
        stampingActive = false;
      }
    }
  }, 10);
}

export function applyBrushTipToElements(tip: BrushTipId, targets: NbElement[]): void {
  if (!api) return;
  const ids = new Set(targets.filter((e) => e.type === 'freedraw').map((e) => e.id));
  if (!ids.size) return;
  const scene = api.getSceneElements();
  const next = scene.map((e) => {
    if (!ids.has(e.id)) return e;
    const a = animOf(e);
    const hasAnimMask = Boolean(a && a.mask);
    const curEff = effectiveStroke(e);
    const resolvedOrig = curEff && curEff !== 'transparent' ? curEff : '#F4F7FF';
    if (tip === 'classic') {
      const nextCustom = { ...(e.customData || {}) };
      delete nextCustom.nbBrush;
      return bump({
        ...e,
        strokeColor: hasAnimMask ? 'transparent' : resolvedOrig,
        customData: nextCustom
      });
    }
    return bump({
      ...e,
      strokeColor: 'transparent',
      customData: {
        ...(e.customData || {}),
        nbBrush: { tip, origStroke: resolvedOrig }
      }
    });
  });
  api.updateScene({ elements: next, commitToHistory: true });
}

export function drawBrushElementsOnCanvas(
  ctx: CanvasRenderingContext2D,
  elements: NbElement[],
  originX: number,
  originY: number,
  scale: number
): void {
  const brushEls = elements.filter((e) => !e.isDeleted && brushOf(e) !== 'classic');
  if (!brushEls.length) return;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-originX, -originY);

  for (const e of brushEls) {
    const g = buildBrushGeom(e);
    if (!g) continue;
    const cx = e.x + g.rcx;
    const cy = e.y + g.rcy;

    ctx.save();
    if (e.angle) {
      ctx.translate(cx, cy);
      ctx.rotate(e.angle);
      ctx.translate(-cx, -cy);
    }
    ctx.translate(e.x, e.y);

    for (const fp of g.fillPaths) {
      ctx.save();
      ctx.globalAlpha = g.opacity * (fp.opacity ?? 1);
      ctx.fillStyle = fp.fill || g.col;
      ctx.fill(new Path2D(fp.d), 'nonzero');
      ctx.restore();
    }

    for (const sp of g.strokePaths) {
      ctx.save();
      ctx.globalAlpha = g.opacity * (sp.opacity ?? 1);
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = sp.width;
      ctx.lineCap = sp.cap || 'round';
      ctx.lineJoin = 'round';
      if (sp.filterGlow) {
        ctx.shadowColor = sp.color;
        ctx.shadowBlur = Math.max(4, g.baseW * 1.4) * scale;
      }
      ctx.stroke(new Path2D(sp.d));
      ctx.restore();
    }

    if (g.specks.length) {
      ctx.fillStyle = g.col;
      for (const k of g.specks) {
        ctx.globalAlpha = g.opacity * k.a;
        ctx.beginPath();
        ctx.arc(k.x, k.y, k.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  ctx.restore();
}

export function renderBrushPreviewSvg(tip: BrushTipId): string {
  const nibOff = ((uiPrefs.nibAngle || 0) * Math.PI) / 180;
  const wave =
    tip === 'classic'
      ? 'M6,17 C18,5 32,21 48,9 C62,4 74,18 86,10'
      : 'M6,18 C18,6 32,20 46,10 C60,5 74,17 86,9';
  switch (tip) {
    case 'classic':
      return `<svg viewBox="0 0 92 26"><path d="${wave}" fill="none" stroke="#9bb7ff" stroke-width="2.5" stroke-linecap="round"/></svg>`;
    case 'ruqah_qalam': {
      const d = nibStampedPath([[10, 18], [26, 9], [46, 16], [66, 8], [82, 14]], -Math.PI / 4 + nibOff, 4.4, 0.25);
      return `<svg viewBox="0 0 92 26"><path d="${d}" fill="#e2e8f0" fill-rule="nonzero"/></svg>`;
    }
    case 'naskh_qalam': {
      const d = nibStampedPath([[10, 17], [24, 7], [44, 19], [64, 7], [82, 16]], -(62 * Math.PI) / 180 + nibOff, 5.2, 0.16);
      return `<svg viewBox="0 0 92 26"><path d="${d}" fill="#f8fafc" fill-rule="nonzero"/></svg>`;
    }
    case 'diwani_ribbon': {
      const d = nibStampedPath([[8, 17], [24, 9], [46, 17], [68, 8], [84, 14]], -(32 * Math.PI) / 180 + nibOff, 4.2, 0.22, true);
      return `<svg viewBox="0 0 92 26"><path d="${d}" fill="#c4b5fd" fill-rule="nonzero"/></svg>`;
    }
    case 'fountain_pen': {
      const d = variableWidthPolygonPath([[8, 16], [20, 10], [34, 14], [48, 17], [64, 8], [76, 12], [85, 10]], 4.2);
      return `<svg viewBox="0 0 92 26"><path d="${d}" fill="#2E7CF6"/></svg>`;
    }
    case 'highlighter':
      return `<svg viewBox="0 0 92 26"><path d="M10,13 L82,13" stroke="#facc15" stroke-width="11" stroke-linecap="square" stroke-opacity="0.45"/><line x1="12" y1="13" x2="80" y2="13" stroke="#fde047" stroke-width="1" stroke-opacity="0.5"/></svg>`;
    case 'marker_chisel': {
      const d = nibStampedPath([[10, 15], [34, 11], [60, 15], [82, 11]], -(22 * Math.PI) / 180 + nibOff, 5.5, 0.42);
      return `<svg viewBox="0 0 92 26"><path d="${d}" fill="#38bdf8" fill-rule="nonzero"/></svg>`;
    }
    case 'chalk': {
      const sp = generateChalkSpecks([[10, 15], [26, 10], [46, 16], [68, 10], [82, 14]], 4.4, 42);
      const dots = sp.map((k) => `<circle cx="${k.x}" cy="${k.y}" r="${k.r}" fill-opacity="${k.a}"/>`).join('');
      return `<svg viewBox="0 0 92 26"><path d="M10,15 Q30,9 46,16 T82,14" fill="none" stroke="#e2e8f0" stroke-width="3" stroke-opacity="0.38" stroke-linecap="round"/><g fill="#f1f5f9">${dots}</g></svg>`;
    }
    case 'neon_brush':
      return `<svg viewBox="0 0 92 26"><path d="${wave}" fill="none" stroke="#38bdf8" stroke-width="7.5" stroke-linecap="round" stroke-opacity="0.42"/><path d="${wave}" fill="none" stroke="#38bdf8" stroke-width="4.2" stroke-linecap="round" stroke-opacity="0.85"/><path d="${wave}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/></svg>`;
    case 'double_calligraphy':
      return `<svg viewBox="0 0 92 26"><path d="M8,10 Q32,4 50,11 T84,8" fill="none" stroke="#34D399" stroke-width="2" stroke-linecap="round"/><path d="M8,17 Q32,11 50,18 T84,15" fill="none" stroke="#34D399" stroke-width="2" stroke-linecap="round"/></svg>`;
  }
}
