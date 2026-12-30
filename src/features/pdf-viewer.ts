import { $, el, progress, progressDone, rnd, toast, uid } from '../core/dom';
import { ic } from '../core/icons';
import { addElements, newEl, viewCenter } from '../core/scene';
import { api, classroomRuntime, lastAppState, lastElements } from '../core/state';
import { getBoardKey, idb } from '../core/storage';
import type { NbAppState, NbElement } from '../types/board';
import { getFirstAllowedToolId, isToolAllowed } from './tools';

const h = (...args: any[]) => window.React.createElement(...args);

export interface PdfViewerRecord {
  id: string;
  name: string;
  numPages: number;
  currentPage: number;
  zoom: number;
  bytes: Uint8Array;
  pdfDoc?: any;
  loadingPromise?: Promise<any>;
  lastCanvas?: HTMLCanvasElement | null;
  lastRenderedPage?: number;
}

export interface SerializedPdfEntry {
  name: string;
  numPages: number;
  currentPage: number;
  zoom: number;
  base64: string;
}

export const pdfReg: Record<string, PdfViewerRecord> = {};

interface ViewerInstance {
  pdfId: string;
  elementId: string;
  root: HTMLDivElement;
  bodyEl: HTMLDivElement;
  canvasWrap: HTMLDivElement;
  canvas: HTMLCanvasElement;
  statusEl: HTMLDivElement;
  renderSeq: number;
  renderedPage: number;
  renderedZoom: number;
  renderedWidth: number;
  renderTask: any;
  lastRecordRef: PdfViewerRecord | null;
}

const viewerInstances = new Map<string, ViewerInstance>();
let hudRoot: HTMLDivElement | null = null;
const hudBars = new Map<string, HTMLDivElement>();
let activeInteractPdfElId: string | null = null;

function idbKeyForPdf(pdfId: string): string {
  return `pdf:${getBoardKey()}:${pdfId}`;
}

export function resetPdfRegistry(): void {
  for (const rec of Object.values(pdfReg)) {
    try {
      rec.pdfDoc?.destroy?.();
    } catch {}
  }
  for (const key of Object.keys(pdfReg)) {
    delete pdfReg[key];
  }
  for (const inst of viewerInstances.values()) {
    try {
      inst.renderTask?.cancel?.();
    } catch {}
    inst.root.remove();
  }
  viewerInstances.clear();
  clearPdfOverlayHud();
}

export function clearPdfOverlayHud(): void {
  activeInteractPdfElId = null;
  hudBars.forEach((bar) => bar.remove());
  hudBars.clear();
  if (hudRoot) {
    hudRoot.remove();
    hudRoot = null;
  }
}

async function persistPdfToIdb(rec: PdfViewerRecord): Promise<void> {
  try {
    await idb.set(idbKeyForPdf(rec.id), {
      id: rec.id,
      name: rec.name,
      numPages: rec.numPages,
      currentPage: rec.currentPage,
      zoom: rec.zoom,
      bytes: rec.bytes.slice(0)
    });
  } catch {}
}

async function ensurePdfDoc(rec: PdfViewerRecord): Promise<any> {
  if (rec.pdfDoc) return rec.pdfDoc;
  if (rec.loadingPromise) return rec.loadingPromise;
  if (!window.pdfjsLib) throw new Error('pdfjsLib unavailable');
  rec.loadingPromise = window.pdfjsLib
    .getDocument({ data: rec.bytes.slice(0) })
    .promise.then((doc: any) => {
      rec.pdfDoc = doc;
      rec.numPages = doc.numPages || rec.numPages || 1;
      rec.loadingPromise = undefined;
      return doc;
    })
    .catch((err: unknown) => {
      rec.loadingPromise = undefined;
      throw err;
    });
  return rec.loadingPromise;
}

