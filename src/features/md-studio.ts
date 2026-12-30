import { el, esc, nbCloseModal, nbModal, progress, progressDone, rnd, toast, uid } from '../core/dom';
import { GF_URL } from '../core/fonts';
import { ic } from '../core/icons';
import { addElements, newEl, selectedIds, viewCenter } from '../core/scene';
import { api, hooks } from '../core/state';
import { htmlReg, mdReg, saveRegs } from '../core/storage';
import type { NbElement } from '../types/board';
import { renderPdfEmbedNode } from './pdf-viewer';

const h = (...args: any[]) => window.React.createElement(...args);

const MD_CSS = `
  @import url('${GF_URL}');
  body{background:#1b1e27;color:#e7e9f0;font-family:'Tajawal',sans-serif;margin:0;padding:18px 24px;direction:rtl;text-align:right;font-size:15px;line-height:1.85}
  h1,h2,h3,h4,h5,h6{line-height:1.35;margin:1.1em 0 .5em}
  h1{font-family:'Lalezar',cursive;font-weight:400;color:#f2c25b;font-size:2.1em;border-bottom:2px solid #f2c25b33;padding-bottom:6px}
  h2{font-family:'Cairo',sans-serif;font-weight:700;color:#7aa2ff;font-size:1.6em}
  h3{font-family:'Changa',sans-serif;font-weight:700;color:#5fd4a0;font-size:1.35em}
  h4{font-family:'El Messiri',sans-serif;color:#ff8f8f;font-size:1.2em}
  h5{font-family:'Reem Kufi',sans-serif;color:#c49bff;font-size:1.08em}
  h6{font-family:'Rakkas',cursive;color:#ffae5c;font-size:1em}
  a{color:#7aa2ff} hr{border:none;border-top:1px dashed #2f3443;margin:18px 0}
  blockquote{border-right:3px solid #7aa2ff;margin:10px 0;padding:6px 14px;background:#232734;border-radius:8px;color:#b8c0d0}
  code{background:#11131a;border:1px solid #2f3443;border-radius:5px;padding:1px 6px;font-family:ui-monospace,monospace;font-size:13px;direction:ltr;unicode-bidi:embed}
  pre{background:#11131a;border:1px solid #2f3443;border-radius:10px;padding:14px;overflow:auto;direction:ltr;text-align:left}
  pre code{border:none;background:none;padding:0;color:#c9d1e3}
  table{border-collapse:collapse;margin:12px 0;width:100%;border-radius:8px;overflow:hidden}
  th,td{border:1px solid #2f3443;padding:7px 12px} th{background:#232734;color:#f2c25b}
  tr:nth-child(even){background:#20242f}
  img{max-width:100%;border-radius:8px}
  ul.contains-task-list,li.task-list-item{list-style:none}
  input[type=checkbox]{accent-color:#7aa2ff;margin-left:6px}
  .katex{direction:ltr;unicode-bidi:isolate;font-size:1.1em}
  .nb-math{overflow-x:auto;overflow-y:hidden;margin:14px 0;padding:8px 6px;direction:ltr;text-align:center;border-radius:10px;background:rgba(122,162,255,.05)}
  .nb-math .katex-display{margin:0}
  .nb-tex-err,.nb-tex-raw{color:#ff8f8f;font-family:ui-monospace,monospace;font-size:13px;border-bottom:1px dashed #ff8f8f;direction:ltr;unicode-bidi:isolate}
  .katex .mord.text{font-family:'Tajawal',sans-serif}
  .nb-diagram{margin:16px 0;padding:16px;background:#161922;border:1px solid #2f3443;border-radius:12px;overflow:auto;text-align:center;direction:ltr}
  .nb-diagram pre.mermaid{background:none;border:none;margin:0;padding:0;color:#5b6378;white-space:pre-wrap;text-align:left;font-size:12px}
  .nb-mmd svg{max-width:100%;height:auto}
  .nb-mmd{animation:nbIn .35s ease}
  pre.mermaid.nb-err{color:#c9d1e3}
  pre.mermaid.nb-err::before{content:"خطأ في صياغة Mermaid — " attr(data-err);display:block;direction:rtl;text-align:right;color:#ff8f8f;
    font-family:'Tajawal',sans-serif;font-size:13px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px dashed #5c2e2e;white-space:normal}
  .markmap{position:relative;margin:16px 0;background:#161922;border:1px solid #2f3443;border-radius:12px;overflow:hidden;direction:ltr;
    color:#e7e9f0;font-family:'Tajawal',sans-serif;
    --markmap-text-color:#e7e9f0;--markmap-a-color:#7aa2ff;--markmap-a-hover-color:#a9c1ff;--markmap-code-bg:#11131a;
    --markmap-code-color:#c9d1e3;--markmap-circle-open-bg:#1b1e27;--markmap-highlight-bg:#3a3420;--markmap-font:500 15px/20px Tajawal,Cairo,sans-serif}
  .markmap > svg{width:100%;height:min(440px,72vh);display:block;animation:nbIn .35s ease}
  .markmap-foreign{color:#e7e9f0}
  .markmap .mm-toolbar{position:absolute;right:10px;bottom:10px;background:#232734;border:1px solid #2f3443;border-radius:8px;color:#e7e9f0}
  .markmap .mm-toolbar svg{width:16px;height:16px}
  .markmap .mm-toolbar-brand{display:none}
  .nb-loading{color:#5b6378;font-size:12px;padding:30px;text-align:center}
  @keyframes nbIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  ::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-thumb{background:#333a4c;border-radius:4px}`;

