import { $, rnd, uid } from './dom';
import { api, hooks, lastAppState, lastElements } from './state';
import { uiPrefs } from './storage';
import type { NbAppState, NbElement } from '../types/board';

export const RTL_RE = /^[^A-Za-z\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]*[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export const bump = (e: NbElement): NbElement => ({
  ...e,
  version: (e.version || 1) + 1,
  versionNonce: rnd(),
  updated: Date.now()
});

export function newEl(extra?: Partial<NbElement>): NbElement {
  return Object.assign(
    {
      id: uid(),
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      angle: 0,
      strokeColor: '#F4F7FF',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 1,
      strokeStyle: 'solid',
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      seed: rnd(),
      version: 1,
      versionNonce: rnd(),
      isDeleted: false,
      boundElements: null,
      updated: Date.now(),
      link: null,
      locked: false
    },
    extra || {}
  );
}

export function viewCenter(w: number, hh: number): { x: number; y: number } {
  const s = api ? api.getAppState() : lastAppState;
  if (!s) return { x: 0, y: 0 };
  const z = s.zoom.value;
  return { x: s.width / 2 / z - s.scrollX - w / 2, y: s.height / 2 / z - s.scrollY - hh / 2 };
}

export function dropToScene(cx: number, cy: number): { x: number; y: number } {
  const s = api!.getAppState();
  const z = s.zoom.value;
  return { x: (cx - (s.offsetLeft || 0)) / z - s.scrollX, y: (cy - (s.offsetTop || 0)) / z - s.scrollY };
}

export function addElements(els: NbElement[], select = true): void {
  if (!api) return;
  const scene: { elements: NbElement[]; commitToHistory: boolean; appState?: Partial<NbAppState> } = {
    elements: [...api.getSceneElements(), ...els],
    commitToHistory: true
  };
  if (select) scene.appState = { selectedElementIds: Object.fromEntries(els.map((e) => [e.id, true])) };
  api.updateScene(scene);
  api.scrollToContent(els, { fitToViewport: false, animate: true });
}

export function selectedIds(): string[] {
  return api ? Object.keys(api.getAppState().selectedElementIds || {}) : [];
}

export function patchSelected(patch: Partial<NbElement>): boolean {
  if (!api) return false;
  const ids = selectedIds();
  if (!ids.length) return false;
  api.updateScene({
    elements: api.getSceneElements().map((e) =>
      ids.includes(e.id) ? { ...e, ...patch, version: e.version + 1, versionNonce: rnd() } : e
    ),
    commitToHistory: true
  });
  return true;
}

export function focusCanvas(): void {
  const c = document.querySelector<HTMLElement>('.excalidraw.excalidraw-container');
  if (c && c !== document.activeElement && !c.contains(document.activeElement)) {
    try {
      c.focus({ preventScroll: true });
    } catch {
      c.focus();
    }
  }
}

export function selectAllElements(): void {
  if (!api) return;
  const s = api.getAppState();
  if (s.editingLinearElement) return;
  const els = api.getSceneElements().filter((e) => !e.isDeleted && !e.locked && !(e.type === 'text' && e.containerId));
  const ids: Record<string, boolean> = {};
  els.forEach((e) => {
    ids[e.id] = true;
  });
  api.updateScene({ appState: { selectedElementIds: ids, editingGroupId: null } });
}

export function triggerHistory(kind: 'undo' | 'redo'): void {
  const btn = document.querySelector<HTMLButtonElement>(`.excalidraw [aria-label="${kind === 'undo' ? 'Undo' : 'Redo'}"]`);
  if (btn) {
    if (!btn.disabled) btn.click();
    return;
  }
  focusCanvas();
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const tgt = document.querySelector('.excalidraw.excalidraw-container') || document;
  tgt.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'z',
      code: 'KeyZ',
      ctrlKey: !mac,
      metaKey: mac,
      shiftKey: kind === 'redo',
      bubbles: true
    })
  );
}

export function zoomBy(f: number): void {
  if (!api) return;
  const s = api.getAppState();
  const z = s.zoom.value;
  const nz = Math.min(30, Math.max(0.1, z * f));
  const cx = s.width / 2;
  const cy = s.height / 2;
  api.updateScene({
    appState: {
      zoom: { value: nz },
      scrollX: s.scrollX + cx / nz - cx / z,
      scrollY: s.scrollY + cy / nz - cy / z
    }
  });
}

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function elBox(e: NbElement): Box {
  if (e.points && e.points.length) {
    const xs = e.points.map((p) => p[0]);
    const ys = e.points.map((p) => p[1]);
    return {
      x1: e.x + Math.min(...xs),
      y1: e.y + Math.min(...ys),
      x2: e.x + Math.max(...xs),
      y2: e.y + Math.max(...ys)
    };
  }
  return { x1: e.x, y1: e.y, x2: e.x + e.width, y2: e.y + e.height };
}

export function unionBox(boxes: Box[]): Box {
  return boxes.reduce(
    (a, b) => ({
      x1: Math.min(a.x1, b.x1),
      y1: Math.min(a.y1, b.y1),
      x2: Math.max(a.x2, b.x2),
      y2: Math.max(a.y2, b.y2)
    }),
    { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity }
  );
}

export function applyBg(): void {
  document.body.style.background = uiPrefs.bg;
  if (lastAppState) setTimeout(() => hooks.animSync(lastElements, lastAppState!), 0);
  const g = $('#nb-grid');
  if (g) {
    g.style.backgroundImage = uiPrefs.grid
      ? `radial-gradient(circle, ${uiPrefs.dot} 1.3px, transparent 1.8px)`
      : 'none';
  }
}

export function syncGrid(s?: NbAppState | null): void {
  if (!s || !uiPrefs.grid) return;
  const g = $('#nb-grid');
  if (!g) return;
  const z = s.zoom.value;
  let size = uiPrefs.gridSize * z;
  while (size < 12) size *= 2;
  g.style.backgroundSize = size + 'px ' + size + 'px';
  g.style.backgroundPosition = ((s.scrollX * z) % size) + 'px ' + ((s.scrollY * z) % size) + 'px';
}

let rtlT: ReturnType<typeof setTimeout> | null = null;
export function scheduleRtl(): void {
  if (rtlT) clearTimeout(rtlT);
  rtlT = setTimeout(autoRtl, 350);
}

export function autoRtl(): void {
  if (!api || !uiPrefs.autoRtl) return;
  const st = api.getAppState();
  if (st.editingElement || (st as any).newElement || (st as any).draggingElement) return;
  let changed = false;
  const els = api.getSceneElements().map((e) => {
    if (
      e.type === 'text' &&
      !e.containerId &&
      e.textAlign === 'left' &&
      !(e.customData && e.customData.nbRtl) &&
      RTL_RE.test(e.text || '')
    ) {
      changed = true;
      return {
        ...e,
        textAlign: 'right',
        customData: { ...(e.customData || {}), nbRtl: true },
        version: e.version + 1,
        versionNonce: rnd()
      };
    }
    return e;
  });
  if (changed) api.updateScene({ elements: els });
}
