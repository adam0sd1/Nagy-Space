import {
  getAudioOutputState,
  getEffectiveBoardVolume,
  getEffectiveParticipantsVolume,
  setAudioOutputState,
  subscribeAudioOutput,
  type AudioOutputState
} from '../core/audio-output';
import { $, el, isTyping, modalOpen, nbCloseModal, nbModal, toast } from '../core/dom';
import { ic } from '../core/icons';
import { applyBg, focusCanvas, selectAllElements, syncGrid, triggerHistory, zoomBy } from '../core/scene';
import { api, classroomRuntime, hooks, isStudentRole, lastAppState } from '../core/state';
import { saveUi, UI_DEFAULTS, uiPrefs } from '../core/storage';
import { toggleCommandPalette } from './command-palette';
import { isToolAllowed } from './tools';
import { windowManager } from '../core/window-manager';
import { resetRoomLayout } from '../core/room-layout';
import type { NbAppState } from '../types/board';

export function isFullscreen(): boolean {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

export function refreshFullscreenBtn(): void {
  const fs = $('#nb-btn-fs');
  if (!fs) return;
  const on = isFullscreen();
  fs.innerHTML = ic(on ? 'minimize' : 'maximize', 17);
  fs.classList.toggle('on', on);
  fs.setAttribute('data-tip', on ? 'إنهاء ملء الشاشة' : 'ملء الشاشة');
}

export async function toggleFullscreen(): Promise<void> {
  try {
    if (isFullscreen()) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } else {
      const root = document.documentElement;
      if (root.requestFullscreen) await root.requestFullscreen();
      else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
      else throw new Error('unsupported');
    }
  } catch {
    toast('تعذر تفعيل وضع ملء الشاشة في هذا المتصفح أو الإطار', 'err');
  }
}

let lastStatus = '';
export function refreshLayersBtn(): void {
  const b = $('#nb-btn-layers');
  if (b) b.classList.toggle('on', windowManager.getWindow('layers').open);
}

export function refreshStatus(s?: NbAppState | null): void {
  const st = s || lastAppState;
  const zoom = st ? Math.round(st.zoom.value * 100) : 100;
  const snap = st ? !!st.objectsSnapModeEnabled : true;
  const key = zoom + '|' + snap + '|' + uiPrefs.grid + '|' + uiPrefs.animPaused;
  if (key === lastStatus && st) return;
  lastStatus = key;
  $('#nb-btn-anim')?.classList.toggle('on', !uiPrefs.animPaused);
  const z = $('#nb-zoom');
  if (z) z.textContent = zoom + '%';
  $('#nb-btn-grid')?.classList.toggle('on', uiPrefs.grid);
  $('#nb-btn-snap')?.classList.toggle('on', snap);
}

export function openHelp(): void {
  const isStudent = isStudentRole();
  const rows: [string, string][] = [
    ['تحديد', 'V'],
    ['تحريك السبورة', 'H / مسافة + سحب'],
    ['مستطيل', 'R'],
    ['دائرة', 'O'],
    ['سهم', 'A'],
    ['نص', 'T'],
    ['رسم حر', 'P'],
    ['ممحاة', 'E'],
    ['مؤشر ليزر', 'K'],
    ['إطار', 'F']
  ];
  if (!isStudent || isToolAllowed('embed')) rows.push(['تضمين ويب', 'Alt + W']);
  if (!isStudent || isToolAllowed('upload')) rows.push(['استيراد ملف', 'Alt + U']);
  if (!isStudent || isToolAllowed('ai')) rows.push(['ذكاء Gemini و Markdown', 'Alt + G']);
  rows.push(['حفظ .nboard', 'Ctrl + S']);
  if (!isStudent) rows.push(['فتح ملف .nboard', 'Ctrl + O']);
  rows.push(
    ['تراجع / إعادة', 'Ctrl + Z / Ctrl + Shift + Z'],
    ['تحديد الكل', 'Ctrl + A'],
    ['قص / نسخ / لصق', 'Ctrl + X / Ctrl + C / Ctrl + V'],
    ['تكرار', 'Ctrl + D'],
    ['تكبير وتصغير', 'Ctrl + عجلة الفأرة'],
    ['إغلاق النوافذ', 'Esc']
  );
  const g = el('div', { class: 'nb-keys' });
  rows.forEach(([a, b]) => g.appendChild(el('div', {}, `<span>${a}</span><kbd class="k">${b}</kbd>`)));
  const w = el('div');
  w.append(
    el('p', { class: 'nb-note' }, ic('info', 14) + '<span>يمكنك تخصيص اختصار لكل أداة من إعدادات الواجهة ← شريط الأدوات.</span>'),
    g
  );
  nbModal('اختصارات لوحة المفاتيح', 'keyboard', w, [{ label: 'إغلاق', onClick: nbCloseModal }]);
}

