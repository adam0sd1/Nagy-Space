import { $, el, nbCloseModal, nbModal, toast } from './dom';
import { applyFonts } from './fonts';
import { applyBg, bump, scheduleRtl, syncGrid } from './scene';
import {
  api,
  classroomRuntime,
  hooks,
  propsSig,
  registerHooks,
  selSnap,
  setApi,
  setClassroomRuntime,
  setLastAppState,
  setLastElements,
  setPropsSig,
  setSelSnap
} from './state';
import {
  cancelSaveRegs,
  htmlReg,
  idb,
  mdReg,
  resetRegistries,
  saveRegs,
  saveUi,
  setBoardKey,
  setHtmlReg,
  setMdReg,
  store,
  uiPrefs
} from './storage';
import { destroyEdgeDock, initEdgeDockListeners } from './edge-dock';
import { windowManager } from './window-manager';
import { autosave, cancelAutosave, exportPng, initBoardIO, loadNboardText, saveNboard } from '../features/board-io';
import { destroyBoardRecorder, refreshRecordBtn, toggleBoardRecording } from '../features/board-recorder';
import {
  animResync,
  animSync,
  clearAnimNodes,
  destroyBorderDynamics,
  initBorderDynamicsListeners,
  toggleAllAnim
} from '../features/border-dynamics';
import {
  clearBrushNodes,
  destroyBrushEngine,
  scheduleCommitNewBrushStrokes,
  seedKnownFreedrawIds,
  syncBrushLayer
} from '../features/brush-tips';
import { clearEmbedLayers, syncEmbedLayers } from '../features/embed-layers';
import { closePop, initFontsPanelListeners } from '../features/fonts-panel';
import { scheduleLayers } from '../features/layers-panel';
import {
  clampLibraryWinOnResize,
  closeLibraryWin,
  destroyLibraryWin,
  handleExcalLibraryChange,
  initLibraryListeners,
  libOpen,
  openLibraryWin,
  refreshLibBtn,
  refreshLibSelBadge,
  saveSelectionToLibrary,
  toggleLibraryWin
} from '../features/library';
import { initMainBarListeners, refreshLayersBtn, refreshStatus, setMainBarExitHandler } from '../features/main-bar';
import { destroyCommandPalette, initCommandPalette } from '../features/command-palette';
import { destroyMobileSheetBar, initMobileSheetBar } from '../features/mobile-sheet';
import { initMdScrollListener, mdToolAction, openEmbedDialog, openMdEditor, renderEmbeddable } from '../features/md-studio';
import { resetPdfRegistry, syncPdfOverlayHud } from '../features/pdf-viewer';
import { initPropsListeners, propsSignature, schedulePropsRebuild } from '../features/props-panel';
import { initClipboard } from '../features/clipboard';
import { destroyEmojiPicker, syncAnimatedEmojis, toggleEmojiPicker } from '../features/telegram-emojis';
import {
  destroyToolEnhancements,
  initToolEnhancements,
  onToolEnhancementsChange,
  seedToolEnhancements
} from '../features/tool-enhancements';
import {
  getFirstAllowedToolId,
  initToolShortcuts,
  isToolAllowed,
  markActiveTool,
  setAllowedToolsFilter,
  setToolsReadOnly
} from '../features/tools';
import type { ExcalidrawApi, NbAppState, NbElement } from '../types/board';
import {
  PANEL_DEFS,
  applyAllLayouts,
  applyDefUI,
  applyLayout,
  applyPanelVisibility,
  createPanel,
  destroyPanels,
  initPanelUiEvents,
  rebuild,
  setStudentReadOnlyPanelCollapse,
  createLocalSidePanel,
  openSideTab
} from '../ui/panels';

export interface BoardEngineOptions {
  roomId?: string;
  role?: 'teacher' | 'student' | 'local';
  readOnly?: boolean;
  allowedTools?: string[] | null;
  hiddenElementIds?: string[] | Set<string> | null;
  onLocalChange?: (elements: NbElement[], appState: NbAppState, files: Record<string, any>) => void;
  onApiReady?: (api: ExcalidrawApi) => void;
  onExitRoom?: () => void;
  showWelcomeToast?: boolean;
}

