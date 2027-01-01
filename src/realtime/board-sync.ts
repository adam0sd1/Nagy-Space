import type { RealtimeChannel } from '@supabase/supabase-js';
import type { BoardEngineController } from '../core/board-engine';
import { toast } from '../core/dom';
import { applyFonts } from '../core/fonts';
import { applyBg, bump } from '../core/scene';
import { api, hooks, registerHooks, setClassroomRuntime } from '../core/state';
import { htmlReg, mdReg, saveRegs, saveUi, setHtmlReg, setMdReg, uiPrefs } from '../core/storage';
import { clearAnimNodes } from '../features/border-dynamics';
import { clearEmbedLayers } from '../features/embed-layers';
import { isHiddenForStudents } from '../features/layers-panel';
import { fetchSnapshotFileText } from '../lib/classroom-helpers';
import { BOARD_ASSETS_BUCKET, supabase } from '../lib/supabase.js';
import { awardAuto } from '../lib/gamification.js';
import type { NbAppState, NbElement } from '../types/board';
import type { EffectivePermissions } from './permissions';

export interface PresencePeer {
  userId: string;
  name: string;
  role: 'teacher' | 'student';
  color: string;
  joinedAt: number;
}

export interface RemoteCursorState {
  userId: string;
  name: string;
  role: 'teacher' | 'student';
  color: string;
  x: number;
  y: number;
  tool: string;
  pointerDown: boolean;
  updatedAt: number;
}

interface RemoteLaserTrail {
  strokeId: string;
  userId: string;
  color: string;
  points: Array<[number, number]>;
  finishedAt: number | null;
  updatedAt: number;
}

export interface FileRefMeta {
  fileId: string;
  storagePath: string;
  mimeType: string;
  created?: number;
  lastRetrieved?: number;
}

export interface ViewportState {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface StudentBoardSnapshot {
  dataUrl: string;
  capturedAt: number;
  viewport: ViewportState;
  width: number;
  height: number;
  activeTool: string;
  followTeacher: boolean;
}

export interface BoardSyncOptions {
  sessionId: string;
  teacherId?: string;
  roomCode: string;
  userId: string;
  userName: string;
  role: 'teacher' | 'student';
  hostEl: HTMLElement;
  boardController: BoardEngineController;
  initialPermissions: EffectivePermissions;
  onPresenceChange?: (peers: PresencePeer[]) => void;
  onSyncStatusChange?: (status: 'connecting' | 'connected' | 'reconnecting' | 'offline') => void;
  onFollowViewportApplied?: (active: boolean, teacherName?: string) => void;
  onPolicySync?: (patch: { lockTeacherElements?: boolean }) => void;
}

export interface BoardSyncController {
  handleLocalChange: (elements: NbElement[], appState: NbAppState, files: Record<string, any>) => void;
  updatePermissions: (next: EffectivePermissions) => void;
  toggleHideForStudents: (rawIds: string[]) => Promise<void>;
  broadcastViewportNow: () => void;
  broadcastPolicyPatch: (patch: { lockTeacherElements?: boolean }) => void;
  requestStudentBoardSnapshot: (studentId: string) => Promise<StudentBoardSnapshot>;
  saveSnapshot: (reason?: 'manual' | 'end') => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  getChannel: () => RealtimeChannel | null;
  getSessionId: () => string;
  destroy: () => void;
}

const PEER_COLORS = ['#7aa2ff', '#5fd4a0', '#f2c25b', '#ff8f8f', '#c49bff', '#3bc9db', '#ffae5c'];

function colorForUser(userId: string, role: 'teacher' | 'student'): string {
  if (role === 'teacher') return '#f2c25b';
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return PEER_COLORS[Math.abs(hash) % PEER_COLORS.length];
}

function elementSignature(e: NbElement): string {
  const hiddenStu = e.customData?.nbHiddenForStudents ? '1' : '0';
  const hiddenLoc = e.customData?.nbHidden ? '1' : '0';
  return `${e.version}:${e.versionNonce ?? 0}:${e.isDeleted ? 1 : 0}:${hiddenStu}:${hiddenLoc}`;
}

function extractRegistryKeys(elements: NbElement[]): { mdKeys: string[]; htmlKeys: string[] } {
  const mdKeys = new Set<string>();
  const htmlKeys = new Set<string>();
  for (const e of elements) {
    if (e.isDeleted || !e.link) continue;
    if (e.link.startsWith('nboard://md/')) mdKeys.add(e.link.slice(12));
    else if (e.link.startsWith('nboard://html/')) htmlKeys.add(e.link.slice(14));
  }
  return { mdKeys: Array.from(mdKeys), htmlKeys: Array.from(htmlKeys) };
}

function expandWithBoundAndFrame(ids: Iterable<string>, scene: NbElement[]): Set<string> {
  const out = new Set<string>(ids);
  for (const e of scene) {
    if (e.containerId && out.has(e.containerId)) out.add(e.id);
    if (e.frameId && out.has(e.frameId)) out.add(e.id);
  }
  for (const e of scene) {
    if (e.containerId && out.has(e.containerId)) out.add(e.id);
  }
  return out;
}

function sanitizePublicScene(
  elements: NbElement[],
  mdSource: Record<string, string>,
  htmlSource: Record<string, string>
): {
  elements: NbElement[];
  md: Record<string, string>;
  html: Record<string, string>;
  hiddenIds: Set<string>;
} {
  const rawHidden = new Set<string>();
  for (const e of elements) {
    if (isHiddenForStudents(e)) rawHidden.add(e.id);
  }
  const hiddenIds = rawHidden.size ? expandWithBoundAndFrame(rawHidden, elements) : new Set<string>();
  const publicEls = elements.filter((e) => !hiddenIds.has(e.id));
  const { mdKeys, htmlKeys } = extractRegistryKeys(publicEls);

  const md: Record<string, string> = {};
  for (const k of mdKeys) {
    if (k in mdSource) md[k] = mdSource[k];
  }
  const html: Record<string, string> = {};
  for (const k of htmlKeys) {
    if (k in htmlSource) html[k] = htmlSource[k];
  }

  return { elements: publicEls, md, html, hiddenIds };
}

function shouldAcceptRemoteElement(local: NbElement | undefined, remote: NbElement): boolean {
  if (!local) return true;
  if ((remote as any)._nbForceUndo && (remote.updated ?? 0) >= (local.updated ?? 0)) {
    return true;
  }
  if (remote.version > local.version) return true;
  if (remote.version === local.version && remote.versionNonce !== local.versionNonce) {
    const rUpd = remote.updated ?? 0;
    const lUpd = local.updated ?? 0;
    if (rUpd !== lUpd) return rUpd > lUpd;
    return (remote.versionNonce ?? 0) < (local.versionNonce ?? 0);
  }
  return false;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  const header = commaIdx >= 0 ? dataUrl.slice(0, commaIdx) : '';
  const dataPart = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const mimeMatch = /^data:([^;,]+)/i.exec(header);
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  if (/;base64/i.test(header)) {
    const bstr = atob(dataPart);
    const bytes = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) bytes[i] = bstr.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  const decoded = decodeURIComponent(dataPart);
  return new Blob([new TextEncoder().encode(decoded)], { type: mime });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to decode blob'));
    reader.readAsDataURL(blob);
  });
}

function simpleHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ':' + str.length;
}

