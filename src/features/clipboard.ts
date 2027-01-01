import { $, isTyping, modalOpen, rnd, toast, uid } from '../core/dom';
import { measureTextBox, wrapLines } from '../core/fonts';
import { bump, elBox, focusCanvas, newEl, triggerHistory, unionBox, viewCenter, RTL_RE } from '../core/scene';
import { api, canStudentEditElement, lastAppState } from '../core/state';
import { htmlReg, mdReg, saveRegs } from '../core/storage';
import type { NbElement } from '../types/board';
import { isToolAllowed } from './tools';

/**
 * Board clipboard + history.
 *
 * Copy/cut snapshot the selected units (bound text, internal bound arrows and
 * frame children included) into an in-memory payload, mirror it to
 * localStorage for cross-tab/board paste, and write a short marker token to
 * the system clipboard. The marker is how paste tells "the user copied board
 * elements" apart from "the user copied text/an image in another app since":
 * marker present -> paste elements; anything else -> paste that text/image.
 *
 * Keyboard paste is handled on the `paste` event (clipboardData needs no
 * permission prompt and fires for Ctrl+V); the props-panel button has no
 * paste event, so it falls back to navigator.clipboard.read()/readText()
 * with permission guards, then to the internal payload.
 *
 * Permissions: copy/cut require every selected unit to pass
 * canStudentEditElement (same rule as duplicate/delete in props-panel);
 * paste requires a writable canvas and the tool for each pasted element type
 * to be allowed; undo/redo are blocked on a read-only (view-mode) canvas.
 * Nothing here runs while typing, while a modal/command palette is open, or
 * while a text element is being edited.
 */

interface ClipPayload {
  token: string;
  elements: NbElement[];
  /** Registry snapshots keyed by the ORIGINAL md/html registry id. */
  md: Record<string, string>;
  html: Record<string, string>;
  /** Image files keyed by fileId, so paste works on another board/tab. */
  files: Record<string, any>;
  /** Bbox of the copied units, for offset vs viewport-centre placement. */
  box: { x1: number; y1: number; x2: number; y2: number };
  count: number;
}

const MARKER_PREFIX = 'nagy-board-clipboard:';
const LS_KEY = 'nb:clipboard-v1';
const LS_MAX_CHARS = 2_000_000;

let clip: ClipPayload | null = null;
let pasteCascade = 0;
/** True when the system-clipboard marker write failed: next paste is ours. */
let preferInternalOnce = false;
let initialized = false;
let pasteEventSeq = 0;

const deepClone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const visibleCount = (els: NbElement[]): number => els.filter((e) => !e.containerId).length;

function canvasReadOnly(): boolean {
  const s = api ? api.getAppState() : lastAppState;
  return !!s?.viewModeEnabled;
}

function editingText(): boolean {
  const s = api ? api.getAppState() : lastAppState;
  return !!s?.editingElement;
}

/** Element type -> toolbar tool id that must be allowed to create it. */
function toolForElementType(type: string): string {
  if (type === 'embeddable') return 'embed';
  if (type === 'magicframe') return 'frame';
  return type;
}

/**
 * Selected units expanded to everything that must travel together: bound
 * text, arrows bound at both ends to copied elements, and frame children.
 * Mirrors selUnits() in props-panel (not imported: props-panel imports this
 * module for its buttons, so importing back would be a cycle).
 */
