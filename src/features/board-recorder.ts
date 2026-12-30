import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { $, progress, progressDone, toast } from '../core/dom';
import { ic } from '../core/icons';
import {
  getActiveRoomStreams,
  isDisplayCapturePolicyBlocked,
  MediaRequestError,
  requestMicrophoneStream,
  requestTabOrScreenRecordingStream,
  stopMediaStream,
  subscribeActiveRoomStreams
} from '../core/media-permissions';
import { elBox } from '../core/scene';
import { api, lastAppState, lastElements } from '../core/state';
import {
  getMediaPrefs,
  getRecordingPrefs,
  htmlReg,
  mdReg,
  type RecordingPrefs,
  uiPrefs
} from '../core/storage';
import type { NbElement } from '../types/board';
import { animGeom, animOf, effectiveStroke } from './border-dynamics';
import { drawBrushElementsOnCanvas } from './brush-tips';
import { mdParse } from './md-studio';
import { getCachedPdfCanvas, pdfReg } from './pdf-viewer';

const QUALITY_BITRATE: Record<RecordingPrefs['quality'], number> = {
  standard: 3_000_000,
  high: 6_000_000,
  ultra: 10_000_000
};

const MP4_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1.4D401E,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4;codecs=h264',
  'video/mp4'
];

const WEBM_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm'
];

const AVC_CODECS = ['avc1.4d002a', 'avc1.42001f', 'avc1.640028', 'avc1.42E01E'];

let recording = false;
let stopping = false;
let recStartedAt = 0;
let timerInterval: ReturnType<typeof setInterval> | null = null;
let stopImpl: (() => Promise<void>) | null = null;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function safeFileStamp(): string {
  const base = (uiPrefs.fileName || 'nagy-space').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'nagy-space';
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${base}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function detectMp4EngineSupport(): {
  nativeMp4Mime: string | null;
  webCodecsSupported: boolean;
  label: string;
} {
  let nativeMp4Mime: string | null = null;
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    nativeMp4Mime = MP4_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) || null;
  }
  const webCodecsSupported = typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
  const label = nativeMp4Mime
    ? 'MP4 مباشر عبر المتصفح (MediaRecorder)'
    : webCodecsSupported
    ? 'MP4 عبر محرك WebCodecs + mp4-muxer'
    : 'تسجيل WebM (المتصفح لا يدعم MP4)';
  return { nativeMp4Mime, webCodecsSupported, label };
}

function computeTargetDimensions(resolution: RecordingPrefs['resolution']): { width: number; height: number } {
  const vw = Math.max(320, window.innerWidth || 1280);
  const vh = Math.max(240, window.innerHeight || 720);
  const aspect = vw / vh;

  let targetW = vw;
  let targetH = vh;

  if (resolution === 'native') {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    targetW = vw * dpr;
    targetH = vh * dpr;
  } else {
    const maxW = resolution === '1080p' ? 1920 : 1280;
    const maxH = resolution === '1080p' ? 1080 : 720;
    if (aspect >= maxW / maxH) {
      targetW = maxW;
      targetH = maxW / aspect;
    } else {
      targetH = maxH;
      targetW = maxH * aspect;
    }
  }

  // H.264 / MP4 requires even pixel dimensions
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(targetW), height: even(targetH) };
}

export function isBoardRecording(): boolean {
  return recording;
}

export function refreshRecordBtn(): void {
  const btn = $<HTMLButtonElement>('#nb-btn-rec');
  if (!btn) return;
  btn.classList.toggle('rec-live', recording);
  if (recording) {
    const elapsed = formatElapsed(Date.now() - recStartedAt);
    btn.innerHTML = ic('stopRec', 16) + `<span class="nb-rec-t">${elapsed}</span>`;
    btn.setAttribute('data-tip', 'إيقاف التسجيل وحفظ ملف MP4');
  } else {
    btn.innerHTML = ic('recordCircle', 17);
    btn.setAttribute('data-tip', 'تسجيل كامل السبورة فيديو MP4');
  }
}

export async function toggleBoardRecording(): Promise<void> {
  if (stopping) return;
  if (recording) {
    await stopBoardRecording();
  } else {
    await startBoardRecording();
  }
}

export async function stopBoardRecording(): Promise<void> {
  if (!recording || stopping) return;
  stopping = true;
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  try {
    if (stopImpl) {
      await stopImpl();
    }
  } finally {
    stopImpl = null;
    recording = false;
    stopping = false;
    refreshRecordBtn();
  }
}

export function destroyBoardRecorder(): void {
  if (recording && !stopping) {
    void stopBoardRecording();
  }
}

// ---------- Mixed Audio Graph (Display Audio + Active Room Mic + Screen Share Audio) ----------
interface RecordingAudioMixer {
  track: MediaStreamTrack | null;
  dispose: () => void;
}