const MD_LIBS = {
  katexCss: 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css',
  mermaid: 'https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js',
  markmap: 'https://cdn.jsdelivr.net/npm/markmap-autoloader@0.16'
};

interface MdFlags {
  math?: boolean;
  mermaid?: boolean;
  markmap?: boolean;
}

let mdFlags: MdFlags = {};

function renderTex(tex: string, display: boolean): string {
  mdFlags.math = true;
  if (!window.katex) return `<code class="nb-tex-raw">${esc(tex)}</code>`;
  try {
    return window.katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      strict: 'ignore',
      output: 'htmlAndMathml',
      trust: false,
      macros: { '\\R': '\\mathbb{R}', '\\N': '\\mathbb{N}', '\\Z': '\\mathbb{Z}', '\\Q': '\\mathbb{Q}', '\\C': '\\mathbb{C}' }
    });
  } catch (e: any) {
    return `<span class="nb-tex-err" title="${esc((e && e.message) || '')}">${esc(tex)}</span>`;
  }
}

const mathBlockExt = {
  name: 'mathBlock',
  level: 'block',
  start(src: string) {
    const m = src.match(/(^|\n) {0,3}(\$\$|\\\[)/);
    return m ? (m.index || 0) + m[1].length : undefined;
  },
  tokenizer(src: string) {
    const m =
      /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src) ||
      /^ {0,3}\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/.exec(src);
    if (m) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
  },
  renderer(t: { text: string }) {
    return `<div class="nb-math">${renderTex(t.text, true)}</div>\n`;
  }
};

const mathInlineExt = {
  name: 'mathInline',
  level: 'inline',
  start(src: string) {
    const i = src.search(/\$|\\\(/);
    return i < 0 ? undefined : i;
  },
  tokenizer(src: string) {
    let m = /^\$\$((?:\\.|[^\\$])+?)\$\$/.exec(src);
    if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
    m = /^\\\(([\s\S]+?)\\\)/.exec(src);
    if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: false };
    m = /^\$(?!\s)((?:\\.|[^\\$\n])+?)\$(?!\d)/.exec(src);
    if (m && !/\s$/.test(m[1])) return { type: 'mathInline', raw: m[0], text: m[1], display: false };
  },
  renderer(t: { text: string; display: boolean }) {
    return renderTex(t.text, t.display);
  }
};

