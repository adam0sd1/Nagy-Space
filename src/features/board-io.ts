import { $, modalOpen, progress, progressDone, toast } from '../core/dom';
import { applyFonts } from '../core/fonts';
import { ic } from '../core/icons';
import { applyBg, dropToScene, elBox, viewCenter } from '../core/scene';
import { api, classroomRuntime, hooks, lastAppState, setPropsSig, setSelSnap } from '../core/state';
import { getBoardKey, htmlReg, idb, mdReg, saveRegs, saveUi, setHtmlReg, setMdReg, uiPrefs } from '../core/storage';
import type { NbElement } from '../types/board';
import { animGeom, animOf, clearAnimNodes, effectiveStroke } from './border-dynamics';
import { clearBrushNodes, drawBrushElementsOnCanvas } from './brush-tips';
import { clearEmbedLayers } from './embed-layers';
import { createHtmlBlock, createMdBlock, mdParse } from './md-studio';
import { extractLivePdfRegs, getPdfExportSnapshotCanvas, pdfReg, resetPdfRegistry, restoreSerializedPdfRegs } from './pdf-viewer';
import { resolveEmojiAssetUrl } from './telegram-emojis';
import { isToolAllowed } from './tools';

const safeName = (): string =>
  (uiPrefs.fileName || 'nagy-space').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'nagy-space';

function download(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function extractLiveRegs(elements: NbElement[]): { md: Record<string, string>; html: Record<string, string> } {
  const liveMd: Record<string, string> = {};
  const liveHtml: Record<string, string> = {};
  for (const e of elements) {
    if (e.isDeleted || !e.link) continue;
    if (e.link.startsWith('nboard://md/')) {
      const id = e.link.slice(12);
      if (id in mdReg) liveMd[id] = mdReg[id];
    } else if (e.link.startsWith('nboard://html/')) {
      const id = e.link.slice(14);
      if (id in htmlReg) liveHtml[id] = htmlReg[id];
    }
  }
  return { md: liveMd, html: liveHtml };
}

export function saveNboard(): void {
  if (!api) return;
  const els = api.getSceneElements();
  const data = JSON.parse(window.ExcalidrawLib.serializeAsJSON(els, api.getAppState(), api.getFiles(), 'local'));
  data.type = 'nagy-board';
  data.nboardVersion = 2;
  data.appState = Object.assign({}, data.appState, { viewBackgroundColor: uiPrefs.bg });
  const liveRegs = extractLiveRegs(els);
  const livePdf = extractLivePdfRegs(els);
  data.nagy = {
    md: liveRegs.md,
    html: liveRegs.html,
    ...(Object.keys(livePdf).length ? { pdf: livePdf } : {}),
    bg: uiPrefs.bg,
    name: uiPrefs.fileName,
    fontMap: { ...uiPrefs.fontMap }
  };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), safeName() + '.nboard');
  toast('تم حفظ اللوحة بامتداد ‎.nboard', 'ok');
}

const SNAP_EMBED_CSS = `
  *{box-sizing:border-box}
  .nb-snap-root{width:100%;height:100%;overflow:hidden;background:#1b1e27;color:#e7e9f0;
    font-family:Tajawal,Cairo,'Segoe UI',Tahoma,sans-serif;padding:18px 22px;direction:rtl;text-align:right;
    font-size:15px;line-height:1.75}
  .nb-snap-root h1{color:#f2c25b;font-size:1.7em;margin:0 0 10px;border-bottom:2px solid rgba(242,194,91,.25);padding-bottom:6px}
  .nb-snap-root h2{color:#7aa2ff;font-size:1.38em;margin:14px 0 8px}
  .nb-snap-root h3{color:#5fd4a0;font-size:1.18em;margin:12px 0 6px}
  .nb-snap-root p{margin:8px 0}
  .nb-snap-root a{color:#7aa2ff}
  .nb-snap-root blockquote{border-right:3px solid #7aa2ff;margin:10px 0;padding:6px 12px;background:#232734;border-radius:8px;color:#c7cfe0}
  .nb-snap-root code{background:#11131a;border:1px solid #2f3443;border-radius:5px;padding:1px 6px;font-family:monospace;font-size:13px;direction:ltr}
  .nb-snap-root pre{background:#11131a;border:1px solid #2f3443;border-radius:10px;padding:12px;overflow:hidden;direction:ltr;text-align:left}
  .nb-snap-root pre code{border:none;padding:0;color:#c9d1e3}
  .nb-snap-root table{border-collapse:collapse;width:100%;margin:10px 0}
  .nb-snap-root th,.nb-snap-root td{border:1px solid #2f3443;padding:6px 10px}
  .nb-snap-root th{background:#232734;color:#f2c25b}
  .nb-snap-root ul,.nb-snap-root ol{margin:8px 0;padding-right:20px}
  .nb-snap-root .nb-math{margin:10px 0;padding:8px;text-align:center;direction:ltr;background:rgba(122,162,255,.07);border-radius:8px}
  .nb-snap-root .katex-mathml{display:none}
`;

