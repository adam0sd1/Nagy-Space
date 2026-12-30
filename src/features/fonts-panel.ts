import { $, el, esc, segEl } from '../core/dom';
import { FONT_META, FONTS, fontForTarget, setFont, SLOTS, slotOf } from '../core/fonts';
import { ic } from '../core/icons';
import { hooks } from '../core/state';
import { saveUi, uiPrefs } from '../core/storage';

const TARGET_OPTS = [
  { v: 'all' as const, text: 'الكل', tip: 'كل الأنماط' },
  { v: 1, icon: 'pencil', tip: 'نمط يدوي', size: 15 },
  { v: 2, icon: 'type', tip: 'نمط عادي', size: 15 },
  { v: 3, icon: 'code', tip: 'نمط كود', size: 15 }
];

export function closePop(): void {
  const p = $('#nb-pop');
  if (p) p.remove();
}

export function openFontMenu(anchor: HTMLElement, target?: 'all' | number): void {
  closePop();
  const tgt = target === undefined ? uiPrefs.fontTarget : target;
  const curName = fontForTarget(tgt);
  const pop = el('div', { class: 'nb-pop', id: 'nb-pop' });
  ([['', 'Default', 'الخط الافتراضي']] as [string, string, string][])
    .concat(FONTS.map((f) => [f, f, 'سبورة نجي أبجد هوز']))
    .forEach(([v, name, sample]) => {
      const on = v === curName;
      const it = el(
        'button',
        { class: 'nb-pop-item' + (on ? ' on' : '') },
        `<span class="pn">${esc(name)}${v ? `<br><small style="color:var(--faint);font-weight:500">${esc(FONT_META[v] || '')}</small>` : ''}</span><span class="ps" style="font-family:${v ? `'${v}',sans-serif` : 'inherit'}">${sample}</span>${on ? ic('check', 14) : ''}`
      );
      it.onclick = () => {
        closePop();
        setFont(v, tgt);
      };
      pop.appendChild(it);
    });
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.width = Math.max(r.width, 270) + 'px';
  let top = r.bottom + 6;
  if (top + 380 > innerHeight) top = Math.max(8, r.top - Math.min(380, pop.offsetHeight) - 6);
  pop.style.top = top + 'px';
  pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, r.left)) + 'px';
}

export function buildFonts(body: HTMLElement): void {
  body.innerHTML = '';
  const tgt = uiPrefs.fontTarget;
  body.appendChild(el('div', { class: 'nb-label' }, 'تطبيق على'));
  body.appendChild(
    segEl(TARGET_OPTS, tgt, (v) => {
      uiPrefs.fontTarget = v;
      saveUi();
      hooks.rebuild('fonts');
    })
  );
  const cur = fontForTarget(tgt);
  const dd = el(
    'button',
    { class: 'nb-dd', style: 'margin-top:10px' },
    `<span class="nb-dd-name" style="font-family:${cur && cur !== '__mixed' ? `'${cur}',` : ''}var(--font)">${esc(cur === '__mixed' ? 'خطوط مختلفة' : cur || 'الخط الافتراضي')}</span>${ic('chevronDown', 15)}`
  );
  dd.onclick = (e) => {
    e.stopPropagation();
    openFontMenu(dd, tgt);
  };
  const fam = slotOf(tgt === 'all' ? 1 : tgt)!.fam;
  const prev = el(
    'div',
    { class: 'nb-font-prev', contenteditable: 'true', spellcheck: 'false', dir: 'auto', 'data-tip': 'معاينة كما تظهر على السبورة — قابلة للكتابة' },
    esc(uiPrefs.previewText || 'سبورة نجي — أبجد هوز')
  );
  prev.style.fontFamily = `'${fam}',var(--font)`;
  prev.oninput = () => {
    uiPrefs.previewText = prev.textContent || '';
    saveUi();
  };
  const slots = el('div', { class: 'nb-slots' });
  SLOTS.forEach((sl) =>
    slots.appendChild(el('div', { class: 'nb-slot' }, `${ic(sl.icon, 13)}<span>${sl.name}</span><b>${esc(uiPrefs.fontMap[sl.id] || sl.def)}</b>`))
  );
  const more = el('button', { class: 'nb-ibtn wide' }, ic('settings', 15) + '<span>إعدادات الخطوط المتقدمة</span>');
  more.onclick = () => hooks.openSettings('fonts');
  body.append(dd, prev, slots, more);
}

export function initFontsPanelListeners(signal?: AbortSignal): void {
  document.addEventListener(
    'pointerdown',
    (e) => {
      const t = e.target as Element | null;
      if (!t?.closest?.('#nb-pop,.nb-dd')) closePop();
    },
    { signal }
  );
}
