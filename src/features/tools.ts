import { $, el, esc, isTyping, modalOpen, toast } from '../core/dom';
import { ic } from '../core/icons';
import { focusCanvas } from '../core/scene';
import { api, hooks, lastAppState } from '../core/state';
import { store, uiPrefs } from '../core/storage';
import type { ToolCfg, ToolDef } from '../types/board';

export const TOOL_DEFS: ToolDef[] = [
  { id: 'selection', icon: 'pointer', name: 'تحديد', key: 'V' },
  { id: 'hand', icon: 'hand', name: 'تحريك السبورة', key: 'H' },
  { id: 'freedraw', icon: 'pencil', name: 'رسم حر', key: 'P' },
  { id: 'rectangle', icon: 'square', name: 'مستطيل', key: 'R' },
  { id: 'diamond', icon: 'diamond', name: 'معيّن', key: 'D' },
  { id: 'ellipse', icon: 'circle', name: 'دائرة', key: 'O' },
  { id: 'arrow', icon: 'arrow', name: 'سهم', key: 'A' },
  { id: 'line', icon: 'line', name: 'خط', key: 'L' },
  { id: 'text', icon: 'text', name: 'نص (يدعم RTL)', key: 'T' },
  { id: 'image', icon: 'image', name: 'صورة', key: '9' },
  { id: 'frame', icon: 'frame', name: 'إطار', key: 'F' },
  { id: 'eraser', icon: 'eraser', name: 'ممحاة', key: 'E' },
  { id: 'laser', icon: 'laser', name: 'مؤشر ليزر', key: 'K' },
  { id: 'embed', icon: 'globe', name: 'تضمين ويب', defaultCombo: 'Alt+KeyW', custom: () => hooks.openEmbedDialog() },
  { id: 'upload', icon: 'upload', name: 'استيراد PDF / MD / HTML', defaultCombo: 'Alt+KeyU', custom: () => $('#nb-import-file')?.click() },
  { id: 'emoji', icon: 'smile', name: 'إيموجي', defaultCombo: 'Alt+KeyJ', custom: () => hooks.toggleEmojiPicker() },
  { id: 'ai', icon: 'sigma', name: 'ذكاء Gemini و Markdown', defaultCombo: 'Alt+KeyG', custom: () => hooks.openAiModal() }
];

function initToolCfg(): ToolCfg[] {
  let cfg = store.get<ToolCfg[] | null>('tools2', null) || TOOL_DEFS.map((t) => ({ id: t.id, hidden: false, key: null }));
  cfg = cfg.filter((c) => TOOL_DEFS.some((d) => d.id === c.id));
  TOOL_DEFS.forEach((d) => {
    if (!cfg.some((c) => c.id === d.id)) cfg.push({ id: d.id, hidden: false, key: null });
  });
  return cfg;
}

export let toolCfg: ToolCfg[] = initToolCfg();
export function setToolCfg(next: ToolCfg[]): void {
  toolCfg = next;
}
export const saveTools = (): void => store.set('tools2', toolCfg);
export const toolDef = (id: string): ToolDef | undefined => TOOL_DEFS.find((d) => d.id === id);
export const keyLabel = (k: string): string =>
  k ? k.replace(/Key([A-Z])/g, '$1').replace(/Digit(\d)/g, '$1').replace(/\+/g, ' + ') : '';
export const keyShort = (k: string): string =>
  k ? k.replace(/Key([A-Z])/g, '$1').replace(/Digit(\d)/g, '$1').replace('Ctrl+', '⌃').replace('Alt+', '⌥').replace('Shift+', '⇧') : '';
export const toolKey = (cfg: ToolCfg): string => {
  const def = toolDef(cfg.id);
  if (cfg.key !== null && cfg.key !== undefined) return cfg.key;
  return (def && defaultCodeForTool(def)) || '';
};