function sanitizeForeignHtml(rawHtml: string): string {
  try {
    const tpl = document.createElement('template');
    tpl.innerHTML = rawHtml;
    const root = tpl.content;
    root.querySelectorAll('script,link,iframe,object,embed,video,audio').forEach((n) => n.remove());
    root.querySelectorAll('*').forEach((node) => {
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith('on')) {
          node.removeAttribute(attr.name);
        } else if (
          (name === 'src' || name === 'href' || name === 'xlink:href') &&
          val &&
          !val.startsWith('data:') &&
          !val.startsWith('#')
        ) {
          if (node.tagName.toLowerCase() === 'img') {
            node.remove();
            return;
          }
          if (name === 'src') node.removeAttribute(attr.name);
        }
      }
    });
    const wrapper = document.createElement('div');
    wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    wrapper.className = 'nb-snap-root';
    wrapper.setAttribute('dir', 'rtl');
    wrapper.appendChild(root);
    return new XMLSerializer().serializeToString(wrapper);
  } catch {
    return '';
  }
}

async function rasterizeEmbedHtml(rawHtml: string, w: number, h: number): Promise<HTMLImageElement | null> {
  const xhtml = sanitizeForeignHtml(rawHtml);
  if (!xhtml) return null;
  const cw = Math.max(120, Math.min(1400, Math.round(w)));
  const ch = Math.max(90, Math.min(1200, Math.round(h)));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}">` +
    `<foreignObject width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%">` +
    `<style>${SNAP_EMBED_CSS}</style>` +
    xhtml +
    `</div></foreignObject></svg>`;

  return await new Promise<HTMLImageElement | null>((resolve) => {
    let settled = false;
    const finish = (img: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(img);
    };
    const timer = setTimeout(() => finish(null), 850);
    const img = new Image();
    img.onload = () => {
      clearTimeout(timer);
      finish(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}

function traceRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const cr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.arcTo(x + w, y, x + w, y + cr, cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.arcTo(x + w, y + h, x + w - cr, y + h, cr);
  ctx.lineTo(x + cr, y + h);
  ctx.arcTo(x, y + h, x, y + h - cr, cr);
  ctx.lineTo(x, y + cr);
  ctx.arcTo(x, y, x + cr, y, cr);
  ctx.closePath();
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const rawLines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = word;
        if (out.length >= maxLines) return out;
      } else {
        line = test;
      }
    }
    if (line) {
      out.push(line);
      if (out.length >= maxLines) return out;
    }
  }
  return out;
}

