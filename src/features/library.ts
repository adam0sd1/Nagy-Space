import { $, el, esc, isTyping, rnd, toast, uid } from '../core/dom';
import { syncEdgeDock } from '../core/edge-dock';
import { measureTextBox } from '../core/fonts';
import { ic } from '../core/icons';
import { openPanelOverflowMenu, startUnifiedDrag, startUnifiedResize } from '../core/panel-interaction';
import { RTL_RE, addElements, elBox, newEl, selectedIds, viewCenter } from '../core/scene';
import { api, hooks } from '../core/state';
import { htmlReg, idb, mdReg } from '../core/storage';
import {
  computeDefaultLayout,
  resolveRectWithAnchorAndClamp,
  windowManager
} from '../core/window-manager';
import type { LibData, LibItem, LibTabId, NbElement } from '../types/board';
import { layerName } from './layers-panel';
import { createHtmlBlock, createMdBlock } from './md-studio';

export const LIB_TABS: { id: LibTabId; label: string; icon: string }[] = [
  { id: 'images', label: 'مكتبة الصور', icon: 'image' },
  { id: 'shapes', label: 'الأشكال', icon: 'shapes' },
  { id: 'text', label: 'النص', icon: 'text' },
  { id: 'embed', label: 'تضمين ويب', icon: 'globe' },
  { id: 'markdown', label: 'Markdown', icon: 'markdown' },
  { id: 'physics', label: 'رموز الفيزياء والكهرباء', icon: 'zap' },
  { id: 'emoji', label: 'الإيموجي', icon: 'smile' }
];

/** Tabs whose items are built in (physics symbols / emoji): not loaded from or saved to idb. */
const LIB_BUILTIN_TABS: LibTabId[] = ['physics', 'emoji'];
const isBuiltinLibTab = (tabId: LibTabId): boolean => LIB_BUILTIN_TABS.includes(tabId);

let libData: LibData = { images: [], shapes: [], text: [], embed: [], markdown: [], physics: [], emoji: [] };
let libLoaded = false;
let libActiveTab: LibTabId = 'images';
let libQuery = '';
let libAddOpen = false;
let libIsOpen = false;
let unregLibHost: (() => void) | null = null;
let unsubLibWm: (() => void) | null = null;
const seenExcalLibIds = new Set<string>();

export const libOpen = (): boolean => libIsOpen;

export function refreshLibBtn(): void {
  const b = $('#nb-btn-lib');
  if (b) b.classList.toggle('on', libOpen());
}

async function saveLibTab(tabId: LibTabId): Promise<void> {
  if (isBuiltinLibTab(tabId)) return;
  try {
    await idb.set('lib:' + tabId, libData[tabId] || []);
  } catch {}
}

export async function ensureLibLoaded(): Promise<void> {
  if (libLoaded) return;
  libLoaded = true;
  try {
    const persistedTabs = LIB_TABS.filter((t) => !isBuiltinLibTab(t.id));
    const tabs = await Promise.all(persistedTabs.map((t) => idb.get<LibItem[]>('lib:' + t.id)));
    let anyTab = false;
    persistedTabs.forEach((t, i) => {
      if (Array.isArray(tabs[i])) {
        libData[t.id] = tabs[i]!;
        anyTab = true;
      }
    });
    if (!anyTab) {
      const oldPrefixed = await Promise.all(persistedTabs.map((t) => idb.get<LibItem[]>('library:' + t.id)));
      for (let i = 0; i < persistedTabs.length; i++) {
        if (Array.isArray(oldPrefixed[i])) {
          libData[persistedTabs[i].id] = oldPrefixed[i]!;
          await saveLibTab(persistedTabs[i].id);
          anyTab = true;
        }
      }
    }
    if (!anyTab) {
      const legacy = await idb.get<Partial<LibData>>('library');
      if (legacy && typeof legacy === 'object') {
        for (const t of persistedTabs) {
          if (Array.isArray(legacy[t.id])) {
            libData[t.id] = legacy[t.id]!;
            await saveLibTab(t.id);
          }
        }
      }
    }
  } catch {}
}

function syncLibraryWinLayout(): void {
  const w = $('#nb-lib-win');
  if (!w) return;
  const snap = windowManager.getSnapshot();
  const win = snap.windows.library || windowManager.getWindow('library');
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const mobile = vw <= 768;
  const isSheet = mobile && snap.activeMobileSheetId === 'library';
  const hiddenByTab = Boolean(win.hiddenByTabGroup) && !isSheet;

  w.classList.toggle('show', libIsOpen || isSheet);
  w.classList.toggle('nb-as-mobile-sheet', isSheet);
  w.classList.toggle('pinned', Boolean(win.pinned));
  w.classList.toggle('collapsed', Boolean(win.collapsed) && !isSheet);
  w.classList.toggle('edge-docked', Boolean(win.edgeDocked) && !isSheet && (libIsOpen || isSheet));
  w.classList.toggle('edge-expanded', Boolean(win.edgeDocked && win.edgeExpanded) && !isSheet);

  if (hiddenByTab) {
    w.style.display = 'none';
  } else {
    w.style.display = '';
  }

  if (isSheet) {
    w.style.left = '';
    w.style.top = '';
    w.style.width = '';
    w.style.height = '';
    w.style.zIndex = String(win.zIndex + 20);
  } else {
    const resolved = resolveRectWithAnchorAndClamp(win, vw, vh, true);
    w.style.left = `${resolved.x}px`;
    w.style.top = `${resolved.y}px`;
    w.style.width = `${resolved.w}px`;
    w.style.height = win.collapsed ? '' : `${resolved.h ?? 520}px`;
    w.style.zIndex = String(win.zIndex);
  }

  const edgeBtn = w.querySelector<HTMLButtonElement>('#nb-lib-edge');
  if (edgeBtn) {
    edgeBtn.innerHTML = ic(win.edgeDocked ? 'panelRestore' : 'panelEdge', 14);
    edgeBtn.setAttribute('data-tip', win.edgeDocked ? 'تثبيت مفتوحة (إلغاء تصغير الحافة)' : 'تصغير للحافة');
    edgeBtn.classList.toggle('on', Boolean(win.edgeDocked));
  }

  const strip = $('#nb-lib-tabstrip', w);
  if (strip) {
    const grp = win.tabGroupId ? snap.tabGroups[win.tabGroupId] : undefined;
    if (!win.tabGroupId || !grp || grp.tabs.length <= 1) {
      strip.innerHTML = '';
      strip.style.display = 'none';
    } else {
      strip.style.display = 'flex';
      strip.innerHTML = '';
      for (const tid of grp.tabs) {
        const tw = snap.windows[tid];
        if (!tw) continue;
        const active = grp.activeTab === tid;
        const btn = el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(active),
            class: 'nb-tab-chip' + (active ? ' on' : '')
          },
          `${ic(tw.icon, 13)}<span>${tw.title}</span>`
        );
        btn.onclick = (ev) => {
          ev.stopPropagation();
          windowManager.selectTabInGroup(win.tabGroupId!, tid);
        };
        strip.appendChild(btn);
      }
    }
  }
}

