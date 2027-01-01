import { $, el, esc, nbCloseModal, nbModal, progress, progressDone, segEl, toast, uid } from '../core/dom';
import { measureTextBox, textPatch } from '../core/fonts';
import { ic } from '../core/icons';
import { addElements, bump, newEl, viewCenter } from '../core/scene';
import { api, hooks } from '../core/state';
import { getPersonalGeminiKey, htmlReg, mdReg, saveUi, uiPrefs } from '../core/storage';
import { ANIM_DEFAULT } from './border-dynamics';
import { createMdBlock, MD_SANDBOX, mdToDoc, mountMdEditorWorkspace, type MdEditorMountHandle } from './md-studio';
import { propsCtx } from './props-panel';

import { isSupabaseConfigured, invokeEdgeFunction, supabase } from '../lib/supabase.js';

const SIGMA_GEMINI_ERROR = 'Σ تعذر الاتصال بخدمة Gemini حالياً. حاول مرة أخرى بعد قليل.';
const ARABIC_TEXT_RE = /[\u0600-\u06FF]/;
const RAW_TECHNICAL_ERROR_RE =
  /unexpected token|failed to fetch|networkerror|load failed|function_invocation|<!doctype|<html|syntaxerror|typeerror/i;

function withSigma(message: string): string {
  const clean = message.trim();
  return clean.startsWith('Σ') ? clean : `Σ ${clean}`;
}

/** Read a response as text first so HTML/plain-text error pages never throw. */
async function readJsonSafely(res: Response): Promise<any | null> {
  try {
    const text = await res.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * Friendly Arabic Σ error for any Gemini failure.
 * Never returns raw fetch/JSON/HTML/technical error text to the user.
 */
export function formatGeminiErrorMessage(err: unknown): string {
  const raw = (err instanceof Error ? err.message : typeof err === 'string' ? err : '').trim();
  if (!raw) return SIGMA_GEMINI_ERROR;
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(raw)) {
    return 'Σ مفتاح Gemini API غير صالح. تأكد من صحة المفتاح في «الإعدادات ← عام» أو إعدادات الخادم.';
  }
  if (/GEMINI_API_KEY_MISSING/i.test(raw)) {
    return 'Σ لم يتم العثور على مفتاح Gemini API. أدخل مفتاحك الشخصي في «الإعدادات ← عام» أو اضبط مفتاح الخادم.';
  }
  if (/PERMISSION_DENIED|\b403\b/i.test(raw)) {
    return 'Σ تم رفض الصلاحية (403). تأكد من تفعيل Generative Language API وصلاحيات المفتاح.';
  }
  if (/RESOURCE_EXHAUSTED|\b429\b|quota/i.test(raw)) {
    return 'Σ تم تجاوز حد الاستخدام المؤقت (429). حاول مجدداً بعد قليل أو راجع حصة مفتاح API.';
  }
  if (/\b404\b|NOT_FOUND|is not found|not supported for generateContent/i.test(raw)) {
    return 'Σ النموذج المطلوب غير متاح حالياً (404).';
  }
  if (RAW_TECHNICAL_ERROR_RE.test(raw) || /\b50[0-9]\b|FUNCTION_INVOCATION_FAILED/i.test(raw)) {
    return 'Σ خدمة Gemini غير متاحة مؤقتاً على الخادم. حاول مرة أخرى بعد قليل.';
  }
  // Already-friendly Arabic messages (ours or the server's) pass through.
  if (ARABIC_TEXT_RE.test(raw)) {
    return withSigma(raw.split('\n')[0]);
  }
  return SIGMA_GEMINI_ERROR;
}

export async function testPersonalGeminiKey(candidateKey: string): Promise<{ ok: boolean; error?: string }> {
  const clean = (candidateKey || '').trim();
  if (!clean) {
    return { ok: false, error: 'Σ أدخل مفتاح Gemini API أولاً.' };
  }

  let serverError = '';
  try {
    const res = await fetch('/api/gemini/test-key', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gemini-api-key': clean
      },
      body: JSON.stringify({ apiKey: clean })
    });
    const data = await readJsonSafely(res);
    if (res.ok && data?.ok) {
      return { ok: true };
    }
    serverError = formatGeminiErrorMessage(
      data?.error || (res.status >= 500 ? `FUNCTION_INVOCATION_FAILED (${res.status})` : `فشل التحقق من المفتاح (${res.status})`)
    );
    // Definitive key errors (invalid key, permission, quota) don't need the
    // fallback; server/route failures (non-JSON, 404/405/5xx) fall through to it.
    if (data && res.status < 500 && res.status !== 404 && res.status !== 405) {
      return { ok: false, error: serverError };
    }
  } catch (err: unknown) {
    serverError = formatGeminiErrorMessage(err);
  }

  if (isSupabaseConfigured() && supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        await invokeEdgeFunction(
          'gemini-assist',
          { mode: 'polish_text', prompt: 'OK' },
          { 'x-gemini-api-key': clean }
        );
        return { ok: true };
      }
    } catch (err: unknown) {
      return { ok: false, error: formatGeminiErrorMessage(err) };
    }
  }

  return { ok: false, error: serverError || 'Σ تعذر الوصول إلى نقطة التحقق على الخادم. حاول مرة أخرى بعد قليل.' };
}