const mdParser = (() => {
  const mk = window.marked;
  const parser = mk.Marked ? new mk.Marked({ gfm: true, breaks: true }) : (mk.setOptions({ gfm: true, breaks: true }), mk);
  parser.use({
    extensions: [mathBlockExt, mathInlineExt],
    renderer: {
      code(a: any, b: any) {
        const text = a && typeof a === 'object' ? a.text : a;
        const lang = String((a && typeof a === 'object' ? a.lang : b) || '')
          .trim()
          .split(/\s+/)[0]
          .toLowerCase();
        if (lang === 'mermaid') {
          mdFlags.mermaid = true;
          return `<div class="nb-diagram" dir="ltr"><pre class="mermaid">${esc(text)}</pre></div>\n`;
        }
        if (lang === 'markmap' || lang === 'mindmap-md') {
          mdFlags.markmap = true;
          return `<div class="markmap" dir="ltr"><script type="text/template">${String(text).replace(/<\/script/gi, '<\\/script')}</script></div>\n`;
        }
        if (['math', 'latex', 'katex', 'tex'].includes(lang)) return `<div class="nb-math">${renderTex(text, true)}</div>\n`;
        return false;
      }
    }
  });
  return parser;
})();

const mdDocCache = new Map<string, { body: string; flags: MdFlags }>();
export function mdParse(md: string): { body: string; flags: MdFlags } {
  const key = md || '';
  const hit = mdDocCache.get(key);
  if (hit) return hit;
  mdFlags = {};
  let body: string;
  try {
    body = mdParser.parse(key);
  } catch {
    body = '<pre>' + esc(key) + '</pre>';
  }
  const res = { body, flags: mdFlags };
  mdDocCache.set(key, res);
  if (mdDocCache.size > 80) {
    const firstKey = mdDocCache.keys().next().value;
    if (firstKey !== undefined) mdDocCache.delete(firstKey);
  }
  return res;
}

const MERMAID_BOOT = `
(async function(){
  if (!window.mermaid) return;
  var F = "Tajawal, Cairo, sans-serif";
  mermaid.initialize({ startOnLoad:false, theme:"dark", securityLevel:"strict", fontFamily:F,
    flowchart:{ curve:"basis", htmlLabels:true }, mindmap:{ padding:12 },
    themeVariables:{ darkMode:true, fontFamily:F, background:"#161922", primaryColor:"#26314f", primaryTextColor:"#e7e9f0",
      primaryBorderColor:"#7aa2ff", secondaryColor:"#2b2440", secondaryBorderColor:"#c49bff", tertiaryColor:"#1d2b29",
      tertiaryBorderColor:"#5fd4a0", lineColor:"#8b93a7", textColor:"#e7e9f0", mainBkg:"#26314f", nodeBorder:"#7aa2ff",
      clusterBkg:"#1f2331", clusterBorder:"#3a4258", titleColor:"#f2c25b", edgeLabelBackground:"#232734",
      actorBkg:"#26314f", actorBorder:"#7aa2ff", actorTextColor:"#e7e9f0", signalColor:"#c9d1e3", signalTextColor:"#e7e9f0",
      noteBkgColor:"#3a3420", noteTextColor:"#f2e3b5", noteBorderColor:"#f2c25b",
      pie1:"#7aa2ff", pie2:"#5fd4a0", pie3:"#f2c25b", pie4:"#ff8f8f", pie5:"#c49bff", pie6:"#ffae5c", pie7:"#3bc9db",
      pieTitleTextColor:"#f2c25b", pieSectionTextColor:"#0f1117", pieLegendTextColor:"#e7e9f0", pieStrokeColor:"#161922",
      taskBkgColor:"#26314f", taskBorderColor:"#7aa2ff", activeTaskBkgColor:"#5fd4a0", doneTaskBkgColor:"#3a4258",
      sectionBkgColor:"#1b1e27", altSectionBkgColor:"#20242f", gridColor:"#2f3443", todayLineColor:"#ff8f8f" } });
  var els = [].slice.call(document.querySelectorAll("pre.mermaid"));
  for (var i = 0; i < els.length; i++){
    var el = els[i], src = el.textContent, id = "nbm" + i + "x" + Date.now();
    try{
      await mermaid.parse(src);
      var r = await mermaid.render(id, src);
      var d = document.createElement("div"); d.className = "nb-mmd"; d.innerHTML = r.svg;
      el.replaceWith(d); if (r.bindFunctions) r.bindFunctions(d);
    }catch(e){
      el.classList.add("nb-err");
      el.setAttribute("data-err", String((e && (e.message || e.str)) || e).split("\\n")[0].slice(0, 180));
      var junk = document.getElementById("d" + id); if (junk) junk.remove();
    }
  }
  window.__nbRestore && window.__nbRestore();
})();`;