async function applyLibraryOpenDom(nextOpen: boolean): Promise<void> {
  libIsOpen = nextOpen;
  if (!nextOpen) {
    const w = $('#nb-lib-win');
    if (w) w.classList.remove('show', 'edge-docked', 'edge-expanded', 'nb-as-mobile-sheet');
    libAddOpen = false;
    refreshLibBtn();
    syncEdgeDock();
    return;
  }
  await ensureLibLoaded();
  if (!libIsOpen) return;
  buildLibraryWin();
  syncLibraryWinLayout();
  refreshLibBtn();
  renderLibraryWin();
  syncEdgeDock();
}

export function closeLibraryWin(): void {
  libIsOpen = false;
  windowManager.setWindowOpen('library', false);
  const w = $('#nb-lib-win');
  if (w) w.classList.remove('show', 'edge-docked', 'edge-expanded', 'nb-as-mobile-sheet');
  libAddOpen = false;
  refreshLibBtn();
}

export function toggleLibraryWin(): void {
  if (libOpen()) closeLibraryWin();
  else void openLibraryWin();
}

export function refreshLibSelBadge(): void {
  const btn = $<HTMLButtonElement>('#nb-lib-save-sel');
  if (!btn || !api) return;
  const n = selectedIds().length;
  btn.innerHTML = ic('bookmark', 14) + `<span>${n ? `حفظ المحدد (${n})` : 'حفظ المحدد'}</span>`;
  btn.disabled = n === 0;
}

function normDrawingElements(els: NbElement[]): { elements: NbElement[]; width: number; height: number; count: number } {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  els.forEach((e) => {
    const b = elBox(e);
    minX = Math.min(minX, b.x1);
    minY = Math.min(minY, b.y1);
    maxX = Math.max(maxX, b.x2);
    maxY = Math.max(maxY, b.y2);
  });
  const w = Math.max(20, maxX - minX);
  const h0 = Math.max(20, maxY - minY);
  const cloned = els.map((e) => {
    const c = JSON.parse(JSON.stringify(e)) as NbElement;
    c.x -= minX;
    c.y -= minY;
    return c;
  });
  return { elements: cloned, width: w, height: h0, count: els.length };
}

async function renderShapeThumbSvg(elements: NbElement[]): Promise<string> {
  try {
    if (window.ExcalidrawLib && typeof window.ExcalidrawLib.exportToSvg === 'function') {
      const visEls = elements.map((e) =>
        e.strokeColor === 'transparent' && e.customData && e.customData.nbAnim && e.customData.nbAnim.origStroke
          ? { ...e, strokeColor: e.customData.nbAnim.origStroke }
          : e
      );
      const svg = await window.ExcalidrawLib.exportToSvg({
        elements: visEls,
        files: {},
        exportPadding: 10,
        appState: { exportBackground: false, exportWithDarkMode: false, theme: 'dark', viewBackgroundColor: 'transparent' }
      });
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML);
    }
  } catch {}
  return '';
}