function selectionUnits(): NbElement[] {
  if (!api) return [];
  const scene = api.getSceneElements();
  const sel = api.getAppState().selectedElementIds || {};
  const byId = new Map(scene.map((e) => [e.id, e]));
  const picked = new Map<string, NbElement>();
  const add = (e: NbElement | undefined): boolean => {
    if (!e || e.isDeleted || picked.has(e.id)) return false;
    picked.set(e.id, e);
    return true;
  };
  scene.forEach((e) => {
    if (sel[e.id]) add(e);
  });
  // A bound text whose container is copied travels with it; a bound text
  // selected on its own (container not selected) stays a standalone copy.
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of [...picked.values()]) {
      (e.boundElements || []).forEach((b) => {
        const t = byId.get(b.id);
        if (!t || picked.has(t.id)) return;
        if (b.type === 'text') grew = add(t) || grew;
        else if (b.type === 'arrow') {
          const sb = (t as NbElement).startBinding?.elementId;
          const eb = (t as NbElement).endBinding?.elementId;
          const internal =
            (!sb || picked.has(sb)) && (!eb || picked.has(eb)) && (!!sb || !!eb);
          if (internal) grew = add(t) || grew;
        }
      });
      if (e.type === 'frame' || e.type === 'magicframe') {
        scene.forEach((c) => {
          if (c.frameId === e.id) grew = add(c) || grew;
        });
      }
    }
  }
  // Preserve scene (z) order.
  return scene.filter((e) => picked.has(e.id));
}

function buildPayload(src: NbElement[]): ClipPayload {
  const md: Record<string, string> = {};
  const html: Record<string, string> = {};
  const files: Record<string, any> = {};
  const allFiles = api ? api.getFiles() : {};
  src.forEach((e) => {
    if (e.link?.startsWith('nboard://md/')) md[e.link.slice(12)] = mdReg[e.link.slice(12)] || '';
    if (e.link?.startsWith('nboard://html/')) html[e.link.slice(14)] = htmlReg[e.link.slice(14)] || '';
    if (e.type === 'image' && e.fileId && allFiles[e.fileId]) files[e.fileId] = deepClone(allFiles[e.fileId]);
  });
  const boxes = src.filter((e) => !e.containerId).map(elBox);
  return {
    token: uid(),
    elements: deepClone(src),
    md,
    html,
    files,
    box: boxes.length ? unionBox(boxes) : { x1: 0, y1: 0, x2: 0, y2: 0 },
    count: visibleCount(src)
  };
}

function persistPayload(p: ClipPayload): void {
  try {
    const json = JSON.stringify(p);
    if (json.length <= LS_MAX_CHARS) localStorage.setItem(LS_KEY, json);
    else localStorage.removeItem(LS_KEY);
  } catch {
    /* quota / private mode: in-memory payload still works */
  }
}

function loadPersistedPayload(token: string): ClipPayload | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as ClipPayload;
    return p && p.token === token && Array.isArray(p.elements) ? p : null;
  } catch {
    return null;
  }
}

let markerWritePending = false;
async function writeMarker(p: ClipPayload): Promise<void> {
  preferInternalOnce = false;
  markerWritePending = true;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('unsupported');
    await navigator.clipboard.writeText(MARKER_PREFIX + p.token);
  } catch {
    // No system marker (permission/focus/insecure context): the next paste
    // must still prefer our elements over whatever stale text is around.
    preferInternalOnce = true;
  } finally {
    markerWritePending = false;
  }
}

function guardSelection(action: 'copy' | 'cut'): NbElement[] | null {
  if (!api || editingText()) return null;
  if (action === 'cut' && canvasReadOnly()) {
    toast('السبورة للقراءة فقط حالياً', 'err');
    return null;
  }
  const src = selectionUnits();
  if (!src.length) {
    toast('حدّد عنصراً أولاً', 'err');
    return null;
  }
  if (src.some((e) => !canStudentEditElement(e))) {
    toast('بعض العناصر المحددة غير مصرح لك بتعديلها', 'err');
    return null;
  }
  return src;
}

export async function copySelection(): Promise<boolean> {
  const src = guardSelection('copy');
  if (!src) return false;
  clip = buildPayload(src);
  pasteCascade = 0;
  persistPayload(clip);
  await writeMarker(clip);
  toast('تم نسخ ' + clip.count + ' عنصر', 'ok');
  focusCanvas();
  return true;
}

