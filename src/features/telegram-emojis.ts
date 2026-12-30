import { $, el, esc, toast, uid } from '../core/dom';
import { ic } from '../core/icons';
import { addElements, focusCanvas, newEl, viewCenter } from '../core/scene';
import { api } from '../core/state';
import { store } from '../core/storage';
import telegramEmojisRaw from '../data/telegram-emojis.json';
import type { NbAppState, NbElement } from '../types/board';
import { getElementEmbedZIndex } from './embed-layers';

export interface TelegramEmojiEntry {
  id: string;
  name: string;
  category: string;
  path: string;
  url: string;
  code: string;
}

const ALL_EMOJIS = telegramEmojisRaw as TelegramEmojiEntry[];

const LEGACY_EMOJI_PREFIX = 'https://raw.githubusercontent.com/Tarikul-Islam-Anik/Telegram-Animated-Emojis/main/';

export function resolveEmojiAssetUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  const rawBase = (import.meta as any).env?.BASE_URL || '/';
  const base = rawBase.endsWith('/') ? rawBase : rawBase + '/';
  if (trimmed.startsWith('/emojis/')) {
    return base + trimmed.slice(1);
  }
  if (trimmed.startsWith('emojis/')) {
    return base + trimmed;
  }
  if (trimmed.startsWith(LEGACY_EMOJI_PREFIX)) {
    const rel = trimmed.slice(LEGACY_EMOJI_PREFIX.length);
    return base + 'emojis/' + rel;
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('data:image/')) {
    return trimmed;
  }
  return '';
}

const CATEGORY_LABELS: Record<string, string> = {
  All: 'الكل',
  Smileys: 'وجوه',
  People: 'إيماءات',
  'Animals and Nature': 'طبيعة',
  'Food and Drink': 'طعام',
  Activity: 'احتفال وجوائز',
  'Travel and Places': 'سفر وفضاء',
  Objects: 'أدوات',
  Symbols: 'رموز',
  Flags: 'أعلام'
};

// Arabic keyword helpers mapped to English substrings inside Telegram emoji names
const ARABIC_ALIASES: Array<[RegExp, string[]]> = [
  [/لايك|اعجاب|إعجاب|موافق|احسنت|أحسنت/i, ['thumbs up', 'clapping', 'ok', '100', 'hundred']],
  [/تصفيق|سقف|تشجيع/i, ['clapping']],
  [/احتفال|حفلة|مبروك|مبارك/i, ['party', 'confetti', 'fireworks', 'balloon', 'popper']],
  [/مفاجا|مفاجئ|مفاجئة|سحر|دهش/i, ['star struck', 'exploding', 'magic', 'sparkles', 'astonished']],
  [/اول|أول|المركز الاول|الأول|ذهب/i, ['1st', 'trophy', 'crown']],
  [/ثان|الثاني|فضة/i, ['2nd']],
  [/ثالث|الثالث|برونز/i, ['3rd']],
  [/كاس|كأس|بطولة|جائزة|ميدالية/i, ['trophy', 'medal', 'crown']],
  [/نار|حماس|شعل/i, ['fire', 'rocket', 'collision', 'heart on fire']],
  [/قلب|حب|قلوب/i, ['heart']],
  [/نجم|نجوم|تميز/i, ['star', 'sparkles']],
  [/تاج|ملك/i, ['crown']],
  [/فكرة|ذكي|عبقري|مصباح|لمبة/i, ['light bulb', 'brain', 'exploding']],
  [/علم|دول|راية|مصر|السعودية|سعود|فلسطين|امارات|إمارات|مغرب|اردن|أردن|عراق|سوريا|كويت|قطر|عمان|بحرين|تونس|جزائر|لبنان|ليبيا|سودان|يمن/i, ['flag']],
  [/ضحك|سعيد|فرح|ابتسام/i, ['grinning', 'joy', 'smiling', 'laugh']],
  [/حزن|بكا|زعل/i, ['crying', 'sad', 'pensive', 'frowning']],
  [/غضب|عصب/i, ['angry', 'rage']],
  [/تخرج|دراسة|كتاب|مدرسة|قلم/i, ['graduation', 'book', 'pencil', 'memo', 'microscope']],
  [/صاروخ|فضاء|قمر|شمس/i, ['rocket', 'moon', 'sun', 'globe']],
  [/100|مية|مئة|ميه/i, ['hundred']]
];

