import { elBox } from '../core/scene';
import { api, lastAppState, lastElements } from '../core/state';
import { uiPrefs } from '../core/storage';
import type { NbAppState, NbElement } from '../types/board';

interface OverlayBand {
  band: number;
  host: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  originX: number;
  originY: number;
  scale: number;
  desiredScale: number;
  contentSig: string;
  renderSeq: number;
  inFlight: boolean;
  pendingArgs: (() => void) | null;
}

const BAND_PAD = 32;
const OVERLAP_MARGIN = 48;
const MAX_TEX_DIM = 3600;

let overlayRoot: HTMLDivElement | null = null;
const bands = new Map<number, OverlayBand>();
const elementBandMap = new Map<string, number>();
const embedIndexMap = new Map<string, number>();
let activeEmbedBand = -1;
let zoomSettleT: ReturnType<typeof setTimeout> | null = null;
let lastZoomRenderT = 0;
let domSyncRaf = 0;
let rootWaitRaf = 0;

function ensureOverlayRoot(): HTMLDivElement | null {
  const ic = document.querySelector('.excalidraw canvas.excalidraw__canvas.interactive');
  const parent = ic?.parentNode as HTMLElement | null;
  if (!parent) return null;
  if (!overlayRoot) {
    overlayRoot = document.createElement('div');
    overlayRoot.id = 'nb-embed-layers';
    overlayRoot.setAttribute('aria-hidden', 'true');
  }
  if (overlayRoot.parentNode !== parent) {
    parent.insertBefore(overlayRoot, ic);
  }
  return overlayRoot;
}

function rotatedElBox(e: NbElement): { x1: number; y1: number; x2: number; y2: number } {
  const b = elBox(e);
  const pad = (e.strokeWidth || 0) * 0.5;
  const x1 = b.x1 - pad;
  const y1 = b.y1 - pad;
  const x2 = b.x2 + pad;
  const y2 = b.y2 + pad;
  if (!e.angle) return { x1, y1, x2, y2 };
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const cos = Math.cos(e.angle);
  const sin = Math.sin(e.angle);
  let rx1 = Infinity;
  let ry1 = Infinity;
  let rx2 = -Infinity;
  let ry2 = -Infinity;
  for (const [px, py] of [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2]
  ]) {
    const dx = px - cx;
    const dy = py - cy;
    const nx = cx + dx * cos - dy * sin;
    const ny = cy + dx * sin + dy * cos;
    if (nx < rx1) rx1 = nx;
    if (ny < ry1) ry1 = ny;
    if (nx > rx2) rx2 = nx;
    if (ny > ry2) ry2 = ny;
  }
  return { x1: rx1, y1: ry1, x2: rx2, y2: ry2 };
}

function boxesOverlap(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number },
  margin: number
): boolean {
  return !(a.x2 + margin < b.x1 || a.x1 - margin > b.x2 || a.y2 + margin < b.y1 || a.y1 - margin > b.y2);
}

function traceEmbedClipRect(ctx: CanvasRenderingContext2D, emb: NbElement): void {
  const w = Math.max(1, Math.abs(emb.width || 0));
  const h = Math.max(1, Math.abs(emb.height || 0));
  const cx = emb.x + w / 2;
  const cy = emb.y + h / 2;
  let r = 0;
  if (emb.roundness) {
    const m = Math.min(w, h);
    r = emb.roundness.type === 3 ? (m <= 128 ? m * 0.25 : 32) : m * 0.25;
  }
  ctx.save();
  ctx.translate(cx, cy);
  if (emb.angle) ctx.rotate(emb.angle);
  ctx.translate(-w / 2, -h / 2);
  ctx.beginPath();
  if (r > 0) {
    const cr = Math.min(r, w / 2, h / 2);
    ctx.moveTo(cr, 0);
    ctx.lineTo(w - cr, 0);
    ctx.arcTo(w, 0, w, cr, cr);
    ctx.lineTo(w, h - cr);
    ctx.arcTo(w, h, w - cr, h, cr);
    ctx.lineTo(cr, h);
    ctx.arcTo(0, h, 0, h - cr, cr);
    ctx.lineTo(0, cr);
    ctx.arcTo(0, 0, cr, 0, cr);
  } else {
    ctx.rect(0, 0, w, h);
  }
  ctx.closePath();
  ctx.restore();
}