let onExitRoomHandler: (() => void) | null = null;
export function setMainBarExitHandler(fn: (() => void) | null): void {
  onExitRoomHandler = fn;
}

let volPopEl: HTMLElement | null = null;

export function closeVolumePopover(): void {
  if (volPopEl) {
    volPopEl.remove();
    volPopEl = null;
  }
  $('#nb-btn-volume')?.classList.remove('on');
}

export function refreshVolumeBtn(s: AudioOutputState = getAudioOutputState()): void {
  const btn = $<HTMLButtonElement>('#nb-btn-volume');
  if (!btn) return;
  btn.style.display = '';
  const partVol = Math.round(getEffectiveParticipantsVolume(s) * 100);
  const boardVol = Math.round(getEffectiveBoardVolume(s) * 100);
  const allMuted = partVol === 0 && boardVol === 0;
  const avgVol = Math.round((partVol + boardVol) / 2);

  const iconName = allMuted ? 'volumeX' : avgVol < 50 ? 'volume1' : 'volume2';
  btn.innerHTML = ic(iconName, 17);
  btn.classList.toggle('is-err', allMuted);
  btn.classList.toggle('on', Boolean(volPopEl));
  btn.setAttribute(
    'data-tip',
    allMuted
      ? 'الصوت مكتوم (انقر للتحكم)'
      : `مستوى الصوت — الحضور ${partVol}% · السبورة ${boardVol}%`
  );
}