async function drawEmbedOnExportCanvas(
  ctx: CanvasRenderingContext2D,
  e: NbElement,
  originX: number,
  originY: number,
  scale: number
): Promise<void> {
  const link = e.link || '';
  const box = elBox(e);
  const w = Math.max(10, Math.abs(box.x2 - box.x1));
  const h = Math.max(10, Math.abs(box.y2 - box.y1));
  const cx = (box.x1 + box.x2) / 2;
  const cy = (box.y1 + box.y2) / 2;

  let mdImg: HTMLImageElement | null = null;
  let htmlImg: HTMLImageElement | null = null;
  let pdfCanvas: HTMLCanvasElement | null = null;
  if (link.startsWith('nboard://pdf/')) {
    const id = link.slice('nboard://pdf/'.length);
    pdfCanvas = await getPdfExportSnapshotCanvas(id);
  } else if (link.startsWith('nboard://md/')) {
    const id = link.slice('nboard://md/'.length);
    const mdSource = mdReg[id] || '';
    mdImg = await rasterizeEmbedHtml(mdParse(mdSource).body, w, h);
  } else if (link.startsWith('nboard://html/')) {
    const id = link.slice('nboard://html/'.length);
    const htmlSource = htmlReg[id] || '';
    htmlImg = await rasterizeEmbedHtml(htmlSource, w, h);
  }

  ctx.save();
  ctx.globalAlpha = (e.opacity == null ? 100 : e.opacity) / 100;
  ctx.scale(scale, scale);
  ctx.translate(-originX, -originY);
  if (e.angle) {
    ctx.translate(cx, cy);
    ctx.rotate(e.angle);
    ctx.translate(-cx, -cy);
  }

  let r = 10;
  if (e.roundness) {
    const m = Math.min(w, h);
    r = e.roundness.type === 3 ? (m <= 128 ? m * 0.25 : 32) : m * 0.25;
  }

  traceRoundedRect(ctx, box.x1, box.y1, w, h, r);
  ctx.save();
  ctx.clip();

  if (link.startsWith('nboard://pdf/')) {
    const id = link.slice('nboard://pdf/'.length);
    const rec = pdfReg[id];
    const barH = 34;
    ctx.fillStyle = '#0f172c';
    ctx.fillRect(box.x1, box.y1, w, h);
    ctx.fillStyle = '#172340';
    ctx.fillRect(box.x1, box.y1, w, barH);
    ctx.fillStyle = '#4D8DFF';
    ctx.font = 'bold 12px Tajawal, Cairo, sans-serif';
    ctx.textAlign = 'right';
    const titleTxt = `${rec?.name || e.customData?.nbPdfName || 'PDF'} (${rec?.currentPage || e.customData?.nbPdfPage || 1}/${rec?.numPages || e.customData?.nbPdfNumPages || 1})`;
    ctx.fillText(titleTxt.slice(0, 60), box.x2 - 14, box.y1 + 21);
    if (pdfCanvas) {
      const availW = Math.max(10, w - 16);
      const availH = Math.max(10, h - barH - 14);
      const ratio = Math.min(availW / Math.max(1, pdfCanvas.width), availH / Math.max(1, pdfCanvas.height));
      const dw = pdfCanvas.width * ratio;
      const dh = pdfCanvas.height * ratio;
      const dx = box.x1 + (w - dw) / 2;
      const dy = box.y1 + barH + Math.max(6, (availH - dh) / 2);
      ctx.drawImage(pdfCanvas, dx, dy, dw, dh);
    }
  } else if (link.startsWith('nboard://md/')) {
    const id = link.slice('nboard://md/'.length);
    const mdSource = mdReg[id] || '';
    ctx.fillStyle = '#1b1e27';
    ctx.fillRect(box.x1, box.y1, w, h);
    let drew = false;
    if (mdImg) {
      try {
        ctx.drawImage(mdImg, box.x1, box.y1, w, h);
        drew = true;
      } catch {}
    }
    if (!drew) {
      ctx.fillStyle = '#232734';
      ctx.fillRect(box.x1, box.y1, w, 34);
      ctx.fillStyle = '#7aa2ff';
      ctx.font = 'bold 13px Tajawal, Cairo, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('Markdown', box.x2 - 14, box.y1 + 22);
      const plain = mdSource.replace(/[#>*`$]+/g, ' ').trim();
      ctx.fillStyle = '#e7e9f0';
      ctx.font = '14px Tajawal, Cairo, sans-serif';
      const lines = wrapTextLines(ctx, plain || 'مستند Markdown', Math.max(60, w - 32), Math.floor((h - 56) / 22));
      lines.forEach((ln, idx) => ctx.fillText(ln, box.x2 - 16, box.y1 + 58 + idx * 22));
    }
  } else if (link.startsWith('nboard://html/')) {
    const id = link.slice('nboard://html/'.length);
    const htmlSource = htmlReg[id] || '';
    ctx.fillStyle = '#1b1e27';
    ctx.fillRect(box.x1, box.y1, w, h);
    let drew = false;
    if (htmlImg) {
      try {
        ctx.drawImage(htmlImg, box.x1, box.y1, w, h);
        drew = true;
      } catch {}
    }
    if (!drew) {
      ctx.fillStyle = '#232734';
      ctx.fillRect(box.x1, box.y1, w, 34);
      ctx.fillStyle = '#5fd4a0';
      ctx.font = 'bold 13px Tajawal, Cairo, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('HTML تفاعلي', box.x2 - 14, box.y1 + 22);
      const plain = htmlSource.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      ctx.fillStyle = '#e7e9f0';
      ctx.font = '13px Tajawal, Cairo, sans-serif';
      const lines = wrapTextLines(ctx, plain || 'محتوى HTML مدمج', Math.max(60, w - 32), Math.floor((h - 56) / 20));
      lines.forEach((ln, idx) => ctx.fillText(ln, box.x2 - 16, box.y1 + 58 + idx * 20));
    }
  } else {
    ctx.fillStyle = '#161922';
    ctx.fillRect(box.x1, box.y1, w, h);
    const barH = Math.min(36, Math.max(26, h * 0.12));
    ctx.fillStyle = '#1f2433';
    ctx.fillRect(box.x1, box.y1, w, barH);
    let hostLabel = link || 'تضمين ويب';
    try {
      const u = new URL(link);
      hostLabel = u.hostname + (u.pathname !== '/' ? u.pathname : '');
    } catch {}
    ctx.fillStyle = '#7aa2ff';
    ctx.beginPath();
    ctx.arc(box.x1 + 16, box.y1 + barH / 2, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e7e9f0';
    ctx.font = 'bold 12px Tajawal, Cairo, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(hostLabel.slice(0, 56), box.x1 + 28, box.y1 + barH / 2 + 4);
    ctx.fillStyle = '#8b93a7';
    ctx.font = '13px Tajawal, Cairo, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('تضمين صفحة ويب', box.x1 + w / 2, box.y1 + h / 2 + 12);
  }

  ctx.restore();
  traceRoundedRect(ctx, box.x1, box.y1, w, h, r);
  ctx.strokeStyle = e.strokeColor && e.strokeColor !== 'transparent' ? e.strokeColor : 'rgba(255,255,255,0.16)';
  ctx.lineWidth = Math.max(1, e.strokeWidth || 1.5);
  ctx.stroke();
  ctx.restore();
}

function getElementOuterBounds(e: NbElement): [number, number, number, number] {
  const b = elBox(e);
  const swPad = Math.max(2, (e.strokeWidth || 1) * 0.75);
  const anim = animOf(e);
  const glowPad = anim?.glow ? Math.max(4, anim.spread * 1.35) : 0;
  const frameTopPad = e.type === 'frame' || e.type === 'magicframe' ? 28 : 0;
  const pad = swPad + glowPad;

  const x1 = b.x1 - pad;
  const y1 = b.y1 - pad - frameTopPad;
  const x2 = b.x2 + pad;
  const y2 = b.y2 + pad;

  if (!e.angle) return [x1, y1, x2, y2];
  const cx = (b.x1 + b.x2) / 2;
  const cy = (b.y1 + b.y2) / 2;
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
  return [rx1, ry1, rx2, ry2];
}

function paintExportBackgroundAndGrid(
  ctx: CanvasRenderingContext2D,
  outW: number,
  outH: number,
  originX: number,
  originY: number,
  scale: number
): void {
  ctx.fillStyle = uiPrefs.bg && uiPrefs.bg !== 'transparent' ? uiPrefs.bg : '#0f1117';
  ctx.fillRect(0, 0, outW, outH);

  if (!uiPrefs.grid) return;
  let step = Math.max(8, uiPrefs.gridSize || 24);
  while (step * scale < 10) step *= 2;

  const minSceneX = originX;
  const minSceneY = originY;
  const maxSceneX = originX + outW / scale;
  const maxSceneY = originY + outH / scale;
  const startX = Math.floor(minSceneX / step) * step;
  const startY = Math.floor(minSceneY / step) * step;

  ctx.save();
  ctx.fillStyle = uiPrefs.dot || 'rgba(255,255,255,.12)';
  const r = Math.max(0.8, 1.3 * Math.min(1.5, scale));
  for (let gx = startX; gx <= maxSceneX; gx += step) {
    const px = (gx - originX) * scale;
    for (let gy = startY; gy <= maxSceneY; gy += step) {
      const py = (gy - originY) * scale;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export async function exportBoardPngBlob(): Promise<Blob | null> {
  if (!api) return null;
  const visible = api
    .getSceneElements()
    .filter((e) => !e.isDeleted && !(e.customData && e.customData.nbHidden) && e.opacity !== 0);

  if (!visible.length) {
    const fallback = document.createElement('canvas');
    fallback.width = 1280;
    fallback.height = 720;
    const fctx = fallback.getContext('2d');
    if (fctx) {
      paintExportBackgroundAndGrid(fctx, fallback.width, fallback.height, 0, 0, 1);
    }
    return await new Promise<Blob | null>((res) => fallback.toBlob(res, 'image/png'));
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  if (window.ExcalidrawLib?.getCommonBounds) {
    const [cx1, cy1, cx2, cy2] = window.ExcalidrawLib.getCommonBounds(visible);
    if (Number.isFinite(cx1) && Number.isFinite(cy1) && Number.isFinite(cx2) && Number.isFinite(cy2)) {
      minX = cx1;
      minY = cy1;
      maxX = cx2;
      maxY = cy2;
    }
  }

  for (const e of visible) {
    const [ex1, ey1, ex2, ey2] = getElementOuterBounds(e);
    if (ex1 < minX) minX = ex1;
    if (ey1 < minY) minY = ey1;
    if (ex2 > maxX) maxX = ex2;
    if (ey2 > maxY) maxY = ey2;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    minX = 0;
    minY = 0;
    maxX = 1280;
    maxY = 720;
  }

  const pad = 36;
  const rawW = Math.max(100, maxX - minX + pad * 2);
  const rawH = Math.max(100, maxY - minY + pad * 2);
  const originX = minX - pad;
  const originY = minY - pad;

  const MAX_DIM = 4096;
  const MAX_AREA = 16_777_216;
  const scale = Math.max(
    0.25,
    Math.min(2, MAX_DIM / Math.max(rawW, rawH), Math.sqrt(MAX_AREA / Math.max(1, rawW * rawH)))
  );
  const outW = Math.max(1, Math.round(rawW * scale));
  const outH = Math.max(1, Math.round(rawH * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  paintExportBackgroundAndGrid(outCtx, outW, outH, originX, originY, scale);

  const files = api.getFiles();
  const rawState = api.getAppState();
  const cleanAppState = {
    ...rawState,
    exportBackground: false,
    exportWithDarkMode: false,
    exportScale: scale,
    viewBackgroundColor: 'transparent',
    editingElement: null,
    croppingElementId: null,
    selectedElementIds: {},
    selectedGroupIds: {},
    activeEmbeddable: null
  };

  // Partition scene elements into Excalidraw bands interleaved with embeddable blocks in exact z-order
  type ExportChunk = { kind: 'band'; els: NbElement[] } | { kind: 'embed'; el: NbElement };
  const chunks: ExportChunk[] = [];
  const chunkIndexById = new Map<string, number>();

  for (const e of visible) {
    if (e.type === 'embeddable' && (e.link || e.validated)) {
      const idx = chunks.length;
      chunks.push({ kind: 'embed', el: e });
      chunkIndexById.set(e.id, idx);
      continue;
    }

    // Keep bound text paired with its container's band when present
    if (e.type === 'text' && e.containerId && chunkIndexById.has(e.containerId)) {
      const targetChunk = chunks[chunkIndexById.get(e.containerId)!];
      if (targetChunk && targetChunk.kind === 'band') {
        targetChunk.els.push(e);
        chunkIndexById.set(e.id, chunkIndexById.get(e.containerId)!);
        continue;
      }
    }

    const last = chunks[chunks.length - 1];
    if (last && last.kind === 'band') {
      last.els.push(e);
      chunkIndexById.set(e.id, chunks.length - 1);
    } else {
      const idx = chunks.length;
      chunks.push({ kind: 'band', els: [e] });
      chunkIndexById.set(e.id, idx);
    }
  }

  const BAND_PAD = 32;
  for (const chunk of chunks) {
    if (chunk.kind === 'embed') {
      await drawEmbedOnExportCanvas(outCtx, chunk.el, originX, originY, scale);
      continue;
    }

    const bandEls = chunk.els;
    if (!bandEls.length) continue;

    let bMinX = Infinity;
    let bMinY = Infinity;
    let bMaxX = -Infinity;
    let bMaxY = -Infinity;
    if (window.ExcalidrawLib?.getCommonBounds) {
      const [cx1, cy1, cx2, cy2] = window.ExcalidrawLib.getCommonBounds(bandEls);
      if (Number.isFinite(cx1) && Number.isFinite(cy1) && Number.isFinite(cx2) && Number.isFinite(cy2)) {
        bMinX = cx1;
        bMinY = cy1;
        bMaxX = cx2;
        bMaxY = cy2;
      }
    }
    if (!Number.isFinite(bMinX)) {
      for (const elItem of bandEls) {
        const b = elBox(elItem);
        if (b.x1 < bMinX) bMinX = b.x1;
        if (b.y1 < bMinY) bMinY = b.y1;
        if (b.x2 > bMaxX) bMaxX = b.x2;
        if (b.y2 > bMaxY) bMaxY = b.y2;
      }
    }

    const bRawW = Math.max(1, bMaxX - bMinX + BAND_PAD * 2);
    const bRawH = Math.max(1, bMaxY - bMinY + BAND_PAD * 2);
    const bandCanvas = await window.ExcalidrawLib.exportToCanvas({
      elements: bandEls,
      files,
      exportPadding: BAND_PAD,
      appState: cleanAppState
    });

    const actualBandScale = bandCanvas.width / bRawW || scale;
    const cssH = bandCanvas.height / actualBandScale;
    const extraTop = cssH - bRawH > 2 ? cssH - bRawH : 0;
    const dx = (bMinX - BAND_PAD - originX) * scale;
    const dy = (bMinY - BAND_PAD - extraTop - originY) * scale;
    const dw = (bandCanvas.width / actualBandScale) * scale;
    const dh = (bandCanvas.height / actualBandScale) * scale;
    outCtx.drawImage(bandCanvas, dx, dy, dw, dh);
  }

  // Render 10 Arabic/educational custom brush tips cleanly above bands & embeds
  drawBrushElementsOnCanvas(outCtx, visible, originX, originY, scale);

  // Overlay Border Dynamics strokes & glow accurately
  const animated = visible.filter((e) => animOf(e));
  if (animated.length) {
    outCtx.save();
    outCtx.scale(scale, scale);
    outCtx.translate(-originX, -originY);
    for (const e of animated) {
      const a = animOf(e)!;
      const g = animGeom(e);
      const fd = e.type === 'freedraw';
      const frame = e.type === 'frame' || e.type === 'magicframe';
      const sw0 = e.strokeWidth || 1;
      const sw = frame ? 2 : fd ? Math.max(1, sw0) * 3 : Math.max(0.5, sw0) * 1.25 + 0.4;
      const rawStroke = effectiveStroke(e);
      const col = !rawStroke || rawStroke === 'transparent' ? '#7aa2ff' : rawStroke;
      let da: number[] | null = null;
      if (e.strokeStyle === 'dashed') da = [8, 8 + sw0];
      else if (e.strokeStyle === 'dotted') da = [1.5, 6 + sw0];
      else if (a.dash) da = [6 + sw * 3, 5 + sw * 2.5];
      const cx = e.x + (g.rcx ?? g.minX + g.bw / 2);
      const cy = e.y + (g.rcy ?? g.minY + g.bh / 2);
      outCtx.save();
      if (e.angle) {
        outCtx.translate(cx, cy);
        outCtx.rotate(e.angle);
        outCtx.translate(-cx, -cy);
      }
      outCtx.translate(e.x, e.y);
      outCtx.globalAlpha = (e.opacity == null ? 100 : e.opacity) / 100;
      outCtx.strokeStyle = col;
      outCtx.lineWidth = sw;
      outCtx.lineCap = 'round';
      outCtx.lineJoin = 'round';
      if (da) outCtx.setLineDash(da);
      if (a.glow && a.spread > 0) {
        outCtx.shadowColor = col;
        outCtx.shadowBlur = Math.max(2, a.spread) * scale;
      }
      outCtx.stroke(new Path2D(g.d));
      outCtx.restore();
    }
    outCtx.restore();
  }

  // Composite live animated emojis cleanly onto exported snapshot
  const animEmojis = visible.filter(
    (e) => typeof e.customData?.nbAnimatedEmojiUrl === 'string' && resolveEmojiAssetUrl(e.customData.nbAnimatedEmojiUrl).length > 0
  );
  if (animEmojis.length) {
    for (const e of animEmojis) {
      const url = resolveEmojiAssetUrl(String(e.customData!.nbAnimatedEmojiUrl));
      if (!url) continue;
      try {
        const res = await fetch(url, /^https?:\/\//i.test(url) ? { mode: 'cors' } : undefined);
        if (!res.ok) continue;
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        try {
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('Emoji image load failed'));
            img.src = objUrl;
          });
          const b = elBox(e);
          const w = Math.max(1, Math.abs(b.x2 - b.x1));
          const h = Math.max(1, Math.abs(b.y2 - b.y1));
          const cx = (b.x1 + b.x2) / 2;
          const cy = (b.y1 + b.y2) / 2;
          const sx = Array.isArray(e.scale) && e.scale[0] < 0 ? -1 : 1;
          const sy = Array.isArray(e.scale) && e.scale[1] < 0 ? -1 : 1;
          outCtx.save();
          outCtx.globalAlpha = (e.opacity == null ? 100 : e.opacity) / 100;
          outCtx.scale(scale, scale);
          outCtx.translate(cx - originX, cy - originY);
          if (e.angle) outCtx.rotate(e.angle);
          if (sx !== 1 || sy !== 1) outCtx.scale(sx, sy);
          outCtx.drawImage(img, -w / 2, -h / 2, w, h);
          outCtx.restore();
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      } catch {}
    }
  }

  let blob = await new Promise<Blob | null>((res) => outCanvas.toBlob(res, 'image/png'));
  if (!blob && outW > 1024) {
    const down = document.createElement('canvas');
    down.width = Math.max(1, Math.round(outW * 0.5));
    down.height = Math.max(1, Math.round(outH * 0.5));
    const dctx = down.getContext('2d');
    if (dctx) {
      dctx.drawImage(outCanvas, 0, 0, down.width, down.height);
      blob = await new Promise<Blob | null>((res) => down.toBlob(res, 'image/png'));
    }
  }
  return blob;
}

export async function exportPng(): Promise<void> {
  if (!api) return;
  const els = api.getSceneElements().filter((e) => !e.isDeleted && !(e.customData && e.customData.nbHidden) && e.opacity !== 0);
  if (!els.length) return toast('السبورة فارغة', 'err');
  try {
    progress('تصدير صورة PNG…', null);
    const blob = await exportBoardPngBlob();
    if (!blob) throw new Error('toBlob failed');
    download(blob, safeName() + '.png');
    toast('تم تصدير الصورة', 'ok');
  } catch {
    toast('تعذر التصدير', 'err');
  }
  progressDone();
}

export function loadNboardText(text: string): void {
  if (!api) return;
  if (classroomRuntime.role === 'student') {
    toast('غير مسموح بفتح ملفات ‎.nboard داخل الحصة', 'err');
    return;
  }
  try {
    const data = JSON.parse(text);
    setMdReg({});
    setHtmlReg({});
    resetPdfRegistry();
    clearAnimNodes();
    clearBrushNodes();
    clearEmbedLayers();
    if (data.nagy) {
      setMdReg(Object.assign({}, data.nagy.md || {}));
      setHtmlReg(Object.assign({}, data.nagy.html || {}));
      if (data.nagy.pdf) restoreSerializedPdfRegs(data.nagy.pdf);
      if (data.nagy.name) {
        uiPrefs.fileName = data.nagy.name;
        hooks.rebuild('main');
      }
      if (data.nagy.fontMap) {
        uiPrefs.fontMap = Object.assign({ 1: '', 2: '', 3: '' }, data.nagy.fontMap);
        applyFonts(true);
      }
    }
    saveRegs();
    const bg = (data.nagy && data.nagy.bg) || (data.appState && data.appState.viewBackgroundColor);
    if (bg && bg !== 'transparent') {
      uiPrefs.bg = bg;
      applyBg();
    }
    saveUi();
    if (data.files) api.addFiles(Object.values(data.files));
    api.updateScene({
      elements: data.elements || [],
      appState: { viewBackgroundColor: 'transparent', selectedElementIds: {}, selectedGroupIds: {} },
      commitToHistory: true
    });
    setPropsSig('');
    setSelSnap('');
    hooks.scheduleLayers();
    hooks.schedulePropsRebuild();
    setTimeout(() => api?.scrollToContent(undefined, { fitToViewport: true, animate: true }), 60);
    toast('تم فتح الملف بنجاح', 'ok');
  } catch {
    toast('ملف غير صالح', 'err');
  }
}

export function classifyFile(f: File): 'pdf' | 'md' | 'html' | 'nboard' | null {
  const n = (f.name || '').toLowerCase();
  if (f.type === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (n.endsWith('.md') || n.endsWith('.markdown')) return 'md';
  if (f.type === 'text/html' || n.endsWith('.html') || n.endsWith('.htm')) return 'html';
  if (n.endsWith('.nboard') || n.endsWith('.excalidraw')) return 'nboard';
  return null;
}

export async function routeFile(f: File, pt?: { x: number; y: number }): Promise<boolean> {
  const kind = classifyFile(f);
  if (!kind) return false;
  if (classroomRuntime.role === 'student') {
    if (kind === 'nboard') {
      toast('غير مسموح بفتح ملفات ‎.nboard داخل الحصة', 'err');
      return false;
    }
    if (lastAppState?.viewModeEnabled || !isToolAllowed('upload')) {
      toast('غير مصرح لك باستيراد الملفات في هذه الحصة', 'err');
      return false;
    }
  }
  if (kind === 'pdf') {
    const { handlePdfFile } = await import('./pdf-wizard');
    await handlePdfFile(f, pt);
  } else if (kind === 'md') {
    createMdBlock(await f.text(), pt?.x, pt?.y);
  } else if (kind === 'html') {
    createHtmlBlock(await f.text(), pt?.x, pt?.y, f.name);
  } else {
    loadNboardText(await f.text());
  }
  return true;
}

let saveT: ReturnType<typeof setTimeout> | null = null;
export function cancelAutosave(): void {
  if (saveT) {
    clearTimeout(saveT);
    saveT = null;
  }
}

export function autosave(): void {
  cancelAutosave();
  const key = 'scene:' + getBoardKey();
  saveT = setTimeout(() => {
    saveT = null;
    if (!api) return;
    const s = api.getAppState();
    idb
      .set(key, {
        elements: api.getSceneElements(),
        files: api.getFiles(),
        appState: { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom, objectsSnapModeEnabled: s.objectsSnapModeEnabled },
        md: mdReg,
        html: htmlReg
      })
      .catch(() => {});
  }, 900);
}

export function initBoardIO(signal?: AbortSignal): void {
  $<HTMLInputElement>('#nb-open-file')?.addEventListener(
    'change',
    async (e) => {
      const inp = e.target as HTMLInputElement;
      if (classroomRuntime.role === 'student') {
        inp.value = '';
        toast('غير مسموح بفتح ملفات ‎.nboard داخل الحصة', 'err');
        return;
      }
      const f = inp.files?.[0];
      if (!f) return;
      loadNboardText(await f.text());
      inp.value = '';
    },
    { signal }
  );

  $<HTMLInputElement>('#nb-import-file')?.addEventListener(
    'change',
    async (e) => {
      const inp = e.target as HTMLInputElement;
      if (classroomRuntime.role === 'student' && (lastAppState?.viewModeEnabled || !isToolAllowed('upload'))) {
        inp.value = '';
        toast('غير مصرح لك باستيراد الملفات في هذه الحصة', 'err');
        return;
      }
      const files = [...(inp.files || [])];
      if (!files.length) return;
      for (let i = 0; i < files.length; i++) {
        const pt = i ? viewCenter(620, 460) : undefined;
        if (pt) {
          pt.x += i * 36;
          pt.y += i * 36;
        }
        await routeFile(files[i], pt);
      }
      inp.value = '';
    },
    { signal }
  );

  const dropIc = $('#nb-drop-ic');
  if (dropIc) dropIc.innerHTML = ic('upload', 34);
  const dropTypes = $('#nb-drop-types');
  if (dropTypes) {
    dropTypes.innerHTML = [
      ['fileText', 'PDF'],
      ['markdown', 'MD'],
      ['fileCode', 'HTML'],
      ['image', 'صورة'],
      ['logo', 'NBOARD']
    ]
      .map(([i, l]) => `<span>${ic(i, 20)}${l}</span>`)
      .join('');
  }

  let dropHideT: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener(
    'dragover',
    (e) => {
      if (modalOpen()) return;
      if (classroomRuntime.role === 'student' && (lastAppState?.viewModeEnabled || !isToolAllowed('upload'))) return;
      e.preventDefault();
      if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) {
        $('#nb-drop')?.classList.add('show');
        if (dropHideT) clearTimeout(dropHideT);
        dropHideT = setTimeout(() => $('#nb-drop')?.classList.remove('show'), 180);
      }
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'drop',
    async (e) => {
      $('#nb-drop')?.classList.remove('show');
      if (modalOpen()) return;
      const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
      if (!files.length || !api) return;
      const known = files.filter((f) => classifyFile(f));
      if (!known.length) return;
      e.preventDefault();
      e.stopPropagation();
      const base = dropToScene(e.clientX, e.clientY);
      for (let i = 0; i < known.length; i++) {
        await routeFile(known[i], { x: base.x + i * 36, y: base.y + i * 36 });
      }
    },
    { capture: true, signal }
  );

  if (signal) {
    signal.addEventListener('abort', () => {
      if (dropHideT) {
        clearTimeout(dropHideT);
        dropHideT = null;
      }
      $('#nb-drop')?.classList.remove('show');
    });
  }
}