export async function saveElementsToLibrary(targets: NbElement[], opts: { silent?: boolean } = {}): Promise<boolean> {
  if (!api || !targets || !targets.length) {
    if (!opts.silent) toast('حدّد عنصراً واحداً على الأقل من السبورة لحفظه', 'err');
    return false;
  }
  await ensureLibLoaded();
  const scene = api.getSceneElements().filter((e) => !e.isDeleted);
  const files = api.getFiles();
  const savedTabs: LibTabId[] = [];
  const standaloneShapes: NbElement[] = [];
  const targetIds = new Set(targets.map((e) => e.id));

  for (const e of targets) {
    if (e.type === 'image') {
      const f = e.fileId && files[e.fileId];
      if (f && f.dataURL) {
        libData.images.unshift({
          id: uid(),
          title: 'صورة ' + (libData.images.length + 1),
          dataURL: f.dataURL,
          mimeType: f.mimeType || 'image/png',
          width: Math.max(60, Math.round(e.width || 320)),
          height: Math.max(60, Math.round(e.height || 240)),
          createdAt: Date.now()
        });
        savedTabs.push('images');
      }
    } else if (e.type === 'embeddable') {
      const lnk = e.link || '';
      if (lnk.startsWith('nboard://md/')) {
        const md = mdReg[lnk.slice(12)] || '';
        const heading =
          (md.match(/^#+\s+(.+)$/m) || [])[1] || md.replace(/[#*`>\n]+/g, ' ').trim().slice(0, 36) || 'كتلة Markdown';
        libData.markdown.unshift({
          id: uid(),
          title: heading,
          md,
          width: Math.round(e.width || 620),
          height: Math.round(e.height || 460),
          createdAt: Date.now()
        });
        savedTabs.push('markdown');
      } else if (lnk.startsWith('nboard://html/')) {
        const html = htmlReg[lnk.slice(14)] || '';
        const tMatch = (html.match(/<title>([^<]+)<\/title>/i) || [])[1];
        libData.embed.unshift({
          id: uid(),
          title: (tMatch || 'تطبيق HTML').trim().slice(0, 40),
          kind: 'html',
          html,
          width: Math.round(e.width || 760),
          height: Math.round(e.height || 540),
          createdAt: Date.now()
        });
        savedTabs.push('embed');
      } else if (lnk) {
        let host = lnk;
        try {
          host = new URL(lnk).hostname.replace(/^www\./, '');
        } catch {}
        libData.embed.unshift({
          id: uid(),
          title: host,
          kind: 'url',
          url: lnk,
          width: Math.round(e.width || 640),
          height: Math.round(e.height || 400),
          createdAt: Date.now()
        });
        savedTabs.push('embed');
      }
    } else if (e.type === 'text' && !e.containerId && targets.every((x) => x.type === 'text')) {
      const txt = (e.text || '').trim();
      if (txt) {
        libData.text.unshift({
          id: uid(),
          title: txt.replace(/\s+/g, ' ').slice(0, 32),
          text: e.text,
          fontSize: e.fontSize || 20,
          fontFamily: e.fontFamily || 1,
          textAlign: e.textAlign || 'right',
          strokeColor: e.strokeColor || '#F4F7FF',
          lineHeight: e.lineHeight || 1.25,
          createdAt: Date.now()
        });
        savedTabs.push('text');
      }
    } else if (!(e.type === 'text' && e.containerId && targetIds.has(e.containerId))) {
      standaloneShapes.push(e);
      (e.boundElements || []).forEach((b) => {
        if (b.type === 'text') {
          const bt = targets.find((x) => x.id === b.id) || scene.find((x) => x.id === b.id);
          if (bt && !standaloneShapes.some((s) => s.id === bt.id)) standaloneShapes.push(bt);
        }
      });
    }
  }

  if (standaloneShapes.length) {
    const norm = normDrawingElements(standaloneShapes);
    const thumb = await renderShapeThumbSvg(norm.elements);
    const hasFree = standaloneShapes.some((x) => x.type === 'freedraw');
    const defTitle =
      standaloneShapes.length === 1
        ? layerName(standaloneShapes[0])
        : (hasFree ? 'رسم حر' : 'مجموعة أشكال') + ` (${standaloneShapes.filter((x) => !x.containerId).length})`;
    libData.shapes.unshift({
      id: uid(),
      title: defTitle,
      elements: norm.elements,
      width: norm.width,
      height: norm.height,
      preview: thumb,
      createdAt: Date.now()
    });
    savedTabs.push('shapes');
  }

  if (!savedTabs.length) {
    if (!opts.silent) toast('لم يتم العثور على عناصر قابلة للحفظ في التحديد الحالي', 'err');
    return false;
  }
  await Promise.all([...new Set(savedTabs)].map((t) => saveLibTab(t)));
  libActiveTab = savedTabs[0];
  if (libOpen()) renderLibraryWin();
  toast('تم حفظ المحدد في المكتبة (' + LIB_TABS.find((t) => t.id === savedTabs[0])!.label + ')', 'ok');
  return true;
}

export async function saveSelectionToLibrary(): Promise<boolean> {
  if (!api) return false;
  const scene = api.getSceneElements().filter((e) => !e.isDeleted);
  const selMap = api.getAppState().selectedElementIds || {};
  const targets = scene.filter((e) => selMap[e.id]);
  return saveElementsToLibrary(targets);
}

export async function handleExcalLibraryChange(items: any[]): Promise<void> {
  if (!Array.isArray(items) || !items.length) return;
  for (const it of items) {
    if (!it || !it.id || seenExcalLibIds.has(it.id)) continue;
    seenExcalLibIds.add(it.id);
    if (Array.isArray(it.elements) && it.elements.length) {
      await saveElementsToLibrary(it.elements, { silent: true });
    }
  }
}

/* ---------- Built-in physics / electricity symbols (physics tab) ---------- */

const PHYS_STROKE = '#F4F7FF';
type Pt = [number, number];

function physBase(gid: string, extra: Partial<NbElement>): NbElement {
  return newEl({
    strokeColor: PHYS_STROKE,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    roughness: 0,
    groupIds: [gid],
    ...extra
  });
}

/** Polyline through local points (offset by ox/oy), normalized for Excalidraw. */
function pLine(gid: string, ox: number, oy: number, pts: Pt[], extra: Partial<NbElement> = {}): NbElement {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return physBase(gid, {
    type: 'line',
    x: ox + minX,
    y: oy + minY,
    width: Math.max(1, Math.max(...xs) - minX),
    height: Math.max(1, Math.max(...ys) - minY),
    points: pts.map((p) => [p[0] - minX, p[1] - minY]),
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: null,
    ...extra
  });
}

function pArrow(gid: string, ox: number, oy: number, pts: Pt[], extra: Partial<NbElement> = {}): NbElement {
  return pLine(gid, ox, oy, pts, { type: 'arrow', endArrowhead: 'arrow', ...extra });
}

function pShape(
  gid: string,
  type: string,
  ox: number,
  oy: number,
  x: number,
  y: number,
  w: number,
  h: number,
  extra: Partial<NbElement> = {}
): NbElement {
  return physBase(gid, { type, x: ox + x, y: oy + y, width: w, height: h, ...extra });
}

function pDot(gid: string, ox: number, oy: number, cx: number, cy: number, r = 4): NbElement {
  return pShape(gid, 'ellipse', ox, oy, cx - r, cy - r, r * 2, r * 2, { backgroundColor: PHYS_STROKE });
}

/** Centered text label; cx/y are local coords (y = top of the text box). */
function pText(gid: string, ox: number, oy: number, cx: number, y: number, txt: string, fontSize = 18): NbElement {
  const m = measureTextBox(txt, fontSize, 1, 1.25);
  const w = Math.max(16, m.width);
  const h = Math.max(20, m.height);
  return physBase(gid, {
    type: 'text',
    x: ox + cx - w / 2,
    y: oy + y,
    width: w,
    height: h,
    text: txt,
    originalText: txt,
    fontSize,
    fontFamily: 1,
    textAlign: 'center',
    verticalAlign: 'top',
    lineHeight: 1.25,
    baseline: Math.round(fontSize * 0.9),
    autoResize: true,
    customData: RTL_RE.test(txt) ? { nbRtl: true } : undefined
  });
}

function arcPts(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 20): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

interface PhysicsSymbol {
  id: string;
  label: string;
  glyph: string;
  w: number;
  h: number;
  /** Draws the diagram in the top part of the w×h box; the Arabic label is appended on insert. */
  build: (x: number, y: number, gid: string) => NbElement[];
}

const PHYSICS_SYMBOLS: PhysicsSymbol[] = [
  {
    id: 'resistor',
    label: 'مقاومة',
    glyph: '⌁',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [40, 55]]),
      pLine(g, x, y, [[40, 55], [50, 35], [65, 75], [80, 35], [95, 75], [110, 35], [125, 75], [140, 55]]),
      pLine(g, x, y, [[140, 55], [180, 55]])
    ]
  },
  {
    id: 'battery',
    label: 'بطارية',
    glyph: '⎓',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [84, 55]]),
      pLine(g, x, y, [[84, 22], [84, 88]]),
      pLine(g, x, y, [[96, 40], [96, 70]], { strokeWidth: 5 }),
      pLine(g, x, y, [[96, 55], [180, 55]]),
      pText(g, x, y, 72, 8, '+', 20),
      pText(g, x, y, 110, 8, '−', 20)
    ]
  },
  {
    id: 'lamp',
    label: 'مصباح',
    glyph: '⊗',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [60, 55]]),
      pShape(g, 'ellipse', x, y, 60, 25, 60, 60),
      pLine(g, x, y, [[69, 34], [111, 76]]),
      pLine(g, x, y, [[111, 34], [69, 76]]),
      pLine(g, x, y, [[120, 55], [180, 55]])
    ]
  },
  {
    id: 'ammeter',
    label: 'أميتر',
    glyph: 'Ⓐ',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [58, 55]]),
      pShape(g, 'ellipse', x, y, 58, 23, 64, 64),
      pText(g, x, y, 90, 39, 'A', 28),
      pLine(g, x, y, [[122, 55], [180, 55]])
    ]
  },
  {
    id: 'voltmeter',
    label: 'فولتميتر',
    glyph: 'Ⓥ',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [58, 55]]),
      pShape(g, 'ellipse', x, y, 58, 23, 64, 64),
      pText(g, x, y, 90, 39, 'V', 28),
      pLine(g, x, y, [[122, 55], [180, 55]])
    ]
  },
  {
    id: 'switch',
    label: 'مفتاح كهربائي',
    glyph: '⎋',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [60, 55]]),
      pLine(g, x, y, [[60, 55], [114, 24]]),
      pLine(g, x, y, [[120, 55], [180, 55]]),
      pDot(g, x, y, 60, 55),
      pDot(g, x, y, 120, 55)
    ]
  },
  {
    id: 'capacitor',
    label: 'مكثف',
    glyph: '⊣⊢',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [84, 55]]),
      pLine(g, x, y, [[84, 22], [84, 88]]),
      pLine(g, x, y, [[96, 22], [96, 88]]),
      pLine(g, x, y, [[96, 55], [180, 55]])
    ]
  },
  {
    id: 'inductor',
    label: 'ملف حث',
    glyph: '∿∿',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[0, 55], [40, 55]]),
      ...[50, 70, 90, 110].map((cx) => pLine(g, x, y, arcPts(cx, 55, 10, 14, Math.PI, 0, 12))),
      pLine(g, x, y, [[120, 55], [180, 55]])
    ]
  },
  {
    id: 'lens',
    label: 'عدسة محدبة',
    glyph: '()',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, arcPts(40, 55, 70.7, 70.7, -Math.PI / 4, Math.PI / 4, 24)),
      pLine(g, x, y, arcPts(140, 55, 70.7, 70.7, (3 * Math.PI) / 4, (5 * Math.PI) / 4, 24)),
      pLine(g, x, y, [[10, 55], [170, 55]], { strokeStyle: 'dashed', strokeWidth: 1 }),
      pLine(g, x, y, [[82, 14], [90, 4], [98, 14]]),
      pLine(g, x, y, [[82, 96], [90, 106], [98, 96]])
    ]
  },
  {
    id: 'mirror',
    label: 'مرآة مستوية',
    glyph: '|╱',
    w: 180,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[90, 8], [90, 102]], { strokeWidth: 3 }),
      ...[20, 38, 56, 74, 92].map((hy) => pLine(g, x, y, [[90, hy], [108, hy - 13]], { strokeWidth: 1 })),
      pArrow(g, x, y, [[18, 30], [84, 55]]),
      pArrow(g, x, y, [[84, 55], [18, 82]])
    ]
  },
  {
    id: 'pulley',
    label: 'بكرة',
    glyph: '◎',
    w: 180,
    h: 165,
    build: (x, y, g) => [
      pLine(g, x, y, [[35, 8], [145, 8]], { strokeWidth: 3 }),
      pLine(g, x, y, [[90, 8], [90, 24]]),
      pShape(g, 'ellipse', x, y, 54, 24, 72, 72),
      pDot(g, x, y, 90, 60, 5),
      pLine(g, x, y, [[54, 60], [54, 108]]),
      pLine(g, x, y, [[126, 60], [126, 108]]),
      pShape(g, 'rectangle', x, y, 41, 108, 26, 18),
      pShape(g, 'rectangle', x, y, 113, 108, 26, 18)
    ]
  },
  {
    id: 'spring',
    label: 'زنبرك (نابض)',
    glyph: '∿',
    w: 200,
    h: 150,
    build: (x, y, g) => [
      pLine(g, x, y, [[20, 18], [20, 92]], { strokeWidth: 3 }),
      ...[30, 48, 66, 84].map((hy) => pLine(g, x, y, [[20, hy], [5, hy + 11]], { strokeWidth: 1 })),
      pLine(
        g,
        x,
        y,
        Array.from({ length: 41 }, (_, i): Pt => [20 + i * 3, 55 + 17 * Math.sin((i / 40) * Math.PI * 10)])
      ),
      pShape(g, 'rectangle', x, y, 140, 34, 42, 42)
    ]
  },
  {
    id: 'incline',
    label: 'مستوى مائل',
    glyph: '◢',
    w: 200,
    h: 160,
    build: (x, y, g) => [
      pLine(g, x, y, [[20, 110], [165, 28], [165, 110], [20, 110]]),
      ...[45, 75, 105, 135].map((hx) => pLine(g, x, y, [[hx, 110], [hx - 11, 122]], { strokeWidth: 1 })),
      pShape(g, 'rectangle', x, y, 72, 36, 46, 30, { angle: -Math.atan2(82, 145) }),
      pLine(g, x, y, arcPts(20, 110, 36, 36, -Math.atan2(82, 145), 0, 12), { strokeWidth: 1 }),
      pText(g, x, y, 66, 88, 'θ', 18)
    ]
  },
  {
    id: 'vectors',
    label: 'تحليل المتجهات',
    glyph: '↗',
    w: 190,
    h: 170,
    build: (x, y, g) => [
      pArrow(g, x, y, [[45, 105], [172, 105]]),
      pArrow(g, x, y, [[45, 105], [45, 14]]),
      pArrow(g, x, y, [[45, 105], [140, 35]], { strokeWidth: 3 }),
      pLine(g, x, y, [[140, 35], [140, 105]], { strokeStyle: 'dashed', strokeWidth: 1 }),
      pLine(g, x, y, [[45, 35], [140, 35]], { strokeStyle: 'dashed', strokeWidth: 1 }),
      pText(g, x, y, 152, 16, 'F', 20),
      pText(g, x, y, 96, 110, 'Fx', 16),
      pText(g, x, y, 22, 58, 'Fy', 16)
    ]
  }
];