function positionVolumePopover(pop: HTMLElement): void {
  const anchor = $('#nb-btn-volume');
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth || 300;
  const ph = pop.offsetHeight || 190;
  let left = r.left + r.width / 2 - pw / 2;
  left = Math.max(8, Math.min(window.innerWidth - pw - 8, left));
  let top = r.bottom + 8;
  if (top + ph > window.innerHeight - 8) {
    top = Math.max(8, r.top - ph - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function syncVolumePopoverDom(pop: HTMLElement, s: AudioOutputState): void {
  const partEff = Math.round(getEffectiveParticipantsVolume(s) * 100);
  const boardEff = Math.round(getEffectiveBoardVolume(s) * 100);
  const allMuted = partEff === 0 && boardEff === 0;

  const allBtn = pop.querySelector<HTMLButtonElement>('[data-vol-all]');
  if (allBtn) {
    allBtn.textContent = allMuted ? 'تشغيل الكل' : 'كتم الكل';
    allBtn.classList.toggle('muted', allMuted);
  }

  const syncRow = (kind: 'participants' | 'board', vol: number, muted: boolean) => {
    const row = pop.querySelector<HTMLElement>(`[data-vol-row="${kind}"]`);
    if (!row) return;
    const eff = muted ? 0 : vol;
    const out = row.querySelector<HTMLOutputElement>('output');
    if (out) out.textContent = muted || eff === 0 ? 'مكتوم' : `${eff}%`;
    const muteBtn = row.querySelector<HTMLButtonElement>('[data-vol-mute]');
    if (muteBtn) {
      muteBtn.classList.toggle('muted', eff === 0);
      muteBtn.innerHTML = ic(eff === 0 ? 'volumeX' : eff < 50 ? 'volume1' : 'volume2', 15);
      muteBtn.title = muted ? 'إلغاء الكتم' : 'كتم';
    }
    const slider = row.querySelector<HTMLInputElement>('input[type="range"]');
    if (slider && Number(slider.value) !== vol) {
      slider.value = String(vol);
    }
  };

  syncRow('participants', s.participantsVolume, s.participantsMuted);
  syncRow('board', s.boardVolume, s.boardMuted);
}

function toggleVolumePopover(): void {
  if (volPopEl) {
    closeVolumePopover();
    return;
  }

  const pop = el('div', { id: 'nb-vol-pop', role: 'dialog', 'aria-label': 'التحكم في مستوى الصوت' });
  const head = el('div', { class: 'nb-vol-head' });
  head.appendChild(el('span', { class: 'nb-vol-title' }, ic('volume2', 15) + '<span>مستوى الصوت الصادر</span>'));
  const allBtn = el('button', { class: 'nb-vol-all', type: 'button', 'data-vol-all': '1' }, 'كتم الكل');
  allBtn.onclick = () => {
    const cur = getAudioOutputState();
    const currentlyMuted =
      getEffectiveParticipantsVolume(cur) === 0 && getEffectiveBoardVolume(cur) === 0;
    if (currentlyMuted) {
      setAudioOutputState({
        participantsMuted: false,
        boardMuted: false,
        participantsVolume: cur.participantsVolume > 0 ? cur.participantsVolume : 100,
        boardVolume: cur.boardVolume > 0 ? cur.boardVolume : 100
      });
    } else {
      setAudioOutputState({ participantsMuted: true, boardMuted: true });
    }
  };
  head.appendChild(allBtn);
  pop.appendChild(head);

  const buildRow = (kind: 'participants' | 'board', label: string) => {
    const item = el('div', { class: 'nb-vol-item', 'data-vol-row': kind });
    const lbl = el('div', { class: 'nb-vol-lbl' }, `<span>${label}</span><output>100%</output>`);
    const ctrl = el('div', { class: 'nb-vol-ctrl' });
    const muteBtn = el('button', { class: 'nb-vol-mute', type: 'button', 'data-vol-mute': kind }, ic('volume2', 15));
    muteBtn.onclick = () => {
      const cur = getAudioOutputState();
      if (kind === 'participants') {
        const nextMuted = !cur.participantsMuted && cur.participantsVolume > 0;
        setAudioOutputState({
          participantsMuted: nextMuted,
          participantsVolume: !nextMuted && cur.participantsVolume === 0 ? 100 : cur.participantsVolume
        });
      } else {
        const nextMuted = !cur.boardMuted && cur.boardVolume > 0;
        setAudioOutputState({
          boardMuted: nextMuted,
          boardVolume: !nextMuted && cur.boardVolume === 0 ? 100 : cur.boardVolume
        });
      }
    };
    const slider = el('input', {
      type: 'range',
      min: '0',
      max: '100',
      step: '1',
      value: String(kind === 'participants' ? getAudioOutputState().participantsVolume : getAudioOutputState().boardVolume)
    }) as HTMLInputElement;
    slider.oninput = () => {
      const val = Number(slider.value);
      if (kind === 'participants') {
        setAudioOutputState({ participantsVolume: val, participantsMuted: val <= 0 });
      } else {
        setAudioOutputState({ boardVolume: val, boardMuted: val <= 0 });
      }
    };
    ctrl.append(muteBtn, slider);
    item.append(lbl, ctrl);
    return item;
  };

  pop.append(
    buildRow('participants', 'ميكروفونات وصوت الحضور'),
    buildRow('board', 'صوت السبورة والتنبيهات')
  );

  document.body.appendChild(pop);
  volPopEl = pop;
  syncVolumePopoverDom(pop, getAudioOutputState());
  positionVolumePopover(pop);
  refreshVolumeBtn();
}

export function buildMainBar(body: HTMLElement): void {
  closeVolumePopover();
  body.innerHTML = '';
  const isStudent = isStudentRole();
  const readOnlyStudent = isStudent && !!lastAppState?.viewModeEnabled;
  const B = (icon: string, tip: string, fn: () => void, opts: { cls?: string; label?: string; id?: string } = {}) => {
    const b = el(
      'button',
      { class: 'nb-ibtn' + (opts.cls ? ' ' + opts.cls : ''), 'data-tip': tip },
      ic(icon, 17) + (opts.label ? `<span>${opts.label}</span>` : '')
    );
    if (opts.id) b.id = opts.id;
    b.onclick = fn;
    body.appendChild(b);
    return b;
  };
  const S = () => body.appendChild(el('span', { class: 'nb-sep' }));
  body.appendChild(el('span', { class: 'nb-drag', 'data-tip': 'اسحب لتحريك الشريط' }, ic('grip', 15)));
  if (onExitRoomHandler) {
    B('home', 'العودة إلى الرئيسية', () => onExitRoomHandler?.(), { cls: 'sm' });
  }
  body.appendChild(el('span', { class: 'nb-logo' }, ic('logo', 20) + '<b>Nagy <i>Space</i></b>'));
  const fn = el('input', {
    class: 'nb-fname',
    value: classroomRuntime.roomTitle || uiPrefs.fileName,
    'data-tip': isStudent ? 'اسم اللوحة (للعرض فقط)' : 'اسم اللوحة',
    spellcheck: 'false'
  }) as HTMLInputElement;
  if (isStudent) {
    fn.readOnly = true;
    fn.disabled = true;
  } else {
    fn.onchange = () => {
      uiPrefs.fileName = fn.value.trim() || UI_DEFAULTS.fileName;
      saveUi();
    };
    fn.onkeydown = (e) => {
      if (e.key === 'Enter') fn.blur();
    };
  }
  body.appendChild(fn);
  const overflowItems: Array<{icon:string;label:string;fn:()=>void;id?:string}> = [];
  const O = (icon:string,label:string,fn:()=>void,id?:string)=>overflowItems.push({icon,label,fn,id});
  if (classroomRuntime.roomCode) {
    const chip = el('button',{class:'nb-room-chip','data-tip':'نسخ كود الغرفة','aria-label':'نسخ كود الغرفة'},
      ic('copy',14)+`<span>الكود</span><small>${classroomRuntime.roomCode}</small>`);
    chip.onclick = async () => {
      try { await navigator.clipboard.writeText(classroomRuntime.roomCode!); toast('تم نسخ كود الغرفة: '+classroomRuntime.roomCode,'ok'); }
      catch { toast('تعذر نسخ الكود تلقائياً','err'); }
    };
    body.appendChild(chip);
  }
  S();
  const fileItems: Array<{icon:string;label:string;fn:()=>void;danger?:boolean}> = [];
  if (!isStudent) fileItems.push({icon:'folder',label:'فتح ملف سبورة',fn:() => $('#nb-open-file')?.click()});
  fileItems.push({icon:'save',label:'حفظ السبورة',fn:() => hooks.saveNboard()});
  fileItems.push({icon:'download',label:'تصدير',fn:() => hooks.exportPng()});
  if (!isStudent) fileItems.push({icon:'trash',label:'مسح السبورة بالكامل',danger:true,fn:() => hooks.clearBoard()});
  const fileBtn = B('folder','ملف',() => {
    document.getElementById('nb-file-menu')?.remove();
    const menu = el('div',{id:'nb-file-menu',class:'nb-overflow-menu nb-file-menu',dir:'rtl',role:'menu'});
    fileItems.forEach((it)=>{
      if (it.danger) menu.appendChild(el('div',{class:'nb-menu-sep'}));
      const item = el('button',{type:'button',class:'nb-add-item'+(it.danger?' danger':''),role:'menuitem'},ic(it.icon,16)+`<span>${it.label}</span>`);
      item.onclick = () => { menu.remove(); it.fn(); };
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    const r = fileBtn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth-menu.offsetWidth-8, r.right-menu.offsetWidth))+'px';
    menu.style.top = (r.bottom+6)+'px';
    const close=(e:PointerEvent)=>{ if(!menu.contains(e.target as Node)){menu.remove();document.removeEventListener('pointerdown',close);} };
    setTimeout(()=>document.addEventListener('pointerdown',close),0);
  },{id:'nb-btn-file',label:'ملف'});
  if (!readOnlyStudent) {
    S();
    B('undo', 'تراجع|Ctrl + Z', () => triggerHistory('undo'));
    B('redo', 'إعادة|Ctrl + Shift + Z', () => triggerHistory('redo'));
  }
  S();
  B('zoomOut', 'تصغير', () => zoomBy(1 / 1.2));
  const z = el('button', { class: 'nb-chip', id: 'nb-zoom', 'data-tip': 'ملاءمة المحتوى' }, '100%');
  z.onclick = () => api && api.scrollToContent(undefined, { fitToViewport: true, animate: true });
  body.appendChild(z);
  B('zoomIn', 'تكبير', () => zoomBy(1.2));
  S();
  O('grid','الشبكة النقطية',() => { uiPrefs.grid = !uiPrefs.grid; saveUi(); applyBg(); syncGrid(lastAppState); refreshStatus(); },'nb-btn-grid');
  if (!readOnlyStudent) O('magnet','الالتصاق بالعناصر',() => { if (api) api.updateScene({ appState: { objectsSnapModeEnabled: !api.getAppState().objectsSnapModeEnabled } }); },'nb-btn-snap');
  if (!isStudent) O('pulse','حركة الحدود',() => hooks.toggleAllAnim(),'nb-btn-anim');
  S();
  O('layers','الطبقات',() => window.dispatchEvent(new CustomEvent('nb-open-side-tab',{detail:'layers'})),'nb-btn-layers');
  if (!readOnlyStudent) {
    B('library', 'المكتبة — Library', () => hooks.toggleLibraryWin(), { id: 'nb-btn-lib' });
  }
  S();
  B('mic', 'الميكروفون (الصوت)', () => hooks.toggleMic(), { id: 'nb-btn-mic' });
  B('volume2', 'مستوى صوت السبورة وميكروفونات الحضور', toggleVolumePopover, { id: 'nb-btn-volume' });
  B('video', 'الكاميرا', () => hooks.toggleCam(), { id: 'nb-btn-cam' });
  B('screenShare', 'مشاركة الشاشة', () => hooks.toggleScreenShare(), { id: 'nb-btn-screen' });
  B('messageSquare', 'شات المجموعة والمعلم', () => hooks.toggleChat(), { id: 'nb-btn-chat' });
  B('recordCircle', 'تسجيل كامل السبورة فيديو MP4', () => hooks.toggleBoardRecord(), { id: 'nb-btn-rec' });
  const clsBtn = B('shield', 'إدارة الحصة التفاعلية', () => hooks.toggleClassroomWin(), { id: 'nb-btn-classroom' });
  if (classroomRuntime.role === 'local') { clsBtn.onclick = () => window.dispatchEvent(new CustomEvent('nb-open-side-tab',{detail:'properties'})); clsBtn.setAttribute('data-tip','اللوحة الجانبية'); }
  S();
  O('command','لوحة الأوامر السريعة',() => toggleCommandPalette(),'nb-btn-cmd');
  O('settings','إعدادات الواجهة',() => hooks.openSettings());
  O('layout','إعادة تعيين التخطيط الافتراضي',() => { resetRoomLayout(); toast('رجع التخطيط للافتراضي: أدوات شمال، لوحة يمين','ok'); });
  O('panelEdge','تصغير الشريط للحافة',() => {
    const docked = windowManager.toggleEdgeDock('main');
    toast(docked ? 'تم تصغير الشريط الرئيسي إلى الحافة العلوية' : 'تم تثبيت الشريط الرئيسي');
  },'nb-btn-main-edge');
  const moreBtn = B('moreVertical','المزيد: حفظ / تصدير / طبقات / إعدادات',() => {
    document.getElementById('nb-overflow-menu')?.remove();
    const menu = el('div',{id:'nb-overflow-menu',class:'nb-overflow-menu',dir:'rtl',role:'menu'});
    overflowItems.forEach((it)=>{
      const item = el('button',{type:'button',class:'nb-add-item',role:'menuitem'},ic(it.icon,16)+`<span>${it.label}</span>`);
      if (it.id) item.id = it.id;
      item.onclick = () => { menu.remove(); it.fn(); };
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    const r = moreBtn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth-menu.offsetWidth-8, r.right-menu.offsetWidth))+'px';
    menu.style.top = (r.bottom+6)+'px';
    const close=(e:PointerEvent)=>{ if(!menu.contains(e.target as Node)){menu.remove();document.removeEventListener('pointerdown',close);} };
    setTimeout(()=>document.addEventListener('pointerdown',close),0);
  },{id:'nb-btn-overflow'});
  S();
  B('keyboard','مفاتيح الاختصارات',openHelp,{id:'nb-btn-shortcuts'});
  B('maximize','عرض ملء شاشة كاملة',toggleFullscreen,{id:'nb-btn-fs'});
  if (classroomRuntime.role === 'teacher' && classroomRuntime.onEndSession) {
    const endBtn = el('button',{class:'nb-end-btn','aria-label':'إنهاء الحصة'},ic('stopRec',14)+'<span>إنهاء الحصة</span>');
    endBtn.onclick = () => classroomRuntime.onEndSession?.();
    body.appendChild(endBtn);
  }
  // Student level/points frame lives in the empty space at the right end
  // of the top bar; RoomPoints portals into this slot (recreated on rebuild).
  if (isStudent) {
    body.appendChild(el('span', { id: 'nb-points-slot', class: 'nb-points-slot' }));
  }
  refreshStatus();
  refreshFullscreenBtn();
  refreshVolumeBtn();
  hooks.refreshLibBtn();
  hooks.refreshLayersBtn();
  hooks.refreshMediaBarBtns();
  hooks.refreshRecordBtn();
  hooks.refreshClassroomBtn();
  // Let React portals (student points frame) re-attach to the fresh slot.
  window.dispatchEvent(new Event('nb-main-bar-built'));
}

export function initMainBarListeners(signal?: AbortSignal): void {
  const unsubVol = subscribeAudioOutput((s) => {
    refreshVolumeBtn(s);
    if (volPopEl) syncVolumePopoverDom(volPopEl, s);
  });

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!volPopEl) return;
      const t = e.target as Element | null;
      if (t?.closest('#nb-vol-pop') || t?.closest('#nb-btn-volume')) return;
      closeVolumePopover();
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'resize',
    () => {
      if (volPopEl) positionVolumePopover(volPopEl);
    },
    { signal }
  );

  if (signal) {
    signal.addEventListener('abort', () => {
      unsubVol();
      closeVolumePopover();
    });
  }

  document.addEventListener(
    'fullscreenchange',
    () => {
      refreshFullscreenBtn();
      hooks.applyAllLayouts();
    },
    { signal }
  );
  document.addEventListener(
    'webkitfullscreenchange',
    () => {
      refreshFullscreenBtn();
      hooks.applyAllLayouts();
    },
    { signal }
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && volPopEl) {
        closeVolumePopover();
        return;
      }
      if (!e.isTrusted || !(e.ctrlKey || e.metaKey) || e.altKey || isTyping(e.target) || modalOpen()) return;
      if (e.code === 'KeyS' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        hooks.saveNboard();
        return;
      }
      if (e.code === 'KeyO' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (isStudentRole()) return;
        $('#nb-open-file')?.click();
        return;
      }
      if (e.code === 'KeyZ') {
        if (isStudentRole() && lastAppState?.viewModeEnabled) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        triggerHistory(e.shiftKey ? 'redo' : 'undo');
        return;
      }
      if (e.code === 'KeyY' && !e.shiftKey) {
        if (isStudentRole() && lastAppState?.viewModeEnabled) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        triggerHistory('redo');
        return;
      }
      if (e.code === 'KeyA' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        selectAllElements();
        return;
      }
      if ((e.code === 'KeyC' || e.code === 'KeyX' || e.code === 'KeyV') && !e.shiftKey) {
        const selTxt = window.getSelection ? window.getSelection()!.toString() : '';
        const inExcal = document.querySelector('.excalidraw')?.contains(e.target as Node);
        if (selTxt && !inExcal) return;
        focusCanvas();
      }
    },
    { capture: true, signal }
  );
}