export async function cutSelection(): Promise<boolean> {
  const src = guardSelection('cut');
  if (!src || !api) return false;
  clip = buildPayload(src);
  pasteCascade = 0;
  persistPayload(clip);
  const ids = new Set(src.map((e) => e.id));
  api.updateScene({
    elements: api.getSceneElements().map((e) => (ids.has(e.id) ? bump({ ...e, isDeleted: true }) : e)),
    appState: { selectedElementIds: {}, selectedGroupIds: {} },
    commitToHistory: true
  });
  await writeMarker(clip);
  toast('تم قص ' + clip.count + ' عنصر', 'ok');
  focusCanvas();
  return true;
}

/** Clone payload elements with fresh ids/groups/bindings/registries. */
function materialize(p: ClipPayload, dx: number, dy: number): NbElement[] {
  const idMap = new Map(p.elements.map((e) => [e.id, uid()]));
  const gMap = new Map<string, string>();
  let regsDirty = false;
  const clones = p.elements.map((e) => {
    const c: NbElement = deepClone(e);
    c.id = idMap.get(e.id)!;
    c.x += dx;
    c.y += dy;
    c.seed = rnd();
    c.version = 1;
    c.versionNonce = rnd();
    c.updated = Date.now();
    c.isDeleted = false;
    c.locked = false;
    c.groupIds = (e.groupIds || []).map((g) => {
      if (!gMap.has(g)) gMap.set(g, uid());
      return gMap.get(g)!;
    });
    c.frameId = c.frameId ? idMap.get(c.frameId) || null : null;
    if (c.containerId) c.containerId = idMap.get(c.containerId) || null;
    if (c.boundElements) {
      c.boundElements = c.boundElements
        .filter((b) => idMap.has(b.id))
        .map((b) => ({ ...b, id: idMap.get(b.id)! }));
      if (!c.boundElements.length) c.boundElements = null;
    }
    // Keep bindings whose endpoint was copied too; drop dangling ones.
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
    // Duplicate md/html registry entries under fresh ids (like duplicateSel,
    // but from the copy-time snapshot so cross-board paste keeps content).
    if (c.link?.startsWith('nboard://md/')) {
      const nid = uid();
      mdReg[nid] = p.md[c.link.slice(12)] ?? mdReg[c.link.slice(12)] ?? '';
      c.link = 'nboard://md/' + nid;
      regsDirty = true;
    }
    if (c.link?.startsWith('nboard://html/')) {
      const nid = uid();
      htmlReg[nid] = p.html[c.link.slice(14)] ?? htmlReg[c.link.slice(14)] ?? '';
      c.link = 'nboard://html/' + nid;
      regsDirty = true;
    }
    // Strip ownership so board-sync stamps the pasting user; otherwise a
    // student pasting would inherit a teacher owner and lose edit rights.
    if (c.customData) {
      const cd = { ...c.customData };
      delete cd.nbOwnerRole;
      delete cd.nbOwnerId;
      c.customData = cd;
    }
    return c;
  });
  if (regsDirty) saveRegs();
  return clones;
}

function pasteGuard(): boolean {
  if (!api || editingText()) return false;
  if (canvasReadOnly()) {
    toast('السبورة للقراءة فقط حالياً', 'err');
    return false;
  }
  return true;
}