function computeZ(band: number): number {
  if (activeEmbedBand !== -1 && band > activeEmbedBand) {
    return 211 + Math.min(band - activeEmbedBand - 1, 40) * 2;
  }
  return 1 + Math.min(band, 85) * 2;
}

export function getElementEmbedZIndex(elementId: string): number {
  const embIdx = embedIndexMap.get(elementId);
  if (embIdx !== undefined) {
    return embIdx === activeEmbedBand ? 211 : 3 + Math.min(embIdx, 85) * 2;
  }
  const band = elementBandMap.get(elementId) || 0;
  if (band <= 0) return 1;
  return computeZ(band);
}

function applyEmbedContainerZIndexes(embeds: NbElement[], activeId: string | null): boolean {
  const excal = document.querySelector('#excal-root .excalidraw');
  if (!excal) return false;
  const containers = [...excal.querySelectorAll<HTMLElement>('.excalidraw__embeddable-container')];
  for (let i = 0; i < containers.length; i++) {
    const emb = embeds[i];
    if (!emb) break;
    const z = emb.id === activeId ? 210 : 2 + Math.min(i, 85) * 2;
    const zs = String(z);
    if (containers[i].style.zIndex !== zs) containers[i].style.zIndex = zs;
  }
  return containers.length === embeds.length;
}

function applyBandTransform(layer: OverlayBand, s: NbAppState): void {
  if (!layer.canvas) return;
  const z = s.zoom.value;
  const sx = (layer.originX + s.scrollX) * z;
  const sy = (layer.originY + s.scrollY) * z;
  const tf = `translate(${sx}px, ${sy}px) scale(${z})`;
  if (layer.canvas.style.transform !== tf) layer.canvas.style.transform = tf;
}

function renderBand(
  layer: OverlayBand,
  bandEls: NbElement[],
  belowEmbeds: NbElement[],
  files: Record<string, any>,
  desiredScale: number,
  sig: string,
  appState: NbAppState
): void {
  if (layer.inFlight) {
    layer.pendingArgs = () => renderBand(layer, bandEls, belowEmbeds, files, desiredScale, sig, appState);
    return;
  }
  const lib = window.ExcalidrawLib;
  if (!lib || typeof lib.exportToCanvas !== 'function' || typeof lib.getCommonBounds !== 'function') return;

  layer.inFlight = true;
  layer.pendingArgs = null;
  const seq = ++layer.renderSeq;

  const [minX, minY, maxX, maxY] = lib.getCommonBounds(bandEls);
  const rawW = Math.max(1, maxX - minX + BAND_PAD * 2);
  const rawH = Math.max(1, maxY - minY + BAND_PAD * 2);
  const effectiveScale = Math.max(0.25, Math.min(desiredScale, MAX_TEX_DIM / Math.max(rawW, rawH)));

  lib
    .exportToCanvas({
      elements: bandEls,
      files,
      exportPadding: BAND_PAD,
      appState: {
        ...appState,
        exportBackground: false,
        exportWithDarkMode: false,
        exportScale: effectiveScale,
        viewBackgroundColor: 'transparent'
      }
    })
    .then((exported) => {
      if (seq !== layer.renderSeq || !layer.host.isConnected) return;
      const cssW = exported.width / effectiveScale;
      const cssH = exported.height / effectiveScale;
      const extraTop = cssH - rawH > 2 ? cssH - rawH : 0;
      const originX = minX - BAND_PAD;
      const originY = minY - BAND_PAD - extraTop;

      const ctx = exported.getContext('2d');
      if (ctx && belowEmbeds.length) {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-in';
        ctx.scale(effectiveScale, effectiveScale);
        ctx.translate(-originX, -originY);
        ctx.fillStyle = '#000';
        for (const emb of belowEmbeds) {
          traceEmbedClipRect(ctx, emb);
          ctx.fill();
        }
        ctx.restore();
      }

      exported.className = 'nb-embed-overlay-canvas';
      exported.style.width = cssW + 'px';
      exported.style.height = cssH + 'px';
      layer.originX = originX;
      layer.originY = originY;
      layer.scale = effectiveScale;
      layer.desiredScale = desiredScale;
      layer.contentSig = sig;
      layer.canvas = exported;
      layer.host.replaceChildren(exported);
      applyBandTransform(layer, lastAppState || appState);
    })
    .catch(() => {})
    .finally(() => {
      layer.inFlight = false;
      if (layer.pendingArgs) {
        const next = layer.pendingArgs;
        layer.pendingArgs = null;
        next();
      }
    });
}

