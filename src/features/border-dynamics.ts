import { actGrid, el, sub, switchEl, toast } from '../core/dom';
import { ic } from '../core/icons';
import { bump, dropToScene } from '../core/scene';
import { api, hooks, lastAppState } from '../core/state';
import { saveUi, uiPrefs } from '../core/storage';
import { segEl } from '../core/dom';
import type { NbAnimConfig, NbAppState, NbElement } from '../types/board';
import { getElementEmbedZIndex } from './embed-layers';

export const ANIM_TYPES = new Set([
  'rectangle',
  'diamond',
  'ellipse',
  'arrow',
  'line',
  'freedraw',
  'frame',
  'magicframe',
  'embeddable',
  'image'
]);

export const ANIM_DEFAULT: NbAnimConfig = {
  on: true,
  glow: true,
  hue: false,
  dash: false,
  duration: 2.4,
  spread: 16,
  dir: 'fwd',
  trigger: 'loop',
  timing: 'ease',
  mask: true
};

export const ANIM_PRESETS = [
  { name: 'نيون', icon: 'sun', v: { glow: true, hue: false, dash: false, duration: 2.4, spread: 18, timing: 'ease', trigger: 'loop', dir: 'fwd' } },
  { name: 'طيف', icon: 'rainbow', v: { glow: true, hue: true, dash: false, duration: 5, spread: 12, timing: 'linear', trigger: 'loop', dir: 'fwd' } },
  { name: 'نمل زاحف', icon: 'ants', v: { glow: false, hue: false, dash: true, duration: 1.2, spread: 0, timing: 'linear', trigger: 'loop', dir: 'fwd' } },
  { name: 'سايبر', icon: 'zap', v: { glow: true, hue: true, dash: true, duration: 3, spread: 22, timing: 'linear', trigger: 'loop', dir: 'fwd' } }
] as const;

export const animOf = (e: NbElement | null | undefined): NbAnimConfig | null =>
  e &&
  !e.isDeleted &&
  !(e.customData && e.customData.nbHidden) &&
  e.opacity !== 0 &&
  ANIM_TYPES.has(e.type) &&
  e.customData &&
  e.customData.nbAnim &&
  e.customData.nbAnim.on
    ? Object.assign({}, ANIM_DEFAULT, e.customData.nbAnim)
    : null;

export const effectiveStroke = (e: NbElement): string | undefined => {
  const a = animOf(e);
  if (a && a.mask && a.origStroke) return a.origStroke;
  const br = e?.customData?.nbBrush;
  if (br && br.tip && br.tip !== 'classic' && br.origStroke) return br.origStroke;
  return e && e.strokeColor;
};

interface AnimGeom {
  d: string;
  pts?: number[][];
  lin: boolean;
  closed: boolean;
  minX: number;
  minY: number;
  bw: number;
  bh: number;
  rcx: number;
  rcy: number;
  pad?: number;
  sw?: number;
}

interface AnimRec {
  root: HTMLDivElement;
  safe: string;
  sig: string;
  pos: string;
  trigger: string;
  el: NbElement | null;
  geo: AnimGeom | null;
  mask: SVGSVGElement;
  m1: SVGPathElement;
  m2: SVGPathElement;
  clip: SVGPathElement;
  hue: HTMLDivElement;
  glow: HTMLDivElement;
  svg: SVGSVGElement;
  grad: SVGLinearGradientElement;
  stops: SVGStopElement[];
  st: SVGPathElement;
}

export const animNodes = new Map<string, AnimRec>();
let animHost: HTMLDivElement | null = null;
export let animHover = new Set<string>();

export function clearAnimNodes(): void {
  animHover.clear();
  animNodes.forEach((r) => r.root.remove());
  animNodes.clear();
}

export function ensureAnimHost(): HTMLDivElement {
  if (!animHost) {
    animHost = document.createElement('div');
    animHost.id = 'nb-anim';
  }
  const ic2 = document.querySelector('.excalidraw canvas.excalidraw__canvas.interactive');
  if (ic2 && ic2.parentNode) {
    if (animHost.parentNode !== ic2.parentNode) ic2.parentNode.insertBefore(animHost, ic2);
    animHost.classList.remove('nb-fixed');
  } else if (!animHost.isConnected) {
    document.body.appendChild(animHost);
    animHost.classList.add('nb-fixed');
  }
  animHost.classList.toggle('nb-all-paused', !!uiPrefs.animPaused);
  return animHost;
}