export function mdToDoc(md: string, opts: { scrollKey?: string; scroll?: number } = {}): string {
  const { body, flags } = mdParse(md);
  const head = flags.math ? `<link rel="stylesheet" href="${MD_LIBS.katexCss}">` : '';
  const scroll = `<script>(function(){var K=${JSON.stringify(opts.scrollKey || '')},Y=${+(opts.scroll || 0)};
    function r(){ if (Y) window.scrollTo(0, Y); } window.__nbRestore = r; r(); addEventListener("load", r);
    if (K) addEventListener("scroll", function(){ parent.postMessage({ nbScroll: K, y: window.scrollY }, "*"); }, { passive: true });
  })();</script>`;
  const mer = flags.mermaid ? `<script src="${MD_LIBS.mermaid}"></script><script>${MERMAID_BOOT}</script>` : '';
  const mm = flags.markmap ? `<script>window.markmap = { autoLoader: { toolbar: true } };</script><script src="${MD_LIBS.markmap}"></script>` : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"><style>${MD_CSS}</style>${head}</head><body>${body}${scroll}${mer}${mm}</body></html>`;
}

export const MD_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
export const HTML_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';
const mdScroll: Record<string, number> = {};

export function initMdScrollListener(signal?: AbortSignal): void {
  window.addEventListener(
    'message',
    (e) => {
      if (e.data && e.data.nbScroll) mdScroll[e.data.nbScroll] = e.data.y;
    },
    { signal }
  );
}

export function createMdBlock(md: string, x?: number, y?: number): void {
  const id = uid();
  mdReg[id] = md;
  saveRegs();
  const pos = x === undefined || y === undefined ? viewCenter(620, 460) : { x, y };
  addElements(
    [newEl({ type: 'embeddable', link: 'nboard://md/' + id, x: pos.x, y: pos.y, width: 620, height: 460, strokeColor: '#7aa2ff', validated: true })],
    true
  );
  toast('تمت إضافة كتلة Markdown', 'ok');
}

const MD_SAMPLE_ADV = [
  '# دليل Markdown المتقدم',
  'نص **عريض** و *مائل* و `كود` — مع دعم كامل لـ GFM، والمعادلات، و Mermaid، و Markmap.',
  '',
  '## المعادلات الرياضية — KaTeX',
  'معادلة سطرية: $E = mc^2$ ونظرية فيثاغورس $a^2 + b^2 = c^2$',
  '',
  '$$',
  '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}',
  '$$',
  '',
  '$$',
  '\\mathbf{A} = \\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}, \\qquad \\det(\\mathbf{A}) = ad - bc',
  '$$',
  '',
  'الكيمياء عبر mhchem: $\\ce{2H2 + O2 -> 2H2O}$',
  '',
  '## مخططات Mermaid',
  '```mermaid',
  'flowchart LR',
  '  A[فكرة] --> B{تقييم}',
  '  B -- نعم --> C[تنفيذ]',
  '  B -- لا --> D[مراجعة]',
  '  D --> A',
  '```',
  '',
  '## خريطة ذهنية — Markmap',
  '```markmap',
  '# Nagy Space',
  '## الرسم',
  '- أشكال وأسهم',
  '- حركة الحدود',
  '## الوسائط',
  '- PDF',
  '- Markdown',
  '  - KaTeX',
  '  - Mermaid',
  '  - Markmap',
  '## التصدير',
  '- nboard',
  '- PNG',
  '```',
  '',
  '### جدول',
  '| الميزة | الحالة |',
  '|---|---|',
  '| المعادلات | ✓ |',
  '| المخططات | ✓ |',
  '| الخرائط الذهنية | ✓ |',
  '',
  '- [x] مهمة منجزة',
  '- [ ] مهمة قادمة'
].join('\n');

