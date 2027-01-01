import { el, esc, segEl, sub, switchEl, toast, uid } from '../core/dom';
import { textPatch } from '../core/fonts';
import { ic } from '../core/icons';
import { bump, elBox, newEl, viewCenter, zoomBy } from '../core/scene';
import { api, canStudentEditElement, hooks } from '../core/state';
import { saveUi, uiPrefs } from '../core/storage';
import type { NbElement } from '../types/board';

const P = uiPrefs as any;
export interface ExtraCtx { targets: NbElement[]; texts: NbElement[]; mode: string; tool: string; s: any; scene: NbElement[] }

function savePref(k: string, v: any): void { P[k] = v; saveUi(); }
function wideBtn(label: string, icon: string, fn: () => void, cls = ''): HTMLButtonElement {
  const b = el('button', { class: 'nb-ibtn wide sm ' + cls, type: 'button' }, ic(icon, 14) + `<span>${esc(label)}</span>`);
  b.onclick = fn; return b;
}
function rangeRow(label: string, min: number, max: number, step: number, val: number, unit: string, fn: (v: number) => void): HTMLElement {
  const row = el('div', { class: 'nb-row' });
  const rng = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(val) }) as HTMLInputElement;
  const out = el('output', {}, `${val}${unit}`);
  rng.oninput = () => { out.textContent = `${rng.value}${unit}`; fn(+rng.value); };
  row.append(el('span', {}, esc(label)), rng, out);
  return row;
}
function toggleRow(label: string, val: boolean, fn: (v: boolean) => void): HTMLElement {
  const row = el('div', { class: 'nb-row' });
  row.append(el('span', {}, esc(label)), switchEl(val, fn));
  return row;
}
function patchEls(ids: Set<string>, fn: (e: NbElement) => NbElement, commit = true): void {
  if (!api) return;
  api.updateScene({ elements: api.getSceneElements().map((e) => (ids.has(e.id) && canStudentEditElement(e) ? bump(fn(e)) : e)), commitToHistory: commit });
}
const editableIds = (els: NbElement[]) => new Set(els.filter(canStudentEditElement).map((e) => e.id));

