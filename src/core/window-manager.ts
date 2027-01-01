import { useCallback, useSyncExternalStore } from 'react';
import {
  clearWorkspaceV3,
  CURRENT_LAYOUT_REVISION,
  loadWorkspaceV3,
  saveUi,
  saveWorkspaceV3,
  uiPrefs,
  type WorkspaceAnchorCorner,
  type WorkspacePresetId,
  type WorkspaceTabGroup,
  type WorkspaceV3Data,
  type WorkspaceWindowRecord
} from './storage';
import type { DockSide } from '../types/board';

export type CorePanelId = 'main' | 'toolbar' | 'props' | 'layers' | 'fonts';
export type LibraryPanelId = 'library';
export type ReactPanelId =
  | 'classroom'
  | 'media'
  | 'screen-viewer'
  | 'chat'
  | 'camera'
  | 'screen';

export type KnownPanelId = CorePanelId | LibraryPanelId | ReactPanelId;
export type PanelId = KnownPanelId | (string & {});

export type PanelKind = 'dom' | 'library' | 'react';

export interface PanelMeta {
  id: string;
  title: string;
  icon: string;
  desc: string;
  kind: PanelKind;
  noClose?: boolean;
  orient?: boolean;
  alwaysOnTopDefault?: boolean;
  fixedEdgeSide?: DockSide | null;
  defaultEdgeSide: DockSide;
  minW: number;
  minH: number;
  defaultOpen: boolean;
  order: number;
  mobileSheetEligible?: boolean;
}

export interface WindowState extends WorkspaceWindowRecord {
  id: string;
  title: string;
  icon: string;
  desc: string;
  kind: PanelKind;
  open: boolean;
  noClose: boolean;
  orient: boolean;
  pinned: boolean;
  collapsed: boolean;
  edgeDocked: boolean;
  edgeExpanded: boolean;
  edgeSide: DockSide;
  edgeAnchor?: number;
  edgeNoAutoClose: boolean;
  alwaysOnTop: boolean;
  minW: number;
  minH: number;
  order: number;
  badge: number;
  available: boolean;
  tabGroupId: string | null;
  tabGroupTabs: string[];
  hiddenByTabGroup: boolean;
  zIndex: number;
}

export interface WindowHostActions {
  isOpen?: () => boolean;
  isAvailable?: () => boolean;
  setOpen?: (next: boolean) => void;
  toggle?: () => void;
  getBadge?: () => number;
  getElement?: () => HTMLElement | null;
  rebuild?: (listOnly?: boolean) => void;
}

export interface WindowManagerSnapshot {
  version: number;
  preset: WorkspacePresetId | null;
  edgeHoverOpen: boolean;
  isCanvasDrawing: boolean;
  studentReadOnlyLocked: boolean;
  activeMobileSheetId: string | null;
  commandPaletteOpen: boolean;
  stackOrder: string[];
  tabGroups: Record<string, WorkspaceTabGroup>;
  windows: Record<string, WindowState>;
}