function pasteElements(p: ClipPayload): boolean {
  if (!api || !pasteGuard()) return false;
  // Bound text travels with its container; it is not a separate text-tool use.
  const blocked = p.elements.find(
    (e) => !(e.type === 'text' && e.containerId) && !isToolAllowed(toolForElementType(e.type))
  );
  if (blocked) {
    toast('بعض العناصر المنسوخة غير مصرح لك بإضافتها حالياً', 'err');
    return false;
  }
  // Restore any image files this board does not have yet.
  const have = api.getFiles();
  const missing = Object.values(p.files || {}).filter((f: any) => f && f.id && !have[f.id]);
  if (missing.length) api.addFiles(missing);

  pasteCascade += 1;
  const off = 20 * pasteCascade;
  let dx = off;
  let dy = off;
  // If the copied spot is outside the current viewport (scrolled away or a
  // different board), land centred in the viewport instead of off-screen.
  const s = api.getAppState();
  const z = s.zoom.value || 1;
  const vx1 = -s.scrollX;
  const vy1 = -s.scrollY;
  const vx2 = vx1 + s.width / z;
  const vy2 = vy1 + s.height / z;
  const cx = (p.box.x1 + p.box.x2) / 2 + dx;
  const cy = (p.box.y1 + p.box.y2) / 2 + dy;
  if (cx < vx1 || cx > vx2 || cy < vy1 || cy > vy2) {
    const w = Math.max(1, p.box.x2 - p.box.x1);
    const h = Math.max(1, p.box.y2 - p.box.y1);
    const c = viewCenter(w, h);
    dx = c.x - p.box.x1;
    dy = c.y - p.box.y1;
  }
  const clones = materialize(p, dx, dy);
  api.updateScene({
    elements: [...api.getSceneElements(), ...clones],
    appState: {
      selectedElementIds: Object.fromEntries(
        clones.filter((c) => !c.containerId).map((c) => [c.id, true])
      ),
      selectedGroupIds: {}
    },
    commitToHistory: true
  });
  toast('تم لصق ' + visibleCount(clones) + ' عنصر', 'ok');
  focusCanvas();
  return true;
}

function pasteText(text: string): boolean {
  if (!api || !pasteGuard()) return false;
  const clean = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return false;
  if (!isToolAllowed('text')) {
    toast('أداة النص غير مصرح بها لك حالياً', 'err');
    return false;
  }
  const s = api.getAppState();
  const fontSize = s.currentItemFontSize || 20;
  const fontFamily = s.currentItemFontFamily || 1;
  const lineHeight = 1.25;
  const maxW = 640;
  const m = measureTextBox(clean, fontSize, fontFamily, lineHeight, maxW);
  const wrapped = wrapLines(clean, maxW).join('\n');
  const w = Math.max(20, Math.min(maxW, m.width));
  const h = Math.max(fontSize * lineHeight, m.height);
  const rtl = RTL_RE.test(clean);
  const p = viewCenter(w, h);
  const elItem = newEl({
    type: 'text',
    x: p.x,
    y: p.y,
    width: w,
    height: h,
    text: wrapped,
    originalText: clean,
    fontSize,
    fontFamily,
    textAlign: rtl ? 'right' : s.currentItemTextAlign || 'left',
    verticalAlign: 'top',
    lineHeight,
    baseline: Math.round(fontSize * 0.9),
    autoResize: w < maxW,
    strokeColor: s.currentItemStrokeColor || '#F4F7FF',
    backgroundColor: 'transparent',
    roughness: 0,
    customData: rtl ? { nbRtl: true } : undefined
  });
  api.updateScene({
    elements: [...api.getSceneElements(), elItem],
    appState: { selectedElementIds: { [elItem.id]: true }, selectedGroupIds: {} },
    commitToHistory: true
  });
  pasteCascade = 0;
  toast('تم لصق النص', 'ok');
  focusCanvas();
  return true;
}

async function pasteImageBlob(blob: Blob): Promise<boolean> {
  if (!api || !pasteGuard()) return false;
  if (!isToolAllowed('image')) {
    toast('أداة الصورة غير مصرح بها لك حالياً', 'err');
    return false;
  }
  const dataURL = await new Promise<string | null>((res) => {
    const r = new FileReader();
    r.onload = () => res(typeof r.result === 'string' ? r.result : null);
    r.onerror = () => res(null);
    r.readAsDataURL(blob);
  });
  if (!dataURL || !api) return false;
  const dims = await new Promise<{ w: number; h: number }>((res) => {
    const img = new Image();
    img.onload = () => res({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 });
    img.onerror = () => res({ w: 320, h: 240 });
    img.src = dataURL;
  });
  if (!api) return false;
  const scale = Math.min(1, 560 / Math.max(1, dims.w), 560 / Math.max(1, dims.h));
  const w = Math.max(20, Math.round(dims.w * scale));
  const h = Math.max(20, Math.round(dims.h * scale));
  const fileId = uid();
  api.addFiles([
    { id: fileId, dataURL, mimeType: blob.type || 'image/png', created: Date.now() }
  ]);
  const p = viewCenter(w, h);
  const elItem = newEl({
    type: 'image',
    fileId,
    status: 'saved',
    scale: [1, 1],
    x: p.x,
    y: p.y,
    width: w,
    height: h,
    strokeColor: 'transparent'
  });
  api.updateScene({
    elements: [...api.getSceneElements(), elItem],
    appState: { selectedElementIds: { [elItem.id]: true }, selectedGroupIds: {} },
    commitToHistory: true
  });
  pasteCascade = 0;
  toast('تم لصق الصورة', 'ok');
  focusCanvas();
  return true;
}

