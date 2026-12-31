import { $, el, esc, rnd, toast, uid } from '../core/dom';
import { ic } from '../core/icons';
import { bump, elBox } from '../core/scene';
import { api, canStudentEditElement, classroomRuntime, hooks, isStudentRole, lastAppState, lastElements } from '../core/state';
import type { NbElement } from '../types/board';
import { animOf, effectiveStroke } from './border-dynamics';
import { isToolAllowed } from './tools';

export type LayerFilterKind = 'all' | 'frames' | 'shapes' | 'text' | 'media';

const TYPE_IC: Record<string, string> = {
  rectangle: 'square',
  diamond: 'diamond',
  ellipse: 'circle',
  arrow: 'arrow',
  line: 'line',
  freedraw: 'pencil',
  text: 'text',
  image: 'image',
  embeddable: 'globe',
  frame: 'frame',
  magicframe: 'frame',
  selection: 'pointer'
};

const TYPE_LABEL: Record<string, string> = {
  rectangle: 'مستطيل',
  diamond: 'معيّن',
  ellipse: 'دائرة',
  arrow: 'سهم',
  line: 'خط',
  freedraw: 'رسم حر',
  text: 'نص',
  image: 'صورة',
  embeddable: 'تضمين ويب',
  frame: 'إطار',
  magicframe: 'إطار ذكي'
};

let searchQuery = '';
let filterKind: LayerFilterKind = 'all';
let layersT: ReturnType<typeof setTimeout> | null = null;
let lastClickedId: string | null = null;
let editingRename = false;
let dragPayload: { ids: string[]; kind: 'frame' | 'group' | 'item' } | null = null;

const collapsedContainers = new Set<string>();

export function scheduleLayers(): void {
  if (editingRename) return;
  if (layersT) return;
  layersT = setTimeout(() => {
    layersT = null;
    if (!editingRename) hooks.rebuild('layers', true);
  }, 180);
}

export function isLayerHidden(e: NbElement): boolean {
  return !!(e.customData && e.customData.nbHidden) || e.opacity === 0;
}

export function isHiddenForStudents(e: NbElement): boolean {
  return Boolean(e.customData && e.customData.nbHiddenForStudents);
}

export function layerIcon(e: NbElement): string {
  if (e.link && e.link.startsWith('nboard://md/')) return 'markdown';
  if (e.link && e.link.startsWith('nboard://html/')) return 'fileCode';
  return TYPE_IC[e.type] || 'square';
}

export function layerName(e: NbElement, boundText?: NbElement): string {
  const customName = e.customData && typeof e.customData.nbName === 'string' ? e.customData.nbName.trim() : '';
  if (customName) return customName;
  if (e.customData && typeof e.customData.nbAnimatedEmojiName === 'string' && e.customData.nbAnimatedEmojiName.trim()) {
    return `إيموجي · ${e.customData.nbAnimatedEmojiName.trim()}`;
  }
  if (e.type === 'text') return (e.text || '').replace(/\s+/g, ' ').trim().slice(0, 48) || 'نص فارغ';
  if (e.type === 'frame' || e.type === 'magicframe') return (e.name || '').trim() || 'إطار بدون اسم';
  if (e.link && e.link.startsWith('nboard://md/')) return 'كتلة Markdown';
  if (e.link && e.link.startsWith('nboard://html/')) return 'تطبيق HTML';
  const base = TYPE_LABEL[e.type] || e.type;
  const label = boundText && (boundText.text || '').trim();
  if (label) return `${base} · ${label.replace(/\s+/g, ' ').slice(0, 28)}`;
  return base;
}

function getGroupName(groupId: string, members: NbElement[]): string {
  for (const m of members) {
    const names = m.customData && m.customData.nbGroupNames;
    if (names && typeof names[groupId] === 'string' && names[groupId].trim()) {
      return names[groupId].trim();
    }
  }
  return `مجموعة (${members.length})`;
}

function liveScene(): NbElement[] {
  const raw = api ? api.getSceneElements() : lastElements;
  return raw.filter((e) => !e.isDeleted);
}

function expandWithBoundText(ids: Iterable<string>, scene: NbElement[]): Set<string> {
  const out = new Set<string>(ids);
  for (const e of scene) {
    if (e.containerId && out.has(e.containerId)) out.add(e.id);
    if (e.frameId && out.has(e.frameId)) {
      out.add(e.id);
    }
  }
  // Ensure bound texts of newly added frame children are also included
  for (const e of scene) {
    if (e.containerId && out.has(e.containerId)) out.add(e.id);
  }
  return out;
}

function editableSetFromIds(rawIds: string[], scene: NbElement[]): Set<string> {
  const fullSet = expandWithBoundText(rawIds, scene);
  if (!isStudentRole()) return fullSet;
  const out = new Set<string>();
  for (const e of scene) {
    if (fullSet.has(e.id) && canStudentEditElement(e)) out.add(e.id);
  }
  return out;
}

