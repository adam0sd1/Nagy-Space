import { computeDefaultLayout, windowManager } from './window-manager';
import { resetRoomLayout } from './room-layout';

export interface FloatingWindowLayoutState {
  x: number;
  y: number;
  w: number;
  h: number;
  pinned?: boolean;
  collapsed?: boolean;
}

export interface ExtraPanelEntry {
  id: string;
  title: string;
  icon: string;
  desc: string;
  order?: number;
  hasPin?: boolean;
  noClose?: boolean;
  isOpen: () => boolean;
  setOpen: (open: boolean) => void;
  isPinned?: () => boolean;
  togglePin?: () => void;
  resetLayout?: () => void;
  getBadge?: () => number;
}

const extraPanels = new Map<string, ExtraPanelEntry>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

export function registerExtraPanel(entry: ExtraPanelEntry): () => void {
  extraPanels.set(entry.id, entry);

  windowManager.updatePanelMeta(entry.id, {
    title: entry.title,
    icon: entry.icon,
    desc: entry.desc,
    noClose: entry.noClose
  });

  const unregHost = windowManager.registerHostActions(entry.id, {
    isOpen: entry.isOpen,
    isAvailable: () => true,
    setOpen: entry.setOpen,
    getBadge: entry.getBadge
  });

  notifyListeners();

  return () => {
    if (extraPanels.get(entry.id) === entry) {
      extraPanels.delete(entry.id);
      unregHost();
      notifyListeners();
    }
  };
}

export function getExtraPanels(): ExtraPanelEntry[] {
  return Array.from(extraPanels.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export function subscribeExtraPanels(fn: () => void): () => void {
  listeners.add(fn);
  const unsubWm = windowManager.subscribe(fn);
  return () => {
    listeners.delete(fn);
    unsubWm();
  };
}

export function isFloatingWinPinned(id: string): boolean {
  return Boolean(windowManager.getWindow(id).pinned);
}

export function toggleFloatingWinPin(id: string): boolean {
  const nextPinned = !windowManager.getWindow(id).pinned;
  windowManager.updateWindowLayout(id, { pinned: nextPinned }, { immediatePersist: true });
  notifyListeners();
  return nextPinned;
}

export function resetFloatingWinLayout(id: string): void {
  windowManager.detachFromTabGroup(id, false);
  windowManager.setEdgeExpanded(id, false);
  windowManager.updateWindowLayout(id, computeDefaultLayout(id), {
    immediatePersist: true,
    clearPreset: true
  });
  notifyListeners();
}

export function clearAllFloatingWinLayouts(): void {
  resetRoomLayout();
  extraPanels.forEach((entry) => {
    try {
      entry.resetLayout?.();
    } catch {}
  });
  notifyListeners();
}