/* ---------------- hand / eraser / laser / pen ---------------- */
export function buildHand(b: HTMLElement): void {
  b.appendChild(el('p', { class: 'nb-note' }, ic('hand', 14) + '<span>اسحب السبورة للتحرك فيها، وعجلة الفأرة أو القرص للتكبير.</span>'));
  b.appendChild(wideBtn('ملاءمة كل المحتوى للشاشة', 'scan', () => {
    const els = api?.getSceneElements().filter((e) => !e.isDeleted) || [];
    if (els.length) api?.scrollToContent(els, { fitToViewport: true, animate: true });
  }));
  b.appendChild(wideBtn('العودة لنقطة البداية', 'home', () => api?.updateScene({ appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 } } as any })));
  const row = el('div', { class: 'nb-inline' });
  const zo = wideBtn('تصغير', 'zoomOut', () => zoomBy(0.8)); const zi = wideBtn('تكبير', 'zoomIn', () => zoomBy(1.25));
  zo.style.flex = zi.style.flex = '1'; row.append(zo, zi); b.appendChild(row);
}
export function buildEraser(b: HTMLElement): void {
  b.appendChild(sub('وضع المسح'));
  b.appendChild(segEl([
    { v: 'whole', icon: 'eraser', label: 'العنصر كله', tip: 'مسح العنصر كله' },
    { v: 'partial', icon: 'scissors', label: 'جزء من العنصر', tip: 'مسح جزء من خط القلم الحر فقط' }
  ], P.eraserMode || 'whole', (v) => { savePref('eraserMode', v); hooks.schedulePropsRebuild(); }));
  b.appendChild(rangeRow('حجم الممحاة', 6, 120, 2, P.eraserSize || 24, '', (v) => savePref('eraserSize', v)));
  b.appendChild(el('p', { class: 'nb-note' }, ic('info', 14) + '<span>الدائرة حول المؤشر توضح حجم المسح، وتتلون عند الوقوف على خط قابل للمسح الجزئي. الأشكال والنصوص تُمسح كاملة في وضع «العنصر كله» فقط.</span>'));
}
export function buildLaserExtra(b: HTMLElement): void {
  b.appendChild(sub('شكل المؤشر'));
  b.appendChild(segEl([
    { v: 'trail', icon: 'wave', label: 'أثر', tip: 'خط يتبع المؤشر ويختفي' },
    { v: 'dot', icon: 'circle', label: 'نقطة', tip: 'نقطة فقط' },
    { v: 'spotlight', icon: 'sun', label: 'تسليط ضوء', tip: 'تعتيم ما حول المؤشر' }
  ], P.laserMode || 'trail', (v) => { savePref('laserMode', v); hooks.schedulePropsRebuild(); }));
  b.appendChild(rangeRow('حجم المؤشر', 2, 40, 1, P.laserSize || 14, '', (v) => savePref('laserSize', v)));
  b.appendChild(rangeRow('مدة بقاء الأثر', 200, 4000, 100, P.laserFadeMs || 900, 'ms', (v) => savePref('laserFadeMs', v)));
}
export function buildPenExtra(b: HTMLElement, ctx: ExtraCtx): void {
  const color = ctx.s?.currentItemStrokeColor || '#F4F7FF';
  const w = Math.max(1, Math.min(14, (ctx.s?.currentItemStrokeWidth || 2) * 2));
  const prev = el('div', { class: 'nb-pen-preview', 'data-tip': 'معاينة الخط الحالي' },
    `<svg width="220" height="40" viewBox="0 0 220 40"><path d="M8 28 C 55 6, 90 34, 130 16 S 195 10, 212 22" fill="none" stroke="${esc(color)}" stroke-width="${w}" stroke-linecap="round"/></svg>`);
  b.appendChild(prev);
  b.appendChild(rangeRow('تنعيم الخط', 0, 100, 5, P.penSmoothing ?? 0, '%', (v) => savePref('penSmoothing', v)));
  b.appendChild(toggleRow('حساسية ضغط القلم الرقمي', !!P.penPressure, (v) => savePref('penPressure', v)));
  b.appendChild(rangeRow('زاوية سن الخط العربي', -60, 60, 1, P.nibAngle || 0, '°', (v) => savePref('nibAngle', v)));
  b.appendChild(el('p', { class: 'nb-note' }, ic('info', 14) + '<span>التنعيم والضغط يُطبقان على الخط عند الانتهاء منه. زاوية السن تعدّل رؤوس الفرشاة العربية.</span>'));
}