function toggleHiddenForIds(rawIds: string[]): void {
  if (!api || !rawIds.length) return;
  const scene = liveScene();
  const fullSet = editableSetFromIds(rawIds, scene);
  const targets = scene.filter((e) => fullSet.has(e.id));
  if (!targets.length) return;
  const shouldHide = targets.some((e) => !isLayerHidden(e));
  const sel = { ...(api.getAppState().selectedElementIds || {}) };
  if (shouldHide) {
    fullSet.forEach((id) => delete sel[id]);
  }
  api.updateScene({
    elements: api.getSceneElements().map((e) => {
      if (!fullSet.has(e.id)) return e;
      if (shouldHide) {
        if (isLayerHidden(e)) return e;
        const prevOpacity = e.opacity == null || e.opacity === 0 ? 100 : e.opacity;
        const prevLocked = !!e.locked;
        return bump({
          ...e,
          opacity: 0,
          locked: true,
          customData: {
            ...(e.customData || {}),
            nbHidden: true,
            nbHiddenOpacity: prevOpacity,
            nbHiddenLocked: prevLocked
          }
        });
      }
      if (!isLayerHidden(e)) return e;
      const cd = { ...(e.customData || {}) };
      const restoredOpacity = typeof cd.nbHiddenOpacity === 'number' && cd.nbHiddenOpacity > 0 ? cd.nbHiddenOpacity : 100;
      const restoredLocked = typeof cd.nbHiddenLocked === 'boolean' ? cd.nbHiddenLocked : false;
      delete cd.nbHidden;
      delete cd.nbHiddenOpacity;
      delete cd.nbHiddenLocked;
      return bump({
        ...e,
        opacity: restoredOpacity,
        locked: restoredLocked,
        customData: Object.keys(cd).length ? cd : undefined
      });
    }),
    appState: shouldHide ? { selectedElementIds: sel } : undefined,
    commitToHistory: true
  });
  scheduleLayers();
}

function unhideAllLayers(): void {
  if (!api) return;
  const scene = liveScene();
  const hiddenIds = scene.filter((e) => isLayerHidden(e) && canStudentEditElement(e)).map((e) => e.id);
  if (!hiddenIds.length) return;
  toggleHiddenForIds(hiddenIds);
  toast(`تم إظهار ${hiddenIds.length} عنصر`, 'ok');
}

function toggleLockForIds(rawIds: string[]): void {
  if (!api || !rawIds.length) return;
  const scene = liveScene();
  const fullSet = editableSetFromIds(rawIds, scene);
  const targets = scene.filter((e) => fullSet.has(e.id));
  if (!targets.length) return;
  const shouldLock = targets.some((e) => !e.locked);
  const sel = { ...(api.getAppState().selectedElementIds || {}) };
  if (shouldLock) fullSet.forEach((id) => delete sel[id]);
  api.updateScene({
    elements: api.getSceneElements().map((e) => {
      if (!fullSet.has(e.id)) return e;
      if (!shouldLock && isLayerHidden(e)) {
        // Update stored lock state if hidden, keep locked until unhidden
        return bump({ ...e, customData: { ...(e.customData || {}), nbHiddenLocked: false } });
      }
      return bump({ ...e, locked: shouldLock });
    }),
    appState: shouldLock ? { selectedElementIds: sel } : undefined,
    commitToHistory: true
  });
  scheduleLayers();
}

function deleteIds(rawIds: string[]): void {
  if (!api || !rawIds.length) return;
  const scene = liveScene();
  const fullSet = editableSetFromIds(rawIds, scene);
  if (!fullSet.size) return;
  const sel = { ...(api.getAppState().selectedElementIds || {}) };
  fullSet.forEach((id) => delete sel[id]);
  api.updateScene({
    elements: api.getSceneElements().map((e) => (fullSet.has(e.id) ? bump({ ...e, isDeleted: true }) : e)),
    appState: { selectedElementIds: sel },
    commitToHistory: true
  });
  scheduleLayers();
}

function duplicateIds(rawIds: string[]): void {
  if (!api || !rawIds.length) return;
  const scene = liveScene();
  const fullSet = editableSetFromIds(rawIds, scene);
  const src = scene.filter((e) => fullSet.has(e.id));
  if (!src.length) return;
  const idMap = new Map(src.map((e) => [e.id, uid()]));
  const gMap = new Map<string, string>();
  const clones = src.map((e) => {
    const c = JSON.parse(JSON.stringify(e)) as NbElement;
    c.id = idMap.get(e.id)!;
    c.x += 24;
    c.y += 24;
    c.seed = rnd();
    c.version = 1;
    c.versionNonce = rnd();
    c.updated = Date.now();
    if (c.frameId && idMap.has(c.frameId)) c.frameId = idMap.get(c.frameId)!;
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
      c.startBinding = c.startBinding && idMap.has(c.startBinding.elementId) ? { ...c.startBinding, elementId: idMap.get(c.startBinding.elementId)! } : null;
      c.endBinding = c.endBinding && idMap.has(c.endBinding.elementId) ? { ...c.endBinding, elementId: idMap.get(c.endBinding.elementId)! } : null;
    }
    return c;
  });
  const sel: Record<string, boolean> = {};
  clones.forEach((c) => {
    if (!(c.type === 'text' && c.containerId)) sel[c.id] = true;
  });
  api.updateScene({
    elements: [...api.getSceneElements(), ...clones],
    appState: { selectedElementIds: sel },
    commitToHistory: true
  });
  scheduleLayers();
}