async function loadPdfFromIdb(pdfId: string): Promise<PdfViewerRecord | null> {
  if (pdfReg[pdfId]) return pdfReg[pdfId];
  let saved = await idb.get<any>(idbKeyForPdf(pdfId));
  if (!saved && getBoardKey() !== 'local') {
    saved = await idb.get<any>(`pdf:local:${pdfId}`);
  }
  if (!saved || !saved.bytes) return null;
  const bytes = saved.bytes instanceof Uint8Array ? saved.bytes : new Uint8Array(saved.bytes);
  const rec: PdfViewerRecord = {
    id: pdfId,
    name: String(saved.name || 'مستند PDF'),
    numPages: Number(saved.numPages) || 1,
    currentPage: Math.max(1, Number(saved.currentPage) || 1),
    zoom: Number(saved.zoom) || 1,
    bytes
  };
  pdfReg[pdfId] = rec;
  return rec;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function extractLivePdfRegs(elements: NbElement[]): Record<string, SerializedPdfEntry> {
  const out: Record<string, SerializedPdfEntry> = {};
  const MAX_EMBEDDED_BYTES = 10 * 1024 * 1024;
  for (const e of elements) {
    if (e.isDeleted || !e.link || !e.link.startsWith('nboard://pdf/')) continue;
    const id = e.link.slice('nboard://pdf/'.length);
    const rec = pdfReg[id];
    if (!rec || !rec.bytes || rec.bytes.byteLength > MAX_EMBEDDED_BYTES) continue;
    out[id] = {
      name: rec.name,
      numPages: rec.numPages,
      currentPage: rec.currentPage,
      zoom: rec.zoom,
      base64: uint8ToBase64(rec.bytes)
    };
  }
  return out;
}

export function restoreSerializedPdfRegs(entries?: Record<string, SerializedPdfEntry> | null): void {
  if (!entries || typeof entries !== 'object') return;
  for (const [id, item] of Object.entries(entries)) {
    if (!item || typeof item.base64 !== 'string') continue;
    try {
      const bytes = base64ToUint8(item.base64);
      const rec: PdfViewerRecord = {
        id,
        name: String(item.name || 'مستند PDF'),
        numPages: Math.max(1, Number(item.numPages) || 1),
        currentPage: Math.max(1, Number(item.currentPage) || 1),
        zoom: Number(item.zoom) || 1,
        bytes
      };
      pdfReg[id] = rec;
      void persistPdfToIdb(rec);
    } catch {}
  }
}

export async function createPdfViewerBlock(
  file: File,
  rawBuffer: ArrayBuffer,
  existingPdfDoc?: any,
  pt?: { x: number; y: number }
): Promise<void> {
  if (!api) {
    toast('افتح السبورة أولاً لإدراج PDF', 'err');
    return;
  }
  const id = uid();
  const bytes = new Uint8Array(rawBuffer.slice(0));
  let pdfDoc = existingPdfDoc;
  if (!pdfDoc) {
    pdfDoc = await window.pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  }
  const numPages = pdfDoc.numPages || 1;
  const page1 = await pdfDoc.getPage(1);
  const vp1 = page1.getViewport({ scale: 1 });
  const W = 740;
  const toolbarReserve = 8;
  const H = Math.max(420, Math.min(1040, Math.round(W * (vp1.height / Math.max(1, vp1.width)) + toolbarReserve)));

  const rec: PdfViewerRecord = {
    id,
    name: file.name || 'مستند PDF',
    numPages,
    currentPage: 1,
    zoom: 1,
    bytes,
    pdfDoc
  };
  pdfReg[id] = rec;
  await persistPdfToIdb(rec);

  const pos = pt ? { x: pt.x, y: pt.y } : viewCenter(W, H);
  const element = newEl({
    type: 'embeddable',
    link: 'nboard://pdf/' + id,
    x: pos.x,
    y: pos.y,
    width: W,
    height: H,
    strokeColor: '#4D8DFF',
    roundness: { type: 3 },
    validated: true,
    customData: {
      nbPdfName: rec.name,
      nbPdfPage: 1,
      nbPdfNumPages: numPages,
      nbPdfZoom: 1
    }
  });

  addElements([element], true);
  toast(`تم تشغيل «${rec.name}» داخل عارض PDF — يمكنك الرسم فوقه مباشرة`, 'ok');
}

function updatePdfElementMeta(pdfId: string, rec: PdfViewerRecord): void {
  if (!api) return;
  if (classroomRuntime.role === 'student') return;
  const link = 'nboard://pdf/' + pdfId;
  const els = api.getSceneElements();
  let changed = false;
  const next = els.map((e) => {
    if (e.isDeleted || e.link !== link) return e;
    const prevPage = e.customData?.nbPdfPage;
    const prevZoom = e.customData?.nbPdfZoom;
    if (prevPage === rec.currentPage && prevZoom === rec.zoom) return e;
    changed = true;
    return {
      ...e,
      version: e.version + 1,
      versionNonce: rnd(),
      updated: Date.now(),
      customData: {
        ...(e.customData || {}),
        nbPdfName: rec.name,
        nbPdfPage: rec.currentPage,
        nbPdfNumPages: rec.numPages,
        nbPdfZoom: rec.zoom
      }
    };
  });
  if (changed) {
    api.updateScene({ elements: next, commitToHistory: false });
  }
}

async function renderInstancePage(inst: ViewerInstance, force = false): Promise<void> {
  const rec = pdfReg[inst.pdfId] || (await loadPdfFromIdb(inst.pdfId));
  if (!rec) {
    inst.statusEl.style.display = 'flex';
    inst.statusEl.innerHTML =
      `${ic('alert', 20)}<span>تعذر العثور على ملف PDF المحفوظ محلياً. اسحب الملف وأفلته على السبورة لإعادة ربطه.</span>`;
    return;
  }

  const targetContainerW = Math.max(260, inst.canvasWrap.clientWidth - 20);
  if (
    !force &&
    inst.lastRecordRef === rec &&
    inst.renderedPage === rec.currentPage &&
    Math.abs(inst.renderedZoom - rec.zoom) < 0.01 &&
    Math.abs(inst.renderedWidth - targetContainerW) < 12
  ) {
    return;
  }

  const seq = ++inst.renderSeq;
  try {
    inst.renderTask?.cancel?.();
  } catch {}
  inst.renderTask = null;

  inst.statusEl.style.display = 'flex';
  inst.statusEl.innerHTML = `${ic('loader', 18)}<span>جارِ عرض الصفحة ${rec.currentPage}…</span>`;

  try {
    const doc = await ensurePdfDoc(rec);
    if (seq !== inst.renderSeq) return;
    const safePage = Math.max(1, Math.min(doc.numPages || 1, rec.currentPage));
    rec.currentPage = safePage;
    rec.numPages = doc.numPages || rec.numPages;

    const page = await doc.getPage(safePage);
    if (seq !== inst.renderSeq) return;

    const baseVp = page.getViewport({ scale: 1 });
    const fitScale = targetContainerW / Math.max(1, baseVp.width);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1.5);
    const cssScale = Math.max(0.35, fitScale * rec.zoom);
    const vpCss = page.getViewport({ scale: cssScale });
    const vpRender = page.getViewport({ scale: cssScale * dpr });

    const cv = inst.canvas;
    cv.width = Math.max(1, Math.floor(vpRender.width));
    cv.height = Math.max(1, Math.floor(vpRender.height));
    cv.style.width = `${Math.max(1, Math.round(vpCss.width))}px`;
    cv.style.height = `${Math.max(1, Math.round(vpCss.height))}px`;

    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);

    const task = page.render({ canvasContext: ctx, viewport: vpRender });
    inst.renderTask = task;
    await task.promise;
    if (seq !== inst.renderSeq) return;

    inst.renderTask = null;
    inst.lastRecordRef = rec;
    inst.renderedPage = safePage;
    inst.renderedZoom = rec.zoom;
    inst.renderedWidth = targetContainerW;
    inst.statusEl.style.display = 'none';

    // Cache lightweight snapshot for PNG/video board exports
    const snap = document.createElement('canvas');
    snap.width = cv.width;
    snap.height = cv.height;
    snap.getContext('2d')?.drawImage(cv, 0, 0);
    rec.lastCanvas = snap;
    rec.lastRenderedPage = safePage;

    page.cleanup?.();
  } catch (err: any) {
    if (err?.name === 'RenderingCancelledException') return;
    if (seq !== inst.renderSeq) return;
    inst.statusEl.style.display = 'flex';
    inst.statusEl.innerHTML = `${ic('alert', 18)}<span>تعذر عرض هذه الصفحة من ملف PDF.</span>`;
  }
}

