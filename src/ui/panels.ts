import { $, el, isTyping, modalOpen, toast } from '../core/dom';
import { syncEdgeDock } from '../core/edge-dock';
import { ic } from '../core/icons';
import {
  closePanelOverflowMenu,
  openPanelOverflowMenu,
  startUnifiedDrag,
  startUnifiedResize
} from '../core/panel-interaction';
import { focusCanvas } from '../core/scene';
import { hooks } from '../core/state';
import { saveUi, uiPrefs } from '../core/storage';
import {
  computeDefaultLayout,
  resolveRectWithAnchorAndClamp,
  windowManager
} from '../core/window-manager';
import { buildFonts } from '../features/fonts-panel';
import { buildLayers } from '../features/layers-panel';
import { buildMainBar } from '../features/main-bar';
import { buildProps } from '../features/props-panel';
import { buildToolbar, toolCfg } from '../features/tools';
import { ROOM_LAYOUT, ROOM_LAYOUT_RESET_EVENT, readRoomLayout, writeRoomLayout } from '../core/room-layout';
import type { DockSide, PanelDef, PanelLayout } from '../types/board';

export const PANEL_DEFS: PanelDef[] = [
  { id: 'main', title: 'Nagy Space', icon: 'logo', desc: 'الشريط الرئيسي', noClose: true, minW: 260, minH: 44, build: buildMainBar },
  { id: 'toolbar', title: 'الأدوات', icon: 'shapes', desc: 'أدوات الرسم والكتابة', minW: 64, minH: 70, build: buildToolbar, orient: true },
  { id: 'props', title: 'الخصائص', icon: 'sliders', desc: 'الألوان، الحد، الحواف، الأسهم، النص، الترتيب والمحاذاة', minW: 96, minH: 140, build: buildProps },
  { id: 'layers', title: 'الطبقات', icon: 'layers', desc: 'قائمة عناصر السبورة', minW: 210, minH: 140, build: buildLayers },
  { id: 'fonts', title: 'الخطوط العربية', icon: 'type', desc: 'خطوط Google العربية للنص', minW: 210, minH: 110, build: buildFonts }
];

export const panelDef = (id: string): PanelDef | undefined => PANEL_DEFS.find((d) => d.id === id);

const toolbarHW = (): number => Math.min(innerWidth - 28, toolCfg.filter((c) => !c.hidden).length * 41 + 16);
const isMobileViewport = (): boolean => innerWidth <= 768;

export function getL(id: string): PanelLayout {
  return windowManager.getWindow(id);
}

const panelObservers: ResizeObserver[] = [];
// Side-panel hosts: props/layers/fonts render directly into side tabs (no DOM move).
const sideHosts = new Map<string, Set<HTMLElement>>();
export function registerSideHost(id:string, host:HTMLElement|null):()=>void{
  if(!host) return ()=>{};
  let set=sideHosts.get(id); if(!set){set=new Set();sideHosts.set(id,set);}
  set.add(host); rebuild(id);
  return ()=>{ set!.delete(host); };
}
export function openSideTab(tab:string):void{ window.dispatchEvent(new CustomEvent('nb-open-side-tab',{detail:tab})); }

const hostCleanups: (() => void)[] = [];
let unsubWmPanels: (() => void) | null = null;
let studentPanelsLockedHidden = false;