function zMoveIds(rawIds: string[], dir: 'front' | 'back' | 'up' | 'down'): void {
  if (!api || !rawIds.length) return;
  const all = [...api.getSceneElements()];
  const scene = all.filter((e) => !e.isDeleted);
  const moveSet = editableSetFromIds(rawIds, scene);
  if (!moveSet.size) return;

  if (dir === 'front' || dir === 'back') {
    const rest = all.filter((e) => !moveSet.has(e.id));
    const moving = all.filter((e) => moveSet.has(e.id));
    const next = dir === 'front' ? [...rest, ...moving] : [...moving, ...rest];
    api.updateScene({ elements: next, commitToHistory: true });
    scheduleLayers();
    return;
  }

  // Step up (+1 toward front / end of array) or down (-1 toward back / start of array)
  const visibleIdx: number[] = [];
  all.forEach((e, idx) => {
    if (!e.isDeleted && !(e.type === 'text' && e.containerId)) visibleIdx.push(idx);
  });
  const moving = all.filter((e) => moveSet.has(e.id));
  const rest = all.filter((e) => !moveSet.has(e.id));
  const indices = all.map((e, i) => (moveSet.has(e.id) ? i : -1)).filter((i) => i >= 0);
  if (!indices.length) return;

  if (dir === 'up') {
    const maxI = Math.max(...indices);
    const nextAnchor = visibleIdx.find((idx) => idx > maxI && !moveSet.has(all[idx].id));
    if (nextAnchor === undefined) return;
    // Include bound text of nextAnchor if any
    const anchorEl = all[nextAnchor];
    const anchorSet = new Set([anchorEl.id]);
    all.forEach((x) => {
      if (x.containerId === anchorEl.id) anchorSet.add(x.id);
    });
    const lastAnchorIdx = rest.reduce((acc, e, i) => (anchorSet.has(e.id) ? i : acc), -1);
    rest.splice(lastAnchorIdx + 1, 0, ...moving);
    api.updateScene({ elements: rest, commitToHistory: true });
  } else {
    const minI = Math.min(...indices);
    const prevCandidates = visibleIdx.filter((idx) => idx < minI && !moveSet.has(all[idx].id));
    if (!prevCandidates.length) return;
    const prevAnchor = all[prevCandidates[prevCandidates.length - 1]];
    const firstAnchorIdx = rest.findIndex((e) => e.id === prevAnchor.id);
    rest.splice(Math.max(0, firstAnchorIdx), 0, ...moving);
    api.updateScene({ elements: rest, commitToHistory: true });
  }
  scheduleLayers();
}

function reorderByDrop(
  movingIds: string[],
  targetId: string,
  position: 'before' | 'after' | 'into',
  targetFrameId?: string | null
): void {
  if (!api || !movingIds.length) return;
  const all = [...api.getSceneElements()];
  const scene = all.filter((e) => !e.isDeleted);
  const moveSet = editableSetFromIds(movingIds, scene);
  if (!moveSet.size || moveSet.has(targetId)) return;
  if (isStudentRole() && position === 'into' && targetFrameId) {
    const tf = scene.find((e) => e.id === targetFrameId);
    if (tf && !canStudentEditElement(tf)) return;
  }

  const moving = all
    .filter((e) => moveSet.has(e.id))
    .map((e) => {
      if (e.type === 'frame' || e.type === 'magicframe' || (e.type === 'text' && e.containerId)) return e;
      if (position === 'into' && targetFrameId) {
        return e.frameId === targetFrameId ? e : bump({ ...e, frameId: targetFrameId });
      }
      if (targetFrameId !== undefined) {
        const nextFid = targetFrameId || null;
        return (e.frameId || null) === nextFid ? e : bump({ ...e, frameId: nextFid });
      }
      return e;
    });

  const rest = all.filter((e) => !moveSet.has(e.id));
  const targetSet = expandWithBoundText([targetId], scene);

  if (position === 'into') {
    // Place just before the frame (or at top of its children in Z-order)
    const frameChildIndices = rest
      .map((e, i) => (e.frameId === targetId ? i : -1))
      .filter((i) => i >= 0);
    const frameIdx = rest.findIndex((e) => e.id === targetId);
    const insertAt = frameChildIndices.length ? Math.max(...frameChildIndices) + 1 : frameIdx + 1;
    rest.splice(Math.max(0, insertAt), 0, ...moving);
  } else if (position === 'before') {
    // Top-down list 'before' = higher Z-index = AFTER target in Excalidraw array
    const lastIdx = rest.reduce((acc, e, i) => (targetSet.has(e.id) ? i : acc), -1);
    rest.splice(lastIdx + 1, 0, ...moving);
  } else {
    // Top-down list 'after' = lower Z-index = BEFORE target in Excalidraw array
    const firstIdx = rest.findIndex((e) => targetSet.has(e.id));
    rest.splice(Math.max(0, firstIdx), 0, ...moving);
  }

  api.updateScene({ elements: rest, commitToHistory: true });
  scheduleLayers();
}

function groupSelectedFromLayers(): void {
  if (!api) return;
  const scene = liveScene();
  const sel = api.getAppState().selectedElementIds || {};
  const picked = scene.filter(
    (e) => sel[e.id] && e.type !== 'frame' && e.type !== 'magicframe' && canStudentEditElement(e)
  );
  if (picked.length < 2) return;
  const gid = uid();
  const fullSet = editableSetFromIds(
    picked.map((e) => e.id),
    scene
  );
  api.updateScene({
    elements: api.getSceneElements().map((e) =>
      fullSet.has(e.id) ? bump({ ...e, groupIds: [...(e.groupIds || []), gid] }) : e
    ),
    appState: { selectedGroupIds: { [gid]: true } },
    commitToHistory: true
  });
  toast('تم تجميع الطبقات', 'ok');
  scheduleLayers();
}

function ungroupIds(rawIds: string[], groupId?: string): void {
  if (!api || !rawIds.length) return;
  const scene = liveScene();
  const fullSet = editableSetFromIds(rawIds, scene);
  if (!fullSet.size) return;
  api.updateScene({
    elements: api.getSceneElements().map((e) => {
      if (!fullSet.has(e.id) || !e.groupIds || !e.groupIds.length) return e;
      const nextGroups = groupId ? e.groupIds.filter((g) => g !== groupId) : e.groupIds.slice(0, -1);
      return bump({ ...e, groupIds: nextGroups });
    }),
    appState: { selectedGroupIds: {} },
    commitToHistory: true
  });
  toast('تم فك التجميع', 'ok');
  scheduleLayers();
}

/* ── Tree Model Construction ── */
type TreeNode =
  | { kind: 'frame'; el: NbElement; children: TreeNode[]; memberIds: string[] }
  | { kind: 'group'; groupId: string; frameId: string | null; name: string; children: TreeNode[]; memberIds: string[] }
  | { kind: 'item'; el: NbElement; boundText?: NbElement; memberIds: string[] };

