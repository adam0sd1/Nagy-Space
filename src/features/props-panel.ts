import { $, actGrid, el, esc, rnd, segEl, sub, toast, uid } from '../core/dom';
import { SLOTS, textPatch } from '../core/fonts';
import { ic } from '../core/icons';
import { bump, elBox, unionBox } from '../core/scene';
import {
  api,
  canStudentEditElement,
  classroomRuntime,
  hooks,
  isStudentRole,
  lastAppState,
  pickerOpen,
  propsBusy,
  propsPending,
  setPickerOpen,
  setPropsBusy,
  setPropsPending,
  setStyleClip,
  styleClip
} from '../core/state';
import { htmlReg, mdReg, saveRegs, saveUi, uiPrefs } from '../core/storage';
import type { BrushTipId, NbElement } from '../types/board';
import { ANIM_TYPES, animOf, buildAnimSection, effectiveStroke } from './border-dynamics';
import { BRUSH_TIPS, applyBrushTipToElements, brushOf, isValidBrushTip, renderBrushPreviewSvg } from './brush-tips';
import { isHiddenForStudents, layerIcon, layerName, scheduleLayers } from './layers-panel';
import { isToolAllowed, toolDef } from './tools';
import { buildArrowExtra, buildEmbed, buildEraser, buildFrame, buildGeometry, buildHand, buildImage, buildLaserExtra, buildPenExtra, buildTextExtra, resetStyle } from './props-extra';
import { copySelection, cutSelection, pasteClipboard } from './clipboard';

const LASER_SWATCHES = ['#ff3b3b', '#ff6b6b', '#facc15', '#38d9a9', '#3bc9db', '#2E7CF6', '#cc5de8', '#ffffff'];

const SWATCHES = [
  '#ffffff', '#F4F7FF', '#adb5bd', '#7286B3', '#1e1e1e', '#ff6b6b', '#f06595', '#cc5de8',
  '#845ef7', '#5c7cfa', '#2E7CF6', '#3bc9db', '#38d9a9', '#34D399', '#a9e34b', '#FBBF24',
  '#ffae5c', '#ff8f8f', '#d9480f', '#c92a2a', '#862e9c', '#1864ab', '#0b7285', '#2b8a3e',
  '#e67700', '#f783ac', '#b197fc', '#74c0fc', '#63e6be', '#ffe066', '#f8f0e3', 'transparent'
];

const swatchStyle = (c: string): string => (c === 'transparent' ? '' : `background:${c}`);

function fillRecent(box: HTMLElement): void {
  box.innerHTML = '';
  if (!uiPrefs.recent.length) {
    box.innerHTML = '<em>لا توجد ألوان حديثة بعد</em>';
    return;
  }
  uiPrefs.recent.forEach((c) => {
    const s = el('div', { class: 'nb-swatch', style: swatchStyle(c), 'data-tip': c });
    s.onclick = () => applyColor(c);
    box.appendChild(s);
  });
}

function pushRecent(c: string): void {
  if (c === 'transparent') return;
  uiPrefs.recent = [c, ...uiPrefs.recent.filter((x) => x !== c)].slice(0, 12);
  saveUi();
  const r = $('#nb-recent');
  if (r) fillRecent(r);
}

function applyColor(color: string, mode?: 'stroke' | 'background', commit = true): void {
  if (!api) return;
  const m = mode || uiPrefs.colorMode;
  if (m === 'stroke') setStyle('strokeColor', color, 'currentItemStrokeColor', 'stroke', { withText: true, commit });
  else setStyle('backgroundColor', color, 'currentItemBackgroundColor', 'bg', { commit });
  if (commit) pushRecent(color);
}

const RECTISH = ['rectangle', 'embeddable', 'image', 'frame'];
export const CAP: Record<string, Record<string, number>> = {
  rectangle: { stroke: 1, bg: 1, fill: 1, width: 1, style: 1, rough: 1, edges: 1 },
  diamond: { stroke: 1, bg: 1, fill: 1, width: 1, style: 1, rough: 1, edges: 1 },
  ellipse: { stroke: 1, bg: 1, fill: 1, width: 1, style: 1, rough: 1 },
  arrow: { stroke: 1, width: 1, style: 1, rough: 1, edges: 1, heads: 1 },
  line: { stroke: 1, width: 1, style: 1, rough: 1, edges: 1 },
  freedraw: { stroke: 1, bg: 1, width: 1, brushTip: 1 },
  text: { stroke: 1, text: 1 },
  embeddable: { embed: 1 },
  laser: { laserColor: 1 },
  image: { image: 1 },
  frame: { frame: 1 },
  magicframe: { frame: 1 },
  hand: { hand: 1 },
  eraser: { eraser: 1 },
  selection: {}
};
const ALL_CAPS: Record<string, number> = { stroke: 1, bg: 1, fill: 1, width: 1, style: 1, rough: 1, edges: 1, heads: 1, text: 1 };
const NATIVE_IDS: Record<string, Record<string | number, string>> = {
  fontSize: { 16: 'fontSize-small', 20: 'fontSize-medium', 28: 'fontSize-large', 36: 'fontSize-veryLarge' },
  fontFamily: { 1: 'font-family-virgil', 2: 'font-family-normal', 3: 'font-family-code' },
  textAlign: { left: 'align-left', center: 'align-horizontal-center', right: 'align-right' },
  verticalAlign: { top: 'align-top', middle: 'align-middle', bottom: 'align-bottom' }
};

export interface PropsContext {
  s: any;
  scene: NbElement[];
  sel: Record<string, boolean>;
  targets: NbElement[];
  texts: NbElement[];
  caps: Record<string, number>;
  mode: 'sel' | 'tool' | 'defaults';
  tool: string;
}

export function propsCtx(): PropsContext {
  const s = api ? api.getAppState() : lastAppState;
  const scene = api ? api.getSceneElements() : [];
  const sel = (s && s.selectedElementIds) || {};
  const byId = new Map(scene.map((e) => [e.id, e]));
  const targets = scene.filter((e) => sel[e.id]);
  const texts: NbElement[] = [];
  const seen = new Set<string>();
  targets.forEach((e) => {
    if (e.type === 'text' && !seen.has(e.id)) {
      texts.push(e);
      seen.add(e.id);
    }
    (e.boundElements || []).forEach((b) => {
      const t = byId.get(b.id);
      if (b.type === 'text' && t && !seen.has(t.id)) {
        texts.push(t);
        seen.add(t.id);
      }
    });
  });
  const caps: Record<string, number> = {};
  let mode: 'sel' | 'tool' | 'defaults';
  const tool = s ? s.activeTool.type : 'selection';
  if (targets.length) {
    mode = 'sel';
    targets.forEach((e) => Object.assign(caps, CAP[e.type] || {}));
    if (texts.length) {
      caps.text = 1;
      caps.stroke = 1;
    }
  } else if (CAP[tool]) {
    mode = 'tool';
    Object.assign(caps, CAP[tool]);
  } else {
    mode = 'defaults';
    Object.assign(caps, ALL_CAPS);
  }
  return { s, scene, sel, targets, texts, caps, mode, tool };
}

function curVal(ctx: PropsContext, prop: string, curKey: string | null, list?: NbElement[] | null): any {
  const L = list || ctx.targets;
  if (ctx.mode === 'sel') {
    const src = L.find((e) => e[prop] !== undefined);
    if (src) {
      const v = JSON.stringify(src[prop]);
      return L.some((e) => e[prop] !== undefined && JSON.stringify(e[prop]) !== v) ? '__mixed' : src[prop];
    }
  }
  return ctx.s && curKey ? ctx.s[curKey] : undefined;
}

function curRound(ctx: PropsContext): string {
  if (ctx.mode === 'sel') {
    const els = ctx.targets.filter((e) => (CAP[e.type] || {}).edges);
    if (els.length) {
      const v = els[0].roundness ? 'round' : 'sharp';
      return els.some((e) => (e.roundness ? 'round' : 'sharp') !== v) ? '__mixed' : v;
    }
  }
  return ctx.s ? ctx.s.currentItemRoundness : 'round';
}

