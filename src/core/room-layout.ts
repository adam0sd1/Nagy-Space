import { classroomRuntime } from './state';
import { windowManager } from './window-manager';

/**
 * Default room layout for every teacher (and student):
 * top bar full width, left toolbar rail, right docked side panel ~320px.
 * Customizations (float position, dock width, minimized edge) are persisted
 * per user id in localStorage, so each teacher keeps their own arrangement
 * on a shared device. Reset restores the default for the current user only.
 */
export const ROOM_LAYOUT = {
  topBarH: 52,
  toolbarW: 64,
  dockWidth: 320,
  dockMinW: 240,
  dockMaxW: 720
} as const;

export const ROOM_LAYOUT_RESET_EVENT = 'nb-room-layout-reset';

const uid = (): string => classroomRuntime.userId || 'local';

/** Per-user storage key for a side-panel customization part. */
export function roomLayoutKey(panelId: string, part: 'float' | 'min' | 'dockw' | 'dock'): string {
  return `nb-room-layout-v1:${uid()}:${panelId}:${part}`;
}

const LEGACY_KEYS: Record<string, string> = {
  float: 'nb-side-float-',
  min: 'nb-side-min-',
  dockw: 'nb-side-dockw-',
  dock: 'nb-side-dock-'
};

/** Read a per-user value, migrating the pre-per-user key once if present. */
export function readRoomLayout(panelId: string, part: 'float' | 'min' | 'dockw' | 'dock'): string | null {
  try {
    const key = roomLayoutKey(panelId, part);
    const v = localStorage.getItem(key);
    if (v !== null) return v;
    const legacy = localStorage.getItem(LEGACY_KEYS[part] + panelId);
    if (legacy !== null) {
      localStorage.setItem(key, legacy);
      localStorage.removeItem(LEGACY_KEYS[part] + panelId);
      return legacy;
    }
  } catch {}
  return null;
}

export function writeRoomLayout(panelId: string, part: 'float' | 'min' | 'dockw' | 'dock', value: string | null): void {
  try {
    const key = roomLayoutKey(panelId, part);
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

/** Restore the default layout for the current user (other users untouched). */
export function resetRoomLayout(): void {
  for (const panelId of ['classroom', 'local']) {
    for (const part of ['float', 'min', 'dockw', 'dock'] as const) writeRoomLayout(panelId, part, null);
    try {
      localStorage.removeItem(LEGACY_KEYS.float + panelId);
      localStorage.removeItem(LEGACY_KEYS.min + panelId);
      localStorage.removeItem(LEGACY_KEYS.dockw + panelId);
      localStorage.removeItem(LEGACY_KEYS.dock + panelId);
    } catch {}
  }
  windowManager.resetAllLayouts();
  window.dispatchEvent(new CustomEvent(ROOM_LAYOUT_RESET_EVENT));
}