function matchesFilter(e: NbElement, boundText?: NbElement): boolean {
  if (filterKind === 'frames' && e.type !== 'frame' && e.type !== 'magicframe') return false;
  if (filterKind === 'shapes' && !['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw'].includes(e.type)) return false;
  if (filterKind === 'text' && e.type !== 'text' && !(boundText && (boundText.text || '').trim())) return false;
  if (filterKind === 'media' && !['image', 'embeddable'].includes(e.type)) return false;

  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  const nm = layerName(e, boundText).toLowerCase();
  const tp = (TYPE_LABEL[e.type] || e.type).toLowerCase();
  return nm.includes(q) || tp.includes(q);
}

function buildGroupBranch(
  items: NbElement[],
  depthFromTop: number,
  boundMap: Map<string, NbElement>,
  frameId: string | null
): TreeNode[] {
  const nodes: TreeNode[] = [];
  const visitedGroups = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const e = items[i];
    const gids = e.groupIds || [];
    const groupIdx = gids.length - 1 - depthFromTop;
    if (groupIdx >= 0) {
      const gid = gids[groupIdx];
      if (visitedGroups.has(gid)) continue;
      visitedGroups.add(gid);
      const members = items.filter((x) => {
        const xg = x.groupIds || [];
        return xg[xg.length - 1 - depthFromTop] === gid;
      });
      const children = buildGroupBranch(members, depthFromTop + 1, boundMap, frameId);
      if (children.length) {
        nodes.push({
          kind: 'group',
          groupId: gid,
          frameId,
          name: getGroupName(gid, members),
          children,
          memberIds: members.map((m) => m.id)
        });
      }
      continue;
    }
    const bt = boundMap.get(e.id);
    if (matchesFilter(e, bt)) {
      nodes.push({ kind: 'item', el: e, boundText: bt, memberIds: [e.id] });
    }
  }
  return nodes;
}

function buildLayerTree(scene: NbElement[]): {
  tree: TreeNode[];
  visibleCount: number;
  hiddenCount: number;
  flatSelectableOrder: string[][];
} {
  const boundMap = new Map<string, NbElement>();
  for (const e of scene) {
    if (e.type === 'text' && e.containerId) boundMap.set(e.containerId, e);
  }

  const topItems = scene.filter((e) => !(e.type === 'text' && e.containerId));
  const hiddenCount = topItems.filter((e) => isLayerHidden(e)).length;

  // Front-to-back order (highest Z first)
  const reversed = [...topItems].reverse();
  const frameIds = new Set(topItems.filter((e) => e.type === 'frame' || e.type === 'magicframe').map((e) => e.id));

  // If filtering specifically for something that is a child of a frame, keep parent frame visible if children match
  const rootSequence: NbElement[] = [];
  const frameChildren = new Map<string, NbElement[]>();
  frameIds.forEach((fid) => frameChildren.set(fid, []));

  for (const e of reversed) {
    if (e.type !== 'frame' && e.type !== 'magicframe' && e.frameId && frameIds.has(e.frameId)) {
      frameChildren.get(e.frameId)!.push(e);
    } else {
      rootSequence.push(e);
    }
  }

  const tree: TreeNode[] = [];
  // Group root elements while keeping frames as explicit frame nodes
  let pendingRootBatch: NbElement[] = [];
  const flushBatch = () => {
    if (!pendingRootBatch.length) return;
    tree.push(...buildGroupBranch(pendingRootBatch, 0, boundMap, null));
    pendingRootBatch = [];
  };

  for (const e of rootSequence) {
    if (e.type === 'frame' || e.type === 'magicframe') {
      flushBatch();
      const rawChildren = frameChildren.get(e.id) || [];
      const childNodes = buildGroupBranch(rawChildren, 0, boundMap, e.id);
      const frameSelfMatch = matchesFilter(e);
      if (frameSelfMatch || childNodes.length > 0) {
        tree.push({
          kind: 'frame',
          el: e,
          children: childNodes,
          memberIds: [e.id, ...rawChildren.map((c) => c.id)]
        });
      }
    } else {
      pendingRootBatch.push(e);
    }
  }
  flushBatch();

  // Compute flat click-range order for Shift+Click
  const flatSelectableOrder: string[][] = [];
  const collectOrder = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'frame') {
        flatSelectableOrder.push([n.el.id]);
        if (!collapsedContainers.has('f:' + n.el.id)) collectOrder(n.children);
      } else if (n.kind === 'group') {
        flatSelectableOrder.push(n.memberIds);
        if (!collapsedContainers.has('g:' + n.groupId)) collectOrder(n.children);
      } else {
        flatSelectableOrder.push([n.el.id]);
      }
    }
  };
  collectOrder(tree);

  return { tree, visibleCount: topItems.length, hiddenCount, flatSelectableOrder };
}

function makeLayerThumb(e: NbElement, files: Record<string, any>): HTMLElement {
  const box = el('span', { class: 'nb-lyr-thumb' });
  const stroke = effectiveStroke(e) || '#F4F7FF';
  const fill = e.backgroundColor && e.backgroundColor !== 'transparent' ? e.backgroundColor : 'transparent';

  if (e.type === 'image') {
    const animUrl = e.customData && typeof e.customData.nbAnimatedEmojiUrl === 'string' ? e.customData.nbAnimatedEmojiUrl : '';
    if (animUrl && /^https?:\/\//i.test(animUrl)) {
      box.classList.add('img');
      box.appendChild(el('img', { src: animUrl, alt: '' }));
      return box;
    }
    const f = e.fileId && files[e.fileId];
    if (f && f.dataURL) {
      box.classList.add('img');
      box.appendChild(el('img', { src: f.dataURL, alt: '' }));
      return box;
    }
  }
  if (e.type === 'text') {
    box.innerHTML = `<span class="t-glyph" style="color:${esc(stroke)}">أ</span>`;
    return box;
  }
  if (e.type === 'rectangle' || e.type === 'diamond' || e.type === 'ellipse') {
    box.innerHTML = `<span class="shp" style="border-color:${esc(stroke === 'transparent' ? '#A8B6D8' : stroke)};background:${esc(fill)};border-radius:${e.type === 'ellipse' ? '50%' : e.type === 'diamond' ? '2px' : '3px'};${e.type === 'diamond' ? 'transform:rotate(45deg) scale(.72)' : ''}"></span>`;
    return box;
  }
  box.style.color = stroke === 'transparent' ? 'var(--accent)' : stroke;
  box.innerHTML = ic(layerIcon(e), 14);
  return box;
}