export function createBoardSyncSession(opts: BoardSyncOptions): BoardSyncController {
  const { sessionId, userId, userName, role, hostEl, boardController } = opts;
  let perms = opts.initialPermissions;
  let disposed = false;
  let channel: RealtimeChannel | null = null;
  const pendingSnapshots = new Map<string, {
    resolve: (v: StudentBoardSnapshot) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  let teacherName = role === 'teacher' ? userName : 'المعلم';

  // Sync & anti-loop tracking
  const lastSyncedSigs = new Map<string, string>();
  const lastSyncedMdHashes = new Map<string, string>();
  const lastSyncedHtmlHashes = new Map<string, string>();
  const lastPublicElementsMap = new Map<string, NbElement>();
  const hiddenFromStudentsIds = new Set<string>();

  // File tracking (Storage deduplication)
  const uploadedFileIds = new Set<string>();
  const inFlightUploads = new Set<string>();
  const downloadingFileIds = new Set<string>();
  const fileRefMap = new Map<string, FileRefMeta>();

  // Cursors, lasers & overlays
  const remoteCursors = new Map<string, RemoteCursorState>();
  const remoteLasers = new Map<string, RemoteLaserTrail>();
  let localLaserStroke: { id: string; points: Array<[number, number]>; lastSentAt: number } | null = null;
  let lastCursorSentAt = 0;
  let lastViewportSentAt = 0;
  let lastSentViewportSig = '';
  let lastSyncedPrefsSig = '';
  let lastFollowAppliedSig = '';
  let hasReceivedInitialSync = role === 'teacher';
  let pointerIsDown = false;
  let pendingOwnerStamp = false;
  let deferredOwnerTimer: ReturnType<typeof setTimeout> | null = null;
  let deltaFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let remoteQueueTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDeltaSentAt = 0;

  const localOwnerMap = new Map<string, { role: 'teacher' | 'student'; userId: string }>();
  const pendingDeltaEls = new Map<string, NbElement>();
  const queuedRemoteBatches: Array<{
    elements: NbElement[];
    md?: Record<string, string>;
    html?: Record<string, string>;
    replaceFull: boolean;
  }> = [];

  // Student draw engagement batching (1 flush/min)
  let pendingDrawEdits = 0;
  let engagementTimer: ReturnType<typeof setInterval> | null = null;

  function isUserActivelyDrawing(st?: NbAppState | null): boolean {
    const app = st || (api ? api.getAppState() : null);
    if (!app) return pointerIsDown;
    return Boolean(
      pointerIsDown ||
        (app as any).newElement ||
        (app as any).draggingElement ||
        (app as any).resizingElement ||
        (app as any).selectionElement ||
        (app as any).multiElement ||
        (app as any).pendingImageElementId ||
        app.editingLinearElement
    );
  }

  function stampElementOwner(e: NbElement): NbElement {
    if (e.customData?.nbOwnerRole) return e;
    const owner = localOwnerMap.get(e.id) || { role, userId };
    return {
      ...e,
      customData: {
        ...(e.customData || {}),
        nbOwnerRole: owner.role,
        nbOwnerId: owner.userId
      }
    };
  }

  // Overlay DOM for live cursors, remote lasers, and teacher hidden-element visual frames
  const overlayEl = document.createElement('div');
  overlayEl.id = 'nb-collab-overlay';
  overlayEl.innerHTML = `<svg class="nb-collab-svg" aria-hidden="true"></svg><div class="nb-cursors-layer" aria-hidden="true"></div>`;
  hostEl.appendChild(overlayEl);
  const svgOverlay = overlayEl.querySelector('svg.nb-collab-svg') as SVGSVGElement;
  const cursorsLayer = overlayEl.querySelector('.nb-cursors-layer') as HTMLDivElement;

  let overlayRaf: number | null = null;

  const myColor = colorForUser(userId, role);

  setClassroomRuntime({
    role,
    userId,
    sessionId,
    lockTeacherElements: perms.lockTeacherElements
  });

  function currentAppState(): NbAppState {
    if (api) return api.getAppState();
    return {
      activeTool: { type: 'selection' },
      selectedElementIds: {},
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
      width: window.innerWidth,
      height: window.innerHeight
    };
  }

  function renderOverlayNow(): void {
    overlayRaf = null;
    if (disposed) return;
    const st = currentAppState();
    const zoom = st.zoom?.value || 1;
    const scrollX = st.scrollX || 0;
    const scrollY = st.scrollY || 0;
    const offsetLeft = st.offsetLeft || 0;
    const offsetTop = st.offsetTop || 0;
    const now = Date.now();

    // 1. Prune stale cursors (> 6s) and finished lasers (> 1.4s)
    for (const [uid, c] of remoteCursors) {
      if (now - c.updatedAt > 6500) remoteCursors.delete(uid);
    }
    for (const [sid, tr] of remoteLasers) {
      if (tr.finishedAt && now - tr.finishedAt > 1400) remoteLasers.delete(sid);
      else if (now - tr.updatedAt > 8000) remoteLasers.delete(sid);
    }

    // 2. Render remote cursors
    cursorsLayer.innerHTML = '';
    for (const c of remoteCursors.values()) {
      const sx = (c.x + scrollX) * zoom + offsetLeft;
      const sy = (c.y + scrollY) * zoom + offsetTop;
      if (sx < -80 || sy < -80 || sx > window.innerWidth + 80 || sy > window.innerHeight + 80) continue;

      const node = document.createElement('div');
      node.className = 'nb-remote-cursor' + (c.role === 'teacher' ? ' is-teacher' : '') + (c.pointerDown ? ' is-down' : '');
      node.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
      node.style.setProperty('--cur-col', c.color);
      node.innerHTML =
        `<svg class="nb-cur-arrow" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">` +
        `<path d="M4.2 3.4a.7.7 0 0 1 .9-.7l14.6 5.8a.7.7 0 0 1-.1 1.32l-5.65 1.48a1.5 1.5 0 0 0-1.08 1.08l-1.48 5.65a.7.7 0 0 1-1.32.1Z"/>` +
        `</svg>` +
        `<span class="nb-cur-tag"><b></b>${c.role === 'teacher' ? ' <em>معلم</em>' : ''}</span>`;
      const nameEl = node.querySelector('b');
      if (nameEl) nameEl.textContent = c.name;
      cursorsLayer.appendChild(node);
    }

    // 3. Render SVG laser trails + Teacher hidden element outlines
    svgOverlay.setAttribute('viewBox', `0 0 ${window.innerWidth} ${window.innerHeight}`);
    svgOverlay.setAttribute('width', String(window.innerWidth));
    svgOverlay.setAttribute('height', String(window.innerHeight));

    const svgParts: string[] = [];

    for (const tr of remoteLasers.values()) {
      if (tr.points.length < 2) continue;
      const alpha = tr.finishedAt ? Math.max(0, 1 - (now - tr.finishedAt) / 1400) : 0.92;
      if (alpha <= 0.02) continue;
      const d = tr.points
        .map(([px, py], idx) => {
          const sx = (px + scrollX) * zoom + offsetLeft;
          const sy = (py + scrollY) * zoom + offsetTop;
          return `${idx === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`;
        })
        .join(' ');
      svgParts.push(
        `<path d="${d}" fill="none" stroke="${tr.color}" stroke-opacity="${(alpha * 0.35).toFixed(2)}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`,
        `<path d="${d}" fill="none" stroke="${tr.color}" stroke-opacity="${alpha.toFixed(2)}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }

    if (role === 'teacher' && api) {
      const scene = api.getSceneElements();
      for (const elItem of scene) {
        if (elItem.isDeleted || !isHiddenForStudents(elItem)) continue;
        if (elItem.type === 'text' && elItem.containerId) continue;
        const sx = (elItem.x + scrollX) * zoom + offsetLeft;
        const sy = (elItem.y + scrollY) * zoom + offsetTop;
        const sw = Math.max(12, Math.abs(elItem.width || 0) * zoom);
        const sh = Math.max(12, Math.abs(elItem.height || 0) * zoom);
        if (sx + sw < -40 || sy + sh < -40 || sx > window.innerWidth + 40 || sy > window.innerHeight + 40) continue;

        const cx = sx + sw / 2;
        const cy = sy + sh / 2;
        const rot = elItem.angle ? ` transform="rotate(${((elItem.angle * 180) / Math.PI).toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})"` : '';
        svgParts.push(
          `<g${rot}>` +
            `<rect x="${(sx - 4).toFixed(1)}" y="${(sy - 4).toFixed(1)}" width="${(sw + 8).toFixed(1)}" height="${(sh + 8).toFixed(1)}" rx="6" fill="rgba(242,194,91,0.04)" stroke="#f2c25b" stroke-width="1.5" stroke-dasharray="5 4" stroke-opacity="0.85"/>` +
            `<rect x="${(sx - 4).toFixed(1)}" y="${Math.max(4, sy - 22).toFixed(1)}" width="86" height="16" rx="4" fill="rgba(22,25,34,0.92)" stroke="rgba(242,194,91,0.55)" stroke-width="1"/>` +
            `<text x="${(sx + 39).toFixed(1)}" y="${Math.max(15, sy - 10).toFixed(1)}" text-anchor="middle" fill="#f2c25b" font-size="9.5" font-weight="700" font-family="Tajawal, sans-serif">مخفي عن الطلاب</text>` +
          `</g>`
        );
      }
    }

    svgOverlay.innerHTML = svgParts.join('');

    if (remoteLasers.size > 0) {
      scheduleOverlayRender();
    }
  }

  function scheduleOverlayRender(): void {
    if (disposed || overlayRaf !== null) return;
    overlayRaf = requestAnimationFrame(renderOverlayNow);
  }

  // Record last known public state for teacher-element locking
  function snapshotPublicElements(elements: NbElement[]): void {
    for (const e of elements) {
      if (isHiddenForStudents(e)) continue;
      lastPublicElementsMap.set(e.id, JSON.parse(JSON.stringify(e)));
    }
  }

  async function uploadPublicFilesIfNeeded(elements: NbElement[], files: Record<string, any>): Promise<void> {
    if (!supabase || !files) return;
    const publicFileIds = new Set<string>();
    for (const e of elements) {
      if (!e.isDeleted && !isHiddenForStudents(e) && e.fileId) {
        publicFileIds.add(e.fileId);
      }
    }

    for (const fileId of publicFileIds) {
      if (uploadedFileIds.has(fileId) || inFlightUploads.has(fileId) || fileRefMap.has(fileId)) continue;
      const f = files[fileId];
      if (!f || !f.dataURL) continue;

      inFlightUploads.add(fileId);
      try {
        const blob = dataUrlToBlob(f.dataURL);
        // Strictly matches schema.sql RLS folder pattern: <session_id>/<uploader_user_id>/<filename>
        const storagePath = `${sessionId}/${userId}/${fileId}`;
        const primaryType = f.mimeType || blob.type || 'application/octet-stream';
        let { error } = await supabase.storage.from(BOARD_ASSETS_BUCKET).upload(storagePath, blob, {
          contentType: primaryType,
          upsert: true
        });
        if (error && primaryType !== 'application/octet-stream') {
          const retryRes = await supabase.storage.from(BOARD_ASSETS_BUCKET).upload(storagePath, blob, {
            contentType: 'application/octet-stream',
            upsert: true
          });
          error = retryRes.error;
        }
        if (!error) {
          uploadedFileIds.add(fileId);
          const ref: FileRefMeta = {
            fileId,
            storagePath,
            mimeType: f.mimeType || blob.type || 'image/png',
            created: f.created || Date.now(),
            lastRetrieved: Date.now()
          };
          fileRefMap.set(fileId, ref);
          channel?.send({
            type: 'broadcast',
            event: 'file-ref',
            payload: { senderId: userId, ref }
          });
        }
      } catch {
        // Non-fatal: retry next change if transient
      } finally {
        inFlightUploads.delete(fileId);
      }
    }
  }

  async function downloadAndAddRemoteFiles(refs: FileRefMeta[]): Promise<void> {
    if (!supabase || !api || !refs.length) return;
    const existingFiles = api.getFiles() || {};
    const toAdd: any[] = [];

    for (const ref of refs) {
      if (!ref?.fileId || !ref.storagePath) continue;
      fileRefMap.set(ref.fileId, ref);
      if (existingFiles[ref.fileId]?.dataURL || downloadingFileIds.has(ref.fileId)) continue;
      downloadingFileIds.add(ref.fileId);
      try {
        const { data, error } = await supabase.storage.from(BOARD_ASSETS_BUCKET).download(ref.storagePath);
        if (error || !data) continue;
        const dataURL = await blobToDataUrl(data);
        toAdd.push({
          id: ref.fileId,
          dataURL,
          mimeType: ref.mimeType || data.type || 'image/png',
          created: ref.created || Date.now(),
          lastRetrieved: ref.lastRetrieved || Date.now()
        });
      } catch {
        // Ignore single file error
      } finally {
        downloadingFileIds.delete(ref.fileId);
      }
    }

    if (toAdd.length && api && !disposed) {
      api.addFiles(toAdd);
    }
  }

  function applyRemoteElements(
    incomingElements: NbElement[],
    incomingMd?: Record<string, string>,
    incomingHtml?: Record<string, string>,
    replaceFullScene = false
  ): void {
    if (disposed || !api) return;

    // Never call updateScene({ elements }) while user is mid-stroke/dragging (prevents Excalidraw drag abort)
    if (isUserActivelyDrawing()) {
      queuedRemoteBatches.push({
        elements: incomingElements,
        md: incomingMd,
        html: incomingHtml,
        replaceFull: replaceFullScene
      });
      if (!remoteQueueTimer) {
        remoteQueueTimer = setTimeout(() => {
          remoteQueueTimer = null;
          flushQueuedRemoteBatches();
        }, 80);
      }
      return;
    }

    if (replaceFullScene && role === 'student') {
      let unhidAny = false;
      for (const e of incomingElements) {
        if (!isHiddenForStudents(e) && hiddenFromStudentsIds.delete(e.id)) {
          unhidAny = true;
        }
      }
      if (unhidAny) {
        boardController.setHiddenElementIds(hiddenFromStudentsIds);
      }
    }

    // Anti-cheat defensive filter: students NEVER accept elements flagged nbHiddenForStudents
    const safeIncoming =
      role === 'student'
        ? incomingElements.filter((e) => !isHiddenForStudents(e) && !hiddenFromStudentsIds.has(e.id))
        : incomingElements;

    let regsChanged = false;
    if (incomingMd && typeof incomingMd === 'object') {
      const nextMd = { ...mdReg };
      for (const [k, v] of Object.entries(incomingMd)) {
        if (typeof v === 'string' && nextMd[k] !== v) {
          nextMd[k] = v;
          lastSyncedMdHashes.set(k, simpleHash(v));
          regsChanged = true;
        }
      }
      if (regsChanged) setMdReg(nextMd);
    }
    if (incomingHtml && typeof incomingHtml === 'object') {
      const nextHtml = { ...htmlReg };
      for (const [k, v] of Object.entries(incomingHtml)) {
        if (typeof v === 'string' && nextHtml[k] !== v) {
          nextHtml[k] = v;
          lastSyncedHtmlHashes.set(k, simpleHash(v));
          regsChanged = true;
        }
      }
      if (regsChanged) setHtmlReg(nextHtml);
    }

    const current = api.getSceneElements();
    const st = api.getAppState();
    const activeEditId = st.editingElement?.id || null;
    const localMap = new Map(current.map((e) => [e.id, e]));

    let nextElements: NbElement[];
    let changed = false;

    if (replaceFullScene) {
      const mergedMap = new Map<string, NbElement>();
      // Keep teacher's hidden elements untouched if teacher receives anything
      if (role === 'teacher') {
        for (const elItem of current) {
          if (isHiddenForStudents(elItem)) mergedMap.set(elItem.id, elItem);
        }
      }
      for (const remote of safeIncoming) {
        const cleanRemote = { ...remote };
        delete (cleanRemote as any)._nbForceUndo;
        const local = localMap.get(cleanRemote.id);
        const chosen = local && !shouldAcceptRemoteElement(local, remote) ? local : cleanRemote;
        mergedMap.set(chosen.id, chosen);
        lastSyncedSigs.set(chosen.id, elementSignature(chosen));
      }
      nextElements = Array.from(mergedMap.values());
      changed = true;
    } else {
      const incomingMap = new Map<string, NbElement>();
      for (const r of safeIncoming) incomingMap.set(r.id, r);

      nextElements = current.map((local) => {
        const remote = incomingMap.get(local.id);
        if (!remote) return local;
        incomingMap.delete(local.id);
        if (activeEditId === local.id) return local;
        if (!shouldAcceptRemoteElement(local, remote)) return local;

        changed = true;
        const cleanRemote = { ...remote };
        delete (cleanRemote as any)._nbForceUndo;
        lastSyncedSigs.set(cleanRemote.id, elementSignature(cleanRemote));
        return cleanRemote;
      });

      for (const remote of incomingMap.values()) {
        if (role === 'student' && hiddenFromStudentsIds.has(remote.id)) continue;
        changed = true;
        const cleanRemote = { ...remote };
        delete (cleanRemote as any)._nbForceUndo;
        lastSyncedSigs.set(cleanRemote.id, elementSignature(cleanRemote));
        nextElements.push(cleanRemote);
      }
    }

    if (regsChanged) {
      // Save locally without triggering onRegsSaved echo loop
      const curHashMd = Object.keys(mdReg);
      curHashMd.forEach((k) => lastSyncedMdHashes.set(k, simpleHash(mdReg[k])));
      Object.keys(htmlReg).forEach((k) => lastSyncedHtmlHashes.set(k, simpleHash(htmlReg[k])));
    }

    if (!changed && !regsChanged) return;

    const currentFiles = api.getFiles() || {};
    const missingRefs: FileRefMeta[] = [];
    for (const elItem of safeIncoming) {
      if (!elItem.isDeleted && elItem.fileId && !currentFiles[elItem.fileId]?.dataURL) {
        const knownRef = fileRefMap.get(elItem.fileId);
        if (knownRef) missingRefs.push(knownRef);
      }
    }
    if (missingRefs.length) {
      void downloadAndAddRemoteFiles(missingRefs);
    }

    snapshotPublicElements(nextElements);
    boardController.updateRemoteScene({ elements: nextElements });
    hooks.scheduleLayers();
    hooks.schedulePropsRebuild();
    scheduleOverlayRender();
  }

  function flushQueuedRemoteBatches(): void {
    if (disposed || !api || !queuedRemoteBatches.length) return;
    if (isUserActivelyDrawing()) {
      if (!remoteQueueTimer) {
        remoteQueueTimer = setTimeout(() => {
          remoteQueueTimer = null;
          flushQueuedRemoteBatches();
        }, 80);
      }
      return;
    }
    const batch = queuedRemoteBatches.splice(0, queuedRemoteBatches.length);
    for (const item of batch) {
      applyRemoteElements(item.elements, item.md, item.html, item.replaceFull);
    }
  }

  function applyRemoteHide(elementIds: string[], mdKeys: string[] = [], htmlKeys: string[] = []): void {
    if (role !== 'student' || disposed) return;
    const hideSet = new Set(elementIds);
    hideSet.forEach((id) => hiddenFromStudentsIds.add(id));
    boardController.setHiddenElementIds(hiddenFromStudentsIds);

    let regMutated = false;
    if (mdKeys.length) {
      const nextMd = { ...mdReg };
      for (const k of mdKeys) {
        if (k in nextMd) {
          delete nextMd[k];
          lastSyncedMdHashes.delete(k);
          regMutated = true;
        }
      }
      if (regMutated) setMdReg(nextMd);
    }
    let htmlMutated = false;
    if (htmlKeys.length) {
      const nextHtml = { ...htmlReg };
      for (const k of htmlKeys) {
        if (k in nextHtml) {
          delete nextHtml[k];
          lastSyncedHtmlHashes.delete(k);
          htmlMutated = true;
        }
      }
      if (htmlMutated) setHtmlReg(nextHtml);
    }

    if (api) {
      const remaining = api.getSceneElements().filter((e) => !hideSet.has(e.id));
      hideSet.forEach((id) => {
        lastSyncedSigs.delete(id);
        lastPublicElementsMap.delete(id);
      });
      clearAnimNodes();
      clearEmbedLayers();
      boardController.updateRemoteScene({ elements: remaining });
      hooks.scheduleLayers();
      hooks.schedulePropsRebuild();
    }
  }

  function applyRemoteUnhide(elementIds: string[]): void {
    if (role !== 'student' || disposed || !elementIds.length) return;
    let changed = false;
    for (const id of elementIds) {
      if (hiddenFromStudentsIds.delete(id)) changed = true;
      lastSyncedSigs.delete(id);
      lastPublicElementsMap.delete(id);
    }
    if (changed) {
      boardController.setHiddenElementIds(hiddenFromStudentsIds);
    }
  }

  function applyRemotePrefs(bg?: string, fontMap?: Record<number, string>): void {
    let changed = false;
    if (bg && bg !== uiPrefs.bg) {
      uiPrefs.bg = bg;
      applyBg();
      changed = true;
    }
    if (fontMap && JSON.stringify(fontMap) !== JSON.stringify(uiPrefs.fontMap)) {
      uiPrefs.fontMap = Object.assign({ 1: '', 2: '', 3: '' }, fontMap);
      applyFonts(true);
      changed = true;
    }
    if (changed) {
      lastSyncedPrefsSig = `${uiPrefs.bg}|${JSON.stringify(uiPrefs.fontMap)}`;
      try {
        localStorage.setItem('nb:ui2', JSON.stringify(uiPrefs));
      } catch {}
    }
  }

  function applyTeacherViewport(vp: ViewportState, active: boolean, senderName?: string): void {
    if (role !== 'student' || disposed || !api) return;
    if (senderName) teacherName = senderName;
    opts.onFollowViewportApplied?.(active, teacherName);
    if (!active || !vp) return;

    const sig = `${vp.scrollX.toFixed(2)}:${vp.scrollY.toFixed(2)}:${vp.zoom.toFixed(4)}`;
    if (sig === lastFollowAppliedSig) return;
    lastFollowAppliedSig = sig;

    boardController.updateRemoteScene({
      appState: {
        scrollX: vp.scrollX,
        scrollY: vp.scrollY,
        zoom: { value: vp.zoom } as any
      }
    });
    scheduleOverlayRender();
  }

  async function restoreTeacherHiddenElements(): Promise<void> {
    if (role !== 'teacher' || !supabase || !api || disposed) return;
    const { data, error } = await supabase
      .from('teacher_hidden_elements')
      .select('*')
      .eq('session_id', sessionId);
    if (error || !data?.length || disposed || !api) return;

    const current = api.getSceneElements();
    const curIds = new Set(current.map((e) => e.id));
    const restoredEls: NbElement[] = [];
    const nextMd = { ...mdReg };
    const nextHtml = { ...htmlReg };
    let regsTouched = false;

    for (const row of data) {
      const elData = row.element_data as NbElement | null;
      if (elData && elData.id && !curIds.has(elData.id)) {
        const flagged: NbElement = {
          ...elData,
          customData: {
            ...(elData.customData || {}),
            nbHiddenForStudents: true,
            nbOwnerRole: 'teacher',
            nbOwnerId: userId
          }
        };
        restoredEls.push(flagged);
        lastSyncedSigs.set(flagged.id, elementSignature(flagged));
      }
      const extra = (row.extra_registry || {}) as { md?: Record<string, string>; html?: Record<string, string> };
      if (extra.md) {
        Object.assign(nextMd, extra.md);
        regsTouched = true;
      }
      if (extra.html) {
        Object.assign(nextHtml, extra.html);
        regsTouched = true;
      }
    }

    if (regsTouched) {
      setMdReg(nextMd);
      setHtmlReg(nextHtml);
    }
    if (restoredEls.length) {
      boardController.updateRemoteScene({ elements: [...current, ...restoredEls] });
      hooks.scheduleLayers();
      scheduleOverlayRender();
    }
  }

  async function fallbackLoadLatestSnapshot(): Promise<void> {
    if (role !== 'student' || !supabase || hasReceivedInitialSync || disposed) return;
    const { data } = await supabase
      .from('board_snapshots')
      .select('file_path, summary_json')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!data || hasReceivedInitialSync || disposed) return;

    try {
      const text = await fetchSnapshotFileText(data.file_path, data.summary_json);
      if (!text || hasReceivedInitialSync || disposed) return;
      const parsed = JSON.parse(text);
      if (parsed.files && api) {
        api.addFiles(Object.values(parsed.files));
      }
      applyRemoteElements(
        Array.isArray(parsed.elements) ? parsed.elements : [],
        parsed.nagy?.md,
        parsed.nagy?.html,
        true
      );
      if (parsed.nagy?.bg || parsed.nagy?.fontMap) {
        applyRemotePrefs(parsed.nagy?.bg, parsed.nagy?.fontMap);
      }
      hasReceivedInitialSync = true;
    } catch {
      // Ignore fallback failure
    }
  }

  function buildFullPublicSyncPayload(targetUserId?: string) {
    const rawEls = (api ? api.getSceneElements() : []).map((e) =>
      localOwnerMap.has(e.id) || !e.customData?.nbOwnerRole ? stampElementOwner(e) : e
    );
    const { elements, md, html } = sanitizePublicScene(rawEls, mdReg, htmlReg);
    const usedFileIds = new Set(elements.filter((e) => !e.isDeleted && e.fileId).map((e) => e.fileId!));
    const fileRefs = Array.from(fileRefMap.values()).filter((ref) => usedFileIds.has(ref.fileId));
    const st = currentAppState();

    return {
      senderId: userId,
      senderName: userName,
      targetUserId: targetUserId || null,
      elements,
      md,
      html,
      fileRefs,
      bg: uiPrefs.bg,
      fontMap: uiPrefs.fontMap,
      followTeacher: perms.followTeacher,
      teacherViewport: {
        scrollX: st.scrollX || 0,
        scrollY: st.scrollY || 0,
        zoom: st.zoom?.value || 1
      },
      lockTeacherElements: perms.lockTeacherElements
    };
  }

  // Register teacher hide hook and storage sync hooks
  registerHooks({
    toggleHideForStudents: (ids: string[]) => {
      void toggleHideForStudents(ids);
    },
    onRegsSaved: () => {
      if (disposed || !channel || !api) return;
      const { elements, md, html } = sanitizePublicScene(api.getSceneElements(), mdReg, htmlReg);
      const changedMd: Record<string, string> = {};
      const changedHtml: Record<string, string> = {};
      for (const [k, v] of Object.entries(md)) {
        const h = simpleHash(v);
        if (lastSyncedMdHashes.get(k) !== h) {
          lastSyncedMdHashes.set(k, h);
          changedMd[k] = v;
        }
      }
      for (const [k, v] of Object.entries(html)) {
        const h = simpleHash(v);
        if (lastSyncedHtmlHashes.get(k) !== h) {
          lastSyncedHtmlHashes.set(k, h);
          changedHtml[k] = v;
        }
      }
      if (Object.keys(changedMd).length || Object.keys(changedHtml).length) {
        void channel.send({
          type: 'broadcast',
          event: 'regs-delta',
          payload: { senderId: userId, md: changedMd, html: changedHtml }
        });
      }
      void elements;
    },
    onPrefsChanged: () => {
      if (disposed || !channel || role !== 'teacher') return;
      const sig = `${uiPrefs.bg}|${JSON.stringify(uiPrefs.fontMap)}`;
      if (sig === lastSyncedPrefsSig) return;
      lastSyncedPrefsSig = sig;
      void channel.send({
        type: 'broadcast',
        event: 'board-prefs',
        payload: { senderId: userId, bg: uiPrefs.bg, fontMap: { ...uiPrefs.fontMap } }
      });
    }
  });

  // Setup Pointer Listeners for Live Cursors & Laser Sync + Student Follow Lock
  const ac = new AbortController();
  const { signal } = ac;

  function toSceneCoords(clientX: number, clientY: number): { x: number; y: number } {
    const st = currentAppState();
    const zoom = st.zoom?.value || 1;
    const scrollX = st.scrollX || 0;
    const scrollY = st.scrollY || 0;
    const offsetLeft = st.offsetLeft || 0;
    const offsetTop = st.offsetTop || 0;
    return {
      x: (clientX - offsetLeft) / zoom - scrollX,
      y: (clientY - offsetTop) / zoom - scrollY
    };
  }

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (disposed) return;
      const target = e.target as Element | null;
      if (!target?.closest('.excalidraw')) return;
      pointerIsDown = true;
      const st = currentAppState();
      if (st.activeTool?.type === 'laser') {
        const pt = toSceneCoords(e.clientX, e.clientY);
        localLaserStroke = {
          id: `${userId}-${Date.now()}`,
          points: [[pt.x, pt.y]],
          lastSentAt: 0
        };
      }
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'pointermove',
    (e) => {
      if (disposed || !channel) return;
      const target = e.target as Element | null;
      if (!target?.closest('#excal-root')) return;
      const now = Date.now();
      const st = currentAppState();
      const pt = toSceneCoords(e.clientX, e.clientY);

      if (now - lastCursorSentAt >= 75) {
        lastCursorSentAt = now;
        void channel.send({
          type: 'broadcast',
          event: 'cursor',
          payload: {
            userId,
            name: userName,
            role,
            color: myColor,
            x: pt.x,
            y: pt.y,
            tool: st.activeTool?.type || 'selection',
            pointerDown: pointerIsDown
          }
        });
      }

      if (localLaserStroke && pointerIsDown && st.activeTool?.type === 'laser') {
        localLaserStroke.points.push([pt.x, pt.y]);
        if (now - localLaserStroke.lastSentAt >= 50) {
          localLaserStroke.lastSentAt = now;
          void channel.send({
            type: 'broadcast',
            event: 'laser-stroke',
            payload: {
              strokeId: localLaserStroke.id,
              userId,
              color: uiPrefs.laserColor || myColor,
              points: localLaserStroke.points.slice(-80),
              finished: false
            }
          });
        }
      }
    },
    { passive: true, signal }
  );

  window.addEventListener(
    'pointerup',
    () => {
      pointerIsDown = false;
      if (localLaserStroke && channel) {
        void channel.send({
          type: 'broadcast',
          event: 'laser-stroke',
          payload: {
            strokeId: localLaserStroke.id,
            userId,
            color: uiPrefs.laserColor || myColor,
            points: localLaserStroke.points.slice(-80),
            finished: true
          }
        });
      }
      localLaserStroke = null;
      setTimeout(() => {
        if (disposed) return;
        flushPendingDeltaBroadcast();
        flushQueuedRemoteBatches();
        if (pendingOwnerStamp) scheduleDeferredOwnerStamp();
      }, 25);
    },
    { capture: true, signal }
  );

  // Prevent student manual wheel/pan zoom conflict while Follow Teacher Mode is active
  window.addEventListener(
    'wheel',
    (e) => {
      if (disposed || role !== 'student' || !perms.followTeacher) return;
      const target = e.target as Element | null;
      if (target?.closest('#excal-root') && !target.closest('.nb-panel')) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    { capture: true, passive: false, signal }
  );

  // Periodic draw engagement log flush (every 60s for admitted students)
  async function flushDrawEngagement(): Promise<void> {
    if (!supabase || role !== 'student' || perms.participantStatus !== 'admitted' || pendingDrawEdits <= 0) return;
    const count = pendingDrawEdits;
    pendingDrawEdits = 0;
    awardAuto(sessionId, 'drawing');
    try {
      await supabase.from('engagement_logs').insert({
        session_id: sessionId,
        student_id: userId,
        event_type: 'draw_action',
        meta: { editCount: count }
      });
    } catch {
      // Ignore transient errors
    }
  }
  engagementTimer = setInterval(() => void flushDrawEngagement(), 60_000);

  // Connect Supabase Realtime channel
  if (supabase) {
    opts.onSyncStatusChange?.('connecting');
    channel = supabase.channel(`room:${sessionId}`, {
      config: {
        broadcast: { self: false },
        presence: { key: userId }
      }
    });

    channel
      .on('presence', { event: 'sync' }, () => {
        if (!channel || disposed) return;
        const state = channel.presenceState<PresencePeer>();
        const peers: PresencePeer[] = [];
        const presentIds = new Set<string>();
        for (const entries of Object.values(state)) {
          for (const entry of entries) {
            if (entry?.userId) {
              peers.push(entry);
              presentIds.add(entry.userId);
            }
          }
        }
        // Remove cursors of peers who left
        for (const uid of Array.from(remoteCursors.keys())) {
          if (!presentIds.has(uid)) remoteCursors.delete(uid);
        }
        scheduleOverlayRender();
        opts.onPresenceChange?.(peers);
      })
      .on('broadcast', { event: 'elements-delta' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        if (Array.isArray(payload.unhideIds) && payload.unhideIds.length) {
          applyRemoteUnhide(payload.unhideIds);
        }
        applyRemoteElements(payload.elements || [], payload.md, payload.html, false);
        if (Array.isArray(payload.fileRefs) && payload.fileRefs.length) {
          void downloadAndAddRemoteFiles(payload.fileRefs);
        }
      })
      .on('broadcast', { event: 'regs-delta' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        applyRemoteElements([], payload.md, payload.html, false);
      })
      .on('broadcast', { event: 'file-ref' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId || !payload.ref) return;
        void downloadAndAddRemoteFiles([payload.ref]);
      })
      .on('broadcast', { event: 'element-hide' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        applyRemoteHide(payload.elementIds || [], payload.mdKeys || [], payload.htmlKeys || []);
      })
      .on('broadcast', { event: 'element-unhide' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        applyRemoteUnhide(payload.elementIds || []);
        if (Array.isArray(payload.elements) && payload.elements.length) {
          applyRemoteElements(payload.elements, payload.md, payload.html, false);
        }
        if (Array.isArray(payload.fileRefs) && payload.fileRefs.length) {
          void downloadAndAddRemoteFiles(payload.fileRefs);
        }
      })
      .on('broadcast', { event: 'board-prefs' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        applyRemotePrefs(payload.bg, payload.fontMap);
      })
      .on('broadcast', { event: 'cursor' }, ({ payload }) => {
        if (disposed || !payload || payload.userId === userId) return;
        remoteCursors.set(payload.userId, {
          ...payload,
          updatedAt: Date.now()
        });
        scheduleOverlayRender();
      })
      .on('broadcast', { event: 'laser-stroke' }, ({ payload }) => {
        if (disposed || !payload || payload.userId === userId) return;
        remoteLasers.set(payload.strokeId, {
          strokeId: payload.strokeId,
          userId: payload.userId,
          color: payload.color || '#ff7b7b',
          points: Array.isArray(payload.points) ? payload.points : [],
          finishedAt: payload.finished ? Date.now() : null,
          updatedAt: Date.now()
        });
        scheduleOverlayRender();
      })
      .on('broadcast', { event: 'teacher-viewport' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        applyTeacherViewport(payload.viewport, Boolean(payload.active), payload.senderName);
      })
      .on('broadcast', { event: 'room-policy' }, ({ payload }) => {
        if (disposed || !payload || payload.senderId === userId) return;
        if (typeof payload.lockTeacherElements === 'boolean') {
          perms = { ...perms, lockTeacherElements: payload.lockTeacherElements };
          setClassroomRuntime({ lockTeacherElements: payload.lockTeacherElements });
          opts.onPolicySync?.({ lockTeacherElements: payload.lockTeacherElements });
        }
      })
      .on('broadcast', { event: 'board-snapshot-request' }, ({ payload }) => {
        if (disposed || role !== 'student' || !payload?.requestId) return;
        if (payload.targetUserId !== userId) return;
        // Only the session's teacher may ask for a student's board view.
        if (opts.teacherId && payload.senderId !== opts.teacherId) return;
        try {
          const snap = captureBoardView();
          void channel?.send({
            type: 'broadcast',
            event: 'board-snapshot-response',
            payload: { requestId: payload.requestId, targetUserId: payload.senderId, senderId: userId, snapshot: snap }
          });
        } catch (err: any) {
          void channel?.send({
            type: 'broadcast',
            event: 'board-snapshot-response',
            payload: { requestId: payload.requestId, targetUserId: payload.senderId, senderId: userId, error: String(err?.message || 'تعذر الالتقاط') }
          });
        }
      })
      .on('broadcast', { event: 'board-snapshot-response' }, ({ payload }) => {
        if (disposed || role !== 'teacher' || !payload?.requestId) return;
        if (payload.targetUserId && payload.targetUserId !== userId) return;
        const pending = pendingSnapshots.get(payload.requestId);
        if (!pending) return;
        pendingSnapshots.delete(payload.requestId);
        clearTimeout(pending.timer);
        if (payload.snapshot?.dataUrl) pending.resolve(payload.snapshot as StudentBoardSnapshot);
        else pending.reject(new Error(String(payload.error || 'تعذر التقاط لقطة سبورة الطالب')));
      })
      .on('broadcast', { event: 'sync-request' }, ({ payload }) => {
        if (disposed || role !== 'teacher' || !payload?.requesterId) return;
        const fullState = buildFullPublicSyncPayload(payload.requesterId);
        void channel?.send({
          type: 'broadcast',
          event: 'sync-state',
          payload: fullState
        });
      })
      .on('broadcast', { event: 'sync-state' }, ({ payload }) => {
        if (disposed || role !== 'student' || !payload) return;
        if (payload.targetUserId && payload.targetUserId !== userId) return;
        hasReceivedInitialSync = true;
        if (payload.senderName) teacherName = payload.senderName;
        if (typeof payload.lockTeacherElements === 'boolean') {
          perms = { ...perms, lockTeacherElements: payload.lockTeacherElements };
          setClassroomRuntime({ lockTeacherElements: payload.lockTeacherElements });
          opts.onPolicySync?.({ lockTeacherElements: payload.lockTeacherElements });
        }
        applyRemoteElements(payload.elements || [], payload.md, payload.html, true);
        if (Array.isArray(payload.fileRefs) && payload.fileRefs.length) {
          void downloadAndAddRemoteFiles(payload.fileRefs);
        }
        if (payload.bg || payload.fontMap) {
          applyRemotePrefs(payload.bg, payload.fontMap);
        }
        if (payload.followTeacher && payload.teacherViewport) {
          applyTeacherViewport(payload.teacherViewport, true, payload.senderName);
        }
      })
      .subscribe(async (status) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          opts.onSyncStatusChange?.('connected');
          await channel?.track({
            userId,
            name: userName,
            role,
            color: myColor,
            joinedAt: Date.now()
          });

          if (role === 'teacher') {
            await restoreTeacherHiddenElements();
            if (api) {
              const els = api.getSceneElements();
              els.forEach((e) => lastSyncedSigs.set(e.id, elementSignature(e)));
              snapshotPublicElements(els);
              await uploadPublicFilesIfNeeded(els, api.getFiles());
              scheduleOverlayRender();
            }
          } else {
            await channel?.send({
              type: 'broadcast',
              event: 'sync-request',
              payload: { requesterId: userId, requesterName: userName }
            });
            setTimeout(() => void fallbackLoadLatestSnapshot(), 1600);
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          opts.onSyncStatusChange?.('reconnecting');
        } else if (status === 'CLOSED') {
          opts.onSyncStatusChange?.('offline');
        }
      });
  }

  function flushPendingDeltaBroadcast(): void {
    if (deltaFlushTimer) {
      clearTimeout(deltaFlushTimer);
      deltaFlushTimer = null;
    }
    if (disposed || !channel || !pendingDeltaEls.size) return;

    const batch = Array.from(pendingDeltaEls.values());
    pendingDeltaEls.clear();
    lastDeltaSentAt = Date.now();

    const { elements: publicDelta, md: publicMd, html: publicHtml } = sanitizePublicScene(
      batch,
      mdReg,
      htmlReg
    );
    if (!publicDelta.length) return;

    const deltaFileRefs = Array.from(
      new Set(publicDelta.filter((e) => !e.isDeleted && e.fileId).map((e) => e.fileId!))
    )
      .map((fid) => fileRefMap.get(fid))
      .filter((r): r is FileRefMeta => Boolean(r));

    void channel.send({
      type: 'broadcast',
      event: 'elements-delta',
      payload: {
        senderId: userId,
        elements: publicDelta,
        md: Object.keys(publicMd).length ? publicMd : undefined,
        html: Object.keys(publicHtml).length ? publicHtml : undefined,
        fileRefs: deltaFileRefs.length ? deltaFileRefs : undefined
      }
    });
  }

  function runDeferredOwnerStamp(): void {
    deferredOwnerTimer = null;
    if (disposed || !api || !pendingOwnerStamp) return;
    const st = api.getAppState();
    if (isUserActivelyDrawing(st) || st.editingElement) {
      scheduleDeferredOwnerStamp();
      return;
    }
    pendingOwnerStamp = false;
    const raw = api.getSceneElements();
    let anyChanged = false;
    const updated = raw.map((e) => {
      if (e.customData?.nbOwnerRole) return e;
      anyChanged = true;
      const stamped = stampElementOwner(e);
      lastSyncedSigs.set(stamped.id, elementSignature(stamped));
      return stamped;
    });
    if (anyChanged) {
      boardController.updateRemoteScene({ elements: updated });
    }
  }

  function scheduleDeferredOwnerStamp(): void {
    if (disposed || deferredOwnerTimer) return;
    deferredOwnerTimer = setTimeout(runDeferredOwnerStamp, 180);
  }

  function handleLocalChange(elements: NbElement[], appState: NbAppState, files: Record<string, any>): void {
    if (disposed || !api) return;

    scheduleOverlayRender();
    const activelyDrawing = isUserActivelyDrawing(appState);

    // 1. Follow Teacher Mode: broadcast teacher viewport OR clamp student viewport
    if (role === 'teacher' && perms.followTeacher && channel) {
      const now = Date.now();
      const vpSig = `${(appState.scrollX || 0).toFixed(2)}:${(appState.scrollY || 0).toFixed(2)}:${(appState.zoom?.value || 1).toFixed(4)}`;
      if (vpSig !== lastSentViewportSig && now - lastViewportSentAt >= 80) {
        lastViewportSentAt = now;
        lastSentViewportSig = vpSig;
        void channel.send({
          type: 'broadcast',
          event: 'teacher-viewport',
          payload: {
            senderId: userId,
            senderName: userName,
            active: true,
            viewport: {
              scrollX: appState.scrollX || 0,
              scrollY: appState.scrollY || 0,
              zoom: appState.zoom?.value || 1
            }
          }
        });
      }
    } else if (role === 'student' && perms.followTeacher && lastFollowAppliedSig && !activelyDrawing) {
      const [sx, sy, zm] = lastFollowAppliedSig.split(':').map(Number);
      const curX = appState.scrollX || 0;
      const curY = appState.scrollY || 0;
      const curZ = appState.zoom?.value || 1;
      if (
        Number.isFinite(sx) &&
        Number.isFinite(sy) &&
        Number.isFinite(zm) &&
        (Math.abs(sx - curX) > 0.75 || Math.abs(sy - curY) > 0.75 || Math.abs(zm - curZ) > 0.002)
      ) {
        setTimeout(() => {
          if (!disposed && perms.followTeacher && !isUserActivelyDrawing()) {
            boardController.updateRemoteScene({
              appState: { scrollX: sx, scrollY: sy, zoom: { value: zm } as any }
            });
          }
        }, 0);
      }
    }

    // 2. Enforce Lock Teacher Elements for Students (never runs on brand-new local elements)
    if (role === 'student' && perms.lockTeacherElements) {
      let reverted = false;
      const checked = elements.map((elItem) => {
        const prev = lastPublicElementsMap.get(elItem.id);
        const prevOwnerId = prev?.customData?.nbOwnerId;
        const isTeacherOwned =
          elItem.customData?.nbOwnerRole === 'teacher' ||
          prev?.customData?.nbOwnerRole === 'teacher' ||
          Boolean(prev && !localOwnerMap.has(elItem.id) && prevOwnerId && prevOwnerId !== userId);
        if (isTeacherOwned && prev && elementSignature(elItem) !== elementSignature(prev)) {
          reverted = true;
          return JSON.parse(JSON.stringify(prev)) as NbElement;
        }
        return elItem;
      });
      if (reverted) {
        toast('لا يمكن تعديل أو حذف عناصر المعلم', 'err');
        setTimeout(() => {
          if (!disposed) {
            boardController.updateRemoteScene({ elements: checked });
          }
        }, 0);
        return;
      }
    }

    // 3. Collect local delta WITHOUT synchronously mutating Excalidraw elements during an active stroke
    const changedElements: NbElement[] = [];
    const snapshotScene: NbElement[] = [];

    for (const e of elements) {
      if (!e.customData?.nbOwnerRole) {
        localOwnerMap.set(e.id, { role, userId });
        pendingOwnerStamp = true;
      }
      const sig = elementSignature(e);
      if (lastSyncedSigs.get(e.id) === sig) {
        snapshotScene.push(e);
        continue;
      }

      let out = stampElementOwner(e);
      const prevKnown = lastPublicElementsMap.get(out.id);
      if (prevKnown && out.version <= prevKnown.version && out.versionNonce !== prevKnown.versionNonce) {
        out = { ...out, updated: Date.now(), _nbForceUndo: true } as NbElement;
      }

      lastSyncedSigs.set(out.id, elementSignature(out));
      changedElements.push(out);
      snapshotScene.push(out);
    }

    if (pendingOwnerStamp && !activelyDrawing && !appState.editingElement) {
      scheduleDeferredOwnerStamp();
    }

    if (!changedElements.length) return;

    if (role === 'student' && perms.participantStatus === 'admitted' && !activelyDrawing) {
      pendingDrawEdits += changedElements.length;
    }

    void uploadPublicFilesIfNeeded(snapshotScene, files);
    snapshotPublicElements(snapshotScene);

    for (const c of changedElements) {
      pendingDeltaEls.set(c.id, c);
    }

    if (!activelyDrawing) {
      flushPendingDeltaBroadcast();
    } else {
      const elapsed = Date.now() - lastDeltaSentAt;
      if (elapsed >= 45) {
        flushPendingDeltaBroadcast();
      } else if (!deltaFlushTimer) {
        deltaFlushTimer = setTimeout(() => {
          deltaFlushTimer = null;
          flushPendingDeltaBroadcast();
        }, Math.max(16, 45 - elapsed));
      }
    }
  }

  async function toggleHideForStudents(rawIds: string[]): Promise<void> {
    if (role !== 'teacher' || !api || !rawIds.length) return;
    const rawScene = api.getSceneElements();
    const liveScene = rawScene.filter((e) => !e.isDeleted);
    const fullSet = expandWithBoundAndFrame(rawIds, liveScene);
    const targets = liveScene.filter((e) => fullSet.has(e.id));
    if (!targets.length) return;

    const shouldHide = targets.some((e) => !isHiddenForStudents(e));

    const updatedElements = rawScene.map((e) => {
      if (!fullSet.has(e.id)) return e;
      if (shouldHide) {
        if (isHiddenForStudents(e)) return e;
        return bump({
          ...e,
          customData: {
            ...(e.customData || {}),
            nbHiddenForStudents: true,
            nbOwnerRole: 'teacher',
            nbOwnerId: userId
          }
        });
      }
      if (!isHiddenForStudents(e)) return e;
      const cd = { ...(e.customData || {}) };
      delete cd.nbHiddenForStudents;
      return bump({
        ...e,
        customData: Object.keys(cd).length ? cd : undefined
      });
    });

    const affectedElements = updatedElements.filter((e) => fullSet.has(e.id) && !e.isDeleted);
    affectedElements.forEach((e) => lastSyncedSigs.set(e.id, elementSignature(e)));

    // Apply locally to teacher board without echoing through onLocalChange
    boardController.updateRemoteScene({ elements: updatedElements });
    hooks.scheduleLayers();
    hooks.schedulePropsRebuild();
    scheduleOverlayRender();

    const { mdKeys, htmlKeys } = extractRegistryKeys(affectedElements);

    if (shouldHide) {
      if (supabase) {
        const rows = affectedElements.map((e) => {
          const extraMd: Record<string, string> = {};
          const extraHtml: Record<string, string> = {};
          if (e.link?.startsWith('nboard://md/')) {
            const k = e.link.slice(12);
            if (k in mdReg) extraMd[k] = mdReg[k];
          }
          if (e.link?.startsWith('nboard://html/')) {
            const k = e.link.slice(14);
            if (k in htmlReg) extraHtml[k] = htmlReg[k];
          }
          return {
            session_id: sessionId,
            element_id: e.id,
            element_data: e,
            extra_registry: { md: extraMd, html: extraHtml }
          };
        });
        await supabase.from('teacher_hidden_elements').upsert(rows, {
          onConflict: 'session_id,element_id'
        });
      }

      if (channel) {
        await channel.send({
          type: 'broadcast',
          event: 'element-hide',
          payload: {
            senderId: userId,
            elementIds: Array.from(fullSet),
            mdKeys,
            htmlKeys
          }
        });
      }
      toast(`تم إخفاء ${targets.length} عنصر عن الطلاب فقط`, 'ok');
    } else {
      if (supabase) {
        await supabase
          .from('teacher_hidden_elements')
          .delete()
          .eq('session_id', sessionId)
          .in('element_id', Array.from(fullSet));
      }

      const publicMd: Record<string, string> = {};
      mdKeys.forEach((k) => {
        if (k in mdReg) publicMd[k] = mdReg[k];
      });
      const publicHtml: Record<string, string> = {};
      htmlKeys.forEach((k) => {
        if (k in htmlReg) publicHtml[k] = htmlReg[k];
      });

      const files = api.getFiles();
      await uploadPublicFilesIfNeeded(affectedElements, files);
      const unhiddenFileRefs = Array.from(
        new Set(affectedElements.filter((e) => e.fileId).map((e) => e.fileId!))
      )
        .map((fid) => fileRefMap.get(fid))
        .filter((r): r is FileRefMeta => Boolean(r));

      snapshotPublicElements(updatedElements);
      const unhideWireElements = affectedElements.map(
        (e) => ({ ...e, updated: Date.now(), _nbForceUndo: true }) as NbElement
      );
      const unhideIds = Array.from(fullSet);

      if (channel) {
        await channel.send({
          type: 'broadcast',
          event: 'element-unhide',
          payload: {
            senderId: userId,
            elementIds: unhideIds,
            elements: unhideWireElements,
            md: Object.keys(publicMd).length ? publicMd : undefined,
            html: Object.keys(publicHtml).length ? publicHtml : undefined,
            fileRefs: unhiddenFileRefs.length ? unhiddenFileRefs : undefined
          }
        });
        await channel.send({
          type: 'broadcast',
          event: 'elements-delta',
          payload: {
            senderId: userId,
            unhideIds,
            elements: unhideWireElements,
            md: Object.keys(publicMd).length ? publicMd : undefined,
            html: Object.keys(publicHtml).length ? publicHtml : undefined,
            fileRefs: unhiddenFileRefs.length ? unhiddenFileRefs : undefined
          }
        });
      }
      toast(`تم إظهار ${targets.length} عنصر للطلاب`, 'ok');
    }
  }


  /** Composite the student's visible board canvases into one small JPEG. */
  function captureBoardView(): StudentBoardSnapshot {
    const hostRect = hostEl.getBoundingClientRect();
    const viewW = Math.max(1, Math.round(hostRect.width || window.innerWidth));
    const viewH = Math.max(1, Math.round(hostRect.height || window.innerHeight));
    const scale = Math.min(1, 840 / viewW);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(viewW * scale));
    out.height = Math.max(1, Math.round(viewH * scale));
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('تعذر التقاط لقطة السبورة');
    ctx.fillStyle = uiPrefs.bg || '#050A18';
    ctx.fillRect(0, 0, out.width, out.height);
    const canvases = Array.from(
      document.querySelectorAll<HTMLCanvasElement>('#excal-root canvas, #nb-embed-layers canvas.nb-embed-overlay-canvas')
    );
    let drew = false;
    for (const c of canvases) {
      if (!c.width || !c.height || c.style.display === 'none') continue;
      const r = c.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      try {
        ctx.drawImage(c, (r.left - hostRect.left) * scale, (r.top - hostRect.top) * scale, r.width * scale, r.height * scale);
        drew = true;
      } catch { /* tainted embed canvas: skip that layer */ }
    }
    if (!drew) throw new Error('السبورة غير جاهزة للالتقاط بعد');
    const st = currentAppState();
    return {
      dataUrl: out.toDataURL('image/jpeg', 0.66),
      capturedAt: Date.now(),
      viewport: { scrollX: st.scrollX || 0, scrollY: st.scrollY || 0, zoom: st.zoom?.value || 1 },
      width: viewW,
      height: viewH,
      activeTool: String((st as any).activeTool?.type || 'selection'),
      followTeacher: Boolean(perms.followTeacher)
    };
  }

  function requestStudentBoardSnapshot(studentId: string): Promise<StudentBoardSnapshot> {
    if (role !== 'teacher') return Promise.reject(new Error('لقطة سبورة الطالب متاحة للمعلم فقط'));
    if (!channel) return Promise.reject(new Error('الاتصال بالحصة غير جاهز بعد'));
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return new Promise<StudentBoardSnapshot>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingSnapshots.delete(requestId);
        reject(new Error('الطالب لم يرد على طلب اللقطة — يمكن يكون غير متصل أو الصفحة في الخلفية'));
      }, 9000);
      pendingSnapshots.set(requestId, { resolve, reject, timer });
      void channel?.send({
        type: 'broadcast',
        event: 'board-snapshot-request',
        payload: { requestId, targetUserId: studentId, senderId: userId }
      }).then((res: any) => {
        if (res !== 'ok' && pendingSnapshots.has(requestId)) {
          clearTimeout(timer);
          pendingSnapshots.delete(requestId);
          reject(new Error('تعذر إرسال طلب اللقطة للطالب'));
        }
      }).catch(() => {
        if (pendingSnapshots.has(requestId)) {
          clearTimeout(timer);
          pendingSnapshots.delete(requestId);
          reject(new Error('تعذر إرسال طلب اللقطة للطالب'));
        }
      });
    });
  }

  function broadcastViewportNow(): void {
    if (role !== 'teacher' || !channel) return;
    const st = currentAppState();
    void channel.send({
      type: 'broadcast',
      event: 'teacher-viewport',
      payload: {
        senderId: userId,
        senderName: userName,
        active: perms.followTeacher,
        viewport: {
          scrollX: st.scrollX || 0,
          scrollY: st.scrollY || 0,
          zoom: st.zoom?.value || 1
        }
      }
    });
  }

  function broadcastPolicyPatch(patch: { lockTeacherElements?: boolean }): void {
    if (role !== 'teacher' || !channel) return;
    void channel.send({
      type: 'broadcast',
      event: 'room-policy',
      payload: {
        senderId: userId,
        ...patch
      }
    });
  }

  async function saveSnapshot(reason: 'manual' | 'end' = 'manual'): Promise<{ ok: boolean; filePath?: string; error?: string }> {
    if (role !== 'teacher' || !supabase || !api) {
      return { ok: false, error: 'حفظ اللقطات متاح للمعلم داخل الحصة فقط.' };
    }
    try {
      const allEls = api.getSceneElements().map((e) =>
        localOwnerMap.has(e.id) || !e.customData?.nbOwnerRole ? stampElementOwner(e) : e
      );
      // Anti-cheat isolation: NEVER include hidden-from-students elements in public snapshots
      const { elements: publicEls, md: publicMd, html: publicHtml } = sanitizePublicScene(
        allEls,
        mdReg,
        htmlReg
      );
      const publicFileIds = new Set(publicEls.filter((e) => !e.isDeleted && e.fileId).map((e) => e.fileId!));
      const allFiles = api.getFiles() || {};
      const publicFiles: Record<string, any> = {};
      for (const fid of publicFileIds) {
        if (allFiles[fid]) publicFiles[fid] = allFiles[fid];
      }

      const serialized = JSON.parse(
        window.ExcalidrawLib.serializeAsJSON(publicEls, api.getAppState(), publicFiles, 'local')
      );
      serialized.type = 'nagy-board';
      serialized.nboardVersion = 2;
      serialized.appState = Object.assign({}, serialized.appState, { viewBackgroundColor: uiPrefs.bg });
      serialized.nagy = {
        md: publicMd,
        html: publicHtml,
        bg: uiPrefs.bg,
        name: uiPrefs.fileName,
        fontMap: { ...uiPrefs.fontMap }
      };

      const jsonText = JSON.stringify(serialized);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const filePath = `${sessionId}/${userId}/snapshot-${Date.now()}.nboard`;

      const { error: upErr } = await supabase.storage.from(BOARD_ASSETS_BUCKET).upload(filePath, blob, {
        contentType: 'application/json',
        upsert: true
      });
      if (upErr) throw upErr;

      const { error: dbErr } = await supabase.from('board_snapshots').insert({
        session_id: sessionId,
        teacher_id: userId,
        file_path: filePath,
        summary_json: {
          reason,
          title: uiPrefs.fileName,
          elementCount: publicEls.filter((e) => !e.isDeleted).length,
          savedAt: new Date().toISOString()
        }
      });
      if (dbErr) throw dbErr;

      return { ok: true, filePath };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'تعذر حفظ اللقطة في التخزين السحابي.' };
    }
  }

  return {
    handleLocalChange,
    updatePermissions(next: EffectivePermissions) {
      const prevFollow = perms.followTeacher;
      perms = next;
      setClassroomRuntime({
        role: next.role,
        userId: next.userId,
        sessionId: next.sessionId,
        lockTeacherElements: next.lockTeacherElements
      });
      if (role === 'student') {
        boardController.setReadOnly(!next.canDraw);
        boardController.setAllowedTools(next.allowedTools);
        if (prevFollow !== next.followTeacher) {
          opts.onFollowViewportApplied?.(next.followTeacher, teacherName);
        }
      } else if (role === 'teacher' && prevFollow !== next.followTeacher) {
        broadcastViewportNow();
      }
    },
    toggleHideForStudents,
    broadcastViewportNow,
    broadcastPolicyPatch,
    requestStudentBoardSnapshot,
    saveSnapshot,
    getChannel: () => channel,
    getSessionId: () => sessionId,
    destroy() {
      if (disposed) return;
      disposed = true;
      void flushDrawEngagement();
      if (engagementTimer) {
        clearInterval(engagementTimer);
        engagementTimer = null;
      }
      if (deferredOwnerTimer) {
        clearTimeout(deferredOwnerTimer);
        deferredOwnerTimer = null;
      }
      if (deltaFlushTimer) {
        clearTimeout(deltaFlushTimer);
        deltaFlushTimer = null;
      }
      if (remoteQueueTimer) {
        clearTimeout(remoteQueueTimer);
        remoteQueueTimer = null;
      }
      if (overlayRaf !== null) {
        cancelAnimationFrame(overlayRaf);
        overlayRaf = null;
      }
      for (const pending of pendingSnapshots.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('انتهت جلسة السبورة'));
      }
      pendingSnapshots.clear();
      ac.abort();
      registerHooks({
        toggleHideForStudents: () => {},
        onRegsSaved: () => {},
        onPrefsChanged: () => {}
      });
      setClassroomRuntime({
        role: 'local',
        userId: 'local',
        sessionId: null,
        lockTeacherElements: false
      });
      if (supabase && channel) {
        void supabase.removeChannel(channel);
        channel = null;
      }
      overlayEl.remove();
    }
  };
}

// Re-export saveUi / saveRegs reference check to prevent unused lint complaints
void saveUi;
void saveRegs;