export function runTool(def: ToolDef | undefined): void {
  if (!def) return;
  if (!isToolAllowed(def.id)) {
    toast('هذه الأداة غير مصرح بها لك حالياً', 'err');
    return;
  }
  if (def.custom) {
    def.custom();
  } else if (api) {
    focusCanvas();
    api.setActiveTool({ type: def.id });
    markActiveTool(def.id);
  }
}

export function comboFromEvent(e: KeyboardEvent): string {
  const p: string[] = [];
  if (e.ctrlKey || e.metaKey) p.push('Ctrl');
  if (e.altKey) p.push('Alt');
  if (e.shiftKey) p.push('Shift');
  p.push(e.code);
  return p.join('+');
}

let allowedToolsFilter: Set<string> | null = null;
let readOnlyMode = false;

export function setAllowedToolsFilter(tools?: string[] | null): void {
  allowedToolsFilter = Array.isArray(tools) ? new Set(tools) : null;
  hooks.rebuild('toolbar');
}

export function setToolsReadOnly(readOnly: boolean): void {
  readOnlyMode = !!readOnly;
  hooks.rebuild('toolbar');
}

export function isToolRestricted(): boolean {
  return readOnlyMode || allowedToolsFilter !== null;
}

export function isToolAllowed(id: string): boolean {
  const normalized = id === 'embeddable' ? 'embed' : id;
  if (normalized === 'custom') return true;
  if (readOnlyMode && !['hand', 'laser'].includes(normalized)) return false;
  if (allowedToolsFilter && !allowedToolsFilter.has(normalized)) return false;
  return true;
}

export function getFirstAllowedToolId(): string {
  for (const cfg of toolCfg) {
    const def = toolDef(cfg.id);
    if (!def || def.custom) continue;
    if (!cfg.hidden && isToolAllowed(def.id)) return def.id;
  }
  for (const fallback of ['hand', 'selection', 'laser', 'freedraw']) {
    if (isToolAllowed(fallback)) return fallback;
  }
  return 'hand';
}

function defaultCodeForTool(def: ToolDef): string | null {
  if (def.defaultCombo) return def.defaultCombo;
  if (!def.key) return null;
  if (/^\d$/.test(def.key)) return 'Digit' + def.key;
  if (/^[A-Za-z]$/.test(def.key)) return 'Key' + def.key.toUpperCase();
  return null;
}

const EXCALIDRAW_DIGIT_TOOL_MAP: Record<string, string> = {
  Digit1: 'selection',
  Digit2: 'rectangle',
  Digit3: 'diamond',
  Digit4: 'ellipse',
  Digit5: 'arrow',
  Digit6: 'line',
  Digit7: 'freedraw',
  Digit8: 'text',
  Digit9: 'image',
  Digit0: 'eraser'
};

export function initToolShortcuts(signal?: AbortSignal): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        const pop = $('#nb-pop');
        if (pop) pop.remove();
        const emojiPop = $('#nb-emoji-pop');
        if (emojiPop) {
          emojiPop.remove();
          document.querySelector<HTMLElement>('[data-tool="emoji"]')?.classList.remove('active');
          e.stopPropagation();
          return;
        }
        if (modalOpen()) {
          import('../core/dom').then((m) => m.nbCloseModal());
          e.stopPropagation();
          return;
        }
        if (hooks.libOpen()) {
          hooks.closeLibraryWin();
          e.stopPropagation();
        }
        return;
      }
      if (e.repeat || isTyping(e.target) || modalOpen() || $('#nb-cmd-wrap.show')) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && lastAppState?.editingElement) return;
      if (!e.code) return;

      const combo = comboFromEvent(e);

      // 1. Check custom or default active combos (uses physical e.code so Arabic & English layouts both work)
      for (const cfg of toolCfg) {
        const def = toolDef(cfg.id);
        if (!def) continue;
        const activeCombo = cfg.key !== null && cfg.key !== undefined ? cfg.key : defaultCodeForTool(def);
        if (activeCombo && activeCombo === combo) {
          e.preventDefault();
          e.stopPropagation();
          if (isToolAllowed(def.id)) runTool(def);
          else toast('هذه الأداة غير مصرح بها لك حالياً', 'err');
          return;
        }
      }

      // 2. Intercept default single-key shortcuts if explicitly disabled (cfg.key === '') or disallowed by room policy
      for (const cfg of toolCfg) {
        const def = toolDef(cfg.id);
        if (!def) continue;
        const defCode = defaultCodeForTool(def);
        if (defCode && defCode === combo) {
          const disabled = cfg.key === '';
          if (disabled || !isToolAllowed(def.id)) {
            e.preventDefault();
            e.stopPropagation();
            if (!disabled) toast('هذه الأداة غير مصرح بها لك حالياً', 'err');
            return;
          }
        }
      }

      // 3. Intercept Excalidraw built-in digit shortcuts (1..0) when student tool restrictions are active
      if (isToolRestricted() && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const mappedDigitTool = EXCALIDRAW_DIGIT_TOOL_MAP[e.code];
        if (mappedDigitTool && !isToolAllowed(mappedDigitTool)) {
          e.preventDefault();
          e.stopPropagation();
          toast('هذه الأداة غير مصرح بها لك حالياً', 'err');
          return;
        }
      }
    },
    { capture: true, signal }
  );
}

