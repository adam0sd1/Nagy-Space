import type { PanelLayout, UiPrefs } from '../types/board';
import { hooks } from './state';

export const store = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem('nb:' + k);
      return v ? (JSON.parse(v) as T) : d;
    } catch {
      return d;
    }
  },
  set(k: string, v: any): void {
    try {
      localStorage.setItem('nb:' + k, JSON.stringify(v));
    } catch {}
  }
};

export const idb = (() => {
  let dbp: Promise<IDBDatabase> | null = null;
  const open = () =>
    dbp ||
    (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('nagy-board', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  return {
    async get<T = any>(k: string): Promise<T | undefined> {
      const db = await open();
      return new Promise((res) => {
        const q = db.transaction('kv').objectStore('kv').get(k);
        q.onsuccess = () => res(q.result as T | undefined);
        q.onerror = () => res(undefined);
      });
    },
    async set(k: string, v: any): Promise<boolean> {
      const db = await open();
      return new Promise((res) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(v, k);
        tx.oncomplete = () => res(true);
        tx.onerror = () => res(false);
      });
    }
  };
})();

export let boardKey = 'local';
export function getBoardKey(): string {
  return boardKey;
}
export function setBoardKey(next: string): void {
  const clean = (next || 'local').trim() || 'local';
  boardKey = clean;
}

export let mdReg: Record<string, string> = {};
export let htmlReg: Record<string, string> = {};

export function setMdReg(next: Record<string, string>): void {
  mdReg = next;
}
export function setHtmlReg(next: Record<string, string>): void {
  htmlReg = next;
}
export function resetRegistries(): void {
  mdReg = {};
  htmlReg = {};
}

let regsSaveT: ReturnType<typeof setTimeout> | null = null;
export function cancelSaveRegs(): void {
  if (regsSaveT) {
    clearTimeout(regsSaveT);
    regsSaveT = null;
  }
}
export function saveRegs(): void {
  cancelSaveRegs();
  const key = 'regs:' + boardKey;
  regsSaveT = setTimeout(() => {
    regsSaveT = null;
    idb.set(key, { md: mdReg, html: htmlReg }).catch(() => {});
  }, 200);
  hooks.onRegsSaved();
}

export interface MediaPrefs {
  audioInputId: string;
  videoInputId: string;
}

export function getMediaPrefs(): MediaPrefs {
  return store.get<MediaPrefs>('media_prefs', { audioInputId: '', videoInputId: '' });
}

export function saveMediaPrefs(next: MediaPrefs): void {
  store.set('media_prefs', next);
}

export interface RecordingPrefs {
  fps: 24 | 30 | 60;
  quality: 'standard' | 'high' | 'ultra';
  resolution: 'native' | '1080p' | '720p';
  includeMic: boolean;
  includeGrid: boolean;
  showCursor: boolean;
  captureSource: 'full' | 'board';
  includeFloatingWindows: boolean;
  includeEmbeds: boolean;
}

export const RECORDING_DEFAULTS: RecordingPrefs = {
  fps: 30,
  quality: 'high',
  resolution: '1080p',
  includeMic: true,
  includeGrid: true,
  showCursor: true,
  captureSource: 'full',
  includeFloatingWindows: true,
  includeEmbeds: true
};

export function getRecordingPrefs(): RecordingPrefs {
  const saved = store.get<Omit<Partial<RecordingPrefs>, 'captureSource'> & { captureSource?: string }>('recording_prefs', {});
  const merged = Object.assign({}, RECORDING_DEFAULTS, saved) as RecordingPrefs;
  if (saved.captureSource === 'screen') {
    merged.captureSource = 'full';
  }
  if (merged.captureSource !== 'full' && merged.captureSource !== 'board') {
    merged.captureSource = 'full';
  }
  return merged;
}

export function saveRecordingPrefs(next: RecordingPrefs): void {
  store.set('recording_prefs', next);
}

export const UI_DEFAULTS: UiPrefs = {
  panels: { main: true, toolbar: true, props: true, layers: false, fonts: false },
  defUI: { toolbar: false, props: false, footer: true },
  colorMode: 'stroke',
  bg: '#050A18',
  dot: '#2a3043',
  grid: true,
  gridSize: 24,
  keyHints: true,
  recent: [],
  fileName: 'لوحة بدون عنوان',
  fontMap: { 1: '', 2: '', 3: '' },
  fontTarget: 'all',
  arabicOnly: false,
  autoRtl: true,
  previewText: 'سبورة نجي — أبجد هوز ١٢٣',
  closedSecs: {},
  propsMigrated: true,
  defaultLayoutV2: true,
  animPaused: false,
  laserColor: '#ff3b3b',
  brushTip: 'classic',
  eraserMode: 'whole',
  eraserSize: 24,
  laserSize: 14,
  laserFadeMs: 900,
  laserMode: 'trail',
  penSmoothing: 0,
  penPressure: false,
  nibAngle: 0,
  edgeHoverOpen: true
};

const clampNum = (v: unknown, min: number, max: number, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt;

export function loadPrefs(): UiPrefs {
  const s = store.get<any>('ui2', {});
  const p: UiPrefs = Object.assign({}, JSON.parse(JSON.stringify(UI_DEFAULTS)), s);
  if (typeof p.edgeHoverOpen !== 'boolean') p.edgeHoverOpen = true;
  if (typeof p.laserColor !== 'string' || !p.laserColor.trim()) p.laserColor = UI_DEFAULTS.laserColor;
  if (typeof p.brushTip !== 'string' || !p.brushTip.trim()) p.brushTip = UI_DEFAULTS.brushTip;
  if (p.eraserMode !== 'whole' && p.eraserMode !== 'partial') p.eraserMode = UI_DEFAULTS.eraserMode;
  p.eraserSize = clampNum(p.eraserSize, 4, 200, UI_DEFAULTS.eraserSize);
  p.laserSize = clampNum(p.laserSize, 2, 80, UI_DEFAULTS.laserSize);
  p.laserFadeMs = clampNum(p.laserFadeMs, 100, 5000, UI_DEFAULTS.laserFadeMs);
  if (p.laserMode !== 'trail' && p.laserMode !== 'dot' && p.laserMode !== 'spotlight')
    p.laserMode = UI_DEFAULTS.laserMode;
  p.penSmoothing = clampNum(p.penSmoothing, 0, 100, UI_DEFAULTS.penSmoothing);
  if (typeof p.penPressure !== 'boolean') p.penPressure = UI_DEFAULTS.penPressure;
  p.nibAngle = clampNum(p.nibAngle, -180, 180, UI_DEFAULTS.nibAngle);
  p.panels = Object.assign({}, UI_DEFAULTS.panels, s.panels || {});
  if (s.panels && 'colors' in s.panels && !('props' in s.panels)) p.panels.props = s.panels.colors;
  delete p.panels.colors;
  p.defUI = Object.assign({}, UI_DEFAULTS.defUI, s.defUI || {});
  if (!s.propsMigrated) {
    p.defUI.props = false;
    p.propsMigrated = true;
  }
  if (!s.defaultLayoutV2) {
    p.panels = Object.assign({}, UI_DEFAULTS.panels);
    p.defaultLayoutV2 = true;
    p.__resetLayout = true;
  }
  p.fontMap = Object.assign({ 1: '', 2: '', 3: '' }, s.fontMap || {});
  if (s.font && !s.fontMap) p.fontMap = { 1: s.font, 2: s.font, 3: s.font };
  delete (p as any).font;
  p.closedSecs = Object.assign({}, s.closedSecs || {});
  return p;
}

export let uiPrefs: UiPrefs = loadPrefs();
export function setUiPrefs(next: UiPrefs): void {
  uiPrefs = next;
}

const resetDefaultLayoutOnce = !!uiPrefs.__resetLayout;
delete uiPrefs.__resetLayout;

export const saveUi = (): void => {
  store.set('ui2', uiPrefs);
  hooks.onPrefsChanged();
};

export let layout: Record<string, PanelLayout> = resetDefaultLayoutOnce
  ? {}
  : store.get<Record<string, PanelLayout>>('layout2', {});
export function setLayout(next: Record<string, PanelLayout>): void {
  layout = next;
}
export const saveLayout = (): void => store.set('layout2', layout);

if (resetDefaultLayoutOnce) {
  saveUi();
  saveLayout();
}

const GEMINI_KEY_STORAGE = 'nb:gemini_api_key';

export function getPersonalGeminiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function setPersonalGeminiKey(key: string): void {
  try {
    const clean = (key || '').trim();
    if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    else localStorage.removeItem(GEMINI_KEY_STORAGE);
  } catch {}
}

export type WorkspaceAnchorCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface WorkspaceWindowRecord extends PanelLayout {
  open?: boolean;
  anchorEdge?: WorkspaceAnchorCorner;
  offsetX?: number;
  offsetY?: number;
  alwaysOnTop?: boolean;
  tabGroupId?: string | null;
}

export interface WorkspaceTabGroup {
  id: string;
  tabs: string[];
  activeTab: string;
}

export type WorkspacePresetId = 'focus' | 'design' | 'classroom';

export const CURRENT_LAYOUT_REVISION = 2;

export interface WorkspaceV3Data {
  version: 3;
  layoutRevision?: number;
  migratedAt?: number;
  preset?: WorkspacePresetId | null;
  edgeHoverOpen: boolean;
  stackOrder: string[];
  tabGroups: Record<string, WorkspaceTabGroup>;
  windows: Record<string, WorkspaceWindowRecord>;
}

const WORKSPACE_V3_KEY = 'workspace:v3';

const DEFAULT_STACK_ORDER = [
  'main',
  'toolbar',
  'props',
  'layers',
  'fonts',
  'library',
  'classroom',
  'media',
  'screen-viewer',
  'chat',
  'camera',
  'screen'
];

export function loadWorkspaceV3(): WorkspaceV3Data {
  const existing = store.get<WorkspaceV3Data | null>(WORKSPACE_V3_KEY, null);
  if (existing && existing.version === 3 && existing.windows && typeof existing.windows === 'object') {
    if ((existing.layoutRevision ?? 0) < CURRENT_LAYOUT_REVISION) {
      uiPrefs.panels = { main: true, toolbar: true, props: true, layers: false, fonts: false };
      store.set('ui2', uiPrefs);
      const upgraded: WorkspaceV3Data = {
        version: 3,
        layoutRevision: CURRENT_LAYOUT_REVISION,
        migratedAt: Date.now(),
        preset: null,
        edgeHoverOpen: typeof existing.edgeHoverOpen === 'boolean' ? existing.edgeHoverOpen : uiPrefs.edgeHoverOpen ?? true,
        stackOrder: [...DEFAULT_STACK_ORDER],
        tabGroups: {},
        windows: {}
      };
      store.set(WORKSPACE_V3_KEY, upgraded);
      return upgraded;
    }
    const orderSet = new Set(Array.isArray(existing.stackOrder) ? existing.stackOrder : []);
    for (const id of DEFAULT_STACK_ORDER) orderSet.add(id);
    return {
      version: 3,
      layoutRevision: existing.layoutRevision ?? CURRENT_LAYOUT_REVISION,
      migratedAt: existing.migratedAt,
      preset: existing.preset ?? null,
      edgeHoverOpen: typeof existing.edgeHoverOpen === 'boolean' ? existing.edgeHoverOpen : true,
      stackOrder: Array.from(orderSet),
      tabGroups: existing.tabGroups && typeof existing.tabGroups === 'object' ? existing.tabGroups : {},
      windows: existing.windows
    };
  }

  // Fresh or legacy migration: start with current default screenshot layout
  uiPrefs.panels = { main: true, toolbar: true, props: true, layers: false, fonts: false };
  store.set('ui2', uiPrefs);

  const migrated: WorkspaceV3Data = {
    version: 3,
    layoutRevision: CURRENT_LAYOUT_REVISION,
    migratedAt: Date.now(),
    preset: null,
    edgeHoverOpen: typeof uiPrefs.edgeHoverOpen === 'boolean' ? uiPrefs.edgeHoverOpen : true,
    stackOrder: [...DEFAULT_STACK_ORDER],
    tabGroups: {},
    windows: {}
  };
  store.set(WORKSPACE_V3_KEY, migrated);
  return migrated;
}

export function saveWorkspaceV3(data: WorkspaceV3Data): void {
  store.set(WORKSPACE_V3_KEY, data);
}

export function clearWorkspaceV3(): void {
  try {
    localStorage.removeItem('nb:' + WORKSPACE_V3_KEY);
  } catch {}
}