function startInlineRename(
  labelEl: HTMLElement,
  initial: string,
  onCommit: (nextName: string) => void
): void {
  if (editingRename) return;
  editingRename = true;
  const inp = el('input', { class: 'nb-lyr-rename', value: initial, spellcheck: 'false' });
  labelEl.replaceWith(inp);
  inp.focus();
  inp.select();

  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    editingRename = false;
    if (save) onCommit(inp.value.trim());
    scheduleLayers();
  };
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  };
  inp.onclick = (e) => e.stopPropagation();
  inp.onblur = () => finish(true);
}

function selectFromLayerRow(
  e: MouseEvent,
  rowIds: string[],
  flatOrder: string[][],
  scene: NbElement[],
  groupId?: string
): void {
  if (!api || !rowIds.length) return;
  const st = api.getAppState();
  const prevSel = { ...(st.selectedElementIds || {}) };
  const unlockedIds = rowIds.filter((id) => {
    const found = scene.find((x) => x.id === id);
    return found && !isLayerHidden(found);
  });
  const pickIds = unlockedIds.length ? unlockedIds : rowIds;

  if (e.shiftKey && lastClickedId) {
    const startIdx = flatOrder.findIndex((ids) => ids.includes(lastClickedId!));
    const endIdx = flatOrder.findIndex((ids) => ids.some((id) => rowIds.includes(id)));
    if (startIdx >= 0 && endIdx >= 0) {
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      const nextSel: Record<string, boolean> = e.ctrlKey || e.metaKey ? prevSel : {};
      for (let i = lo; i <= hi; i++) {
        flatOrder[i].forEach((id) => {
          const item = scene.find((x) => x.id === id);
          if (item && !isLayerHidden(item)) nextSel[id] = true;
        });
      }
      api.updateScene({ appState: { selectedElementIds: nextSel, selectedGroupIds: {} } });
      return;
    }
  }

  lastClickedId = pickIds[0];

  if (e.ctrlKey || e.metaKey) {
    const allSelected = pickIds.every((id) => prevSel[id]);
    pickIds.forEach((id) => {
      if (allSelected) delete prevSel[id];
      else prevSel[id] = true;
    });
    api.updateScene({ appState: { selectedElementIds: prevSel, selectedGroupIds: {} } });
    return;
  }

  const nextSel: Record<string, boolean> = {};
  pickIds.forEach((id) => (nextSel[id] = true));
  api.updateScene({
    appState: {
      selectedElementIds: nextSel,
      selectedGroupIds: groupId ? { [groupId]: true } : {}
    }
  });
}

function locateElements(ids: string[], scene: NbElement[]): void {
  if (!api) return;
  const targets = scene.filter((e) => ids.includes(e.id));
  if (!targets.length) return;
  const nextSel: Record<string, boolean> = {};
  targets.forEach((t) => {
    if (!isLayerHidden(t)) nextSel[t.id] = true;
  });
  if (Object.keys(nextSel).length) api.updateScene({ appState: { selectedElementIds: nextSel } });
  api.scrollToContent(targets, { fitToViewport: false, animate: true });
}