export async function setPdfViewerPage(pdfId: string, pageNum: number): Promise<void> {
  const rec = pdfReg[pdfId] || (await loadPdfFromIdb(pdfId));
  if (!rec) {
    toast('بيانات ملف PDF غير متاحة', 'err');
    return;
  }
  const clamped = Math.max(1, Math.min(rec.numPages || 1, Math.round(pageNum)));
  if (clamped === rec.currentPage && rec.lastRenderedPage === clamped) return;
  rec.currentPage = clamped;
  void persistPdfToIdb(rec);
  updatePdfElementMeta(pdfId, rec);
  const inst = viewerInstances.get(pdfId);
  if (inst) {
    void renderInstancePage(inst, true);
  }
  if (api) syncPdfOverlayHud(api.getSceneElements(), api.getAppState());
}

export async function setPdfViewerZoom(pdfId: string, nextZoom: number): Promise<void> {
  const rec = pdfReg[pdfId] || (await loadPdfFromIdb(pdfId));
  if (!rec) return;
  rec.zoom = Math.max(0.6, Math.min(2.5, Math.round(nextZoom * 100) / 100));
  void persistPdfToIdb(rec);
  updatePdfElementMeta(pdfId, rec);
  const inst = viewerInstances.get(pdfId);
  if (inst) {
    inst.canvasWrap.scrollTop = 0;
    void renderInstancePage(inst, true);
  }
  if (api) syncPdfOverlayHud(api.getSceneElements(), api.getAppState());
}

