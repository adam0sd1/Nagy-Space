import { el, isTyping, modalOpen } from './dom';
import { ic } from './icons';
import { windowManager, type WindowState } from './window-manager';
import type { DockSide } from '../types/board';

const MOBILE_HIDE_BP = 768;
const CORNER_EXCLUSION_PX = 22;
const EDGE_HOVER_ZONE_PX = 10;
const EDGE_HOVER_DWELL_MS = 85;
const EDGE_COLLAPSE_GRACE_MS = 220;

const PROTECTED_POPOVER_SELECTOR =
  '#nb-pop, #nb-vol-pop, #nb-emoji-pop, #nb-panel-menu-pop, .excalidraw .popover, .nb-modal-backdrop';

let railHostEl: HTMLElement | null = null;
let unsubWm: (() => void) | null = null;
let hoverOpenTimer: ReturnType<typeof setTimeout> | null = null;
let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
let pendingHoverId: string | null = null;

export function chooseNearestEdgeSide(
  rect: { left: number; top: number; width: number; height: number },
  fixedEdgeSide?: DockSide | null,
  fallback: DockSide = 'right'
): DockSide {
  if (fixedEdgeSide) return fixedEdgeSide;
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;

  const dLeft = Math.max(0, rect.left);
  const dRight = Math.max(0, vw - (rect.left + rect.width));
  const dTop = Math.max(0, rect.top);
  const dBottom = Math.max(0, vh - (rect.top + rect.height));

  const candidates: { side: DockSide; dist: number }[] = [
    { side: 'left', dist: dLeft },
    { side: 'right', dist: dRight },
    { side: 'top', dist: dTop },
    { side: 'bottom', dist: dBottom }
  ];
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates[0]?.side || fallback;
}

export function computeAnchorForEdge(
  rect: { left: number; top: number; width: number; height: number },
  side: DockSide
): number {
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
  if (side === 'left' || side === 'right') {
    const cy = rect.top + rect.height / 2;
    return Math.max(48, Math.min(vh - 48, Math.round(cy)));
  }
  const cx = rect.left + rect.width / 2;
  return Math.max(64, Math.min(vw - 64, Math.round(cx)));
}

export function isEdgeHoverOpenEnabled(): boolean {
  return windowManager.getSnapshot().edgeHoverOpen;
}

export function setEdgeHoverOpenEnabled(enabled: boolean): void {
  windowManager.setEdgeHoverOpen(enabled);
}

function isProtectedPopoverVisible(): boolean {
  const nodes = document.querySelectorAll<HTMLElement>(PROTECTED_POPOVER_SELECTOR);
  for (const n of nodes) {
    const style = getComputedStyle(n);
    if (style.display !== 'none' && style.visibility !== 'hidden') return true;
  }
  return false;
}

function isPointInCornerExclusion(x: number, y: number, vw: number, vh: number): boolean {
  const nearX = x < CORNER_EXCLUSION_PX || x > vw - CORNER_EXCLUSION_PX;
  const nearY = y < CORNER_EXCLUSION_PX || y > vh - CORNER_EXCLUSION_PX;
  return nearX && nearY;
}

function getEligibleEdgeWindows(): WindowState[] {
  const snap = windowManager.getSnapshot();
  const out: WindowState[] = [];
  for (const w of Object.values(snap.windows)) {
    if (!w.edgeDocked) continue;
    // props/layers/fonts now live as side-panel tabs — no leftover edge buttons
    if (['props','layers','fonts','classroom'].includes(w.id)) continue; // side-panel tabs / persistent docked panel
    if (!w.open && !w.noClose) continue;
    if (snap.studentReadOnlyLocked && (w.id === 'toolbar' || w.id === 'props')) continue;
    if (w.kind === 'react' && !w.available && !w.open) continue;
    out.push(w);
  }
  return out.sort((a, b) => a.order - b.order);
}

function ensureRailHost(): HTMLElement {
  if (railHostEl && railHostEl.isConnected) return railHostEl;
  const existing = document.getElementById('nb-edge-rails');
  if (existing) {
    railHostEl = existing;
    return existing;
  }
  railHostEl = el('div', { id: 'nb-edge-rails', 'aria-label': 'أزرار اللوحات المصغرة على الحواف' });
  document.body.appendChild(railHostEl);
  return railHostEl;
}

function clearTimers(): void {
  if (hoverOpenTimer) {
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = null;
  }
  if (hoverCloseTimer) {
    clearTimeout(hoverCloseTimer);
    hoverCloseTimer = null;
  }
  pendingHoverId = null;
}