function syncTabStripForDomPanel(p: HTMLElement, id: string): void {
  const strip = p.querySelector<HTMLElement>(':scope > .nb-tab-strip');
  if (!strip) return;
  const snap = windowManager.getSnapshot();
  const win = snap.windows[id];
  if (!win || !win.tabGroupId || win.tabGroupTabs.length <= 1) {
    strip.innerHTML = '';
    strip.style.display = 'none';
    return;
  }
  const grp = snap.tabGroups[win.tabGroupId];
  if (!grp || grp.tabs.length <= 1) {
    strip.innerHTML = '';
    strip.style.display = 'none';
    return;
  }
  strip.style.display = 'flex';
  strip.innerHTML = '';
  for (const tid of grp.tabs) {
    const tw = snap.windows[tid];
    if (!tw) continue;
    const isActive = grp.activeTab === tid;
    const btn = el(
      'button',
      {
        type: 'button',
        class: 'nb-tab-chip' + (isActive ? ' on' : ''),
        role: 'tab',
        'aria-selected': String(isActive),
        'data-tab-id': tid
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

export function createPanel(def: PanelDef): HTMLElement {
  const p = el('section', {
    class: 'nb-panel',
    id: 'panel-' + def.id,
    'data-id': def.id,
    role: 'region',
    'aria-label': def.title
  });
  const head =
    def.id === 'main'
      ? ''
      : `<header class="nb-panel-head">
      <span class="nb-grip">${ic('grip', 14)}</span><span class="nb-head-ic">${ic(def.icon, 15)}</span>
      <span class="nb-title">${def.title}</span>
      <span class="nb-head-actions">
        ${def.orient ? `<button type="button" class="nb-hbtn" data-act="orient" data-tip="تبديل الاتجاه أفقي / عمودي" aria-label="تبديل اتجاه شريط الأدوات">${ic('orient', 14)}</button>` : ''}
        <button type="button" class="nb-hbtn" data-act="edge" data-tip="تصغير للحافة / تثبيت" aria-label="تصغير للحافة">${ic('panelEdge', 14)}</button>
        <button type="button" class="nb-hbtn" data-act="more" data-tip="المزيد من خيارات اللوحة" aria-label="خيارات اللوحة">${ic('moreVertical', 14)}</button>
        ${def.noClose ? '' : `<button type="button" class="nb-hbtn" data-act="close" data-tip="إخفاء" aria-label="إخفاء ${def.title}">${ic('x', 14)}</button>`}
      </span></header>
      <div class="nb-tab-strip" role="tablist" style="display:none"></div>`;

  p.innerHTML =
    head +
    `<div class="nb-panel-body"></div><div class="nb-size"></div>` +
    ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => `<div class="nb-rz nb-rz-${d}" data-dir="${d}"></div>`).join('');
  $('#nb-ui')?.appendChild(p);

  const unregHost = windowManager.registerHostActions(def.id, {
    isOpen: () => (def.noClose ? true : uiPrefs.panels[def.id] !== false),
    isAvailable: () => true,
    setOpen: (open) => {
      if (def.noClose && !open) return;
      uiPrefs.panels[def.id] = open;
      saveUi();
      applyPanelVisibility();
      if (open && (def.id === 'layers' || def.id === 'props' || def.id === 'fonts')) {
        rebuild(def.id);
      }
    },
    getElement: () => document.getElementById('panel-' + def.id),
    rebuild: (listOnly) => rebuild(def.id, listOnly)
  });
  hostCleanups.push(unregHost);

  p.addEventListener(
    'pointerdown',
    () => {
      const z = windowManager.focusWindow(def.id);
      p.style.zIndex = String(z);
    },
    true
  );

  p.querySelectorAll<HTMLButtonElement>('.nb-hbtn').forEach((b) => {
    b.onclick = () => {
      const a = b.dataset.act;
      if (a === 'close') {
        windowManager.setWindowOpen(def.id, false);
        toast('يمكنك إظهار اللوحة من إعدادات الواجهة أو Ctrl+K');
      } else if (a === 'edge') {
        const docked = windowManager.toggleEdgeDock(def.id);
        toast(docked ? 'تم تصغير اللوحة إلى حافة الشاشة' : 'تم تثبيت اللوحة مفتوحة');
      } else if (a === 'more') {
        openPanelOverflowMenu(def.id, b, {
          onTogglePin: () => togglePin(def.id),
          onToggleCollapse: () => toggleCollapse(def.id),
          onUnedge: () => {
            windowManager.unedgePanel(def.id);
            toast('تم تثبيت اللوحة مفتوحة');
          },
          onDetachTab: () => {
            windowManager.detachFromTabGroup(def.id, true);
            toast('تم فصل اللوحة عن مجموعة التبويبات');
          },
          onReset: () => {
            windowManager.updateWindowLayout(def.id, computeDefaultLayout(def.id), {
              immediatePersist: true,
              clearPreset: true
            });
            windowManager.setEdgeExpanded(def.id, false);
            applyLayout(def.id);
            toast('تمت إعادة تعيين موضع اللوحة', 'ok');
          }
        });
      } else if (a === 'orient') {
        toggleOrient(def.id);
      }
    };
  });

  p.addEventListener('pointerdown', (e) => {
    if (p.classList.contains('nb-as-mobile-sheet')) return;
    const t = e.target as Element | null;
    const rz = t?.closest<HTMLElement>('.nb-rz');
    if (rz && rz.dataset.dir) {
      startResize(p, rz.dataset.dir, e, rz);
      return;
    }
    const handle = t?.closest<HTMLElement>('.nb-panel-head, .nb-drag');
    if (handle && !t?.closest('button,input,select,textarea,a')) {
      startDrag(p, e, handle);
    }
  });

  const hd = p.querySelector<HTMLElement>('.nb-panel-head');
  if (hd) {
    hd.addEventListener('dblclick', (e) => {
      if (!(e.target as Element | null)?.closest('button')) toggleCollapse(def.id);
    });
  }

  if (def.id === 'toolbar') {
    p.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openPanelOverflowMenu(def.id, p, {
        onTogglePin: () => togglePin(def.id),
        onToggleCollapse: () => toggleCollapse(def.id),
        onUnedge: () => {
          windowManager.unedgePanel(def.id);
          toast('تم تثبيت اللوحة مفتوحة');
        },
        onDetachTab: () => {
          windowManager.detachFromTabGroup(def.id, true);
          toast('تم فصل اللوحة عن مجموعة التبويبات');
        },
        onReset: () => {
          windowManager.updateWindowLayout(def.id, computeDefaultLayout(def.id), {
            immediatePersist: true,
            clearPreset: true
          });
          windowManager.setEdgeExpanded(def.id, false);
          applyLayout(def.id);
          toast('تمت إعادة تعيين موضع اللوحة', 'ok');
        }
      });
    });
  }

  if (def.id === 'main') {
    const ro = new ResizeObserver(() => {
      applyLayout('toolbar');
    });
    ro.observe(p);
    panelObservers.push(ro);
  }

  return p;
}

export function destroyPanels(): void {
  closePanelOverflowMenu();
  if (unsubWmPanels) {
    unsubWmPanels();
    unsubWmPanels = null;
  }
  while (hostCleanups.length) {
    try {
      hostCleanups.pop()?.();
    } catch {}
  }
  while (panelObservers.length) {
    panelObservers.pop()?.disconnect();
  }
  const ui = $('#nb-ui');
  if (ui) ui.innerHTML = '';
  const hint = $('#nb-dock-hint');
  if (hint) hint.style.display = 'none';
}

export function rebuild(id: string, listOnly?: boolean): void {
  const def = panelDef(id);
  if (!def) return;
  const hosts = sideHosts.get(id);
  if (hosts && hosts.size) { hosts.forEach(h=>{ if(h.isConnected) def.build(h, listOnly); }); return; }
  const p = document.getElementById('panel-' + id);
  const body = p?.querySelector<HTMLElement>('.nb-panel-body');
  if (!p || !body) return;
  def.build(body, listOnly);
}

export function applyLayout(id: string): void {
  const p = document.getElementById('panel-' + id);
  const def = panelDef(id);
  if (!p || !def) return;

  const snap = windowManager.getSnapshot();
  const win = snap.windows[id] || windowManager.getWindow(id);
  const mobile = isMobileViewport();
  const isSheet = mobile && snap.activeMobileSheetId === id;
  const maxW = Math.max(def.minW, innerWidth - (mobile ? 8 : 0));

  let rawW = win.w || 240;
  if (id === 'main' && win.autoW) {
    rawW = mobile ? Math.max(260, innerWidth - 8) : innerWidth; // top bar fills width
  }
  const effectiveMinW = Math.min(def.minW, innerWidth - 8);
  let w = Math.max(effectiveMinW, Math.min(rawW, maxW));

  const resolved = resolveRectWithAnchorAndClamp(win, innerWidth, innerHeight, true);
  let x = resolved.x;
  let y = resolved.y;
  let hh = id === 'main' ? null : resolved.h;
  let toolbarFlush = false;

  if (win.autoH) {
    if (id === 'props' && win.dock === 'right') {
      y = mobile ? 52 : 0;
      hh = mobile ? Math.min(460, innerHeight - 64) : innerHeight;
    }
    if (id === 'toolbar' && win.dock === 'left') {
      const mp = document.getElementById('panel-main');
      const mainWin = snap.windows.main;
      const mainVisible = Boolean(
        mp && mp.style.display !== 'none' && (!mainWin?.edgeDocked || mainWin?.edgeExpanded)
      );
      const mainUnderTopLeft = Boolean(mainVisible && mp && mp.offsetLeft < 72 && mp.offsetTop < 56);
      if (!mobile && mainUnderTopLeft && w <= 72 && !win.edgeDocked && !win.collapsed) {
        const mainH = mp!.offsetHeight || 44;
        y = mp!.offsetTop + mainH;
        hh = Math.max(def.minH, innerHeight - y);
        toolbarFlush = true;
      } else {
        const mBottom = mainUnderTopLeft && mp ? mp.offsetTop + mp.offsetHeight + 4 : 8;
        y = Math.max(mainVisible ? 48 : 8, mBottom);
        hh = Math.max(def.minH, innerHeight - y - (mobile ? 64 : 0));
      }
    }
  }
  if (win.dock === 'left' || (Array.isArray(win.dock) && win.dock.includes('left'))) x = mobile ? 4 : 0;
  if (win.dock === 'top' || (Array.isArray(win.dock) && win.dock.includes('top'))) y = mobile ? 4 : 0;
  if (win.dock === 'right' || (Array.isArray(win.dock) && win.dock.includes('right'))) x = innerWidth - w;
  if (win.dock === 'bottom' || (Array.isArray(win.dock) && win.dock.includes('bottom'))) {
    y = innerHeight - (hh || p.offsetHeight || 60);
  }

  x = Math.max(mobile ? 4 : 0, Math.min(Math.max(0, innerWidth - Math.min(w, innerWidth)), x));
  y = Math.max(mobile ? 4 : 0, Math.min(Math.max(0, innerHeight - 40), y));
  const clampedH = hh ? Math.min(hh, Math.max(def.minH, innerHeight - y - (mobile ? 8 : 0))) : null;

  p.classList.toggle('nb-as-mobile-sheet', isSheet);
  p.classList.toggle('nb-toolbar-flush', toolbarFlush && !isSheet);
  if (isSheet) {
    p.style.left = '';
    p.style.top = '';
    p.style.width = '';
    p.style.height = '';
  } else {
    p.style.left = x + 'px';
    p.style.top = y + 'px';
    p.style.width = w + 'px';
    p.style.height = id !== 'main' && clampedH && !win.collapsed ? clampedH + 'px' : '';
  }

  p.style.zIndex = String(win.zIndex);
  p.classList.toggle('pinned', !!win.pinned);
  p.classList.toggle('collapsed', !!win.collapsed && !isSheet);
  p.classList.toggle('edge-docked', !!win.edgeDocked && !isSheet);
  p.classList.toggle('edge-expanded', !!win.edgeDocked && !!win.edgeExpanded && !isSheet);

  const edgeBtn = p.querySelector<HTMLButtonElement>('.nb-hbtn[data-act="edge"], #nb-btn-main-edge');
  if (edgeBtn) {
    edgeBtn.innerHTML = ic(win.edgeDocked ? 'panelRestore' : 'panelEdge', id === 'main' ? 16 : 14);
    edgeBtn.setAttribute('data-tip', win.edgeDocked ? 'تثبيت مفتوحة (إلغاء تصغير الحافة)' : 'تصغير للحافة');
    edgeBtn.classList.toggle('on', Boolean(win.edgeDocked));
  }

  (['left', 'right', 'top', 'bottom'] as DockSide[]).forEach((d) =>
    p.classList.toggle('dock-' + d, win.dock === d || (Array.isArray(win.dock) && win.dock.includes(d)))
  );
  syncTabStripForDomPanel(p, id);
}

export function applyAllLayouts(): void {
  PANEL_DEFS.forEach((d) => applyLayout(d.id));
  applyPanelVisibility();
}

export function toggleCollapse(id: string): void {
  const cur = windowManager.getWindow(id);
  windowManager.updateWindowLayout(id, { collapsed: !cur.collapsed }, { immediatePersist: true, updateAnchor: false });
}

export function togglePin(id: string): void {
  const cur = windowManager.getWindow(id);
  const next = !cur.pinned;
  windowManager.updateWindowLayout(id, { pinned: next }, { immediatePersist: true, updateAnchor: false });
  toast(next ? 'تم قفل اللوحة في مكانها' : 'اللوحة حرة الحركة الآن');
}

export function toggleOrient(id: string): void {
  const win = windowManager.getWindow(id);
  const p = document.getElementById('panel-' + id);
  if (!p) return;
  const horizontal = p.offsetWidth > p.offsetHeight;
  let nextW: number;
  let nextX = win.x;
  let nextY = win.y;
  if (horizontal) {
    nextW = isMobileViewport() ? 52 : 60;
    nextX = Math.min(win.x, innerWidth - nextW);
    nextY = Math.max(0, Math.min(win.y, innerHeight - 560));
  } else {
    nextW = toolbarHW();
    nextX = Math.max(0, Math.min(win.x, innerWidth - nextW));
  }
  windowManager.updateWindowLayout(
    id,
    {
      w: nextW,
      h: null,
      x: nextX,
      y: nextY,
      dock: null,
      autoH: horizontal ? win.autoH : false
    },
    { immediatePersist: true, clearPreset: true }
  );
}

function startDrag(p: HTMLElement, e: PointerEvent, captureEl: HTMLElement = p): void {
  const id = p.dataset.id!;
  const def = panelDef(id);
  if (!def) return;
  const curWin = windowManager.getWindow(id);
  startUnifiedDrag({
    panelEl: p,
    panelId: id,
    captureEl,
    event: e,
    fixedEdgeSide: id === 'main' ? 'top' : id === 'toolbar' ? 'left' : id === 'props' ? 'right' : null,
    allowScreenDock: true,
    allowTabDrop: id !== 'main' && id !== 'toolbar',
    onFinish: (res) => {
      windowManager.updateWindowLayout(
        id,
        {
          x: res.x,
          y: res.y,
          dock: res.dock,
          edgeSide: res.edgeSide,
          edgeAnchor: res.edgeAnchor,
          autoH: res.dock === 'left' || res.dock === 'right' ? curWin.autoH : false
        },
        { immediatePersist: true, clearPreset: true }
      );
      if (id === 'main') applyLayout('toolbar');
      if (res.dock && !res.tabTargetId && e.type === 'pointerup') {
        toast('تم تثبيت اللوحة على الحافة (Docked)');
      }
    }
  });
}

function startResize(p: HTMLElement, dir: string, e: PointerEvent, captureEl: HTMLElement = p): void {
  const id = p.dataset.id!;
  const def = panelDef(id);
  if (!def) return;
  const curWin = windowManager.getWindow(id);
  startUnifiedResize({
    panelEl: p,
    panelId: id,
    dir,
    captureEl,
    event: e,
    minW: def.minW,
    minH: def.minH,
    fixedEdgeSide: id === 'main' ? 'top' : id === 'toolbar' ? 'left' : id === 'props' ? 'right' : null,
    onFinish: (res) => {
      let nextDock = curWin.dock ?? null;
      if (nextDock === 'right' && Math.abs(res.x + res.w - innerWidth) > 2) nextDock = null;
      if (nextDock === 'left' && res.x > 2) nextDock = null;
      windowManager.updateWindowLayout(
        id,
        {
          x: res.x,
          y: res.y,
          w: res.w,
          autoW: false,
          ...(res.vert ? { h: res.h, autoH: false } : {}),
          dock: nextDock,
          edgeSide: res.edgeSide,
          edgeAnchor: res.edgeAnchor
        },
        { immediatePersist: true, clearPreset: true }
      );
      applyLayout(id);
    }
  });
}

export function isStudentReadOnlyPanelLocked(): boolean {
  return studentPanelsLockedHidden;
}

export function setStudentReadOnlyPanelCollapse(
  locked: boolean,
  opts: { reopen?: boolean } = {}
): void {
  const nextLocked = Boolean(locked);
  const wasLocked = studentPanelsLockedHidden;
  studentPanelsLockedHidden = nextLocked;
  windowManager.setStudentReadOnlyLocked(nextLocked);

  if (nextLocked) {
    applyPanelVisibility();
    syncEdgeDock();
    return;
  }

  if (wasLocked && opts.reopen !== false) {
    uiPrefs.panels.toolbar = true;
    uiPrefs.panels.props = true;
    saveUi();
    applyPanelVisibility();
    rebuild('toolbar');
    rebuild('props');
    applyLayout('toolbar');
    applyLayout('props');
  } else {
    applyPanelVisibility();
  }
  syncEdgeDock();
}

export function applyPanelVisibility(): void {
  const snap = windowManager.getSnapshot();
  const mobile = isMobileViewport();
  PANEL_DEFS.forEach((d) => {
    const p = document.getElementById('panel-' + d.id);
    if (!p) return;
    const win = snap.windows[d.id];
    const lockedByStudentReadOnly =
      studentPanelsLockedHidden && (d.id === 'toolbar' || d.id === 'props');
    const hiddenByUser = uiPrefs.panels[d.id] === false && !d.noClose;
    const hiddenByTab = Boolean(win?.hiddenByTabGroup);
    const isSheet = mobile && snap.activeMobileSheetId === d.id;
    const shouldHide = lockedByStudentReadOnly || hiddenByUser || hiddenByTab || d.id==='props' || d.id==='layers' || d.id==='fonts';
    p.style.display = shouldHide && !isSheet ? 'none' : '';
  });
  hooks.refreshLayersBtn();
}

export function applyDefUI(): void {
  document.body.classList.toggle('nb-hide-def-toolbar', uiPrefs.defUI.toolbar === false);
  document.body.classList.toggle('nb-hide-def-props', uiPrefs.defUI.props === false);
  document.body.classList.toggle('nb-hide-def-footer', uiPrefs.defUI.footer === false);
}

export function initPanelUiEvents(signal?: AbortSignal): void {
  if (unsubWmPanels) unsubWmPanels();
  unsubWmPanels = windowManager.subscribe(() => {
    PANEL_DEFS.forEach((d) => applyLayout(d.id));
    applyPanelVisibility();
    syncEdgeDock();
  });

  $('#nb-ui')?.addEventListener(
    'keydown',
    (e) => {
      if (isTyping(e.target)) e.stopPropagation();
    },
    { signal }
  );
  $('#nb-modal-wrap')?.addEventListener('keydown', (e) => e.stopPropagation(), { signal });
  $('#nb-ui')?.addEventListener(
    'click',
    (e) => {
      const t = e.target as Element | null;
      if (t?.closest('button') && !isTyping(document.activeElement) && !modalOpen() && !hooks.libOpen()) {
        setTimeout(() => {
          if (!isTyping(document.activeElement) && !modalOpen() && !hooks.libOpen()) focusCanvas();
        }, 0);
      }
    },
    { signal }
  );

  signal?.addEventListener(
    'abort',
    () => {
      if (unsubWmPanels) {
        unsubWmPanels();
        unsubWmPanels = null;
      }
    },
    { once: true }
  );
}

// Local (non-live) side panel: props/layers/fonts/settings as tabs. Library stays floating.
export function createLocalSidePanel(signal?: AbortSignal): void {
  if (document.getElementById('nb-side-panel')) return;
  const tabs: Array<[string,string,string]> = [
    ['properties','الخصائص','sliders'],['layers','الطبقات','layers'],['fonts','الخطوط','type'],['settings','الإعدادات','settings']
  ];
  const root = el('aside',{id:'nb-side-panel',class:'nb-side-panel',dir:'rtl','aria-label':'اللوحة الجانبية'});
  const head = el('div',{class:'nb-side-head'},'<span>اللوحة الجانبية</span>');
  // docked right by default; vertical header drag stretches (bottom anchored,
  // up to full height top:0), pulling left detaches to floating, drop at right re-docks
  const applyDock=(top:number,h:number)=>{
    root.classList.remove('nb-side-floating');
    Object.assign(root.style,{left:'auto',right:'6px',top:top+'px',height:h+'px'});
    writeRoomLayout('local','dock',JSON.stringify({top:Math.round(top),h:Math.round(h)}));
  };
  const applyFloat=(c:{x:number;y:number;w:number;h:number})=>{
    root.classList.add('nb-side-floating');
    Object.assign(root.style,{left:c.x+'px',top:c.y+'px',right:'auto',width:c.w+'px',height:c.h+'px'});
  };
  try{ const dw=readRoomLayout('local','dockw'); if(dw) root.style.width=`min(${dw}px,calc(100vw - 88px))`;
    const dg=readRoomLayout('local','dock');
    if(dg){ const g=JSON.parse(dg); const top=Math.min(Math.max(0,g.top),Math.max(0,innerHeight-180));
      Object.assign(root.style,{right:'6px',top:top+'px',height:Math.max(180,Math.min(g.h,innerHeight-top))+'px'}); }
    const v=readRoomLayout('local','float');
    if(v){ const f=JSON.parse(v); applyFloat({x:Math.min(Math.max(0,f.x),Math.max(0,innerWidth-f.w)),
      y:Math.min(Math.max(0,f.y),Math.max(0,innerHeight-f.h)),w:f.w,h:f.h}); } }catch{}
  head.addEventListener('pointerdown',(e:PointerEvent)=>{
    if((e.target as Element)?.closest('button')) return;
    const r=root.getBoundingClientRect();
    const start={px:e.clientX,py:e.clientY,x:r.left,y:r.top,w:r.width,h:r.height};
    let cur={x:start.x,y:start.y,w:start.w,h:start.h}; let moved=false;
    let mode:'dock'|'float'=root.classList.contains('nb-side-floating')?'float':'dock';
    const move=(ev:PointerEvent)=>{ const dx=ev.clientX-start.px,dy=ev.clientY-start.py;
      if(!moved&&Math.hypot(dx,dy)<4)return; moved=true;
      if(mode==='dock'&&dx<-48) mode='float';
      if(mode==='dock'){ const bottom=start.y+start.h;
        const top=Math.min(Math.max(0,start.y+dy),Math.max(0,innerHeight-180));
        applyDock(top,Math.max(180,bottom-top)); }
      else { cur={...cur,x:Math.min(Math.max(0,start.x+dx),Math.max(0,innerWidth-cur.w)),
        y:Math.min(Math.max(0,start.y+dy),Math.max(0,innerHeight-cur.h))};
        applyFloat(cur); } };
    const up=()=>{ removeEventListener('pointermove',move); removeEventListener('pointerup',up);
      removeEventListener('pointercancel',up);
      if(!moved||mode==='dock')return;
      if(cur.x+cur.w>=innerWidth-28){ applyDock(cur.y,Math.max(180,innerHeight-cur.y));
        writeRoomLayout('local','float',null); }
      else writeRoomLayout('local','float',JSON.stringify(cur)); };
    addEventListener('pointermove',move); addEventListener('pointerup',up); addEventListener('pointercancel',up);
  });
  const minBtn = el('button',{type:'button',class:'nb-hbtn','aria-label':'تصغير اللوحة لأقرب حافة','data-tip':'تصغير لأقرب حافة'},ic('panelEdge',14));
  minBtn.onclick=()=>{
    const r=root.getBoundingClientRect();
    const d={left:r.left,right:innerWidth-r.right,top:r.top,bottom:innerHeight-r.bottom};
    const side=Object.entries(d).sort((a,b)=>a[1]-b[1])[0][0];
    root.classList.add('hidden');
    document.getElementById('nb-side-min-btn')?.remove();
    const b=el('button',{type:'button',id:'nb-side-min-btn',class:`nb-edge-btn nb-edge-${side} nb-side-min-btn`,'aria-label':'فتح اللوحة الجانبية','data-tip':'اللوحة الجانبية — فتح'},
      `<span class="eb-ic">${ic('sliders',16)}</span>`);
    b.onclick=()=>{ b.remove(); root.classList.remove('hidden'); };
    document.body.appendChild(b);
  };
  const close = el('button',{type:'button',class:'nb-hbtn','aria-label':'إغلاق اللوحة الجانبية'},ic('x',14));
  close.onclick=()=>{root.classList.add('hidden');};
  head.appendChild(minBtn); head.appendChild(close); root.appendChild(head);
  // resize handles: docked w=width, n=top stretch (bottom anchored), s=height; floating all dirs clamped
  ['n','s','w','nw','sw'].forEach((dir)=>{
    const rz=el('div',{class:`nb-rz nb-rz-${dir}`,'data-dir':dir});
    rz.addEventListener('pointerdown',(e:PointerEvent)=>{
      e.preventDefault(); e.stopPropagation();
      const r=root.getBoundingClientRect();
      const start={px:e.clientX,py:e.clientY,x:r.left,y:r.top,w:r.width,h:r.height};
      const floating=root.classList.contains('nb-side-floating');
      const bottom=start.y+start.h; let curW=start.w;
      const move=(ev:PointerEvent)=>{
        const dx=ev.clientX-start.px, dy=ev.clientY-start.py;
        let {x,y,w,h}=start;
        if(dir.includes('w')){ w=Math.max(ROOM_LAYOUT.dockMinW,Math.min(ROOM_LAYOUT.dockMaxW,start.w-dx)); x=start.x+(start.w-w); }
        if(dir.includes('s')) h=Math.max(180,Math.min(innerHeight-start.y,start.h+dy));
        if(dir.includes('n')){ y=Math.min(Math.max(0,start.y+dy),Math.max(0,bottom-180)); h=Math.max(180,bottom-y); }
        curW=w;
        if(floating) applyFloat({x,y,w,h});
        else { root.style.width=`min(${w}px,calc(100vw - 88px))`; applyDock(y,h); }
      };
      const up=()=>{ removeEventListener('pointermove',move); removeEventListener('pointerup',up);
        removeEventListener('pointercancel',up);
        const r2=root.getBoundingClientRect();
        if(root.classList.contains('nb-side-floating'))
          writeRoomLayout('local','float',JSON.stringify({x:r2.left,y:r2.top,w:r2.width,h:r2.height}));
        else writeRoomLayout('local','dockw',String(Math.round(curW))); };
      addEventListener('pointermove',move); addEventListener('pointerup',up); addEventListener('pointercancel',up);
    });
    root.appendChild(rz);
  });
  const grip=el('div',{class:'nb-dock-resize','aria-label':'تغيير عرض اللوحة الجانبية','data-tip':'اسحب لتغيير عرض اللوحة'});
  grip.addEventListener('pointerdown',(e:PointerEvent)=>{ e.preventDefault(); e.stopPropagation();
    const r=root.getBoundingClientRect(); const sx=e.clientX, sw=r.width; let curW=sw;
    const move=(ev:PointerEvent)=>{ curW=Math.max(ROOM_LAYOUT.dockMinW,Math.min(ROOM_LAYOUT.dockMaxW,innerWidth-ROOM_LAYOUT.toolbarW-24,sw-(ev.clientX-sx)));
      root.style.width=`min(${curW}px,calc(100vw - 88px))`; };
    const up=()=>{ removeEventListener('pointermove',move); removeEventListener('pointerup',up);
      writeRoomLayout('local','dockw',String(Math.round(curW))); };
    addEventListener('pointermove',move); addEventListener('pointerup',up); });
  root.appendChild(grip);
  window.addEventListener(ROOM_LAYOUT_RESET_EVENT,()=>{ root.classList.remove('nb-side-floating','hidden');
    root.removeAttribute('style'); document.getElementById('nb-side-min-btn')?.remove(); },{signal});
  const strip = el('div',{class:'nb-side-tabs',role:'tablist'});
  strip.addEventListener('wheel',(e:WheelEvent)=>{ if(Math.abs(e.deltaY)>Math.abs(e.deltaX)) strip.scrollLeft-=e.deltaY; },{passive:true});
  const bodies = new Map<string,HTMLElement>(); const btns=new Map<string,HTMLButtonElement>();
  const select=(id:string)=>{
    root.classList.remove('hidden');
    tabs.forEach(([tid])=>{ bodies.get(tid)!.style.display = tid===id?'':'none'; btns.get(tid)!.classList.toggle('on',tid===id); });
    if(id==='properties') rebuild('props'); if(id==='layers') rebuild('layers'); if(id==='fonts') rebuild('fonts');
    if(id==='settings' && !bodies.get(id)!.dataset.built){ bodies.get(id)!.dataset.built='1';
      void import('../features/settings-modal').then(m=>m.renderSettingsTabs(bodies.get(id)!,'panels')); }
  };
  tabs.forEach(([id,label,icon])=>{
    const b=el('button',{type:'button',class:'nb-side-tab',role:'tab'},ic(icon,14)+`<span>${label}</span>`) as HTMLButtonElement;
    b.onclick=()=>select(id); btns.set(id,b); strip.appendChild(b);
    const body=el('div',{class:'nb-side-body nb-panel-body','data-side-host':id}); bodies.set(id,body);
  });
  root.appendChild(strip); tabs.forEach(([id])=>root.appendChild(bodies.get(id)!));
  document.getElementById('nb-ui')?.appendChild(root);
  registerSideHost('props',bodies.get('properties')!);
  registerSideHost('layers',bodies.get('layers')!);
  registerSideHost('fonts',bodies.get('fonts')!);
  const onOpen=(e:Event)=>select(String((e as CustomEvent).detail||'properties'));
  window.addEventListener('nb-open-side-tab',onOpen,{signal});
  select('properties');
}