export async function exportCurrentPdfPageToBoard(pdfId: string, sourceElement?: NbElement | null): Promise<void> {
  if (!api) {
    toast('افتح السبورة أولاً', 'err');
    return;
  }
  if (classroomRuntime.role === 'student' && (lastAppState?.viewModeEnabled || !isToolAllowed('image'))) {
    toast('غير مصرح لك بتصدير صفحات كصور في هذه الحصة', 'err');
    return;
  }
  const rec = pdfReg[pdfId] || (await loadPdfFromIdb(pdfId));
  if (!rec) {
    toast('ملف PDF غير متاح للتصدير حالياً', 'err');
    return;
  }

  progress(`تصدير صفحة ${rec.currentPage} كصورة في السبورة…`, null);
  try {
    const doc = await ensurePdfDoc(rec);
    const pageNum = Math.max(1, Math.min(doc.numPages || 1, rec.currentPage));
    const page = await doc.getPage(pageNum);
    const vp = page.getViewport({ scale: 2 });
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.floor(vp.width));
    cv.height = Math.max(1, Math.floor(vp.height));
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    page.cleanup?.();

    const dataURL = cv.toDataURL('image/png');
    const fileId = uid();
    api.addFiles([
      {
        id: fileId,
        dataURL,
        mimeType: 'image/png',
        created: Date.now()
      }
    ]);

    const refEl =
      sourceElement ||
      api.getSceneElements().find((e) => !e.isDeleted && e.link === 'nboard://pdf/' + pdfId) ||
      null;

    const targetW = refEl ? Math.max(360, Math.min(760, Math.round(refEl.width * 0.92))) : 680;
    const targetH = Math.round(targetW * (vp.height / Math.max(1, vp.width)));
    const pos = refEl
      ? { x: refEl.x + refEl.width + 42, y: refEl.y }
      : viewCenter(targetW, targetH);

    const imgEl = newEl({
      type: 'image',
      fileId,
      status: 'saved',
      scale: [1, 1],
      x: pos.x,
      y: pos.y,
      width: targetW,
      height: targetH,
      strokeColor: 'transparent',
      customData: {
        nbPdfExportFrom: pdfId,
        nbPdfExportPage: pageNum
      }
    });

    addElements([imgEl], true);
    toast(`تم تصدير الصفحة ${pageNum} من «${rec.name}» كصورة على السبورة`, 'ok');
  } catch {
    toast('تعذر تصدير الصفحة كصورة', 'err');
  } finally {
    progressDone();
  }
}

function createViewerInstance(pdfId: string, element: NbElement): ViewerInstance {
  const root = el('div', { class: 'nb-pdfv-root', dir: 'rtl' });

  const bodyEl = el('div', { class: 'nb-pdfv-body' });
  const canvasWrap = el('div', { class: 'nb-pdfv-canvas-wrap' });
  const canvas = document.createElement('canvas');
  canvas.className = 'nb-pdfv-canvas';
  canvasWrap.appendChild(canvas);

  const statusEl = el('div', { class: 'nb-pdfv-status' }, `${ic('loader', 18)}<span>جارِ تحميل المستند…</span>`);
  bodyEl.append(canvasWrap, statusEl);
  root.appendChild(bodyEl);

  const inst: ViewerInstance = {
    pdfId,
    elementId: element.id,
    root,
    bodyEl,
    canvasWrap,
    canvas,
    statusEl,
    renderSeq: 0,
    renderedPage: 0,
    renderedZoom: 0,
    renderedWidth: 0,
    renderTask: null,
    lastRecordRef: null
  };

  const ro = new ResizeObserver(() => {
    if (root.isConnected) void renderInstancePage(inst, false);
  });
  ro.observe(bodyEl);

  viewerInstances.set(pdfId, inst);
  return inst;
}