const colorCtx = document.createElement('canvas').getContext('2d')!;
function colorHsl(c: string): { h: number; s: number; l: number } {
  colorCtx.fillStyle = '#000';
  colorCtx.fillStyle = c;
  const v = colorCtx.fillStyle;
  let r: number, g: number, b: number;
  if (v[0] === '#') {
    r = parseInt(v.slice(1, 3), 16);
    g = parseInt(v.slice(3, 5), 16);
    b = parseInt(v.slice(5, 7), 16);
  } else {
    const m = v.match(/[\d.]+/g) || ['0', '0', '0'];
    r = +m[0];
    g = +m[1];
    b = +m[2];
  }
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  let h = 0;
  let s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h, s, l };
}

const nf = (n: number): number => Math.round(n * 100) / 100;

function catmull(pts: number[][]): string {
  let d = `M${nf(pts[0][0])},${nf(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    d += ` C${nf(p1[0] + (p2[0] - p0[0]) / 6)},${nf(p1[1] + (p2[1] - p0[1]) / 6)} ${nf(p2[0] - (p3[0] - p1[0]) / 6)},${nf(p2[1] - (p3[1] - p1[1]) / 6)} ${nf(p2[0])},${nf(p2[1])}`;
  }
  return d;
}

function smoothFree(pts: number[][]): string {
  if (pts.length < 3) return 'M' + pts.map((p) => nf(p[0]) + ',' + nf(p[1])).join(' L') + (pts.length === 1 ? ' l0.01,0' : '');
  let d = `M${nf(pts[0][0])},${nf(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    d += ` Q${nf(pts[i][0])},${nf(pts[i][1])} ${nf((pts[i][0] + pts[i + 1][0]) / 2)},${nf((pts[i][1] + pts[i + 1][1]) / 2)}`;
  }
  const l = pts[pts.length - 1];
  return d + ` L${nf(l[0])},${nf(l[1])}`;
}

function arrowHeadPath(tip: number[], prev: number[], type: string | null, sw?: number): string {
  if (!type) return '';
  const ang = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
  const sz = Math.max(12, 10 + (sw || 1) * 2.2);
  const spread = type === 'triangle' ? 0.45 : 0.52;
  const x1 = tip[0] - sz * Math.cos(ang - spread);
  const y1 = tip[1] - sz * Math.sin(ang - spread);
  const x2 = tip[0] - sz * Math.cos(ang + spread);
  const y2 = tip[1] - sz * Math.sin(ang + spread);
  if (type === 'bar') {
    const b1x = tip[0] + sz * 0.55 * Math.cos(ang + Math.PI / 2);
    const b1y = tip[1] + sz * 0.55 * Math.sin(ang + Math.PI / 2);
    const b2x = tip[0] - sz * 0.55 * Math.cos(ang + Math.PI / 2);
    const b2y = tip[1] - sz * 0.55 * Math.sin(ang + Math.PI / 2);
    return ` M${nf(b1x)},${nf(b1y)} L${nf(b2x)},${nf(b2y)}`;
  }
  if (type === 'dot') {
    const r = sz * 0.32;
    return ` M${nf(tip[0] + r)},${nf(tip[1])} A${nf(r)},${nf(r)} 0 1 1 ${nf(tip[0] - r)},${nf(tip[1])} A${nf(r)},${nf(r)} 0 1 1 ${nf(tip[0] + r)},${nf(tip[1])}`;
  }
  if (type === 'triangle') return ` M${nf(x1)},${nf(y1)} L${nf(tip[0])},${nf(tip[1])} L${nf(x2)},${nf(y2)} Z`;
  return ` M${nf(x1)},${nf(y1)} L${nf(tip[0])},${nf(tip[1])} L${nf(x2)},${nf(y2)}`;
}

export function animGeom(e: NbElement): AnimGeom {
  if (e.type === 'line' || e.type === 'arrow' || e.type === 'freedraw') {
    const pts = e.points && e.points.length ? e.points : [[0, 0]];
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    pts.forEach((p) => {
      minX = Math.min(minX, p[0]);
      minY = Math.min(minY, p[1]);
      maxX = Math.max(maxX, p[0]);
      maxY = Math.max(maxY, p[1]);
    });
    const rcx = (minX + maxX) / 2;
    const rcy = (minY + maxY) / 2;
    let d =
      e.type === 'freedraw'
        ? smoothFree(pts)
        : e.roundness && pts.length > 2
        ? catmull(pts)
        : 'M' + pts.map((p) => nf(p[0]) + ',' + nf(p[1])).join(' L');
    if (e.type === 'arrow' && pts.length >= 2) {
      const endType = e.endArrowhead === undefined ? 'arrow' : e.endArrowhead;
      const startType = e.startArrowhead || null;
      if (endType) d += arrowHeadPath(pts[pts.length - 1], pts[pts.length - 2], endType, e.strokeWidth);
      if (startType) d += arrowHeadPath(pts[0], pts[1], startType, e.strokeWidth);
      if (endType || startType) {
        const ex = Math.max(14, 12 + (e.strokeWidth || 1) * 2.5);
        minX -= ex;
        minY -= ex;
        maxX += ex;
        maxY += ex;
      }
    }
    const last = pts[pts.length - 1];
    const closed = e.type === 'line' && pts.length > 2 && Math.hypot(pts[0][0] - last[0], pts[0][1] - last[1]) < 1;
    return {
      d,
      pts,
      lin: true,
      closed,
      minX,
      minY,
      bw: Math.max(1, maxX - minX),
      bh: Math.max(1, maxY - minY),
      rcx,
      rcy
    };
  }
  const w = Math.max(1, Math.abs(e.width));
  const h = Math.max(1, Math.abs(e.height));
  let d: string;
  if (e.type === 'ellipse') {
    d = `M${nf(w)},${nf(h / 2)} A${nf(w / 2)},${nf(h / 2)} 0 1 1 0,${nf(h / 2)} A${nf(w / 2)},${nf(h / 2)} 0 1 1 ${nf(w)},${nf(h / 2)} Z`;
  } else if (e.type === 'diamond') {
    d = `M${nf(w / 2)},0 L${nf(w)},${nf(h / 2)} L${nf(w / 2)},${nf(h)} L0,${nf(h / 2)} Z`;
  } else {
    let r = 0;
    if (e.roundness && e.type !== 'frame' && e.type !== 'magicframe') {
      const m = Math.min(w, h);
      r = e.roundness.type === 3 ? (m <= 128 ? m * 0.25 : 32) : m * 0.25;
    }
    r = nf(r);
    d = r
      ? `M${r},0 H${nf(w - r)} A${r},${r} 0 0 1 ${nf(w)},${r} V${nf(h - r)} A${r},${r} 0 0 1 ${nf(w - r)},${nf(h)} H${r} A${r},${r} 0 0 1 0,${nf(h - r)} V${r} A${r},${r} 0 0 1 ${r},0 Z`
      : `M0,0 H${nf(w)} V${nf(h)} H0 Z`;
  }
  return { d, lin: false, closed: true, minX: 0, minY: 0, bw: w, bh: h, rcx: w / 2, rcy: h / 2 };
}

function geoSig(e: NbElement): string {
  let ps = '';
  if (e.points) {
    let s = 0;
    for (const q of e.points) s += q[0] * 1.31 + q[1] * 0.71;
    ps = e.points.length + ':' + s.toFixed(2);
  }
  return [
    e.type,
    e.width,
    e.height,
    ps,
    e.roundness ? e.roundness.type : 0,
    e.strokeWidth,
    e.strokeStyle,
    e.strokeColor,
    e.backgroundColor,
    e.fillStyle,
    e.roughness,
    e.opacity,
    e.startArrowhead || '',
    e.endArrowhead === undefined ? 'arrow' : e.endArrowhead || ''
  ].join('|');
}

function createAnimRec(id: string): AnimRec {
  const safe = String(id).replace(/[^\w-]/g, '_');
  const root = document.createElement('div');
  root.className = 'nb-ae';
  root.innerHTML =
    `<svg class="nb-mask" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="nbc-${safe}"><path/></clipPath></defs>` +
    `<path class="m1" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path class="m2" fill="none" stroke-linecap="round" stroke-linejoin="round" clip-path="url(#nbc-${safe})"/></svg>` +
    `<div class="nb-hue"><div class="nb-glow"><svg xmlns="http://www.w3.org/2000/svg"><defs>` +
    `<linearGradient id="nbg-${safe}" gradientUnits="userSpaceOnUse"><stop offset="0"/><stop offset=".333"/><stop offset=".666"/><stop offset="1"/></linearGradient>` +
    `</defs><path class="st" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></div></div>`;
  return {
    root,
    safe,
    sig: '',
    pos: '',
    trigger: 'loop',
    el: null,
    geo: null,
    mask: root.querySelector('.nb-mask')!,
    m1: root.querySelector('.m1')!,
    m2: root.querySelector('.m2')!,
    clip: root.querySelector('clipPath path')!,
    hue: root.querySelector('.nb-hue')!,
    glow: root.querySelector('.nb-glow')!,
    svg: root.querySelector('.nb-glow svg')!,
    grad: root.querySelector('linearGradient')!,
    stops: [...root.querySelectorAll('stop')],
    st: root.querySelector('.st')!
  };
}

function renderAnimRec(rec: AnimRec, e: NbElement, a: NbAnimConfig): void {
  const g = animGeom(e);
  const fd = e.type === 'freedraw';
  const frame = e.type === 'frame' || e.type === 'magicframe';
  const sw0 = e.strokeWidth || 1;
  const sw = frame ? 2 : fd ? Math.max(1, sw0) * 3 : Math.max(0.5, sw0) * 1.25 + 0.4;
  const msw = fd ? sw0 * 4.6 + 3 : frame ? 5 : sw0 + 4 + (e.roughness || 0) * 3.5;
  const pad = Math.max(sw, msw) + 6;
  g.pad = pad;
  g.sw = sw;
  rec.geo = g;
  const vb = `${nf(g.minX - pad)} ${nf(g.minY - pad)} ${nf(g.bw + pad * 2)} ${nf(g.bh + pad * 2)}`;
  rec.mask.setAttribute('viewBox', vb);
  rec.svg.setAttribute('viewBox', vb);
  rec.mask.setAttribute('preserveAspectRatio', 'none');
  rec.svg.setAttribute('preserveAspectRatio', 'none');

  const strokeSrc = effectiveStroke(e);
  const raw = !strokeSrc || strokeSrc === 'transparent' ? '#2E7CF6' : strokeSrc;
  let hsl = colorHsl(raw);
  if (hsl.s < 0.18) hsl = { h: 220, s: 0.9, l: 0.66 };
  const L = Math.min(0.72, Math.max(0.52, hsl.l));
  const hs = (k: number) => `hsl(${Math.round((hsl.h + k) % 360)} ${Math.round(hsl.s * 100)}% ${Math.round(L * 100)}%)`;
  rec.stops.forEach((s, i) => s.setAttribute('stop-color', hs(i * 120)));
  rec.grad.setAttribute('x1', String(nf(g.minX)));
  rec.grad.setAttribute('y1', String(nf(g.minY)));
  rec.grad.setAttribute('x2', String(nf(g.minX + g.bw)));
  rec.grad.setAttribute('y2', String(nf(g.minY + g.bh + 1)));

  const st = rec.st;
  st.setAttribute('d', g.d);
  st.setAttribute('stroke', a.hue ? `url(#nbg-${rec.safe})` : raw);
  st.setAttribute('stroke-width', String(nf(sw)));
  let da: number[] | null = null;
  if (e.strokeStyle === 'dashed') da = [8, 8 + sw0];
  else if (e.strokeStyle === 'dotted') da = [1.5, 6 + sw0];
  else if (a.dash) da = [6 + sw * 3, 5 + sw * 2.5];
  if (da) st.setAttribute('stroke-dasharray', da.map(nf).join(' '));
  else st.removeAttribute('stroke-dasharray');
  const flow = !!(a.dash && da);
  st.classList.toggle('nb-dash', flow);
  st.classList.toggle('nb-anim', flow);

  const useMask = a.mask && e.type !== 'image' && e.type !== 'embeddable' && !!e.strokeColor && e.strokeColor !== 'transparent';
  rec.mask.style.display = useMask ? '' : 'none';
  if (useMask) {
    rec.m1.setAttribute('d', g.d);
    rec.m1.setAttribute('stroke', uiPrefs.bg);
    rec.m1.setAttribute('stroke-width', String(nf(msw)));
    const fillOk = g.closed && e.fillStyle === 'solid' && !!e.backgroundColor && e.backgroundColor !== 'transparent';
    rec.m2.style.display = fillOk ? '' : 'none';
    if (fillOk) {
      rec.clip.setAttribute('d', g.d);
      rec.m2.setAttribute('d', g.d);
      rec.m2.setAttribute('stroke', e.backgroundColor!);
      rec.m2.setAttribute('stroke-width', String(nf(msw)));
    }
  }

  const s = rec.root.style;
  s.setProperty('--d', Math.max(0.2, Math.min(10, +a.duration || 2)) + 's');
  s.setProperty('--tf', a.timing === 'linear' ? 'linear' : 'ease-in-out');
  s.setProperty('--dir', a.dir === 'rev' ? 'reverse' : 'normal');
  s.setProperty('--g', Math.max(0, Math.min(50, +a.spread || 0)) + 'px');
  s.setProperty('--gc', a.hue ? hs(0) : raw);
  s.setProperty('--p', (da ? -nf(da[0] + da[1]) : 0) + 'px');
  rec.hue.classList.toggle('nb-anim', !!a.hue);
  rec.glow.classList.toggle('nb-anim', !!(a.glow && a.spread > 0));
  s.opacity = String((e.opacity == null ? 100 : e.opacity) / 100);
  rec.trigger = a.trigger;
}

export function animSync(elements: NbElement[], s: NbAppState): void {
  if (!s || !elements) return;
  const host = ensureAnimHost();
  const fixed = host.classList.contains('nb-fixed');
  const ox = fixed ? s.offsetLeft || 0 : 0;
  const oy = fixed ? s.offsetTop || 0 : 0;
  const z = s.zoom.value;
  const seen = new Set<string>();
  for (const e of elements) {
    const a = animOf(e);
    if (!a) continue;
    seen.add(e.id);
    let rec = animNodes.get(e.id);
    if (!rec) {
      rec = createAnimRec(e.id);
      animNodes.set(e.id, rec);
      host.appendChild(rec.root);
    } else if (rec.root.parentNode !== host) {
      host.appendChild(rec.root);
    }
    rec.el = e;
    const zIdx = String(getElementEmbedZIndex(e.id));
    if (rec.root.style.zIndex !== zIdx) rec.root.style.zIndex = zIdx;
    const sig = geoSig(e) + '|' + JSON.stringify(a) + '|' + uiPrefs.bg;
    if (rec.sig !== sig) {
      rec.sig = sig;
      renderAnimRec(rec, e, a);
    }
    const g = rec.geo!;
    const pad = g.pad || 0;
    const W = (g.bw + pad * 2) * z;
    const H = (g.bh + pad * 2) * z;
    const Lx = (e.x + g.minX - pad + s.scrollX) * z + ox;
    const Ty = (e.y + g.minY - pad + s.scrollY) * z + oy;
    const pos = `${nf(Lx)}|${nf(Ty)}|${nf(W)}|${nf(H)}|${e.angle}`;
    if (rec.pos !== pos) {
      rec.pos = pos;
      rec.root.style.width = W + 'px';
      rec.root.style.height = H + 'px';
      rec.root.style.transform = `translate(${Lx}px, ${Ty}px) rotate(${e.angle || 0}rad)`;
      const m = Math.max(W, H);
      rec.root.classList.toggle('culled', Lx > s.width + m || Ty > s.height + m || Lx + W < -m || Ty + H < -m);
    }
  }
  animNodes.forEach((rec, id) => {
    if (!seen.has(id)) {
      rec.root.remove();
      animNodes.delete(id);
      animHover.delete(id);
    }
  });
  animStates(s);
}

export function animStates(s?: NbAppState | null): void {
  const st = s || lastAppState;
  if (!st) return;
  const sel = st.selectedElementIds || {};
  animNodes.forEach((rec, id) => {
    const t = rec.trigger;
    const active = t === 'loop' || t === 'paused' || (t === 'select' && !!sel[id]) || (t === 'hover' && animHover.has(id));
    rec.root.classList.toggle('idle', !active);
    rec.root.classList.toggle('paused', t === 'paused');
  });
}

export function animResync(): void {
  animNodes.forEach((r) => (r.root.style.display = 'none'));
  void document.body.offsetWidth;
  animNodes.forEach((r) => (r.root.style.display = ''));
}

function segDist(px: number, py: number, a: number[], b: number[]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - a[0]) * dx + (py - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

function animHit(rec: AnimRec, e: NbElement, px: number, py: number, tol: number): boolean {
  const g = rec.geo;
  if (!g) return false;
  const cx = e.x + g.minX + g.bw / 2;
  const cy = e.y + g.minY + g.bh / 2;
  const c = Math.cos(-(e.angle || 0));
  const sn = Math.sin(-(e.angle || 0));
  const dx = px - cx;
  const dy = py - cy;
  const lx = cx + dx * c - dy * sn - e.x;
  const ly = cy + dx * sn + dy * c - e.y;
  if (!g.lin) return lx >= -tol && ly >= -tol && lx <= g.bw + tol && ly <= g.bh + tol;
  const t = tol + (g.sw || 1);
  const P = g.pts || [];
  if (P.length === 1) return Math.hypot(lx - P[0][0], ly - P[0][1]) <= t;
  for (let i = 1; i < P.length; i++) if (segDist(lx, ly, P[i - 1], P[i]) <= t) return true;
  return false;
}

let hoverRaf = 0;
let hoverEvt: PointerEvent | null = null;

function animHoverTest(): void {
  hoverRaf = 0;
  if (!api || !hoverEvt) return;
  let any = false;
  animNodes.forEach((r) => {
    if (r.trigger === 'hover') any = true;
  });
  const next = new Set<string>();
  const tgt = hoverEvt.target as Element | null;
  if (any && tgt && tgt.closest && tgt.closest('#excal-root')) {
    const p = dropToScene(hoverEvt.clientX, hoverEvt.clientY);
    const z = api.getAppState().zoom.value;
    animNodes.forEach((rec, id) => {
      if (rec.trigger === 'hover' && rec.el && animHit(rec, rec.el, p.x, p.y, 8 / z)) next.add(id);
    });
  }
  if (next.size !== animHover.size || [...next].some((id) => !animHover.has(id))) {
    animHover = next;
    animStates();
  }
}

export function destroyBorderDynamics(): void {
  if (hoverRaf) {
    cancelAnimationFrame(hoverRaf);
    hoverRaf = 0;
  }
  hoverEvt = null;
  clearAnimNodes();
  if (animHost) {
    animHost.remove();
    animHost = null;
  }
}

export function initBorderDynamicsListeners(signal?: AbortSignal): void {
  window.addEventListener(
    'pointermove',
    (e) => {
      hoverEvt = e;
      if (!hoverRaf) hoverRaf = requestAnimationFrame(animHoverTest);
    },
    { passive: true, signal }
  );
  document.addEventListener(
    'pointerleave',
    () => {
      if (animHover.size) {
        animHover = new Set();
        animStates();
      }
    },
    { signal }
  );
}

export function setAnim(
  patch: Partial<NbAnimConfig>,
  commit = true,
  getTargetCtx?: () => { scene: NbElement[]; targets: NbElement[] }
): void {
  if (!api) return;
  const s = api.getAppState();
  const scene = api.getSceneElements();
  const sel = s.selectedElementIds || {};
  const ctx = getTargetCtx ? getTargetCtx() : { scene, targets: scene.filter((e) => sel[e.id]) };
  const ids = new Set(ctx.targets.filter((e) => ANIM_TYPES.has(e.type)).map((e) => e.id));
  if (!ids.size) return;
  api.updateScene({
    elements: ctx.scene.map((e) => {
      if (!ids.has(e.id)) return e;
      const prev = (e.customData && e.customData.nbAnim) || null;
      const next: NbAnimConfig = Object.assign({}, ANIM_DEFAULT, prev || {}, patch);
      if (patch.on && prev && !prev.glow && !prev.hue && !prev.dash) next.glow = true;
      if (!next.glow && !next.hue && !next.dash) next.on = false;

      let strokeColor = e.strokeColor;
      let roughness = e.roughness;
      let nextBrush = e.customData?.nbBrush ? { ...e.customData.nbBrush } : undefined;
      const hasBrush = Boolean(nextBrush && nextBrush.tip && nextBrush.tip !== 'classic');
      const canHideBase = e.type !== 'image' && e.type !== 'embeddable';
      if (next.on && next.mask && canHideBase) {
        const eff = effectiveStroke(e);
        if (!next.origStroke || (eff && eff !== 'transparent')) {
          next.origStroke = eff && eff !== 'transparent' ? eff : next.origStroke || '#2E7CF6';
        }
        strokeColor = 'transparent';
        if (e.type === 'line' || e.type === 'arrow') {
          if (next.origRoughness === undefined) next.origRoughness = e.roughness;
          roughness = 0;
        }
      } else {
        if (next.origStroke) {
          if (hasBrush && nextBrush) {
            nextBrush.origStroke = next.origStroke;
            strokeColor = 'transparent';
          } else {
            strokeColor = next.origStroke;
          }
          delete next.origStroke;
        }
        if (next.origRoughness !== undefined) {
          roughness = next.origRoughness;
          delete next.origRoughness;
        }
      }
      const nextCustomData: Record<string, any> = { ...(e.customData || {}), nbAnim: next };
      if (nextBrush) nextCustomData.nbBrush = nextBrush;
      return bump({ ...e, strokeColor, roughness, customData: nextCustomData });
    }),
    commitToHistory: commit
  });
  hooks.schedulePropsRebuild();
}

export function buildAnimSection(b: HTMLElement, T: NbElement[]): void {
  const onCount = T.filter((e) => animOf(e)).length;
  const val = <K extends keyof NbAnimConfig>(k: K): NbAnimConfig[K] | '__mixed' => {
    const vs = T.map((e) => Object.assign({}, ANIM_DEFAULT, (e.customData && e.customData.nbAnim) || {})[k]);
    const f = JSON.stringify(vs[0]);
    return vs.every((v) => JSON.stringify(v) === f) ? vs[0] : '__mixed';
  };
  const head = el(
    'div',
    { class: 'nb-row', 'data-tip': 'تفعيل أو إيقاف حركة الحدود' },
    `<span>${onCount ? (onCount === T.length ? 'الأنيميشن مُفعّل' : `مُفعّل على ${onCount} من ${T.length}`) : 'تفعيل حركة الحدود'}</span>`
  );
  head.appendChild(switchEl(onCount > 0, (v) => setAnim({ on: v })));
  b.appendChild(head);

  b.appendChild(sub('قوالب سريعة'));
  const pr = el('div', { class: 'nb-presets' });
  ANIM_PRESETS.forEach((p) => {
    const btn = el('button', { class: 'nb-preset', 'data-tip': 'تطبيق قالب «' + p.name + '»' }, ic(p.icon, 17) + `<span>${p.name}</span>`);
    btn.onclick = () => setAnim(Object.assign({ on: true }, p.v));
    pr.appendChild(btn);
  });
  b.appendChild(pr);

  if (!onCount) {
    b.appendChild(
      el(
        'p',
        { class: 'nb-note', style: 'margin:10px 0 0;font-size:11.5px' },
        ic('info', 13) + '<span>أضف تأثيرات حركية حية لحدود الأشكال والإطارات والمسارات: توهج نيون، دوران طيف الألوان، وتدفق الخطوط المتقطعة.</span>'
      )
    );
    return;
  }

  b.appendChild(sub('نمط الحركة — Stroke Animation Mode'));
  const modes = el('div', { class: 'nb-modes' });
  [
    ['glow', 'sun', 'نبض التوهج', 'Glow Pulse'],
    ['hue', 'rainbow', 'دوران الطيف', 'Hue Shift'],
    ['dash', 'ants', 'تدفق متقطع', 'Dash Flow']
  ].forEach(([k, i, ar, en]) => {
    const key = k as 'glow' | 'hue' | 'dash';
    const v = val(key);
    const c = el(
      'button',
      { class: 'nb-mode-c' + (v === true ? ' on' : v === '__mixed' ? ' mixed' : ''), 'data-m': k, 'data-tip': `${ar} — ${en}` },
      ic(i, 20) + `<b>${ar}</b><span>${en}</span>`
    );
    c.onclick = () => setAnim({ [key]: v !== true });
    modes.appendChild(c);
  });
  b.appendChild(modes);

  const glowOn = val('glow') !== false;
  const flowOn = val('dash') !== false || val('hue') !== false;

  b.appendChild(sub('السرعة والمدة — Duration'));
  const dv = val('duration');
  const dr = el('div', { class: 'nb-row' });
  const drng = el('input', { type: 'range', min: '0.2', max: '10', step: '0.1', value: dv === '__mixed' ? 2.4 : dv });
  const dout = el('output', { style: 'width:40px' }, dv === '__mixed' ? '—' : (+dv).toFixed(1) + 's');
  drng.oninput = () => {
    dout.textContent = (+drng.value).toFixed(1) + 's';
    setAnim({ duration: +drng.value }, false);
  };
  drng.onchange = () => setAnim({ duration: +drng.value }, true);
  dr.append(drng, dout);
  b.appendChild(dr);
  b.appendChild(el('div', { class: 'nb-scale' }, '<span>سريع 0.2s</span><span>هادئ 10s</span>'));

  b.appendChild(sub('انتشار التوهج — Glow Spread'));
  const gv = val('spread');
  const gr = el('div', { class: 'nb-row' + (glowOn ? '' : ' dis') });
  const grng = el('input', { type: 'range', min: '0', max: '50', step: '1', value: gv === '__mixed' ? 16 : gv });
  const gout = el('output', { style: 'width:40px' }, gv === '__mixed' ? '—' : gv + 'px');
  grng.oninput = () => {
    gout.textContent = grng.value + 'px';
    setAnim({ spread: +grng.value }, false);
  };
  grng.onchange = () => setAnim({ spread: +grng.value }, true);
  gr.append(grng, gout);
  b.appendChild(gr);

  b.appendChild(sub('اتجاه التدفق — Flow Direction'));
  const dirSeg = segEl(
    [
      { v: 'fwd' as const, icon: 'orient', text: 'أمامي', tip: 'Forward / Clockwise', size: 15 },
      { v: 'rev' as const, icon: 'rotate', text: 'عكسي', tip: 'Reverse / Counter-Clockwise', size: 15 }
    ],
    val('dir'),
    (v) => setAnim({ dir: v })
  );
  if (!flowOn) dirSeg.classList.add('dis');
  b.appendChild(dirSeg);

  b.appendChild(sub('محفّز التشغيل — Animation Trigger'));
  b.appendChild(
    segEl(
      [
        { v: 'loop' as const, icon: 'infinity', text: 'دائم', tip: 'Loop Always — تشغيل مستمر', size: 14 },
        { v: 'hover' as const, icon: 'pointer', text: 'تمرير', tip: 'On Hover Only — عند مرور الفأرة', size: 14 },
        { v: 'select' as const, icon: 'scan', text: 'تحديد', tip: 'On Select Only — عند التحديد', size: 14 },
        { v: 'paused' as const, icon: 'pause', text: 'إيقاف', tip: 'Paused — تجميد عند اللحظة الحالية', size: 14 }
      ],
      val('trigger'),
      (v) => setAnim({ trigger: v }),
      'nb-seg-sm'
    )
  );

  b.appendChild(sub('دالة التوقيت — Timing Function'));
  b.appendChild(
    segEl(
      [
        { v: 'linear' as const, icon: 'line', text: 'Linear', tip: 'حركة خطية ثابتة', size: 15 },
        { v: 'ease' as const, icon: 'wave', text: 'Ease-in-out', tip: 'حركة تموجية انسيابية', size: 15 }
      ],
      val('timing'),
      (v) => setAnim({ timing: v })
    )
  );

  const mr = el(
    'div',
    { class: 'nb-row', style: 'margin-top:12px', 'data-tip': 'استبدال الحد الأصلي بالحد المتحرك' },
    '<span>استبدال الحد الأصلي بالحد المتحرك</span>'
  );
  mr.appendChild(switchEl(val('mask') !== false, (v) => setAnim({ mask: v })));
  b.appendChild(mr);
  b.appendChild(
    actGrid([
      [
        'orient',
        'مزامنة إيقاع كل الحركات',
        () => {
          animResync();
          toast('تمت مزامنة الحركات', 'ok');
        }
      ],
      [
        uiPrefs.animPaused ? 'infinity' : 'pause',
        uiPrefs.animPaused ? 'تشغيل كل الحركات' : 'إيقاف كل الحركات مؤقتاً',
        toggleAllAnim
      ],
      ['trash', 'إزالة الأنيميشن من المحدد', () => setAnim({ on: false }), false, 'danger']
    ])
  );
}

export function toggleAllAnim(): void {
  uiPrefs.animPaused = !uiPrefs.animPaused;
  saveUi();
  ensureAnimHost();
  hooks.refreshStatus();
  hooks.schedulePropsRebuild();
  toast(uiPrefs.animPaused ? 'تم إيقاف كل الحركات مؤقتاً' : 'تم تشغيل كل الحركات', 'ok');
}
