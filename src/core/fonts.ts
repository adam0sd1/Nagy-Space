import { rnd, toast } from './dom';
import { api, hooks } from './state';
import { saveUi, uiPrefs } from './storage';
import type { NbElement } from '../types/board';

export const GF_URL =
  'https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&family=Lalezar&family=Changa:wght@400;700&family=Tajawal:wght@400;700&family=Lemonada&family=El+Messiri&family=Reem+Kufi&family=Rakkas&family=Oi&family=Amiri&family=Blaka+Hollow&family=Gulzar&display=swap';

export const FONTS = [
  'Cairo',
  'Lalezar',
  'Changa',
  'Tajawal',
  'Lemonada',
  'El Messiri',
  'Reem Kufi',
  'Rakkas',
  'Oi',
  'Amiri',
  'Blaka Hollow',
  'Gulzar'
];

export const FONT_META: Record<string, string> = {
  Cairo: 'عصري',
  Lalezar: 'عريض',
  Changa: 'كوفي حديث',
  Tajawal: 'هندسي',
  Lemonada: 'مرح',
  'El Messiri': 'أنيق',
  'Reem Kufi': 'كوفي',
  Rakkas: 'عناوين',
  Oi: 'زخرفي',
  Amiri: 'نسخ',
  'Blaka Hollow': 'مفرّغ',
  Gulzar: 'نستعليق'
};

export interface FontSlot {
  id: number;
  fam: string;
  def: string;
  name: string;
  icon: string;
  desc: string;
}

export const SLOTS: FontSlot[] = [
  { id: 1, fam: 'Virgil', def: 'Virgil', name: 'يدوي', icon: 'pencil', desc: 'النمط اليدوي الافتراضي' },
  { id: 2, fam: 'Helvetica', def: 'Helvetica', name: 'عادي', icon: 'type', desc: 'النمط العادي' },
  { id: 3, fam: 'Cascadia', def: 'Cascadia', name: 'كود', icon: 'code', desc: 'النمط أحادي المسافة' }
];

export const slotOf = (id: number | string): FontSlot | undefined => SLOTS.find((s) => s.id === +id);

const fontCssCache: Record<string, Promise<string>> = {};
let nbFontFaces: FontFace[] = [];
let fontJob = 0;

function fetchFontCss(name: string): Promise<string> {
  if (!fontCssCache[name]) {
    fontCssCache[name] = fetch(
      'https://fonts.googleapis.com/css2?family=' + name.replace(/ /g, '+') + ':wght@400;700&display=swap'
    )
      .then((r) => {
        if (!r.ok) throw new Error('font');
        return r.text();
      })
      .catch((e) => {
        delete fontCssCache[name];
        throw e;
      });
  }
  return fontCssCache[name];
}

export async function applyFonts(silent = false): Promise<boolean> {
  const job = ++fontJob;
  const faces: FontFace[] = [];
  let failed = false;
  for (const slot of SLOTS) {
    const name = uiPrefs.fontMap[slot.id];
    if (!name) continue;
    try {
      const css = await fetchFontCss(name);
      for (const m of css.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]+)\}/g)) {
        const subset = m[1] || '';
        const body = m[2];
        if (uiPrefs.arabicOnly && subset && subset !== 'arabic') continue;
        const url = (body.match(/url\((https:[^)]+)\)/) || [])[1];
        const ur = (body.match(/unicode-range:\s*([^;]+);/) || [])[1];
        const wt = (body.match(/font-weight:\s*(\d+)/) || [])[1] || '400';
        if (url) {
          faces.push(
            new FontFace(slot.fam, `url(${url})`, Object.assign({ weight: wt }, ur ? { unicodeRange: ur } : {}))
          );
        }
      }
    } catch {
      failed = true;
    }
  }
  await Promise.all(faces.map((f) => f.load().catch(() => {})));
  if (job !== fontJob) return false;
  nbFontFaces.forEach((f) => document.fonts.delete(f));
  nbFontFaces = faces;
  faces.forEach((f) => document.fonts.add(f));
  forceTextRepaint();
  if (failed && !silent) toast('تعذر تحميل بعض الخطوط — تحقق من الاتصال', 'err');
  return !failed;
}

export function fontForTarget(t: 'all' | number): string {
  if (t === 'all') {
    const a = uiPrefs.fontMap;
    return a[1] === a[2] && a[2] === a[3] ? a[1] : '__mixed';
  }
  return uiPrefs.fontMap[t] || '';
}