const MD_SNIPPETS: Array<{ grp?: string; icon?: string; tip?: string; text?: string }> = [
  { grp: 'Math' },
  { icon: 'sigma', tip: 'معادلة سطرية  $…$', text: '$\\frac{a}{b} + \\sqrt{x}$' },
  { icon: 'fx', tip: 'معادلة كتلية  $$…$$', text: '\n$$\n\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}\n$$\n' },
  { grp: 'Mermaid' },
  {
    icon: 'workflow',
    tip: 'مخطط انسيابي — flowchart',
    text: '\n```mermaid\nflowchart TD\n  A[البداية] --> B{شرط؟}\n  B -- نعم --> C[خطوة ١]\n  B -- لا --> D[خطوة ٢]\n  C --> E[النهاية]\n  D --> E\n```\n'
  },
  {
    icon: 'sequence',
    tip: 'مخطط تسلسلي — sequence',
    text: '\n```mermaid\nsequenceDiagram\n  participant U as المستخدم\n  participant S as الخادم\n  U->>S: إرسال طلب\n  S-->>U: استجابة\n  Note over U,S: اتصال مشفّر\n```\n'
  },
  {
    icon: 'classDiag',
    tip: 'مخطط الأصناف — class',
    text: '\n```mermaid\nclassDiagram\n  class Shape {\n    +color\n    +draw()\n  }\n  Shape <|-- Circle\n  Shape <|-- Square\n```\n'
  },
  {
    icon: 'pieChart',
    tip: 'مخطط دائري — pie',
    text: '\n```mermaid\npie title توزيع الوقت\n  "تصميم" : 40\n  "تطوير" : 45\n  "اختبار" : 15\n```\n'
  },
  {
    icon: 'gantt',
    tip: 'مخطط جانت — gantt',
    text: '\n```mermaid\ngantt\n  title خطة المشروع\n  dateFormat YYYY-MM-DD\n  section التخطيط\n  تحليل المتطلبات :a1, 2025-01-01, 7d\n  التصميم :after a1, 10d\n  section التنفيذ\n  البرمجة :2025-01-18, 20d\n```\n'
  },
  { grp: 'Markmap' },
  {
    icon: 'network',
    tip: 'خريطة ذهنية — markmap',
    text: '\n```markmap\n# الموضوع الرئيسي\n## الفرع الأول\n- فكرة\n- فكرة أخرى\n## الفرع الثاني\n- تفاصيل\n  - تفاصيل أدق\n```\n'
  }
];

function insertAtCursor(ta: HTMLTextAreaElement, text: string): void {
  ta.focus();
  let ok = false;
  try {
    ok = document.execCommand('insertText', false, text);
  } catch {}
  if (!ok) {
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input'));
  }
}

export interface MdEditorMountHandle {
  save: () => void;
  focus: () => void;
}