const SHORT_LABELS: Record<string,string> = {
  selection:'تحديد', hand:'تحريك', freedraw:'قلم', rectangle:'مستطيل', diamond:'معيّن',
  ellipse:'دائرة', arrow:'سهم', line:'خط', text:'نص', image:'صورة', frame:'إطار',
  eraser:'ممحاة', laser:'ليزر', embed:'تضمين', upload:'استيراد', ai:'سيجما (Σ)'
};
const ADD_TOOL_IDS = ['image','embed','upload'];
const SHAPE_TOOL_IDS = ['rectangle','diamond','ellipse','arrow','line'];
let lastShapeId = 'rectangle';

function openAddMenu(anchor: HTMLElement): void {
  document.getElementById('nb-add-menu')?.remove();
  const menu = el('div', { id: 'nb-add-menu', class: 'nb-add-menu', dir: 'rtl', role: 'menu' });
  ADD_TOOL_IDS.forEach((id) => {
    const def = toolDef(id);
    if (!def || !isToolAllowed(id)) return;
    const item = el('button', { type:'button', class:'nb-add-item', role:'menuitem' },
      ic(def.icon, 17) + `<span>${esc(SHORT_LABELS[id] || def.name)}</span><small>${esc(def.name)}</small>`);
    item.onclick = () => { menu.remove(); runTool(def); };
    menu.appendChild(item);
  });
  if (!menu.children.length) { toast('أدوات الإضافة غير مصرح بها حالياً', 'err'); return; }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.min(innerWidth - 230, r.right + 8) + 'px';
  menu.style.top = Math.max(8, Math.min(innerHeight - 190, r.top)) + 'px';
  const close = (e: PointerEvent) => {
    if (!menu.contains(e.target as Node) && e.target !== anchor) { menu.remove(); document.removeEventListener('pointerdown', close); }
  };
  setTimeout(() => document.addEventListener('pointerdown', close), 0);
}