export function setFont(name: string, target?: 'all' | number): void {
  const tgt = target === undefined ? uiPrefs.fontTarget : target;
  if (tgt === 'all') SLOTS.forEach((s) => (uiPrefs.fontMap[s.id] = name));
  else {
    uiPrefs.fontMap[tgt] = name;
    if (api) api.updateScene({ appState: { currentItemFontFamily: +tgt } });
  }
  saveUi();
  hooks.rebuild('fonts');
  hooks.schedulePropsRebuild();
  applyFonts().then((ok) => {
    if (!ok) return;
    const sl = slotOf(tgt as number);
    const where = tgt === 'all' ? '' : ' لنمط «' + (sl ? sl.name : '') + '»';
    toast(name ? `تم تطبيق خط «${name}»${where}` : 'تمت استعادة الخط الافتراضي' + where, 'ok');
  });
}

const FAM_CSS: Record<number, string> = {
  1: 'Virgil, Segoe UI Emoji',
  2: 'Helvetica, Segoe UI Emoji',
  3: 'Cascadia, Segoe UI Emoji'
};
const DEFAULT_LH: Record<number, number> = { 1: 1.25, 2: 1.15, 3: 1.2 };
const measureCtx = document.createElement('canvas').getContext('2d')!;

export function wrapLines(text: string, maxWidth?: number | null): string[] {
  const raw = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  if (!maxWidth || maxWidth <= 0) return raw;
  const out: string[] = [];
  for (const para of raw) {
    if (!para || measureCtx.measureText(para).width <= maxWidth) {
      out.push(para);
      continue;
    }
    const words = para.split(/(\s+)/);
    let line = '';
    for (const tok of words) {
      if (!tok) continue;
      if (measureCtx.measureText(line + tok).width <= maxWidth) {
        line += tok;
        continue;
      }
      if (line.trimEnd()) {
        out.push(line.trimEnd());
        line = tok.trimStart();
      } else {
        let chunk = '';
        for (const ch of tok) {
          if (measureCtx.measureText(chunk + ch).width > maxWidth && chunk) {
            out.push(chunk);
            chunk = ch;
          } else chunk += ch;
        }
        line = chunk;
      }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

export function measureTextBox(
  text: string | undefined,
  size: number,
  fam: number,
  lh?: number,
  maxWidth?: number | null
): { width: number; height: number } {
  measureCtx.font = `${size}px ${FAM_CSS[fam] || FAM_CSS[1]}`;
  const lines = wrapLines(text || '', maxWidth);
  let w = 0;
  for (const l of lines) w = Math.max(w, measureCtx.measureText(l).width);
  return { width: Math.ceil(w), height: lines.length * size * (lh || DEFAULT_LH[fam] || 1.25) };
}

export function textPatch(t: NbElement, changes: Partial<NbElement>, scene: NbElement[]): NbElement {
  const n: NbElement = { ...t, ...changes };
  if (changes.fontFamily && !changes.lineHeight) n.lineHeight = DEFAULT_LH[changes.fontFamily] || n.lineHeight;
  const c = t.containerId ? scene.find((e) => e.id === t.containerId) : undefined;
  const maxW = c ? Math.max(10, c.width - 10) : null;
  const m = measureTextBox(n.text, n.fontSize || 20, n.fontFamily || 1, n.lineHeight, maxW);
  if (c) {
    const pad = 5;
    n.width = Math.min(m.width, Math.max(10, c.width - pad * 2));
    n.height = m.height;
    n.x =
      n.textAlign === 'left'
        ? c.x + pad
        : n.textAlign === 'right'
        ? c.x + c.width - pad - n.width
        : c.x + (c.width - n.width) / 2;
    n.y =
      n.verticalAlign === 'top'
        ? c.y + pad
        : n.verticalAlign === 'bottom'
        ? c.y + c.height - pad - n.height
        : c.y + (c.height - n.height) / 2;
  } else {
    const a = t.textAlign;
    const ax = a === 'right' ? t.x + t.width : a === 'center' ? t.x + t.width / 2 : t.x;
    n.width = m.width;
    n.height = m.height;
    n.x = a === 'right' ? ax - n.width : a === 'center' ? ax - n.width / 2 : ax;
  }
  return n;
}

export function forceTextRepaint(): void {
  if (!api) return;
  api.updateScene({
    elements: api.getSceneElements().map((e) => {
      if (e.type !== 'text') return e;
      if (e.containerId) return { ...e, version: e.version + 1, versionNonce: rnd() };
      const m = measureTextBox(e.text, e.fontSize || 20, e.fontFamily || 1, e.lineHeight);
      const a = e.textAlign;
      const ax = a === 'right' ? e.x + e.width : a === 'center' ? e.x + e.width / 2 : e.x;
      const x = a === 'right' ? ax - m.width : a === 'center' ? ax - m.width / 2 : ax;
      return { ...e, width: m.width, height: m.height, x, version: e.version + 1, versionNonce: rnd() };
    })
  });
}