export async function callGeminiAssist(payload: Record<string, any>): Promise<any> {
  const personalKey = getPersonalGeminiKey();
  const extraHeaders: Record<string, string> = personalKey ? { 'x-gemini-api-key': personalKey } : {};
  // Auth token lets the server load admin trial keys + this user's own
  // stored keys (in that order) for rotation.
  if (isSupabaseConfigured() && supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        extraHeaders.Authorization = `Bearer ${data.session.access_token}`;
      }
    } catch { /* anonymous: platform fallback only */ }
  }
  let serverErr: Error | null = null;

  // 1. Primary server proxy path (/api/gemini/assist handled by server.ts)
  try {
    const res = await fetch('/api/gemini/assist', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...extraHeaders
      },
      body: JSON.stringify(payload)
    });
    const data = await readJsonSafely(res);
    if (res.ok && data) {
      return data;
    }
    serverErr = new Error(
      formatGeminiErrorMessage(
        data?.error ||
          (res.status >= 500 || !data
            ? `FUNCTION_INVOCATION_FAILED (${res.status})`
            : 'تعذر الاتصال بخادم Gemini (' + res.status + ')')
      )
    );
    // Fall back to the Supabase Edge Function when the server route/key is
    // unavailable or failing (non-JSON, 404/405/5xx) or its key pool is
    // exhausted (429/403 — the edge pool rotates separately). A trial-
    // exhausted prompt is definitive only after the edge also fails.
    if (
      data &&
      res.status < 500 &&
      res.status !== 404 &&
      res.status !== 405 &&
      res.status !== 429 &&
      res.status !== 403
    ) {
      throw serverErr;
    }
  } catch (err: unknown) {
    if (err === serverErr) {
      throw err;
    }
    serverErr = new Error(formatGeminiErrorMessage(err));
  }

  // 2. Fallback to authenticated Supabase Edge Function (for static-only deployments)
  if (isSupabaseConfigured() && supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        return await invokeEdgeFunction('gemini-assist', payload, extraHeaders);
      }
    } catch (err: any) {
      throw new Error(formatGeminiErrorMessage(err));
    }
  }

  if (serverErr) {
    throw serverErr;
  }

  throw new Error(SIGMA_GEMINI_ERROR);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || '').split(',')[1] || '');
    r.onerror = () => reject(new Error('تعذر قراءة الصورة'));
    r.readAsDataURL(blob);
  });
}