export function clearEmbedLayers(): void {
  elementBandMap.clear();
  embedIndexMap.clear();
  activeEmbedBand = -1;
  bands.forEach((b) => b.host.remove());
  bands.clear();
  if (zoomSettleT) {
    clearTimeout(zoomSettleT);
    zoomSettleT = null;
  }
  if (domSyncRaf) {
    cancelAnimationFrame(domSyncRaf);
    domSyncRaf = 0;
  }
  if (rootWaitRaf) {
    cancelAnimationFrame(rootWaitRaf);
    rootWaitRaf = 0;
  }
}

export function syncEmbedLayers(elements: NbElement[], appState: NbAppState): void {
  if (!elements || !appState) return;
  const live = elements.filter((e) => !e.isDeleted);
  const embeds = live.filter((e) => e.type === 'embeddable' && !!e.validated);
  const activeId = appState.activeEmbeddable?.state === 'active' ? appState.activeEmbeddable.element?.id || null : null;

  if (!embeds.length) {
    if (bands.size || elementBandMap.size || embedIndexMap.size) clearEmbedLayers();
    return;
  }

  activeEmbedBand = activeId ? embeds.findIndex((e) => e.id === activeId) : -1;
  embedIndexMap.clear();
  embeds.forEach((e, idx) => embedIndexMap.set(e.id, idx));

  const containersReady = applyEmbedContainerZIndexes(embeds, activeId);
  if (!containersReady && !domSyncRaf) {
    domSyncRaf = requestAnimationFrame(() => {
      domSyncRaf = 0;
      const curEls = api ? api.getSceneElements() : lastElements;
      const curState = api ? api.getAppState() : lastAppState;
      const curLive = curEls.filter((e) => !e.isDeleted);
      const curEmb = curLive.filter((e) => e.type === 'embeddable' && !!e.validated);
      const curActiveId = curState?.activeEmbeddable?.state === 'active' ? curState.activeEmbeddable.element?.id || null : null;
      applyEmbedContainerZIndexes(curEmb, curActiveId);
    });
  }

  const root = ensureOverlayRoot();
  if (!root) {
    if (!rootWaitRaf) {
      rootWaitRaf = requestAnimationFrame(() => {
        rootWaitRaf = 0;
        if (api) syncEmbedLayers(api.getSceneElements(), api.getAppState());
        else if (lastAppState) syncEmbedLayers(lastElements, lastAppState);
      });
    }
    return;
  }

  elementBandMap.clear();
  const embBoxes = embeds.map((e) => rotatedElBox(e));
  const bandElsMap = new Map<number, NbElement[]>();
  const rawBandOf = new Map<string, number>();

  let curBand = 0;
  for (const e of live) {
    if (e.type === 'embeddable' && e.validated) {
      curBand++;
      rawBandOf.set(e.id, curBand);
      continue;
    }
    rawBandOf.set(e.id, curBand);
  }

  /* Keep bound text in the exact band of its container */
  for (const e of live) {
    const band = e.type === 'text' && e.containerId && rawBandOf.has(e.containerId) ? rawBandOf.get(e.containerId)! : rawBandOf.get(e.id) || 0;
    elementBandMap.set(e.id, band);
  }

  /* Only exclude text currently being edited in the .excalidraw-wysiwyg DOM overlay;
     active freedraw/shapes must still render over embeds while drawing */
  const editingId = appState.editingElement?.type === 'text' ? appState.editingElement.id : null;
  const includedIds = new Set<string>();
  const byId = new Map(live.map((e) => [e.id, e]));

  for (const e of live) {
    if (e.type === 'embeddable' && e.validated) continue;
    const band = elementBandMap.get(e.id) || 0;
    if (band <= 0) continue;
    const box = rotatedElBox(e);
    let overlaps = false;
    for (let j = 0; j < band; j++) {
      if ((embeds[j].opacity ?? 100) <= 0) continue;
      if (boxesOverlap(box, embBoxes[j], OVERLAP_MARGIN)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) includedIds.add(e.id);
  }

  /* Include bound text <-> container pairs consistently */
  for (const id of [...includedIds]) {
    const e = byId.get(id);
    if (!e) continue;
    if (e.containerId && byId.has(e.containerId)) includedIds.add(e.containerId);
    if (e.boundElements) {
      for (const b of e.boundElements) {
        if (b.type === 'text' && byId.has(b.id)) includedIds.add(b.id);
      }
    }
  }

  for (const e of live) {
    if (!includedIds.has(e.id) || e.id === editingId) continue;
    const band = elementBandMap.get(e.id) || 0;
    if (band <= 0) continue;
    let arr = bandElsMap.get(band);
    if (!arr) {
      arr = [];
      bandElsMap.set(band, arr);
    }
    arr.push(e);
  }

  /* Remove stale bands */
  for (const [b, layer] of bands) {
    if (!bandElsMap.has(b)) {
      layer.renderSeq++;
      layer.host.remove();
      bands.delete(b);
    }
  }

  const files = api ? api.getFiles() : {};
  const zoom = appState.zoom.value;
  const dpr = window.devicePixelRatio || 1;
  const desiredScale = Math.min(3, Math.max(1, zoom * dpr));
  const fontKey = JSON.stringify(uiPrefs.fontMap);

  for (const [b, bEls] of bandElsMap) {
    let layer = bands.get(b);
    if (!layer) {
      const host = document.createElement('div');
      host.className = 'nb-embed-overlay-band';
      host.dataset.band = String(b);
      root.appendChild(host);
      layer = {
        band: b,
        host,
        canvas: null,
        originX: 0,
        originY: 0,
        scale: desiredScale,
        desiredScale,
        contentSig: '',
        renderSeq: 0,
        inFlight: false,
        pendingArgs: null
      };
      bands.set(b, layer);
    } else if (layer.host.parentNode !== root) {
      root.appendChild(layer.host);
    }

    layer.host.style.zIndex = String(computeZ(b));
    applyBandTransform(layer, appState);

    const belowEmbeds = embeds.slice(0, b).filter((m) => (m.opacity ?? 100) > 0);
    const sig =
      bEls
        .map((x) => `${x.id}:${x.version}:${x.versionNonce}:${x.points ? x.points.length : 0}:${x.fileId && files[x.fileId] ? 1 : 0}`)
        .join('|') +
      '#' +
      belowEmbeds
        .map((m) => `${m.x.toFixed(1)}:${m.y.toFixed(1)}:${m.width.toFixed(1)}:${m.height.toFixed(1)}:${(m.angle || 0).toFixed(3)}:${m.roundness?.type || 0}:${m.opacity ?? 100}`)
        .join('|') +
      '#' +
      fontKey;

    const contentChanged = sig !== layer.contentSig;
    const zoomDrift = layer.canvas
      ? Math.abs(desiredScale - layer.desiredScale) / Math.max(0.25, layer.desiredScale) > 0.25
      : true;

    if (contentChanged) {
      renderBand(layer, bEls, belowEmbeds, files, desiredScale, sig, appState);
    } else if (zoomDrift) {
      const now = performance.now();
      if (now - lastZoomRenderT > 140) {
        lastZoomRenderT = now;
        renderBand(layer, bEls, belowEmbeds, files, desiredScale, sig, appState);
      } else {
        if (zoomSettleT) clearTimeout(zoomSettleT);
        zoomSettleT = setTimeout(() => {
          zoomSettleT = null;
          if (api) syncEmbedLayers(api.getSceneElements(), api.getAppState());
        }, 140);
      }
    }
  }
}