function openShapesMenu(anchor: HTMLElement): void {
  document.getElementById('nb-shapes-menu')?.remove();
  const menu = el('div', { id: 'nb-shapes-menu', class: 'nb-add-menu nb-shapes-menu', dir: 'rtl', role: 'menu' });
  SHAPE_TOOL_IDS.forEach((id) => {
    const def = toolDef(id);
    if (!def || !isToolAllowed(id)) return;
    const cfg = toolCfg.find((c) => c.id === id);
    const k = cfg ? toolKey(cfg) : '';
    const item = el('button', { type:'button', class:'nb-add-item' + (lastShapeId===id?' on':''), role:'menuitem' },
      ic(def.icon, 17) + `<span>${esc(SHORT_LABELS[id] || def.name)}</span>` + (k?`<small>${esc(keyLabel(k))}</small>`:''));
    item.onclick = () => { lastShapeId = id; menu.remove(); runTool(def); hooks.rebuild('toolbar'); };
    menu.appendChild(item);
  });
  if (!menu.children.length) { toast('أدوات الأشكال غير مصرح بها حالياً', 'err'); return; }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.min(innerWidth - 230, r.right + 8) + 'px';
  menu.style.top = Math.max(8, Math.min(innerHeight - 260, r.top)) + 'px';
  const close = (e: PointerEvent) => {
    if (!menu.contains(e.target as Node) && e.target !== anchor) { menu.remove(); document.removeEventListener('pointerdown', close); }
  };
  setTimeout(() => document.addEventListener('pointerdown', close), 0);
}

export function buildToolbar(body: HTMLElement): void {
  body.innerHTML = '';
  let addInserted = false;
  let shapesInserted = false;
  toolCfg.forEach((cfg) => {
    // Emoji moved to the library; image/embed/upload merged into one Add button.
    if (cfg.id === 'emoji') return;
    if (ADD_TOOL_IDS.includes(cfg.id)) {
      if (addInserted) return;
      addInserted = true;
      if (!ADD_TOOL_IDS.some((id) => isToolAllowed(id))) return;
      const b = el('button',
        { class: 'nb-tool custom', 'data-tool': 'add', 'data-tip': 'إضافة: صورة / تضمين ويب / استيراد', 'aria-label': 'إضافة' },
        ic('plus', 20) + '<span class="nb-tool-label">إضافة</span>');
      b.onclick = () => openAddMenu(b);
      body.appendChild(b);
      return;
    }
    if (SHAPE_TOOL_IDS.includes(cfg.id)) {
      if (shapesInserted) return;
      shapesInserted = true;
      const allowedShapes = SHAPE_TOOL_IDS.filter((id) => isToolAllowed(id) && !toolCfg.find((c)=>c.id===id)?.hidden);
      if (!allowedShapes.length) return;
      if (!allowedShapes.includes(lastShapeId)) lastShapeId = allowedShapes[0];
      const lastDef = toolDef(lastShapeId)!;
      const b = el('button',
        { class: 'nb-tool nb-shapes-btn', 'data-tool': 'shapes', 'data-tip': 'أشكال: مستطيل / معيّن / دائرة / سهم / خط', 'aria-label': 'أشكال', 'aria-haspopup': 'menu' },
        ic(lastDef.icon, 20) + '<span class="nb-tool-label">أشكال</span><span class="nb-tool-caret">▸</span>');
      b.onclick = () => openShapesMenu(b);
      body.appendChild(b);
      return;
    }
    if (cfg.hidden || !isToolAllowed(cfg.id)) return;
    const def = toolDef(cfg.id);
    if (!def) return;
    const k = toolKey(cfg);
    const b = el(
      'button',
      { class: 'nb-tool' + (def.custom ? ' custom' : ''), 'data-tool': def.id, 'data-tip': def.name + '|' + keyLabel(k), 'aria-label': def.name },
      ic(def.icon, def.id==='ai'?24:20) + `<span class="nb-tool-label">${esc(SHORT_LABELS[def.id] || def.name)}</span>` +
        (uiPrefs.keyHints && k ? `<kbd>${esc(keyShort(k))}</kbd>` : '')
    );
    b.onclick = () => runTool(def);
    body.appendChild(b);
  });
  markActiveTool();
}

export function markActiveTool(overrideType?: string): void {
  const t = overrideType || lastAppState?.activeTool?.type;
  if (!t) return;
  document.querySelectorAll<HTMLElement>('.nb-tool').forEach((b) =>
    b.classList.toggle('active', b.dataset.tool === t || (b.dataset.tool === 'add' && (t === 'image' || t === 'embeddable')) || (b.dataset.tool === 'shapes' && SHAPE_TOOL_IDS.includes(t)))
  );
}