export async function gatherBoardContext(opts: { fallbackAll?: boolean; includeImage?: boolean } = {}): Promise<{
  count: number;
  text: string;
  imageBase64: string;
  hasVisual: boolean;
}> {
  if (!api) return { count: 0, text: '', imageBase64: '', hasVisual: false };
  const scene = api.getSceneElements().filter((e) => !e.isDeleted);
  const sel = api.getAppState().selectedElementIds || {};
  let targets = scene.filter((e) => sel[e.id]);
  if (!targets.length && opts.fallbackAll) targets = scene;
  if (!targets.length) return { count: 0, text: '', imageBase64: '', hasVisual: false };

  const targetIds = new Set(targets.map((e) => e.id));
  scene.forEach((e) => {
    if (e.containerId && targetIds.has(e.containerId)) targetIds.add(e.id);
  });
  const fullSet = scene.filter((e) => targetIds.has(e.id));

  const lines: string[] = [];
  fullSet.forEach((e) => {
    if (e.type === 'text' && (e.text || '').trim()) lines.push(e.text!.trim());
    else if (e.link && e.link.startsWith('nboard://md/')) {
      const md = mdReg[e.link.slice(12)];
      if (md) lines.push('[Markdown]\n' + md.slice(0, 3500));
    } else if (e.link && e.link.startsWith('nboard://html/')) {
      const raw = htmlReg[e.link.slice(14)] || '';
      const txt = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (txt) lines.push('[HTML] ' + txt.slice(0, 1200));
    } else if (e.type === 'frame' && e.name) lines.push('[إطار: ' + e.name + ']');
  });

  const hasVisual = fullSet.some((e) =>
    ['image', 'freedraw', 'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'frame'].includes(e.type)
  );
  let imageBase64 = '';
  if (opts.includeImage && hasVisual && fullSet.length <= 220) {
    try {
      const blob = await window.ExcalidrawLib.exportToBlob({
        elements: fullSet,
        files: api.getFiles(),
        mimeType: 'image/png',
        exportPadding: 24,
        maxWidthOrHeight: 1280,
        appState: { ...api.getAppState(), exportBackground: true, viewBackgroundColor: uiPrefs.bg, exportWithDarkMode: false }
      });
      if (blob) imageBase64 = await blobToBase64(blob);
    } catch {}
  }
  return { count: targets.length, text: lines.join('\n\n').slice(0, 22000), imageBase64, hasVisual };
}

export function insertAiDiagram(diagram: any): void {
  if (!api || !diagram || !Array.isArray(diagram.nodes) || !diagram.nodes.length) {
    throw new Error('لم يرجع النموذج عناصر صالحة للمخطط.');
  }
  const nodes = diagram.nodes.slice(0, 16);
  const edges = Array.isArray(diagram.edges) ? diagram.edges : [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  nodes.forEach((n: any) => {
    const x = Number(n.x) || 0;
    const y = Number(n.y) || 0;
    const w = Math.max(120, Math.min(360, Number(n.width) || 190));
    const h0 = Math.max(64, Math.min(200, Number(n.height) || 88));
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h0);
  });
  const totalW = Math.max(200, maxX - minX);
  const totalH = Math.max(140, maxY - minY);
  const center = viewCenter(totalW, totalH);
  const dx = center.x - minX;
  const dy = center.y - minY;

  const nodeMap = new Map<string, any>();
  const shapes: any[] = [];
  const texts: any[] = [];
  const arrows: any[] = [];

  nodes.forEach((n: any) => {
    const type = ['rectangle', 'diamond', 'ellipse'].includes(n.shape) ? n.shape : 'rectangle';
    const width = Math.max(120, Math.min(360, Number(n.width) || 190));
    const height = Math.max(64, Math.min(200, Number(n.height) || 88));
    const x = (Number(n.x) || 0) + dx;
    const y = (Number(n.y) || 0) + dy;
    const strokeColor = /^#[0-9a-f]{3,8}$/i.test(n.strokeColor || '') ? n.strokeColor : '#2E7CF6';
    const backgroundColor = /^#[0-9a-f]{3,8}$/i.test(n.backgroundColor || '') ? n.backgroundColor : '#1b2438';
    const shapeId = uid();
    const textId = uid();
    const shapeEl = newEl({
      id: shapeId,
      type,
      x,
      y,
      width,
      height,
      strokeColor,
      backgroundColor,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness: 0,
      roundness: type === 'rectangle' ? { type: 3 } : type === 'diamond' ? { type: 2 } : null,
      boundElements: [{ id: textId, type: 'text' }],
      customData: n.glow ? { nbAnim: { ...ANIM_DEFAULT, glow: true, spread: 16, duration: 2.6 } } : undefined
    });
    const label = String(n.label || n.id || '').trim();
    const fontSize = label.length > 42 ? 15 : 18;
    const m = measureTextBox(label, fontSize, 1, 1.25);
    const pad = 8;
    const tw = Math.min(Math.max(24, m.width), Math.max(24, width - pad * 2));
    const th = m.height;
    const textEl = newEl({
      id: textId,
      type: 'text',
      x: x + (width - tw) / 2,
      y: y + (height - th) / 2,
      width: tw,
      height: th,
      text: label,
      originalText: label,
      fontSize,
      fontFamily: 1,
      textAlign: 'center',
      verticalAlign: 'middle',
      lineHeight: 1.25,
      baseline: Math.round(fontSize * 0.9),
      strokeColor: '#F4F7FF',
      backgroundColor: 'transparent',
      containerId: shapeId,
      autoResize: true,
      customData: { nbRtl: true }
    });
    nodeMap.set(String(n.id), shapeEl);
    shapes.push(shapeEl);
    texts.push(textEl);
  });

  edges.forEach((ed: any) => {
    const a = nodeMap.get(String(ed.from));
    const b = nodeMap.get(String(ed.to));
    if (!a || !b || a.id === b.id) return;
    const ax = a.x + a.width / 2;
    const ay = a.y + a.height / 2;
    const bx = b.x + b.width / 2;
    const by = b.y + b.height / 2;
    const angle = Math.atan2(by - ay, bx - ax);
    const sx = ax + Math.cos(angle) * (a.width / 2);
    const sy = ay + Math.sin(angle) * (a.height / 2);
    const ex = bx - Math.cos(angle) * (b.width / 2);
    const ey = by - Math.sin(angle) * (b.height / 2);
    const arrowId = uid();
    const arrowEl = newEl({
      id: arrowId,
      type: 'arrow',
      x: sx,
      y: sy,
      width: Math.abs(ex - sx) || 1,
      height: Math.abs(ey - sy) || 1,
      points: [
        [0, 0],
        [ex - sx, ey - sy]
      ],
      strokeColor: '#A8B6D8',
      strokeWidth: 2,
      roughness: 0,
      roundness: { type: 2 },
      startArrowhead: null,
      endArrowhead: 'arrow',
      startBinding: { elementId: a.id, focus: 0, gap: 6 },
      endBinding: { elementId: b.id, focus: 0, gap: 6 }
    });
    a.boundElements = [...(a.boundElements || []), { id: arrowId, type: 'arrow' }];
    b.boundElements = [...(b.boundElements || []), { id: arrowId, type: 'arrow' }];
    arrows.push(arrowEl);
  });

  addElements([...shapes, ...arrows, ...texts], true);
  toast(`تم رسم المخطط (${shapes.length} عقدة و ${arrows.length} رابط)`, 'ok');
}

export async function suggestBoardTitle(): Promise<void> {
  if (!api) return;
  const ctx = await gatherBoardContext({ fallbackAll: true, includeImage: false });
  if (!ctx.text.trim()) return toast('أضف نصوصاً أو كتل Markdown أولاً ليتمكن Gemini من اقتراح عنوان', 'err');
  progress('اقتراح عنوان للوحة…', null);
  try {
    const data = await callGeminiAssist({ mode: 'suggest_title', context: ctx.text });
    if (data.title) {
      uiPrefs.fileName = data.title;
      saveUi();
      const fn = $<HTMLInputElement>('#panel-main .nb-fname');
      if (fn) fn.value = data.title;
      else hooks.rebuild('main');
      toast('تم تحديث اسم اللوحة: ' + data.title, 'ok');
    }
  } catch (err: any) {
    toast(formatGeminiErrorMessage(err), 'err');
  } finally {
    progressDone();
  }
}

export async function polishSelectedTexts(): Promise<void> {
  if (!api) return;
  const ctx = propsCtx();
  if (!ctx.texts.length) return toast('حدّد نصاً واحداً على الأقل', 'err');
  const list = ctx.texts.slice(0, 8);
  progress('تحسين الصياغة العربية…', null);
  try {
    const updates = new Map<string, string>();
    for (let i = 0; i < list.length; i++) {
      progress(`تحسين النص ${i + 1} من ${list.length}`, i / list.length);
      const t = list[i];
      if (!t.text || !t.text.trim()) continue;
      const data = await callGeminiAssist({
        mode: 'polish_text',
        prompt: t.text,
        style: 'تحسين الإملاء والوضوح والأسلوب مع الحفاظ على الإيجاز'
      });
      if (data.text) updates.set(t.id, data.text);
    }
    if (updates.size) {
      const scene = api.getSceneElements();
      api.updateScene({
        elements: scene.map((e) =>
          updates.has(e.id) ? bump(textPatch(e, { text: updates.get(e.id), originalText: updates.get(e.id) }, scene)) : e
        ),
        commitToHistory: true
      });
      toast(`تم تحسين ${updates.size} نص بنجاح`, 'ok');
    }
  } catch (err: any) {
    toast(formatGeminiErrorMessage(err), 'err');
  } finally {
    progressDone();
  }
}

export async function openAiModal(initialMode = 'markdown', existingMdId?: string | null): Promise<void> {
  const selCtx = await gatherBoardContext({ includeImage: false });
  let resolvedMdId: string | null = existingMdId || null;
  if (!resolvedMdId && api) {
    const selMap = api.getAppState().selectedElementIds || {};
    const selectedMdEl = api
      .getSceneElements()
      .find((e) => !e.isDeleted && selMap[e.id] && e.link && e.link.startsWith('nboard://md/'));
    if (selectedMdEl?.link) resolvedMdId = selectedMdEl.link.slice(12);
  }

  let mode =
    initialMode === 'md_editor'
      ? 'md_editor'
      : initialMode === 'analyze' || (selCtx.count > 0 && initialMode !== 'canvas_diagram' && initialMode !== 'markdown')
      ? initialMode || 'analyze'
      : initialMode;
  let style = '';
  let includeVisual = true;
  let lastAnalyzeMd = '';
  let mdHandle: MdEditorMountHandle | null = null;

  const wrap = el('div', { class: 'nb-ai-wrap' });
  const tabs = el('div', { class: 'nb-tabs', style: 'margin-bottom:0' });
  const modeDefs: [string, string, string][] = [
    ['markdown', 'توليد Markdown / خرائط', 'markdown'],
    ['canvas_diagram', 'رسم مخطط على السبورة', 'workflow'],
    ['analyze', 'تحليل وشرح المحدد', 'eye'],
    ['md_editor', 'محرر Markdown', 'edit']
  ];
  const styleRow = el('div', {});
  const chipsRow = el('div', { class: 'nb-ai-chips' });
  const promptEl = el('textarea', { class: 'nb-ai-prompt', placeholder: 'اكتب طلبك هنا بالعربية أو الإنجليزية…' });
  const ctxBox = el('div', { class: 'nb-ai-ctx' });
  const errBox = el('div', { class: 'nb-ai-err', style: 'display:none' });
  const resBox = el('div', { class: 'nb-ai-res', style: 'display:none' });
  const mdHost = el('div', { style: 'display:none' });
  const resFrame = el('iframe', { sandbox: MD_SANDBOX });
  const resBar = el('div', { class: 'nb-ai-res-bar' });
  const bInsertRes = el('button', { class: 'nb-btn primary' }, ic('markdown', 15) + '<span>إدراج ككتلة Markdown</span>');
  const bCopyRes = el('button', { class: 'nb-btn' }, ic('clipboard', 15) + '<span>نسخ النص</span>');
  bInsertRes.onclick = () => {
    if (lastAnalyzeMd) {
      createMdBlock(lastAnalyzeMd);
      nbCloseModal();
    }
  };
  bCopyRes.onclick = async () => {
    if (!lastAnalyzeMd) return;
    try {
      await navigator.clipboard.writeText(lastAnalyzeMd);
      toast('تم نسخ النتيجة', 'ok');
    } catch {
      toast('تعذر النسخ إلى الحافظة', 'err');
    }
  };
  resBar.append(bCopyRes, bInsertRes);
  resBox.append(resFrame, resBar);

  const CHIPS: Record<string, [string, string, string][]> = {
    markdown: [
      ['خريطة ذهنية لدرس', 'markmap', 'أنشئ خريطة ذهنية شاملة باللغة العربية عن '],
      ['مخطط انسيابي Mermaid', 'mermaid', 'صمم مخططاً انسيابياً احترافياً لـ '],
      ['ملخص مع معادلات KaTeX', 'math', 'لخّص المفاهيم والمعادلات الأساسية لـ '],
      ['خطة أسبوعية منظمة', '', 'أنشئ جدول مهام وخطة عمل احترافية لـ ']
    ],
    canvas_diagram: [
      ['معمارية تطبيق ويب', '', 'معمارية نظام تطبيق ويب حديث من الواجهة إلى قاعدة البيانات'],
      ['دورة حياة المشروع', '', 'مراحل تنفيذ مشروع برمجي من الفكرة حتى الإطلاق'],
      ['خريطة مفاهيم الذكاء الاصطناعي', '', 'التعلم الآلي والشبكات العصبية ونماذج اللغة الكبيرة']
    ],
    analyze: [
      ['لخّص في نقاط رئيسية', '', 'لخّص المحتوى المحدد في نقاط واضحة ومرتبة'],
      ['اشرح بأسلوب مبسط', '', 'اشرح الأفكار أو المعادلات الموجودة هنا بأسلوب تعليمي مبسط'],
      ['استخرج خطة عمل', '', 'حوّل هذا المحتوى إلى خطوات تنفيذية وقائمة مهام']
    ]
  };

  let runBtn: HTMLButtonElement | null = null;

  function renderCtxBox(): void {
    ctxBox.innerHTML = '';
    if (mode === 'md_editor') {
      ctxBox.style.display = 'none';
      return;
    }
    if (selCtx.count > 0) {
      ctxBox.style.display = 'flex';
      const msg = el(
        'span',
        {},
        `${ic('layers', 14)} <span>المحدد من السبورة: <b>${selCtx.count}</b> عنصر${selCtx.hasVisual ? ' (يتضمن رسومات/صور)' : ''}</span>`
      );
      ctxBox.appendChild(msg);
      if (selCtx.hasVisual) {
        const lbl = el('label', {}, `<input type="checkbox" ${includeVisual ? 'checked' : ''}><span>إرسال لقطة مرئية للتحليل</span>`);
        const cb = lbl.querySelector<HTMLInputElement>('input');
        if (cb) cb.onchange = (e) => (includeVisual = (e.target as HTMLInputElement).checked);
        ctxBox.appendChild(lbl);
      }
    } else if (mode === 'analyze') {
      ctxBox.style.display = 'flex';
      ctxBox.innerHTML = `${ic('info', 14)}<span>لم يتم تحديد أي عناصر من السبورة — يمكنك تحديد أشكال أو صفحات PDF أو نصوص أولاً، أو كتابة سؤالك مباشرة.</span>`;
    } else {
      ctxBox.style.display = 'none';
    }
  }

  function renderMode(): void {
    const isMdTab = mode === 'md_editor';
    wrap.classList.toggle('wide', isMdTab);
    tabs.querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));

    styleRow.style.display = isMdTab ? 'none' : '';
    chipsRow.style.display = isMdTab ? 'none' : '';
    promptEl.style.display = isMdTab ? 'none' : '';
    errBox.style.display = isMdTab ? 'none' : errBox.style.display;
    resBox.style.display = !isMdTab && mode === 'analyze' && lastAnalyzeMd ? 'flex' : 'none';
    mdHost.style.display = isMdTab ? 'block' : 'none';

    if (isMdTab && !mdHandle) {
      mdHandle = mountMdEditorWorkspace(mdHost, resolvedMdId, nbCloseModal);
    }

    if (runBtn) {
      runBtn.innerHTML = isMdTab
        ? `${ic('check', 15)}<span>${resolvedMdId ? 'حفظ التعديلات' : 'إضافة إلى السبورة'}</span>`
        : `${ic('sparkle', 15)}<span>توليد وتنفيذ</span>`;
    }

    if (!isMdTab) {
      styleRow.innerHTML = '';
      if (mode === 'markdown') {
        styleRow.appendChild(
          segEl(
            [
              { v: '', text: 'تلقائي' },
              { v: 'markmap', text: 'Markmap' },
              { v: 'mermaid', text: 'Mermaid' },
              { v: 'math', text: 'KaTeX' }
            ],
            style,
            (v) => {
              style = v;
            },
            'nb-seg-auto'
          )
        );
      }
      chipsRow.innerHTML = '';
      (CHIPS[mode] || []).forEach(([label, st, prefill]) => {
        const c = el('button', { class: 'nb-ai-chip' }, label);
        c.onclick = () => {
          if (st) {
            style = st;
            renderMode();
          }
          promptEl.value = prefill;
          promptEl.focus();
        };
        chipsRow.appendChild(c);
      });
      promptEl.placeholder =
        mode === 'canvas_diagram'
          ? 'صف المخطط الذي تريد رسمه تلقائياً كعناصر مترابطة على السبورة…'
          : mode === 'analyze'
          ? 'ماذا تريد أن يحلل Gemini أو يشرح من العناصر المحددة؟ (اتركه فارغاً للتلخيص التلقائي)'
          : 'صف المحتوى، الخريطة الذهنية، المعادلات، أو المخطط المطلوب…';
    }
    renderCtxBox();
    setTimeout(() => {
      if (mode === 'md_editor') mdHandle?.focus();
      else promptEl.focus();
    }, 30);
  }

  modeDefs.forEach(([id, label, iconName]) => {
    const b = el('button', { 'data-m': id }, ic(iconName, 14) + `<span>${label}</span>`);
    b.onclick = () => {
      mode = id;
      errBox.style.display = 'none';
      renderMode();
    };
    tabs.appendChild(b);
  });

  wrap.append(tabs, styleRow, chipsRow, promptEl, ctxBox, errBox, resBox, mdHost);

  async function executeAi(): Promise<void> {
    if (mode === 'md_editor') {
      mdHandle?.save();
      return;
    }
    const prompt = promptEl.value.trim();
    errBox.style.display = 'none';
    if (mode !== 'analyze' && !prompt && !selCtx.count) {
      errBox.innerHTML = ic('alert', 15) + '<span>اكتب وصفاً للطلب أو حدّد عناصر من السبورة أولاً.</span>';
      errBox.style.display = 'flex';
      return;
    }
    if (mode === 'analyze' && !selCtx.count && !prompt) {
      errBox.innerHTML = ic('alert', 15) + '<span>حدّد عناصر من السبورة أو اكتب سؤالاً للتحليل.</span>';
      errBox.style.display = 'flex';
      return;
    }
    if (runBtn) runBtn.disabled = true;
    progress('يتواصل Gemini مع السبورة…', null);
    try {
      const freshCtx = await gatherBoardContext({ includeImage: includeVisual && (mode === 'analyze' || selCtx.hasVisual) });
      const data = await callGeminiAssist({
        mode,
        prompt,
        context: freshCtx.text,
        style,
        imageBase64: freshCtx.imageBase64,
        imageMimeType: freshCtx.imageBase64 ? 'image/png' : ''
      });
      if (mode === 'markdown' && data.markdown) {
        createMdBlock(data.markdown);
        nbCloseModal();
      } else if (mode === 'canvas_diagram' && data.diagram) {
        insertAiDiagram(data.diagram);
        nbCloseModal();
      } else if (mode === 'analyze' && data.markdown) {
        lastAnalyzeMd = data.markdown;
        resFrame.srcdoc = mdToDoc(data.markdown);
        resBox.style.display = 'flex';
      } else {
        throw new Error('استجابة غير مكتملة من Gemini.');
      }
    } catch (err: any) {
      const msg = formatGeminiErrorMessage(err);
      errBox.innerHTML = ic('alert', 15) + `<span style="flex:1">${esc(msg)}</span>`;
      const cfgBtn = el(
        'button',
        { type: 'button', class: 'nb-btn', style: 'height:26px;font-size:11px;padding:0 9px;flex-shrink:0' },
        ic('settings', 13) + '<span>إدخال مفتاح API</span>'
      );
      cfgBtn.onclick = () => {
        nbCloseModal();
        hooks.openSettings('general');
      };
      errBox.appendChild(cfgBtn);
      errBox.style.display = 'flex';
    } finally {
      progressDone();
      if (runBtn) runBtn.disabled = false;
    }
  }

  promptEl.onkeydown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      executeAi();
    }
  };

  nbModal('ذكاء Gemini و Markdown', 'sparkle', wrap, [
    { label: 'توليد وتنفيذ', icon: 'sparkle', cls: 'primary', onClick: executeAi },
    { label: 'إغلاق', onClick: nbCloseModal }
  ]);
  runBtn = $<HTMLButtonElement>('#nb-modal-foot .nb-btn.primary');
  renderMode();
}