function createRecordingAudioMixer(
  displayStream: MediaStream | null,
  ownMicStream: MediaStream | null
): RecordingAudioMixer {
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    const fallbackTrack =
      ownMicStream?.getAudioTracks()[0] ||
      getActiveRoomStreams().audio?.getAudioTracks()[0] ||
      displayStream?.getAudioTracks()[0] ||
      getActiveRoomStreams().screen?.getAudioTracks()[0] ||
      null;
    return {
      track: fallbackTrack,
      dispose: () => {}
    };
  }

  const ctx = new AudioCtx();
  void ctx.resume().catch(() => {});
  const dest = ctx.createMediaStreamDestination();

  // Keep a 0-gain oscillator attached so the mixed audio track emits continuous timing
  // even when mic or screen audio toggles mid-recording.
  const keepAliveOsc = ctx.createOscillator();
  const keepAliveGain = ctx.createGain();
  keepAliveGain.gain.value = 0;
  keepAliveOsc.connect(keepAliveGain);
  keepAliveGain.connect(dest);
  keepAliveOsc.start();

  const connectedSources = new Map<string, MediaStreamAudioSourceNode>();

  const attachTracks = (prefix: string, stream: MediaStream | null | undefined) => {
    if (!stream) return;
    stream.getAudioTracks().forEach((tr) => {
      if (tr.readyState !== 'live') return;
      const key = `${prefix}:${tr.id}`;
      if (connectedSources.has(key)) return;
      try {
        const src = ctx.createMediaStreamSource(new MediaStream([tr]));
        src.connect(dest);
        connectedSources.set(key, src);
      } catch {}
    });
  };

  const syncAllSources = () => {
    const room = getActiveRoomStreams();
    const wantedKeys = new Set<string>();

    const collect = (prefix: string, stream: MediaStream | null | undefined) => {
      if (!stream) return;
      stream.getAudioTracks().forEach((tr) => {
        if (tr.readyState === 'live') wantedKeys.add(`${prefix}:${tr.id}`);
      });
    };

    collect('display', displayStream);
    if (room.audio && room.audio.getAudioTracks().some((t) => t.readyState === 'live')) {
      collect('roomMic', room.audio);
    } else {
      collect('ownMic', ownMicStream);
    }
    collect('roomScreen', room.screen);

    for (const [key, node] of connectedSources) {
      if (!wantedKeys.has(key)) {
        try {
          node.disconnect();
        } catch {}
        connectedSources.delete(key);
      }
    }

    attachTracks('display', displayStream);
    if (room.audio && room.audio.getAudioTracks().some((t) => t.readyState === 'live')) {
      attachTracks('roomMic', room.audio);
    } else {
      attachTracks('ownMic', ownMicStream);
    }
    attachTracks('roomScreen', room.screen);
  };

  syncAllSources();
  const unsubscribe = subscribeActiveRoomStreams(() => {
    syncAllSources();
  });

  return {
    track: dest.stream.getAudioTracks()[0] || null,
    dispose: () => {
      unsubscribe();
      for (const node of connectedSources.values()) {
        try {
          node.disconnect();
        } catch {}
      }
      connectedSources.clear();
      try {
        keepAliveOsc.stop();
        keepAliveOsc.disconnect();
        keepAliveGain.disconnect();
      } catch {}
      void ctx.close().catch(() => {});
    }
  };
}

// ---------- Safe HTML / Markdown Snapshot Cache for Compositor Mode ----------
interface EmbedSnapshotEntry {
  sig: string;
  img: HTMLImageElement | null;
  ready: boolean;
  failed: boolean;
}

const SNAPSHOT_CSS = `
  *{box-sizing:border-box}
  .nb-snap-root{width:100%;height:100%;overflow:hidden;background:#1b1e27;color:#e7e9f0;
    font-family:Tajawal,Cairo,'Segoe UI',Tahoma,sans-serif;padding:18px 22px;direction:rtl;text-align:right;
    font-size:15px;line-height:1.75}
  .nb-snap-root h1{color:#f2c25b;font-size:1.7em;margin:0 0 10px;border-bottom:2px solid rgba(242,194,91,.25);padding-bottom:6px}
  .nb-snap-root h2{color:#7aa2ff;font-size:1.38em;margin:14px 0 8px}
  .nb-snap-root h3{color:#5fd4a0;font-size:1.18em;margin:12px 0 6px}
  .nb-snap-root p{margin:8px 0}
  .nb-snap-root a{color:#7aa2ff}
  .nb-snap-root blockquote{border-right:3px solid #7aa2ff;margin:10px 0;padding:6px 12px;background:#232734;border-radius:8px;color:#c7cfe0}
  .nb-snap-root code{background:#11131a;border:1px solid #2f3443;border-radius:5px;padding:1px 6px;font-family:monospace;font-size:13px;direction:ltr}
  .nb-snap-root pre{background:#11131a;border:1px solid #2f3443;border-radius:10px;padding:12px;overflow:hidden;direction:ltr;text-align:left}
  .nb-snap-root pre code{border:none;padding:0;color:#c9d1e3}
  .nb-snap-root table{border-collapse:collapse;width:100%;margin:10px 0}
  .nb-snap-root th,.nb-snap-root td{border:1px solid #2f3443;padding:6px 10px}
  .nb-snap-root th{background:#232734;color:#f2c25b}
  .nb-snap-root ul,.nb-snap-root ol{margin:8px 0;padding-right:20px}
  .nb-snap-root .nb-math{margin:10px 0;padding:8px;text-align:center;direction:ltr;background:rgba(122,162,255,.07);border-radius:8px}
  .nb-snap-root .katex-mathml{display:none}
`;

function sanitizeFragmentForForeignObject(rawHtml: string): string {
  try {
    const tpl = document.createElement('template');
    tpl.innerHTML = rawHtml;
    const root = tpl.content;
    // Strip scripts, links, iframes, and external network assets that would taint the canvas
    root.querySelectorAll('script,link,iframe,object,embed,video,audio').forEach((n) => n.remove());
    root.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith('on')) {
          el.removeAttribute(attr.name);
        } else if ((name === 'src' || name === 'href' || name === 'xlink:href') && val && !val.startsWith('data:') && !val.startsWith('#')) {
          if (el.tagName.toLowerCase() === 'img') {
            el.remove();
            return;
          }
          if (name === 'src') el.removeAttribute(attr.name);
        }
      }
    });
    const wrapper = document.createElement('div');
    wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    wrapper.className = 'nb-snap-root';
    wrapper.setAttribute('dir', 'rtl');
    wrapper.appendChild(root);
    return new XMLSerializer().serializeToString(wrapper);
  } catch {
    return '';
  }
}

