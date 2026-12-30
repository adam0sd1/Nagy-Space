import { $, el, toast } from './dom';
import { chooseNearestEdgeSide, computeAnchorForEdge } from './edge-dock';
import { ic } from './icons';
import { computeDefaultLayout, windowManager } from './window-manager';
import type { DockSide } from '../types/board';

export interface DragCommitResult {
  x: number;
  y: number;
  dock: DockSide | null;
  edgeSide: DockSide;
  edgeAnchor: number;
  tabTargetId: string | null;
}

export interface UnifiedDragOptions {
  panelEl: HTMLElement;
  panelId: string;
  captureEl?: HTMLElement;
  event: PointerEvent;
  fixedEdgeSide?: DockSide | null;
  allowScreenDock?: boolean;
  allowTabDrop?: boolean;
  onMoveCommit?: (x: number, y: number, dock: DockSide | null) => void;
  onFinish: (result: DragCommitResult) => void;
}

export interface ResizeCommitResult {
  x: number;
  y: number;
  w: number;
  h: number;
  vert: boolean;
  edgeSide: DockSide;
  edgeAnchor: number;
}

export interface UnifiedResizeOptions {
  panelEl: HTMLElement;
  panelId: string;
  dir: string;
  captureEl?: HTMLElement;
  event: PointerEvent;
  minW: number;
  minH: number;
  fixedEdgeSide?: DockSide | null;
  onFinish: (result: ResizeCommitResult) => void;
}

export function showDockHint(
  dock: DockSide | null,
  r?: { left: number; top: number; width: number; height: number }
): void {
  const dockHint = $('#nb-dock-hint');
  if (!dockHint) return;
  if (!dock || !r) {
    dockHint.style.display = 'none';
    return;
  }
  dockHint.style.display = 'block';
  const s = dockHint.style;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  if (dock === 'left') {
    s.left = '4px';
    s.top = `${r.top}px`;
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
  } else if (dock === 'right') {
    s.left = `${vw - r.width - 4}px`;
    s.top = `${r.top}px`;
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
  } else if (dock === 'top') {
    s.left = `${r.left}px`;
    s.top = '4px';
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
  } else if (dock === 'bottom') {
    s.left = `${r.left}px`;
    s.top = `${vh - r.height - 4}px`;
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
  }
}

function getVisibleSiblingPanels(excludeEl: HTMLElement): { id: string; el: HTMLElement; rect: DOMRect }[] {
  const out: { id: string; el: HTMLElement; rect: DOMRect }[] = [];
  const all = document.querySelectorAll<HTMLElement>('.nb-panel, #nb-lib-win');
  all.forEach((node) => {
    if (node === excludeEl) return;
    if (getComputedStyle(node).display === 'none') return;
    const rect = node.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) return;
    const id = node.dataset.id || node.dataset.winId || (node.id === 'nb-lib-win' ? 'library' : '');
    if (id) out.push({ id, el: node, rect });
  });
  return out;
}

function clearTabDropHighlights(): void {
  document.querySelectorAll('.nb-tab-drop-target').forEach((n) => n.classList.remove('nb-tab-drop-target'));
}