function renderTreeNodes(
  nodes: TreeNode[],
  depth: number,
  listEl: HTMLElement,
  scene: NbElement[],
  selMap: Record<string, boolean>,
  files: Record<string, any>,
  flatOrder: string[][]
): void {
  for (const node of nodes) {
    const isFrame = node.kind === 'frame';
    const isGroup = node.kind === 'group';
    const isItem = node.kind === 'item';

    const rowKey = isFrame ? 'f:' + node.el.id : isGroup ? 'g:' + node.groupId : 'i:' + node.el.id;
    const isCollapsed = (isFrame || isGroup) && collapsedContainers.has(rowKey) && !searchQuery.trim();
    const memberEls = scene.filter((x) => node.memberIds.includes(x.id));
    const isStudent = isStudentRole();
    const editable = memberEls.length > 0 && memberEls.every((x) => canStudentEditElement(x));
    const allHidden = memberEls.length > 0 && memberEls.every((x) => isLayerHidden(x));
    const allStudentHidden =
      classroomRuntime.role === 'teacher' &&
      memberEls.length > 0 &&
      memberEls.every((x) => isHiddenForStudents(x));
    const allLocked = memberEls.length > 0 && memberEls.every((x) => x.locked);
    const anyAnim = memberEls.some((x) => animOf(x));
    const isSelected = isItem
      ? !!selMap[node.el.id]
      : isFrame
      ? !!selMap[node.el.id]
      : node.memberIds.length > 0 && node.memberIds.every((id) => selMap[id]);
    const partialSelected = !isSelected && (isFrame || isGroup) && node.memberIds.some((id) => selMap[id]);

    const row = el('div', {
      class:
        'nb-layer' +
        (isFrame ? ' is-frame' : isGroup ? ' is-group' : '') +
        (isSelected ? ' sel' : partialSelected ? ' part-sel' : '') +
        (allHidden ? ' is-hidden' : '') +
        (allStudentHidden ? ' is-student-hidden' : '') +
        (allLocked ? ' is-locked' : ''),
      draggable: !isStudent || editable ? 'true' : 'false',
      style: `--depth:${depth}`
    });

    // Tree indent / chevron
    if (isFrame || isGroup) {
      const chev = el(
        'button',
        { class: 'nb-lyr-chev' + (isCollapsed ? ' collapsed' : ''), 'data-tip': isCollapsed ? 'توسيع' : 'طي' },
        ic('chevronDown', 13)
      );
      chev.onclick = (ev) => {
        ev.stopPropagation();
        if (collapsedContainers.has(rowKey)) collapsedContainers.delete(rowKey);
        else collapsedContainers.add(rowKey);
        hooks.rebuild('layers', true);
      };
      row.appendChild(chev);
    } else {
      row.appendChild(el('span', { class: 'nb-lyr-pad' }));
    }

    // Visual preview icon / thumb
    if (isFrame) {
      row.appendChild(el('span', { class: 'nb-lyr-thumb frame' }, ic('frame', 14)));
    } else if (isGroup) {
      row.appendChild(el('span', { class: 'nb-lyr-thumb group' }, ic('group', 14)));
    } else {
      row.appendChild(makeLayerThumb(node.el, files));
    }

    // Name label (double-click to rename inline)
    const displayName = isFrame
      ? layerName(node.el)
      : isGroup
      ? node.name
      : layerName(node.el, node.boundText);
    const nm = el('span', { class: 'nm', title: displayName }, esc(displayName));
    nm.ondblclick = (ev) => {
      ev.stopPropagation();
      if (!api || (isStudent && !editable)) return;
      if (isGroup) {
        startInlineRename(nm, node.name, (next) => {
          api!.updateScene({
            elements: api!.getSceneElements().map((x) => {
              if (!node.memberIds.includes(x.id)) return x;
              const prevNames = { ...((x.customData && x.customData.nbGroupNames) || {}) };
              if (next) prevNames[node.groupId] = next;
              else delete prevNames[node.groupId];
              return bump({ ...x, customData: { ...(x.customData || {}), nbGroupNames: prevNames } });
            }),
            commitToHistory: true
          });
        });
      } else {
        const target = node.el;
        startInlineRename(nm, displayName, (next) => {
          api!.updateScene({
            elements: api!.getSceneElements().map((x) => {
              if (x.id !== target.id) return x;
              if (x.type === 'frame' || x.type === 'magicframe') {
                return bump({ ...x, name: next || 'إطار' });
              }
              const cd = { ...(x.customData || {}) };
              if (next) cd.nbName = next;
              else delete cd.nbName;
              return bump({ ...x, customData: Object.keys(cd).length ? cd : undefined });
            }),
            commitToHistory: true
          });
        });
      }
    };
    row.appendChild(nm);

    // Subtle child count for frames/groups (zero pill!)
    if ((isFrame || isGroup) && node.children.length > 0) {
      row.appendChild(el('span', { class: 'nb-lyr-cnt' }, String(node.children.length)));
    }
    if (anyAnim) {
      row.appendChild(el('span', { class: 'nb-anim-badge', 'data-tip': 'حركة الحدود مفعّلة' }, ic('pulse', 12)));
    }
    if (allStudentHidden) {
      row.appendChild(
        el(
          'span',
          { class: 'nb-hidden-students-badge', 'data-tip': 'مخفي عن الطلاب (يظهر للمعلم فقط)' },
          'مخفي'
        )
      );
    }

    // Row actions (locate, edit MD, student isolation, visibility, lock, delete)
    const acts = el('span', { class: 'acts' });
    const addAct = (icon: string, tip: string, fn: () => void, cls = '') => {
      const b = el('button', { 'data-tip': tip, class: cls }, ic(icon, 13));
      b.onclick = (ev) => {
        ev.stopPropagation();
        fn();
      };
      acts.appendChild(b);
    };

    if (isItem && node.el.link && node.el.link.startsWith('nboard://md/') && (!isStudent || (editable && isToolAllowed('ai')))) {
      addAct('edit', 'تحرير Markdown', () => hooks.openMdEditor(node.el.link!.slice(12)));
    }
    addAct('scan', 'الانتقال إلى العنصر', () => locateElements(node.memberIds, scene));
    if (classroomRuntime.role === 'teacher') {
      addAct(
        allStudentHidden ? 'eyeOff' : 'eye',
        allStudentHidden ? 'إظهار للطلاب' : 'إخفاء عن الطلاب',
        () => hooks.toggleHideForStudents(node.memberIds),
        'student-hide-btn' + (allStudentHidden ? ' stay-on' : '')
      );
    }
    if (!isStudent || editable) {
      addAct(
        allHidden ? 'eyeOff' : 'eye',
        allHidden ? 'إظهار محلي' : 'إخفاء محلي',
        () => toggleHiddenForIds(node.memberIds),
        allHidden ? 'stay-on hidden-ic' : ''
      );
      addAct(
        allLocked ? 'lock' : 'unlock',
        allLocked ? 'فتح القفل' : 'قفل',
        () => toggleLockForIds(node.memberIds),
        allLocked ? 'stay-on locked' : ''
      );
      addAct('trash', 'حذف', () => deleteIds(node.memberIds), 'danger');
    }
    row.appendChild(acts);

    // Click to select
    const clickTargetIds = isFrame ? [node.el.id] : node.memberIds;
    row.onclick = (ev) => selectFromLayerRow(ev, clickTargetIds, flatOrder, scene, isGroup ? node.groupId : undefined);

    // Drag & Drop reordering
    const primaryTargetId = isFrame || isItem ? node.el.id : node.memberIds[node.memberIds.length - 1];
    const rowFrameId = isFrame ? node.el.id : isGroup ? node.frameId : node.el.frameId || null;

    row.addEventListener('dragstart', (ev) => {
      if (isStudent && !editable) {
        ev.preventDefault();
        return;
      }
      const selIds = Object.keys(selMap);
      const dragIds =
        !isFrame && selIds.length > 1 && node.memberIds.some((id) => selMap[id]) ? selIds : node.memberIds;
      dragPayload = {
        ids: dragIds,
        kind: isFrame ? 'frame' : isGroup ? 'group' : 'item'
      };
      row.classList.add('dragging');
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', dragIds[0] || '');
      }
    });

    row.addEventListener('dragend', () => {
      dragPayload = null;
      row.classList.remove('dragging');
      listEl.querySelectorAll('.nb-layer').forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
    });

    row.addEventListener('dragover', (ev) => {
      if (!dragPayload || dragPayload.ids.some((id) => node.memberIds.includes(id))) return;
      if (isStudent && !editableSetFromIds(dragPayload.ids, scene).size) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      const rect = row.getBoundingClientRect();
      const rel = (ev.clientY - rect.top) / Math.max(1, rect.height);
      row.classList.remove('drop-before', 'drop-after', 'drop-into');
      if (isFrame && dragPayload.kind !== 'frame' && (!isStudent || editable) && rel > 0.28 && rel < 0.72) {
        row.classList.add('drop-into');
      } else if (rel < 0.5) {
        row.classList.add('drop-before');
      } else {
        row.classList.add('drop-after');
      }
    });

    row.addEventListener('dragleave', () => {
      row.classList.remove('drop-before', 'drop-after', 'drop-into');
    });

    row.addEventListener('drop', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const pos: 'before' | 'after' | 'into' = row.classList.contains('drop-into')
        ? 'into'
        : row.classList.contains('drop-before')
        ? 'before'
        : 'after';
      row.classList.remove('drop-before', 'drop-after', 'drop-into');
      if (!dragPayload || !primaryTargetId) return;
      const targetFid = pos === 'into' ? node.kind === 'frame' ? node.el.id : null : isFrame ? null : rowFrameId;
      reorderByDrop(dragPayload.ids, primaryTargetId, pos, targetFid);
      dragPayload = null;
    });

    listEl.appendChild(row);

    if ((isFrame || isGroup) && !isCollapsed && node.children.length > 0) {
      renderTreeNodes(node.children, depth + 1, listEl, scene, selMap, files, flatOrder);
    }
  }
}