export function setStyle(
  prop: string,
  value: any,
  curKey: string | null,
  capKey: string | null,
  opts: { withText?: boolean; commit?: boolean; curValue?: any } = {}
): void {
  if (!api) return;
  const ctx = propsCtx();
  const appState: Record<string, any> = {};
  if (curKey) appState[curKey] = opts.curValue !== undefined ? opts.curValue : value;
  const commit = opts.commit !== false;
  if (ctx.targets.length) {
    const editableTargets = ctx.targets.filter((e) => canStudentEditElement(e));
    const ids = new Set<string>();
    editableTargets.forEach((e) => {
      if (!capKey || (CAP[e.type] || {})[capKey]) ids.add(e.id);
    });
    if (opts.withText) {
      ctx.texts.forEach((t) => {
        if (canStudentEditElement(t)) ids.add(t.id);
      });
    }
    if (!ids.size) {
      if (Object.keys(appState).length) api.updateScene({ appState });
      return;
    }
    api.updateScene({
      elements: ctx.scene.map((e) => {
        if (!ids.has(e.id)) return e;
        const v = typeof value === 'function' ? value(e) : value;
        const a = animOf(e);
        const hasAnimMask = Boolean(a && a.mask && e.type !== 'image' && e.type !== 'embeddable');
        const hasBrush = brushOf(e) !== 'classic';
        if (prop === 'strokeColor' && (hasAnimMask || hasBrush)) {
          const nextCustom: Record<string, any> = { ...(e.customData || {}) };
          if (hasAnimMask) {
            nextCustom.nbAnim = { ...(nextCustom.nbAnim || {}), origStroke: v };
          }
          if (hasBrush) {
            nextCustom.nbBrush = { ...(nextCustom.nbBrush || {}), tip: brushOf(e), origStroke: v };
          }
          return bump({
            ...e,
            strokeColor: 'transparent',
            customData: nextCustom
          });
        }
        return bump({ ...e, [prop]: v });
      }),
      appState,
      commitToHistory: commit
    });
  } else {
    api.updateScene({ appState });
  }
  schedulePropsRebuild();
}

function nativeRadio(testid: string): HTMLInputElement | null {
  const n = document.querySelector(`.excalidraw [data-testid="${testid}"]`);
  return n && n.tagName === 'INPUT' ? (n as HTMLInputElement) : null;
}

function manualText(prop: string, value: any): void {
  if (!api) return;
  const ctx = propsCtx();
  const ids = new Set(ctx.texts.filter((t) => canStudentEditElement(t)).map((t) => t.id));
  if (!ids.size) return;
  api.updateScene({
    elements: ctx.scene.map((e) => (ids.has(e.id) ? bump(textPatch(e, { [prop]: value }, ctx.scene)) : e)),
    commitToHistory: true
  });
  schedulePropsRebuild();
}

function setTextProp(prop: string, value: any, curKey: string | null): void {
  if (!api) return;
  if (curKey) api.updateScene({ appState: { [curKey]: value } });
  const ctx = propsCtx();
  if (!ctx.texts.length) {
    schedulePropsRebuild();
    return;
  }
  const tid = NATIVE_IDS[prop] && NATIVE_IDS[prop][value];
  const n = tid && nativeRadio(tid);
  if (n) {
    n.click();
    setTimeout(() => {
      if (!propsCtx().texts.every((t) => t[prop] === value)) manualText(prop, value);
      else schedulePropsRebuild();
    }, 40);
  } else {
    manualText(prop, value);
  }
}

function selUnits(ctx: PropsContext) {
  const byId = new Map(ctx.scene.map((e) => [e.id, e]));
  const map = new Map<string, NbElement[]>();
  ctx.targets.forEach((e) => {
    if (e.type === 'text' && e.containerId && ctx.sel[e.containerId]) return;
    const key = e.groupIds && e.groupIds.length ? 'g:' + e.groupIds[e.groupIds.length - 1] : e.id;
    if (!map.has(key)) map.set(key, []);
    const arr = map.get(key)!;
    arr.push(e);
    (e.boundElements || []).forEach((b) => {
      const t = byId.get(b.id);
      if (b.type === 'text' && t) arr.push(t);
    });
  });
  return [...map.values()].map((els) => ({ els, box: unionBox(els.filter((x) => !x.containerId).map(elBox)) }));
}

const unitIds = (ctx: PropsContext): Set<string> => {
  const s = new Set<string>();
  selUnits(ctx).forEach((u) => u.els.forEach((e) => s.add(e.id)));
  return s;
};

function moveUnits(moves: Map<string, { dx: number; dy: number }>): void {
  if (!api) return;
  api.updateScene({
    elements: api.getSceneElements().map((e) => {
      const m = moves.get(e.id);
      return m && (m.dx || m.dy) ? bump({ ...e, x: e.x + m.dx, y: e.y + m.dy }) : e;
    }),
    commitToHistory: true
  });
}