export function startUnifiedDrag(opts: UnifiedDragOptions): void {
  const {
    panelEl,
    panelId,
    captureEl = panelEl,
    event: e,
    fixedEdgeSide = null,
    allowScreenDock = true,
    allowTabDrop = true,
    onMoveCommit,
    onFinish
  } = opts;

  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const win = windowManager.getWindow(panelId);
  if (win.pinned) return;

  e.preventDefault();
  windowManager.focusWindow(panelId);

  const pointerId = e.pointerId;
  try {
    captureEl.setPointerCapture?.(pointerId);
  } catch {}

  const r = panelEl.getBoundingClientRect();
  const startLeft = r.left;
  const startTop = r.top;
  const panelW = r.width;
  const panelH = r.height;
  const ox = e.clientX - startLeft;
  const oy = e.clientY - startTop;
  const siblings = getVisibleSiblingPanels(panelEl);

  const EDGE_SNAP = 12;
  const ALIGN_SNAP = 8;

  let curX = startLeft;
  let curY = startTop;
  let dock: DockSide | null = null;
  let tabTargetId: string | null = null;
  let rafId = 0;
  let latestClientX = e.clientX;
  let latestClientY = e.clientY;
  let finished = false;
  let moved = false;

  panelEl.classList.add('dragging');
  panelEl.style.willChange = 'transform';

  const preventTouchScroll = (ev: TouchEvent) => {
    if (ev.cancelable) ev.preventDefault();
  };

  const applyFrame = () => {
    rafId = 0;
    if (finished) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;

    let x = Math.max(0, Math.min(Math.max(0, vw - panelW), latestClientX - ox));
    let y = Math.max(0, Math.min(Math.max(0, vh - Math.min(36, panelH)), latestClientY - oy));

    dock = null;
    if (allowScreenDock) {
      if (x < EDGE_SNAP) {
        x = 0;
        dock = 'left';
      } else if (x > vw - panelW - EDGE_SNAP) {
        x = vw - panelW;
        dock = 'right';
      }
      if (y < EDGE_SNAP) {
        y = 0;
        dock = dock || 'top';
      } else if (y > vh - panelH - EDGE_SNAP) {
        y = vh - panelH;
        dock = dock || 'bottom';
      }
    }

    if (!dock) {
      let bx: number | null = null;
      let bdx = ALIGN_SNAP;
      let by: number | null = null;
      let bdy = ALIGN_SNAP;
      for (const s of siblings) {
        const o = s.rect;
        for (const cx of [o.left, o.right + 6, o.left - panelW - 6, o.right - panelW]) {
          const d = Math.abs(x - cx);
          if (d < bdx) {
            bdx = d;
            bx = cx;
          }
        }
        for (const cy of [o.top, o.bottom + 6, o.top - panelH - 6, o.bottom - panelH]) {
          const d = Math.abs(y - cy);
          if (d < bdy) {
            bdy = d;
            by = cy;
          }
        }
      }
      if (bx !== null) x = Math.max(0, Math.min(vw - panelW, bx));
      if (by !== null) y = Math.max(0, Math.min(vh - 36, by));
    }

    curX = x;
    curY = y;

    const dx = Math.round(x - startLeft);
    const dy = Math.round(y - startTop);
    panelEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;

    (['left', 'right', 'top', 'bottom'] as DockSide[]).forEach((d) =>
      panelEl.classList.toggle('dock-' + d, d === dock)
    );
    showDockHint(dock, { left: x, top: y, width: panelW, height: panelH });

    // Check optional Tabbed Dock target when dragging compatible secondary panels
    clearTabDropHighlights();
    tabTargetId = null;
    if (allowTabDrop && panelId !== 'main' && panelId !== 'toolbar') {
      for (const s of siblings) {
        if (s.id === 'main' || s.id === 'toolbar') continue;
        const headerBandBottom = s.rect.top + 42;
        if (
          latestClientX >= s.rect.left + 8 &&
          latestClientX <= s.rect.right - 8 &&
          latestClientY >= s.rect.top &&
          latestClientY <= headerBandBottom
        ) {
          tabTargetId = s.id;
          s.el.classList.add('nb-tab-drop-target');
          break;
        }
      }
    }

    onMoveCommit?.(curX, curY, dock);
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (Math.abs(ev.clientX - e.clientX) > 2 || Math.abs(ev.clientY - e.clientY) > 2) {
      moved = true;
    }
    latestClientX = ev.clientX;
    latestClientY = ev.clientY;
    if (!rafId) {
      rafId = requestAnimationFrame(applyFrame);
    }
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (finished) return;
    finished = true;

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('touchmove', preventTouchScroll);
    captureEl.removeEventListener('lostpointercapture', onUp);
    try {
      if (captureEl.hasPointerCapture?.(pointerId)) captureEl.releasePointerCapture(pointerId);
    } catch {}

    panelEl.classList.remove('dragging');
    panelEl.style.transform = '';
    panelEl.style.willChange = '';
    showDockHint(null);
    clearTabDropHighlights();

    if (moved) {
      panelEl.style.left = `${Math.round(curX)}px`;
      panelEl.style.top = `${Math.round(curY)}px`;
    }

    const finalRect = { left: curX, top: curY, width: panelW, height: panelH };
    const edgeSide = fixedEdgeSide || dock || chooseNearestEdgeSide(finalRect, null, win.edgeSide);
    const edgeAnchor = computeAnchorForEdge(finalRect, edgeSide);

    if (moved && tabTargetId && ev.type === 'pointerup') {
      windowManager.mergeIntoTabGroup(panelId, tabTargetId);
      toast('تم دمج اللوحتين في مجموعة تبويبات واحدة');
    } else if (moved && win.tabGroupId && !tabTargetId) {
      // Keep sibling tabs aligned to the new position when moving a tabbed panel
      const snap = windowManager.getSnapshot();
      const grp = snap.tabGroups[win.tabGroupId];
      if (grp) {
        for (const tid of grp.tabs) {
          if (tid !== panelId) {
            windowManager.updateWindowLayout(tid, { x: Math.round(curX), y: Math.round(curY) }, { immediatePersist: false });
          }
        }
      }
    }

    onFinish({
      x: Math.round(curX),
      y: Math.round(curY),
      dock,
      edgeSide,
      edgeAnchor,
      tabTargetId: moved ? tabTargetId : null
    });
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('touchmove', preventTouchScroll, { passive: false });
  captureEl.addEventListener('lostpointercapture', onUp);
}

export function startUnifiedResize(opts: UnifiedResizeOptions): void {
  const {
    panelEl,
    panelId,
    dir,
    captureEl = panelEl,
    event: e,
    minW,
    minH,
    fixedEdgeSide = null,
    onFinish
  } = opts;

  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const win = windowManager.getWindow(panelId);
  if (win.pinned) return;

  e.preventDefault();
  e.stopPropagation();
  windowManager.focusWindow(panelId);

  const pointerId = e.pointerId;
  try {
    captureEl.setPointerCapture?.(pointerId);
  } catch {}

  const r = panelEl.getBoundingClientRect();
  const sx = e.clientX;
  const sy = e.clientY;
  const badge = panelEl.querySelector<HTMLElement>('.nb-size');
  const vert = /[ns]/.test(dir);

  let x = r.left;
  let y = r.top;
  let w = r.width;
  let h = r.height;
  let rafId = 0;
  let latestClientX = e.clientX;
  let latestClientY = e.clientY;
  let finished = false;

  panelEl.classList.add('resizing');
  panelEl.style.willChange = 'transform, width, height';
  if (badge) badge.textContent = `${Math.round(w)} × ${Math.round(h)}`;

  const preventTouchScroll = (ev: TouchEvent) => {
    if (ev.cancelable) ev.preventDefault();
  };

  const applyFrame = () => {
    rafId = 0;
    if (finished) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const effMinW = Math.min(minW, Math.max(84, vw - 12));
    const effMinH = Math.min(minH, Math.max(90, vh - 48));

    const dx = latestClientX - sx;
    const dy = latestClientY - sy;

    x = r.left;
    y = r.top;
    w = r.width;
    h = r.height;

    if (dir.includes('e')) {
      w = Math.min(vw - r.left, Math.max(effMinW, r.width + dx));
    }
    if (dir.includes('w')) {
      w = Math.max(effMinW, Math.min(r.right, r.width - dx));
      x = r.right - w;
    }
    if (dir.includes('s')) {
      h = Math.min(vh - r.top, Math.max(effMinH, r.height + dy));
    }
    if (dir.includes('n')) {
      h = Math.max(effMinH, Math.min(r.bottom, r.height - dy));
      y = r.bottom - h;
    }

    const tx = Math.round(x - r.left);
    const ty = Math.round(y - r.top);
    panelEl.style.transform = tx !== 0 || ty !== 0 ? `translate3d(${tx}px, ${ty}px, 0)` : '';
    panelEl.style.width = `${Math.round(w)}px`;
    if (vert) panelEl.style.height = `${Math.round(h)}px`;
    if (badge) badge.textContent = `${Math.round(w)} × ${Math.round(vert ? h : panelEl.offsetHeight)}`;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    latestClientX = ev.clientX;
    latestClientY = ev.clientY;
    if (!rafId) {
      rafId = requestAnimationFrame(applyFrame);
    }
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (finished) return;
    finished = true;

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('touchmove', preventTouchScroll);
    captureEl.removeEventListener('lostpointercapture', onUp);
    try {
      if (captureEl.hasPointerCapture?.(pointerId)) captureEl.releasePointerCapture(pointerId);
    } catch {}

    panelEl.classList.remove('resizing');
    panelEl.style.transform = '';
    panelEl.style.willChange = '';
    panelEl.style.left = `${Math.round(x)}px`;
    panelEl.style.top = `${Math.round(y)}px`;
    panelEl.style.width = `${Math.round(w)}px`;
    if (vert) panelEl.style.height = `${Math.round(h)}px`;

    const finalH = vert ? Math.round(h) : Math.round(panelEl.offsetHeight || h);
    const liveRect = { left: Math.round(x), top: Math.round(y), width: Math.round(w), height: finalH };
    const edgeSide = fixedEdgeSide || chooseNearestEdgeSide(liveRect, null, win.edgeSide);
    const edgeAnchor = computeAnchorForEdge(liveRect, edgeSide);

    onFinish({
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: finalH,
      vert,
      edgeSide,
      edgeAnchor
    });
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('touchmove', preventTouchScroll, { passive: false });
  captureEl.addEventListener('lostpointercapture', onUp);
}

// ---------- Shared Header Overflow Menu (⋮) ----------
let activeMenuEl: HTMLElement | null = null;
let activeMenuCleanup: (() => void) | null = null;

export function closePanelOverflowMenu(): void {
  if (activeMenuCleanup) {
    activeMenuCleanup();
    activeMenuCleanup = null;
  }
  if (activeMenuEl) {
    activeMenuEl.remove();
    activeMenuEl = null;
  }
}

export interface OverflowMenuActions {
  onTogglePin?: () => void;
  onToggleCollapse?: () => void;
  onUnedge?: () => void;
  onToggleAlwaysOnTop?: () => void;
  onDetachTab?: () => void;
  onReset?: () => void;
}

export function openPanelOverflowMenu(
  panelId: string,
  anchorEl: HTMLElement,
  actions: OverflowMenuActions = {}
): void {
  if (activeMenuEl && activeMenuEl.dataset.forPanel === panelId) {
    closePanelOverflowMenu();
    return;
  }
  closePanelOverflowMenu();

  const win = windowManager.getWindow(panelId);
  const pop = el('div', {
    id: 'nb-panel-menu-pop',
    class: 'nb-panel-menu',
    role: 'menu',
    'data-for-panel': panelId,
    dir: 'rtl'
  });

  const addItem = (
    iconName: string,
    label: string,
    active: boolean,
    onClick: () => void
  ) => {
    const btn = el(
      'button',
      {
        type: 'button',
        role: 'menuitem',
        class: 'nb-panel-menu-item' + (active ? ' on' : '')
      },
      `<span class="mi-ic">${ic(iconName, 14)}</span><span class="mi-lbl">${label}</span>${
        active ? `<span class="mi-chk">${ic('check', 13)}</span>` : ''
      }`
    );
    btn.onclick = () => {
      closePanelOverflowMenu();
      onClick();
    };
    pop.appendChild(btn);
  };

  addItem(
    win.pinned ? 'unlock' : 'lock',
    win.pinned ? 'إلغاء قفل الموضع والحجم' : 'قفل الموضع والحجم',
    win.pinned,
    () => {
      if (actions.onTogglePin) actions.onTogglePin();
      else {
        const next = !windowManager.getWindow(panelId).pinned;
        windowManager.updateWindowLayout(panelId, { pinned: next }, { immediatePersist: true });
        toast(next ? 'تم قفل اللوحة في مكانها' : 'اللوحة حرة الحركة الآن');
      }
    }
  );

  if (actions.onToggleCollapse) {
    addItem(
      win.collapsed ? 'chevronDown' : 'chevronUp',
      win.collapsed ? 'توسيع اللوحة' : 'طي رأسي (شريط العنوان فقط)',
      win.collapsed,
      actions.onToggleCollapse
    );
  }

  if (win.edgeDocked) {
    addItem('panelRestore', 'إلغاء التصغير للحافة وإبقاؤها ظاهرة', false, () => {
      if (actions.onUnedge) actions.onUnedge();
      else {
        windowManager.unedgePanel(panelId);
        toast('تم تثبيت اللوحة مفتوحة');
      }
    });
    addItem(
      'pin',
      win.edgeNoAutoClose ? 'السماح بالطي التلقائي عند المغادرة' : 'إبقاء مفتوحة دون إغلاق تلقائي',
      win.edgeNoAutoClose,
      () => {
        const next = !windowManager.getWindow(panelId).edgeNoAutoClose;
        windowManager.updateWindowLayout(
          panelId,
          { edgeNoAutoClose: next },
          { immediatePersist: true, updateAnchor: false }
        );
        toast(next ? 'ستبقى اللوحة مفتوحة حتى تغلقها يدوياً' : 'تم تفعيل الإغلاق التلقائي للحافة');
      }
    );
  }

  if (panelId !== 'main' && panelId !== 'toolbar') {
    addItem('layers', 'إبقاء فوق النوافذ الأخرى', win.alwaysOnTop, () => {
      if (actions.onToggleAlwaysOnTop) actions.onToggleAlwaysOnTop();
      else {
        const next = !windowManager.getWindow(panelId).alwaysOnTop;
        windowManager.setAlwaysOnTop(panelId, next);
        toast(next ? 'تم تثبيت النافذة في الطبقة العليا' : 'تمت إعادة النافذة للطبقة العادية');
      }
    });
  }

  if (win.tabGroupId && actions.onDetachTab) {
    addItem('ungroup', 'فصل عن مجموعة التبويبات', false, actions.onDetachTab);
  }

  pop.appendChild(el('div', { class: 'nb-panel-menu-sep' }));

  addItem('rotate', 'إعادة تعيين الموضع والحجم', false, () => {
    if (actions.onReset) actions.onReset();
    else {
      windowManager.updateWindowLayout(panelId, computeDefaultLayout(panelId), {
        immediatePersist: true,
        clearPreset: true
      });
      windowManager.setEdgeExpanded(panelId, false);
      toast('تمت إعادة تعيين موضع اللوحة', 'ok');
    }
  });

  document.body.appendChild(pop);
  activeMenuEl = pop;

  // Position anchored to the button within viewport bounds
  const r = anchorEl.getBoundingClientRect();
  const pw = pop.offsetWidth || 216;
  const ph = pop.offsetHeight || 190;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  let left = Math.max(8, Math.min(vw - pw - 8, r.left));
  if (r.right - pw >= 8) left = Math.min(left, r.right - pw);
  let top = r.bottom + 6;
  if (top + ph > vh - 8) top = Math.max(8, r.top - ph - 6);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;

  const onDown = (ev: PointerEvent) => {
    const t = ev.target as Element | null;
    if (t && (pop.contains(t) || anchorEl.contains(t))) return;
    closePanelOverflowMenu();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') closePanelOverflowMenu();
  };
  document.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  activeMenuCleanup = () => {
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
  };
}