export function buildLayers(body: HTMLElement, listOnly?: boolean): void {
  let list = body.querySelector<HTMLElement>('.nb-layer-list');
  let selBar = body.querySelector<HTMLElement>('.nb-layers-selbar');

  if (!listOnly || !list) {
    body.innerHTML = '';

    // 1. Top Search & Clean Stats Bar
    const top = el('div', { class: 'nb-layers-top' });
    const searchWrap = el('div', { class: 'nb-search' }, ic('search', 14));
    const inp = el('input', {
      class: 'nb-input',
      placeholder: 'بحث في الطبقات…',
      value: searchQuery
    }) as HTMLInputElement;
    const clearBtn = el('button', { class: 'nb-search-clr', 'data-tip': 'مسح البحث', style: searchQuery ? '' : 'display:none' }, ic('x', 12));
    inp.oninput = () => {
      searchQuery = inp.value;
      clearBtn.style.display = searchQuery ? '' : 'none';
      hooks.rebuild('layers', true);
    };
    clearBtn.onclick = () => {
      searchQuery = '';
      inp.value = '';
      clearBtn.style.display = 'none';
      hooks.rebuild('layers', true);
      inp.focus();
    };
    searchWrap.append(inp, clearBtn);

    const countSpan = el('span', { class: 'nb-lyr-total', id: 'nb-layer-count' }, '0');
    const unhideBtn = el(
      'button',
      { class: 'nb-hbtn', id: 'nb-layers-unhide', 'data-tip': 'إظهار جميع الطبقات المخفية', style: 'display:none' },
      ic('eye', 14)
    );
    unhideBtn.onclick = unhideAllLayers;

    const collapseToggle = el(
      'button',
      { class: 'nb-hbtn', id: 'nb-layers-collapse-all', 'data-tip': 'طي / توسيع المجموعات والإطارات' },
      ic('layers', 14)
    );
    collapseToggle.onclick = () => {
      if (collapsedContainers.size > 0) collapsedContainers.clear();
      else {
        const scene = liveScene();
        scene.forEach((e) => {
          if (e.type === 'frame' || e.type === 'magicframe') collapsedContainers.add('f:' + e.id);
          (e.groupIds || []).forEach((g) => collapsedContainers.add('g:' + g));
        });
      }
      hooks.rebuild('layers', true);
    };

    top.append(searchWrap, countSpan, unhideBtn, collapseToggle);

    // 2. Interactive Filter Tabs
    const filters = el('div', { class: 'nb-layers-filters', id: 'nb-layers-filters' });
    const filterDefs: [LayerFilterKind, string][] = [
      ['all', 'الكل'],
      ['frames', 'إطارات'],
      ['shapes', 'أشكال'],
      ['text', 'نصوص'],
      ['media', 'وسائط']
    ];
    filterDefs.forEach(([k, label]) => {
      const b = el('button', { class: filterKind === k ? 'on' : '', 'data-f': k }, label);
      b.onclick = () => {
        filterKind = k;
        filters.querySelectorAll('button').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.f === k));
        hooks.rebuild('layers', true);
      };
      filters.appendChild(b);
    });

    list = el('div', { class: 'nb-layer-list' });
    selBar = el('div', { class: 'nb-layers-selbar' });
    body.append(top, filters, list, selBar);
  }

  const prevScroll = list.scrollTop;
  const scene = liveScene();
  const files = api ? api.getFiles() : {};
  const selMap = (api ? api.getAppState().selectedElementIds : lastAppState?.selectedElementIds) || {};
  const { tree, visibleCount, hiddenCount, flatSelectableOrder } = buildLayerTree(scene);

  const cntEl = $('#nb-layer-count');
  if (cntEl) cntEl.textContent = `${visibleCount}`;

  const isStudent = isStudentRole();
  const editableHiddenCount = scene.filter(
    (e) => !(e.type === 'text' && e.containerId) && isLayerHidden(e) && (!isStudent || canStudentEditElement(e))
  ).length;
  const unhideBtn = $('#nb-layers-unhide');
  if (unhideBtn) {
    unhideBtn.style.display = editableHiddenCount > 0 ? '' : 'none';
    unhideBtn.setAttribute('data-tip', `إظهار ${editableHiddenCount} عنصر مخفي`);
  }

  list.innerHTML = '';

  if (!visibleCount) {
    const empty = el('div', { class: 'nb-empty', style: 'padding:36px 14px' });
    empty.innerHTML = `${ic('layers', 28)}<span>السبورة فارغة${lastAppState?.viewModeEnabled ? '' : ' — ابدأ بإضافة عنصر'}</span>`;
    const quick = el('div', { class: 'nb-empty-acts' });
    if (!lastAppState?.viewModeEnabled && isToolAllowed('rectangle')) {
      const addRect = el('button', { class: 'nb-btn', style: 'height:28px;padding:0 10px;font-size:11.5px' }, ic('square', 13) + '<span>مستطيل</span>');
      addRect.onclick = () => api?.setActiveTool({ type: 'rectangle' });
      quick.appendChild(addRect);
    }
    if (!lastAppState?.viewModeEnabled && isToolAllowed('text')) {
      const addText = el('button', { class: 'nb-btn', style: 'height:28px;padding:0 10px;font-size:11.5px' }, ic('text', 13) + '<span>نص</span>');
      addText.onclick = () => api?.setActiveTool({ type: 'text' });
      quick.appendChild(addText);
    }
    if (quick.children.length) empty.appendChild(quick);
    list.appendChild(empty);
  } else if (!tree.length) {
    const empty = el('div', { class: 'nb-empty', style: 'padding:32px 14px' });
    empty.innerHTML = `${ic('search', 24)}<span>لا توجد طبقات تطابق التصفية الحالية</span>`;
    const clr = el('button', { class: 'nb-btn', style: 'height:28px;padding:0 12px;font-size:11.5px' }, 'عرض الكل');
    clr.onclick = () => {
      searchQuery = '';
      filterKind = 'all';
      hooks.rebuild('layers');
    };
    empty.appendChild(clr);
    list.appendChild(empty);
  } else {
    renderTreeNodes(tree, 0, list, scene, selMap, files, flatSelectableOrder);
  }

  list.scrollTop = prevScroll;

  // 3. Multi-selection batch bar
  if (selBar) {
    const selEls = scene.filter((e) => selMap[e.id] && !(e.type === 'text' && e.containerId));
    const selIds = selEls.map((e) => e.id);
    if (!selIds.length) {
      selBar.classList.remove('show');
      selBar.innerHTML = '';
    } else {
      const allEditable = selEls.length > 0 && selEls.every((e) => canStudentEditElement(e));
      selBar.classList.add('show');
      if (isStudent && !allEditable) {
        selBar.innerHTML = `<span class="nb-selbar-lbl">محدد: <b>${selIds.length}</b> · عناصر محمية للمعلم</span>`;
      } else {
        selBar.innerHTML = `<span class="nb-selbar-lbl">محدد: <b>${selIds.length}</b></span>`;
        const btns = el('div', { class: 'nb-selbar-acts' });
        const addSBtn = (icon: string, tip: string, fn: () => void, cls = '') => {
          const b = el('button', { 'data-tip': tip, class: cls }, ic(icon, 14));
          b.onclick = fn;
          btns.appendChild(b);
        };
        addSBtn('toFront', 'إحضار للأمام تماماً', () => zMoveIds(selIds, 'front'));
        addSBtn('up', 'رفع طبقة', () => zMoveIds(selIds, 'up'));
        addSBtn('down', 'خفض طبقة', () => zMoveIds(selIds, 'down'));
        addSBtn('toBack', 'إرسال للخلف تماماً', () => zMoveIds(selIds, 'back'));
        const nonFrameSel = selEls.filter((e) => e.type !== 'frame' && e.type !== 'magicframe');
        if (nonFrameSel.length >= 2) {
          addSBtn('group', 'تجميع المحدد', groupSelectedFromLayers);
        }
        if (selEls.some((e) => e.groupIds && e.groupIds.length)) {
          addSBtn('ungroup', 'فك التجميع', () => ungroupIds(selIds));
        }
        if (classroomRuntime.role === 'teacher') {
          const anyStuVisible = selEls.some((e) => !isHiddenForStudents(e));
          addSBtn(
            'eyeOff',
            anyStuVisible ? 'إخفاء المحدد عن الطلاب' : 'إظهار المحدد للطلاب',
            () => hooks.toggleHideForStudents(selIds),
            anyStuVisible ? 'student-hide-btn' : 'student-hide-btn active'
          );
        }
        addSBtn('eye', 'إخفاء / إظهار محلي', () => toggleHiddenForIds(selIds));
        addSBtn('lock', 'قفل / فتح القفل', () => toggleLockForIds(selIds));
        addSBtn('duplicate', 'تكرار المحدد', () => duplicateIds(selIds));
        addSBtn('trash', 'حذف المحدد', () => deleteIds(selIds), 'danger');
        selBar.appendChild(btns);
      }
    }
  }
}

export function getLayerCenter(e: NbElement): { x: number; y: number } {
  const b = elBox(e);
  return { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 };
}
