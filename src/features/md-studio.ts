import { el, esc, nbCloseModal, nbModal, progress, progressDone, rnd, toast, uid } from '../core/dom';
import { GF_URL } from '../core/fonts';
import { ic } from '../core/icons';
import { addElements, newEl, selectedIds, viewCenter } from '../core/scene';
import { api, hooks, lastAppState } from '../core/state';
import { htmlReg, mdReg, saveRegs } from '../core/storage';
import type { NbElement } from '../types/board';
import { renderPdfEmbedNode } from './pdf-viewer';
// Inline the bundled KaTeX stylesheet into every preview/card document instead of
// depending on a CDN <link> inside the sandboxed srcdoc iframe: when that link was
// slow/blocked, KaTeX's absolutely-positioned spans rendered blank or clipped.
// Only the font files still come from the CDN; if they fail, the layout below
// still holds with fallback fonts instead of collapsing.
import katexCssRaw from 'katex/dist/katex.min.css?raw';

const KATEX_CSS = String(katexCssRaw).replace(
  /url\((['"]?)fonts\//g,
  'url($1https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/fonts/'
);

const h = (...args: any[]) => window.React.createElement(...args);

const MD_CSS = `
  @import url('${GF_URL}');
  body{background:#0A1226;color:#F4F7FF;font-family:'Tajawal',sans-serif;margin:0;padding:18px 24px;direction:rtl;text-align:right;font-size:15px;line-height:1.85}
  h1,h2,h3,h4,h5,h6{line-height:1.35;margin:1.1em 0 .5em}
  h1{font-family:'Lalezar',cursive;font-weight:400;color:#FBBF24;font-size:2.1em;border-bottom:2px solid #FBBF2433;padding-bottom:6px}
  h2{font-family:'Cairo',sans-serif;font-weight:700;color:#2E7CF6;font-size:1.6em}
  h3{font-family:'Changa',sans-serif;font-weight:700;color:#34D399;font-size:1.35em}
  h4{font-family:'El Messiri',sans-serif;color:#ff8f8f;font-size:1.2em}
  h5{font-family:'Reem Kufi',sans-serif;color:#c49bff;font-size:1.08em}
  h6{font-family:'Rakkas',cursive;color:#ffae5c;font-size:1em}
  a{color:#2E7CF6} hr{border:none;border-top:1px dashed #16244A;margin:18px 0}
  blockquote{border-right:3px solid #2E7CF6;margin:10px 0;padding:6px 14px;background:#101B36;border-radius:8px;color:#b8c0d0}
  code{background:#11131a;border:1px solid #16244A;border-radius:5px;padding:1px 6px;font-family:ui-monospace,monospace;font-size:13px;direction:ltr;unicode-bidi:embed}
  pre{background:#11131a;border:1px solid #16244A;border-radius:10px;padding:14px;overflow:auto;direction:ltr;text-align:left}
  pre code{border:none;background:none;padding:0;color:#c9d1e3}
  table{border-collapse:collapse;margin:12px 0;width:100%;border-radius:8px;overflow:hidden}
  th,td{border:1px solid #16244A;padding:7px 12px} th{background:#101B36;color:#FBBF24}
  tr:nth-child(even){background:#20242f}
  img{max-width:100%;border-radius:8px}
  ul.contains-task-list,li.task-list-item{list-style:none}
  input[type=checkbox]{accent-color:#2E7CF6;margin-left:6px}
  *{box-sizing:border-box}
  body{overflow-wrap:break-word}
  /* KaTeX: generous block padding + no overflow-y:hidden, which clipped tall
     display math (fractions, integrals, matrices) in the preview. Wide
     equations scroll horizontally inside .nb-math instead of being cut. */
  .katex{direction:ltr;unicode-bidi:isolate;font-size:1.08em;line-height:1.25;padding:0 .06em}
  .katex-display{margin:0;padding:.45em 0;overflow:visible}
  .katex-display>.katex{white-space:nowrap;text-align:center}
  p>.katex-display{display:block}
  .nb-math{overflow:auto;margin:14px 0;padding:16px 12px;direction:ltr;text-align:center;border-radius:10px;background:rgba(122,162,255,.05);line-height:1.45;scrollbar-width:thin}
  .nb-math .katex{font-size:1.18em}
  .nb-math .katex-display{margin:0;padding:.35em .25em}
  .nb-tex-err,.nb-tex-raw{color:#ff8f8f;font-family:ui-monospace,monospace;font-size:13px;border-bottom:1px dashed #ff8f8f;direction:ltr;unicode-bidi:isolate}
  .katex .mord.text{font-family:'Tajawal',sans-serif}
  .nb-diagram{margin:16px 0;padding:16px;background:#0A1226;border:1px solid #16244A;border-radius:12px;overflow:auto;text-align:center;direction:ltr;min-height:72px}
  .nb-diagram pre.mermaid{background:none;border:none;margin:0;padding:0;color:#7286B3;white-space:pre-wrap;text-align:left;font-size:12px}
  .nb-mmd svg{max-width:100%;height:auto}
  .nb-mmd{animation:nbIn .35s ease}
  /* Per-block loading / library-failure notes injected by the boot scripts */
  .nb-block-status{direction:rtl;text-align:right;font-family:'Tajawal',sans-serif;font-size:13px;line-height:1.7;color:#7286B3;
    border:1px dashed #2a3a63;border-radius:9px;padding:8px 12px;margin:0 0 10px;background:rgba(122,162,255,.06)}
  .nb-block-status.nb-fallback{color:#f2c14e;border-color:#5c4a1e;background:rgba(251,191,36,.07)}
  .nb-block-status b{color:#F4F7FF}
  .nb-markmap-wrap{margin:16px 0}
  .nb-markmap-wrap .markmap{margin:0}
  .nb-markmap-src{margin:10px 0 0;max-height:220px}
  pre.mermaid.nb-err{color:#c9d1e3}
  pre.mermaid.nb-err::before{content:"خطأ في صياغة Mermaid — " attr(data-err);display:block;direction:rtl;text-align:right;color:#ff8f8f;
    font-family:'Tajawal',sans-serif;font-size:13px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px dashed #5c2e2e;white-space:normal}
  .markmap{position:relative;margin:16px 0;background:#0A1226;border:1px solid #16244A;border-radius:12px;overflow:hidden;direction:ltr;
    color:#F4F7FF;font-family:'Tajawal',sans-serif;
    --markmap-text-color:#F4F7FF;--markmap-a-color:#2E7CF6;--markmap-a-hover-color:#a9c1ff;--markmap-code-bg:#11131a;
    --markmap-code-color:#c9d1e3;--markmap-circle-open-bg:#0A1226;--markmap-highlight-bg:#3a3420;--markmap-font:500 15px/20px Tajawal,Cairo,sans-serif}
  .markmap{min-height:240px}
  .markmap > svg{width:100%;height:min(440px,72vh);min-height:240px;display:block;animation:nbIn .35s ease}
  .markmap-foreign{color:#F4F7FF}
  .markmap .mm-toolbar{position:absolute;right:10px;bottom:10px;background:#101B36;border:1px solid #16244A;border-radius:8px;color:#F4F7FF}
  .markmap .mm-toolbar svg{width:16px;height:16px}
  .markmap .mm-toolbar-brand{display:none}
  .nb-loading{color:#7286B3;font-size:12px;padding:30px;text-align:center}
  @keyframes nbIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  ::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-thumb{background:#333a4c;border-radius:4px}`;

const MD_LIBS = {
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
  if (!mk) {
    // marked CDN failed: show the source readably instead of crashing the module.
    return { parse: (s: string) => '<pre dir="auto">' + esc(s) + '</pre>', use: () => {} } as any;
  }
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
          // Wrapper lets the boot script show a loading/fallback note next to the
          // (initially invisible) template without disturbing the autoloader.
          return `<div class="nb-markmap-wrap"><div class="markmap" dir="ltr"><script type="text/template">${String(text).replace(/<\/script/gi, '<\\/script')}</script></div></div>\n`;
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
  // Library availability is part of the key: a parse done before KaTeX/marked
  // loaded (raw-TeX fallback) must not poison the cache for later previews.
  const key = (window.marked ? 'm1' : 'm0') + (window.katex ? 'k1:' : 'k0:') + (md || '');
  const hit = mdDocCache.get(key);
  if (hit) return hit;
  mdFlags = {};
  let body: string;
  try {
    body = mdParser.parse(md || '');
  } catch {
    body = '<pre>' + esc(md || '') + '</pre>';
  }
  const res = { body, flags: mdFlags };
  mdDocCache.set(key, res);
  if (mdDocCache.size > 80) {
    const firstKey = mdDocCache.keys().next().value;
    if (firstKey !== undefined) mdDocCache.delete(firstKey);
  }
  return res;
}

// Shared in-document helper: a clear Arabic note per diagram block while its
// library loads, and instead of a silent blank/raw block if it never arrives.
const NB_BLOCK_STATUS = `
window.__nbStatus = function(host, text, fallback){
  var n = host.querySelector(":scope > .nb-block-status");
  if (!n){ n = document.createElement("div"); n.className = "nb-block-status"; host.insertBefore(n, host.firstChild); }
  n.classList.toggle("nb-fallback", !!fallback);
  n.innerHTML = text;
  return n;
};
window.__nbStatusClear = function(host){
  var n = host && host.querySelector(":scope > .nb-block-status");
  if (n) n.remove();
};`;

const MERMAID_BOOT = `
(async function(){
  var blocks = [].slice.call(document.querySelectorAll(".nb-diagram"));
  blocks.forEach(function(b){ window.__nbStatus(b, "جارٍ رسم مخطط <b>Mermaid</b>…"); });
  if (!window.mermaid){
    blocks.forEach(function(b){
      window.__nbStatus(b, "تعذّر تحميل مكتبة <b>Mermaid</b> — تحقق من الاتصال بالإنترنت. يظهر مصدر المخطط أدناه بدلاً من الرسم:", true);
    });
    window.__nbRestore && window.__nbRestore();
    return;
  }
  var F = "Tajawal, Cairo, sans-serif";
  mermaid.initialize({ startOnLoad:false, theme:"dark", securityLevel:"strict", fontFamily:F,
    flowchart:{ curve:"basis", htmlLabels:true }, mindmap:{ padding:12 },
    themeVariables:{ darkMode:true, fontFamily:F, background:"#0A1226", primaryColor:"#26314f", primaryTextColor:"#F4F7FF",
      primaryBorderColor:"#2E7CF6", secondaryColor:"#2b2440", secondaryBorderColor:"#c49bff", tertiaryColor:"#1d2b29",
      tertiaryBorderColor:"#34D399", lineColor:"#A8B6D8", textColor:"#F4F7FF", mainBkg:"#26314f", nodeBorder:"#2E7CF6",
      clusterBkg:"#1f2331", clusterBorder:"#3a4258", titleColor:"#FBBF24", edgeLabelBackground:"#101B36",
      actorBkg:"#26314f", actorBorder:"#2E7CF6", actorTextColor:"#F4F7FF", signalColor:"#c9d1e3", signalTextColor:"#F4F7FF",
      noteBkgColor:"#3a3420", noteTextColor:"#f2e3b5", noteBorderColor:"#FBBF24",
      pie1:"#2E7CF6", pie2:"#34D399", pie3:"#FBBF24", pie4:"#ff8f8f", pie5:"#c49bff", pie6:"#ffae5c", pie7:"#3bc9db",
      pieTitleTextColor:"#FBBF24", pieSectionTextColor:"#050A18", pieLegendTextColor:"#F4F7FF", pieStrokeColor:"#0A1226",
      taskBkgColor:"#26314f", taskBorderColor:"#2E7CF6", activeTaskBkgColor:"#34D399", doneTaskBkgColor:"#3a4258",
      sectionBkgColor:"#0A1226", altSectionBkgColor:"#20242f", gridColor:"#16244A", todayLineColor:"#ff8f8f" } });
  var els = [].slice.call(document.querySelectorAll("pre.mermaid"));
  for (var i = 0; i < els.length; i++){
    var el = els[i], src = el.textContent, id = "nbm" + i + "x" + Date.now();
    try{
      await mermaid.parse(src);
      var r = await mermaid.render(id, src);
      var d = document.createElement("div"); d.className = "nb-mmd"; d.innerHTML = r.svg;
      var host = el.parentNode;
      el.replaceWith(d); if (r.bindFunctions) r.bindFunctions(d);
      window.__nbStatusClear(host);
    }catch(e){
      window.__nbStatusClear(el.parentNode);
      el.classList.add("nb-err");
      el.setAttribute("data-err", String((e && (e.message || e.str)) || e).split("\\n")[0].slice(0, 180));
      var junk = document.getElementById("d" + id); if (junk) junk.remove();
    }
  }
  window.__nbRestore && window.__nbRestore();
})();`;

// The markmap autoloader renders asynchronously (it dynamically imports its
// deps), so poll each block for its <svg>: clear the note when it appears, and
// after a generous timeout — or immediately if the loader script failed —
// show an Arabic fallback note plus the mind-map source. The .markmap node is
// left intact so a late render can still replace the fallback.
const MARKMAP_BOOT = `
(function(){
  var wraps = [].slice.call(document.querySelectorAll(".nb-markmap-wrap"));
  function fallback(wrap){
    if (wrap.querySelector(":scope > .nb-markmap-src")) return;
    window.__nbStatus(wrap, "تعذّر تحميل مكتبة <b>Markmap</b> — تحقق من الاتصال بالإنترنت. يظهر مصدر الخريطة الذهنية أدناه بدلاً من الرسم:", true);
    var tpl = wrap.querySelector('script[type="text/template"]');
    var pre = document.createElement("pre");
    pre.className = "nb-markmap-src"; pre.setAttribute("dir", "auto");
    pre.textContent = tpl ? tpl.textContent : "";
    wrap.appendChild(pre);
  }
  function done(wrap){
    window.__nbStatusClear(wrap);
    var src = wrap.querySelector(":scope > .nb-markmap-src");
    if (src) src.remove();
    window.__nbRestore && window.__nbRestore();
  }
  wraps.forEach(function(wrap){
    window.__nbStatus(wrap, "جارٍ رسم الخريطة الذهنية <b>Markmap</b>…");
    if (window.__nbMarkmapFailed){ fallback(wrap); return; }
    var waited = 0;
    var iv = setInterval(function(){
      if (wrap.querySelector(".markmap > svg")){ clearInterval(iv); done(wrap); return; }
      waited += 400;
      if (window.__nbMarkmapFailed || waited >= 12000){ clearInterval(iv); fallback(wrap); watchLate(wrap); }
    }, 400);
    function watchLate(w){
      var n = 0;
      var iv2 = setInterval(function(){
        if (w.querySelector(".markmap > svg")){ clearInterval(iv2); done(w); }
        else if (++n > 75) clearInterval(iv2);
      }, 800);
    }
  });
})();`;

export function mdToDoc(md: string, opts: { scrollKey?: string; scroll?: number } = {}): string {
  const { body, flags } = mdParse(md);
  // KaTeX CSS is inlined (see KATEX_CSS) and placed after MD_CSS, then the
  // .nb-math/.katex sizing rules in MD_CSS are re-asserted via a final style
  // block so KaTeX's own rules cannot reintroduce clipping.
  const head = flags.math
    ? `<style>${KATEX_CSS}</style><style>.katex{direction:ltr;unicode-bidi:isolate}.nb-math{overflow:auto;padding:16px 12px}.katex-display{margin:0;padding:.45em 0;overflow:visible}</style>`
    : '';
  const scroll = `<script>(function(){var K=${JSON.stringify(opts.scrollKey || '')},Y=${+(opts.scroll || 0)};
    function r(){ if (Y) window.scrollTo(0, Y); } window.__nbRestore = r; r(); addEventListener("load", r);
    if (K) addEventListener("scroll", function(){ parent.postMessage({ nbScroll: K, y: window.scrollY }, "*"); }, { passive: true });
  })();</script>`;
  const status = flags.mermaid || flags.markmap ? `<script>${NB_BLOCK_STATUS}</script>` : '';
  const mer = flags.mermaid ? `<script src="${MD_LIBS.mermaid}"></script><script>${MERMAID_BOOT}</script>` : '';
  const mm = flags.markmap
    ? `<script>window.markmap = { autoLoader: { toolbar: true } };</script><script src="${MD_LIBS.markmap}" onerror="window.__nbMarkmapFailed=1"></script><script>${MARKMAP_BOOT}</script>`
    : '';
  return `<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>${MD_CSS}</style>${head}</head><body>${body}${scroll}${status}${mer}${mm}</body></html>`;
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

/* ---------- element helpers (for the properties panel / tools) ---------- */

export const MD_LINK_PREFIX = 'nboard://md/';
export const HTML_LINK_PREFIX = 'nboard://html/';

type LinkLike = Pick<NbElement, 'link'> | { link?: string | null } | null | undefined;

/** Registry id of a Markdown card element, or null if it is not one. */
export function mdIdOf(el: LinkLike): string | null {
  const link = el?.link || '';
  return link.startsWith(MD_LINK_PREFIX) && link.length > MD_LINK_PREFIX.length ? link.slice(MD_LINK_PREFIX.length) : null;
}

/** Registry id of an HTML-embed element, or null if it is not one. */
export function htmlIdOf(el: LinkLike): string | null {
  const link = el?.link || '';
  return link.startsWith(HTML_LINK_PREFIX) && link.length > HTML_LINK_PREFIX.length ? link.slice(HTML_LINK_PREFIX.length) : null;
}

export function isMdElement(el: LinkLike): boolean {
  return mdIdOf(el) !== null;
}

export function isHtmlEmbed(el: LinkLike): boolean {
  return htmlIdOf(el) !== null;
}

/** Current Markdown source of a card element, or null if not a Markdown card. */
export function mdSourceForElement(el: LinkLike): string | null {
  const id = mdIdOf(el);
  return id === null ? null : mdReg[id] ?? '';
}

/**
 * Open the Markdown source editor for a card element (e.g. from the properties
 * panel's "edit source" action). Returns false for non-Markdown elements.
 */
export function editMdForElement(el: LinkLike): boolean {
  const id = mdIdOf(el);
  if (id === null) return false;
  openMdEditor(id);
  return true;
}

/** Largest size a newly inserted Markdown card may take, in scene units. */
export const MD_CARD_MAX = { width: 520, height: 380 } as const;

/**
 * Insert size for a new card: at most MD_CARD_MAX, and never more than ~72% of
 * the visible viewport (in scene units, so zoom is accounted for) — a card
 * dropped while zoomed in used to cover the whole board.
 */
export function mdCardSize(): { width: number; height: number } {
  const s = api ? api.getAppState() : lastAppState;
  let { width, height } = MD_CARD_MAX as { width: number; height: number };
  if (s && s.zoom?.value > 0 && s.width > 0 && s.height > 0) {
    width = Math.min(width, (s.width / s.zoom.value) * 0.72);
    height = Math.min(height, (s.height / s.zoom.value) * 0.72);
  }
  return { width: Math.max(240, Math.round(width)), height: Math.max(180, Math.round(height)) };
}

export function createMdBlock(md: string, x?: number, y?: number): void {
  const id = uid();
  mdReg[id] = md;
  saveRegs();
  const { width, height } = mdCardSize();
  const pos = x === undefined || y === undefined ? viewCenter(width, height) : { x, y };
  addElements(
    [newEl({ type: 'embeddable', link: MD_LINK_PREFIX + id, x: pos.x, y: pos.y, width, height, strokeColor: '#2E7CF6', validated: true })],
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
  const ta = el('textarea', { spellcheck: 'false', dir: 'ltr', wrap: 'soft' }) as HTMLTextAreaElement;
  // Source is code: pin the base direction LTR (inline, so it cannot be lost to
  // the RTL modal/CSS around it) while unicode-bidi:plaintext lets each Arabic
  // paragraph order itself. Without this, Markdown markers, $…$ math and
  // ``` fences jumped to the wrong end of mixed Arabic lines.
  ta.style.direction = 'ltr';
  ta.style.unicodeBidi = 'plaintext';
  ta.style.textAlign = 'left';
  ta.value = existingId ? mdReg[existingId] || '' : MD_SAMPLE_ADV;
  const fr = el('iframe', { sandbox: MD_SANDBOX, title: 'معاينة Markdown' });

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
  const aiInp = el('input', { placeholder: 'اطلب تعديلاً أو إضافة (أو اتركه فارغاً لإصلاح Mermaid/KaTeX)…', dir: 'auto' }) as HTMLInputElement;
  aiInp.style.unicodeBidi = 'plaintext';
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
  let lastPreviewSrc = '';
  const refresh = () => {
    // Reassigning srcdoc reloads the preview document (and its Mermaid/Markmap
    // CDN scripts) from scratch, so skip no-op refreshes entirely.
    if (ta.value !== lastPreviewSrc) {
      lastPreviewSrc = ta.value;
      fr.srcdoc = mdToDoc(ta.value, { scrollKey, scroll: mdScroll[scrollKey] || 0 });
    }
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
    // Diagram docs reload CDN libraries on every refresh; give typing a longer
    // pause so a render is not killed mid-load on each keystroke.
    t = setTimeout(refresh, f.mermaid || f.markmap ? 900 : 220);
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
            .map((e) => (e.link === MD_LINK_PREFIX + existingId ? { ...e, version: e.version + 1, versionNonce: rnd(), updated: Date.now() } : e))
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
    if (e && editMdForElement(e)) return;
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
    addElements([newEl({ type: 'embeddable', link: url, x: p.x, y: p.y, width: 640, height: 400, strokeColor: '#34D399', validated: true })], true);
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
    [newEl({ type: 'embeddable', link: HTML_LINK_PREFIX + id, x: pos.x, y: pos.y, width: 760, height: 540, strokeColor: '#ffae5c', validated: true })],
    true
  );
  toast('تم عرض «' + (name || 'HTML') + '» كعنصر تفاعلي', 'ok');
}

export function renderEmbeddable(element: NbElement): any {
  const link = element.link || '';
  const style = { width: '100%', height: '100%', border: 'none', borderRadius: '8px', background: '#0A1226' };
  if (link.startsWith('nboard://pdf/')) {
    return renderPdfEmbedNode(link.slice(13), element);
  }
  const mdId = mdIdOf(element);
  if (mdId !== null) {
    return h('iframe', { style, sandbox: MD_SANDBOX, title: 'Markdown', srcDoc: mdToDoc(mdReg[mdId] || '*المحتوى غير موجود*') });
  }
  const htmlId = htmlIdOf(element);
  if (htmlId !== null) {
    return h('iframe', {
      style,
      sandbox: HTML_SANDBOX,
      title: 'HTML',
      srcDoc: htmlReg[htmlId] || "<body style='background:#0A1226;color:#FB7185;font-family:sans-serif'>missing html</body>"
    });
  }
  return null;
}