function insertPhysicsSymbol(symbolId: string | undefined): void {
  const sym = PHYSICS_SYMBOLS.find((s) => s.id === symbolId);
  if (!sym || !api) return;
  const p = viewCenter(sym.w, sym.h);
  const gid = uid();
  const els = sym.build(p.x, p.y, gid);
  els.push(pText(gid, p.x, p.y, sym.w / 2, sym.h - 30, sym.label, 20));
  addElements(els, true);
  toast('تم إدراج رمز «' + sym.label + '» على السبورة', 'ok');
}

/* ---------- Built-in emoji section (emoji tab) ---------- */

const EMOJI_PICKER_ITEM_ID = 'emoji-picker';
const EMOJI_CHOICES: { emoji: string; title: string }[] = [
  { emoji: '😀', title: 'وجه مبتسم' },
  { emoji: '👍', title: 'إعجاب' },
  { emoji: '👏', title: 'تصفيق' },
  { emoji: '⭐', title: 'نجمة' },
  { emoji: '❤️', title: 'قلب' },
  { emoji: '🔥', title: 'نار / حماس' },
  { emoji: '💡', title: 'فكرة' },
  { emoji: '🧠', title: 'عقل / تفكير' },
  { emoji: '🤔', title: 'تساؤل' },
  { emoji: '✅', title: 'صح' },
  { emoji: '❌', title: 'خطأ' },
  { emoji: '❓', title: 'سؤال' },
  { emoji: '🎯', title: 'هدف' },
  { emoji: '🏆', title: 'كأس / بطولة' },
  { emoji: '🚀', title: 'صاروخ / انطلاق' },
  { emoji: '⚡', title: 'كهرباء' },
  { emoji: '🔋', title: 'بطارية' },
  { emoji: '🧲', title: 'مغناطيس' },
  { emoji: '🔭', title: 'تلسكوب' },
  { emoji: '🧪', title: 'تجربة' },
  { emoji: '📐', title: 'مثلث / هندسة' },
  { emoji: '📚', title: 'كتب' },
  { emoji: '✏️', title: 'قلم' },
  { emoji: '🎓', title: 'تخرج / طالب' }
];