/** Resolve a marker token to a payload (memory first, then localStorage). */
function payloadForToken(token: string): ClipPayload | null {
  if (clip && clip.token === token) return clip;
  const persisted = loadPersistedPayload(token);
  if (persisted) {
    clip = persisted;
    pasteCascade = 0;
  }
  return persisted;
}

async function pasteFromSystemClipboard(): Promise<boolean> {
  // Rich read first (image + text), plain-text read as fallback. Both can
  // throw on permission denial / insecure context / unfocused document.
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) return pasteImageBlob(await item.getType(imgType));
      }
      for (const item of items) {
        if (item.types.includes('text/plain')) {
          const text = await (await item.getType('text/plain')).text();
          if (text.startsWith(MARKER_PREFIX)) {
            const p = payloadForToken(text.slice(MARKER_PREFIX.length).trim());
            if (p) return pasteElements(p);
            // Marker write from a just-made copy may not have landed yet.
            return markerWritePending && clip ? pasteElements(clip) : false;
          }
          if (text.trim()) return pasteText(text);
        }
      }
      return false;
    }
  } catch {
    /* fall through to readText / internal payload */
  }
  try {
    if (navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      if (text.startsWith(MARKER_PREFIX)) {
        const p = payloadForToken(text.slice(MARKER_PREFIX.length).trim());
        if (p) return pasteElements(p);
        return markerWritePending && clip ? pasteElements(clip) : false;
      }
      if (text.trim()) return pasteText(text);
    }
  } catch {
    /* permission denied: caller falls back to the internal payload */
  }
  return false;
}

/**
 * Paste whatever is current: board elements when the system clipboard still
 * holds our marker, otherwise system text/image, otherwise the internal
 * payload (e.g. clipboard read permission denied).
 */
export async function pasteClipboard(): Promise<boolean> {
  if (!pasteGuard()) return false;
  if (preferInternalOnce && clip) {
    preferInternalOnce = false;
    return pasteElements(clip);
  }
  if (await pasteFromSystemClipboard()) return true;
  if (clip) return pasteElements(clip);
  toast('لا يوجد شيء للصق — انسخ عنصراً أو نصاً أولاً', 'err');
  return false;
}

/**
 * Paste-event path (Ctrl+V): clipboardData is available synchronously with
 * no permission prompt, and capturing it here pre-empts Excalidraw's native
 * paste (which would bypass student tool/ownership rules).
 */