function getEmbedSnapshot(
  cache: Map<string, EmbedSnapshotEntry>,
  key: string,
  rawHtml: string,
  w: number,
  h: number
): EmbedSnapshotEntry | null {
  const cw = Math.max(120, Math.min(1200, Math.round(w)));
  const ch = Math.max(90, Math.min(1000, Math.round(h)));
  const sig = `${cw}x${ch}:${rawHtml.length}:${rawHtml.slice(0, 64)}:${rawHtml.slice(-64)}`;
  const existing = cache.get(key);
  if (existing && existing.sig === sig) {
    return existing;
  }

  const xhtmlBody = sanitizeFragmentForForeignObject(rawHtml);
  if (!xhtmlBody) {
    const failed: EmbedSnapshotEntry = { sig, img: null, ready: false, failed: true };
    cache.set(key, failed);
    return failed;
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}">` +
    `<foreignObject width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%">` +
    `<style>${SNAPSHOT_CSS}</style>` +
    xhtmlBody +
    `</div></foreignObject></svg>`;

  const entry: EmbedSnapshotEntry = { sig, img: null, ready: false, failed: false };
  cache.set(key, entry);

  const img = new Image();
  img.onload = () => {
    if (cache.get(key)?.sig === sig) {
      entry.img = img;
      entry.ready = true;
    }
  };
  img.onerror = () => {
    if (cache.get(key)?.sig === sig) {
      entry.failed = true;
    }
  };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  return entry;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const cr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.arcTo(x + w, y, x + w, y + cr, cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.arcTo(x + w, y + h, x + w - cr, y + h, cr);
  ctx.lineTo(x + cr, y + h);
  ctx.arcTo(x, y + h, x, y + h - cr, cr);
  ctx.lineTo(x, y + cr);
  ctx.arcTo(x, y, x + cr, y, cr);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const rawLines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = word;
        if (out.length >= maxLines) return out;
      } else {
        line = test;
      }
    }
    if (line) {
      out.push(line);
      if (out.length >= maxLines) return out;
    }
  }
  return out;
}

function drawVideoElementBox(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  mode: 'cover' | 'contain'
): void {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(dx, dy, dw, dh);

  if (mode === 'cover') {
    const scale = Math.max(dw / vw, dh / vh);
    const sw = dw / scale;
    const sh = dh / scale;
    const sx = (vw - sw) / 2;
    const sy = (vh - sh) / 2;
    ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);
  } else {
    const scale = Math.min(dw / vw, dh / vh);
    const rw = vw * scale;
    const rh = vh * scale;
    ctx.drawImage(video, dx + (dw - rw) / 2, dy + (dh - rh) / 2, rw, rh);
  }
  ctx.restore();
}