export function syncEdgeDock(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const vw = window.innerWidth || 1280;
  const isMobile = vw <= MOBILE_HIDE_BP;
  const host = ensureRailHost();
  host.innerHTML = '';

  if (isMobile) {
    host.style.display = 'none';
    return;
  }

  const items = getEligibleEdgeWindows();
  if (!items.length) {
    host.style.display = 'none';
    return;
  }
  host.style.display = '';

  const bySide: Record<DockSide, WindowState[]> = {
    left: [],
    right: [],
    top: [],
    bottom: []
  };
  for (const w of items) {
    bySide[w.edgeSide || 'right'].push(w);
  }

  (['left', 'right', 'top', 'bottom'] as DockSide[]).forEach((side) => {
    const list = bySide[side];
    if (!list.length) return;
    const rail = el('div', {
      class: `nb-edge-rail nb-edge-rail-${side}`,
      'data-side': side,
      role: 'toolbar',
      'aria-label': `لوحات حافة ${side}`
    });

    list.forEach((w) => {
      const btn = el(
        'button',
        {
          type: 'button',
          class:
            'nb-edge-btn' +
            ` nb-edge-${side}` +
            (w.edgeExpanded ? ' expanded' : '') +
            (w.edgeNoAutoClose ? ' pinned-open' : ''),
          'data-win-id': w.id,
          'data-tip': w.title,
          'aria-label': `${w.title} — ${w.edgeExpanded ? 'إرجاع للحافة' : 'فتح من الحافة'}`,
          'aria-expanded': String(Boolean(w.edgeExpanded))
        },
        `<span class="eb-ic">${ic(w.icon, 16)}</span>` +
          (w.badge > 0 ? `<span class="eb-badge">${Math.min(99, w.badge)}</span>` : '')
      );

      btn.onclick = (ev) => {
        ev.stopPropagation();
        const cur = windowManager.getWindow(w.id);
        if (!cur.open) windowManager.setWindowOpen(w.id, true);
        const nextExpanded = !cur.edgeExpanded;
        if (nextExpanded) {
          windowManager.clearAllEdgeExpanded(w.id);
        }
        windowManager.setEdgeExpanded(w.id, nextExpanded);
      };

      btn.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType === 'touch' || ev.buttons !== 0) return;
        const snap = windowManager.getSnapshot();
        if (!snap.edgeHoverOpen || snap.isCanvasDrawing || modalOpen() || snap.commandPaletteOpen) return;
        if (hoverCloseTimer) {
          clearTimeout(hoverCloseTimer);
          hoverCloseTimer = null;
        }
        if (w.edgeExpanded) return;
        if (pendingHoverId === w.id && hoverOpenTimer) return;
        if (hoverOpenTimer) clearTimeout(hoverOpenTimer);
        pendingHoverId = w.id;
        hoverOpenTimer = setTimeout(() => {
          hoverOpenTimer = null;
          pendingHoverId = null;
          if (!windowManager.getSnapshot().isCanvasDrawing && !isProtectedPopoverVisible()) {
            windowManager.clearAllEdgeExpanded(w.id);
            windowManager.setEdgeExpanded(w.id, true);
          }
        }, EDGE_HOVER_DWELL_MS);
      });

      rail.appendChild(btn);
    });

    host.appendChild(rail);
  });
}

function isPointerInsideExpandedOrRail(x: number, y: number, id: string): boolean {
  const margin = 18;
  const hostEl = windowManager.getHostElement(id);
  if (hostEl && getComputedStyle(hostEl).display !== 'none') {
    const r = hostEl.getBoundingClientRect();
    if (x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin) {
      return true;
    }
  }
  const btn = document.querySelector<HTMLElement>(`.nb-edge-btn[data-win-id="${id}"]`);
  if (btn) {
    const br = btn.getBoundingClientRect();
    if (x >= br.left - 14 && x <= br.right + 14 && y >= br.top - 14 && y <= br.bottom + 14) {
      return true;
    }
  }
  return false;
}

function findClosestDockedWindowOnEdge(side: DockSide, x: number, y: number): WindowState | null {
  const candidates = getEligibleEdgeWindows().filter((w) => w.edgeSide === side);
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];

  let best = candidates[0];
  let bestDist = Infinity;
  const coord = side === 'left' || side === 'right' ? y : x;
  for (const w of candidates) {
    const btn = document.querySelector<HTMLElement>(`.nb-edge-btn[data-win-id="${w.id}"]`);
    let anchor = w.edgeAnchor ?? coord;
    if (btn) {
      const r = btn.getBoundingClientRect();
      anchor = side === 'left' || side === 'right' ? r.top + r.height / 2 : r.left + r.width / 2;
    }
    const d = Math.abs(coord - anchor);
    if (d < bestDist) {
      bestDist = d;
      best = w;
    }
  }
  return best;
}