/* ---------------- arrow ---------------- */
export function buildArrowExtra(b: HTMLElement, ctx: ExtraCtx): void {
  const arrows = ctx.targets.filter((e) => e.type === 'arrow' || e.type === 'line');
  if (!arrows.length) { b.appendChild(el('p', { class: 'nb-note' }, '<span>ارسم سهمًا ثم حدّده لعرض زاويته وتسميته، مثل F أو v للمتجهات.</span>')); return; }
  const a = arrows[0];
  const pts = a.points || [[0, 0], [a.width, a.height]];
  const dx = pts[pts.length - 1][0] - pts[0][0]; const dy = pts[pts.length - 1][1] - pts[0][1];
  let deg = Math.atan2(-dy, dx) * 180 / Math.PI; if (deg < 0) deg += 360;
  const len = Math.hypot(dx, dy);
  b.appendChild(el('p', { class: 'nb-note' }, ic('arrow', 14) + `<span>الزاوية: <b dir="ltr">${deg.toFixed(1)}°</b> · الطول: <b dir="ltr">${len.toFixed(0)}</b></span>`));
  const bound = ctx.texts.find((t) => t.containerId === a.id);
  b.appendChild(sub('اسم السهم (متجه)'));
  const inp = el('input', { class: 'nb-input', placeholder: 'F / v / a …', value: bound?.text || '' }) as HTMLInputElement;
  inp.onchange = () => setArrowLabel(a, inp.value.trim());
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
  b.appendChild(inp);
  const headSize = a.customData?.nbHeadSize || 1;
  b.appendChild(rangeRow('حجم رأس السهم', 0.5, 3, 0.1, headSize, '×', (v) => {
    patchEls(editableIds(arrows), (e) => {
      const base = e.customData?.nbHeadBaseWidth || (e.strokeWidth || 2) / (e.customData?.nbHeadSize || 1);
      return { ...e, strokeWidth: Math.max(0.5, +(base * v).toFixed(2)), customData: { ...(e.customData || {}), nbHeadSize: v, nbHeadBaseWidth: base } };
    });
  }));
}
function setArrowLabel(a: NbElement, label: string): void {
  if (!api || !canStudentEditElement(a)) return;
  const scene = api.getSceneElements();
  const bound = scene.find((e) => e.type === 'text' && e.containerId === a.id);
  if (!label) {
    if (bound) api.updateScene({ elements: scene.map((e) => e.id === bound.id ? bump({ ...e, isDeleted: true }) : e.id === a.id ? bump({ ...e, boundElements: (e.boundElements || []).filter((x) => x.id !== bound.id) }) : e), commitToHistory: true });
    return;
  }
  if (bound) { api.updateScene({ elements: scene.map((e) => e.id === bound.id ? bump(textPatch(e, { text: label, originalText: label } as any, scene)) : e), commitToHistory: true }); return; }
  const box = elBox(a);
  const t = newEl({ type: 'text', x: (box.x1 + box.x2) / 2 - 20, y: (box.y1 + box.y2) / 2 - 14, width: 40, height: 28, text: label, originalText: label, fontSize: 20, fontFamily: 1, textAlign: 'center', verticalAlign: 'middle', containerId: a.id, strokeColor: a.strokeColor || '#F4F7FF', backgroundColor: 'transparent', roughness: 0 } as any);
  api.updateScene({ elements: [...scene.map((e) => e.id === a.id ? bump({ ...e, boundElements: [...(e.boundElements || []), { id: t.id, type: 'text' }] }) : e), t], commitToHistory: true });
  toast('تمت تسمية السهم', 'ok');
}