export function renderPdfEmbedNode(pdfId: string, element: NbElement): any {
  const attachHost = (host: HTMLDivElement | null) => {
    if (!host) return;
    let inst = viewerInstances.get(pdfId);
    if (!inst) {
      inst = createViewerInstance(pdfId, element);
    }
    inst.elementId = element.id;
    const rec = pdfReg[pdfId];
    if (rec && element.customData?.nbPdfPage && element.customData.nbPdfPage !== rec.currentPage) {
      // Sync remote collaboration page change when present
      if (typeof element.customData.nbPdfPage === 'number' && element.customData.nbPdfPage >= 1) {
        rec.currentPage = Math.min(rec.numPages || element.customData.nbPdfPage, element.customData.nbPdfPage);
      }
    }
    if (host.firstChild !== inst.root) {
      host.replaceChildren(inst.root);
    }
    void renderInstancePage(inst, false);
  };

  return h('div', {
    className: 'nb-pdfv-host',
    ref: attachHost,
    style: { width: '100%', height: '100%', overflow: 'hidden', borderRadius: '8px' }
  });
}

function ensureHudRoot(): HTMLDivElement | null {
  const ui = $('#nb-ui');
  if (!ui) return null;
  if (!hudRoot) {
    hudRoot = el('div', { id: 'nb-pdf-hud-layer' });
    ui.appendChild(hudRoot);
  } else if (hudRoot.parentNode !== ui) {
    ui.appendChild(hudRoot);
  }
  return hudRoot;
}