const CATEGORIES = ['All', ...Array.from(new Set(ALL_EMOJIS.map((e) => e.category)))];

let transparentPlaceholderUrl: string | null = null;
function getTransparentPlaceholderDataURL(): string {
  if (transparentPlaceholderUrl) return transparentPlaceholderUrl;
  const c = document.createElement('canvas');
  c.width = 240;
  c.height = 240;
  transparentPlaceholderUrl = c.toDataURL('image/png');
  return transparentPlaceholderUrl;
}

let activeCategory = 'All';
let searchQuery = '';
let pasteSize = store.get<number>('emoji_size', 112);
let autoCloseOnPaste = store.get<boolean>('emoji_autoclose', false);
let cascadeIdx = 0;
let outsideAbort: AbortController | null = null;

// Live animated emoji DOM overlay layer synced with Excalidraw scene elements
interface AnimEmojiNode {
  wrap: HTMLDivElement;
  img: HTMLImageElement;
  url: string;
}

let emojiAnimHost: HTMLDivElement | null = null;
const animEmojiNodes = new Map<string, AnimEmojiNode>();

function ensureEmojiAnimHost(): HTMLDivElement | null {
  const icCanvas = document.querySelector('.excalidraw canvas.excalidraw__canvas.interactive');
  const parent = icCanvas?.parentNode as HTMLElement | null;
  if (!parent) return null;
  if (!emojiAnimHost) {
    emojiAnimHost = document.createElement('div');
    emojiAnimHost.id = 'nb-emoji-anim-layer';
    emojiAnimHost.setAttribute('aria-hidden', 'true');
  }
  if (emojiAnimHost.parentNode !== parent) {
    parent.insertBefore(emojiAnimHost, icCanvas);
  }
  return emojiAnimHost;
}

export function clearAnimatedEmojis(): void {
  animEmojiNodes.forEach((n) => n.wrap.remove());
  animEmojiNodes.clear();
  if (emojiAnimHost) {
    emojiAnimHost.remove();
    emojiAnimHost = null;
  }
}