function insertEmoji(item: LibItem): void {
  if (item.id === EMOJI_PICKER_ITEM_ID || !item.emoji) {
    hooks.toggleEmojiPicker();
    return;
  }
  if (!api) return;
  const fontSize = 64;
  const m = measureTextBox(item.emoji, fontSize, 1, 1.25);
  const w = Math.max(48, m.width);
  const h = Math.max(48, m.height);
  const p = viewCenter(w, h);
  addElements(
    [
      newEl({
        type: 'text',
        x: p.x,
        y: p.y,
        width: w,
        height: h,
        text: item.emoji,
        originalText: item.emoji,
        fontSize,
        fontFamily: 1,
        textAlign: 'center',
        verticalAlign: 'top',
        lineHeight: 1.25,
        baseline: Math.round(fontSize * 0.9),
        strokeColor: PHYS_STROKE,
        backgroundColor: 'transparent',
        roughness: 0,
        autoResize: true
      })
    ],
    true
  );
  toast('تم إدراج الإيموجي على السبورة', 'ok');
}

libData.physics = PHYSICS_SYMBOLS.map((s) => ({
  id: 'physics-' + s.id,
  title: s.label,
  text: s.glyph,
  width: s.w,
  height: s.h,
  builtin: true,
  physicsId: s.id,
  createdAt: 0
}));
libData.emoji = [
  {
    id: EMOJI_PICKER_ITEM_ID,
    title: 'فتح منتقي الإيموجي الكامل',
    emoji: '😊',
    builtin: true,
    createdAt: 0
  },
  ...EMOJI_CHOICES.map((c, i) => ({
    id: 'emoji-' + i,
    title: c.title,
    emoji: c.emoji,
    builtin: true,
    createdAt: 0
  }))
];

function insertLibItem(tabId: LibTabId, item: LibItem): void {
  if (tabId === 'physics') {
    insertPhysicsSymbol(item.physicsId);
    return;
  }
  if (tabId === 'emoji') {
    insertEmoji(item);
    return;
  }
  if (!api) return;
  if (tabId === 'images') {
    const fileId = uid();
    api.addFiles([{ id: fileId, dataURL: item.dataURL, mimeType: item.mimeType || 'image/png', created: Date.now() }]);
    const w = Math.min(560, item.width || 320);
    const h0 = Math.round(w * ((item.height || 240) / Math.max(1, item.width || 320)));
    const p = viewCenter(w, h0);
    addElements([newEl({ type: 'image', fileId, status: 'saved', scale: [1, 1], x: p.x, y: p.y, width: w, height: h0, strokeColor: 'transparent' })], true);
    toast('تم إدراج الصورة على السبورة', 'ok');
  } else if (tabId === 'shapes') {
    const src = item.elements || [];
    if (!src.length) return;
    const p = viewCenter(item.width || 200, item.height || 200);
    const idMap = new Map(src.map((e) => [e.id, uid()]));
    const gMap = new Map<string, string>();
    const clones = src.map((e) => {
      const c = JSON.parse(JSON.stringify(e)) as NbElement;
      c.id = idMap.get(e.id)!;
      c.x += p.x;
      c.y += p.y;
      c.seed = rnd();
      c.version = 1;
      c.versionNonce = rnd();
      c.updated = Date.now();
      c.groupIds = (e.groupIds || []).map((g) => {
        if (!gMap.has(g)) gMap.set(g, uid());
        return gMap.get(g)!;
      });
      if (c.containerId) c.containerId = idMap.get(c.containerId) || null;
      if (c.boundElements) {
        c.boundElements = c.boundElements.filter((b) => idMap.has(b.id)).map((b) => ({ ...b, id: idMap.get(b.id)! }));
        if (!c.boundElements.length) c.boundElements = null;
      }
      if ('startBinding' in c) {
        c.startBinding =
          c.startBinding && idMap.has(c.startBinding.elementId)
            ? { ...c.startBinding, elementId: idMap.get(c.startBinding.elementId)! }
            : null;
        c.endBinding =
          c.endBinding && idMap.has(c.endBinding.elementId)
            ? { ...c.endBinding, elementId: idMap.get(c.endBinding.elementId)! }
            : null;
      }
      return c;
    });
    addElements(clones, true);
    toast('تم إدراج الشكل من المكتبة', 'ok');
  } else if (tabId === 'text') {
    const txt = item.text || '';
    const fs = item.fontSize || 20;
    const ff = item.fontFamily || 1;
    const lh = item.lineHeight || 1.25;
    const m = measureTextBox(txt, fs, ff, lh);
    const p = viewCenter(Math.max(40, m.width), Math.max(24, m.height));
    addElements(
      [
        newEl({
          type: 'text',
          x: p.x,
          y: p.y,
          width: Math.max(24, m.width),
          height: Math.max(24, m.height),
          text: txt,
          originalText: txt,
          fontSize: fs,
          fontFamily: ff,
          textAlign: item.textAlign || (RTL_RE.test(txt) ? 'right' : 'left'),
          verticalAlign: 'top',
          lineHeight: lh,
          baseline: Math.round(fs * 0.9),
          strokeColor: item.strokeColor || '#F4F7FF',
          backgroundColor: 'transparent',
          autoResize: true,
          customData: RTL_RE.test(txt) ? { nbRtl: true } : undefined
        })
      ],
      true
    );
    toast('تم إدراج النص من المكتبة', 'ok');
  } else if (tabId === 'embed') {
    if (item.kind === 'html') {
      createHtmlBlock(item.html || '', undefined, undefined, item.title);
    } else {
      const w = item.width || 640;
      const h0 = item.height || 400;
      const p = viewCenter(w, h0);
      addElements([newEl({ type: 'embeddable', link: item.url, x: p.x, y: p.y, width: w, height: h0, strokeColor: '#34D399', validated: true })], true);
      toast('تم تضمين الرابط من المكتبة', 'ok');
    }
  } else if (tabId === 'markdown') {
    createMdBlock(item.md || '');
  }
}