export interface BoardEngineController {
  unmount: () => void;
  getApi: () => ExcalidrawApi | null;
  updateRemoteScene: (scene: { elements?: NbElement[]; appState?: Partial<NbAppState>; files?: any[] }) => void;
  setReadOnly: (readOnly: boolean) => void;
  setAllowedTools: (tools: string[] | null) => void;
  setHiddenElementIds: (ids: string[] | Set<string> | null) => void;
}

const h = (...args: any[]) => window.React.createElement(...args);

function clearBoardWithConfirm(): void {
  if (!api) return;
  if (classroomRuntime.role === 'student') {
    toast('غير مصرح لك بمسح السبورة', 'err');
    return;
  }
  const body = el(
    'p',
    { style: 'margin:0;font-size:13.5px;line-height:1.7;color:var(--dim)' },
    'سيتم حذف جميع العناصر والرسومات والمستندات من السبورة الحالية بشكل كامل. هل تريد المتابعة؟'
  );
  nbModal('مسح السبورة بالكامل', 'trash', body, [
    {
      label: 'نعم، مسح الكل',
      icon: 'trash',
      cls: 'danger',
      onClick() {
        if (!api) return;
        const cur = api.getSceneElements();
        setMdReg({});
        setHtmlReg({});
        saveRegs();
        resetPdfRegistry();
        clearAnimNodes();
        clearBrushNodes();
        clearEmbedLayers();
        api.updateScene({
          elements: cur.map((e) => (e.isDeleted ? e : bump({ ...e, isDeleted: true }))),
          appState: { selectedElementIds: {}, selectedGroupIds: {}, activeEmbeddable: null },
          commitToHistory: true
        });
        setPropsSig('');
        setSelSnap('');
        hooks.scheduleLayers();
        hooks.schedulePropsRebuild();
        nbCloseModal();
        toast('تم مسح السبورة بالكامل', 'ok');
      }
    },
    { label: 'إلغاء', onClick: nbCloseModal }
  ]);
}

let hooksRegistered = false;
export function ensureBoardHooksRegistered(): void {
  if (hooksRegistered) return;
  hooksRegistered = true;
  registerHooks({
    rebuild,
    applyLayout,
    applyAllLayouts,
    applyPanelVisibility,
    applyDefUI,
    schedulePropsRebuild,
    scheduleLayers,
    refreshStatus,
    openSettings: (_tab?: string) => { openSideTab('settings'); },
    openAiModal: (mode?: string, mdId?: string | null) => {
      void import('../features/ai-studio').then((m) => m.openAiModal(mode, mdId));
    },
    suggestBoardTitle: () => {
      void import('../features/ai-studio').then((m) => m.suggestBoardTitle());
    },
    polishSelectedTexts: () => {
      void import('../features/ai-studio').then((m) => m.polishSelectedTexts());
    },
    openLibraryWin,
    closeLibraryWin,
    toggleLibraryWin,
    libOpen,
    refreshLibSelBadge,
    refreshLibBtn,
    saveSelectionToLibrary,
    openEmbedDialog,
    openMdEditor,
    mdToolAction,
    saveNboard,
    exportPng,
    clearBoard: clearBoardWithConfirm,
    loadNboardText,
    animSync,
    animResync,
    toggleAllAnim,
    refreshLayersBtn,
    onRuntimePolicyChanged: () => {
      hooks.rebuild('main');
      hooks.rebuild('layers');
      hooks.schedulePropsRebuild();
      if (api) syncPdfOverlayHud(api.getSceneElements(), api.getAppState());
    },
    toggleBoardRecord: () => {
      void toggleBoardRecording();
    },
    refreshRecordBtn,
    toggleEmojiPicker
  });
}

function configurePdfWorker(): void {
  if (window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  }
}