function alignSel(kind: string): void {
  const ctx = propsCtx();
  if (ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const U = selUnits(ctx);
  if (U.length < 2) return;
  const all = unionBox(U.map((u) => u.box));
  const moves = new Map<string, { dx: number; dy: number }>();
  U.forEach((u) => {
    const b = u.box;
    let dx = 0;
    let dy = 0;
    if (kind === 'left') dx = all.x1 - b.x1;
    if (kind === 'right') dx = all.x2 - b.x2;
    if (kind === 'hcenter') dx = (all.x1 + all.x2) / 2 - (b.x1 + b.x2) / 2;
    if (kind === 'top') dy = all.y1 - b.y1;
    if (kind === 'bottom') dy = all.y2 - b.y2;
    if (kind === 'vcenter') dy = (all.y1 + all.y2) / 2 - (b.y1 + b.y2) / 2;
    u.els.forEach((e) => moves.set(e.id, { dx, dy }));
  });
  moveUnits(moves);
}

function distributeSel(axis: 'x' | 'y'): void {
  const ctx = propsCtx();
  if (ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const U = selUnits(ctx);
  if (U.length < 3) return;
  const a1 = axis === 'x' ? 'x1' : 'y1';
  const a2 = axis === 'x' ? 'x2' : 'y2';
  U.sort((p, q) => p.box[a1] + p.box[a2] - (q.box[a1] + q.box[a2]));
  const start = Math.min(...U.map((u) => u.box[a1]));
  const end = Math.max(...U.map((u) => u.box[a2]));
  const total = U.reduce((s, u) => s + (u.box[a2] - u.box[a1]), 0);
  const gap = (end - start - total) / (U.length - 1);
  let pos = start;
  const moves = new Map<string, { dx: number; dy: number }>();
  U.forEach((u) => {
    const d = pos - u.box[a1];
    u.els.forEach((e) => moves.set(e.id, axis === 'x' ? { dx: d, dy: 0 } : { dx: 0, dy: d }));
    pos += u.box[a2] - u.box[a1] + gap;
  });
  moveUnits(moves);
}

function zOrder(kind: 'front' | 'back' | 'forward' | 'backward'): void {
  if (!api) return;
  const ctx = propsCtx();
  if (!ctx.targets.length || ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const ids = unitIds(ctx);
  const scene = ctx.scene;
  let out: NbElement[];
  if (kind === 'front') out = [...scene.filter((e) => !ids.has(e.id)), ...scene.filter((e) => ids.has(e.id))];
  else if (kind === 'back') out = [...scene.filter((e) => ids.has(e.id)), ...scene.filter((e) => !ids.has(e.id))];
  else {
    out = [...scene];
    if (kind === 'forward') {
      for (let i = out.length - 2; i >= 0; i--) {
        if (ids.has(out[i].id) && !ids.has(out[i + 1].id)) [out[i], out[i + 1]] = [out[i + 1], out[i]];
      }
    } else {
      for (let i = 1; i < out.length; i++) {
        if (ids.has(out[i].id) && !ids.has(out[i - 1].id)) [out[i], out[i - 1]] = [out[i - 1], out[i]];
      }
    }
  }
  api.updateScene({ elements: out, commitToHistory: true });
  scheduleLayers();
}

function duplicateSel(): void {
  if (!api) return;
  const ctx = propsCtx();
  if (!ctx.targets.length || ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const src = selUnits(ctx).flatMap((u) => u.els);
  const idMap = new Map(src.map((e) => [e.id, uid()]));
  const gMap = new Map<string, string>();
  const clones = src.map((e) => {
    const c: NbElement = JSON.parse(JSON.stringify(e));
    c.id = idMap.get(e.id)!;
    c.x += 20;
    c.y += 20;
    c.seed = rnd();
    c.version = 1;
    c.versionNonce = rnd();
    c.updated = Date.now();
    c.groupIds = (e.groupIds || []).map((g) => {
      if (!gMap.has(g)) gMap.set(g, uid());
      return gMap.get(g)!;
    });
    if (c.containerId) c.containerId = idMap.get(c.containerId) || null;
    if (c.boundElements) {
      c.boundElements = c.boundElements.filter((b) => idMap.has(b.id)).map((b) => ({ ...b, id: idMap.get(b.id)! }));
      if (!c.boundElements.length) c.boundElements = null;
    }
    if ('startBinding' in c) {
      c.startBinding = null;
      c.endBinding = null;
    }
    if (c.link && c.link.startsWith('nboard://md/')) {
      const nid = uid();
      mdReg[nid] = mdReg[c.link.slice(12)] || '';
      c.link = 'nboard://md/' + nid;
      saveRegs();
    }
    if (c.link && c.link.startsWith('nboard://html/')) {
      const nid = uid();
      htmlReg[nid] = htmlReg[c.link.slice(14)] || '';
      c.link = 'nboard://html/' + nid;
      saveRegs();
    }
    return c;
  });
  api.updateScene({
    elements: [...ctx.scene, ...clones],
    appState: { selectedElementIds: Object.fromEntries(clones.filter((c) => !c.containerId).map((c) => [c.id, true])) },
    commitToHistory: true
  });
  toast('تم تكرار ' + src.filter((e) => !e.containerId).length + ' عنصر', 'ok');
}

function deleteSel(): void {
  if (!api) return;
  const ctx = propsCtx();
  if (!ctx.targets.length || ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const ids = unitIds(ctx);
  api.updateScene({
    elements: ctx.scene.map((e) => (ids.has(e.id) ? bump({ ...e, isDeleted: true }) : e)),
    appState: { selectedElementIds: {} },
    commitToHistory: true
  });
}

function groupSel(): void {
  if (!api) return;
  const ctx = propsCtx();
  if (ctx.targets.some((e) => !canStudentEditElement(e))) return;
  if (selUnits(ctx).length < 2) return;
  const gid = uid();
  const ids = unitIds(ctx);
  api.updateScene({
    elements: ctx.scene.map((e) => (ids.has(e.id) ? bump({ ...e, groupIds: [...(e.groupIds || []), gid] }) : e)),
    appState: { selectedGroupIds: { [gid]: true } },
    commitToHistory: true
  });
  toast('تم تجميع العناصر', 'ok');
}

function ungroupSel(): void {
  if (!api) return;
  const ctx = propsCtx();
  if (ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const ids = unitIds(ctx);
  api.updateScene({
    elements: ctx.scene.map((e) =>
      ids.has(e.id) && e.groupIds && e.groupIds.length ? bump({ ...e, groupIds: e.groupIds.slice(0, -1) }) : e
    ),
    appState: { selectedGroupIds: {} },
    commitToHistory: true
  });
  toast('تم فك التجميع', 'ok');
}

function toggleLockSel(): void {
  if (!api) return;
  const ctx = propsCtx();
  if (ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const lock = ctx.targets.some((e) => !e.locked);
  const ids = unitIds(ctx);
  api.updateScene({
    elements: ctx.scene.map((e) => (ids.has(e.id) ? bump({ ...e, locked: lock }) : e)),
    appState: lock ? { selectedElementIds: {} } : {},
    commitToHistory: true
  });
  toast(lock ? 'تم قفل العناصر — افتحها من قائمة الطبقات' : 'تم فتح القفل', 'ok');
  scheduleLayers();
}

function linkSel(): void {
  if (!api) return;
  const ctx = propsCtx();
  if (ctx.targets.some((e) => !canStudentEditElement(e))) return;
  const t = ctx.targets.filter((e) => e.type !== 'embeddable');
  if (!t.length) return toast('لا يمكن تعيين رابط لعناصر التضمين', 'err');
  const ids = new Set(t.map((e) => e.id));
  const wrap = el('div');
  const box = el('div', { class: 'nb-url' }, ic('link', 16));
  const inp = el('input', { placeholder: 'https://…', value: t[0].link || '' });
  box.appendChild(inp);
  wrap.appendChild(box);
  import('../core/dom').then(({ nbCloseModal, nbModal }) => {
    const go = () => {
      let v = inp.value.trim();
      if (v && !/^https?:\/\//i.test(v) && !v.startsWith('#')) v = 'https://' + v;
      api?.updateScene({
        elements: api.getSceneElements().map((e) => (ids.has(e.id) ? bump({ ...e, link: v || null }) : e)),
        commitToHistory: true
      });
      nbCloseModal();
      toast(v ? 'تم تعيين الرابط' : 'تمت إزالة الرابط', 'ok');
    };
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') go();
    };
    nbModal('رابط العنصر', 'link', wrap, [
      { label: 'حفظ', icon: 'check', cls: 'primary', onClick: go },
      {
        label: 'إزالة الرابط',
        icon: 'trash',
        onClick() {
          inp.value = '';
          go();
        }
      },
      { label: 'إلغاء', onClick: nbCloseModal }
    ]);
    setTimeout(() => inp.focus(), 60);
  });
}

const STYLE_PROPS = [
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
  'roundness',
  'startArrowhead',
  'endArrowhead'
];

function copyStyle(): void {
  const ctx = propsCtx();
  const e = ctx.targets.find((x) => x.type !== 'text') || ctx.targets[0];
  if (!e) return;
  const clip: Record<string, any> = {};
  STYLE_PROPS.forEach((k) => {
    if (k in e) clip[k] = k === 'strokeColor' ? effectiveStroke(e) : e[k];
  });
  clip.__anim = e.customData && e.customData.nbAnim ? { ...e.customData.nbAnim } : null;
  clip.__brush = e.customData && e.customData.nbBrush ? { ...e.customData.nbBrush } : null;
  const t = ctx.texts[0];
  if (t) {
    clip.__text = { fontSize: t.fontSize, fontFamily: t.fontFamily, textAlign: t.textAlign, lineHeight: t.lineHeight, strokeColor: t.strokeColor };
  }
  setStyleClip(clip);
  toast('تم نسخ التنسيق', 'ok');
  schedulePropsRebuild();
}

function pasteStyle(): void {
  const clip = styleClip;
  if (!clip || !api) return;
  const ctx = propsCtx();
  const scene = ctx.scene;
  const tIds = new Set(ctx.texts.filter((t) => canStudentEditElement(t)).map((t) => t.id));
  const sIds = new Set(ctx.targets.filter((e) => e.type !== 'text' && canStudentEditElement(e)).map((e) => e.id));
  if (!tIds.size && !sIds.size) return;
  api.updateScene({
    elements: scene.map((e) => {
      if (sIds.has(e.id)) {
        const p: Record<string, any> = {};
        STYLE_PROPS.forEach((k) => {
          if (k in clip && k in e) p[k] = k === 'roundness' && clip[k] ? { type: RECTISH.includes(e.type) ? 3 : 2 } : clip[k];
        });
        const nextCustom: Record<string, any> = { ...(e.customData || {}) };
        let keepTransparent = false;
        if (clip.__anim && ANIM_TYPES.has(e.type)) {
          const nb = { ...clip.__anim };
          if (nb.on && nb.mask && e.type !== 'image' && e.type !== 'embeddable') {
            nb.origStroke = clip.strokeColor || nb.origStroke || '#2E7CF6';
            keepTransparent = true;
          }
          nextCustom.nbAnim = nb;
        }
        if (e.type === 'freedraw' && clip.__brush && isValidBrushTip(clip.__brush.tip) && clip.__brush.tip !== 'classic') {
          nextCustom.nbBrush = {
            tip: clip.__brush.tip,
            origStroke: clip.strokeColor || clip.__brush.origStroke || effectiveStroke(e) || '#F4F7FF'
          };
          keepTransparent = true;
        } else if (e.type === 'freedraw' && nextCustom.nbBrush) {
          delete nextCustom.nbBrush;
        }
        if (keepTransparent) p.strokeColor = 'transparent';
        p.customData = Object.keys(nextCustom).length ? nextCustom : undefined;
        return bump({ ...e, ...p });
      }
      if (tIds.has(e.id)) {
        const ch: Record<string, any> = {
          strokeColor: (clip.__text && clip.__text.strokeColor) || clip.strokeColor || e.strokeColor
        };
        if ('opacity' in clip) ch.opacity = clip.opacity;
        if (clip.__text) {
          const { strokeColor: _s, ...tx } = clip.__text;
          Object.assign(ch, tx);
        }
        return bump(textPatch(e, ch, scene));
      }
      return e;
    }),
    commitToHistory: true
  });
  toast('تم لصق التنسيق', 'ok');
}

export function schedulePropsRebuild(): void {
  const ae = document.activeElement as Element | null;
  const typing =
    ae &&
    ae.closest &&
    ae.closest('#panel-props') &&
    ae.matches('input:not([type=range]):not([type=color]),textarea');
  if (propsBusy || pickerOpen || typing) {
    setPropsPending(true);
    return;
  }
  setPropsPending(false);
  requestAnimationFrame(() => hooks.rebuild('props'));
}

export function flushProps(): void {
  if (propsPending) {
    setPropsPending(false);
    schedulePropsRebuild();
  }
}

export function initPropsListeners(signal?: AbortSignal): void {
  window.addEventListener(
    'pointerup',
    () => {
      if (propsBusy) {
        setPropsBusy(false);
        flushProps();
      }
    },
    { capture: true, signal }
  );
  window.addEventListener(
    'pointerdown',
    (e) => {
      const t = e.target as Element | null;
      if (pickerOpen && !t?.closest?.('.nb-picker')) {
        setPickerOpen(false);
        setPropsPending(true);
        setTimeout(flushProps, 0);
      }
    },
    { capture: true, signal }
  );
  const pp = $('#panel-props');
  if (pp) {
    // Scroll solution 1: ignore activations while scrolling the properties panel.
    let scrollGuardUntil = 0;
    let touchScrolling = false;
    let touchStartY = 0;
    const guarding = () => performance.now() < scrollGuardUntil || touchScrolling;
    pp.addEventListener('wheel', (e) => {
      scrollGuardUntil = performance.now() + 350;
      const t = e.target as Element | null;
      // Wheel over a control (range/select/number) must scroll the panel, not change the control.
      if (t?.closest?.('input[type=range],select,input[type=number]')) {
        e.preventDefault();
        const body = pp.querySelector<HTMLElement>('.nb-panel-body') || pp;
        body.scrollTop += e.deltaY;
      }
    }, { capture: true, passive: false, signal });
    pp.addEventListener('touchstart', (e) => { touchStartY = e.touches[0]?.clientY || 0; touchScrolling = false; }, { capture: true, passive: true, signal });
    pp.addEventListener('touchmove', (e) => {
      if (Math.abs((e.touches[0]?.clientY || 0) - touchStartY) > 8) { touchScrolling = true; scrollGuardUntil = performance.now() + 350; }
    }, { capture: true, passive: true, signal });
    pp.addEventListener('touchend', () => { if (touchScrolling) scrollGuardUntil = performance.now() + 350; touchScrolling = false; }, { capture: true, passive: true, signal });
    const blockActivation = (e: Event) => {
      if (!guarding()) return;
      const t = e.target as Element | null;
      if (t?.closest?.('button,.nb-swatch,input,select,textarea,label')) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };
    pp.addEventListener('click', blockActivation, { capture: true, signal });
    pp.addEventListener('change', blockActivation, { capture: true, signal });
    pp.addEventListener(
      'pointerdown',
      (e) => {
        if ((e.target as Element | null)?.closest?.('.nb-panel-body')) setPropsBusy(true);
      },
      { capture: true, signal }
    );
    pp.addEventListener('focusout', () => setTimeout(flushProps, 0), { signal });
  }
}

const STYLE_KEYS = [
  'strokeColor', 'backgroundColor', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'opacity',
  'startArrowhead', 'endArrowhead', 'fontSize', 'fontFamily', 'textAlign', 'verticalAlign', 'locked', 'link'
];
const CUR_KEYS = [
  'currentItemStrokeColor', 'currentItemBackgroundColor', 'currentItemFillStyle', 'currentItemStrokeWidth',
  'currentItemStrokeStyle', 'currentItemRoughness', 'currentItemOpacity', 'currentItemFontFamily',
  'currentItemFontSize', 'currentItemTextAlign', 'currentItemStartArrowhead', 'currentItemEndArrowhead', 'currentItemRoundness'
];

export function propsSignature(s: any, elements: NbElement[]): string {
  const sel = s.selectedElementIds || {};
  const parts: any[] = [
    s.activeTool.type,
    Object.keys(sel).join(','),
    uiPrefs.laserColor,
    uiPrefs.brushTip,
    (uiPrefs as any).eraserMode, (uiPrefs as any).eraserSize, (uiPrefs as any).laserSize, (uiPrefs as any).laserFadeMs, (uiPrefs as any).laserMode,
    (uiPrefs as any).penSmoothing, (uiPrefs as any).penPressure, (uiPrefs as any).nibAngle,
    isStudentRole() ? 1 : 0,
    s.viewModeEnabled ? 1 : 0
  ];
  for (const e of elements) {
    if (e.isDeleted || !(sel[e.id] || (e.containerId && sel[e.containerId]))) continue;
    parts.push(
      STYLE_KEYS.map((k) => e[k]).join(':') +
        ':' +
        (e.roundness ? 1 : 0) +
        ':' +
        (e.groupIds || []).length +
        ':' +
        JSON.stringify((e.customData && e.customData.nbAnim) || 0) +
        ':' +
        JSON.stringify((e.customData && e.customData.nbBrush) || 0) + ':' + JSON.stringify((e.customData && (e.customData.nbText || e.customData.nbHeadSize || e.customData.nbImgBorder)) || 0) + ':' + (e.name || '') + ':' + (e.link || '') + ':' + e.x + ',' + e.y + ',' + e.width + ',' + e.height
    );
  }
  CUR_KEYS.forEach((k) => parts.push(s[k]));
  return parts.join('|');
}

function section(body: HTMLElement, id: string, title: string, icon: string, fill: (b: HTMLElement) => void): HTMLElement {
  const s = el('div', { class: 'nb-sec' + (uiPrefs.closedSecs[id] ? ' closed' : '') });
  const hd = el(
    'button',
    { class: 'nb-sec-h', 'data-tip': title },
    `<span class="si">${ic(icon, 14)}</span><span class="t">${title}</span><span class="chev">${ic('chevronDown', 13)}</span>`
  );
  hd.onclick = () => {
    uiPrefs.closedSecs[id] = s.classList.toggle('closed');
    saveUi();
  };
  const b = el('div', { class: 'nb-sec-b' });
  s.append(hd, b);
  body.appendChild(s);
  fill(b);
  return s;
}

function buildColorSection(b: HTMLElement, ctx: PropsContext): void {
  const C = ctx.caps;
  let mode: 'stroke' | 'background' = uiPrefs.colorMode;
  if (!C.bg) mode = 'stroke';
  if (!C.stroke) mode = 'background';
  let sc = curVal(ctx, 'strokeColor', 'currentItemStrokeColor');
  if (ctx.mode === 'sel' && ctx.targets.length) {
    const vs = ctx.targets.filter((e) => e.strokeColor !== undefined).map(effectiveStroke);
    if (vs.length) sc = vs.every((v) => v === vs[0]) ? vs[0] : '__mixed';
  }
  const bc = curVal(ctx, 'backgroundColor', 'currentItemBackgroundColor');
  const cur = el('div', { class: 'nb-cur' });
  const chip = (m: 'stroke' | 'background', lbl: string, icn: string, val: any) => {
    const tr = !val || val === 'transparent' || val === '__mixed';
    const tipVal = val === '__mixed' ? 'قيم مختلفة' : val === 'transparent' ? 'شفاف' : val || '';
    const btn = el(
      'button',
      { class: mode === m ? 'on' : '', 'data-tip': tipVal ? `${lbl} — ${tipVal}` : lbl },
      `<span class="sw${tr ? ' nb-checker' : ''}" style="${tr ? '' : 'background:' + val}"></span>${ic(icn, 14)}<span>${lbl}</span>`
    );
    btn.onclick = () => {
      uiPrefs.colorMode = m;
      saveUi();
      schedulePropsRebuild();
    };
    return btn;
  };
  const onlyText = ctx.mode === 'sel' ? ctx.targets.every((e) => e.type === 'text') : ctx.tool === 'text';
  if (C.stroke) cur.appendChild(chip('stroke', onlyText ? 'لون النص' : 'الحد', 'pencil', sc));
  if (C.bg) cur.appendChild(chip('background', 'التعبئة', 'bucket', bc));
  if (cur.children.length === 1) cur.style.gridTemplateColumns = '1fr';
  b.appendChild(cur);

  const grid = el('div', { class: 'nb-swatches' });
  SWATCHES.forEach((c) => {
    const s = el(
      'div',
      { class: 'nb-swatch' + (c === 'transparent' ? ' nb-checker' : ''), style: swatchStyle(c), 'data-tip': c === 'transparent' ? 'شفاف' : c }
    );
    s.onclick = () => applyColor(c, mode);
    grid.appendChild(s);
  });
  b.appendChild(grid);
  b.appendChild(sub('الألوان الأخيرة'));
  const rec = el('div', { class: 'nb-recent', id: 'nb-recent' });
  fillRecent(rec);
  b.appendChild(rec);

  b.appendChild(sub('لون مخصص — HEX / RGBA'));
  const row = el('div', { class: 'nb-custom' });
  const pk = el('div', { class: 'nb-picker' });
  const curC = mode === 'stroke' ? sc : bc;
  const pbtn = el('button', { class: 'nb-ibtn sm', 'data-tip': 'منتقي ألوان المتصفح', style: 'background:var(--raise);height:30px' }, ic('pipette', 16));
  const nat = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(curC || '') ? curC : '#2E7CF6' });
  pk.append(pbtn, nat);
  const hex = el('input', {
    class: 'nb-input',
    placeholder: '#2E7CF6 / rgba(…)',
    spellcheck: 'false',
    value: curC && curC !== '__mixed' && curC !== 'transparent' ? curC : ''
  });
  const ok = el('button', { class: 'nb-ibtn sm', 'data-tip': 'تطبيق', style: 'background:var(--raise);height:30px' }, ic('check', 16));
  pbtn.onclick = () => {
    setPickerOpen(true);
    try {
      nat.showPicker ? nat.showPicker() : nat.click();
    } catch {
      nat.click();
    }
  };
  nat.oninput = () => {
    hex.value = nat.value;
    applyColor(nat.value, mode, false);
  };
  nat.onchange = () => {
    applyColor(nat.value, mode, true);
    setPickerOpen(false);
    setPropsPending(true);
    flushProps();
  };
  const applyHex = () => {
    const v = hex.value.trim();
    if (v && CSS.supports('color', v)) applyColor(v, mode);
    else toast('صيغة لون غير صالحة', 'err');
  };
  ok.onclick = applyHex;
  hex.onkeydown = (e) => {
    if (e.key === 'Enter') {
      applyHex();
      hex.blur();
    }
  };
  row.append(pk, hex, ok);
  b.appendChild(row);
}

function applyLaserColor(c: string): void {
  const color = c.trim();
  if (!color || !CSS.supports('color', color)) return toast('صيغة لون غير صالحة', 'err');
  uiPrefs.laserColor = color;
  document.documentElement.style.setProperty('--nb-laser-color', color);
  saveUi();
  schedulePropsRebuild();
}

function buildLaserSection(b: HTMLElement): void {
  const curColor = uiPrefs.laserColor || '#ff3b3b';
  const cur = el('div', { class: 'nb-cur', style: 'grid-template-columns:1fr' });
  cur.appendChild(
    el(
      'button',
      { class: 'on', type: 'button', 'data-tip': `لون خط الليزر الحالي — ${curColor}` },
      `<span class="sw" style="background:${esc(curColor)}"></span>${ic('laser', 14)}<span>لون خط الليزر الحالي</span>`
    )
  );
  b.appendChild(cur);

  const grid = el('div', { class: 'nb-swatches' });
  LASER_SWATCHES.forEach((c) => {
    const s = el(
      'div',
      { class: 'nb-swatch' + (curColor.toLowerCase() === c.toLowerCase() ? ' on' : ''), style: `background:${c}`, 'data-tip': c }
    );
    s.onclick = () => applyLaserColor(c);
    grid.appendChild(s);
  });
  b.appendChild(grid);

  b.appendChild(sub('لون مخصص'));
  const row = el('div', { class: 'nb-custom' });
  const pk = el('div', { class: 'nb-picker' });
  const pbtn = el('button', { class: 'nb-ibtn sm', type: 'button', 'data-tip': 'منتقي ألوان المتصفح', style: 'background:var(--raise);height:30px' }, ic('pipette', 16));
  const nat = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(curColor) ? curColor : '#ff3b3b' }) as HTMLInputElement;
  pk.append(pbtn, nat);
  const hex = el('input', {
    class: 'nb-input',
    placeholder: '#ff3b3b',
    spellcheck: 'false',
    value: curColor
  }) as HTMLInputElement;
  const ok = el('button', { class: 'nb-ibtn sm', type: 'button', 'data-tip': 'تطبيق', style: 'background:var(--raise);height:30px' }, ic('check', 16));
  pbtn.onclick = () => {
    setPickerOpen(true);
    try {
      nat.showPicker ? nat.showPicker() : nat.click();
    } catch {
      nat.click();
    }
  };
  nat.oninput = () => {
    hex.value = nat.value;
    uiPrefs.laserColor = nat.value;
    document.documentElement.style.setProperty('--nb-laser-color', nat.value);
  };
  nat.onchange = () => {
    applyLaserColor(nat.value);
    setPickerOpen(false);
    setPropsPending(true);
    flushProps();
  };
  const applyHex = () => applyLaserColor(hex.value);
  ok.onclick = applyHex;
  hex.onkeydown = (e) => {
    if (e.key === 'Enter') {
      applyHex();
      hex.blur();
    }
  };
  row.append(pk, hex, ok);
  b.appendChild(row);
}

function buildBrushTipSection(b: HTMLElement, ctx: PropsContext): void {
  let activeTip: BrushTipId | '__mixed' = isValidBrushTip(uiPrefs.brushTip) ? uiPrefs.brushTip : 'classic';
  const freeTargets = ctx.mode === 'sel' ? ctx.targets.filter((e) => e.type === 'freedraw') : [];
  if (freeTargets.length) {
    const first = brushOf(freeTargets[0]);
    activeTip = freeTargets.every((e) => brushOf(e) === first) ? first : '__mixed';
  }
  const grid = el('div', { class: 'nb-brush-grid' });
  BRUSH_TIPS.forEach((meta) => {
    const card = el(
      'button',
      {
        type: 'button',
        class: 'nb-brush-card' + (activeTip === meta.id ? ' on' : ''),
        'data-tip': `${meta.name} — ${meta.subtitle}`
      },
      `<div class="nb-brush-prev">${renderBrushPreviewSvg(meta.id)}</div>` +
        `<div class="nb-brush-meta"><b>${esc(meta.name)}</b><small>${esc(meta.subtitle)}</small></div>`
    );
    card.onclick = () => {
      uiPrefs.brushTip = meta.id;
      saveUi();
      if (freeTargets.length) {
        const editableFree = freeTargets.filter((e) => canStudentEditElement(e));
        if (editableFree.length) applyBrushTipToElements(meta.id, editableFree);
      }
      schedulePropsRebuild();
    };
    grid.appendChild(card);
  });
  b.appendChild(grid);
}

export function buildProps(body: HTMLElement): void {
  if (!body) return;
  const st = body.scrollTop;
  body.innerHTML = '';
  if (!api) {
    body.innerHTML = `<div class="nb-empty">${ic('loader', 22)}</div>`;
    return;
  }
  const ctx = propsCtx();
  const C = ctx.caps;
  const isStudent = isStudentRole();
  const selProtected = isStudent && ctx.mode === 'sel' && ctx.targets.some((e) => !canStudentEditElement(e));
  const readOnlyCanvas = isStudent && !!lastAppState?.viewModeEnabled;
  const toolBlocked = isStudent && ctx.mode === 'tool' && !isToolAllowed(ctx.tool);

  let label: string;
  let icon: string;
  if (ctx.mode === 'sel') {
    label = ctx.targets.length === 1 ? layerName(ctx.targets[0]) : ctx.targets.length + ' عناصر محددة';
    icon = ctx.targets.length === 1 ? layerIcon(ctx.targets[0]) : 'layers';
  } else if (ctx.mode === 'tool') {
    const d = ctx.tool === 'embeddable' ? toolDef('embed') : toolDef(ctx.tool);
    label = 'أداة: ' + (d ? d.name : ctx.tool);
    icon = d ? d.icon : 'shapes';
  } else {
    label = 'الافتراضي للعناصر الجديدة';
    icon = 'sliders';
  }
  const head = el('div', { class: 'nb-ctx' }, `<span class="ci">${ic(icon, 15)}</span><span class="ct">${esc(label)}</span>`);
  if (ctx.mode === 'sel') {
    const x = el('button', { class: 'nb-hbtn', 'data-tip': 'إلغاء التحديد' }, ic('x', 13));
    x.onclick = () => api?.updateScene({ appState: { selectedElementIds: {}, selectedGroupIds: {} } });
    head.appendChild(x);
  }
  body.appendChild(head);

  if (selProtected) {
    const lockNote = el(
      'p',
      { class: 'nb-note', style: 'margin:8px 0' },
      ic('shield', 15) + '<span>هذا العنصر خاص بالمعلم ومحمى من التعديل</span>'
    );
    body.appendChild(lockNote);
    if (!readOnlyCanvas || isToolAllowed('ai')) {
      const safeActs = el('div', { class: 'nb-props-wide-acts' });
      if (!readOnlyCanvas) {
        const bCopy = el('button', { class: 'nb-ibtn wide sm', 'data-tip': 'نسخ التنسيق' }, ic('brush', 14) + '<span>نسخ التنسيق</span>');
        bCopy.onclick = copyStyle;
        safeActs.appendChild(bCopy);
      }
      if (isToolAllowed('ai')) {
        const bAn = el('button', { class: 'nb-ibtn wide sm ai', 'data-tip': 'تحليل المحدد بـ Gemini' }, ic('sparkle', 14) + '<span>تحليل المحدد بـ Gemini</span>');
        bAn.onclick = () => hooks.openAiModal('analyze');
        safeActs.appendChild(bAn);
      }
      body.appendChild(safeActs);
    }
    body.scrollTop = st;
    return;
  }

  if (toolBlocked || (readOnlyCanvas && ctx.tool !== 'laser')) {
    const msg = toolBlocked ? 'هذه الأداة غير مصرح بها لك حالياً' : 'وضع القراءة فقط مفعل — التعديل غير متاح حالياً';
    body.appendChild(el('p', { class: 'nb-note', style: 'margin:8px 0' }, ic('lock', 15) + `<span>${msg}</span>`));
    body.scrollTop = st;
    return;
  }

  if (C.laserColor) section(body, 'laser', 'مؤشر الليزر', 'laser', (b) => { buildLaserSection(b); buildLaserExtra(b); });

  if (C.brushTip) section(body, 'brush', 'رؤوس الفرشاة (10)', 'brush', (b) => buildBrushTipSection(b, ctx));
  if (C.brushTip) section(body, 'penx', 'القلم: تنعيم وضغط ومعاينة', 'pencil', (b) => buildPenExtra(b, ctx));
  if (C.hand) section(body, 'hand', 'تحريك السبورة', 'hand', (b) => buildHand(b));
  if (C.eraser) section(body, 'eraser', 'الممحاة', 'eraser', (b) => buildEraser(b));
  if (C.frame) section(body, 'frame', 'الإطار', 'frame', (b) => buildFrame(b, ctx));
  if (C.image) section(body, 'image', 'الصورة', 'image', (b) => buildImage(b, ctx));
  if (C.embed) section(body, 'embed', 'التضمين وMarkdown', 'globe', (b) => buildEmbed(b, ctx));
  if (ctx.mode === 'tool' && ctx.tool === 'selection') {
    body.appendChild(el('p', { class: 'nb-note', style: 'margin:8px 0' }, ic('pointer', 15) + '<span>حدّد عنصرًا على السبورة لعرض خصائصه هنا.</span>'));
  }

  if (C.stroke || C.bg) section(body, 'colors', 'الألوان', 'palette', (b) => buildColorSection(b, ctx));

  if (C.fill) {
    section(body, 'fill', 'نمط التعبئة', 'bucket', (b) =>
      b.appendChild(
        segEl(
          [
            { v: 'hachure', icon: 'fillHachure', tip: 'خطوط مائلة', label: 'مائلة' },
            { v: 'cross-hatch', icon: 'fillCross', tip: 'خطوط متقاطعة', label: 'متقاطعة' },
            { v: 'solid', icon: 'fillSolid', tip: 'مصمت', label: 'مصمت' }
          ],
          curVal(ctx, 'fillStyle', 'currentItemFillStyle'),
          (v) => setStyle('fillStyle', v, 'currentItemFillStyle', 'fill')
        )
      )
    );
  }

  if (C.width || C.style || C.rough) {
    section(body, 'stroke', 'الحد', 'pencil', (b) => {
      if (C.width) {
        b.appendChild(sub('السماكة'));
        const curW = curVal(ctx, 'strokeWidth', 'currentItemStrokeWidth');
        const stepBox = el('div', { class: 'nb-stepper' });
        const dec = el('button', { type: 'button', 'data-tip': 'إنقاص السماكة' }, ic('minus', 14));
        const num = el('input', {
          class: 'nb-input',
          type: 'number',
          min: '0.5',
          max: '100',
          step: 'any',
          value: curW === '__mixed' || curW == null ? '' : curW,
          placeholder: curW === '__mixed' ? '—' : '1',
          'data-tip': 'سمك الحد'
        });
        const inc = el('button', { type: 'button', 'data-tip': 'زيادة السماكة' }, ic('plus', 14));
        const applyW = (raw: string | number) => {
          const n = parseFloat(String(raw));
          if (!Number.isFinite(n)) return;
          const v = Math.max(0.5, Math.min(100, +n.toFixed(2)));
          num.value = String(v);
          setStyle('strokeWidth', v, 'currentItemStrokeWidth', 'width');
        };
        dec.onclick = () => {
          const base = Number.isFinite(parseFloat(num.value)) ? parseFloat(num.value) : 2;
          applyW(base <= 1 ? Math.max(0.5, +(base - 0.5).toFixed(2)) : Math.max(0.5, +(base - 1).toFixed(2)));
        };
        inc.onclick = () => {
          const base = Number.isFinite(parseFloat(num.value)) ? parseFloat(num.value) : 1;
          applyW(base < 1 ? 1 : Math.min(100, +(base + 1).toFixed(2)));
        };
        num.onchange = () => {
          if (!num.value.trim()) {
            num.value = curW === '__mixed' || curW == null ? '' : curW;
            return;
          }
          applyW(num.value);
        };
        num.onkeydown = (e) => {
          if (e.key === 'Enter') {
            applyW(num.value);
            num.blur();
          }
        };
        stepBox.append(dec, num, inc);
        b.appendChild(stepBox);
      }
      if (C.style) {
        b.appendChild(sub('نمط الخط'));
        b.appendChild(
          segEl(
            [
              { v: 'solid', icon: 'strokeSolid', tip: 'متصل', label: 'متصل' },
              { v: 'dashed', icon: 'strokeDashed', tip: 'متقطع', label: 'متقطع' },
              { v: 'dotted', icon: 'strokeDotted', tip: 'منقّط', label: 'منقّط' }
            ],
            curVal(ctx, 'strokeStyle', 'currentItemStrokeStyle'),
            (v) => setStyle('strokeStyle', v, 'currentItemStrokeStyle', 'style')
          )
        );
      }
      if (C.rough) {
        b.appendChild(sub('الخشونة'));
        b.appendChild(
          segEl(
            [
              { v: 0, icon: 'rough0', tip: 'معماري — دقيق', label: 'دقيق' },
              { v: 1, icon: 'rough1', tip: 'فنان — طبيعي', label: 'طبيعي' },
              { v: 2, icon: 'rough2', tip: 'كرتوني — حر', label: 'حر' }
            ],
            curVal(ctx, 'roughness', 'currentItemRoughness'),
            (v) => setStyle('roughness', v, 'currentItemRoughness', 'rough')
          )
        );
      }
    });
  }

  if (C.edges) {
    section(body, 'edges', 'الحواف', 'square', (b) =>
      b.appendChild(
        segEl(
          [
            { v: 'sharp', icon: 'edgeSharp', text: 'حادة', tip: 'حواف حادة' },
            { v: 'round', icon: 'edgeRound', text: 'دائرية', tip: 'حواف دائرية / منحنية' }
          ],
          curRound(ctx),
          (v) =>
            setStyle(
              'roundness',
              (e: NbElement) => (v === 'sharp' ? null : { type: RECTISH.includes(e.type) ? 3 : 2 }),
              'currentItemRoundness',
              'edges',
              { curValue: v }
            )
        )
      )
    );
  }

  if (C.heads) {
    section(body, 'heads', 'رؤوس الأسهم', 'arrow', (b) => {
      const HEADS = [
        { v: null, icon: 'headNone', tip: 'بدون', label: 'بدون' },
        { v: 'arrow', icon: 'headArrow', tip: 'سهم', label: 'سهم' },
        { v: 'triangle', icon: 'headTriangle', tip: 'مثلث', label: 'مثلث' },
        { v: 'bar', icon: 'headBar', tip: 'خط', label: 'خط' },
        { v: 'dot', icon: 'headDot', tip: 'نقطة', label: 'نقطة' }
      ];
      b.appendChild(sub('البداية'));
      b.appendChild(
        segEl(
          HEADS.map((o) => ({ ...o, cls: 'flipx' })),
          curVal(ctx, 'startArrowhead', 'currentItemStartArrowhead'),
          (v) => setStyle('startArrowhead', v, 'currentItemStartArrowhead', 'heads')
        )
      );
      b.appendChild(sub('النهاية'));
      b.appendChild(
        segEl(HEADS, curVal(ctx, 'endArrowhead', 'currentItemEndArrowhead'), (v) =>
          setStyle('endArrowhead', v, 'currentItemEndArrowhead', 'heads')
        )
      );
      if (ctx.targets.some((e) => e.type === 'arrow')) {
        const sw = el('button', { class: 'nb-ibtn wide sm', 'data-tip': 'تبديل البداية والنهاية' }, ic('swap', 14) + '<span>تبديل البداية والنهاية</span>');
        sw.onclick = () => {
          const sel = propsCtx().sel;
          api?.updateScene({
            elements: api
              .getSceneElements()
              .map((e) => (e.type === 'arrow' && sel[e.id] ? bump({ ...e, startArrowhead: e.endArrowhead, endArrowhead: e.startArrowhead }) : e)),
            commitToHistory: true
          });
        };
        b.appendChild(sw);
      }
    });
  }

  if (C.heads || ctx.targets.some((e) => e.type === 'line')) section(body, 'arrowx', 'السهم والمتجه', 'arrow', (b) => buildArrowExtra(b, ctx));
  if (C.text) {
    section(body, 'text', 'النص', 'text', (b) => {
      const T = ctx.texts.length ? ctx.texts : null;
      b.appendChild(sub('نمط الخط'));
      const fam = el('div', { class: 'nb-fam' });
      const curF = curVal(ctx, 'fontFamily', 'currentItemFontFamily', T);
      SLOTS.forEach((sl) => {
        const mapped = uiPrefs.fontMap[sl.id];
        const fb = el(
          'button',
          { class: curF === sl.id ? 'on' : '', 'data-tip': 'نمط ' + sl.name + (mapped ? ' ← ' + mapped : '') },
          `${ic(sl.icon, 15)}<span class="fs" style="font-family:'${sl.fam}',var(--font)">أبجد Aa</span><span class="fl">${esc(mapped || sl.def)}</span>`
        );
        fb.onclick = () => setTextProp('fontFamily', sl.id, 'currentItemFontFamily');
        fam.appendChild(fb);
      });
      b.appendChild(fam);
      if (!isStudent) {
        const cfg = el('button', { class: 'nb-ibtn wide sm', 'data-tip': 'ربط الأنماط بالخطوط العربية' }, ic('type', 14) + '<span>ربط الأنماط بالخطوط العربية…</span>');
        cfg.onclick = () => hooks.openSettings('fonts');
        b.appendChild(cfg);
      }

      b.appendChild(sub('الحجم'));
      const curS = curVal(ctx, 'fontSize', 'currentItemFontSize', T);
      const row = el('div', { class: 'nb-inline' });
      const sg = segEl(
        [
          { v: 16, text: 'S', tip: 'صغير — 16' },
          { v: 20, text: 'M', tip: 'متوسط — 20' },
          { v: 28, text: 'L', tip: 'كبير — 28' },
          { v: 36, text: 'XL', tip: 'كبير جداً — 36' }
        ],
        curS,
        (v) => setTextProp('fontSize', v, 'currentItemFontSize')
      );
      sg.style.flex = '1';
      const num = el('input', {
        class: 'nb-input nb-num',
        type: 'number',
        min: '6',
        max: '400',
        value: curS === '__mixed' ? '' : curS || 20,
        'data-tip': 'حجم مخصص'
      });
      const go = () => {
        const v = Math.max(6, Math.min(400, Math.round(+num.value) || 20));
        setTextProp('fontSize', v, 'currentItemFontSize');
      };
      num.onchange = go;
      num.onkeydown = (e) => {
        if (e.key === 'Enter') num.blur();
      };
      row.append(sg, num);
      b.appendChild(row);

      b.appendChild(sub('المحاذاة الأفقية'));
      b.appendChild(
        segEl(
          [
            { v: 'left', icon: 'alignTextLeft', tip: 'يسار', label: 'يسار' },
            { v: 'center', icon: 'alignTextCenter', tip: 'وسط', label: 'وسط' },
            { v: 'right', icon: 'alignTextRight', tip: 'يمين', label: 'يمين' }
          ],
          curVal(ctx, 'textAlign', 'currentItemTextAlign', T),
          (v) => setTextProp('textAlign', v, 'currentItemTextAlign')
        )
      );
      if (ctx.texts.some((t) => t.containerId)) {
        b.appendChild(sub('المحاذاة العمودية'));
        b.appendChild(
          segEl(
            [
              { v: 'top', icon: 'vTop', tip: 'أعلى', label: 'أعلى' },
              { v: 'middle', icon: 'vMiddle', tip: 'وسط', label: 'وسط' },
              { v: 'bottom', icon: 'vBottom', tip: 'أسفل', label: 'أسفل' }
            ],
            curVal(ctx, 'verticalAlign', null, ctx.texts.filter((t) => t.containerId)),
            (v) => setTextProp('verticalAlign', v, null)
          )
        );
      }
    });
  }

  if (C.text) section(body, 'textx', 'عريض ومائل وخلفية ومعادلات', 'type', (b) => buildTextExtra(b, ctx));
  if (!C.laserColor && !C.hand && !C.eraser && !(ctx.mode === 'tool' && ctx.tool === 'selection')) {
    section(body, 'opacity', 'الشفافية', 'eye', (b) => {
      const v0 = curVal(ctx, 'opacity', 'currentItemOpacity');
      const row = el('div', { class: 'nb-row' });
      const rng = el('input', { type: 'range', min: '0', max: '100', step: '5', value: v0 === '__mixed' || v0 == null ? 100 : v0 });
      const out = el('output', {}, (v0 === '__mixed' ? '—' : v0 == null ? 100 : v0) + '%');
      rng.oninput = () => {
        out.textContent = rng.value + '%';
        setStyle('opacity', +rng.value, 'currentItemOpacity', null, { withText: true, commit: false });
      };
      rng.onchange = () => setStyle('opacity', +rng.value, 'currentItemOpacity', null, { withText: true, commit: true });
      row.append(rng, out);
      b.appendChild(row);
    });
  }

  const animT = ctx.mode === 'sel' && !isStudent ? ctx.targets.filter((e) => ANIM_TYPES.has(e.type)) : [];
  if (animT.length) section(body, 'anim', 'Border Dynamics · حركة الحدود', 'pulse', (b) => buildAnimSection(b, animT));

  if (ctx.mode === 'sel') {
    section(body, 'geom', 'المكان والأبعاد والقلب', 'layout', (b) => buildGeometry(b, ctx));
    section(body, 'order', 'ترتيب الطبقات', 'layers', (b) =>
      b.appendChild(
        actGrid([
          ['toBack', 'إرسال للخلف تماماً', () => zOrder('back'), false, '', 'للخلف'],
          ['down', 'إرسال للخلف خطوة', () => zOrder('backward'), false, '', 'خطوة خلف'],
          ['up', 'إحضار للأمام خطوة', () => zOrder('forward'), false, '', 'خطوة أمام'],
          ['toFront', 'إحضار للأمام تماماً', () => zOrder('front'), false, '', 'للأمام']
        ])
      )
    );
    const U = selUnits(ctx);
    if (U.length >= 2) {
      section(body, 'align', 'المحاذاة والتوزيع', 'alignHCenter', (b) => {
        b.appendChild(
          actGrid([
            ['alignLeft', 'محاذاة لليسار', () => alignSel('left'), false, '', 'يسار'],
            ['alignHCenter', 'توسيط أفقي', () => alignSel('hcenter'), false, '', 'وسط أفقي'],
            ['alignRight', 'محاذاة لليمين', () => alignSel('right'), false, '', 'يمين'],
            ['alignTop', 'محاذاة للأعلى', () => alignSel('top'), false, '', 'أعلى'],
            ['alignVCenter', 'توسيط عمودي', () => alignSel('vcenter'), false, '', 'وسط عمودي'],
            ['alignBottom', 'محاذاة للأسفل', () => alignSel('bottom'), false, '', 'أسفل']
          ])
        );
        if (U.length >= 3) {
          b.appendChild(sub('التوزيع بمسافات متساوية'));
          b.appendChild(actGrid([['distH', 'توزيع أفقي', () => distributeSel('x'), false, '', 'أفقي'], ['distV', 'توزيع عمودي', () => distributeSel('y'), false, '', 'عمودي']]));
        }
      });
    }
    section(body, 'actions', 'إجراءات', 'sparkle', (b) => {
      const anyLocked = ctx.targets.some((e) => e.locked);
      const hasGroup = ctx.targets.some((e) => e.groupIds && e.groupIds.length);
      b.appendChild(
        actGrid([
          ['copy', 'نسخ|Ctrl + C', () => void copySelection(), false, '', 'نسخ'],
          ['scissors', 'قص|Ctrl + X', () => void cutSelection(), false, '', 'قص'],
          ['clipboard', 'لصق|Ctrl + V', () => void pasteClipboard(), false, '', 'لصق'],
          ['duplicate', 'تكرار|Ctrl + D', duplicateSel, false, '', 'تكرار'],
          ['group', 'تجميع|Ctrl + G', groupSel, U.length < 2, '', 'تجميع'],
          ['ungroup', 'فك التجميع|Ctrl + Shift + G', ungroupSel, !hasGroup, '', 'فك التجميع'],
          [anyLocked ? 'unlock' : 'lock', anyLocked ? 'فتح القفل' : 'قفل', toggleLockSel, false, '', anyLocked ? 'فتح القفل' : 'قفل'],
          ['link', 'رابط العنصر', linkSel, false, '', 'رابط'],
          ['brush', 'نسخ التنسيق', copyStyle, false, '', 'نسخ تنسيق'],
          ['clipboard', 'لصق التنسيق', pasteStyle, !styleClip, '', 'لصق تنسيق'],
          ['trash', 'حذف|Delete', deleteSel, false, 'danger', 'حذف']
        ])
      );
      const aiActs = el('div', { class: 'nb-props-wide-acts' });
      const bReset = el('button', { class: 'nb-ibtn wide sm', 'data-tip': 'إعادة ضبط نمط العنصر والعناصر الجديدة للافتراضي' }, ic('rotate', 14) + '<span>إعادة ضبط النمط</span>');
      bReset.onclick = () => resetStyle(ctx);
      aiActs.appendChild(bReset);
      if (classroomRuntime.role === 'teacher') {
        const allHiddenStu = ctx.targets.length > 0 && ctx.targets.every((e) => isHiddenForStudents(e));
        const bHideStu = el(
          'button',
          {
            class: 'nb-ibtn wide sm' + (allHiddenStu ? ' on-gold' : ''),
            'data-tip': allHiddenStu ? 'إظهار العناصر المحددة للطلاب الآن' : 'عزل وإخفاء العناصر المحددة عن الطلاب فقط'
          },
          ic(allHiddenStu ? 'eye' : 'eyeOff', 14) +
            `<span>${allHiddenStu ? 'إظهار المحدد للطلاب' : 'إخفاء المحدد عن الطلاب'}</span>`
        );
        bHideStu.onclick = () => hooks.toggleHideForStudents(ctx.targets.map((e) => e.id));
        aiActs.appendChild(bHideStu);
      }
      if (!readOnlyCanvas) {
        const bSaveLib = el(
          'button',
          { class: 'nb-ibtn wide sm', 'data-tip': 'حفظ العناصر المحددة في المكتبة' },
          ic('bookmark', 14) + '<span>حفظ في المكتبة</span>'
        );
        bSaveLib.onclick = () => hooks.saveSelectionToLibrary();
        aiActs.appendChild(bSaveLib);
      }
      if (!isStudent || isToolAllowed('ai')) {
        const bAnalyze = el(
          'button',
          { class: 'nb-ibtn wide sm ai', 'data-tip': 'تحليل وشرح العناصر المحددة بواسطة Gemini' },
          ic('sparkle', 14) + '<span>تحليل المحدد بـ Gemini</span>'
        );
        bAnalyze.onclick = () => hooks.openAiModal('analyze');
        aiActs.appendChild(bAnalyze);
        if (ctx.texts.length) {
          const bPolish = el(
            'button',
            { class: 'nb-ibtn wide sm ai', 'data-tip': 'تحسين وتدقيق الصياغة العربية للنصوص المحددة' },
            ic('edit', 14) + '<span>تحسين الصياغة العربية</span>'
          );
          bPolish.onclick = () => hooks.polishSelectedTexts();
          aiActs.appendChild(bPolish);
        }
      }
      if (aiActs.children.length) b.appendChild(aiActs);
    });
  }
  if (ctx.mode !== 'sel' && !C.hand && !C.eraser && !C.laserColor) {
    const bReset = el('button', { class: 'nb-ibtn wide sm', style: 'margin-top:8px', 'data-tip': 'إعادة ضبط نمط العناصر الجديدة للافتراضي' }, ic('rotate', 14) + '<span>إعادة ضبط النمط</span>');
    bReset.onclick = () => resetStyle(ctx);
    body.appendChild(bReset);
  }
  body.scrollTop = st;
}
