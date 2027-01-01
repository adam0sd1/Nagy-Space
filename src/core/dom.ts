import { ic } from './icons';

export const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document): T | null =>
  r.querySelector<T>(s);

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const rnd = (): number => Math.floor(Math.random() * 2 ** 31);
export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export const isTyping = (t: EventTarget | null): boolean =>
  !!(t && (t as Element).closest && (t as Element).closest("input,textarea,select,[contenteditable]:not([contenteditable='false'])"));

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, any> | null,
  html?: string
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k === 'value') (e as any).value = v;
      else if (k.startsWith('on') && typeof v === 'function') (e as any)[k] = v;
      else e.setAttribute(k, v);
    }
  }
  if (html !== undefined) e.innerHTML = html;
  return e;
}

/* ---------- toast ---------- */
let toastT: ReturnType<typeof setTimeout> | null = null;
export function toast(msg: string, type: 'info' | 'ok' | 'err' = 'info'): void {
  const t = $('#nb-toast');
  if (!t) return;
  t.innerHTML = ic(({ info: 'info', ok: 'check', err: 'alert' } as Record<string, string>)[type] || 'info', 16) + `<span>${esc(msg)}</span>`;
  t.className = 'show ' + type;
  if (toastT) clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ---------- progress ---------- */
export function progress(label: string, frac: number | null): void {
  const p = $('#nb-progress');
  if (!p) return;
  const pic = $('#nb-prog-ic');
  const ptxt = $('#nb-prog-txt');
  const pbar = $('#nb-prog-bar');
  if (pic) pic.innerHTML = ic('loader', 15);
  if (ptxt) ptxt.textContent = label;
  p.classList.add('show');
  p.classList.toggle('indet', frac == null);
  if (frac != null && pbar) pbar.style.width = Math.round(frac * 100) + '%';
}

export const progressDone = (): void => {
  $('#nb-progress')?.classList.remove('show');
};

/* ---------- tooltips ---------- */
export function initTooltipsAndModalChrome(signal?: AbortSignal): void {
  const tipEl = $('#nb-tip');
  const showTip = (t: Element) => {
    if (!tipEl) return;
    const [name, key] = (t.getAttribute('data-tip') || '').split('|');
    tipEl.innerHTML = `<span>${esc(name)}</span>` + (key ? `<kbd>${esc(key)}</kbd>` : '');
    const r = t.getBoundingClientRect();
    tipEl.classList.add('show');
    const tw = tipEl.offsetWidth;
    const th = tipEl.offsetHeight;
    let top = r.bottom + 8;
    if (top + th > innerHeight - 6) top = r.top - th - 8;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(6, Math.min(innerWidth - tw - 6, left));
    tipEl.style.top = top + 'px';
    tipEl.style.left = left + 'px';
  };
  const hideTip = () => tipEl?.classList.remove('show');

  document.addEventListener(
    'pointerover',
    (e) => {
      const target = e.target as Element | null;
      const t = target?.closest?.('[data-tip]');
      if (t && !document.querySelector('.nb-panel.dragging,.nb-panel.resizing')) showTip(t);
      else hideTip();
    },
    { signal }
  );
  document.addEventListener('pointerdown', hideTip, { capture: true, signal });

  const mx = $('#nb-modal-x');
  if (mx) {
    mx.innerHTML = ic('x', 16);
    mx.onclick = () => nbCloseModal();
  }
  $('#nb-modal-wrap')?.addEventListener(
    'pointerdown',
    (e) => {
      if ((e.target as HTMLElement).id === 'nb-modal-wrap') nbCloseModal();
    },
    { signal }
  );
}

/* ---------- modal ---------- */
export interface ModalAction {
  label: string;
  icon?: string;
  cls?: string;
  onClick: () => void;
}

let modalOnClose: (() => void) | null = null;

export function nbModal(
  title: string,
  iconName: string,
  bodyNode: Node,
  actions?: ModalAction[],
  opts: { onClose?: () => void } = {}
): void {
  const mt = $('#nb-modal-title');
  const mic = $('#nb-modal-ic');
  const b = $('#nb-modal-body');
  const f = $('#nb-modal-foot');
  if (mt) mt.textContent = title;
  if (mic) mic.innerHTML = ic(iconName, 17);
  if (b) {
    b.innerHTML = '';
    b.appendChild(bodyNode);
  }
  if (f) {
    f.innerHTML = '';
    (actions || []).forEach((a) => {
      const btn = el(
        'button',
        { class: 'nb-btn' + (a.cls ? ' ' + a.cls : '') },
        (a.icon ? ic(a.icon, 15) : '') + `<span>${esc(a.label)}</span>`
      );
      btn.onclick = a.onClick;
      f.appendChild(btn);
    });
  }
  modalOnClose = opts.onClose || null;
  $('#nb-modal-wrap')?.classList.add('show');
}

export function nbCloseModal(): void {
  $('#nb-modal-wrap')?.classList.remove('show');
  if (modalOnClose) {
    const f = modalOnClose;
    modalOnClose = null;
    f();
  }
}

export const modalOpen = (): boolean => !!$('#nb-modal-wrap')?.classList.contains('show');

/* ---------- shared small UI builders ---------- */
export function switchEl(checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const l = el('label', { class: 'nb-switch' });
  const i = el('input', { type: 'checkbox' });
  i.checked = checked;
  i.onchange = () => onChange(i.checked);
  l.append(i, el('span'));
  return l;
}

export function setRow(icon: string, label: string, desc: string, ctrl: HTMLElement): HTMLDivElement {
  const r = el(
    'div',
    { class: 'nb-srow' },
    `<span class="nb-srow-ic">${ic(icon, 16)}</span><div class="nb-srow-txt"><b>${label}</b>${desc ? `<small>${desc}</small>` : ''}</div>`
  );
  r.appendChild(ctrl);
  return r;
}

export interface SegOption<T = any> {
  v: T;
  icon?: string;
  text?: string;
  tip?: string;
  size?: number;
  cls?: string;
  label?: string;
}

export function segEl<T>(
  options: SegOption<T>[],
  current: T | '__mixed',
  onPick: (v: T) => void,
  extraCls?: string
): HTMLDivElement {
  const seg = el('div', { class: 'nb-seg' + (extraCls ? ' ' + extraCls : '') });
  options.forEach((o) => {
    const on = current !== '__mixed' && JSON.stringify(o.v) === JSON.stringify(current);
    const b = el(
      'button',
      { class: (on ? 'on' : '') + (o.cls ? ' ' + o.cls : ''), 'data-tip': o.tip || '' },
      (o.icon ? ic(o.icon, o.size || 17) : '') + (o.text ? `<span>${o.text}</span>` : '') + (o.label ? `<span class="nb-icon-label">${o.label}</span>` : '')
    );
    b.onclick = () => {
      seg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onPick(o.v);
    };
    seg.appendChild(b);
  });
  return seg;
}

export const sub = (t: string): HTMLDivElement => el('div', { class: 'nb-sub' }, t);

export type ActGridItem = [icon: string, tip: string, fn: () => void, disabled?: boolean, cls?: string, label?: string];

export function actGrid(items: ActGridItem[]): HTMLDivElement {
  const g = el('div', { class: 'nb-actgrid' });
  items.forEach(([icon, tip, fn, disabled, cls, label]) => {
    const b = el('button', { 'data-tip': tip, class: (cls || '') + (label ? ' labeled' : ''), 'aria-label': tip.split('|')[0] }, ic(icon, 17) + (label ? `<span class="nb-icon-label">${label}</span>` : ''));
    if (disabled) b.disabled = true;
    b.onclick = fn;
    g.appendChild(b);
  });
  return g;
}