export function mountMdEditorWorkspace(
  host: HTMLElement,
  existingId?: string | null,
  onSaved?: () => void
): MdEditorMountHandle {
  host.innerHTML = '';
  const wrap = el('div', { class: 'nb-md-edit' });
  const c1 = el('div', { class: 'nb-md-col' }, `<div class="cap">${ic('edit', 13)} المصدر</div>`);
  const feats = el(
    'span',
    { class: 'nb-md-feats' },
    `<span class="nb-md-feat" data-f="math">${ic('sigma', 11)}KaTeX</span><span class="nb-md-feat" data-f="mermaid">${ic('workflow', 11)}Mermaid</span><span class="nb-md-feat" data-f="markmap">${ic('network', 11)}Markmap</span>`
  );
  const cap2 = el('div', { class: 'cap' }, `${ic('eye', 13)} المعاينة الحية`);
  cap2.appendChild(feats);
  const c2 = el('div', { class: 'nb-md-col' });
  c2.appendChild(cap2);
  const ta = el('textarea', { spellcheck: 'false' }) as HTMLTextAreaElement;
  ta.value = existingId ? mdReg[existingId] || '' : MD_SAMPLE_ADV;
  const fr = el('iframe', { sandbox: MD_SANDBOX });

  const tools = el('div', { class: 'nb-md-tools' });
  MD_SNIPPETS.forEach((s, i) => {
    if (s.grp) {
      if (i) tools.appendChild(el('span', { class: 'nb-sep' }));
      tools.appendChild(el('span', { class: 'grp' }, s.grp));
      return;
    }
    const b = el('button', { 'data-tip': s.tip || '' }, ic(s.icon || 'square', 15));
    b.onclick = () => insertAtCursor(ta, s.text || '');
    tools.appendChild(b);
  });
  tools.appendChild(el('span', { class: 'nb-sep' }));
  const aiToggle = el(
    'button',
    { class: 'ai-btn', 'data-tip': 'توليد أو إصلاح الصياغة باستخدام Gemini' },
    ic('sparkle', 14) + '<span>مساعد Gemini</span>'
  );
  const aiBar = el('div', { class: 'nb-md-ai-bar' });
  const aiInp = el('input', { placeholder: 'اطلب تعديلاً أو إضافة (أو اتركه فارغاً لإصلاح Mermaid/KaTeX)…' }) as HTMLInputElement;
  const aiFix = el('button', { class: 'nb-btn primary', style: 'height:28px;padding:0 11px;font-size:12px' }, ic('sparkle', 13) + '<span>تنفيذ</span>') as HTMLButtonElement;
  const aiClose = el('button', { class: 'nb-hbtn', 'data-tip': 'إغلاق' }, ic('x', 13));
  aiBar.append(aiInp, aiFix, aiClose);
  aiToggle.onclick = () => {
    aiBar.classList.toggle('show');
    if (aiBar.classList.contains('show')) aiInp.focus();
  };
  aiClose.onclick = () => aiBar.classList.remove('show');

  const scrollKey = 'ed-' + uid();
  let t: ReturnType<typeof setTimeout> | null = null;
  const refresh = () => {
    fr.srcdoc = mdToDoc(ta.value, { scrollKey, scroll: mdScroll[scrollKey] || 0 });
    const f = mdParse(ta.value).flags;
    feats.querySelectorAll<HTMLElement>('.nb-md-feat').forEach((x) => {
      const k = x.dataset.f as keyof MdFlags;
      x.classList.toggle('on', !!f[k]);
    });
  };

  const runMdAi = async () => {
    const q = aiInp.value.trim();
    aiFix.disabled = true;
    aiInp.disabled = true;
    progress('جارِ المعالجة عبر Gemini…', null);
    try {
      const { callGeminiAssist } = await import('./ai-studio');
      const hasContent = ta.value.trim().length > 0;
      const data = hasContent
        ? await callGeminiAssist({ mode: 'fix_markdown', prompt: q, context: ta.value })
        : await callGeminiAssist({ mode: 'markdown', prompt: q || 'أنشئ دليلاً منظماً مع معادلات ومخطط Mermaid' });
      if (data.markdown) {
        ta.value = data.markdown;
        refresh();
        toast('تم تحديث محتوى Markdown بواسطة Gemini', 'ok');
        aiBar.classList.remove('show');
        aiInp.value = '';
      }
    } catch (err: any) {
      toast((err && err.message) || 'تعذر تنفيذ طلب Gemini', 'err');
    } finally {
      progressDone();
      aiFix.disabled = false;
      aiInp.disabled = false;
    }
  };
  aiFix.onclick = runMdAi;
  aiInp.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runMdAi();
    }
  };
  tools.appendChild(aiToggle);
  c1.append(tools, aiBar, ta);
  c2.appendChild(fr);
  wrap.append(c1, c2);
  host.appendChild(wrap);

  ta.oninput = () => {
    if (t) clearTimeout(t);
    const f = mdParse(ta.value).flags;
    t = setTimeout(refresh, f.mermaid || f.markmap ? 480 : 220);
  };
  ta.onkeydown = (e) => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      insertAtCursor(ta, '  ');
    }
  };
  refresh();

  return {
    save: () => {
      if (existingId && api) {
        mdReg[existingId] = ta.value;
        saveRegs();
        api.updateScene({
          elements: api
            .getSceneElements()
            .map((e) => (e.link === 'nboard://md/' + existingId ? { ...e, version: e.version + 1, versionNonce: rnd(), updated: Date.now() } : e))
        });
        toast('تم تحديث الكتلة', 'ok');
      } else {
        createMdBlock(ta.value);
      }
      onSaved?.();
    },
    focus: () => ta.focus()
  };
}