function handlePasteEvent(e: ClipboardEvent): void {
  if (e.defaultPrevented) return;
  if (isTyping(e.target) || modalOpen() || $('#nb-cmd-wrap.show') || editingText()) return;
  if (!api) return;
  const dt = e.clipboardData;
  const text = dt?.getData('text/plain') || '';
  const imageItem = dt
    ? [...dt.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'))
    : undefined;

  const consume = (): void => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  if (preferInternalOnce && clip) {
    consume();
    preferInternalOnce = false;
    pasteElements(clip);
    return;
  }
  if (text.startsWith(MARKER_PREFIX)) {
    consume();
    const p = payloadForToken(text.slice(MARKER_PREFIX.length).trim());
    if (p) pasteElements(p);
    else if (markerWritePending && clip) pasteElements(clip);
    else toast('العناصر المنسوخة غير متاحة في هذه السبورة', 'err');
    return;
  }
  if (imageItem) {
    const file = imageItem.getAsFile();
    if (file) {
      consume();
      void pasteImageBlob(file);
      return;
    }
  }
  if (text.trim()) {
    consume();
    pasteText(text);
    return;
  }
  const html = dt?.getData('text/html') || '';
  if (html) {
    const plain = new DOMParser().parseFromString(html, 'text/html').body?.textContent || '';
    if (plain.trim()) {
      consume();
      pasteText(plain);
      return;
    }
  }
  if (clip) {
    consume();
    pasteElements(clip);
  }
  // Nothing of ours: let the event continue (Excalidraw native paste).
}

/**
 * Undo/redo go through Excalidraw's own history (triggerHistory clicks its
 * Undo/Redo button, else dispatches the native shortcut). Double-firing
 * with the pre-existing main-bar Ctrl+Z handler is prevented order-
 * independently: whichever handler runs first preventDefaults (and ours
 * also stopImmediatePropagation), and our keydown handler bails on
 * e.defaultPrevented. The short dedupe window is a second belt for rapid
 * duplicate calls; genuine key repeats are far apart (>30ms).
 */
let lastHistoryAt = 0;
let lastHistoryKind: 'undo' | 'redo' | null = null;

function history(kind: 'undo' | 'redo'): boolean {
  if (!api || canvasReadOnly()) return false;
  const now = performance.now();
  if (kind === lastHistoryKind && now - lastHistoryAt < 8) return true;
  lastHistoryAt = now;
  lastHistoryKind = kind;
  triggerHistory(kind);
  return true;
}

export function undo(): boolean {
  return history('undo');
}

export function redo(): boolean {
  return history('redo');
}

export function initClipboard(signal?: AbortSignal): void {
  if (initialized) return;
  initialized = true;
  signal?.addEventListener('abort', () => { initialized = false; }, { once: true });

  window.addEventListener(
    'keydown',
    (e) => {
      // isTrusted: triggerHistory's synthetic Ctrl+Z must reach Excalidraw,
      // not bounce back into this handler.
      if (!e.isTrusted || e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (isTyping(e.target) || modalOpen() || $('#nb-cmd-wrap.show')) return;
      const code = e.code || '';
      const isUndo = code === 'KeyZ' && !e.shiftKey;
      const isRedo = (code === 'KeyZ' && e.shiftKey) || (code === 'KeyY' && !e.shiftKey);
      const isCopy = code === 'KeyC' && !e.shiftKey;
      const isCut = code === 'KeyX' && !e.shiftKey;
      const isPaste = code === 'KeyV' && !e.shiftKey;
      if (!isUndo && !isRedo && !isCopy && !isCut && !isPaste) return;
      // While editing text, Ctrl+C/X/V/Z are the editor's own.
      if (editingText()) return;
      // A live text selection outside the canvas keeps native copy/cut.
      if ((isCopy || isCut) && window.getSelection?.()?.toString()) {
        const inCanvas = document.querySelector('.excalidraw')?.contains(e.target as Node);
        if (!inCanvas) return;
      }
      if (isPaste) {
        // Let the paste event fire: it carries clipboardData (text/image/
        // marker) with no permission prompt, and handlePasteEvent consumes
        // it in capture phase before Excalidraw sees it. preventDefault on
        // this keydown would suppress that event, so only schedule a
        // fallback (async clipboard read / internal payload) for the case
        // where no paste event arrives at all.
        const before = pasteEventSeq;
        setTimeout(() => {
          if (pasteEventSeq === before) void pasteClipboard();
        }, 60);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (isUndo) undo();
      else if (isRedo) redo();
      else if (isCopy) void copySelection();
      else if (isCut) void cutSelection();
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'paste',
    (e) => {
      pasteEventSeq += 1;
      handlePasteEvent(e);
    },
    { capture: true, signal }
  );
}