export function syncAnimatedEmojis(elements: NbElement[], appState: NbAppState): void {
  if (!elements || !appState) return;
  const emojiEls = elements.filter(
    (e) =>
      !e.isDeleted &&
      !(e.customData && e.customData.nbHidden) &&
      e.opacity !== 0 &&
      typeof e.customData?.nbAnimatedEmojiUrl === 'string' &&
      e.customData.nbAnimatedEmojiUrl.length > 0
  );

  if (!emojiEls.length) {
    if (animEmojiNodes.size) {
      animEmojiNodes.forEach((n) => n.wrap.remove());
      animEmojiNodes.clear();
    }
    return;
  }

  const host = ensureEmojiAnimHost();
  if (!host) return;

  const liveIds = new Set(emojiEls.map((e) => e.id));
  for (const [id, rec] of animEmojiNodes) {
    if (!liveIds.has(id)) {
      rec.wrap.remove();
      animEmojiNodes.delete(id);
    }
  }

  const z = appState.zoom?.value || 1;
  const scrollX = appState.scrollX || 0;
  const scrollY = appState.scrollY || 0;
  const vw = appState.width || window.innerWidth;
  const vh = appState.height || window.innerHeight;

  for (const e of emojiEls) {
    const url = resolveEmojiAssetUrl(String(e.customData!.nbAnimatedEmojiUrl));
    if (!url) continue;

    let rec = animEmojiNodes.get(e.id);
    if (!rec) {
      const wrap = document.createElement('div');
      wrap.className = 'nb-anim-emoji-el';
      const img = document.createElement('img');
      img.src = url;
      img.alt = String(e.customData?.nbAnimatedEmojiName || 'Emoji');
      img.decoding = 'async';
      img.draggable = false;
      wrap.appendChild(img);
      host.appendChild(wrap);
      rec = { wrap, img, url };
      animEmojiNodes.set(e.id, rec);
    } else {
      if (rec.wrap.parentNode !== host) host.appendChild(rec.wrap);
      if (rec.url !== url) {
        rec.url = url;
        rec.img.src = url;
      }
    }

    const sx = (e.x + scrollX) * z;
    const sy = (e.y + scrollY) * z;
    const sw = Math.max(1, Math.abs(e.width || 0) * z);
    const sh = Math.max(1, Math.abs(e.height || 0) * z);

    const culled = sx + sw < -60 || sy + sh < -60 || sx > vw + 60 || sy > vh + 60;
    if (culled) {
      if (rec.wrap.style.display !== 'none') rec.wrap.style.display = 'none';
      continue;
    }
    if (rec.wrap.style.display === 'none') rec.wrap.style.display = 'block';

    const scaleX = Array.isArray(e.scale) && e.scale[0] < 0 ? -1 : 1;
    const scaleY = Array.isArray(e.scale) && e.scale[1] < 0 ? -1 : 1;
    const rot = e.angle ? `rotate(${e.angle}rad)` : '';
    const flip = scaleX !== 1 || scaleY !== 1 ? ` scale(${scaleX}, ${scaleY})` : '';
    const tf = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) ${rot}${flip}`.trim();
    const op = String((e.opacity == null ? 100 : e.opacity) / 100);
    const zi = String(getElementEmbedZIndex(e.id));

    if (rec.wrap.style.width !== `${sw.toFixed(2)}px`) rec.wrap.style.width = `${sw.toFixed(2)}px`;
    if (rec.wrap.style.height !== `${sh.toFixed(2)}px`) rec.wrap.style.height = `${sh.toFixed(2)}px`;
    if (rec.wrap.style.transform !== tf) rec.wrap.style.transform = tf;
    if (rec.wrap.style.opacity !== op) rec.wrap.style.opacity = op;
    if (rec.wrap.style.zIndex !== zi) rec.wrap.style.zIndex = zi;
  }
}

function matchesQuery(item: TelegramEmojiEntry, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (
    item.name.toLowerCase().includes(q) ||
    item.category.toLowerCase().includes(q) ||
    (CATEGORY_LABELS[item.category] || '').toLowerCase().includes(q)
  ) {
    return true;
  }
  for (const [rx, terms] of ARABIC_ALIASES) {
    if (rx.test(rawQuery)) {
      if (terms.some((t) => item.name.toLowerCase().includes(t) || item.category.toLowerCase().includes(t))) {
        return true;
      }
    }
  }
  return false;
}

export async function pasteTelegramEmoji(entry: TelegramEmojiEntry, size = pasteSize): Promise<void> {
  if (!api) {
    toast('افتح السبورة أولاً لإدراج الإيموجي', 'err');
    return;
  }
  try {
    const width = size;
    const height = size;
    const center = viewCenter(width, height);
    const step = (cascadeIdx++ % 6) - 2.5;
    const x = center.x + step * 24;
    const y = center.y + step * 18;
    const fileId = uid();

    api.addFiles([
      {
        id: fileId,
        dataURL: getTransparentPlaceholderDataURL(),
        mimeType: 'image/png',
        created: Date.now()
      }
    ]);

    const elItem = newEl({
      type: 'image',
      x,
      y,
      width,
      height,
      fileId,
      status: 'saved',
      scale: [1, 1],
      link: null,
      customData: {
        nbAnimatedEmojiUrl: entry.url,
        nbAnimatedEmojiName: entry.name
      }
    });

    addElements([elItem], true);
    syncAnimatedEmojis(api.getSceneElements(), api.getAppState());

    toast(`تم لصق "${entry.name}" متحركاً على السبورة`, 'ok');
    if (autoCloseOnPaste) closeEmojiPicker();
    else focusCanvas();
  } catch {
    toast('تعذر لصق الإيموجي على السبورة', 'err');
  }
}

function positionPicker(pop: HTMLElement): void {
  const btn = document.querySelector<HTMLElement>('[data-tool="emoji"]');
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pw = Math.min(392, vw - 20);
  const ph = Math.min(500, vh - 24);
  pop.style.width = pw + 'px';
  pop.style.height = ph + 'px';

  if (btn) {
    const r = btn.getBoundingClientRect();
    let left = r.left - pw - 10;
    if (left < 10) left = r.right + 10;
    if (left + pw > vw - 10) left = Math.max(10, vw - pw - 10);
    let top = r.top - 12;
    if (top + ph > vh - 10) top = Math.max(10, vh - ph - 10);
    if (top < 10) top = 10;
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  } else {
    pop.style.left = Math.max(10, (vw - pw) / 2) + 'px';
    pop.style.top = Math.max(10, (vh - ph) / 2) + 'px';
  }
}

export function closeEmojiPicker(): void {
  outsideAbort?.abort();
  outsideAbort = null;
  const pop = $('#nb-emoji-pop');
  if (pop) pop.remove();
  const btn = document.querySelector<HTMLElement>('[data-tool="emoji"]');
  if (btn) btn.classList.remove('active');
}

export function destroyEmojiPicker(): void {
  closeEmojiPicker();
  clearAnimatedEmojis();
}

export function toggleEmojiPicker(): void {
  const existing = $('#nb-emoji-pop');
  if (existing) {
    closeEmojiPicker();
    return;
  }
  openEmojiPicker();
}

export function openEmojiPicker(): void {
  closeEmojiPicker();

  const pop = el('div', { id: 'nb-emoji-pop', class: 'nb-emoji-pop', dir: 'rtl' });

  // Header
  const head = el('div', { class: 'nb-emoji-head' });
  head.append(
    el('span', { class: 'nb-emoji-hic' }, ic('smile', 16)),
    el('b', { class: 'nb-emoji-title' }, 'إيموجي'),
    el('span', { class: 'nb-emoji-cnt' }, String(ALL_EMOJIS.length))
  );
  const closeBtn = el('button', { class: 'nb-ibtn sm', type: 'button', title: 'إغلاق' }, ic('x', 14));
  closeBtn.onclick = () => closeEmojiPicker();
  head.appendChild(closeBtn);

  // Search bar
  const searchWrap = el('div', { class: 'nb-emoji-search' });
  const searchIcon = el('span', { class: 'nb-emoji-sic' }, ic('search', 14));
  const searchInp = el('input', {
    type: 'text',
    value: searchQuery,
    placeholder: 'ابحث بالعربية أو الإنجليزية (لايك، احتفال، علم، heart...)'
  }) as HTMLInputElement;
  const clearBtn = el('button', { type: 'button', class: 'nb-emoji-clr', title: 'مسح البحث' }, ic('x', 12));
  clearBtn.style.display = searchQuery ? 'grid' : 'none';
  searchWrap.append(searchIcon, searchInp, clearBtn);

  // Category chips
  const catsBar = el('div', { class: 'nb-emoji-cats' });

  // Grid
  const gridWrap = el('div', { class: 'nb-emoji-grid-wrap' });
  const grid = el('div', { class: 'nb-emoji-grid' });
  gridWrap.appendChild(grid);

  // Footer controls (size + auto-close)
  const foot = el('div', { class: 'nb-emoji-foot' });
  const sizeGroup = el('div', { class: 'nb-emoji-sizes' }, '<span>الحجم:</span>');
  [
    [72, 'صغير'],
    [112, 'متوسط'],
    [160, 'كبير']
  ].forEach(([sz, label]) => {
    const b = el(
      'button',
      { type: 'button', class: 'nb-emoji-sz' + (pasteSize === sz ? ' on' : '') },
      String(label)
    );
    b.onclick = () => {
      pasteSize = Number(sz);
      store.set('emoji_size', pasteSize);
      sizeGroup.querySelectorAll('.nb-emoji-sz').forEach((n) => n.classList.remove('on'));
      b.classList.add('on');
    };
    sizeGroup.appendChild(b);
  });

  const autoLbl = el('label', { class: 'nb-emoji-autoclose' });
  const autoCb = el('input', { type: 'checkbox' }) as HTMLInputElement;
  autoCb.checked = autoCloseOnPaste;
  autoCb.onchange = () => {
    autoCloseOnPaste = autoCb.checked;
    store.set('emoji_autoclose', autoCloseOnPaste);
  };
  autoLbl.append(autoCb, el('span', {}, 'إغلاق بعد اللصق'));
  foot.append(sizeGroup, autoLbl);

  pop.append(head, searchWrap, catsBar, gridWrap, foot);
  document.body.appendChild(pop);
  positionPicker(pop);

  const btn = document.querySelector<HTMLElement>('[data-tool="emoji"]');
  if (btn) btn.classList.add('active');

  const renderCats = () => {
    catsBar.innerHTML = '';
    CATEGORIES.forEach((cat) => {
      const lbl = CATEGORY_LABELS[cat] || cat;
      const b = el(
        'button',
        { type: 'button', class: 'nb-emoji-cat' + (activeCategory === cat ? ' on' : '') },
        esc(lbl)
      );
      b.onclick = () => {
        activeCategory = cat;
        renderCats();
        renderGrid();
      };
      catsBar.appendChild(b);
    });
  };

  let renderLimit = 90;
  let loadMoreObserver: IntersectionObserver | null = null;

  const renderGrid = (resetLimit = true) => {
    if (resetLimit) renderLimit = 90;
    loadMoreObserver?.disconnect();
    grid.innerHTML = '';

    const filtered = ALL_EMOJIS.filter((item) => {
      if (activeCategory !== 'All' && item.category !== activeCategory) return false;
      return matchesQuery(item, searchQuery);
    });

    if (!filtered.length) {
      grid.appendChild(
        el('div', { class: 'nb-emoji-empty' }, 'لا توجد نتائج مطابقة لبحثك — جرّب كلمة أخرى')
      );
      return;
    }

    const slice = filtered.slice(0, renderLimit);
    const frag = document.createDocumentFragment();
    slice.forEach((entry) => {
      const card = el('div', {
        class: 'nb-emoji-item',
        role: 'button',
        tabindex: '0',
        title: `انقر للصق "${entry.name}" متحركاً على السبورة`
      });

      const img = document.createElement('img');
      img.src = resolveEmojiAssetUrl(entry.url);
      img.alt = entry.name;
      img.loading = 'lazy';
      img.decoding = 'async';

      const nm = el('span', { class: 'nb-emoji-nm' }, esc(entry.name));

      const copyBtn = el(
        'button',
        {
          type: 'button',
          class: 'nb-emoji-copy',
          title: 'نسخ كود HTML للإيموجي'
        },
        ic('code', 11)
      );
      copyBtn.onclick = async (ev) => {
        ev.stopPropagation();
        try {
          await navigator.clipboard.writeText(entry.code);
          toast(`تم نسخ كود "${entry.name}"`, 'ok');
        } catch {
          toast('تعذر نسخ الكود إلى الحافظة', 'err');
        }
      };

      card.onclick = () => void pasteTelegramEmoji(entry, pasteSize);
      card.onkeydown = (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          void pasteTelegramEmoji(entry, pasteSize);
        }
      };

      card.append(img, nm, copyBtn);
      frag.appendChild(card);
    });

    grid.appendChild(frag);

    if (filtered.length > renderLimit) {
      const sentinel = el(
        'button',
        { type: 'button', class: 'nb-emoji-more' },
        `عرض المزيد (${filtered.length - renderLimit})`
      );
      const loadNext = () => {
        renderLimit += 90;
        renderGrid(false);
      };
      sentinel.onclick = loadNext;
      grid.appendChild(sentinel);

      if (typeof IntersectionObserver !== 'undefined') {
        loadMoreObserver = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) {
              loadNext();
            }
          },
          { root: gridWrap, rootMargin: '120px' }
        );
        loadMoreObserver.observe(sentinel);
      }
    }
  };

  searchInp.oninput = () => {
    searchQuery = searchInp.value;
    clearBtn.style.display = searchQuery ? 'grid' : 'none';
    renderGrid();
  };
  clearBtn.onclick = () => {
    searchQuery = '';
    searchInp.value = '';
    clearBtn.style.display = 'none';
    renderGrid();
    searchInp.focus();
  };

  renderCats();
  renderGrid();
  setTimeout(() => searchInp.focus(), 40);

  outsideAbort = new AbortController();
  const sig = outsideAbort.signal;
  setTimeout(() => {
    document.addEventListener(
      'mousedown',
      (ev) => {
        const tgt = ev.target as HTMLElement | null;
        if (!tgt) return;
        if (pop.contains(tgt) || tgt.closest('[data-tool="emoji"]')) return;
        closeEmojiPicker();
      },
      { signal: sig }
    );
    window.addEventListener(
      'resize',
      () => {
        if (pop.isConnected) positionPicker(pop);
      },
      { signal: sig }
    );
  }, 10);
}
