import { el, modalOpen } from '../core/dom';
import { setEdgeHoverOpenEnabled } from '../core/edge-dock';
import { ic } from '../core/icons';
import { ALL_KNOWN_PANEL_IDS, windowManager } from '../core/window-manager';
import { resetRoomLayout } from '../core/room-layout';
import { hooks, isStudentRole, lastAppState } from '../core/state';

interface CommandItem {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
  keywords: string;
  badge?: string;
  run: () => void;
}

let wrapEl: HTMLElement | null = null;
let inputEl: HTMLInputElement | null = null;
let listEl: HTMLElement | null = null;
let selectedIdx = 0;
let filteredItems: CommandItem[] = [];
let unsubWm: (() => void) | null = null;

function buildCommands(): CommandItem[] {
  const snap = windowManager.getSnapshot();
  const items: CommandItem[] = [];

  // Panels
  for (const id of ALL_KNOWN_PANEL_IDS) {
    const w = snap.windows[id];
    if (!w) continue;
    if (snap.studentReadOnlyLocked && (id === 'toolbar' || id === 'props')) continue;
    if (id === 'library' && isStudentRole() && (snap.studentReadOnlyLocked || lastAppState?.viewModeEnabled)) continue;
    if ((id === 'camera' || id === 'screen' || id === 'screen-viewer') && !w.open) continue;
    if ((id === 'classroom' || id === 'media' || id === 'chat') && !w.available && !w.open) continue;

    const statusBadge = w.edgeDocked
      ? w.edgeExpanded
        ? 'مفتوحة من الحافة'
        : 'مصغرة على الحافة'
      : w.open
        ? 'ظاهرة'
        : 'مخفية';

    items.push({
      id: `panel:${id}`,
      title: w.noClose ? `التركيز على ${w.title}` : `${w.open && !w.edgeDocked ? 'إخفاء / تركيز' : 'فتح'} ${w.title}`,
      subtitle: w.desc || id,
      icon: w.icon,
      keywords: `${id} ${w.title} ${w.desc}`,
      badge: statusBadge,
      run: () => {
        if (window.innerWidth <= 768 && id !== 'main' && id !== 'toolbar') {
          if (!w.open) windowManager.setWindowOpen(id, true);
          windowManager.setActiveMobileSheet(id);
          return;
        }
        if (w.noClose) {
          if (w.edgeDocked) windowManager.setEdgeExpanded(id, true);
          windowManager.focusWindow(id);
          return;
        }
        if (w.edgeDocked && !w.edgeExpanded) {
          windowManager.setWindowOpen(id, true);
          windowManager.setEdgeExpanded(id, true);
          windowManager.focusWindow(id);
        } else {
          windowManager.toggleWindow(id);
        }
      }
    });
  }

  // Presets
  items.push(
    {
      id: 'preset:focus',
      title: 'تفعيل وضع التركيز (Focus Preset)',
      subtitle: 'تصغير اللوحات للحواف لتعظيم مساحة الرسم',
      icon: 'focus',
      keywords: 'focus تركيز وضع preset',
      badge: snap.preset === 'focus' ? 'نشط' : 'وضع',
      run: () => windowManager.applyWorkspacePreset('focus')
    },
    {
      id: 'preset:design',
      title: 'تفعيل وضع التصميم (Design Preset)',
      subtitle: 'إظهار الأدوات والخصائص والطبقات للاستوديو',
      icon: 'palette',
      keywords: 'design تصميم استوديو وضع preset',
      badge: snap.preset === 'design' ? 'نشط' : 'وضع',
      run: () => windowManager.applyWorkspacePreset('design')
    },
    {
      id: 'preset:classroom',
      title: 'تفعيل وضع الحصة (Classroom Preset)',
      subtitle: 'إبراز لوحة الحصة والشات وإفساح السبورة',
      icon: 'users',
      keywords: 'classroom حصة طلاب وضع preset',
      badge: snap.preset === 'classroom' ? 'نشط' : 'وضع',
      run: () => windowManager.applyWorkspacePreset('classroom')
    },
    {
      id: 'action:hover-edge',
      title: snap.edgeHoverOpen ? 'تعطيل الفتح التلقائي عند الحافة' : 'تفعيل الفتح التلقائي عند الحافة',
      subtitle: 'فتح اللوحات المصغرة تلقائياً عند اقتراب مؤشر الفأرة',
      icon: 'pointer',
      keywords: 'hover edge حافة اقتراب',
      badge: snap.edgeHoverOpen ? 'مفعّل' : 'معطّل',
      run: () => setEdgeHoverOpenEnabled(!snap.edgeHoverOpen)
    },
    {
      id: 'action:reset-layout',
      title: 'إعادة تعيين مواقع وأحجام اللوحات',
      subtitle: 'إرجاع كل اللوحات الـ 12 إلى التخطيط الافتراضي',
      icon: 'rotate',
      keywords: 'reset تخطيط اعادة تعيين',
      badge: 'إجراء',
      run: () => {
        resetRoomLayout();
        hooks.applyAllLayouts();
      }
    },
    {
      id: 'action:settings',
      title: 'فتح إعدادات الواجهة واللوحات',
      subtitle: 'التحكم الكامل في اللوحات والأدوات والألوان',
      icon: 'settings',
      keywords: 'settings اعدادات',
      badge: 'نافذة',
      run: () => hooks.openSettings()
    }
  );

  return items;
}