function drawEmbedElement(
  ctx: CanvasRenderingContext2D,
  e: NbElement,
  sx: number,
  sy: number,
  zoom: number,
  scrollX: number,
  scrollY: number,
  snapshotCache: Map<string, EmbedSnapshotEntry>
): void {
  const link = e.link || '';
  const box = elBox(e);
  const w = Math.max(10, Math.abs(box.x2 - box.x1));
  const h = Math.max(10, Math.abs(box.y2 - box.y1));
  const cx = (box.x1 + box.x2) / 2;
  const cy = (box.y1 + box.y2) / 2;

  ctx.save();
  ctx.globalAlpha = (e.opacity == null ? 100 : e.opacity) / 100;
  ctx.scale(sx * zoom, sy * zoom);
  ctx.translate(scrollX, scrollY);
  if (e.angle) {
    ctx.translate(cx, cy);
    ctx.rotate(e.angle);
    ctx.translate(-cx, -cy);
  }

  let r = 10;
  if (e.roundness) {
    const m = Math.min(w, h);
    r = e.roundness.type === 3 ? (m <= 128 ? m * 0.25 : 32) : m * 0.25;
  }

  drawRoundedRectPath(ctx, box.x1, box.y1, w, h, r);
  ctx.save();
  ctx.clip();

  if (link.startsWith('nboard://pdf/')) {
    const id = link.slice('nboard://pdf/'.length);
    const rec = pdfReg[id];
    const barH = 34;
    ctx.fillStyle = '#0f172c';
    ctx.fillRect(box.x1, box.y1, w, h);
    ctx.fillStyle = '#172340';
    ctx.fillRect(box.x1, box.y1, w, barH);
    ctx.fillStyle = '#4D8DFF';
    ctx.font = 'bold 12px Tajawal, Cairo, sans-serif';
    ctx.textAlign = 'right';
    const titleTxt = `${rec?.name || e.customData?.nbPdfName || 'PDF'} (${rec?.currentPage || e.customData?.nbPdfPage || 1}/${rec?.numPages || e.customData?.nbPdfNumPages || 1})`;
    ctx.fillText(titleTxt.slice(0, 60), box.x2 - 14, box.y1 + 21);
    const pdfCv = getCachedPdfCanvas(id);
    if (pdfCv) {
      const availW = Math.max(10, w - 16);
      const availH = Math.max(10, h - barH - 14);
      const ratio = Math.min(availW / Math.max(1, pdfCv.width), availH / Math.max(1, pdfCv.height));
      const dw = pdfCv.width * ratio;
      const dh = pdfCv.height * ratio;
      const dx = box.x1 + (w - dw) / 2;
      const dy = box.y1 + barH + Math.max(6, (availH - dh) / 2);
      ctx.drawImage(pdfCv, dx, dy, dw, dh);
    }
  } else if (link.startsWith('nboard://md/')) {
    const id = link.slice('nboard://md/'.length);
    const mdSource = mdReg[id] || '';
    ctx.fillStyle = '#1b1e27';
    ctx.fillRect(box.x1, box.y1, w, h);

    const parsed = mdParse(mdSource);
    const snap = getEmbedSnapshot(snapshotCache, `md:${id}`, parsed.body, w, h);
    let drewSnapshot = false;
    if (snap?.ready && snap.img) {
      try {
        ctx.drawImage(snap.img, box.x1, box.y1, w, h);
        drewSnapshot = true;
      } catch {
        snap.failed = true;
      }
    }
    if (!drewSnapshot) {
      // Clean Canvas 2D Markdown preview fallback
      ctx.fillStyle = '#232734';
      ctx.fillRect(box.x1, box.y1, w, 34);
      ctx.fillStyle = '#7aa2ff';
      ctx.font = 'bold 13px Tajawal, Cairo, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('Markdown', box.x2 - 14, box.y1 + 22);

      const plain = mdSource.replace(/[#>*`$]+/g, ' ').trim();
      ctx.fillStyle = '#e7e9f0';
      ctx.font = '14px Tajawal, Cairo, sans-serif';
      const lines = wrapTextLines(ctx, plain || 'مستند Markdown', Math.max(60, w - 32), Math.floor((h - 56) / 22));
      lines.forEach((ln, idx) => {
        ctx.fillText(ln, box.x2 - 16, box.y1 + 58 + idx * 22);
      });
    }
  } else if (link.startsWith('nboard://html/')) {
    const id = link.slice('nboard://html/'.length);
    const htmlSource = htmlReg[id] || '';
    ctx.fillStyle = '#1b1e27';
    ctx.fillRect(box.x1, box.y1, w, h);

    const snap = getEmbedSnapshot(snapshotCache, `html:${id}`, htmlSource, w, h);
    let drewSnapshot = false;
    if (snap?.ready && snap.img) {
      try {
        ctx.drawImage(snap.img, box.x1, box.y1, w, h);
        drewSnapshot = true;
      } catch {
        snap.failed = true;
      }
    }
    if (!drewSnapshot) {
      ctx.fillStyle = '#232734';
      ctx.fillRect(box.x1, box.y1, w, 34);
      ctx.fillStyle = '#5fd4a0';
      ctx.font = 'bold 13px Tajawal, Cairo, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('HTML تفاعلي', box.x2 - 14, box.y1 + 22);
      const plain = htmlSource.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      ctx.fillStyle = '#e7e9f0';
      ctx.font = '13px Tajawal, Cairo, sans-serif';
      const lines = wrapTextLines(ctx, plain || 'محتوى HTML مدمج', Math.max(60, w - 32), Math.floor((h - 56) / 20));
      lines.forEach((ln, idx) => {
        ctx.fillText(ln, box.x2 - 16, box.y1 + 58 + idx * 20);
      });
    }
  } else {
    // External Web Embed card
    ctx.fillStyle = '#161922';
    ctx.fillRect(box.x1, box.y1, w, h);

    const barH = Math.min(36, Math.max(26, h * 0.12));
    ctx.fillStyle = '#1f2433';
    ctx.fillRect(box.x1, box.y1, w, barH);

    let hostLabel = link || 'تضمين ويب';
    try {
      const u = new URL(link);
      hostLabel = u.hostname + (u.pathname !== '/' ? u.pathname : '');
    } catch {}

    ctx.fillStyle = '#7aa2ff';
    ctx.beginPath();
    ctx.arc(box.x1 + 16, box.y1 + barH / 2, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#e7e9f0';
    ctx.font = 'bold 12px Tajawal, Cairo, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(hostLabel.slice(0, 56), box.x1 + 28, box.y1 + barH / 2 + 4);

    // Subtle web preview body
    ctx.fillStyle = '#8b93a7';
    ctx.textAlign = 'center';
    ctx.font = 'bold 14px Tajawal, Cairo, sans-serif';
    ctx.fillText('نافذة تضمين ويب', cx, cy - 6);
    ctx.fillStyle = '#7aa2ff';
    ctx.font = '12px monospace';
    ctx.fillText(hostLabel.slice(0, 44), cx, cy + 16);
  }

  ctx.restore();

  // Crisp frame border
  drawRoundedRectPath(ctx, box.x1, box.y1, w, h, r);
  ctx.lineWidth = Math.max(1, (e.strokeWidth || 1.5) / zoom);
  ctx.strokeStyle = e.strokeColor && e.strokeColor !== 'transparent' ? e.strokeColor : 'rgba(122, 162, 255, 0.55)';
  ctx.stroke();

  ctx.restore();
}

function drawFloatingWindows(ctx: CanvasRenderingContext2D, sx: number, sy: number): void {
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.nb-panel[data-win-id]')).filter(
    (p) => p.offsetWidth > 10 && p.offsetHeight > 10 && getComputedStyle(p).display !== 'none'
  );
  if (!panels.length) return;

  panels.sort((a, b) => (Number(getComputedStyle(a).zIndex) || 0) - (Number(getComputedStyle(b).zIndex) || 0));

  for (const panel of panels) {
    const winId = panel.dataset.winId || '';
    if (winId !== 'camera' && winId !== 'screen' && winId !== 'chat') continue;

    const rect = panel.getBoundingClientRect();
    const x = rect.left * sx;
    const y = rect.top * sy;
    const w = rect.width * sx;
    const h = rect.height * sy;
    if (w < 16 || h < 16) continue;

    const radius = Math.max(6, 12 * sx);

    ctx.save();
    // Subtle drop shadow + window frame
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 16 * sx;
    ctx.shadowOffsetY = 6 * sy;
    drawRoundedRectPath(ctx, x, y, w, h, radius);
    ctx.fillStyle = '#161922';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, x, y, w, h, radius);
    ctx.clip();

    // Header
    const headEl = panel.querySelector<HTMLElement>('.nb-panel-head');
    const headRect = headEl?.getBoundingClientRect();
    const headH = headRect ? headRect.height * sy : Math.min(h, 34 * sy);

    ctx.fillStyle = '#1b1f2b';
    ctx.fillRect(x, y, w, headH);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(x, y + headH - 1, w, 1);

    const titleText = panel.querySelector('.nb-title')?.textContent?.trim() || winId;
    ctx.fillStyle = '#e7e9f0';
    ctx.font = `bold ${Math.max(10, Math.round(12 * sx))}px Tajawal, Cairo, sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText(titleText, x + w - 14 * sx, y + headH * 0.65);

    const isCollapsed = panel.classList.contains('collapsed');
    if (!isCollapsed) {
      if (winId === 'camera' || winId === 'screen') {
        const video = panel.querySelector<HTMLVideoElement>('video');
        if (video) {
          const vRect = video.getBoundingClientRect();
          if (vRect.width > 4 && vRect.height > 4) {
            drawVideoElementBox(
              ctx,
              video,
              vRect.left * sx,
              vRect.top * sy,
              vRect.width * sx,
              vRect.height * sy,
              winId === 'camera' ? 'cover' : 'contain'
            );
          }
        }
      } else if (winId === 'chat') {
        // Draw latest visible chat messages from the DOM feed
        const msgNodes = Array.from(panel.querySelectorAll<HTMLElement>('.select-text > div'));
        let curY = y + headH + 14 * sy;
        const maxBottom = y + h - 48 * sy;
        ctx.font = `${Math.max(10, Math.round(11 * sx))}px Tajawal, Cairo, sans-serif`;
        for (const node of msgNodes.slice(-5)) {
          if (curY >= maxBottom) break;
          const mRect = node.getBoundingClientRect();
          if (mRect.width < 10 || mRect.height < 10) continue;
          const bx = Math.max(x + 8 * sx, mRect.left * sx);
          const bw = Math.min(w - 16 * sx, mRect.width * sx);
          const bh = Math.min(maxBottom - curY, mRect.height * sy);
          if (bh < 18) continue;

          drawRoundedRectPath(ctx, bx, curY, bw, bh, 8 * sx);
          ctx.fillStyle = 'rgba(122, 162, 255, 0.12)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.1)';
          ctx.lineWidth = 1;
          ctx.stroke();

          const sender = node.querySelector('span.font-bold')?.textContent?.trim() || '';
          const bodyText = node.querySelector('p')?.textContent?.trim() || '';
          ctx.fillStyle = '#7aa2ff';
          ctx.textAlign = 'right';
          if (sender) ctx.fillText(sender, bx + bw - 10 * sx, curY + 15 * sy);
          ctx.fillStyle = '#e7e9f0';
          if (bodyText) {
            const lines = wrapTextLines(ctx, bodyText, Math.max(40, bw - 20 * sx), 2);
            lines.forEach((ln, idx) => {
              ctx.fillText(ln, bx + bw - 10 * sx, curY + (32 + idx * 15) * sy);
            });
          }
          curY += bh + 8 * sy;
        }
      }
    }
    ctx.restore();

    // Window outer border
    ctx.save();
    drawRoundedRectPath(ctx, x, y, w, h, radius);
    ctx.lineWidth = Math.max(1, 1.2 * sx);
    ctx.strokeStyle = winId === 'camera' ? 'rgba(95, 212, 160, 0.5)' : 'rgba(122, 162, 255, 0.45)';
    ctx.stroke();
    ctx.restore();
  }
}

async function startBoardRecording(): Promise<void> {
  const prefs = getRecordingPrefs();
  const support = detectMp4EngineSupport();
  const bitrate = QUALITY_BITRATE[prefs.quality] || 6_000_000;

  let ownMicStream: MediaStream | null = null;
  let displayStream: MediaStream | null = null;
  let hiddenVideoEl: HTMLVideoElement | null = null;
  let effectiveMode: 'full' | 'board' = prefs.captureSource;

  if (effectiveMode === 'full') {
    try {
      displayStream = await requestTabOrScreenRecordingStream(true);
    } catch (err: any) {
      if (err instanceof MediaRequestError && err.code === 'CANCELLED') {
        toast('تم إلغاء بدء التسجيل');
        return;
      }
      if (isDisplayCapturePolicyBlocked(err) || (err instanceof MediaRequestError && err.code === 'UNSUPPORTED')) {
        effectiveMode = 'board';
        toast('تم التبديل تلقائياً للتسجيل المركّب (السبورة + الكاميرا والمشاركة والتضمينات)', 'ok');
      } else {
        toast(err?.message || 'تعذر بدء تسجيل عرض المعلم', 'err');
        return;
      }
    }
  }

  // Ensure teacher microphone audio is captured when requested (reusing room mic if already active)
  const existingRoomMic = getActiveRoomStreams().audio;
  const hasExistingRoomMic = !!existingRoomMic && existingRoomMic.getAudioTracks().some((t) => t.readyState === 'live');
  if (prefs.includeMic && !hasExistingRoomMic) {
    try {
      const mPrefs = getMediaPrefs();
      ownMicStream = await requestMicrophoneStream(mPrefs.audioInputId || undefined);
    } catch (err: any) {
      toast((err?.message || 'تعذر تشغيل الميكروفون') + ' — سيتم التسجيل بدون صوت الميكروفون', 'err');
    }
  }

  const { width: outW, height: outH } = computeTargetDimensions(prefs.resolution);
  const compCanvas = document.createElement('canvas');
  compCanvas.width = outW;
  compCanvas.height = outH;
  const ctx = compCanvas.getContext('2d', { alpha: false });
  if (!ctx) {
    stopMediaStream(ownMicStream);
    stopMediaStream(displayStream);
    toast('تعذر تهيئة لوحة التسجيل الرسومية', 'err');
    return;
  }

  if (displayStream) {
    hiddenVideoEl = document.createElement('video');
    hiddenVideoEl.muted = true;
    hiddenVideoEl.playsInline = true;
    hiddenVideoEl.srcObject = displayStream;
    await hiddenVideoEl.play().catch(() => {});
  }

  const audioMixer = createRecordingAudioMixer(displayStream, ownMicStream);

  // Track pointer for optional cursor overlay in compositor mode
  let cursorX = -1;
  let cursorY = -1;
  let cursorActive = false;
  const onPointerMove = (e: PointerEvent) => {
    cursorX = e.clientX;
    cursorY = e.clientY;
    cursorActive = true;
  };
  const onPointerLeave = () => {
    cursorActive = false;
  };
  if (prefs.showCursor && effectiveMode === 'board') {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('mouseleave', onPointerLeave, { passive: true });
  }

  const embedSnapshotCache = new Map<string, EmbedSnapshotEntry>();

  const drawFrame = (nowMs: number) => {
    // Full tab / display capture mode: captures 100% of everything visible to teacher
    if (hiddenVideoEl && hiddenVideoEl.readyState >= 2) {
      ctx.fillStyle = '#0b0d12';
      ctx.fillRect(0, 0, outW, outH);
      const vw = hiddenVideoEl.videoWidth || outW;
      const vh = hiddenVideoEl.videoHeight || outH;
      const scale = Math.min(outW / vw, outH / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(hiddenVideoEl, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
      return;
    }

    // Enhanced Compositor Mode: Background + Grid + Excalidraw + Markdown/HTML/Web Embeds + Embed Overlays + Border Dynamics + Floating Camera/Screen/Chat + Cursor
    const appState = api ? api.getAppState() : lastAppState;
    const zoom = appState?.zoom?.value || 1;
    const scrollX = appState?.scrollX || 0;
    const scrollY = appState?.scrollY || 0;
    const vw = Math.max(1, window.innerWidth || outW);
    const vh = Math.max(1, window.innerHeight || outH);
    const sx = outW / vw;
    const sy = outH / vh;

    // 1. Background
    ctx.fillStyle = uiPrefs.bg || '#0f1117';
    ctx.fillRect(0, 0, outW, outH);

    // 2. Dot Grid
    if (prefs.includeGrid && uiPrefs.grid) {
      const step = Math.max(8, (uiPrefs.gridSize || 24) * zoom);
      const ox = (((scrollX * zoom) % step) + step) % step;
      const oy = (((scrollY * zoom) % step) + step) % step;
      ctx.fillStyle = uiPrefs.dot || '#2a3043';
      const r = Math.max(1, Math.min(2.2, 1.25 * sx));
      for (let gx = ox; gx < vw; gx += step) {
        for (let gy = oy; gy < vh; gy += step) {
          ctx.fillRect(gx * sx - r * 0.5, gy * sy - r * 0.5, r, r);
        }
      }
    }

    // 3. Base Excalidraw canvases (excluding embed-layers overlay canvases which render in step 5)
    const canvases = document.querySelectorAll<HTMLCanvasElement>('#excal-root canvas');
    canvases.forEach((c) => {
      if (
        !c.classList.contains('nb-embed-overlay-canvas') &&
        c.width > 0 &&
        c.height > 0 &&
        c.style.display !== 'none'
      ) {
        try {
          ctx.drawImage(c, 0, 0, outW, outH);
        } catch {}
      }
    });

    const elements = (api ? api.getSceneElements() : lastElements).filter((e) => !e.isDeleted);

    // 4. Web Embeds, Markdown & HTML embed windows inside the board
    if (prefs.includeEmbeds && elements.length) {
      for (const e of elements) {
        if (e.type === 'embeddable' && (e.opacity ?? 100) > 0) {
          drawEmbedElement(ctx, e, sx, sy, zoom, scrollX, scrollY, embedSnapshotCache);
        }
      }
    }

    // 5. Overlay drawings & text placed above embeds (#nb-embed-layers)
    if (prefs.includeEmbeds) {
      const bands = Array.from(document.querySelectorAll<HTMLElement>('#nb-embed-layers .nb-embed-overlay-band'));
      bands.sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));
      for (const band of bands) {
        const oc = band.querySelector<HTMLCanvasElement>('canvas.nb-embed-overlay-canvas');
        if (!oc || oc.width <= 0 || oc.height <= 0) continue;
        const rect = oc.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        try {
          ctx.drawImage(oc, rect.left * sx, rect.top * sy, rect.width * sx, rect.height * sy);
        } catch {}
      }
    }

    // 5.5 Custom Arabic & educational brush tips
    if (elements.length) {
      drawBrushElementsOnCanvas(ctx, elements, -scrollX, -scrollY, sx * zoom);
    }

    // 6. Live Border Dynamics overlay
    if (elements.length) {
      const tSec = nowMs / 1000;
      ctx.save();
      ctx.scale(sx * zoom, sy * zoom);
      ctx.translate(scrollX, scrollY);
      for (const e of elements) {
        const a = animOf(e);
        if (!a) continue;
        const g = animGeom(e);
        const fd = e.type === 'freedraw';
        const frame = e.type === 'frame' || e.type === 'magicframe';
        const sw0 = e.strokeWidth || 1;
        const sw = frame ? 2 : fd ? Math.max(1, sw0) * 3 : Math.max(0.5, sw0) * 1.25 + 0.4;
        const dur = Math.max(0.3, a.duration || 2);
        const rawStroke = effectiveStroke(e);
        let col = !rawStroke || rawStroke === 'transparent' ? '#7aa2ff' : rawStroke;
        if (a.hue) {
          const deg = ((tSec / dur) * 360) % 360;
          col = `hsl(${Math.round(deg)}, 88%, 68%)`;
        }
        const cx = e.x + (g.rcx ?? g.minX + g.bw / 2);
        const cy = e.y + (g.rcy ?? g.minY + g.bh / 2);
        ctx.save();
        if (e.angle) {
          ctx.translate(cx, cy);
          ctx.rotate(e.angle);
          ctx.translate(-cx, -cy);
        }
        ctx.translate(e.x, e.y);
        ctx.globalAlpha = (e.opacity == null ? 100 : e.opacity) / 100;
        ctx.strokeStyle = col;
        ctx.lineWidth = sw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (a.dash) {
          const seg = 6 + sw * 3;
          const gap = 5 + sw * 2.5;
          const sign = a.dir === 'rev' ? 1 : -1;
          ctx.setLineDash([seg, gap]);
          ctx.lineDashOffset = sign * (tSec / dur) * (seg + gap) * 2;
        }
        if (a.glow && a.spread > 0) {
          const pulse = 0.55 + 0.45 * Math.sin(tSec * ((Math.PI * 2) / dur));
          ctx.shadowColor = col;
          ctx.shadowBlur = Math.max(2, a.spread) * pulse * zoom;
        }
        ctx.stroke(new Path2D(g.d));
        ctx.restore();
      }
      ctx.restore();
    }

    // 7. Floating Camera, Screen Share, and Chat Windows
    if (prefs.includeFloatingWindows) {
      drawFloatingWindows(ctx, sx, sy);
    }

    // 8. Optional pointer indicator
    if (prefs.showCursor && cursorActive && cursorX >= 0 && cursorY >= 0) {
      const px = cursorX * sx;
      const py = cursorY * sy;
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, Math.max(4, 5 * sx), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(122, 162, 255, 0.85)';
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, 1.8 * sx);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();
    }
  };

  const cleanupInputs = () => {
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('mouseleave', onPointerLeave);
    audioMixer.dispose();
    stopMediaStream(ownMicStream);
    stopMediaStream(displayStream);
    if (hiddenVideoEl) {
      hiddenVideoEl.srcObject = null;
      hiddenVideoEl = null;
    }
    embedSnapshotCache.clear();
  };

  // Engine A: Native MediaRecorder MP4 (or WebM fallback if WebCodecs unavailable)
  const useWebCodecsFallback = !support.nativeMp4Mime && support.webCodecsSupported;

  if (!useWebCodecsFallback) {
    const chosenMime =
      support.nativeMp4Mime ||
      WEBM_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ||
      '';
    const isMp4 = chosenMime.startsWith('video/mp4');

    let rafId = 0;
    const frameInterval = 1000 / prefs.fps;
    let lastDraw = 0;
    let activeLoop = true;

    const loop = (now: number) => {
      if (!activeLoop) return;
      if (now - lastDraw >= frameInterval - 2) {
        lastDraw = now;
        drawFrame(now);
      }
      rafId = requestAnimationFrame(loop);
    };
    drawFrame(performance.now());
    rafId = requestAnimationFrame(loop);

    const canvasStream = compCanvas.captureStream(prefs.fps);
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    if (audioMixer.track) {
      tracks.push(audioMixer.track);
    }
    const combined = new MediaStream(tracks);

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(
        combined,
        chosenMime ? { mimeType: chosenMime, videoBitsPerSecond: bitrate } : { videoBitsPerSecond: bitrate }
      );
    } catch {
      activeLoop = false;
      cancelAnimationFrame(rafId);
      stopMediaStream(canvasStream);
      cleanupInputs();
      toast('تعذر بدء مسجل الفيديو في هذا المتصفح', 'err');
      return;
    }

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<void>((resolve) => {
      recorder.onstop = () => {
        activeLoop = false;
        cancelAnimationFrame(rafId);
        stopMediaStream(canvasStream);
        cleanupInputs();
        const mimeOut = isMp4 ? 'video/mp4' : chosenMime || 'video/webm';
        const ext = isMp4 ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type: mimeOut });
        if (blob.size > 0) {
          downloadBlob(blob, `${safeFileStamp()}.${ext}`);
          toast(
            isMp4
              ? 'تم حفظ تسجيل السبورة بصيغة MP4 بنجاح'
              : 'تم حفظ التسجيل بصيغة WebM (المتصفح لا يدعم MP4)',
            'ok'
          );
        }
        resolve();
      };
    });

    if (displayStream) {
      displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        void stopBoardRecording();
      });
    }

    stopImpl = async () => {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      await donePromise;
    };

    recorder.start(1000);
    recording = true;
    recStartedAt = Date.now();
    refreshRecordBtn();
    timerInterval = setInterval(refreshRecordBtn, 500);
    toast('بدأ التسجيل الشامل محلياً بصيغة MP4', 'ok');
    return;
  }

  // Engine B: WebCodecs VideoEncoder + mp4-muxer
  let selectedAvcCodec: string | null = null;
  for (const codec of AVC_CODECS) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width: outW,
        height: outH,
        bitrate,
        framerate: prefs.fps
      });
      if (check.supported) {
        selectedAvcCodec = codec;
        break;
      }
    } catch {}
  }

  if (!selectedAvcCodec) {
    cleanupInputs();
    toast('المتصفح الحالي لا يدعم ترميز H.264 / MP4 محلياً', 'err');
    return;
  }

  // Optional AudioEncoder setup via MediaStreamTrackProcessor from unified mixer track
  let audioEncoder: AudioEncoder | null = null;
  let audioReader: ReadableStreamDefaultReader<AudioData> | null = null;
  const audioTrack = audioMixer.track;
  const TrackProcessor = (window as any).MediaStreamTrackProcessor;
  let audioConfig: AudioEncoderConfig | null = null;

  if (audioTrack && typeof AudioEncoder !== 'undefined' && typeof TrackProcessor === 'function') {
    const sampleRate = audioTrack.getSettings?.().sampleRate || 48000;
    const candidate: AudioEncoderConfig = {
      codec: 'mp4a.40.2',
      numberOfChannels: 1,
      sampleRate,
      bitrate: 128_000
    };
    try {
      const res = await AudioEncoder.isConfigSupported(candidate);
      if (res.supported) audioConfig = candidate;
    } catch {}
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: outW, height: outH },
    audio: audioConfig
      ? { codec: 'aac', numberOfChannels: audioConfig.numberOfChannels, sampleRate: audioConfig.sampleRate }
      : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset'
  });

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      console.error('VideoEncoder error:', err);
    }
  });

  videoEncoder.configure({
    codec: selectedAvcCodec,
    width: outW,
    height: outH,
    bitrate,
    framerate: prefs.fps
  });

  if (audioConfig && audioTrack) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        console.error('AudioEncoder error:', err);
      }
    });
    audioEncoder.configure(audioConfig);
    try {
      const processor = new TrackProcessor({ track: audioTrack });
      audioReader = processor.readable.getReader();
      const pumpAudio = async () => {
        if (!audioReader || !audioEncoder) return;
        while (true) {
          const { done, value } = await audioReader.read();
          if (done || !value) break;
          if (audioEncoder.state === 'configured') {
            audioEncoder.encode(value);
          }
          value.close();
        }
      };
      void pumpAudio().catch(() => {});
    } catch {
      audioReader = null;
    }
  }

  let frameIndex = 0;
  let activeLoop = true;
  const frameDurationUs = Math.round(1_000_000 / prefs.fps);
  const startPerf = performance.now();

  const encodeTick = () => {
    if (!activeLoop) return;
    if (videoEncoder.encodeQueueSize <= 4 && videoEncoder.state === 'configured') {
      drawFrame(performance.now());
      const timestamp = Math.round((performance.now() - startPerf) * 1000);
      const vf = new VideoFrame(compCanvas, { timestamp, duration: frameDurationUs });
      try {
        videoEncoder.encode(vf, { keyFrame: frameIndex % (prefs.fps * 2) === 0 });
        frameIndex++;
      } finally {
        vf.close();
      }
    }
  };

  encodeTick();
  const frameTimer = setInterval(encodeTick, Math.round(1000 / prefs.fps));

  if (displayStream) {
    displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
      void stopBoardRecording();
    });
  }

  stopImpl = async () => {
    activeLoop = false;
    clearInterval(frameTimer);
    progress('تجهيز ملف MP4…', null);
    try {
      if (audioReader) {
        await audioReader.cancel().catch(() => {});
        audioReader = null;
      }
      if (audioEncoder && audioEncoder.state === 'configured') {
        await audioEncoder.flush().catch(() => {});
        audioEncoder.close();
      }
      if (videoEncoder.state === 'configured') {
        await videoEncoder.flush();
        videoEncoder.close();
      }
      muxer.finalize();
      const blob = new Blob([target.buffer], { type: 'video/mp4' });
      downloadBlob(blob, `${safeFileStamp()}.mp4`);
      toast('تم حفظ تسجيل السبورة بصيغة MP4 بنجاح', 'ok');
    } catch {
      toast('تعذر إتمام تصدير ملف MP4', 'err');
    } finally {
      progressDone();
      cleanupInputs();
    }
  };

  recording = true;
  recStartedAt = Date.now();
  refreshRecordBtn();
  timerInterval = setInterval(refreshRecordBtn, 500);
  toast('بدأ التسجيل الشامل محلياً بصيغة MP4', 'ok');
}