export const ALL_KNOWN_PANEL_IDS: KnownPanelId[] = [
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

export const PANEL_METAS: Record<KnownPanelId, PanelMeta> = {
  main: {
    id: 'main',
    title: 'Nagy Space',
    icon: 'logo',
    desc: 'الشريط الرئيسي',
    kind: 'dom',
    noClose: true,
    fixedEdgeSide: 'top',
    defaultEdgeSide: 'top',
    minW: 260,
    minH: 44,
    defaultOpen: true,
    order: 5,
    mobileSheetEligible: false
  },
  toolbar: {
    id: 'toolbar',
    title: 'الأدوات',
    icon: 'shapes',
    desc: 'أدوات الرسم والكتابة',
    kind: 'dom',
    orient: true,
    fixedEdgeSide: 'left',
    defaultEdgeSide: 'left',
    minW: 52,
    minH: 70,
    defaultOpen: true,
    order: 10,
    mobileSheetEligible: false
  },
  props: {
    id: 'props',
    title: 'الخصائص',
    icon: 'sliders',
    desc: 'الألوان، الحد، الحواف، الأسهم، النص، الترتيب والمحاذاة',
    kind: 'dom',
    fixedEdgeSide: 'right',
    defaultEdgeSide: 'right',
    minW: 96,
    minH: 140,
    defaultOpen: true,
    order: 15,
    mobileSheetEligible: true
  },
  layers: {
    id: 'layers',
    title: 'الطبقات',
    icon: 'layers',
    desc: 'قائمة عناصر السبورة',
    kind: 'dom',
    fixedEdgeSide: null,
    defaultEdgeSide: 'left',
    minW: 210,
    minH: 140,
    defaultOpen: false,
    order: 20,
    mobileSheetEligible: true
  },
  fonts: {
    id: 'fonts',
    title: 'الخطوط العربية',
    icon: 'type',
    desc: 'خطوط Google العربية للنص',
    kind: 'dom',
    fixedEdgeSide: null,
    defaultEdgeSide: 'right',
    minW: 210,
    minH: 110,
    defaultOpen: false,
    order: 25,
    mobileSheetEligible: true
  },
  library: {
    id: 'library',
    title: 'المكتبة',
    icon: 'library',
    desc: 'عناصر محفوظة وصور ونصوص وتضمين',
    kind: 'library',
    fixedEdgeSide: null,
    defaultEdgeSide: 'right',
    minW: 240,
    minH: 200,
    defaultOpen: false,
    order: 30,
    mobileSheetEligible: true
  },
  classroom: {
    id: 'classroom',
    title: 'إدارة الحصة التفاعلية',
    icon: 'shield',
    desc: 'التحكم بالحضور والأذونات والأنشطة التفاعلية',
    kind: 'react',
    fixedEdgeSide: null,
    defaultEdgeSide: 'left',
    minW: 270,
    minH: 250,
    defaultOpen: false,
    order: 35,
    mobileSheetEligible: true
  },
  media: {
    id: 'media',
    title: 'الوسائط والبث',
    icon: 'radio',
    desc: 'الميكروفون والكاميرا ومشاركة الشاشة والأجهزة',
    kind: 'react',
    fixedEdgeSide: null,
    defaultEdgeSide: 'right',
    minW: 265,
    minH: 240,
    defaultOpen: false,
    order: 40,
    mobileSheetEligible: true
  },
  'screen-viewer': {
    id: 'screen-viewer',
    title: 'الشاشات المشاركة',
    icon: 'screenShare',
    desc: 'نافذة عرض الشاشات المشاركة للحضور',
    kind: 'react',
    fixedEdgeSide: null,
    defaultEdgeSide: 'right',
    minW: 280,
    minH: 210,
    defaultOpen: false,
    order: 45,
    mobileSheetEligible: true
  },
  chat: {
    id: 'chat',
    title: 'شات المجموعة والمعلم',
    icon: 'messageSquare',
    desc: 'الدردشة النصية داخل الحصة',
    kind: 'react',
    fixedEdgeSide: null,
    defaultEdgeSide: 'right',
    minW: 270,
    minH: 290,
    defaultOpen: false,
    order: 50,
    mobileSheetEligible: true
  },
  camera: {
    id: 'camera',
    title: 'الكاميرا',
    icon: 'video',
    desc: 'معاينة البث المرئي للكاميرا',
    kind: 'react',
    alwaysOnTopDefault: true,
    fixedEdgeSide: null,
    defaultEdgeSide: 'right',
    minW: 220,
    minH: 175,
    defaultOpen: false,
    order: 55,
    mobileSheetEligible: true
  },
  screen: {
    id: 'screen',
    title: 'مشاركة الشاشة',
    icon: 'screenShare',
    desc: 'معاينة بث مشاركة الشاشة المحلي',
    kind: 'react',
    alwaysOnTopDefault: true,
    fixedEdgeSide: null,
    defaultEdgeSide: 'left',
    minW: 280,
    minH: 220,
    defaultOpen: false,
    order: 60,
    mobileSheetEligible: true
  }
};

const BASE_Z = 50;
const ALWAYS_ON_TOP_OFFSET = 25;

const getVw = (): number => (typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280);
const getVh = (): number => (typeof window !== 'undefined' ? window.innerHeight || 800 : 800);

export function computeDefaultLayout(id: string, vw = getVw(), vh = getVh()): WorkspaceWindowRecord {
  const mobile = vw <= 768;
  switch (id) {
    case 'main': {
      // top bar fills the full width; side panel docks below it
      const w = mobile ? Math.max(260, vw - 8) : vw;
      return {
        x: mobile ? 4 : 0,
        y: mobile ? 4 : 0,
        w,
        h: null,
        dock: mobile ? 'top' : ['left', 'top'],
        autoW: true,
        edgeSide: 'top',
        open: true
      };
    }
    case 'toolbar':
      return {
        x: 0,
        y: 52,
        w: 64,
        h: mobile ? Math.min(420, Math.max(180, vh - 128)) : Math.max(220, vh - 52),
        dock: 'left',
        autoH: true,
        edgeSide: 'left',
        open: true
      };
    case 'props': {
      const w = mobile ? Math.min(268, vw - 16) : 156;
      return {
        x: Math.max(0, vw - w),
        y: mobile ? 52 : 0,
        w,
        h: mobile ? Math.min(460, vh - 120) : vh,
        dock: 'right',
        autoH: !mobile,
        edgeDocked: mobile,
        edgeSide: 'right',
        open: true
      };
    }
    case 'layers':
      return {
        x: mobile ? 10 : 70,
        y: mobile ? 54 : 64,
        w: mobile ? Math.min(276, vw - 20) : 276,
        h: mobile ? Math.min(400, vh - 120) : Math.max(300, vh - 150),
        edgeDocked: mobile,
        edgeSide: 'left',
        open: false
      };
    case 'fonts':
      return {
        x: mobile ? 10 : 70,
        y: mobile ? 58 : Math.max(240, vh - 340),
        w: mobile ? Math.min(250, vw - 20) : 250,
        h: null,
        edgeDocked: mobile,
        edgeSide: 'right',
        open: false
      };
    case 'library':
      return {
        x: Math.max(12, Math.round((vw - Math.min(640, vw - 24)) / 2)),
        y: Math.max(54, Math.round((vh - Math.min(520, vh - 80)) / 2)),
        w: Math.min(640, vw - 24),
        h: Math.min(520, vh - 80),
        edgeSide: 'right',
        open: false
      };
    case 'classroom':
      // default: docked right panel ~370px below the top bar
      return {
        x: Math.max(0, vw - 370),
        y: 52,
        w: Math.min(370, vw - 16),
        h: Math.max(260, vh - 52),
        dock: 'right',
        edgeSide: 'right',
        open: true
      };
    case 'media':
      return {
        x: Math.max(16, vw - 405),
        y: 74,
        w: Math.min(375, vw - 24),
        h: Math.min(430, vh - 96),
        edgeSide: 'right',
        open: false
      };
    case 'screen-viewer':
      return {
        x: 80,
        y: 74,
        w: Math.min(520, vw - 32),
        h: Math.min(360, vh - 96),
        edgeSide: 'right',
        open: false
      };
    case 'chat':
      return {
        x: Math.max(16, vw - 390),
        y: 72,
        w: Math.min(350, vw - 24),
        h: Math.min(460, vh - 96),
        edgeSide: 'right',
        open: false
      };
    case 'camera':
      return {
        x: Math.max(16, vw - 340),
        y: Math.max(64, vh - 290),
        w: 310,
        h: 245,
        edgeSide: 'right',
        alwaysOnTop: true,
        open: false
      };
    case 'screen':
      return {
        x: 76,
        y: 72,
        w: Math.min(500, vw - 32),
        h: Math.min(350, vh - 96),
        edgeSide: 'left',
        alwaysOnTop: true,
        open: false
      };
    default:
      return { x: 40, y: 68, w: 300, h: 320, edgeSide: 'right', open: false };
  }
}

export function computeRelativeAnchor(
  rect: { x: number; y: number; w: number; h: number },
  vw = getVw(),
  vh = getVh()
): { anchorEdge: WorkspaceAnchorCorner; offsetX: number; offsetY: number } {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const rightSide = cx > vw / 2;
  const bottomSide = cy > vh / 2;
  const anchorEdge: WorkspaceAnchorCorner = bottomSide
    ? rightSide
      ? 'bottom-right'
      : 'bottom-left'
    : rightSide
      ? 'top-right'
      : 'top-left';
  const offsetX = rightSide ? Math.max(0, Math.round(vw - (rect.x + rect.w))) : Math.max(0, Math.round(rect.x));
  const offsetY = bottomSide ? Math.max(0, Math.round(vh - (rect.y + rect.h))) : Math.max(0, Math.round(rect.y));
  return { anchorEdge, offsetX, offsetY };
}

export function resolveRectWithAnchorAndClamp(
  win: Pick<WindowState, 'x' | 'y' | 'w' | 'h' | 'minW' | 'minH' | 'anchorEdge' | 'offsetX' | 'offsetY' | 'dock' | 'autoW' | 'autoH' | 'collapsed'>,
  vw = getVw(),
  vh = getVh(),
  useRelativeAnchor = true
): { x: number; y: number; w: number; h: number | null } {
  const minW = Math.min(win.minW || 180, Math.max(84, vw - 8));
  const w = Math.max(minW, Math.min(win.w ?? minW, vw - 8));
  const estH = win.collapsed ? 40 : win.h ?? Math.min(360, vh - 16);
  const minH = win.collapsed ? 34 : Math.min(win.minH || 100, Math.max(80, vh - 8));
  const h = win.h === null ? null : Math.max(minH, Math.min(win.h, vh - 8));
  const effectiveH = win.collapsed ? 40 : h ?? estH;

  let x = win.x;
  let y = win.y;

  if (useRelativeAnchor && win.anchorEdge && typeof win.offsetX === 'number' && typeof win.offsetY === 'number' && !win.dock) {
    if (win.anchorEdge === 'top-right' || win.anchorEdge === 'bottom-right') {
      x = vw - w - win.offsetX;
    } else {
      x = win.offsetX;
    }
    if (win.anchorEdge === 'bottom-left' || win.anchorEdge === 'bottom-right') {
      y = vh - effectiveH - win.offsetY;
    } else {
      y = win.offsetY;
    }
  }

  x = Math.max(4, Math.min(Math.max(4, vw - w - 4), Math.round(x)));
  y = Math.max(4, Math.min(Math.max(4, vh - Math.min(effectiveH, vh - 16) - 4), Math.round(y)));

  return { x, y, w: Math.round(w), h: h === null ? null : Math.round(h) };
}

class WindowManagerStore {
  private data: WorkspaceV3Data;
  private metas = new Map<string, PanelMeta>();
  private hosts = new Map<string, WindowHostActions>();
  private listeners = new Set<() => void>();
  private version = 1;
  private snapshot: WindowManagerSnapshot | null = null;

  private isCanvasDrawing = false;
  private studentReadOnlyLocked = false;
  private activeMobileSheetId: string | null = null;
  private commandPaletteOpen = false;
  private edgeExpandedSet = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private presetCallbacks = new Set<(preset: WorkspacePresetId) => void>();

  constructor() {
    for (const id of ALL_KNOWN_PANEL_IDS) {
      this.metas.set(id, PANEL_METAS[id]);
    }
    this.data = loadWorkspaceV3();
    this.ensureAllWindowsInitialized();
  }

  private ensureAllWindowsInitialized(): void {
    const vw = getVw();
    const vh = getVh();
    const orderSet = new Set(this.data.stackOrder);
    for (const id of this.metas.keys()) {
      orderSet.add(id);
      if (!this.data.windows[id]) {
        this.data.windows[id] = computeDefaultLayout(id, vw, vh);
      }
      const meta = this.metas.get(id)!;
      const rec = this.data.windows[id];
      if (meta.fixedEdgeSide && rec.edgeSide !== meta.fixedEdgeSide) {
        rec.edgeSide = meta.fixedEdgeSide;
      }
      if (typeof rec.alwaysOnTop !== 'boolean') {
        rec.alwaysOnTop = Boolean(meta.alwaysOnTopDefault);
      }
    }
    this.data.stackOrder = Array.from(orderSet);
    this.data.layoutRevision = CURRENT_LAYOUT_REVISION;
  }

  private schedulePersist(immediate = false): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (immediate) {
      saveWorkspaceV3(this.data);
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      saveWorkspaceV3(this.data);
    }, 120);
  }

  private emit(persist = false, immediatePersist = false): void {
    if (persist) {
      this.schedulePersist(immediatePersist);
    }
    this.version += 1;
    this.snapshot = null;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }

  private computeZIndexMap(): Record<string, number> {
    const normals: string[] = [];
    const tops: string[] = [];
    for (const id of this.data.stackOrder) {
      const rec = this.data.windows[id];
      if (rec?.alwaysOnTop) tops.push(id);
      else normals.push(id);
    }
    const map: Record<string, number> = {};
    normals.forEach((id, i) => {
      map[id] = BASE_Z + i;
    });
    tops.forEach((id, i) => {
      map[id] = BASE_Z + ALWAYS_ON_TOP_OFFSET + i;
    });
    return map;
  }

  private buildWindowState(id: string, zMap: Record<string, number>): WindowState {
    const meta = this.metas.get(id) || {
      id,
      title: id,
      icon: 'layout',
      desc: '',
      kind: 'react' as PanelKind,
      fixedEdgeSide: null,
      defaultEdgeSide: 'right' as DockSide,
      minW: 240,
      minH: 180,
      defaultOpen: false,
      order: 100
    };
    const rec = this.data.windows[id] || computeDefaultLayout(id);
    const host = this.hosts.get(id);
    const isDom = meta.kind === 'dom';
    const openFromUiPrefs = isDom
      ? meta.noClose
        ? true
        : uiPrefs.panels[id] !== false
      : typeof rec.open === 'boolean'
        ? rec.open
        : meta.defaultOpen;
    const open = host?.isOpen ? host.isOpen() : openFromUiPrefs;
    const available = host?.isAvailable ? host.isAvailable() : meta.kind !== 'react' || this.hosts.has(id);
    const badge = host?.getBadge ? host.getBadge() : 0;

    const tabGroupId = rec.tabGroupId ?? null;
    const tabGrp = tabGroupId ? this.data.tabGroups[tabGroupId] : undefined;
    const tabGroupTabs = tabGrp ? [...tabGrp.tabs] : [];
    const hiddenByTabGroup = Boolean(tabGrp && tabGrp.tabs.length > 1 && tabGrp.activeTab !== id);

    return {
      ...rec,
      id,
      title: meta.title,
      icon: meta.icon,
      desc: meta.desc,
      kind: meta.kind,
      open: Boolean(open),
      noClose: Boolean(meta.noClose),
      orient: Boolean(meta.orient),
      pinned: Boolean(rec.pinned),
      collapsed: Boolean(rec.collapsed),
      edgeDocked: Boolean(rec.edgeDocked),
      edgeExpanded: Boolean(rec.edgeDocked && this.edgeExpandedSet.has(id)),
      edgeSide: meta.fixedEdgeSide || rec.edgeSide || meta.defaultEdgeSide,
      edgeAnchor: rec.edgeAnchor,
      edgeNoAutoClose: Boolean(rec.edgeNoAutoClose),
      alwaysOnTop: typeof rec.alwaysOnTop === 'boolean' ? rec.alwaysOnTop : Boolean(meta.alwaysOnTopDefault),
      minW: meta.minW,
      minH: meta.minH,
      order: meta.order,
      badge: Math.max(0, badge || 0),
      available,
      tabGroupId,
      tabGroupTabs,
      hiddenByTabGroup,
      zIndex: zMap[id] ?? BASE_Z
    };
  }

  getSnapshot = (): WindowManagerSnapshot => {
    if (this.snapshot) return this.snapshot;
    const zMap = this.computeZIndexMap();
    const windows: Record<string, WindowState> = {};
    for (const id of this.metas.keys()) {
      windows[id] = this.buildWindowState(id, zMap);
    }
    this.snapshot = {
      version: this.version,
      preset: this.data.preset ?? null,
      edgeHoverOpen: this.data.edgeHoverOpen,
      isCanvasDrawing: this.isCanvasDrawing,
      studentReadOnlyLocked: this.studentReadOnlyLocked,
      activeMobileSheetId: this.activeMobileSheetId,
      commandPaletteOpen: this.commandPaletteOpen,
      stackOrder: [...this.data.stackOrder],
      tabGroups: { ...this.data.tabGroups },
      windows
    };
    return this.snapshot;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  onPresetApplied(cb: (preset: WorkspacePresetId) => void): () => void {
    this.presetCallbacks.add(cb);
    return () => this.presetCallbacks.delete(cb);
  }

  registerPanelMeta(meta: PanelMeta): void {
    this.metas.set(meta.id, meta);
    if (!this.data.windows[meta.id]) {
      this.data.windows[meta.id] = computeDefaultLayout(meta.id);
    }
    if (!this.data.stackOrder.includes(meta.id)) {
      this.data.stackOrder.push(meta.id);
    }
    this.emit(false);
  }

  registerHostActions(id: string, actions: WindowHostActions): () => void {
    const prev = this.hosts.get(id) || {};
    this.hosts.set(id, { ...prev, ...actions });
    this.emit(false);
    return () => {
      const cur = this.hosts.get(id);
      if (!cur) return;
      const next: WindowHostActions = { ...cur };
      if (actions.isOpen && cur.isOpen === actions.isOpen) delete next.isOpen;
      if (actions.isAvailable && cur.isAvailable === actions.isAvailable) delete next.isAvailable;
      if (actions.setOpen && cur.setOpen === actions.setOpen) delete next.setOpen;
      if (actions.toggle && cur.toggle === actions.toggle) delete next.toggle;
      if (actions.getBadge && cur.getBadge === actions.getBadge) delete next.getBadge;
      if (actions.getElement && cur.getElement === actions.getElement) delete next.getElement;
      if (actions.rebuild && cur.rebuild === actions.rebuild) delete next.rebuild;
      if (Object.keys(next).length === 0) this.hosts.delete(id);
      else this.hosts.set(id, next);
      this.emit(false);
    };
  }

  updatePanelMeta(id: string, patch: Partial<PanelMeta>): void {
    const cur = this.metas.get(id);
    if (!cur) return;
    this.metas.set(id, { ...cur, ...patch });
    this.emit(false);
  }

  getWindow(id: string): WindowState {
    const snap = this.getSnapshot();
    return snap.windows[id] || this.buildWindowState(id, this.computeZIndexMap());
  }

  getZIndex(id: string): number {
    return this.getWindow(id).zIndex;
  }

  getHostElement(id: string): HTMLElement | null {
    const hostEl = this.hosts.get(id)?.getElement?.();
    if (hostEl) return hostEl;
    if (id === 'library') return document.getElementById('nb-lib-win');
    return (
      document.getElementById('panel-' + id) ||
      document.querySelector<HTMLElement>(`.nb-panel[data-win-id="${id}"]`)
    );
  }

  focusWindow(id: string): number {
    if (!this.data.windows[id]) {
      this.data.windows[id] = computeDefaultLayout(id);
    }
    const idx = this.data.stackOrder.indexOf(id);
    if (idx !== -1 && idx === this.data.stackOrder.length - 1) {
      return this.getZIndex(id);
    }
    this.data.stackOrder = this.data.stackOrder.filter((x) => x !== id);
    this.data.stackOrder.push(id);
    this.emit(true);
    return this.getZIndex(id);
  }

  updateWindowLayout(
    id: string,
    patch: Partial<WorkspaceWindowRecord>,
    opts: { immediatePersist?: boolean; updateAnchor?: boolean; clearPreset?: boolean } = {}
  ): void {
    const cur = this.data.windows[id] || computeDefaultLayout(id);
    const meta = this.metas.get(id);
    const next: WorkspaceWindowRecord = { ...cur, ...patch };
    if (meta?.fixedEdgeSide) {
      next.edgeSide = meta.fixedEdgeSide;
    }
    if (opts.updateAnchor !== false && (typeof patch.x === 'number' || typeof patch.y === 'number' || typeof patch.w === 'number' || typeof patch.h === 'number')) {
      const anchor = computeRelativeAnchor({
        x: next.x,
        y: next.y,
        w: next.w ?? meta?.minW ?? 240,
        h: next.h ?? meta?.minH ?? 240
      });
      next.anchorEdge = anchor.anchorEdge;
      next.offsetX = anchor.offsetX;
      next.offsetY = anchor.offsetY;
    }
    this.data.windows[id] = next;
    if (opts.clearPreset) {
      this.data.preset = null;
    }
    this.emit(true, opts.immediatePersist);
  }

  setWindowOpen(id: string, open: boolean): void {
    const meta = this.metas.get(id);
    if (meta?.noClose && !open) return;
    if (this.studentReadOnlyLocked && (id === 'toolbar' || id === 'props')) return;
    const host = this.hosts.get(id);
    if (host?.setOpen) {
      host.setOpen(open);
    }
    if (meta?.kind === 'dom' && !meta.noClose) {
      uiPrefs.panels[id] = open;
      saveUi();
    }
    if (!this.data.windows[id]) {
      this.data.windows[id] = computeDefaultLayout(id);
    }
    this.data.windows[id].open = open;
    if (!open) {
      this.edgeExpandedSet.delete(id);
      if (this.activeMobileSheetId === id) {
        this.activeMobileSheetId = null;
      }
    } else {
      this.focusWindow(id);
    }
    this.emit(true);
  }

  notifyHostOpenChanged(id: string, open: boolean): void {
    const rec = this.data.windows[id];
    const prevOpen = rec?.open;
    if (rec) {
      rec.open = Boolean(open);
    }
    if (!open) {
      this.edgeExpandedSet.delete(id);
      if (this.activeMobileSheetId === id) {
        this.activeMobileSheetId = null;
      }
    }
    if (prevOpen !== Boolean(open)) {
      this.emit(false);
    }
  }

  toggleWindow(id: string): void {
    const host = this.hosts.get(id);
    if (host?.toggle) {
      host.toggle();
      this.emit(false);
      return;
    }
    const cur = this.getWindow(id);
    this.setWindowOpen(id, !cur.open);
  }

  setEdgeExpanded(id: string, expanded: boolean): void {
    if (expanded) {
      this.edgeExpandedSet.add(id);
      this.focusWindow(id);
    } else {
      this.edgeExpandedSet.delete(id);
    }
    this.emit(false);
  }

  toggleEdgeDock(id: string): boolean {
    const cur = this.getWindow(id);
    const meta = this.metas.get(id);
    if (cur.edgeDocked) {
      this.unedgePanel(id);
      return false;
    }
    const vw = getVw();
    const vh = getVh();
    const hostEl = this.getHostElement(id);
    const r = hostEl && getComputedStyle(hostEl).display !== 'none'
      ? hostEl.getBoundingClientRect()
      : { left: cur.x, top: cur.y, width: cur.w ?? cur.minW, height: cur.h ?? cur.minH };

    let side: DockSide = meta?.fixedEdgeSide || cur.edgeSide || meta?.defaultEdgeSide || 'right';
    if (!meta?.fixedEdgeSide) {
      const dists: { side: DockSide; dist: number }[] = [
        { side: 'left', dist: Math.max(0, r.left) },
        { side: 'right', dist: Math.max(0, vw - (r.left + r.width)) },
        { side: 'top', dist: Math.max(0, r.top) },
        { side: 'bottom', dist: Math.max(0, vh - (r.top + r.height)) }
      ];
      dists.sort((a, b) => a.dist - b.dist);
      side = dists[0].side;
    }

    const edgeAnchor =
      side === 'left' || side === 'right'
        ? Math.max(48, Math.min(vh - 48, Math.round(r.top + r.height / 2)))
        : Math.max(64, Math.min(vw - 64, Math.round(r.left + r.width / 2)));

    if (cur.tabGroupId) {
      this.detachFromTabGroup(id, false);
    }
    this.edgeExpandedSet.delete(id);
    this.updateWindowLayout(
      id,
      {
        edgeDocked: true,
        edgeSide: side,
        edgeAnchor,
        open: true
      },
      { immediatePersist: true, updateAnchor: false }
    );
    return true;
  }

  unedgePanel(id: string): void {
    this.edgeExpandedSet.delete(id);
    this.updateWindowLayout(
      id,
      {
        edgeDocked: false,
        edgeNoAutoClose: false
      },
      { immediatePersist: true, updateAnchor: false }
    );
    this.focusWindow(id);
  }

  clearAllEdgeExpanded(exceptId?: string): void {
    let changed = false;
    for (const id of Array.from(this.edgeExpandedSet)) {
      if (exceptId && id === exceptId) continue;
      const w = this.data.windows[id];
      if (!w?.edgeNoAutoClose) {
        this.edgeExpandedSet.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit(false);
  }

  setEdgeHoverOpen(enabled: boolean): void {
    const next = Boolean(enabled);
    this.data.edgeHoverOpen = next;
    uiPrefs.edgeHoverOpen = next;
    saveUi();
    this.emit(true, true);
  }

  setAlwaysOnTop(id: string, alwaysOnTop: boolean): void {
    const cur = this.data.windows[id] || computeDefaultLayout(id);
    cur.alwaysOnTop = alwaysOnTop;
    this.data.windows[id] = cur;
    this.emit(true, true);
  }

  clampAllToViewport(vw = getVw(), vh = getVh()): void {
    let changed = false;
    for (const id of Object.keys(this.data.windows)) {
      const rec = this.data.windows[id];
      if (!rec) continue;
      const wState = this.getWindow(id);
      const next = resolveRectWithAnchorAndClamp(wState, vw, vh, true);
      if (rec.x !== next.x || rec.y !== next.y || rec.w !== next.w || rec.h !== next.h) {
        rec.x = next.x;
        rec.y = next.y;
        rec.w = next.w;
        rec.h = next.h;
        changed = true;
      }
    }
    if (changed) {
      this.emit(true);
    }
  }

  setCanvasDrawing(drawing: boolean): void {
    const next = Boolean(drawing);
    if (this.isCanvasDrawing === next) return;
    this.isCanvasDrawing = next;
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('nb-canvas-drawing', next);
    }
    this.emit(false);
  }

  setStudentReadOnlyLocked(locked: boolean): void {
    const next = Boolean(locked);
    if (this.studentReadOnlyLocked === next) return;
    this.studentReadOnlyLocked = next;
    if (next && (this.activeMobileSheetId === 'props' || this.activeMobileSheetId === 'toolbar')) {
      this.activeMobileSheetId = null;
    }
    this.emit(false);
  }

  setActiveMobileSheet(id: string | null): void {
    if (id && this.studentReadOnlyLocked && (id === 'props' || id === 'toolbar')) return;
    const prev = this.activeMobileSheetId;
    const next = id && prev === id ? null : id;
    if (prev && prev !== next && this.data.windows[prev]?.edgeDocked) {
      this.edgeExpandedSet.delete(prev);
    }
    this.activeMobileSheetId = next;
    if (next) {
      this.focusWindow(next);
    }
    this.emit(false);
  }

  setCommandPaletteOpen(open: boolean): void {
    const next = Boolean(open);
    if (this.commandPaletteOpen === next) return;
    this.commandPaletteOpen = next;
    this.emit(false);
  }

  // Tabbed Dock Group operations
  mergeIntoTabGroup(draggedId: string, targetId: string): string | null {
    if (draggedId === targetId) return null;
    if (draggedId === 'main' || draggedId === 'toolbar') return null;
    if (targetId === 'main' || targetId === 'toolbar') return null;
    const draggedWin = this.data.windows[draggedId];
    const targetWin = this.data.windows[targetId];
    if (!draggedWin || !targetWin) return null;

    const existingGroupId = targetWin.tabGroupId;
    const groupId = existingGroupId || `tabgrp:${targetId}:${Date.now().toString(36)}`;
    const group: WorkspaceTabGroup = this.data.tabGroups[groupId]
      ? { ...this.data.tabGroups[groupId], tabs: [...this.data.tabGroups[groupId].tabs] }
      : { id: groupId, tabs: [targetId], activeTab: draggedId };

    if (!group.tabs.includes(targetId)) group.tabs.push(targetId);
    if (!group.tabs.includes(draggedId)) group.tabs.push(draggedId);
    group.activeTab = draggedId;

    // Detach dragged from previous group if any
    if (draggedWin.tabGroupId && draggedWin.tabGroupId !== groupId) {
      this.detachFromTabGroup(draggedId, false);
    }

    targetWin.tabGroupId = groupId;
    draggedWin.tabGroupId = groupId;
    draggedWin.x = targetWin.x;
    draggedWin.y = targetWin.y;
    draggedWin.w = targetWin.w;
    draggedWin.h = targetWin.h;
    draggedWin.edgeDocked = false;
    targetWin.edgeDocked = false;

    this.data.tabGroups[groupId] = group;
    this.focusWindow(draggedId);
    this.emit(true, true);
    return groupId;
  }

  selectTabInGroup(groupId: string, tabId: string): void {
    const grp = this.data.tabGroups[groupId];
    if (!grp || !grp.tabs.includes(tabId)) return;
    grp.activeTab = tabId;
    const w = this.data.windows[tabId];
    if (w) {
      w.open = true;
    }
    this.focusWindow(tabId);
    this.emit(true);
  }

  detachFromTabGroup(id: string, emitChange = true): void {
    const win = this.data.windows[id];
    const gid = win?.tabGroupId;
    if (!gid) return;
    win.tabGroupId = null;
    const grp = this.data.tabGroups[gid];
    if (grp) {
      grp.tabs = grp.tabs.filter((t) => t !== id);
      if (grp.tabs.length <= 1) {
        for (const rem of grp.tabs) {
          if (this.data.windows[rem]) this.data.windows[rem].tabGroupId = null;
        }
        delete this.data.tabGroups[gid];
      } else if (grp.activeTab === id) {
        grp.activeTab = grp.tabs[0];
      }
    }
    if (emitChange) this.emit(true, true);
  }

  applyWorkspacePreset(preset: WorkspacePresetId): void {
    const vw = getVw();
    const vh = getVh();
    const mobile = vw <= 768;
    this.data.preset = preset;
    this.edgeExpandedSet.clear();
    this.data.tabGroups = {};

    for (const id of this.metas.keys()) {
      if (this.data.windows[id]) {
        this.data.windows[id].tabGroupId = null;
      }
    }

    if (preset === 'focus') {
      // Maximize canvas: dock main at top & toolbar left, dock secondary panels cleanly
      const mainDef = computeDefaultLayout('main', vw, vh);
      this.data.windows.main = { ...mainDef, edgeDocked: true, edgeSide: 'top', edgeNoAutoClose: false };
      const tbDef = computeDefaultLayout('toolbar', vw, vh);
      this.data.windows.toolbar = { ...tbDef, edgeDocked: !mobile, edgeSide: 'left', edgeNoAutoClose: false };
      const propsDef = computeDefaultLayout('props', vw, vh);
      this.data.windows.props = { ...propsDef, edgeDocked: true, edgeSide: 'right', open: true };
      for (const id of ['layers', 'fonts', 'library'] as const) {
        const def = computeDefaultLayout(id, vw, vh);
        this.data.windows[id] = { ...def, edgeDocked: true, open: false };
      }
    } else if (preset === 'design') {
      // Classic creative studio: main, toolbar, props, layers ready and visible
      this.data.windows.main = { ...computeDefaultLayout('main', vw, vh), edgeDocked: false };
      this.data.windows.toolbar = { ...computeDefaultLayout('toolbar', vw, vh), edgeDocked: false };
      this.data.windows.props = { ...computeDefaultLayout('props', vw, vh), edgeDocked: mobile, open: true };
      this.data.windows.layers = { ...computeDefaultLayout('layers', vw, vh), edgeDocked: mobile, open: !mobile };
      this.data.windows.fonts = { ...computeDefaultLayout('fonts', vw, vh), edgeDocked: mobile, open: false };
      this.data.windows.library = { ...computeDefaultLayout('library', vw, vh), edgeDocked: false, open: false };
    } else if (preset === 'classroom') {
      // Interactive teaching layout: main, toolbar, props edge-docked, classroom + chat ready
      this.data.windows.main = { ...computeDefaultLayout('main', vw, vh), edgeDocked: false };
      this.data.windows.toolbar = { ...computeDefaultLayout('toolbar', vw, vh), edgeDocked: false };
      this.data.windows.props = { ...computeDefaultLayout('props', vw, vh), edgeDocked: true, edgeSide: 'right', open: true };
      this.data.windows.layers = { ...computeDefaultLayout('layers', vw, vh), edgeDocked: true, open: false };
      this.data.windows.fonts = { ...computeDefaultLayout('fonts', vw, vh), edgeDocked: true, open: false };
      this.data.windows.classroom = {
        ...computeDefaultLayout('classroom', vw, vh),
        x: mobile ? 8 : 68,
        y: 60,
        edgeDocked: mobile,
        open: true
      };
      this.data.windows.chat = {
        ...computeDefaultLayout('chat', vw, vh),
        x: Math.max(12, vw - 366),
        y: 60,
        edgeDocked: mobile,
        open: !mobile
      };
    }

    for (const id of ['toolbar', 'props', 'layers', 'fonts'] as const) {
      const rec = this.data.windows[id];
      if (rec && typeof rec.open === 'boolean') {
        uiPrefs.panels[id] = rec.open;
      }
    }
    saveUi();

    for (const id of ['library', 'classroom', 'chat'] as const) {
      const rec = this.data.windows[id];
      const host = this.hosts.get(id);
      if (rec && typeof rec.open === 'boolean' && host?.setOpen) {
        host.setOpen(rec.open);
      }
    }

    for (const cb of this.presetCallbacks) {
      try {
        cb(preset);
      } catch {}
    }
    this.emit(true, true);
  }

  resetAllLayouts(): void {
    const vw = getVw();
    const vh = getVh();
    this.edgeExpandedSet.clear();
    this.data.layoutRevision = CURRENT_LAYOUT_REVISION;
    this.data.preset = null;
    this.data.tabGroups = {};
    this.data.stackOrder = [...ALL_KNOWN_PANEL_IDS];
    this.data.windows = {};
    for (const id of this.metas.keys()) {
      this.data.windows[id] = computeDefaultLayout(id, vw, vh);
    }
    uiPrefs.panels.main = true;
    uiPrefs.panels.toolbar = true;
    uiPrefs.panels.props = true;
    uiPrefs.panels.layers = false;
    uiPrefs.panels.fonts = false;
    saveUi();
    this.emit(true, true);
  }

  hardResetStorage(): void {
    clearWorkspaceV3();
    this.resetAllLayouts();
  }
}

export const windowManager = new WindowManagerStore();

export function useWindowManager<T>(selector: (snap: WindowManagerSnapshot) => T): T {
  const getSel = useCallback(() => selector(windowManager.getSnapshot()), [selector]);
  return useSyncExternalStore(windowManager.subscribe, getSel, getSel);
}

export function useWindowState(id: string): WindowState {
  return useWindowManager((s) => s.windows[id] || windowManager.getWindow(id));
}