export function initEdgeDockListeners(signal?: AbortSignal): void {
  if (unsubWm) unsubWm();
  unsubWm = windowManager.subscribe(() => {
    syncEdgeDock();
  });

  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return;
      if (e.buttons !== 0) return;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      if (vw <= MOBILE_HIDE_BP) return;

      const snap = windowManager.getSnapshot();
      if (snap.isCanvasDrawing || snap.commandPaletteOpen || modalOpen()) return;
      if (isProtectedPopoverVisible()) return;
      if (isTyping(document.activeElement)) return;

      const x = e.clientX;
      const y = e.clientY;

      // Check auto-collapse for currently expanded edge panels when cursor leaves them
      const expanded = Object.values(snap.windows).filter((w) => w.edgeDocked && w.edgeExpanded && !w.edgeNoAutoClose);
      if (expanded.length > 0) {
        const insideAny = expanded.some((w) => isPointerInsideExpandedOrRail(x, y, w.id));
        if (insideAny) {
          if (hoverCloseTimer) {
            clearTimeout(hoverCloseTimer);
            hoverCloseTimer = null;
          }
        } else if (!hoverCloseTimer) {
          hoverCloseTimer = setTimeout(() => {
            hoverCloseTimer = null;
            if (!isProtectedPopoverVisible() && !isTyping(document.activeElement)) {
              windowManager.clearAllEdgeExpanded();
            }
          }, EDGE_COLLAPSE_GRACE_MS);
        }
      }

      if (!snap.edgeHoverOpen) return;
      if (isPointInCornerExclusion(x, y, vw, vh)) return;

      let hoveredSide: DockSide | null = null;
      if (x <= EDGE_HOVER_ZONE_PX) hoveredSide = 'left';
      else if (x >= vw - EDGE_HOVER_ZONE_PX) hoveredSide = 'right';
      else if (y <= EDGE_HOVER_ZONE_PX) hoveredSide = 'top';
      else if (y >= vh - EDGE_HOVER_ZONE_PX) hoveredSide = 'bottom';

      if (!hoveredSide) {
        if (hoverOpenTimer) {
          clearTimeout(hoverOpenTimer);
          hoverOpenTimer = null;
          pendingHoverId = null;
        }
        return;
      }

      const targetWin = findClosestDockedWindowOnEdge(hoveredSide, x, y);
      if (!targetWin || targetWin.edgeExpanded) return;

      if (pendingHoverId === targetWin.id && hoverOpenTimer) return;
      if (hoverOpenTimer) clearTimeout(hoverOpenTimer);
      pendingHoverId = targetWin.id;
      hoverOpenTimer = setTimeout(() => {
        hoverOpenTimer = null;
        pendingHoverId = null;
        const latest = windowManager.getSnapshot();
        if (!latest.edgeHoverOpen || latest.isCanvasDrawing || modalOpen() || isProtectedPopoverVisible()) return;
        windowManager.clearAllEdgeExpanded(targetWin.id);
        windowManager.setEdgeExpanded(targetWin.id, true);
      }, EDGE_HOVER_DWELL_MS);
    },
    { passive: true, signal }
  );

  // Outside click collapses edge-expanded panels (unless popover, rail, input, or edgeNoAutoClose)
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (window.innerWidth <= MOBILE_HIDE_BP) return;
      const snap = windowManager.getSnapshot();
      const expanded = Object.values(snap.windows).filter((w) => w.edgeDocked && w.edgeExpanded);
      if (!expanded.length) return;

      const tgt = e.target as Element | null;
      if (tgt?.closest(PROTECTED_POPOVER_SELECTOR) || tgt?.closest('#nb-edge-rails')) return;

      for (const w of expanded) {
        if (w.edgeNoAutoClose) continue;
        const hostEl = windowManager.getHostElement(w.id);
        if (hostEl && tgt && hostEl.contains(tgt)) return;
      }
      windowManager.clearAllEdgeExpanded();
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape') return;
      const snap = windowManager.getSnapshot();
      if (modalOpen() || snap.commandPaletteOpen) return;
      const hasExpanded = Object.values(snap.windows).some((w) => w.edgeDocked && w.edgeExpanded && !w.edgeNoAutoClose);
      if (hasExpanded) {
        windowManager.clearAllEdgeExpanded();
      }
    },
    { capture: true, signal }
  );

  syncEdgeDock();
  signal?.addEventListener('abort', destroyEdgeDock, { once: true });
}

export function destroyEdgeDock(): void {
  clearTimers();
  if (unsubWm) {
    unsubWm();
    unsubWm = null;
  }
  if (railHostEl) {
    railHostEl.remove();
    railHostEl = null;
  }
}
