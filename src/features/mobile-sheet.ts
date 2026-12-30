import { $, el } from '../core/dom';
import { ic } from '../core/icons';
import { windowManager } from '../core/window-manager';

const MOBILE_SHEET_IDS = [
  'props',
  'layers',
  'fonts',
  'library',
  'classroom',
  'media',
  'chat',
  'screen-viewer',
  'camera',
  'screen'
] as const;

let barEl: HTMLElement | null = null;
let backdropEl: HTMLElement | null = null;
let unsubWm: (() => void) | null = null;

function closeSheet(): void {
  windowManager.setActiveMobileSheet(null);
}

function renderMobileDock(): void {
  if (!barEl || !backdropEl) return;
  const snap = windowManager.getSnapshot();
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
  barEl.style.display = isMobile ? 'flex' : 'none';
  if (!isMobile) {
    backdropEl.classList.remove('show');
    return;
  }

  const activeId = snap.activeMobileSheetId;
  backdropEl.classList.toggle('show', Boolean(activeId));
  barEl.classList.toggle('sheet-open', Boolean(activeId));

  barEl.innerHTML = '';
  for (const id of MOBILE_SHEET_IDS) {
    const win = snap.windows[id];
    if (!win) continue;
    if (snap.studentReadOnlyLocked && id === 'props') continue;
    // Only show stream-only react windows (camera/screen/screen-viewer) when they are actually open/active
    if ((id === 'camera' || id === 'screen' || id === 'screen-viewer') && !win.open) continue;
    // Show classroom/media/chat when mounted/available in a live room
    if ((id === 'classroom' || id === 'media' || id === 'chat') && !win.available && !win.open) continue;

    const isActive = activeId === id;
    const isLive = win.open && id !== 'props';
    const btn = el(
      'button',
      {
        type: 'button',
        class:
          'nb-mobile-chip' +
          (isActive ? ' active' : '') +
          (isLive && !isActive ? ' open-dot' : ''),
        'data-sheet-id': id,
        'data-tip': win.title,
        'aria-label': win.title,
        'aria-pressed': String(isActive)
      },
      `<span class="mc-ic">${ic(win.icon, 18)}</span>` +
        (win.badge > 0 ? `<span class="mc-badge">${Math.min(99, win.badge)}</span>` : '')
    );

    btn.onclick = () => {
      const curActive = windowManager.getSnapshot().activeMobileSheetId;
      if (curActive === id) {
        windowManager.setActiveMobileSheet(null);
        return;
      }
      const curWin = windowManager.getWindow(id);
      if (!curWin.open) {
        windowManager.setWindowOpen(id, true);
      }
      if (curWin.edgeDocked) {
        windowManager.setEdgeExpanded(id, true);
      }
      windowManager.setActiveMobileSheet(id);
    };
    barEl.appendChild(btn);
  }
}

function attachSwipeDownToClose(signal?: AbortSignal): void {
  let startY = 0;
  let trackingId: string | null = null;
  let sheetPanel: HTMLElement | null = null;

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (window.innerWidth > 768) return;
      const activeId = windowManager.getSnapshot().activeMobileSheetId;
      if (!activeId) return;
      const tgt = e.target as HTMLElement | null;
      const head = tgt?.closest<HTMLElement>('.nb-panel.nb-as-mobile-sheet .nb-panel-head');
      if (!head || tgt?.closest('button,input,select,textarea,a')) return;
      sheetPanel = head.closest<HTMLElement>('.nb-panel.nb-as-mobile-sheet');
      if (!sheetPanel) return;
      trackingId = activeId;
      startY = e.clientY;
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'pointermove',
    (e) => {
      if (!trackingId || !sheetPanel) return;
      const dy = Math.max(0, e.clientY - startY);
      if (dy > 6) {
        sheetPanel.style.transform = `translate3d(0, ${Math.round(dy)}px, 0)`;
      }
    },
    { passive: true, signal }
  );

  const endSwipe = (e: PointerEvent) => {
    if (!trackingId || !sheetPanel) return;
    const dy = e.clientY - startY;
    sheetPanel.style.transform = '';
    if (dy > 75) {
      closeSheet();
    }
    trackingId = null;
    sheetPanel = null;
  };
  window.addEventListener('pointerup', endSwipe, { signal });
  window.addEventListener('pointercancel', endSwipe, { signal });
}

export function initMobileSheetBar(signal?: AbortSignal): void {
  destroyMobileSheetBar();

  backdropEl = el('div', { id: 'nb-mobile-sheet-backdrop', 'aria-hidden': 'true' });
  backdropEl.onclick = closeSheet;
  document.body.appendChild(backdropEl);

  barEl = el('nav', {
    id: 'nb-mobile-dock',
    dir: 'rtl',
    role: 'navigation',
    'aria-label': 'شريط لوحات الهاتف'
  });
  document.body.appendChild(barEl);

  unsubWm = windowManager.subscribe(() => {
    renderMobileDock();
  });

  window.addEventListener(
    'resize',
    () => {
      if (window.innerWidth > 768 && windowManager.getSnapshot().activeMobileSheetId) {
        windowManager.setActiveMobileSheet(null);
      }
      renderMobileDock();
    },
    { signal }
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && windowManager.getSnapshot().activeMobileSheetId) {
        closeSheet();
      }
    },
    { capture: true, signal }
  );

  attachSwipeDownToClose(signal);
  renderMobileDock();

  signal?.addEventListener('abort', destroyMobileSheetBar, { once: true });
}

export function destroyMobileSheetBar(): void {
  if (unsubWm) {
    unsubWm();
    unsubWm = null;
  }
  if (barEl) {
    barEl.remove();
    barEl = null;
  }
  if (backdropEl) {
    backdropEl.remove();
    backdropEl = null;
  }
  const activePanel = $('.nb-panel.nb-as-mobile-sheet');
  if (activePanel) activePanel.classList.remove('nb-as-mobile-sheet');
}