export function openMdEditor(existingId?: string | null): void {
  hooks.openAiModal('md_editor', existingId || null);
}

export function mdToolAction(): void {
  const ids = selectedIds();
  if (ids.length === 1 && api) {
    const e = api.getSceneElements().find((x) => x.id === ids[0]);
    if (e && e.link && e.link.startsWith('nboard://md/')) {
      hooks.openAiModal('md_editor', e.link.slice(12));
      return;
    }
  }
  hooks.openAiModal('md_editor', null);
}

export function openEmbedDialog(): void {
  const wrap = el('div');
  const box = el('div', { class: 'nb-url' }, ic('link', 16));
  const inp = el('input', { placeholder: 'https://example.com' });
  box.appendChild(inp);
  wrap.append(
    box,
    el(
      'p',
      { class: 'nb-note', style: 'margin:12px 0 0' },
      ic('info', 14) +
        '<span>يدعم يوتيوب وفيميو وخرائط جوجل وأي موقع يسمح بالتضمين. يمكنك أيضاً سحب ملف ‎.html‎ من جهازك وإفلاته على السبورة ليظهر كعنصر تفاعلي.</span>'
    )
  );
  const go = () => {
    let url = inp.value.trim();
    if (!url) return toast('أدخل رابطاً أولاً', 'err');
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    const p = viewCenter(640, 400);
    addElements([newEl({ type: 'embeddable', link: url, x: p.x, y: p.y, width: 640, height: 400, strokeColor: '#5fd4a0', validated: true })], true);
    nbCloseModal();
    toast('تم تضمين الصفحة', 'ok');
  };
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') go();
  };
  nbModal('تضمين ويب', 'globe', wrap, [
    { label: 'تضمين', icon: 'check', cls: 'primary', onClick: go },
    {
      label: 'رسم إطار يدوياً',
      icon: 'frame',
      onClick() {
        api?.setActiveTool({ type: 'embeddable' });
        nbCloseModal();
      }
    },
    { label: 'إلغاء', onClick: nbCloseModal }
  ]);
  setTimeout(() => inp.focus(), 60);
}

export function createHtmlBlock(htmlText: string, x?: number, y?: number, name?: string): void {
  const id = uid();
  htmlReg[id] = htmlText;
  saveRegs();
  const pos = x === undefined || y === undefined ? viewCenter(760, 540) : { x, y };
  addElements(
    [newEl({ type: 'embeddable', link: 'nboard://html/' + id, x: pos.x, y: pos.y, width: 760, height: 540, strokeColor: '#ffae5c', validated: true })],
    true
  );
  toast('تم عرض «' + (name || 'HTML') + '» كعنصر تفاعلي', 'ok');
}

export function renderEmbeddable(element: NbElement): any {
  const link = element.link || '';
  const style = { width: '100%', height: '100%', border: 'none', borderRadius: '8px', background: '#1b1e27' };
  if (link.startsWith('nboard://pdf/')) {
    return renderPdfEmbedNode(link.slice(13), element);
  }
  if (link.startsWith('nboard://md/')) {
    return h('iframe', { style, sandbox: MD_SANDBOX, srcDoc: mdToDoc(mdReg[link.slice(12)] || '*المحتوى غير موجود*') });
  }
  if (link.startsWith('nboard://html/')) {
    return h('iframe', {
      style,
      sandbox: HTML_SANDBOX,
      srcDoc: htmlReg[link.slice(14)] || "<body style='background:#1b1e27;color:#ff7b7b;font-family:sans-serif'>missing html</body>"
    });
  }
  return null;
}