function renderLibraryAddBox(): void {
  const box = $('#nb-lib-add-box');
  if (!box) return;
  box.innerHTML = '';
  box.classList.toggle('show', libAddOpen && ['text', 'embed', 'markdown'].includes(libActiveTab));
  if (!box.classList.contains('show')) return;

  const titleInp = el('input', { class: 'nb-input', placeholder: libActiveTab === 'embed' ? 'عنوان الرابط (اختياري)' : 'عنوان العنصر في المكتبة…' });
  const bodyInp =
    libActiveTab === 'embed'
      ? el('input', { class: 'nb-input', placeholder: 'https://example.com', style: 'direction:ltr' })
      : el('textarea', {
          placeholder: libActiveTab === 'markdown' ? '# عنوان Markdown\n\nاكتب المحتوى أو المعادلات أو Mermaid…' : 'اكتب النص المراد حفظه في المكتبة…'
        });
  const row = el('div', { class: 'row' });
  const cancel = el('button', { class: 'nb-btn', style: 'height:30px;padding:0 12px;font-size:12px' }, 'إلغاء');
  const save = el('button', { class: 'nb-btn primary', style: 'height:30px;padding:0 12px;font-size:12px' }, ic('check', 14) + '<span>حفظ في المكتبة</span>');
  cancel.onclick = () => {
    libAddOpen = false;
    renderLibraryAddBox();
  };
  save.onclick = async () => {
    const val = bodyInp.value.trim();
    if (!val) return toast('أدخل المحتوى أولاً', 'err');
    if (libActiveTab === 'text') {
      libData.text.unshift({
        id: uid(),
        title: titleInp.value.trim() || val.replace(/\s+/g, ' ').slice(0, 32),
        text: val,
        fontSize: 20,
        fontFamily: 1,
        textAlign: RTL_RE.test(val) ? 'right' : 'left',
        strokeColor: '#F4F7FF',
        lineHeight: 1.25,
        createdAt: Date.now()
      });
    } else if (libActiveTab === 'embed') {
      const url = /^https?:\/\//i.test(val) ? val : 'https://' + val;
      let host = url;
      try {
        host = new URL(url).hostname.replace(/^www\./, '');
      } catch {}
      libData.embed.unshift({
        id: uid(),
        title: titleInp.value.trim() || host,
        kind: 'url',
        url,
        width: 640,
        height: 400,
        createdAt: Date.now()
      });
    } else if (libActiveTab === 'markdown') {
      const hd = (val.match(/^#+\s+(.+)$/m) || [])[1];
      libData.markdown.unshift({
        id: uid(),
        title: titleInp.value.trim() || hd || 'كتلة Markdown',
        md: val,
        width: 620,
        height: 460,
        createdAt: Date.now()
      });
    }
    await saveLibTab(libActiveTab);
    libAddOpen = false;
    renderLibraryWin();
    toast('تم الحفظ في المكتبة', 'ok');
  };
  row.append(cancel, save);
  box.append(titleInp, bodyInp, row);
  setTimeout(() => bodyInp.focus(), 30);
}

function renderLibraryGrid(): void {
  const body = $('#nb-lib-body');
  if (!body) return;
  body.innerHTML = '';
  const list = libData[libActiveTab] || [];
  const q = libQuery.trim().toLowerCase();
  const filtered = q
    ? list.filter(
        (it) =>
          (it.title || '').toLowerCase().includes(q) ||
          (it.text || '').toLowerCase().includes(q) ||
          (it.url || '').toLowerCase().includes(q) ||
          (it.md || '').toLowerCase().includes(q) ||
          (it.emoji || '').includes(q) ||
          (it.physicsId || '').toLowerCase().includes(q)
      )
    : list;

  if (!filtered.length) {
    const emptyMsgs: Record<LibTabId, string> = {
      images: 'لا توجد صور محفوظة بعد — حدّد صورة على السبورة واضغط «حفظ المحدد» أو أضف صورة من جهازك',
      shapes: 'لا توجد أشكال أو رسوم حرة محفوظة بعد — ارسم أو حدّد أي شكل على السبورة واضغط «حفظ المحدد»',
      text: 'لا توجد نصوص محفوظة بعد — حدّد نصاً على السبورة أو أضف نصاً جديداً',
      embed: 'لا توجد روابط تضمين محفوظة بعد — حدّد عنصر تضمين أو أضف رابطاً جديداً',
      markdown: 'لا توجد كتل Markdown محفوظة بعد — حدّد كتلة Markdown أو أضف كتلة جديدة',
      physics: 'لا توجد رموز فيزياء مطابقة لبحثك — جرّب كلمة أخرى مثل «مقاومة» أو «عدسة»',
      emoji: 'لا يوجد إيموجي مطابق لبحثك — جرّب كلمة أخرى أو افتح منتقي الإيموجي الكامل'
    };
    body.innerHTML = `<div class="nb-empty" style="padding:48px 18px">${ic(LIB_TABS.find((t) => t.id === libActiveTab)!.icon, 30)}<span>${emptyMsgs[libActiveTab]}</span></div>`;
    return;
  }

  const grid = el('div', { class: 'nb-lib-grid' });
  filtered.forEach((item) => {
    const card = el('div', { class: 'nb-lib-card', 'data-tip': 'انقر للإدراج على السبورة' });
    const thumb = el('div', { class: 'nb-lib-thumb' });
    if (libActiveTab === 'images') {
      thumb.classList.add('nb-checker');
      thumb.appendChild(el('img', { src: item.dataURL, alt: item.title || '' }));
    } else if (libActiveTab === 'shapes') {
      if (item.preview) thumb.appendChild(el('img', { src: item.preview, alt: item.title || '' }));
      else thumb.innerHTML = ic('shapes', 32);
    } else if (libActiveTab === 'text') {
      const p = el('div', { class: 'txt-prev' });
      p.style.color = item.strokeColor || '#F4F7FF';
      p.textContent = item.text || '';
      thumb.appendChild(p);
    } else if (libActiveTab === 'embed') {
      thumb.innerHTML = `<div class="url-prev">${ic(item.kind === 'html' ? 'fileCode' : 'globe', 24)}<span>${esc(item.kind === 'html' ? 'تطبيق HTML تفاعلي' : item.url || '')}</span></div>`;
    } else if (libActiveTab === 'markdown') {
      const p = el('div', { class: 'txt-prev', style: 'color:#a9c1ff;font-family:ui-monospace,monospace;font-size:11px' });
      p.textContent = (item.md || '').slice(0, 220);
      thumb.appendChild(p);
    } else if (libActiveTab === 'physics') {
      const p = el('div', {
        class: 'txt-prev',
        style: 'color:#F4F7FF;font-size:38px;line-height:1.2;text-align:center'
      });
      p.textContent = item.text || '⚡';
      thumb.appendChild(p);
    } else if (libActiveTab === 'emoji') {
      const p = el('div', { class: 'txt-prev', style: 'font-size:42px;line-height:1.2;text-align:center' });
      p.textContent = item.emoji || '😀';
      thumb.appendChild(p);
    }
    const meta = el('div', { class: 'nb-lib-meta' }, `<span class="nm">${esc(item.title || 'عنصر')}</span>`);
    if (!item.builtin && !isBuiltinLibTab(libActiveTab)) {
      const del = el('button', { class: 'nb-lib-del', 'data-tip': 'حذف من المكتبة' }, ic('trash', 13));
      del.onclick = async (ev) => {
        ev.stopPropagation();
        libData[libActiveTab] = libData[libActiveTab].filter((x) => x.id !== item.id);
        await saveLibTab(libActiveTab);
        renderLibraryWin();
        toast('تم الحذف من المكتبة');
      };
      meta.appendChild(del);
    }
    card.append(thumb, meta);
    card.onclick = () => insertLibItem(libActiveTab, item);
    grid.appendChild(card);
  });
  body.appendChild(grid);
}

function renderLibraryWin(): void {
  const tabsEl = $('#nb-lib-tabs');
  if (!tabsEl) return;
  tabsEl.innerHTML = '';
  LIB_TABS.forEach((t) => {
    const cnt = (libData[t.id] || []).length;
    const b = el(
      'button',
      { class: 'nb-lib-tab' + (libActiveTab === t.id ? ' on' : '') },
      `${ic(t.icon, 14)}<span>${t.label}</span><span class="cnt">${cnt}</span>`
    );
    b.onclick = () => {
      libActiveTab = t.id;
      libAddOpen = false;
      renderLibraryWin();
    };
    tabsEl.appendChild(b);
  });

  const addBtn = $('#nb-lib-add-btn');
  if (addBtn) {
    if (libActiveTab === 'images') {
      addBtn.innerHTML = ic('plus', 14) + '<span>إضافة صورة</span>';
      addBtn.onclick = () => $('#nb-lib-img-file')?.click();
    } else if (libActiveTab === 'shapes') {
      addBtn.innerHTML = ic('bookmark', 14) + '<span>حفظ المحدد من السبورة</span>';
      addBtn.onclick = saveSelectionToLibrary;
    } else if (libActiveTab === 'physics') {
      addBtn.innerHTML = ic('zap', 14) + '<span>رموز جاهزة — انقر للإدراج</span>';
      addBtn.onclick = () => toast('انقر أي رمز فيزياء أو كهرباء لإدراجه على السبورة');
    } else if (libActiveTab === 'emoji') {
      addBtn.innerHTML = ic('smile', 14) + '<span>فتح منتقي الإيموجي</span>';
      addBtn.onclick = () => hooks.toggleEmojiPicker();
    } else {
      const lbl = libActiveTab === 'text' ? 'إضافة نص' : libActiveTab === 'embed' ? 'إضافة رابط' : 'إضافة Markdown';
      addBtn.innerHTML = ic('plus', 14) + `<span>${lbl}</span>`;
      addBtn.onclick = () => {
        libAddOpen = !libAddOpen;
        renderLibraryAddBox();
      };
    }
  }
  refreshLibSelBadge();
  renderLibraryAddBox();
  renderLibraryGrid();
}

function buildLibraryWin(): HTMLElement {
  let w = $('#nb-lib-win');
  if (w) return w;
  w = el('section', {
    id: 'nb-lib-win',
    class: 'nb-panel',
    'data-win-id': 'library',
    role: 'region',
    'aria-label': 'المكتبة',
    dir: 'rtl'
  });
  w.innerHTML =
    `<header class="nb-panel-head nb-lib-head">` +
    `<span class="nb-grip">${ic('grip', 14)}</span>` +
    `<span class="nb-head-ic lic">${ic('library', 16)}</span>` +
    `<h3 class="nb-title">المكتبة · Library</h3>` +
    `<button class="nb-btn primary" id="nb-lib-save-sel" style="height:28px;padding:0 11px;font-size:12px" data-tip="حفظ العناصر المحددة على السبورة في المكتبة"></button>` +
    `<span class="nb-head-actions">` +
    `<button type="button" class="nb-hbtn" id="nb-lib-edge" data-act="edge" data-tip="تصغير للحافة" aria-label="تصغير للحافة">${ic('panelEdge', 14)}</button>` +
    `<button type="button" class="nb-hbtn" id="nb-lib-more" data-act="more" data-tip="المزيد من خيارات النافذة" aria-label="المزيد من خيارات النافذة">${ic('moreVertical', 14)}</button>` +
    `<button type="button" class="nb-hbtn" id="nb-lib-x" data-act="close" data-tip="إغلاق" aria-label="إغلاق المكتبة">${ic('x', 15)}</button>` +
    `</span>` +
    `</header>` +
    `<div class="nb-tab-strip" id="nb-lib-tabstrip" role="tablist" style="display:none"></div>` +
    `<nav class="nb-lib-tabs" id="nb-lib-tabs"></nav>` +
    `<div class="nb-lib-bar">` +
    `<div class="nb-search">${ic('search', 14)}<input class="nb-input" id="nb-lib-q" placeholder="بحث في المكتبة…"></div>` +
    `<button class="nb-btn" id="nb-lib-add-btn" style="height:30px;padding:0 12px;font-size:12px"></button>` +
    `</div>` +
    `<div class="nb-lib-add" id="nb-lib-add-box"></div>` +
    `<div class="nb-lib-body nb-panel-body" id="nb-lib-body"></div>` +
    `<div class="nb-size"></div>` +
    ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw']
      .map((d) => `<div class="nb-rz nb-rz-${d}" data-dir="${d}"></div>`)
      .join('');
  document.body.appendChild(w);

  w.addEventListener(
    'pointerdown',
    () => {
      windowManager.focusWindow('library');
    },
    true
  );
  w.addEventListener('keydown', (e) => {
    if (isTyping(e.target)) e.stopPropagation();
  });

  $('#nb-lib-x', w)!.onclick = closeLibraryWin;
  $('#nb-lib-save-sel', w)!.onclick = saveSelectionToLibrary;
  $('#nb-lib-edge', w)!.onclick = (ev) => {
    ev.stopPropagation();
    const docked = windowManager.toggleEdgeDock('library');
    toast(docked ? 'تم تصغير نافذة المكتبة إلى حافة الشاشة' : 'تم تثبيت نافذة المكتبة مفتوحة');
  };
  const moreBtn = $<HTMLButtonElement>('#nb-lib-more', w)!;
  moreBtn.onclick = (ev) => {
    ev.stopPropagation();
    openPanelOverflowMenu('library', moreBtn, {
      onToggleCollapse: () => {
        const cur = windowManager.getWindow('library');
        windowManager.updateWindowLayout(
          'library',
          { collapsed: !cur.collapsed },
          { immediatePersist: true, updateAnchor: false }
        );
      },
      onUnedge: () => {
        windowManager.unedgePanel('library');
        toast('تم تثبيت نافذة المكتبة مفتوحة');
      },
      onDetachTab: () => {
        windowManager.detachFromTabGroup('library', true);
        toast('تم فصل المكتبة عن مجموعة التبويبات');
      },
      onReset: () => {
        resetLibraryWinLayout();
        toast('تمت إعادة تعيين موضع نافذة المكتبة', 'ok');
      }
    });
  };

  const qInp = $<HTMLInputElement>('#nb-lib-q', w)!;
  qInp.oninput = () => {
    libQuery = qInp.value;
    renderLibraryGrid();
  };

  w.addEventListener('pointerdown', (e) => {
    if (w!.classList.contains('nb-as-mobile-sheet')) return;
    const t = e.target as Element | null;
    const rz = t?.closest<HTMLElement>('.nb-rz');
    if (rz && rz.dataset.dir) {
      startUnifiedResize({
        panelEl: w!,
        panelId: 'library',
        dir: rz.dataset.dir,
        captureEl: rz,
        event: e,
        minW: 240,
        minH: 200,
        onFinish: (res) => {
          windowManager.updateWindowLayout(
            'library',
            {
              x: res.x,
              y: res.y,
              w: res.w,
              ...(res.vert ? { h: res.h } : {}),
              edgeSide: res.edgeSide,
              edgeAnchor: res.edgeAnchor
            },
            { immediatePersist: true, clearPreset: true }
          );
        }
      });
      return;
    }
    const hd = t?.closest<HTMLElement>('.nb-lib-head');
    if (hd && !t?.closest('button,input,select,textarea,a')) {
      startUnifiedDrag({
        panelEl: w!,
        panelId: 'library',
        captureEl: hd,
        event: e,
        allowScreenDock: true,
        allowTabDrop: true,
        onFinish: (res) => {
          windowManager.updateWindowLayout(
            'library',
            {
              x: res.x,
              y: res.y,
              dock: res.dock,
              edgeSide: res.edgeSide,
              edgeAnchor: res.edgeAnchor
            },
            { immediatePersist: true, clearPreset: true }
          );
        }
      });
    }
  });

  w.querySelector<HTMLElement>('.nb-lib-head')?.addEventListener('dblclick', (e) => {
    if ((e.target as Element | null)?.closest('button') || w!.classList.contains('nb-as-mobile-sheet')) return;
    const cur = windowManager.getWindow('library');
    windowManager.updateWindowLayout(
      'library',
      { collapsed: !cur.collapsed },
      { immediatePersist: true, updateAnchor: false }
    );
  });

  $<HTMLInputElement>('#nb-lib-img-file')?.addEventListener('change', async (e) => {
    const inp = e.target as HTMLInputElement;
    const files = [...(inp.files || [])];
    if (!files.length) return;
    await ensureLibLoaded();
    let added = 0;
    for (const f of files) {
      const dataURL = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result || ''));
        r.onerror = () => res('');
        r.readAsDataURL(f);
      });
      if (!dataURL) continue;
      const dims = await new Promise<{ w: number; h: number }>((res) => {
        const img = new Image();
        img.onload = () => res({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 });
        img.onerror = () => res({ w: 320, h: 240 });
        img.src = dataURL;
      });
      libData.images.unshift({
        id: uid(),
        title: f.name.replace(/\.[^.]+$/, '') || 'صورة',
        dataURL,
        mimeType: f.type || 'image/png',
        width: dims.w,
        height: dims.h,
        createdAt: Date.now()
      });
      added++;
    }
    inp.value = '';
    if (added) {
      await saveLibTab('images');
      libActiveTab = 'images';
      renderLibraryWin();
      toast(`تمت إضافة ${added} صورة إلى المكتبة`, 'ok');
    }
  });

  syncLibraryWinLayout();
  return w;
}