function renderPaletteList(): void {
  if (!listEl || !inputEl) return;
  const q = (inputEl.value || '').trim().toLowerCase();
  const all = buildCommands();
  filteredItems = q
    ? all.filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          it.subtitle.toLowerCase().includes(q) ||
          it.keywords.toLowerCase().includes(q)
      )
    : all;

  if (selectedIdx >= filteredItems.length) selectedIdx = Math.max(0, filteredItems.length - 1);
  listEl.innerHTML = '';

  if (!filteredItems.length) {
    listEl.appendChild(el('div', { class: 'nb-cmd-empty' }, 'لا توجد نتائج مطابقة'));
    return;
  }

  filteredItems.forEach((item, idx) => {
    const row = el(
      'button',
      {
        type: 'button',
        role: 'option',
        'aria-selected': String(idx === selectedIdx),
        class: 'nb-cmd-item' + (idx === selectedIdx ? ' sel' : '')
      },
      `<span class="cmd-ic">${ic(item.icon, 16)}</span>` +
        `<span class="cmd-txt"><b>${item.title}</b><span>${item.subtitle}</span></span>` +
        (item.badge ? `<span class="cmd-badge">${item.badge}</span>` : '')
    );
    row.onmouseenter = () => {
      selectedIdx = idx;
      listEl?.querySelectorAll('.nb-cmd-item').forEach((n, i) => n.classList.toggle('sel', i === idx));
    };
    row.onclick = () => {
      closeCommandPalette();
      item.run();
    };
    listEl!.appendChild(row);
  });
}

export function openCommandPalette(): void {
  windowManager.setCommandPaletteOpen(true);
  if (!wrapEl) {
    wrapEl = el('div', {
      id: 'nb-cmd-wrap',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'لوحة الأوامر السريعة',
      dir: 'rtl'
    });
    const box = el('div', { id: 'nb-cmd-box' });
    const head = el('div', { class: 'nb-cmd-head' });
    inputEl = el('input', {
      type: 'text',
      id: 'nb-cmd-input',
      placeholder: 'ابحث عن لوحة أو وضع عمل أو إجراء…',
      autocomplete: 'off',
      spellcheck: 'false'
    }) as HTMLInputElement;
    const escBadge = el('kbd', { class: 'k' }, 'Esc');
    head.append(el('span', { class: 'cmd-search-ic' }, ic('command', 16)), inputEl, escBadge);

    listEl = el('div', { id: 'nb-cmd-list', role: 'listbox' });
    box.append(head, listEl);
    wrapEl.appendChild(box);
    document.body.appendChild(wrapEl);

    wrapEl.addEventListener('pointerdown', (e) => {
      if (e.target === wrapEl) closeCommandPalette();
    });
    inputEl.addEventListener('input', () => {
      selectedIdx = 0;
      renderPaletteList();
    });
    inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCommandPalette();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filteredItems.length) {
          selectedIdx = (selectedIdx + 1) % filteredItems.length;
          renderPaletteList();
          listEl?.querySelector<HTMLElement>('.nb-cmd-item.sel')?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filteredItems.length) {
          selectedIdx = (selectedIdx - 1 + filteredItems.length) % filteredItems.length;
          renderPaletteList();
          listEl?.querySelector<HTMLElement>('.nb-cmd-item.sel')?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = filteredItems[selectedIdx];
        if (picked) {
          closeCommandPalette();
          picked.run();
        }
      }
    });
  }

  selectedIdx = 0;
  if (inputEl) inputEl.value = '';
  wrapEl.classList.add('show');
  renderPaletteList();
  setTimeout(() => inputEl?.focus(), 0);
}

export function closeCommandPalette(): void {
  windowManager.setCommandPaletteOpen(false);
  wrapEl?.classList.remove('show');
}

export function toggleCommandPalette(): void {
  if (wrapEl?.classList.contains('show')) closeCommandPalette();
  else openCommandPalette();
}

export function initCommandPalette(signal?: AbortSignal): void {
  destroyCommandPalette();

  window.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyK' || e.key.toLowerCase() === 'k')) {
        if (modalOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        toggleCommandPalette();
      }
    },
    { capture: true, signal }
  );

  unsubWm = windowManager.subscribe(() => {
    if (wrapEl?.classList.contains('show')) {
      renderPaletteList();
    }
  });

  signal?.addEventListener('abort', destroyCommandPalette, { once: true });
}

export function destroyCommandPalette(): void {
  if (unsubWm) {
    unsubWm();
    unsubWm = null;
  }
  if (wrapEl) {
    wrapEl.remove();
    wrapEl = null;
    inputEl = null;
    listEl = null;
  }
  windowManager.setCommandPaletteOpen(false);
}