/* ---------------- text ---------------- */
function textFx(t: NbElement): any { return t.customData?.nbText || {}; }
function syncTextFx(t: NbElement, fx: any): void {
  if (!api) return;
  const scene = api.getSceneElements();
  const gid = (t.groupIds && t.groupIds[t.groupIds.length - 1]) || uid();
  const groups = [...new Set([...(t.groupIds || []), gid])];
  let els = scene.filter((e) => !(e.customData?.nbTextFx?.forId === t.id));
  els = els.map((e) => e.id === t.id ? bump({ ...e, groupIds: groups, angle: fx.italic ? -0.06 : (e.customData?.nbText?.italic ? 0 : e.angle || 0), customData: { ...(e.customData || {}), nbText: fx } }) : e);
  const box = elBox(t);
  if (fx.bg && fx.bg !== 'transparent') {
    els.splice(Math.max(0, els.findIndex((e) => e.id === t.id)), 0, newEl({ type: 'rectangle', x: box.x1 - 8, y: box.y1 - 5, width: (box.x2 - box.x1) + 16, height: (box.y2 - box.y1) + 10, backgroundColor: fx.bg, fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, groupIds: groups, customData: { nbTextFx: { forId: t.id, kind: 'bg' } } } as any));
  }
  if (fx.bold) {
    const dup: NbElement = JSON.parse(JSON.stringify(t));
    dup.id = uid(); dup.x += 0.8; dup.groupIds = groups; dup.version = 1;
    dup.customData = { ...(t.customData || {}), nbTextFx: { forId: t.id, kind: 'bold' } };
    els.splice(els.findIndex((e) => e.id === t.id), 0, dup);
  }
  api.updateScene({ elements: els, commitToHistory: true });
  hooks.schedulePropsRebuild();
}
export function buildTextExtra(b: HTMLElement, ctx: ExtraCtx): void {
  const t = ctx.texts[0];
  const fx = t ? textFx(t) : {};
  b.appendChild(sub('تنسيق إضافي'));
  const row = el('div', { class: 'nb-inline' });
  const mk = (label: string, key: string) => {
    const btn = el('button', { class: 'nb-ibtn wide sm' + (fx[key] ? ' on' : ''), type: 'button' }, `<span>${label}</span>`);
    btn.style.flex = '1';
    btn.onclick = () => { if (!t) return toast('حدّد نصًا أولاً', 'err'); syncTextFx(t, { ...fx, [key]: !fx[key] }); };
    return btn;
  };
  row.append(mk('عريض B', 'bold'), mk('مائل I', 'italic'));
  b.appendChild(row);
  b.appendChild(sub('خلفية النص'));
  const bgRow = el('div', { class: 'nb-swatches' });
  ['transparent', '#FBBF24', '#2E7CF6', '#34D399', '#ff6b6b', '#cc5de8', '#ffffff'].forEach((c) => {
    const s = el('div', { class: 'nb-swatch' + (c === 'transparent' ? ' nb-checker' : ''), style: c === 'transparent' ? '' : `background:${c}`, 'data-tip': c === 'transparent' ? 'بدون خلفية' : c });
    s.onclick = () => { if (!t) return toast('حدّد نصًا أولاً', 'err'); syncTextFx(t, { ...fx, bg: c }); };
    bgRow.appendChild(s);
  });
  b.appendChild(bgRow);
  b.appendChild(sub('اتجاه النص'));
  b.appendChild(segEl([
    { v: 'rtl', label: 'عربي RTL', tip: 'من اليمين لليسار' },
    { v: 'ltr', label: 'إنجليزي LTR', tip: 'من اليسار لليمين' },
    { v: 'auto', label: 'تلقائي', tip: 'حسب أول حرف' }
  ], fx.direction || 'auto', (v) => {
    if (!t) return;
    const rtl = v === 'rtl' || (v === 'auto' && /[\u0590-\u08FF]/.test(t.text || ''));
    patchEls(editableIds([t]), (e) => textPatch(e, { textAlign: rtl ? 'right' : 'left', customData: { ...(e.customData || {}), nbText: { ...fx, direction: v }, nbRtl: rtl } } as any, ctx.scene));
    hooks.schedulePropsRebuild();
  }));
  b.appendChild(sub('رموز فيزياء — اضغط للإضافة للنص'));
  const syms = el('div', { class: 'nb-swatches', style: 'grid-template-columns:repeat(auto-fill,minmax(34px,1fr))' });
  ['θ', 'Δ', 'μ', 'ω', 'π', '√', '²', '³', '÷', '×', '≤', '≥', '→', '∞', '∫', 'Σ', 'Ω', 'λ', 'φ', '°'].forEach((sym) => {
    const s = el('button', { class: 'nb-ibtn sm', type: 'button', 'data-tip': 'إضافة ' + sym }, `<span>${sym}</span>`);
    s.onclick = () => {
      if (!t) return toast('حدّد نصًا أولاً', 'err');
      const nt = (t.text || '') + sym;
      patchEls(editableIds([t]), (e) => textPatch(e, { text: nt, originalText: nt } as any, ctx.scene));
    };
    syms.appendChild(s);
  });
  b.appendChild(syms);
  b.appendChild(wideBtn('إدراج معادلة KaTeX', 'fx', () => hooks.openAiModal('md_editor', null)));
}