function toHiddenSet(ids?: string[] | Set<string> | null): Set<string> {
  if (!ids) return new Set();
  return ids instanceof Set ? new Set(ids) : new Set(ids);
}

export function mountBoardEngine(host: HTMLElement, options: BoardEngineOptions = {}): BoardEngineController {
  configurePdfWorker();
  ensureBoardHooksRegistered();

  const roomKey = (options.roomId || 'local').trim() || 'local';
  let isReadOnly = !!options.readOnly;
  let currentAllowedTools: string[] | null = Array.isArray(options.allowedTools)
    ? [...options.allowedTools]
    : options.allowedTools ?? null;
  let hiddenSet = toHiddenSet(options.hiddenElementIds);
  let unmounted = false;
  let applyingRemote = false;

  const syncStudentPanelsPolicy = (): void => {
    const effectiveRole = classroomRuntime.role !== 'local' ? classroomRuntime.role : (options.role || 'local');
    if (effectiveRole !== 'student') {
      setStudentReadOnlyPanelCollapse(false, { reopen: false });
      return;
    }
    const hasNonHandTool =
      !isReadOnly ||
      (Array.isArray(currentAllowedTools) && currentAllowedTools.some((t) => t !== 'hand'));
    setStudentReadOnlyPanelCollapse(!hasNonHandTool, { reopen: true });
  };

  const ac = new AbortController();
  const { signal } = ac;

  setBoardKey(roomKey);
  setClassroomRuntime({
    role: options.role || 'local',
    lockTeacherElements: options.role === 'student'
  });
  document.documentElement.style.setProperty('--nb-laser-color', uiPrefs.laserColor || '#ff3b3b');
  resetRegistries();
  resetPdfRegistry();
  clearBrushNodes();
  setApi(null);
  setLastAppState(null);
  setLastElements([]);
  setPropsSig('');
  setSelSnap('');
  setMainBarExitHandler(options.onExitRoom || null);
  setToolsReadOnly(isReadOnly);
  setAllowedToolsFilter(currentAllowedTools);

  host.innerHTML =
    `<div id="nb-grid"></div>` +
    `<div id="excal-root"></div>` +
    `<div id="nb-ui"></div>` +
    `<div id="nb-dock-hint"></div>` +
    `<div id="nb-drop"><div class="card"><div class="big" id="nb-drop-ic"></div><h4>أفلت الملف على السبورة</h4><div class="types" id="nb-drop-types"></div></div></div>` +
    `<input type="file" id="nb-open-file" accept=".nboard,.excalidraw,application/json" style="display:none">` +
    `<input type="file" id="nb-import-file" accept=".pdf,.md,.markdown,.html,.htm,application/pdf,text/html,text/markdown" multiple style="display:none">` +
    `<input type="file" id="nb-lib-img-file" accept="image/*" multiple style="display:none">`;

  document.body.classList.add('nb-room-active');

  initMdScrollListener(signal);
  initBorderDynamicsListeners(signal);
  initBoardIO(signal);
  initToolShortcuts(signal);
  initClipboard(signal);
  initFontsPanelListeners(signal);
  initMainBarListeners(signal);
  initLibraryListeners(signal);

  PANEL_DEFS.forEach((d) => {
    createPanel(d);
    rebuild(d.id);
    applyLayout(d.id);
  });
  initPanelUiEvents(signal);
  if ((options.role || 'local') === 'local') createLocalSidePanel(signal);
  initEdgeDockListeners(signal);
  initPropsListeners(signal);
  initMobileSheetBar(signal);
  initCommandPalette(signal);
  initToolEnhancements(signal);
  applyPanelVisibility();
  syncStudentPanelsPolicy();
  applyDefUI();
  applyBg();
  syncGrid({ zoom: { value: 1 }, scrollX: 0, scrollY: 0 } as NbAppState);

  window.addEventListener(
    'resize',
    () => {
      windowManager.clampAllToViewport();
      PANEL_DEFS.forEach((d) => applyLayout(d.id));
      applyPanelVisibility();
      clampLibraryWinOnResize();
    },
    { signal }
  );

  // Smart Draw-Through: fade open floating panels while drawing directly on canvas
  const excalRootNode = $('#excal-root', host);
  let activeDrawPointerId: number | null = null;
  const endCanvasDraw = () => {
    activeDrawPointerId = null;
    windowManager.setCanvasDrawing(false);
  };
  excalRootNode?.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const tgt = e.target as Element | null;
      if (
        !tgt ||
        tgt.closest(
          '.excalidraw .popover, .excalidraw-wysiwyg, .excalidraw__embeddable-container, textarea, input, button, select'
        )
      ) {
        return;
      }
      const curState = api?.getAppState?.();
      const toolType = curState?.activeTool?.type || 'selection';
      if (isReadOnly || toolType === 'hand') return;
      activeDrawPointerId = e.pointerId;
      windowManager.setCanvasDrawing(true);
    },
    { capture: true, signal }
  );
  window.addEventListener(
    'pointerup',
    (e) => {
      if (activeDrawPointerId !== null && e.pointerId === activeDrawPointerId) endCanvasDraw();
    },
    { capture: true, signal }
  );
  window.addEventListener(
    'pointercancel',
    (e) => {
      if (activeDrawPointerId !== null && e.pointerId === activeDrawPointerId) endCanvasDraw();
    },
    { capture: true, signal }
  );
  window.addEventListener('blur', endCanvasDraw, { signal });

  const filterVisibleElements = (els: NbElement[]): NbElement[] => {
    if (!hiddenSet.size) return els;
    return els.filter((e) => !hiddenSet.has(e.id));
  };

  const initialData = (async () => {
    let saved: any = null;
    let regs: any = null;
    try {
      [saved, regs] = await Promise.all([
        idb.get('scene:' + roomKey),
        idb.get('regs:' + roomKey)
      ]);
      // Migrate legacy single-board keys cleanly when opening the local sandbox
      if (roomKey === 'local') {
        if (!saved) saved = await idb.get('scene');
        if (!regs) regs = await idb.get('regs');
      }
    } catch {}
    if (!saved && roomKey === 'local') saved = store.get('scene', null);
    if (roomKey === 'local') {
      const legMd = store.get<Record<string, string> | null>('md', null);
      const legHtml = store.get<Record<string, string> | null>('html', null);
      if (legMd || legHtml) {
        setMdReg(Object.assign({}, legMd || {}, mdReg));
        setHtmlReg(Object.assign({}, legHtml || {}, htmlReg));
        try {
          localStorage.removeItem('nb:md');
          localStorage.removeItem('nb:html');
        } catch {}
        saveRegs();
      }
    }
    if (regs && typeof regs === 'object') {
      if (regs.md) setMdReg(Object.assign({}, regs.md, mdReg));
      if (regs.html) setHtmlReg(Object.assign({}, regs.html, htmlReg));
    }
    if (saved && saved.md) setMdReg(Object.assign({}, saved.md, mdReg));
    if (saved && saved.html) setHtmlReg(Object.assign({}, saved.html, htmlReg));

    const initialElements = filterVisibleElements((saved && saved.elements) || []);
    return {
      elements: initialElements,
      files: (saved && saved.files) || undefined,
      appState: Object.assign(
        {
          theme: 'dark',
          objectsSnapModeEnabled: true,
          currentItemStrokeColor: '#F4F7FF',
          currentItemFontFamily: 1,
          currentItemRoughness: 1,
          viewModeEnabled: isReadOnly
        },
        (saved && saved.appState) || {},
        { viewBackgroundColor: 'transparent', viewModeEnabled: isReadOnly }
      )
    };
  })();

  let lastBlockedToolWarnAt = 0;

  function onChange(elements: NbElement[], appState: NbAppState, files: Record<string, any>): void {
    if (unmounted) return;
    setLastElements(elements);
    setLastAppState(appState);

    if (
      classroomRuntime.role === 'student' &&
      appState.activeTool?.type &&
      !isToolAllowed(appState.activeTool.type)
    ) {
      const fallback = getFirstAllowedToolId();
      const now = Date.now();
      if (now - lastBlockedToolWarnAt > 1200) {
        lastBlockedToolWarnAt = now;
        toast('هذه الأداة غير مصرح بها لك حالياً', 'err');
      }
      setTimeout(() => {
        if (!unmounted && api) api.setActiveTool({ type: fallback });
      }, 0);
    }

    if (appState.viewBackgroundColor && appState.viewBackgroundColor !== 'transparent') {
      const c = appState.viewBackgroundColor;
      setTimeout(() => {
        if (unmounted) return;
        uiPrefs.bg = c;
        saveUi();
        applyBg();
        api?.updateScene({ appState: { viewBackgroundColor: 'transparent' }, commitToHistory: false });
      }, 0);
    }

    syncGrid(appState);
    markActiveTool();
    refreshStatus(appState);
    syncEmbedLayers(elements, appState);
    syncBrushLayer(elements, appState);
    scheduleCommitNewBrushStrokes(elements, appState);
    onToolEnhancementsChange(elements, appState);
    syncPdfOverlayHud(elements, appState);
    syncAnimatedEmojis(elements, appState);
    animSync(elements, appState);

    const ps = propsSignature(appState, elements);
    if (ps !== propsSig) {
      setPropsSig(ps);
      schedulePropsRebuild();
    }

    autosave();
    if (!isReadOnly && !appState.editingElement) scheduleRtl();

    const live = elements.filter((e) => !e.isDeleted);
    const snap =
      Object.keys(appState.selectedElementIds || {}).join(',') +
      '|' +
      live.length +
      '|' +
      live.reduce((a, e, i) => a + e.version + (i + 1) * e.id.charCodeAt(0), 0);
    if (snap !== selSnap) {
      setSelSnap(snap);
      scheduleLayers();
      if (libOpen()) refreshLibSelBadge();
    }

    if (!applyingRemote && options.onLocalChange) {
      options.onLocalChange(elements, appState, files || (api ? api.getFiles() : {}));
    }
  }

  const excalMountEl = $('#excal-root', host);
  const excalRoot = window.ReactDOM.createRoot(excalMountEl);
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  excalRoot.render(
    h(window.ExcalidrawLib.Excalidraw, {
      excalidrawAPI: (a: ExcalidrawApi) => {
        if (unmounted) return;
        setApi(a);
        readyTimer = setTimeout(() => {
          if (unmounted) return;
          rebuild('layers');
          rebuild('props');
          applyFonts(true);
          seedKnownFreedrawIds(a.getSceneElements());
          seedToolEnhancements(a.getSceneElements());
          syncEmbedLayers(a.getSceneElements(), a.getAppState());
          syncBrushLayer(a.getSceneElements(), a.getAppState());
          syncPdfOverlayHud(a.getSceneElements(), a.getAppState());
          syncAnimatedEmojis(a.getSceneElements(), a.getAppState());
          options.onApiReady?.(a);
        }, 400);
      },
      theme: 'dark',
      name: 'Nagy Space',
      viewModeEnabled: isReadOnly,
      initialData,
      onChange,
      onLibraryChange: (items: any[]) => handleExcalLibraryChange(items),
      handleKeyboardGlobally: true,
      autoFocus: true,
      validateEmbeddable: true,
      renderEmbeddable,
      UIOptions: {
        canvasActions: {
          clearCanvas: options.role !== 'student',
          export: false,
          loadScene: false,
          saveToActiveFile: false,
          saveAsImage: true,
          toggleTheme: false,
          changeViewBackgroundColor: !isReadOnly
        }
      }
    })
  );

  if (options.showWelcomeToast !== false && roomKey === 'local') {
    toastTimer = setTimeout(
      () =>
        toast('أهلاً بك في Nagy Space — اسحب اللوحات وغيّر أحجامها، وأفلت ملفات PDF / MD / HTML مباشرة على السبورة'),
      900
    );
  }

  return {
    getApi: () => api,
    updateRemoteScene(scene) {
      if (unmounted || !api) return;
      applyingRemote = true;
      try {
        if (scene.files && scene.files.length) {
          api.addFiles(scene.files);
        }
        api.updateScene({
          elements: scene.elements ? filterVisibleElements(scene.elements) : undefined,
          appState: scene.appState,
          commitToHistory: false
        });
      } finally {
        applyingRemote = false;
      }
    },
    setReadOnly(nextReadOnly: boolean) {
      isReadOnly = !!nextReadOnly;
      setToolsReadOnly(isReadOnly);
      syncStudentPanelsPolicy();
      if (api) {
        applyingRemote = true;
        try {
          api.updateScene({
            appState: { viewModeEnabled: isReadOnly },
            commitToHistory: false
          });
          if (isReadOnly) {
            const curTool = api.getAppState().activeTool?.type;
            if (curTool && !isToolAllowed(curTool)) {
              api.setActiveTool({ type: getFirstAllowedToolId() });
            }
          }
        } finally {
          applyingRemote = false;
        }
        syncPdfOverlayHud(api.getSceneElements(), api.getAppState());
      }
      hooks.rebuild('main');
      hooks.rebuild('layers');
      hooks.schedulePropsRebuild();
    },
    setAllowedTools(tools: string[] | null) {
      currentAllowedTools = Array.isArray(tools) ? [...tools] : tools ?? null;
      setAllowedToolsFilter(currentAllowedTools);
      syncStudentPanelsPolicy();
      const effectiveRole = classroomRuntime.role !== 'local' ? classroomRuntime.role : (options.role || 'local');
      if (api && effectiveRole === 'student') {
        const curTool = api.getAppState().activeTool?.type;
        if (curTool && !isToolAllowed(curTool)) {
          api.setActiveTool({ type: getFirstAllowedToolId() });
        }
        syncPdfOverlayHud(api.getSceneElements(), api.getAppState());
      }
      hooks.rebuild('main');
      hooks.rebuild('layers');
      hooks.schedulePropsRebuild();
    },
    setHiddenElementIds(ids: string[] | Set<string> | null) {
      hiddenSet = toHiddenSet(ids);
      if (api && hiddenSet.size) {
        const cur = api.getSceneElements();
        const filtered = filterVisibleElements(cur);
        if (filtered.length !== cur.length) {
          applyingRemote = true;
          try {
            api.updateScene({ elements: filtered, commitToHistory: false });
          } finally {
            applyingRemote = false;
          }
        }
      }
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      if (readyTimer) clearTimeout(readyTimer);
      if (toastTimer) clearTimeout(toastTimer);
      cancelAutosave();
      cancelSaveRegs();
      destroyBoardRecorder();
      nbCloseModal();
      closePop();
      destroyEmojiPicker();
      closeLibraryWin();
      destroyLibraryWin();
      destroyBorderDynamics();
      destroyBrushEngine();
      clearEmbedLayers();
      resetPdfRegistry();
      destroyMobileSheetBar();
      destroyCommandPalette();
      destroyToolEnhancements();
      destroyEdgeDock();
      destroyPanels();
      setStudentReadOnlyPanelCollapse(false, { reopen: false });
      ac.abort();
      setMainBarExitHandler(null);
      setAllowedToolsFilter(null);
      setToolsReadOnly(false);
      setApi(null);
      setLastAppState(null);
      setLastElements([]);
      document.documentElement.style.removeProperty('--nb-laser-color');
      try {
        excalRoot.unmount?.();
      } catch {}
      document.body.classList.remove(
        'nb-room-active',
        'nb-hide-def-toolbar',
        'nb-hide-def-props',
        'nb-hide-def-footer',
        'nb-canvas-drawing'
      );
      windowManager.setCanvasDrawing(false);
      document.body.style.background = '';
      host.innerHTML = '';
    }
  };
}