export async function openLibraryWin(tab?: string): Promise<void> {
  if (tab && LIB_TABS.some((t) => t.id === tab)) libActiveTab = tab as LibTabId;
  await applyLibraryOpenDom(true);
  windowManager.setWindowOpen('library', true);
}

export function clampLibraryWinOnResize(): void {
  syncLibraryWinLayout();
}

export function resetLibraryWinLayout(): void {
  const def = computeDefaultLayout('library');
  windowManager.updateWindowLayout(
    'library',
    {
      ...def,
      pinned: false,
      collapsed: false,
      edgeDocked: false,
      tabGroupId: null
    },
    { immediatePersist: true, clearPreset: true }
  );
  windowManager.setEdgeExpanded('library', false);
  syncLibraryWinLayout();
  refreshLibBtn();
}

export function destroyLibraryWin(): void {
  libIsOpen = false;
  const w = $('#nb-lib-win');
  if (w) w.remove();
  libAddOpen = false;
  refreshLibBtn();
  if (unsubLibWm) {
    unsubLibWm();
    unsubLibWm = null;
  }
  if (unregLibHost) {
    unregLibHost();
    unregLibHost = null;
  }
}

export function initLibraryListeners(signal?: AbortSignal): void {
  if (unregLibHost) unregLibHost();
  unregLibHost = windowManager.registerHostActions('library', {
    isOpen: () => libIsOpen,
    isAvailable: () => true,
    setOpen: (open) => {
      void applyLibraryOpenDom(open);
    },
    getElement: () => $('#nb-lib-win')
  });

  if (unsubLibWm) unsubLibWm();
  unsubLibWm = windowManager.subscribe(() => {
    if ($('#nb-lib-win')) {
      syncLibraryWinLayout();
    }
    refreshLibBtn();
  });

  signal?.addEventListener(
    'abort',
    () => {
      if (unsubLibWm) {
        unsubLibWm();
        unsubLibWm = null;
      }
      if (unregLibHost) {
        unregLibHost();
        unregLibHost = null;
      }
    },
    { once: true }
  );

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target as Element | null;
      const addLi = target?.closest?.('.excalidraw li[data-testid="addToLibrary"]');
      if (!addLi) return;
      e.preventDefault();
      e.stopPropagation();
      if (api) api.updateScene({ appState: { contextMenu: null } });
      saveSelectionToLibrary();
    },
    { capture: true, signal }
  );
}