export function syncPdfOverlayHud(elements?: NbElement[] | null, appState?: NbAppState | null): void {
  const els = elements || lastElements;
  const st = appState || lastAppState;
  if (!els || !st) return;

  const pdfEmbeds = els.filter(
    (e) => !e.isDeleted && e.validated && e.type === 'embeddable' && typeof e.link === 'string' && e.link.startsWith('nboard://pdf/')
  );

  if (!pdfEmbeds.length) {
    if (hudBars.size) clearPdfOverlayHud();
    return;
  }

  const root = ensureHudRoot();
  if (!root) return;

  const liveIds = new Set(pdfEmbeds.map((e) => e.id));
  for (const [elId, bar] of hudBars) {
    if (!liveIds.has(elId)) {
      bar.remove();
      hudBars.delete(elId);
      if (activeInteractPdfElId === elId) activeInteractPdfElId = null;
    }
  }

  const z = st.zoom?.value || 1;
  const sxOff = st.scrollX || 0;
  const syOff = st.scrollY || 0;
  const vw = st.width || window.innerWidth;
  const vh = st.height || window.innerHeight;
  const activeEmbedId = st.activeEmbeddable?.state === 'active' ? st.activeEmbeddable.element?.id || null : null;

  const isStudent = classroomRuntime.role === 'student';
  const canInteractEmbed = !isStudent || !st.viewModeEnabled;
  const canExportPage = !isStudent || (!st.viewModeEnabled && isToolAllowed('image'));

  for (const e of pdfEmbeds) {
    const pdfId = e.link!.slice('nboard://pdf/'.length);
    const rec = pdfReg[pdfId];
    const pageNum = rec?.currentPage || e.customData?.nbPdfPage || 1;
    const totalPages = rec?.numPages || e.customData?.nbPdfNumPages || 1;
    const zoomVal = rec?.zoom || e.customData?.nbPdfZoom || 1;
    const fileName = rec?.name || e.customData?.nbPdfName || 'PDF';
    const isInteractive = activeEmbedId === e.id;

    let bar = hudBars.get(e.id);
    if (!bar) {
      bar = el('div', { class: 'nb-pdf-hud', dir: 'rtl' });
      bar.onpointerdown = (ev) => ev.stopPropagation();
      bar.onkeydown = (ev) => ev.stopPropagation();
      bar.onwheel = (ev) => ev.stopPropagation();

      const label = el('span', { class: 'nb-pdf-hud-name' });
      const prevBtn = el('button', { type: 'button', class: 'nb-pdf-hud-btn', 'data-act': 'prev', title: 'الصفحة السابقة' }, ic('chevronRight', 13));
      const pgWrap = el('div', { class: 'nb-pdf-hud-pg-wrap' });
      const pageInput = el('input', {
        type: 'number',
        class: 'nb-pdf-hud-pg-inp',
        'data-act': 'pageInput',
        min: '1',
        value: String(pageNum),
        title: 'انتقال إلى صفحة محددة'
      }) as HTMLInputElement;
      const pgTot = el('span', { class: 'nb-pdf-hud-pg', 'data-act': 'pageTot' }, `/ ${totalPages}`);
      pgWrap.append(pageInput, pgTot);
      const nextBtn = el('button', { type: 'button', class: 'nb-pdf-hud-btn', 'data-act': 'next', title: 'الصفحة التالية' }, ic('chevronLeft', 13));

      const zoomCtrl = el('div', { class: 'nb-pdf-hud-zoom' });
      const zoomOutBtn = el('button', { type: 'button', class: 'nb-pdf-hud-btn', 'data-act': 'zout', title: 'تصغير الصفحة' }, ic('zoomOut', 12));
      const zoomLabel = el('span', { class: 'nb-pdf-hud-zval', 'data-act': 'zval' }, `${Math.round(zoomVal * 100)}%`);
      const zoomInBtn = el('button', { type: 'button', class: 'nb-pdf-hud-btn', 'data-act': 'zin', title: 'تكبير الصفحة' }, ic('zoomIn', 12));
      zoomCtrl.append(zoomOutBtn, zoomLabel, zoomInBtn);

      const modeBtn = el('button', { type: 'button', class: 'nb-pdf-hud-mode', 'data-act': 'mode' });
      const expBtn = el(
        'button',
        { type: 'button', class: 'nb-pdf-hud-exp', 'data-act': 'export', title: 'تصدير سريع للصفحة الحالية كصورة على السبورة' },
        ic('image', 13) + '<span>تصدير الصفحة للسبورة</span>'
      );

      prevBtn.onclick = (ev) => {
        ev.stopPropagation();
        const curRec = pdfReg[pdfId];
        const curP = curRec?.currentPage || 1;
        if (curP > 1) void setPdfViewerPage(pdfId, curP - 1);
      };
      nextBtn.onclick = (ev) => {
        ev.stopPropagation();
        const curRec = pdfReg[pdfId];
        const curP = curRec?.currentPage || 1;
        const maxP = curRec?.numPages || 1;
        if (curP < maxP) void setPdfViewerPage(pdfId, curP + 1);
      };
      pageInput.onchange = () => {
        const val = parseInt(pageInput.value, 10);
        if (Number.isFinite(val)) void setPdfViewerPage(pdfId, val);
      };
      pageInput.onkeydown = (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          const val = parseInt(pageInput.value, 10);
          if (Number.isFinite(val)) void setPdfViewerPage(pdfId, val);
          pageInput.blur();
        }
      };
      zoomOutBtn.onclick = (ev) => {
        ev.stopPropagation();
        const curRec = pdfReg[pdfId];
        if (curRec) void setPdfViewerZoom(pdfId, curRec.zoom - 0.15);
      };
      zoomInBtn.onclick = (ev) => {
        ev.stopPropagation();
        const curRec = pdfReg[pdfId];
        if (curRec) void setPdfViewerZoom(pdfId, curRec.zoom + 0.15);
      };
      modeBtn.onclick = (ev) => {
        ev.stopPropagation();
        if (!api) return;
        const curActive = api.getAppState().activeEmbeddable?.state === 'active' && api.getAppState().activeEmbeddable?.element?.id === e.id;
        if (curActive) {
          activeInteractPdfElId = null;
          api.updateScene({ appState: { activeEmbeddable: null }, commitToHistory: false });
          const nextTool = isToolAllowed('freedraw') ? 'freedraw' : getFirstAllowedToolId();
          api.setActiveTool({ type: nextTool });
          toast(nextTool === 'freedraw' ? 'تم تفعيل وضع الرسم فوق PDF' : 'تم العودة لأداة السبورة', 'info');
        } else {
          activeInteractPdfElId = e.id;
          api.setActiveTool({ type: 'selection' });
          api.updateScene({
            appState: {
              selectedElementIds: { [e.id]: true },
              activeEmbeddable: { element: e, state: 'active' }
            },
            commitToHistory: false
          });
          toast('تم تفعيل التمرير داخل عارض PDF', 'info');
        }
      };
      expBtn.onclick = (ev) => {
        ev.stopPropagation();
        void exportCurrentPdfPageToBoard(pdfId, e);
      };

      bar.append(label, prevBtn, pgWrap, nextBtn, zoomCtrl, modeBtn, expBtn);
      root.appendChild(bar);
      hudBars.set(e.id, bar);
    }

    const screenX = (e.x + sxOff) * z + (st.offsetLeft || 0);
    const screenY = (e.y + syOff) * z + (st.offsetTop || 0);
    const screenW = Math.max(120, Math.abs(e.width || 0) * z);
    const screenH = Math.max(120, Math.abs(e.height || 0) * z);

    const offscreen = screenX + screenW < 40 || screenX > vw - 40 || screenY + screenH < 40 || screenY > vh - 20;
    if (offscreen) {
      bar.style.display = 'none';
      continue;
    }

    bar.style.display = 'flex';
    const topPos = Math.max(54, screenY - 40);
    const barWidthGuess = Math.max(460, Math.min(vw - 24, bar.offsetWidth || 540));
    const leftPos = Math.max(12, Math.min(vw - barWidthGuess - 12, screenX + screenW / 2 - barWidthGuess / 2));
    bar.style.top = `${Math.round(topPos)}px`;
    bar.style.left = `${Math.round(leftPos)}px`;

    const label = bar.querySelector<HTMLElement>('.nb-pdf-hud-name');
    const pageInput = bar.querySelector<HTMLInputElement>('[data-act="pageInput"]');
    const pgTot = bar.querySelector<HTMLElement>('[data-act="pageTot"]');
    const prevBtn = bar.querySelector<HTMLButtonElement>('[data-act="prev"]');
    const nextBtn = bar.querySelector<HTMLButtonElement>('[data-act="next"]');
    const zval = bar.querySelector<HTMLElement>('[data-act="zval"]');
    const modeBtn = bar.querySelector<HTMLButtonElement>('[data-act="mode"]');
    const expBtn = bar.querySelector<HTMLButtonElement>('[data-act="export"]');

    if (label && label.textContent !== fileName) {
      label.textContent = fileName;
      label.title = fileName;
    }
    if (pageInput && document.activeElement !== pageInput) {
      pageInput.value = String(pageNum);
      pageInput.max = String(totalPages);
    }
    if (pgTot) pgTot.textContent = `/ ${totalPages}`;
    if (prevBtn) prevBtn.disabled = pageNum <= 1;
    if (nextBtn) nextBtn.disabled = pageNum >= totalPages;
    if (zval) zval.textContent = `${Math.round(zoomVal * 100)}%`;
    if (modeBtn) {
      modeBtn.style.display = canInteractEmbed ? 'inline-flex' : 'none';
      modeBtn.classList.toggle('active', isInteractive);
      modeBtn.innerHTML = isInteractive
        ? `${ic('pencil', 12)}<span>ارسم فوقه</span>`
        : `${ic('hand', 12)}<span>تصفح PDF</span>`;
      modeBtn.title = isInteractive
        ? 'العودة لوضع الرسم بالقلم فوق عارض PDF'
        : 'فتح وضع التمرير والتحكم الداخلي لملف PDF';
    }
    if (expBtn) {
      expBtn.style.display = canExportPage ? 'inline-flex' : 'none';
    }
  }
}

export async function getPdfExportSnapshotCanvas(pdfId: string): Promise<HTMLCanvasElement | null> {
  const rec = pdfReg[pdfId] || (await loadPdfFromIdb(pdfId));
  if (!rec) return null;
  if (rec.lastCanvas && rec.lastRenderedPage === rec.currentPage) {
    return rec.lastCanvas;
  }
  try {
    const doc = await ensurePdfDoc(rec);
    const pageNum = Math.max(1, Math.min(doc.numPages || 1, rec.currentPage));
    const page = await doc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1.5 });
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.floor(vp.width));
    cv.height = Math.max(1, Math.floor(vp.height));
    const ctx = cv.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    }
    page.cleanup?.();
    rec.lastCanvas = cv;
    rec.lastRenderedPage = pageNum;
    return cv;
  } catch {
    return null;
  }
}

export function getCachedPdfCanvas(pdfId: string): HTMLCanvasElement | null {
  return pdfReg[pdfId]?.lastCanvas || null;
}