/* ---------------- frame / image / embed ---------------- */
export function buildFrame(b: HTMLElement, ctx: ExtraCtx): void {
  const frames = ctx.targets.filter((e) => e.type === 'frame' || e.type === 'magicframe');
  const f = frames[0];
  if (!f) { b.appendChild(el('p', { class: 'nb-note' }, '<span>ارسم إطارًا حول جزء من الشرح لتنظيمه كشريحة، ثم حدّده لتسميته وعرضه.</span>')); return; }
  b.appendChild(sub('اسم الإطار'));
  const inp = el('input', { class: 'nb-input', placeholder: 'مثال: مسألة ١', value: f.name || '' }) as HTMLInputElement;
  inp.onchange = () => patchEls(editableIds(frames), (e) => ({ ...e, name: inp.value.trim() || undefined }));
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
  b.appendChild(inp);
  b.appendChild(sub('لون خلفية الإطار'));
  const row = el('div', { class: 'nb-swatches' });
  ['transparent', '#0A1226', '#12244A', '#14301F', '#3A2A10', '#2A1430', '#ffffff'].forEach((c) => {
    const s = el('div', { class: 'nb-swatch' + (c === 'transparent' ? ' nb-checker' : ''), style: c === 'transparent' ? '' : `background:${c}`, 'data-tip': c });
    s.onclick = () => patchEls(editableIds(frames), (e) => ({ ...e, backgroundColor: c, customData: { ...(e.customData || {}), nbFrameBg: c } }));
    row.appendChild(s);
  });
  b.appendChild(row);
  b.appendChild(wideBtn('مقاس شريحة 16:9', 'layout', () => patchEls(editableIds(frames), (e) => ({ ...e, height: Math.round(e.width * 9 / 16) }))));
  b.appendChild(wideBtn('عرض من هذا الإطار', 'scan', () => api?.scrollToContent([f], { fitToViewport: true, animate: true }), 'primary'));
  const kids = ctx.scene.filter((e) => e.frameId === f.id && !e.isDeleted).length;
  b.appendChild(el('p', { class: 'nb-note' }, `<span>عناصر داخل الإطار: ${kids}</span>`));
}
async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
}
function replaceImageFile(img: NbElement, dataURL: string, mimeType: string, w?: number, h?: number): void {
  if (!api) return;
  const fileId = uid();
  api.addFiles([{ id: fileId, dataURL, mimeType, created: Date.now() }]);
  patchEls(editableIds([img]), (e) => ({ ...e, fileId, status: 'saved', ...(w && h ? { width: w, height: h } : {}) }));
}
export function buildImage(b: HTMLElement, ctx: ExtraCtx): void {
  const imgs = ctx.targets.filter((e) => e.type === 'image');
  const img = imgs[0];
  if (!img) { b.appendChild(el('p', { class: 'nb-note' }, '<span>حدّد صورة لقصّها أو استبدالها أو قلبها أو إضافة حدود لها.</span>')); return; }
  b.appendChild(wideBtn('استبدال الصورة', 'image', () => {
    const inp = el('input', { type: 'file', accept: 'image/*', style: 'display:none' }) as HTMLInputElement;
    document.body.appendChild(inp);
    inp.onchange = async () => { const file = inp.files?.[0]; inp.remove(); if (file) replaceImageFile(img, await fileToDataUrl(file), file.type); };
    inp.click();
  }));
  b.appendChild(sub('قص من الوسط'));
  const cropRow = el('div', { class: 'nb-inline' });
  [0.9, 0.75, 0.5].forEach((frac) => {
    const btn = wideBtn(`قص ${Math.round(frac * 100)}%`, 'scissors', async () => {
      const file = api?.getFiles()[img.fileId || ''];
      if (!file?.dataURL) return toast('تعذر قراءة ملف الصورة', 'err');
      const im = new Image();
      im.onload = () => {
        const cw = im.naturalWidth * frac; const ch = im.naturalHeight * frac;
        const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
        cv.getContext('2d')?.drawImage(im, (im.naturalWidth - cw) / 2, (im.naturalHeight - ch) / 2, cw, ch, 0, 0, cw, ch);
        replaceImageFile(img, cv.toDataURL('image/png'), 'image/png', img.width * frac, img.height * frac);
        toast('تم قص الصورة', 'ok');
      };
      im.src = file.dataURL;
    });
    btn.style.flex = '1'; cropRow.appendChild(btn);
  });
  b.appendChild(cropRow);
  const flipRow = el('div', { class: 'nb-inline' });
  const fh = wideBtn('قلب أفقي', 'swap', () => patchEls(editableIds(imgs), (e) => ({ ...e, scale: [-(e.scale?.[0] || 1), e.scale?.[1] || 1] })));
  const fv = wideBtn('قلب رأسي', 'swap', () => patchEls(editableIds(imgs), (e) => ({ ...e, scale: [e.scale?.[0] || 1, -(e.scale?.[1] || 1)] })));
  fh.style.flex = fv.style.flex = '1'; flipRow.append(fh, fv); b.appendChild(flipRow);
  b.appendChild(sub('حدود الصورة'));
  const brow = el('div', { class: 'nb-swatches' });
  ['transparent', '#F4F7FF', '#2E7CF6', '#FBBF24', '#ff6b6b', '#34D399'].forEach((c) => {
    const s = el('div', { class: 'nb-swatch' + (c === 'transparent' ? ' nb-checker' : ''), style: c === 'transparent' ? '' : `background:${c}`, 'data-tip': c === 'transparent' ? 'بدون حدود' : c });
    s.onclick = () => setImageBorder(img, c, img.customData?.nbImgBorder?.width || 3);
    brow.appendChild(s);
  });
  b.appendChild(brow);
  b.appendChild(rangeRow('سماكة الحدود', 1, 16, 1, img.customData?.nbImgBorder?.width || 3, '', (v) => setImageBorder(img, img.customData?.nbImgBorder?.color || '#F4F7FF', v)));
}
function setImageBorder(img: NbElement, color: string, width: number): void {
  if (!api) return;
  let els = api.getSceneElements().filter((e) => !(e.customData?.nbImgBorderFor === img.id));
  els = els.map((e) => e.id === img.id ? bump({ ...e, customData: { ...(e.customData || {}), nbImgBorder: { color, width } } }) : e);
  if (color !== 'transparent') {
    const gid = (img.groupIds && img.groupIds[img.groupIds.length - 1]) || uid();
    const groups = [...new Set([...(img.groupIds || []), gid])];
    els = els.map((e) => e.id === img.id ? { ...e, groupIds: groups } : e);
    els.splice(Math.max(0, els.findIndex((e) => e.id === img.id)), 0, newEl({ type: 'rectangle', x: img.x - width / 2, y: img.y - width / 2, width: img.width + width, height: img.height + width, angle: img.angle || 0, backgroundColor: 'transparent', strokeColor: color, strokeWidth: width, roughness: 0, roundness: { type: 3 }, groupIds: groups, customData: { nbImgBorderFor: img.id } } as any));
  }
  api.updateScene({ elements: els, commitToHistory: true });
  hooks.schedulePropsRebuild();
}
export function buildEmbed(b: HTMLElement, ctx: ExtraCtx): void {
  const embs = ctx.targets.filter((e) => e.type === 'embeddable');
  const emb = embs[0];
  if (!emb) { b.appendChild(el('p', { class: 'nb-note' }, '<span>حدّد عنصر تضمين أو كتلة Markdown لتعديل مصدرها.</span>')); return; }
  const link = emb.link || '';
  if (link.startsWith('nboard://md/')) {
    b.appendChild(wideBtn('تعديل مصدر Markdown', 'markdown', () => hooks.openMdEditor(link.slice(12)), 'primary'));
  } else if (link.startsWith('nboard://html/')) {
    b.appendChild(el('p', { class: 'nb-note' }, '<span>عنصر HTML تفاعلي مضمّن من ملف.</span>'));
  } else {
    b.appendChild(sub('رابط التضمين'));
    const inp = el('input', { class: 'nb-input', value: link, dir: 'ltr' }) as HTMLInputElement;
    inp.onchange = () => { let v = inp.value.trim(); if (v && !/^https?:\/\//i.test(v)) v = 'https://' + v; patchEls(editableIds(embs), (e) => ({ ...e, link: v, validated: true })); };
    b.appendChild(inp);
    b.appendChild(wideBtn('فتح الرابط الأصلي', 'globe', () => window.open(link, '_blank', 'noopener')));
  }
  b.appendChild(wideBtn('إعادة تحميل العنصر', 'rotate', () => patchEls(editableIds(embs), (e) => ({ ...e }))));
  b.appendChild(sub('مقاس جاهز'));
  const row = el('div', { class: 'nb-inline' });
  ([['صغير', 420, 300], ['متوسط', 620, 420], ['كبير', 860, 560]] as const).forEach(([label, w, h]) => {
    const btn = wideBtn(label, 'layout', () => patchEls(editableIds(embs), (e) => ({ ...e, width: w, height: h })));
    btn.style.flex = '1'; row.appendChild(btn);
  });
  b.appendChild(row);
}

/* ---------------- geometry / flip / reset ---------------- */
export function buildGeometry(b: HTMLElement, ctx: ExtraCtx): void {
  const t = ctx.targets[0];
  if (!t) return;
  const box = elBox(t);
  const grid = el('div', { class: 'nb-props-numgrid' });
  const fields: [string, number, (v: number) => void][] = [
    ['المكان X', Math.round(box.x1), (v) => moveSel(ctx, v - box.x1, 0)],
    ['المكان Y', Math.round(box.y1), (v) => moveSel(ctx, 0, v - box.y1)],
    ['العرض', Math.round(box.x2 - box.x1), (v) => resizeSel(ctx, v, box.y2 - box.y1)],
    ['الارتفاع', Math.round(box.y2 - box.y1), (v) => resizeSel(ctx, box.x2 - box.x1, v)],
    ['زاوية الدوران °', Math.round(((t.angle || 0) * 180 / Math.PI) * 10) / 10, (v) => patchEls(editableIds(ctx.targets), (e) => ({ ...e, angle: v * Math.PI / 180 }))]
  ];
  fields.forEach(([label, val, fn]) => {
    const lab = el('label', {}, esc(label));
    const inp = el('input', { class: 'nb-input', type: 'number', step: 'any', value: String(val), dir: 'ltr' }) as HTMLInputElement;
    inp.onchange = () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) fn(v); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
    lab.appendChild(inp); grid.appendChild(lab);
  });
  b.appendChild(grid);
  const row = el('div', { class: 'nb-inline' });
  const fh = wideBtn('قلب أفقي', 'swap', () => flipSel(ctx, 'x'));
  const fv = wideBtn('قلب رأسي', 'swap', () => flipSel(ctx, 'y'));
  fh.style.flex = fv.style.flex = '1'; row.append(fh, fv); b.appendChild(row);
}
function moveSel(ctx: ExtraCtx, dx: number, dy: number): void {
  patchEls(editableIds(ctx.targets), (e) => ({ ...e, x: e.x + dx, y: e.y + dy }));
}
function resizeSel(ctx: ExtraCtx, w: number, h: number): void {
  if (w <= 0 || h <= 0) return;
  patchEls(editableIds(ctx.targets), (e) => {
    if (e.points && e.points.length) {
      const xs = e.points.map((p) => p[0]); const ys = e.points.map((p) => p[1]);
      const ow = Math.max(1, Math.max(...xs) - Math.min(...xs)); const oh = Math.max(1, Math.max(...ys) - Math.min(...ys));
      return { ...e, width: w, height: h, points: e.points.map((p) => [p[0] * w / ow, p[1] * h / oh]) };
    }
    return { ...e, width: w, height: h };
  });
}
function flipSel(ctx: ExtraCtx, axis: 'x' | 'y'): void {
  patchEls(editableIds(ctx.targets), (e) => {
    if (e.type === 'image') return { ...e, scale: axis === 'x' ? [-(e.scale?.[0] || 1), e.scale?.[1] || 1] : [e.scale?.[0] || 1, -(e.scale?.[1] || 1)] };
    if (e.points && e.points.length) return { ...e, points: e.points.map((p) => axis === 'x' ? [-p[0], p[1]] : [p[0], -p[1]]), angle: -(e.angle || 0) };
    return { ...e, angle: -(e.angle || 0) };
  });
}
export function resetStyle(ctx: ExtraCtx): void {
  if (!api) return;
  api.updateScene({ appState: {
    currentItemStrokeColor: '#F4F7FF', currentItemBackgroundColor: 'transparent', currentItemFillStyle: 'solid',
    currentItemStrokeWidth: 2, currentItemStrokeStyle: 'solid', currentItemRoughness: 1, currentItemOpacity: 100,
    currentItemFontSize: 20, currentItemStartArrowhead: null, currentItemEndArrowhead: 'arrow', currentItemRoundness: 'round'
  } as any });
  if (ctx.targets.length) {
    patchEls(editableIds(ctx.targets), (e) => ({ ...e, strokeColor: e.type === 'text' ? '#F4F7FF' : e.strokeColor, backgroundColor: 'transparent', fillStyle: 'solid', strokeStyle: 'solid', roughness: 1, opacity: 100 }));
  }
  toast('تمت إعادة ضبط النمط للافتراضي', 'ok');
  hooks.schedulePropsRebuild();
}
export function insertEquationAtCenter(): void {
  const p = viewCenter(520, 300);
  void p;
  hooks.openAiModal('md_editor', null);
}
