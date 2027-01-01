import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  CheckCheck,
  Compass,
  Copy,
  Download,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileText,
  FileVideo,
  Eye,
  Hand,
  Info,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Paperclip,
  Pause,
  PenTool,
  Pin,
  PinOff,
  Play,
  Plus,
  Power,
  Radio,
  RotateCcw,
  Send,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Unlock,
  UserCheck,
  Users,
  UserX,
  Video,
  VolumeX,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import { FloatingWindow } from '../components/FloatingWindow';
import { AiAgentPanel } from '../components/AiAgentPanel';
import { getEffectiveBoardVolume, syncBoardMediaDom, useAudioOutput } from '../core/audio-output';
import { $, el, esc, nbCloseModal, nbModal, toast } from '../core/dom';
import { ic } from '../core/icons';
import { registerHooks } from '../core/state';
import {
  destroyReactionStage,
  getEffectThumbUrl,
  MOTIVATIONAL_EFFECTS,
  triggerReactionBurst
} from '../features/classroom-reactions';
import { createMdBlock } from '../features/md-studio';
import { TOOL_DEFS } from '../features/tools';
import { registerSideHost } from '../ui/panels';
import { formatPollOptionLabel } from '../lib/classroom-helpers';
import { BOARD_ASSETS_BUCKET, supabase } from '../lib/supabase.js';
import { AUTO_EVENTS, awardAuto, localConfig, localTitles, normalizeConfig, normalizeTitles, saveLocalGamification, levelTitle, type GamificationConfig } from '../lib/gamification.js';
import type { MediaAdapter, MediaParticipantState } from '../media/MediaAdapter';
import type { BoardSyncController, PresencePeer, StudentBoardSnapshot } from '../realtime/board-sync';
import { levelFor } from '../components/RoomPoints';
import {
  DEFAULT_ALLOWED_TOOLS,
  friendlyRoomError,
  isMissingRpcError,
  type EffectivePermissions,
  type RoomPermissionsHandle
} from '../realtime/permissions';
import type {
  ChatMessageRow,
  PollResponseRow,
  PollRow,
  SessionParticipantRow,
  SessionRow
} from '../types/classroom';

export type ClassroomTabId = 'properties' | 'participants' | 'chat' | 'activities' | 'tools' | 'layers' | 'fonts' | 'settings' | 'media';

export interface RaisedHandEntry {
  userId: string;
  name: string;
  raisedAt: number;
}

interface SyncedTimerState {
  status: 'idle' | 'running' | 'paused';
  totalSec: number;
  remainingSec: number;
  endsAt: number | null;
}

interface ChatAttachmentMeta {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind?: 'voice' | 'file';
  durationSec?: number;
  storagePath?: string;
  inlineUrl?: string;
}

interface DirectPrivateMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: 'teacher' | 'student';
  recipientId: string;
  recipientName: string;
  content: string;
  attachments?: ChatAttachmentMeta[];
  createdAt: string;
}

export interface ClassroomPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: ClassroomTabId;
  onActiveTabChange: (tab: ClassroomTabId) => void;
  session: SessionRow;
  perms: EffectivePermissions;
  participants: SessionParticipantRow[];
  peers: PresencePeer[];
  peerProfiles: Record<string, { full_name: string; email: string }>;
  syncStatus: 'connecting' | 'connected' | 'reconnecting' | 'offline';
  mediaAdapter: MediaAdapter | null;
  mediaParticipants: MediaParticipantState[];
  mediaPanelOpen: boolean;
  onToggleMediaPanel: () => void;
  permHandle: RoomPermissionsHandle | null;
  boardSync: BoardSyncController | null;
  onEndSession: () => Promise<void>;
  endingSession: boolean;
  mediaNode?: React.ReactNode;
}

const TOOL_PRESETS: Array<{ label: string; canDraw: boolean; tools: string[] }> = [
  { label: 'رسم حر وممحاة فقط', canDraw: true, tools: ['selection', 'hand', 'freedraw', 'eraser'] },
  {
    label: 'كل الأدوات الأساسية',
    canDraw: true,
    tools: ['selection', 'hand', 'freedraw', 'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'text', 'image', 'emoji', 'eraser', 'laser']
  },
  { label: 'قراءة فقط', canDraw: false, tools: ['selection', 'hand'] }
];

function playTimerChime(): void {
  const boardVol = getEffectiveBoardVolume();
  if (boardVol <= 0) return;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx: AudioContext = new AudioCtx();
    const notes = [523.25, 659.25, 783.99]; // C5 E5 G5 soft chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.14 * boardVol), t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.6);
    });
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1500);
  } catch {}
}

function formatTimerClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatMsgTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isSafeAttachmentUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.startsWith('https://') ||
    url.startsWith('http://') ||
    url.startsWith('blob:') ||
    url.startsWith('data:')
  );
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة الملف'));
    reader.readAsDataURL(file);
  });
}

function getAttachmentIcon(mime: string, name: string) {
  const lower = `${mime} ${name}`.toLowerCase();
  if (mime.startsWith('image/')) return ImageIcon;
  if (mime.startsWith('video/')) return FileVideo;
  if (mime.startsWith('audio/')) return FileAudio;
  if (/\.(zip|rar|7z|tar|gz)$/.test(lower)) return FileArchive;
  if (/\.(js|ts|tsx|jsx|json|html|css|py|md|sql|xml|yml)$/.test(lower)) return FileCode;
  if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv)$/.test(lower)) return FileText;
  return FileIcon;
}

const CHAT_ENVELOPE_PREFIX = '__NB_CHAT_V1__:';

function encodeChatContent(text: string, attachments: ChatAttachmentMeta[]): string {
  if (!attachments.length) return text;
  const payload = {
    t: text,
    a: attachments.map((att) => ({
      id: att.id,
      n: att.name.slice(0, 120),
      s: att.size,
      m: att.mimeType,
      ...(att.kind ? { k: att.kind } : {}),
      ...(att.durationSec ? { d: att.durationSec } : {}),
      ...(att.storagePath ? { p: att.storagePath } : {}),
      ...(att.inlineUrl ? { u: att.inlineUrl } : {})
    }))
  };
  return CHAT_ENVELOPE_PREFIX + JSON.stringify(payload);
}

function decodeChatContent(raw: string): { text: string; attachments: ChatAttachmentMeta[] } {
  if (!raw || !raw.startsWith(CHAT_ENVELOPE_PREFIX)) {
    return { text: raw || '', attachments: [] };
  }
  try {
    const parsed = JSON.parse(raw.slice(CHAT_ENVELOPE_PREFIX.length));
    const atts: ChatAttachmentMeta[] = Array.isArray(parsed?.a)
      ? parsed.a
          .filter((item: any) => item && typeof item.n === 'string')
          .map((item: any) => ({
            id: String(item.id || Math.random()),
            name: String(item.n),
            size: Number(item.s) || 0,
            mimeType: String(item.m || 'application/octet-stream'),
            kind: item.k === 'voice' ? ('voice' as const) : ('file' as const),
            durationSec: item.d ? Number(item.d) : undefined,
            storagePath: typeof item.p === 'string' ? item.p : undefined,
            inlineUrl: typeof item.u === 'string' && isSafeAttachmentUrl(item.u) ? item.u : undefined
          }))
      : [];
    return {
      text: typeof parsed?.t === 'string' ? parsed.t : '',
      attachments: atts
    };
  } catch {
    return { text: raw, attachments: [] };
  }
}

/** Row count from an RPC result: number, row array, or {count|admitted_count|…}. */
function rpcCount(data: unknown): number | null {
  if (typeof data === 'number' && Number.isFinite(data)) return data;
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    for (const key of ['admitted_count', 'count', 'admitted', 'updated_count', 'row_count', 'affected']) {
      const value = rec[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
  }
  return null;
}

/** Returned row from an RPC result (row, [row], or {row/data}); null if none. */
function rpcRow<T extends { id?: unknown }>(data: unknown): T | null {
  if (Array.isArray(data)) {
    const first = data[0] as T | undefined;
    return first && typeof first === 'object' && 'id' in first ? first : null;
  }
  if (data && typeof data === 'object') {
    if ('id' in (data as Record<string, unknown>)) return data as T;
    const nested = (data as Record<string, unknown>).row ?? (data as Record<string, unknown>).data;
    if (nested && typeof nested === 'object' && 'id' in (nested as Record<string, unknown>)) {
      return nested as T;
    }
  }
  return null;
}

export const ClassroomPanel: React.FC<ClassroomPanelProps> = ({
  open,
  onOpenChange,
  activeTab,
  onActiveTabChange,
  session,
  perms,
  participants,
  peers,
  peerProfiles,
  syncStatus,
  mediaAdapter,
  mediaParticipants,
  mediaPanelOpen,
  onToggleMediaPanel,
  permHandle,
  boardSync,
  onEndSession,
  endingSession,
  mediaNode
}) => {
  const isTeacher = perms.role === 'teacher';
  const { boardVolume01 } = useAudioOutput();
  const waitingParticipants = useMemo(
    () => participants.filter((p) => p.status === 'waiting'),
    [participants]
  );
  const admittedStudents = useMemo(
    () => participants.filter((p) => p.status === 'admitted'),
    [participants]
  );
  const mediaByUserId = useMemo(
    () => new Map(mediaParticipants.map((m) => [m.userId, m])),
    [mediaParticipants]
  );
  const allowedToolSet = useMemo(
    () => new Set(Array.isArray(session.allowed_tools) ? session.allowed_tools : DEFAULT_ALLOWED_TOOLS),
    [session.allowed_tools]
  );

  // Copy room code & motivational effects state
  const [copiedRoomCode, setCopiedRoomCode] = useState(false);
  const [reactionTargetStudentId, setReactionTargetStudentId] = useState<string>('');
  const [pointsCfg, setPointsCfg] = useState<{enabled:boolean;correct:number;participation:number}>({enabled:true,correct:10,participation:2});
  const [levelTitles, setLevelTitles] = useState<string[]>(() => localTitles());
  const [autoCfg, setAutoCfg] = useState<GamificationConfig>(() => localConfig());
  const [pointsDelta, setPointsDelta] = useState(5);
  const [pointsStudentId, setPointsStudentId] = useState('');
  useEffect(() => {
    if (!supabase) return;
    void supabase.rpc('get_my_points', { p_session_id: session.id }).then(({data}) => {
      if (data) { const d=data as any; setPointsCfg({enabled:d.points_enabled!==false,correct:Number(d.points_correct??10),participation:Number(d.points_participation??2)});
        if (d.level_titles) setLevelTitles(normalizeTitles(d.level_titles));
        if (d.auto_config) { const c=normalizeConfig(d.auto_config); setAutoCfg(c); setPointsCfg(prev=>({...prev,enabled:c.enabled,correct:c.events.poll_correct.points,participation:c.events.reaction.points})); } }
    });
  }, [session.id]);

  // Student details (attendance tab, teacher only)
  interface StudentDetails {
    student_id: string; full_name: string; email?: string; avatar_url?: string | null;
    status: string; joined_at?: string; admitted_at?: string | null; left_at?: string | null;
    total_seconds: number; participant_updated_at?: string;
    session_points: number | null; total_points: number | null; level_titles?: string[];
  }
  const [studentDetails, setStudentDetails] = useState<StudentDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState('');
  const [boardSnapshot, setBoardSnapshot] = useState<StudentBoardSnapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState('');
  const [detailsNow, setDetailsNow] = useState(Date.now());
  useEffect(() => {
    if (!studentDetails) return;
    const id = window.setInterval(() => setDetailsNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [studentDetails]);

  const loadBoardSnapshot = useCallback(async (studentId: string) => {
    setSnapshotLoading(true); setSnapshotError('');
    try {
      if (!boardSync) throw new Error('الاتصال بالحصة غير جاهز بعد');
      setBoardSnapshot(await boardSync.requestStudentBoardSnapshot(studentId));
    } catch (err: any) {
      setSnapshotError(String(err?.message || 'تعذر التقاط لقطة سبورة الطالب'));
    } finally { setSnapshotLoading(false); }
  }, [boardSync]);

  const openStudentDetails = useCallback(async (part: SessionParticipantRow) => {
    const info = peerProfiles[part.user_id];
    setBoardSnapshot(null); setSnapshotError(''); setDetailsError('');
    setStudentDetails({
      student_id: part.user_id, full_name: info?.full_name || 'طالب', email: info?.email,
      status: part.status, joined_at: part.joined_at, admitted_at: part.admitted_at,
      left_at: part.left_at, total_seconds: part.total_seconds || 0,
      participant_updated_at: part.updated_at, session_points: null, total_points: null,
      level_titles: levelTitles
    });
    setDetailsLoading(true);
    try {
      if (!supabase) throw new Error('غير متصل');
      const { data, error } = await supabase.rpc('get_student_session_details', {
        p_session_id: session.id, p_student_id: part.user_id
      });
      if (error) throw error;
      const d = data as any;
      setStudentDetails({
        student_id: d.student_id, full_name: d.full_name, email: d.email,
        avatar_url: d.avatar_url, status: d.status, joined_at: d.joined_at,
        admitted_at: d.admitted_at, left_at: d.left_at,
        total_seconds: Number(d.total_seconds || 0),
        participant_updated_at: d.participant_updated_at,
        session_points: Number(d.session_points ?? 0),
        total_points: Number(d.total_points ?? 0),
        level_titles: normalizeTitles(d.level_titles ?? levelTitles)
      });
    } catch (err: any) {
      // RPC not deployed yet: keep participant data, try session points directly.
      try {
        const { data } = await supabase!.from('session_points').select('points')
          .eq('session_id', session.id).eq('student_id', part.user_id).maybeSingle();
        if (data) setStudentDetails(prev => prev ? { ...prev, session_points: Number((data as any).points || 0) } : prev);
      } catch {}
      setDetailsError('بعض البيانات غير متاحة بعد — شغّل تحديث قاعدة البيانات الخاص ببيانات الطالب');
    } finally { setDetailsLoading(false); }
    if (part.status === 'admitted' && peers.some(pr => pr.userId === part.user_id)) {
      void loadBoardSnapshot(part.user_id);
    } else if (part.status === 'admitted') {
      setSnapshotError('الطالب غير متصل الآن، فلا توجد لقطة حية لسبورته');
    } else {
      setSnapshotError('اللقطة متاحة بعد قبول الطالب ودخوله الحصة');
    }
  }, [boardSync, levelTitles, loadBoardSnapshot, peerProfiles, peers, session.id]);

  const fmtDateTime = (iso?: string | null) => iso
    ? new Date(iso).toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: 'numeric', month: 'numeric' })
    : '—';
  const fmtDuration = (sec: number) => {
    const t = Math.max(0, Math.floor(sec));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), ss = t % 60;
    return h > 0 ? `${h} ساعة و${m} دقيقة` : m > 0 ? `${m} دقيقة و${ss} ثانية` : `${ss} ثانية`;
  };
  const liveDurationSec = (d: StudentDetails) => {
    let sec = d.total_seconds || 0;
    if (d.status === 'admitted' && !d.left_at && d.participant_updated_at) {
      const lag = (detailsNow - new Date(d.participant_updated_at).getTime()) / 1000;
      if (lag > 0 && lag < 120) sec += lag;
    }
    return sec;
  };

  // Properties/layers/fonts render directly into side-tab hosts (no DOM move).
  const sideHostRef = useCallback((id: string) => (node: HTMLDivElement | null) => {
    if (node) registerSideHost(id, node);
  }, []);
  const settingsHostRef = useCallback((node: HTMLDivElement | null) => {
    if (node && !node.dataset.built) { node.dataset.built='1';
      void import('../features/settings-modal').then(m=>m.renderSettingsTabs(node,'panels')); }
  }, []);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const tab = String((e as CustomEvent).detail || 'properties') as ClassroomTabId;
      onOpenChange(true); onActiveTabChange(tab);
    };
    window.addEventListener('nb-open-side-tab', onOpen);
    return () => window.removeEventListener('nb-open-side-tab', onOpen);
  }, [onOpenChange, onActiveTabChange]);

  // Hand Raise Queue (synced via Realtime Presence + broadcast)
  const [raisedHands, setRaisedHands] = useState<RaisedHandEntry[]>([]);
  const [agentHands, setAgentHands] = useState<RaisedHandEntry[]>([]);
  const allRaisedHands = useMemo(() => [...raisedHands, ...agentHands], [raisedHands, agentHands]);
  const myHandRaised = useMemo(
    () => raisedHands.some((h) => h.userId === perms.userId),
    [raisedHands, perms.userId]
  );

  // Synced Class Countdown Timer
  const [timerMinInput, setTimerMinInput] = useState(5);
  const [timerSecInput, setTimerSecInput] = useState(0);
  const [timerState, setTimerState] = useState<SyncedTimerState>({
    status: 'idle',
    totalSec: 300,
    remainingSec: 300,
    endsAt: null
  });
  const [displaySeconds, setDisplaySeconds] = useState(300);
  const chimedEndsAtRef = useRef<number | null>(null);

  // Polls / Quick Quizzes
  const [polls, setPolls] = useState<PollRow[]>([]);
  const [pollResponses, setPollResponses] = useState<PollResponseRow[]>([]);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState<Array<{ label: string; isCorrect: boolean }>>([
    { label: 'الاختيار الأول', isCorrect: false },
    { label: 'الاختيار الثاني', isCorrect: false }
  ]);
  const [pollFormError, setPollFormError] = useState<string | null>(null);
  const [pollAllowMulti, setPollAllowMulti] = useState(false);
  const [creatingPoll, setCreatingPoll] = useState(false);
  const shownModalPollIdsRef = useRef<Set<string>>(new Set());

  // Persistent Chat (`chat_messages` + optional teacher direct target + attachments + voice notes)
  const [dbMessages, setDbMessages] = useState<ChatMessageRow[]>([]);
  const [privateMessages, setPrivateMessages] = useState<DirectPrivateMessage[]>([]);
  const [chatTarget, setChatTarget] = useState<'group' | 'student'>('group');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [chatDraft, setChatDraft] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<
    Array<{ id: string; file: File; kind: 'file' | 'voice'; durationSec?: number; previewUrl?: string }>
  >([]);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceRecordSec, setVoiceRecordSec] = useState(0);
  const [sendingChat, setSendingChat] = useState(false);
  const [unreadChat, setUnreadChat] = useState(0);
  const [extraProfiles, setExtraProfiles] = useState<Record<string, string>>({});
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [failedUrlPaths, setFailedUrlPaths] = useState<Record<string, boolean>>({});

  const activityChannelRef = useRef<any>(null);
  const activitySubscribedRef = useRef(false);
  const timerStateRef = useRef<SyncedTimerState>(timerState);
  timerStateRef.current = timerState;
  const privateMessagesRef = useRef<DirectPrivateMessage[]>(privateMessages);
  privateMessagesRef.current = privateMessages;
  const userNameRef = useRef(perms.userName);
  userNameRef.current = perms.userName;
  const peerProfilesRef = useRef(peerProfiles);
  peerProfilesRef.current = peerProfiles;
  const extraProfilesRef = useRef(extraProfiles);
  extraProfilesRef.current = extraProfiles;
  const signedUrlsRef = useRef(signedUrls);
  signedUrlsRef.current = signedUrls;
  const resolvingPathsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatFileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voiceStartedAtRef = useRef<number>(0);
  const openStateRef = useRef({ open, activeTab, unreadChat });
  openStateRef.current = { open, activeTab, unreadChat };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep selected student valid for private chat (strictly exclude teacher & self)
  const studentOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of admittedStudents) {
      if (p.user_id === perms.userId || p.user_id === session.teacher_id) continue;
      const peerName = peers.find((pr) => pr.userId === p.user_id)?.name;
      map.set(
        p.user_id,
        peerProfiles[p.user_id]?.full_name || extraProfiles[p.user_id] || peerName || 'طالب'
      );
    }
    for (const peer of peers) {
      if (
        peer.role === 'student' &&
        peer.userId !== perms.userId &&
        peer.userId !== session.teacher_id &&
        !map.has(peer.userId)
      ) {
        map.set(peer.userId, peer.name || 'طالب');
      }
    }
    return Array.from(map.entries()).map(([userId, name]) => ({ userId, name }));
  }, [admittedStudents, extraProfiles, peerProfiles, peers, perms.userId, session.teacher_id]);

  useEffect(() => {
    if (!studentOptions.length) {
      if (selectedStudentId) setSelectedStudentId('');
    } else if (!selectedStudentId || !studentOptions.some((s) => s.userId === selectedStudentId)) {
      setSelectedStudentId(studentOptions[0].userId);
    }
  }, [studentOptions, selectedStudentId]);

  // AI Agent events -> chat / hand queue / reactions (clear AI badge in name)
  useEffect(() => {
    const onAgent = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      const ev = detail.event; const agent = detail.agent;
      if (!ev) return;
      const agentName = `🤖 ${ev.meta?.agentName || agent?.name || 'AI'} (AI)`;
      const senderId = `ai-agent:${ev.agent_id}`;
      if (ev.event_type === 'chat' && ev.content) {
        setExtraProfiles((prev) => ({ ...prev, [senderId]: agentName }));
        setDbMessages((prev) => prev.some((m) => m.id === ev.id) ? prev : [...prev, {
          id: ev.id, session_id: session.id, sender_id: senderId,
          content: String(ev.content), created_at: ev.created_at,
        } as ChatMessageRow]);
        if (!openStateRef.current.open || openStateRef.current.activeTab !== 'chat') setUnreadChat((c) => c + 1);
      } else if (ev.event_type === 'raise_hand') {
        setAgentHands((prev) => prev.some((h) => h.userId === senderId) ? prev
          : [...prev, { userId: senderId, name: agentName, raisedAt: Date.now() }]);
        window.setTimeout(() => setAgentHands((prev) => prev.filter((h) => h.userId !== senderId)), 45000);
        if (isTeacher) toast(`${agentName} رفع إيده ✋`);
      } else if (ev.event_type === 'reaction' && !detail.local) {
        triggerReactionBurst({ effectId: String(ev.meta?.effectId || 'applause') as any, senderName: agentName });
      } else if (ev.event_type === 'poll_answer' && isTeacher) {
        toast(`${agentName} جاوب على الاستطلاع`, 'ok');
      }
    };
    window.addEventListener('nb-ai-agent-event', onAgent);
    return () => window.removeEventListener('nb-ai-agent-event', onAgent);
  }, [isTeacher, session.id]);

  // Register top-bar buttons (#nb-btn-classroom & #nb-btn-chat)
  const refreshClassroomBtn = useCallback(() => {
    const btn = $<HTMLButtonElement>('#nb-btn-classroom');
    if (btn) {
      btn.style.display = '';
      const alertCount = isTeacher ? waitingParticipants.length + allRaisedHands.length : 0;
      const badge = alertCount > 0 ? `<span class="nb-badge">${alertCount}</span>` : '';
      btn.innerHTML = ic('shield', 17) + badge;
      btn.classList.toggle('on', open);
      btn.setAttribute('data-tip', open ? 'إخفاء نافذة إدارة الحصة' : 'إدارة الحصة التفاعلية');
    }

    const chatBtn = $<HTMLButtonElement>('#nb-btn-chat');
    if (chatBtn) {
      chatBtn.style.display = '';
      const isChatActive = open && activeTab === 'chat';
      const badge = !isChatActive && unreadChat > 0 ? `<span class="nb-badge">${Math.min(99, unreadChat)}</span>` : '';
      chatBtn.innerHTML = ic('messageSquare', 17) + badge;
      chatBtn.classList.toggle('on', isChatActive);
      chatBtn.setAttribute('data-tip', isChatActive ? 'إغلاق الدردشة' : 'دردشة الحصة');
    }
  }, [activeTab, isTeacher, open, raisedHands.length, unreadChat, waitingParticipants.length]);

  useEffect(() => {
    registerHooks({
      toggleClassroomWin: () => onOpenChange(!openStateRef.current.open),
      toggleChat: () => {
        const s = openStateRef.current;
        if (s.open && s.activeTab === 'chat') {
          onOpenChange(false);
        } else {
          onActiveTabChange('chat');
          onOpenChange(true);
          setUnreadChat(0);
        }
      },
      refreshClassroomBtn
    });
    refreshClassroomBtn();
  }, [onActiveTabChange, onOpenChange, refreshClassroomBtn]);

  useEffect(() => {
    if (open && activeTab === 'chat') setUnreadChat(0);
  }, [open, activeTab]);

  // Countdown tick effect
  useEffect(() => {
    if (timerState.status !== 'running' || !timerState.endsAt) {
      setDisplaySeconds(timerState.remainingSec);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((timerState.endsAt! - Date.now()) / 1000));
      setDisplaySeconds(rem);
      if (rem === 0 && chimedEndsAtRef.current !== timerState.endsAt) {
        chimedEndsAtRef.current = timerState.endsAt;
        playTimerChime();
        toast('انتهى وقت المؤقت!', 'info');
        if (isTeacher) {
          setTimerState((prev) => ({
            ...prev,
            status: 'idle',
            remainingSec: 0,
            endsAt: null
          }));
        }
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [isTeacher, timerState]);

  // Subscribe to Activities Realtime channel (Hand Raise Presence, Timer, Poll Ping, Direct Chat)
  useEffect(() => {
    if (!supabase) return;
    activitySubscribedRef.current = false;
    const ch = supabase.channel(`act:${session.id}`, {
      config: {
        broadcast: { self: false },
        presence: { key: perms.userId }
      }
    });
    activityChannelRef.current = ch;

    const syncHandsFromPresence = () => {
      const state = ch.presenceState<{ userId: string; name: string; handRaisedAt: number | null }>();
      const list: RaisedHandEntry[] = [];
      for (const entries of Object.values(state)) {
        const latest = entries[entries.length - 1];
        if (latest?.userId && latest.handRaisedAt) {
          list.push({
            userId: latest.userId,
            name: latest.name || 'طالب',
            raisedAt: Number(latest.handRaisedAt)
          });
        }
      }
      list.sort((a, b) => a.raisedAt - b.raisedAt);
      setRaisedHands(list);
    };

    ch.on('presence', { event: 'sync' }, syncHandsFromPresence)
      .on('broadcast', { event: 'hand-lower' }, ({ payload }: any) => {
        if (!payload || payload.targetUserId !== perms.userId) return;
        void ch.track({
          userId: perms.userId,
          name: userNameRef.current,
          handRaisedAt: null
        });
        toast(payload.granted ? 'سمح لك المعلم بالتحدث والكتابة' : 'قام المعلم بخفض يدك', 'ok');
      })
      .on('broadcast', { event: 'class-timer' }, ({ payload }: any) => {
        if (!payload) return;
        setTimerState({
          status: payload.status || 'idle',
          totalSec: Number(payload.totalSec || 0),
          remainingSec: Number(payload.remainingSec || 0),
          endsAt: payload.endsAt ? Number(payload.endsAt) : null
        });
      })
      .on('broadcast', { event: 'timer-request' }, () => {
        if (!isTeacher) return;
        void ch.send({
          type: 'broadcast',
          event: 'class-timer',
          payload: timerStateRef.current
        });
      })
      .on('broadcast', { event: 'public-chat' }, ({ payload }: any) => {
        const row = payload?.row as ChatMessageRow | undefined;
        if (!row?.id) return;
        if (payload?.senderName && row.sender_id && row.sender_id !== perms.userId) {
          setExtraProfiles((prev) =>
            prev[row.sender_id] ? prev : { ...prev, [row.sender_id]: String(payload.senderName) }
          );
        }
        setDbMessages((prev) => {
          if (prev.some((m) => m.id === row.id)) return prev;
          return [...prev, row].sort(
            (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
          );
        });
        if (
          row.sender_id !== perms.userId &&
          (!openStateRef.current.open || openStateRef.current.activeTab !== 'chat')
        ) {
          setUnreadChat((c) => c + 1);
        }
      })
      .on('broadcast', { event: 'direct-chat' }, ({ payload }: any) => {
        if (!payload || !payload.id) return;
        if (!isTeacher && payload.recipientId !== perms.userId && payload.senderId !== perms.userId) {
          return;
        }
        setPrivateMessages((prev) =>
          prev.some((m) => m.id === payload.id) ? prev : [...prev, payload]
        );
        if (
          payload.senderId !== perms.userId &&
          (!openStateRef.current.open || openStateRef.current.activeTab !== 'chat')
        ) {
          setUnreadChat((c) => c + 1);
          toast(`رسالة خاصة من ${payload.senderName || 'المعلم'}`, 'info');
        }
      })
      .on('broadcast', { event: 'direct-chat-sync-req' }, ({ payload }: any) => {
        if (!isTeacher || !payload?.requesterId) return;
        const forStudent = privateMessagesRef.current.filter(
          (m) => m.recipientId === payload.requesterId
        );
        for (const msg of forStudent) {
          void ch.send({
            type: 'broadcast',
            event: 'direct-chat',
            payload: msg
          });
        }
      })
      .on('broadcast', { event: 'class-reaction' }, ({ payload }: any) => {
        if (!payload?.effectId) return;
        triggerReactionBurst({
          effectId: String(payload.effectId),
          senderName: payload.senderName ? String(payload.senderName) : undefined,
          targetName: payload.targetName ? String(payload.targetName) : undefined
        });
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          activityChannelRef.current = ch;
          activitySubscribedRef.current = true;
          await ch.track({
            userId: perms.userId,
            name: userNameRef.current,
            handRaisedAt: null
          });
          if (!isTeacher) {
            void ch.send({
              type: 'broadcast',
              event: 'timer-request',
              payload: { requesterId: perms.userId }
            });
            void ch.send({
              type: 'broadcast',
              event: 'direct-chat-sync-req',
              payload: { requesterId: perms.userId }
            });
          }
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
          activitySubscribedRef.current = false;
        }
      });

    return () => {
      activitySubscribedRef.current = false;
      activityChannelRef.current = null;
      destroyReactionStage();
      void supabase?.removeChannel(ch);
    };
  }, [isTeacher, perms.userId, session.id]);

  // Load & Subscribe to Polls + Poll Responses
  const loadPollsAndResponses = useCallback(async () => {
    if (!supabase) return;
    const [{ data: pData }, { data: rData }] = await Promise.all([
      supabase
        .from('polls')
        .select('*')
        .eq('session_id', session.id)
        .order('created_at', { ascending: false }),
      supabase.from('poll_responses').select('*').eq('session_id', session.id)
    ]);
    if (pData) setPolls(pData as PollRow[]);
    if (rData) setPollResponses(rData as PollResponseRow[]);
  }, [session.id]);

  useEffect(() => {
    if (!supabase) return;
    void loadPollsAndResponses();

    const ch = supabase
      .channel(`polls-db:${session.id}:${perms.userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'polls', filter: `session_id=eq.${session.id}` },
        () => void loadPollsAndResponses()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'poll_responses', filter: `session_id=eq.${session.id}` },
        () => void loadPollsAndResponses()
      )
      .subscribe();

    // Polling fallback: if Realtime delivery is delayed/disabled, an active
    // poll still reaches students within a few seconds.
    const pollTimer = window.setInterval(() => void loadPollsAndResponses(), 5000);

    return () => {
      window.clearInterval(pollTimer);
      void supabase?.removeChannel(ch);
    };
  }, [loadPollsAndResponses, perms.userId, session.id]);

  // Student nbModal popup when an active unanswered poll appears
  const openStudentPollModal = useCallback(
    (poll: PollRow) => {
      const opts = Array.isArray(poll.options) ? poll.options : [];
      const selected = new Set<number>();
      const wrap = el('div', { class: 'nb-poll-modal', style: 'display:flex;flex-direction:column;gap:10px' });
      const qEl = el(
        'div',
        { style: 'font-size:15px;font-weight:700;color:#F4F7FF;line-height:1.6' },
        esc(poll.question)
      );
      wrap.appendChild(qEl);

      if (poll.allow_multiple) {
        wrap.appendChild(
          el('div', { style: 'font-size:11px;color:#A8B6D8' }, 'يمكنك اختيار أكثر من إجابة')
        );
      }

      const list = el('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-top:4px' });
      opts.forEach((opt, idx) => {
        const label = formatPollOptionLabel(opt, idx);
        const row = el('label', {
          style:
            'display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:#0A1226;cursor:pointer;color:#F4F7FF;font-size:13px'
        });
        const inp = el('input', {
          type: poll.allow_multiple ? 'checkbox' : 'radio',
          name: `poll_${poll.id}`,
          style: 'accent-color:#2E7CF6;width:16px;height:16px'
        }) as HTMLInputElement;
        inp.onchange = () => {
          if (!poll.allow_multiple) selected.clear();
          if (inp.checked) selected.add(idx);
          else selected.delete(idx);
        };
        row.append(inp, el('span', {}, esc(label)));
        list.appendChild(row);
      });
      wrap.appendChild(list);

      nbModal('استطلاع / سؤال سريع', 'sparkle', wrap, [
        {
          label: 'إرسال الإجابة',
          icon: 'check',
          cls: 'primary',
          onClick: async () => {
            if (!selected.size) {
              toast('اختر إجابة واحدة على الأقل', 'err');
              return;
            }
            if (!supabase) return;
            const chosen = Array.from(selected).sort((a, b) => a - b);
            const { error } = await supabase.from('poll_responses').upsert(
              {
                poll_id: poll.id,
                session_id: session.id,
                student_id: perms.userId,
                selected_options: chosen
              },
              { onConflict: 'poll_id,student_id' }
            );
            if (error) {
              toast(friendlyRoomError(error, 'تعذر إرسال الإجابة — جرّب تاني بعد لحظة.'), 'err');
              return;
            }
            void supabase.from('engagement_logs').insert({
              session_id: session.id,
              student_id: perms.userId,
              event_type: 'poll_answer',
              meta: { pollId: poll.id, selectedOptions: chosen }
            });
            nbCloseModal();
            toast('تم إرسال إجابتك بنجاح', 'ok');
            void loadPollsAndResponses();
          }
        },
        { label: 'لاحقاً', onClick: nbCloseModal }
      ]);
    },
    [loadPollsAndResponses, perms.userId, session.id]
  );

  useEffect(() => {
    if (isTeacher) return;
    const activePoll = polls.find((p) => p.is_active);
    if (!activePoll) return;
    const alreadyAnswered = pollResponses.some(
      (r) => r.poll_id === activePoll.id && r.student_id === perms.userId
    );
    if (alreadyAnswered || shownModalPollIdsRef.current.has(activePoll.id)) return;
    shownModalPollIdsRef.current.add(activePoll.id);
    openStudentPollModal(activePoll);
  }, [isTeacher, openStudentPollModal, perms.userId, pollResponses, polls]);

  // Load & Subscribe to Persistent Chat (`chat_messages`)
  const loadChatMessages = useCallback(async () => {
    if (!supabase) return;
    const { data } = await supabase
      .from('chat_messages')
      .select('*')
      .eq('session_id', session.id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (data) {
      const list = (data as ChatMessageRow[]).slice().reverse();
      setDbMessages((prev) => {
        const mergedMap = new Map<string, ChatMessageRow>();
        for (const row of prev) mergedMap.set(row.id, row);
        for (const row of list) mergedMap.set(row.id, row);
        return Array.from(mergedMap.values()).sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );
      });
      const missingIds = Array.from(new Set(list.map((m) => m.sender_id))).filter(
        (uid) =>
          uid !== perms.userId &&
          !peerProfilesRef.current[uid] &&
          !extraProfilesRef.current[uid]
      );
      if (missingIds.length) {
        const { data: profs } = await supabase
          .from('profiles')
          .select('id, full_name')
          .in('id', missingIds);
        if (profs?.length) {
          setExtraProfiles((prev) => {
            const next = { ...prev };
            for (const pr of profs) next[pr.id] = pr.full_name;
            return next;
          });
        }
      }
    }
  }, [perms.userId, session.id]);

  useEffect(() => {
    if (!supabase) return;
    void loadChatMessages();
    const ch = supabase
      .channel(`chat-db:${session.id}:${perms.userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `session_id=eq.${session.id}` },
        (payload) => {
          const row = payload.new as ChatMessageRow;
          setDbMessages((prev) => {
            if (prev.some((m) => m.id === row.id)) return prev;
            return [...prev, row].sort(
              (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
            );
          });
          if (
            row.sender_id !== perms.userId &&
            !peerProfilesRef.current[row.sender_id] &&
            !extraProfilesRef.current[row.sender_id]
          ) {
            void supabase
              ?.from('profiles')
              .select('id, full_name')
              .eq('id', row.sender_id)
              .maybeSingle()
              .then(({ data: pr }) => {
                if (pr?.id && pr.full_name) {
                  setExtraProfiles((prev) => ({ ...prev, [pr.id]: pr.full_name }));
                }
              });
          }
          if (
            row.sender_id !== perms.userId &&
            (!openStateRef.current.open || openStateRef.current.activeTab !== 'chat')
          ) {
            setUnreadChat((c) => c + 1);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'chat_messages', filter: `session_id=eq.${session.id}` },
        (payload) => {
          const row = payload.new as ChatMessageRow;
          if (!row?.id) return;
          setDbMessages((prev) => prev.map((m) => (m.id === row.id ? row : m)));
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'chat_messages', filter: `session_id=eq.${session.id}` },
        (payload) => {
          const oldRow = payload.old as { id?: string } | undefined;
          if (oldRow?.id) {
            setDbMessages((prev) => prev.filter((m) => m.id !== oldRow.id));
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void loadChatMessages();
        }
      });

    return () => {
      void supabase?.removeChannel(ch);
    };
  }, [loadChatMessages, perms.userId, session.id]);

  useEffect(() => {
    if (open && activeTab === 'chat' && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [open, activeTab, dbMessages.length, privateMessages.length]);

  useEffect(() => {
    syncBoardMediaDom();
  }, [boardVolume01, dbMessages.length, privateMessages.length]);

  // Merged timeline of DB group messages & direct private teacher->student messages
  const mergedMessages = useMemo(() => {
    const pub = dbMessages.map((m) => {
      const decoded = decodeChatContent(m.content);
      return {
        id: m.id,
        senderId: m.sender_id,
        senderName:
          m.sender_id === perms.userId
            ? perms.userName
            : m.sender_id === session.teacher_id
            ? 'المعلم'
            : peerProfiles[m.sender_id]?.full_name || extraProfiles[m.sender_id] || 'مشارك',
        isTeacherSender: m.sender_id === session.teacher_id,
        isPrivate: false,
        recipientName: null as string | null,
        content: decoded.text,
        attachments: decoded.attachments,
        createdAt: m.created_at
      };
    });
    const priv = privateMessages.map((m) => {
      const decoded =
        m.attachments && m.attachments.length
          ? { text: m.content, attachments: m.attachments }
          : decodeChatContent(m.content);
      return {
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        isTeacherSender: m.senderRole === 'teacher',
        isPrivate: true,
        recipientName: m.recipientName,
        content: decoded.text,
        attachments: decoded.attachments,
        createdAt: m.createdAt
      };
    });
    return [...pub, ...priv].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
  }, [dbMessages, extraProfiles, peerProfiles, perms.userId, perms.userName, privateMessages, session.teacher_id]);

  const resolveAttachmentPath = useCallback(async (path: string, forceRetry = false) => {
    if (!supabase || !path) return;
    if (!forceRetry && (signedUrlsRef.current[path] || resolvingPathsRef.current.has(path))) return;
    resolvingPathsRef.current.add(path);
    if (forceRetry) {
      setFailedUrlPaths((prev) => {
        if (!prev[path]) return prev;
        const next = { ...prev };
        delete next[path];
        return next;
      });
    }
    try {
      let resolved: string | null = null;
      const { data } = await supabase.storage
        .from(BOARD_ASSETS_BUCKET)
        .createSignedUrl(path, 60 * 60 * 6);
      if (data?.signedUrl) {
        resolved = data.signedUrl;
      } else {
        const { data: blobData } = await supabase.storage.from(BOARD_ASSETS_BUCKET).download(path);
        if (blobData) {
          resolved = URL.createObjectURL(blobData);
        }
      }

      if (!mountedRef.current) return;
      if (resolved) {
        setSignedUrls((prev) => ({ ...prev, [path]: resolved! }));
        setFailedUrlPaths((prev) => {
          if (!prev[path]) return prev;
          const next = { ...prev };
          delete next[path];
          return next;
        });
      } else {
        setFailedUrlPaths((prev) => ({ ...prev, [path]: true }));
      }
    } catch {
      if (mountedRef.current) {
        setFailedUrlPaths((prev) => ({ ...prev, [path]: true }));
      }
    } finally {
      resolvingPathsRef.current.delete(path);
    }
  }, []);

  // Hydrate signed URLs for Storage-backed chat files and voice notes without cancelling on subsequent messages
  useEffect(() => {
    if (!supabase) return;
    const pathsToResolve = new Set<string>();
    for (const msg of mergedMessages) {
      for (const att of msg.attachments) {
        if (
          att.storagePath &&
          !signedUrlsRef.current[att.storagePath] &&
          !resolvingPathsRef.current.has(att.storagePath)
        ) {
          pathsToResolve.add(att.storagePath);
        }
      }
    }
    if (!pathsToResolve.size) return;
    void Promise.all(Array.from(pathsToResolve).map((p) => resolveAttachmentPath(p)));
  }, [mergedMessages, resolveAttachmentPath]);

  // Clean up any active voice recorder on unmount
  useEffect(() => {
    return () => {
      if (voiceTimerRef.current) {
        clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {}
      voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    };
  }, []);

  // ---- Actions ----

  const handleParticipantAction = async (
    p: SessionParticipantRow,
    patch: Partial<
      Pick<
        SessionParticipantRow,
        'status' | 'can_draw_override' | 'allowed_tools_override' | 'mic_allowed' | 'cam_allowed' | 'screen_allowed'
      >
    >
  ) => {
    if (!permHandle) return;
    const { error } = await permHandle.updateParticipantOverride(p.id, patch);
    if (error) toast(error, 'err');
  };

  const handleAdmitAll = async () => {
    if (!supabase || !waitingParticipants.length) return;
    const waitingIds = new Set(waitingParticipants.map((p) => p.id));
    const { data, error } = await supabase.rpc('admit_all_waiting', {
      p_session_id: session.id
    });

    let admittedCount: number | null = null;
    if (error && isMissingRpcError(error)) {
      // RPC not deployed yet: direct update, counting rows actually changed.
      const { data: fbData, error: fbError } = await supabase
        .from('session_participants')
        .update({ status: 'admitted' })
        .eq('session_id', session.id)
        .eq('status', 'waiting')
        .select('id');
      if (fbError) {
        toast(friendlyRoomError(fbError, 'تعذر قبول المنتظرين — جرّب تاني بعد لحظة.'), 'err');
        return;
      }
      admittedCount = fbData?.length ?? 0;
    } else if (error) {
      toast(friendlyRoomError(error, 'تعذر قبول المنتظرين — جرّب تاني بعد لحظة.'), 'err');
      return;
    } else {
      admittedCount = rpcCount(data);
    }

    // Refresh before claiming success; also the source of truth when the
    // RPC returns no count (void/boolean).
    const refreshed = await permHandle?.refreshParticipants();
    if (admittedCount === null && refreshed?.participants) {
      admittedCount = refreshed.participants.filter(
        (p) => waitingIds.has(p.id) && p.status === 'admitted'
      ).length;
    }
    if (!admittedCount || admittedCount <= 0) {
      toast('ما اتقبلش أي طالب — يمكن دخلوا بالفعل أو صلاحيتك اتغيّرت، حدّث الصفحة وجرّب تاني.', 'err');
      return;
    }
    toast(`تم قبول جميع المنتظرين (${admittedCount})`, 'ok');
  };

  const handleDisableDrawForAll = async () => {
    if (!permHandle || !supabase) return;
    const { error: policyError } = await permHandle.updateSessionPolicy({ students_can_draw: false });
    if (policyError) {
      toast(policyError, 'err');
      return;
    }
    const { error } = await supabase
      .from('session_participants')
      .update({ can_draw_override: null })
      .eq('session_id', session.id)
      .eq('status', 'admitted')
      .select('id');
    if (error) {
      toast(friendlyRoomError(error, 'تعذر منع الرسم لجميع الطلاب — جرّب تاني بعد لحظة.'), 'err');
      return;
    }
    await permHandle.refreshParticipants();
    toast('تم منع الرسم لجميع الطلاب', 'ok');
  };

  const handleToggleLockRoom = async () => {
    if (!permHandle) return;
    const next = !session.waiting_room_enabled;
    const { error } = await permHandle.updateSessionPolicy({ waiting_room_enabled: next });
    if (error) toast(error, 'err');
    else toast(next ? 'تم قفل الغرفة (تفعيل غرفة الانتظار)' : 'الغرفة مفتوحة للانضمام المباشر', 'ok');
  };

  const handleToggleAllowedTool = async (toolId: string) => {
    if (!permHandle) return;
    const current = Array.isArray(session.allowed_tools) ? session.allowed_tools : [...DEFAULT_ALLOWED_TOOLS];
    const next = current.includes(toolId)
      ? current.filter((id) => id !== toolId)
      : [...current, toolId];
    if (!next.length) {
      toast('يجب الإبقاء على أداة واحدة على الأقل', 'err');
      return;
    }
    const { error } = await permHandle.updateSessionPolicy({ allowed_tools: next });
    if (error) toast(error, 'err');
  };

  const handleApplyToolPreset = async (preset: (typeof TOOL_PRESETS)[number]) => {
    if (!permHandle) return;
    const { error } = await permHandle.updateSessionPolicy({
      students_can_draw: preset.canDraw,
      allowed_tools: preset.tools
    });
    if (error) toast(error, 'err');
    else toast(`تم تطبيق قالب: ${preset.label}`, 'ok');
  };

  const handleToggleHandRaise = async () => {
    if (!activityChannelRef.current) return;
    const nextRaised = !myHandRaised;
    await activityChannelRef.current.track({
      userId: perms.userId,
      name: perms.userName,
      handRaisedAt: nextRaised ? Date.now() : null
    });
    if (nextRaised && supabase && perms.role === 'student') {
      awardAuto(session.id, 'raise_hand');
      void supabase.from('engagement_logs').insert({
        session_id: session.id,
        student_id: perms.userId,
        event_type: 'hand_raise',
        meta: { action: 'raise' }
      });
    }
    toast(nextRaised ? 'تم رفع يدك' : 'تم خفض يدك');
  };

  const handleGrantStudentTurn = async (entry: RaisedHandEntry) => {
    const part = participants.find((p) => p.user_id === entry.userId);
    if (part) {
      await handleParticipantAction(part, { mic_allowed: true, can_draw_override: true });
    }
    if (mediaAdapter) {
      await mediaAdapter.setStudentMediaPermission(entry.userId, { mic: true });
    }
    await activityChannelRef.current?.send({
      type: 'broadcast',
      event: 'hand-lower',
      payload: { targetUserId: entry.userId, granted: true }
    });
    toast(`تم السماح لـ ${entry.name} بالتحدث والكتابة`, 'ok');
  };

  const handleDismissHand = async (entry: RaisedHandEntry) => {
    await activityChannelRef.current?.send({
      type: 'broadcast',
      event: 'hand-lower',
      payload: { targetUserId: entry.userId, granted: false }
    });
  };

  const broadcastTimer = async (next: SyncedTimerState) => {
    setTimerState(next);
    await activityChannelRef.current?.send({
      type: 'broadcast',
      event: 'class-timer',
      payload: next
    });
  };

  const handleStartTimer = async () => {
    const baseSec =
      timerState.status === 'paused' && timerState.remainingSec > 0
        ? timerState.remainingSec
        : Math.max(5, timerMinInput * 60 + timerSecInput);
    const total = timerState.status === 'paused' ? timerState.totalSec : baseSec;
    await broadcastTimer({
      status: 'running',
      totalSec: total,
      remainingSec: baseSec,
      endsAt: Date.now() + baseSec * 1000
    });
  };

  const handlePauseTimer = async () => {
    await broadcastTimer({
      status: 'paused',
      totalSec: timerState.totalSec,
      remainingSec: displaySeconds,
      endsAt: null
    });
  };

  const handleResetTimer = async () => {
    const total = Math.max(5, timerMinInput * 60 + timerSecInput);
    await broadcastTimer({
      status: 'idle',
      totalSec: total,
      remainingSec: total,
      endsAt: null
    });
  };

  const handleCreatePoll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !isTeacher || creatingPoll) return;
    const q = pollQuestion.trim();
    const trimmed = pollOptions.map((o) => ({ label: o.label.trim(), isCorrect: o.isCorrect }));
    const cleanedOpts = trimmed.filter((o) => o.label.length > 0);
    const fail = (msg: string) => {
      setPollFormError(msg);
      toast(msg, 'err');
    };
    if (!q) return fail('اكتب نص سؤال الاستطلاع أولاً.');
    if (q.length > 500) return fail('سؤال الاستطلاع طويل — الحد الأقصى 500 حرف.');
    const emptyIdx = trimmed.findIndex((o) => !o.label);
    if (cleanedOpts.length < 2)
      return fail(
        emptyIdx >= 0
          ? `الخيار ${emptyIdx + 1} فاضي — اكتب خيارين على الأقل (من 2 إلى 10 خيارات).`
          : 'اكتب خيارين على الأقل (من 2 إلى 10 خيارات).'
      );
    if (cleanedOpts.length > 10) return fail('الحد الأقصى 10 خيارات — امسح الخيارات الزيادة.');
    const longIdx = cleanedOpts.findIndex((o) => o.label.length > 200);
    if (longIdx >= 0) return fail(`الخيار ${longIdx + 1} طويل — الحد الأقصى 200 حرف لكل خيار.`);
    const seen = new Set<string>();
    for (const o of cleanedOpts) {
      const key = o.label.toLocaleLowerCase('ar-EG');
      if (seen.has(key)) return fail(`الخيار «${o.label}» مكرر — خلّي كل خيار مختلف.`);
      seen.add(key);
    }
    if (!pollAllowMulti && cleanedOpts.filter((o) => o.isCorrect).length > 1)
      return fail('حدد إجابة صحيحة واحدة بس، أو فعّل «متعدد».');
    setPollFormError(null);
    setCreatingPoll(true);
    let published: PollRow | null = null;
    try {
      const { data, error } = await supabase.rpc('create_poll', {
        p_session_id: session.id,
        p_question: q,
        p_options: cleanedOpts,
        p_allow_multiple: pollAllowMulti
      });
      if (!error && data) {
        published = data as PollRow;
      } else if (error) {
        // Older deployed create_poll only accepted string options and rejects
        // {label,isCorrect} objects with the 2-10 options message. Fall back
        // to a direct insert (RLS: session teacher) so publishing works
        // before migration-poll-options-fix.sql is applied, preserving the
        // correct-answer flags.
        const msg = String((error as any)?.message || '');
        const optionsShapeMismatch = msg.includes('اختيارات الاستطلاع') || isMissingRpcError(error);
        if (!optionsShapeMismatch) {
          fail(friendlyRoomError(error, 'تعذر نشر الاستطلاع — جرّب تاني بعد لحظة.'));
          return;
        }
        const { data: fbData, error: fbError } = await supabase
          .from('polls')
          .insert({
            session_id: session.id,
            teacher_id: perms.userId,
            question: q,
            options: cleanedOpts,
            allow_multiple: pollAllowMulti,
            is_active: true
          })
          .select('*')
          .maybeSingle();
        if (fbError || !fbData) {
          fail(
            fbError
              ? friendlyRoomError(fbError, 'تعذر نشر الاستطلاع — جرّب تاني بعد لحظة.')
              : 'ما اتنشرش الاستطلاع — حدّث الصفحة وجرّب تاني.'
          );
          return;
        }
        published = fbData as PollRow;
      }
    } finally {
      setCreatingPoll(false);
    }
    if (!published) return;
    setPolls((prev) => [published as PollRow, ...prev.filter((x) => x.id !== (published as PollRow).id)]);
    setPollQuestion('');
    setPollOptions([
      { label: 'الاختيار الأول', isCorrect: false },
      { label: 'الاختيار الثاني', isCorrect: false }
    ]);
    setPollAllowMulti(false);
    setPollFormError(null);
    toast('تم نشر الاستطلاع لجميع الطلاب', 'ok');
    void loadPollsAndResponses();
  };

  const handleClosePoll = async (pollId: string) => {
    if (!supabase || !isTeacher) return;
    const { data, error } = await supabase.rpc('close_poll', { p_poll_id: pollId });
    if (error && isMissingRpcError(error)) {
      const { data: fbData, error: fbError } = await supabase
        .from('polls')
        .update({ is_active: false, closed_at: new Date().toISOString() })
        .eq('id', pollId)
        .eq('session_id', session.id)
        .select('*')
        .maybeSingle();
      if (fbError || !fbData) {
        toast(
          fbError
            ? friendlyRoomError(fbError, 'تعذر إغلاق الاستطلاع — جرّب تاني بعد لحظة.')
            : 'ما اتقفلش الاستطلاع — يمكن اتقفل بالفعل، حدّث الصفحة وجرّب تاني.',
          'err'
        );
        void loadPollsAndResponses();
        return;
      }
    } else if (error) {
      toast(friendlyRoomError(error, 'تعذر إغلاق الاستطلاع — جرّب تاني بعد لحظة.'), 'err');
      return;
    } else if (data === false || rpcCount(data) === 0) {
      toast('ما اتقفلش الاستطلاع — يمكن اتقفل بالفعل، حدّث الصفحة وجرّب تاني.', 'err');
      void loadPollsAndResponses();
      return;
    }
    toast('تم إغلاق الاستطلاع');
    void loadPollsAndResponses();
  };

  const handleInsertPollMarkdown = (poll: PollRow) => {
    const responses = pollResponses.filter((r) => r.poll_id === poll.id);
    const opts = Array.isArray(poll.options) ? poll.options : [];
    const total = responses.length;
    const counts = opts.map((_, idx) =>
      responses.filter(
        (r) => Array.isArray(r.selected_options) && r.selected_options.includes(idx)
      ).length
    );

    const rows = opts
      .map((opt, idx) => {
        const label = formatPollOptionLabel(opt, idx).replace(/\|/g, '\\|');
        const c = counts[idx];
        const pct = total > 0 ? Math.round((c / total) * 100) : 0;
        const bar = '█'.repeat(Math.max(1, Math.round(pct / 10)));
        return `| ${label} | ${c} | ${pct}% | \`${pct > 0 ? bar : '—'}\` |`;
      })
      .join('\n');

    const md = [
      `## 📊 نتائج الاستطلاع`,
      `> **${poll.question}**`,
      '',
      `| الخيار | الأصوات | النسبة | التمثيل |`,
      `| :--- | :---: | :---: | :--- |`,
      rows,
      '',
      `**إجمالي المشاركين:** ${total}`
    ].join('\n');

    createMdBlock(md);
    toast('تم إدراج نتائج الاستطلاع على السبورة ككتلة Markdown', 'ok');
  };

  const uploadChatAttachment = async (item: {
    id: string;
    file: File;
    kind: 'file' | 'voice';
    durationSec?: number;
  }): Promise<ChatAttachmentMeta> => {
    const mimeType = item.file.type || (item.kind === 'voice' ? 'audio/webm' : 'application/octet-stream');
    if (supabase) {
      const safeFileName =
        item.file.name.replace(/[^a-zA-Z0-9._-]/g, '_') || (item.kind === 'voice' ? 'voice-note.webm' : 'file');
      // Must follow <session_id>/<auth.uid()>/... for Storage RLS
      const storagePath = `${session.id}/${perms.userId}/chat/${Date.now()}-${safeFileName}`;
      let { error: upErr } = await supabase.storage
        .from(BOARD_ASSETS_BUCKET)
        .upload(storagePath, item.file, {
          contentType: mimeType,
          upsert: false
        });
      if (upErr && mimeType !== 'application/octet-stream') {
        const retryRes = await supabase.storage
          .from(BOARD_ASSETS_BUCKET)
          .upload(storagePath, item.file, {
            contentType: 'application/octet-stream',
            upsert: false
          });
        upErr = retryRes.error;
      }
      if (!upErr) {
        const { data: signed } = await supabase.storage
          .from(BOARD_ASSETS_BUCKET)
          .createSignedUrl(storagePath, 60 * 60 * 6);
        if (signed?.signedUrl) {
          setSignedUrls((prev) => ({ ...prev, [storagePath]: signed.signedUrl }));
        }
        return {
          id: item.id,
          name: item.file.name,
          size: item.file.size,
          mimeType,
          kind: item.kind,
          durationSec: item.durationSec,
          storagePath
        };
      }
    }

    // Inline fallback only for very tiny files that still fit within chat_messages <= 2000 char constraint
    if (item.file.size <= 1200) {
      const inlineUrl = await readFileAsDataUrl(item.file);
      return {
        id: item.id,
        name: item.file.name,
        size: item.file.size,
        mimeType,
        kind: item.kind,
        durationSec: item.durationSec,
        inlineUrl
      };
    }

    throw new Error(`تعذر رفع الملف "${item.file.name}". تأكد من اتصالك وجرّب تاني.`);
  };

  const stopVoiceStreamAndTimer = () => {
    if (voiceTimerRef.current) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
    voiceStreamRef.current = null;
  };

  const handleStartVoiceRecording = async () => {
    if (isRecordingVoice) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('المتصفح الحالي لا يدعم تسجيل الرسائل الصوتية', 'err');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const mime = candidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };

      voiceStartedAtRef.current = Date.now();
      setVoiceRecordSec(0);
      setIsRecordingVoice(true);
      recorder.start(250);

      voiceTimerRef.current = setInterval(() => {
        setVoiceRecordSec(Math.max(1, Math.round((Date.now() - voiceStartedAtRef.current) / 1000)));
      }, 300);
    } catch {
      stopVoiceStreamAndTimer();
      toast('تعذر الوصول إلى الميكروفون لتسجيل رسالة صوتية', 'err');
    }
  };

  const handleCancelVoiceRecording = () => {
    const rec = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      rec.onstop = null;
      try {
        rec.stop();
      } catch {}
    }
    voiceChunksRef.current = [];
    stopVoiceStreamAndTimer();
    setIsRecordingVoice(false);
    setVoiceRecordSec(0);
  };

  const finalizeVoiceRecording = (): Promise<{
    id: string;
    file: File;
    kind: 'voice';
    durationSec: number;
    previewUrl: string;
  } | null> => {
    return new Promise((resolve) => {
      const rec = mediaRecorderRef.current;
      if (!rec || rec.state === 'inactive') {
        stopVoiceStreamAndTimer();
        setIsRecordingVoice(false);
        resolve(null);
        return;
      }
      const durationSec = Math.max(1, Math.round((Date.now() - voiceStartedAtRef.current) / 1000));
      rec.onstop = () => {
        const mimeType = rec.mimeType || 'audio/webm';
        const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(voiceChunksRef.current, { type: mimeType });
        voiceChunksRef.current = [];
        stopVoiceStreamAndTimer();
        mediaRecorderRef.current = null;
        setIsRecordingVoice(false);
        setVoiceRecordSec(0);
        if (blob.size < 256) {
          resolve(null);
          return;
        }
        const file = new File([blob], `voice-note-${Date.now()}.${ext}`, { type: mimeType });
        const previewUrl = URL.createObjectURL(blob);
        resolve({
          id: `vn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          file,
          kind: 'voice',
          durationSec,
          previewUrl
        });
      };
      try {
        rec.stop();
      } catch {
        stopVoiceStreamAndTimer();
        setIsRecordingVoice(false);
        resolve(null);
      }
    });
  };

  const handleAttachRecordedVoice = async () => {
    const item = await finalizeVoiceRecording();
    if (item) {
      setPendingAttachments((prev) => [...prev, item]);
    }
  };

  const sendPreparedChat = async (
    textContent: string,
    itemsToUpload: Array<{ id: string; file: File; kind: 'file' | 'voice'; durationSec?: number; previewUrl?: string }>
  ) => {
    if ((!textContent && itemsToUpload.length === 0) || sendingChat) return;
    if (!isTeacher && !session.chat_enabled) {
      toast('أغلق المعلم الدردشة مؤقتاً', 'err');
      return;
    }

    if (isTeacher && chatTarget === 'student') {
      const target = studentOptions.find((s) => s.userId === selectedStudentId);
      if (!target) {
        toast('اختر طالباً محدداً لإرسال الرسالة الخاصة', 'err');
        return;
      }
      if (!activityChannelRef.current || !activitySubscribedRef.current) {
        toast('قناة التواصل المباشر مع الطلاب قيد التوصيل، حاول بعد لحظة', 'err');
        return;
      }
    }

    setSendingChat(true);
    try {
      const uploadedAttachments: ChatAttachmentMeta[] = [];
      for (const item of itemsToUpload) {
        uploadedAttachments.push(await uploadChatAttachment(item));
      }

      if (isTeacher && chatTarget === 'student') {
        const target = studentOptions.find((s) => s.userId === selectedStudentId)!;
        const priv: DirectPrivateMessage = {
          id: `priv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          senderId: perms.userId,
          senderName: perms.userName,
          senderRole: 'teacher',
          recipientId: target.userId,
          recipientName: target.name,
          content: textContent,
          attachments: uploadedAttachments.length ? uploadedAttachments : undefined,
          createdAt: new Date().toISOString()
        };

        const sendRes = await activityChannelRef.current.send({
          type: 'broadcast',
          event: 'direct-chat',
          payload: priv
        });
        if (sendRes !== 'ok') {
          toast('تعذر إرسال الرسالة الخاصة للطالب، تحقق من الاتصال', 'err');
          return;
        }
        setPrivateMessages((prev) => [...prev, priv]);
        itemsToUpload.forEach((it) => {
          if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
        });
        setChatDraft('');
        setPendingAttachments([]);
      } else if (supabase) {
        const serialized = encodeChatContent(textContent, uploadedAttachments);
        if (serialized.length > 2000) {
          toast('النص أو عدد المرفقات كبير جداً في رسالة واحدة، أرسل عدداً أقل', 'err');
          return;
        }

        const { data, error } = await supabase.rpc('send_chat_message', {
          p_session_id: session.id,
          p_content: serialized
        });
        let inserted: ChatMessageRow | null = null;
        if (error && isMissingRpcError(error)) {
          // RPC not deployed yet: direct insert, verifying the row landed.
          const { data: fbData, error: fbError } = await supabase
            .from('chat_messages')
            .insert({
              session_id: session.id,
              sender_id: perms.userId,
              content: serialized
            })
            .select('*')
            .maybeSingle();
          if (fbError || !fbData) {
            toast(
              fbError
                ? friendlyRoomError(fbError, 'تعذر إرسال الرسالة — جرّب تاني بعد لحظة.')
                : 'ما اتبعتتش الرسالة — حدّث الصفحة وجرّب تاني.',
              'err'
            );
            return;
          }
          inserted = fbData as ChatMessageRow;
        } else if (error) {
          toast(friendlyRoomError(error, 'تعذر إرسال الرسالة — جرّب تاني بعد لحظة.'), 'err');
          return;
        } else {
          const row = rpcRow<ChatMessageRow>(data);
          if (row) {
            inserted = {
              ...row,
              session_id: row.session_id || session.id,
              sender_id: row.sender_id || perms.userId,
              content: row.content || serialized,
              created_at: row.created_at || new Date().toISOString()
            } as ChatMessageRow;
          } else if (typeof data === 'string' && data) {
            inserted = {
              id: data,
              session_id: session.id,
              sender_id: perms.userId,
              content: serialized,
              created_at: new Date().toISOString()
            };
          }
          // No row returned: reload from DB instead of inventing one.
          if (!inserted) void loadChatMessages();
        }
        if (inserted) {
          const row = inserted;
          setDbMessages((prev) =>
            prev.some((m) => m.id === row.id) ? prev : [...prev, row]
          );
          if (activityChannelRef.current && activitySubscribedRef.current) {
            void activityChannelRef.current.send({
              type: 'broadcast',
              event: 'public-chat',
              payload: { row, senderName: userNameRef.current }
            });
          }
        }
        if (perms.role === 'student') {
          awardAuto(session.id, 'chat');
          void supabase.from('engagement_logs').insert({
            session_id: session.id,
            student_id: perms.userId,
            event_type: 'chat_msg',
            meta: {
              length: textContent.length,
              attachments: uploadedAttachments.length
            }
          });
        }
        itemsToUpload.forEach((it) => {
          if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
        });
        setChatDraft('');
        setPendingAttachments([]);
      }
    } catch (err: any) {
      toast(friendlyRoomError(err, 'تعذر إرسال الرسالة أو المرفقات — جرّب تاني بعد لحظة.'), 'err');
    } finally {
      setSendingChat(false);
    }
  };

  const handleSendChat = async (e?: React.FormEvent) => {
    e?.preventDefault();
    let items = pendingAttachments;
    if (isRecordingVoice) {
      const recorded = await finalizeVoiceRecording();
      if (recorded) {
        items = [...items, recorded];
      }
    }
    await sendPreparedChat(chatDraft.trim(), items);
  };

  const handleCopyRoomCode = async () => {
    const code = (session.room_code || '').trim();
    if (!code) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(code);
      copied = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        ta.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedRoomCode(true);
      toast(`تم نسخ كود الغرفة: ${code}`, 'ok');
      setTimeout(() => {
        if (mountedRef.current) setCopiedRoomCode(false);
      }, 1800);
    } else {
      toast('تعذر نسخ كود الغرفة تلقائياً', 'err');
    }
  };

  const handleTriggerReaction = (effectId: string) => {
    const targetName =
      isTeacher && reactionTargetStudentId
        ? studentOptions.find((s) => s.userId === reactionTargetStudentId)?.name
        : undefined;
    const payload = {
      effectId,
      senderName: perms.userName,
      ...(targetName ? { targetName } : {})
    };
    triggerReactionBurst(payload);
    if (activityChannelRef.current && activitySubscribedRef.current) {
      void activityChannelRef.current.send({
        type: 'broadcast',
        event: 'class-reaction',
        payload
      });
    }
  };

  useEffect(() => {
    const onReaction = (e: Event) => {
      const id = String((e as CustomEvent).detail || '');
      if (!id || isTeacher) return;
      if (id === 'hand') void handleToggleHandRaise();
      else handleTriggerReaction(id);
      if (id !== 'hand') awardAuto(session.id, 'reaction');
    };
    window.addEventListener('nb-student-reaction', onReaction);
    return () => window.removeEventListener('nb-student-reaction', onReaction);
  });

  return (
    <>
      {/* Live Floating Synced Timer Pill (visible whenever timer is running/paused) */}
      {timerState.status !== 'idle' && (
        <div
          className="fixed left-1/2 top-16 z-[58] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-[#FBBF24]/45 bg-[#0A1226]/95 px-3.5 py-1.5 text-xs font-bold text-[#F4F7FF] shadow-lg backdrop-blur"
          dir="rtl"
        >
          <Timer className={`h-4 w-4 ${displaySeconds <= 15 ? 'animate-pulse text-[#FB7185]' : 'text-[#FBBF24]'}`} />
          <span className="font-mono text-sm nb-tabular">{formatTimerClock(displaySeconds)}</span>
          {timerState.status === 'paused' && (
            <span className="text-[12px] text-[#A8B6D8]">(متوقف مؤقتاً)</span>
          )}
        </div>
      )}

      <FloatingWindow
        id="classroom"
        title={isTeacher ? 'إدارة الحصة التفاعلية' : 'الحصة والأنشطة'}
        icon={<Shield className="h-3.5 w-3.5 text-[#2E7CF6]" />}
        open={open}
        onClose={() => onOpenChange(false)}
        defaultLayout={{
          x: 20,
          y: 74,
          w: isTeacher ? 395 : 335,
          h: isTeacher ? 510 : 420
        }}
        minW={270}
        minH={250}
        stopKeyboardPropagation
        dockedSide
        bodyClassName="!p-0 !flex !flex-col !overflow-hidden"
        headerExtra={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onActiveTabChange('media')}
              title={mediaPanelOpen ? 'إخفاء نافذة الوسائط' : 'إظهار نافذة الوسائط'}
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-bold cursor-pointer ${
                mediaPanelOpen
                  ? 'bg-[#34D399]/20 text-[#34D399]'
                  : 'bg-white/10 text-[#A8B6D8] hover:text-white'
              }`}
            >
              <Radio className="h-3 w-3" />
              <span>الوسائط</span>
            </button>
            <span
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-bold ${
                syncStatus === 'connected'
                  ? 'bg-[#34D399]/15 text-[#34D399]'
                  : syncStatus === 'offline'
                  ? 'bg-[#FB7185]/15 text-[#FB7185]'
                  : 'bg-[#FBBF24]/15 text-[#FBBF24]'
              }`}
              title={`غرفة: ${session.room_code}`}
            >
              {syncStatus === 'offline' ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
              <span>{peers.length}</span>
            </span>
          </div>
        }
      >
        {/* Inner Tabs: one scrollable row with fade + arrow affordance */}
        <div className="nb-tabs-wrap">
        <button type="button" className="nb-tabs-arrow nb-tabs-arrow-start" aria-label="تمرير التبويبات"
          onClick={(e)=>e.currentTarget.parentElement?.querySelector('.nb-tabs-scroll')?.scrollBy({left:190,behavior:'smooth'})}>‹</button>
        <div className="nb-tabs-scroll flex flex-nowrap gap-1 overflow-x-auto bg-[#0A1226]/90 p-1.5 text-[12px]"
          onWheel={(e)=>{ if(Math.abs(e.deltaY)>Math.abs(e.deltaX)) e.currentTarget.scrollLeft -= e.deltaY; }}>
          <button type="button" onClick={() => onActiveTabChange('properties')}
            className={`flex h-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer ${activeTab==='properties' ? 'bg-[#101B36] text-[#2E7CF6] ring-1 ring-[#2E7CF6]/35' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'}`}>
            <SlidersHorizontal className="h-3.5 w-3.5" /><span>الخصائص</span>
          </button>
          <button
            type="button"
            onClick={() => onActiveTabChange('participants')}
            className={`flex h-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer ${
              activeTab === 'participants'
                ? 'bg-[#101B36] text-[#2E7CF6] ring-1 ring-[#2E7CF6]/35'
                : waitingParticipants.length > 0 && isTeacher
                ? 'text-[#FBBF24]'
                : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
            }`}
          >
            <Users className="h-3 w-3" />
            <span>الحضور</span>
            {isTeacher && waitingParticipants.length > 0 && (
              <span className="rounded bg-[#FBBF24] px-1 text-[9.5px] font-bold text-[#050A18]">
                {waitingParticipants.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onActiveTabChange('tools')}
            className={`flex h-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer ${
              activeTab === 'tools'
                ? 'bg-[#101B36] text-[#2E7CF6] ring-1 ring-[#2E7CF6]/35'
                : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>الإدارة</span>
          </button>

          <button
            type="button"
            onClick={() => onActiveTabChange('activities')}
            className={`flex h-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer ${
              activeTab === 'activities'
                ? 'bg-[#101B36] text-[#2E7CF6] ring-1 ring-[#2E7CF6]/35'
                : allRaisedHands.length > 0 && isTeacher
                ? 'text-[#FBBF24]'
                : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
            }`}
          >
            <BarChart3 className="h-3 w-3" />
            <span>الأنشطة</span>
            {isTeacher && allRaisedHands.length > 0 && (
              <span className="rounded bg-[#FBBF24] px-1 text-[9.5px] font-bold text-[#050A18]">
                {raisedHands.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onActiveTabChange('chat')}
            className={`flex h-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer ${
              activeTab === 'chat'
                ? 'bg-[#101B36] text-[#2E7CF6] ring-1 ring-[#2E7CF6]/35'
                : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
            }`}
          >
            <MessageSquare className="h-3 w-3" />
            <span>الشات</span>
            {unreadChat > 0 && activeTab !== 'chat' && (
              <span className="rounded bg-[#2E7CF6] px-1 text-[9.5px] font-bold text-[#050A18]">
                {unreadChat}
              </span>
            )}
          </button>
          {([['layers','الطبقات'],['fonts','الخطوط'],['media','الوسائط'],['settings','الإعدادات']] as Array<[ClassroomTabId,string]>).map(([id,label])=>(
            <button key={id} type="button" onClick={() => onActiveTabChange(id)}
              className={`flex h-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer ${activeTab===id ? 'bg-[#101B36] text-[#2E7CF6] ring-1 ring-[#2E7CF6]/35' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'}`}>
              <span>{label}</span>
            </button>
          ))}
        </div>
        <button type="button" className="nb-tabs-arrow nb-tabs-arrow-end" aria-label="تمرير التبويبات"
          onClick={(e)=>e.currentTarget.parentElement?.querySelector('.nb-tabs-scroll')?.scrollBy({left:-190,behavior:'smooth'})}>›</button>
        </div>

        {/* Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2" style={{display: activeTab==='properties'?'':'none'}}>
          <div ref={sideHostRef('props')} className="nb-side-host" />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2" style={{display: activeTab==='layers'?'':'none'}}>
          <div ref={sideHostRef('layers')} className="nb-side-host" />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2" style={{display: activeTab==='fonts'?'':'none'}}>
          <div ref={sideHostRef('fonts')} className="nb-side-host" />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2" style={{display: activeTab==='settings'?'':'none'}}>
          <div ref={settingsHostRef} className="nb-side-host" />
        </div>
        <div className="flex-1 min-h-0 overflow-hidden" style={{display: activeTab==='media'?'flex':'none',flexDirection:'column'}}>
          {mediaNode}
        </div>
        {activeTab === 'participants' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-3 text-xs space-y-3">
            {isTeacher ? (
              <>
                {/* Room Status & Teacher Policies */}
                <div className="rounded-xl border border-white/10 bg-[#050A18]/75 p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[#A8B6D8]">
                      غرفة: <b className="font-mono text-[#F4F7FF]">{session.room_code}</b>
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[12px] font-bold ${
                        session.media_provider === 'daily'
                          ? 'bg-[#2E7CF6]/15 text-[#2E7CF6]'
                          : 'bg-[#34D399]/15 text-[#34D399]'
                      }`}
                    >
                      {session.media_provider === 'daily' ? 'Daily.co SFU' : 'WebRTC P2P'}
                    </span>
                  </div>

                  {/* Bulk Actions */}
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void mediaAdapter?.muteAllStudents();
                        toast('تم كتم جميع الطلاب', 'ok');
                      }}
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#101B36] px-2 text-[12px] font-semibold text-[#F4F7FF] hover:border-[#FB7185]/50 cursor-pointer"
                    >
                      <VolumeX className="h-3.5 w-3.5 text-[#FB7185]" />
                      <span>كتم الجميع</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDisableDrawForAll()}
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#101B36] px-2 text-[12px] font-semibold text-[#F4F7FF] hover:border-[#FBBF24]/50 cursor-pointer"
                    >
                      <Lock className="h-3.5 w-3.5 text-[#FBBF24]" />
                      <span>منع الرسم</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleToggleLockRoom()}
                      className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-[12px] font-semibold cursor-pointer ${
                        session.waiting_room_enabled
                          ? 'border-[#FBBF24]/45 bg-[#FBBF24]/15 text-[#FBBF24]'
                          : 'border-white/10 bg-[#101B36] text-[#C9D6F5]'
                      }`}
                    >
                      <Shield className="h-3.5 w-3.5" />
                      <span>{session.waiting_room_enabled ? 'مقفلة' : 'قفل الغرفة'}</span>
                    </button>
                  </div>

                  {/* Quick Classroom Switches */}
                  <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        void permHandle
                          ?.updateSessionPolicy({ follow_teacher: !session.follow_teacher })
                          .then(({ error }) => {
                            if (error) toast(error, 'err');
                          })
                      }
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold cursor-pointer ${
                        session.follow_teacher
                          ? 'border-[#2E7CF6]/45 bg-[#2E7CF6]/15 text-[#F4F7FF]'
                          : 'border-white/10 bg-[#101B36]/60 text-[#A8B6D8]'
                      }`}
                    >
                      <span className="flex items-center gap-1">
                        <Compass className="h-3.5 w-3.5 text-[#2E7CF6]" />
                        <span>متابعة شاشتي</span>
                      </span>
                      <span>{session.follow_teacher ? 'نعم' : 'لا'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const next = !perms.lockTeacherElements;
                        permHandle?.setLocalLockTeacherElements(next);
                        boardSync?.broadcastPolicyPatch({ lockTeacherElements: next });
                      }}
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold cursor-pointer ${
                        perms.lockTeacherElements
                          ? 'border-[#FBBF24]/45 bg-[#FBBF24]/15 text-[#F4F7FF]'
                          : 'border-white/10 bg-[#101B36]/60 text-[#A8B6D8]'
                      }`}
                    >
                      <span className="flex items-center gap-1">
                        <Lock className="h-3.5 w-3.5 text-[#FBBF24]" />
                        <span>حماية عناصري</span>
                      </span>
                      <span>{perms.lockTeacherElements ? 'نعم' : 'لا'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyRoomCode()}
                      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2 font-semibold transition cursor-pointer ${
                        copiedRoomCode
                          ? 'border-[#34D399]/50 bg-[#34D399]/15 text-[#34D399]'
                          : 'border-white/10 bg-[#101B36] text-[#F4F7FF] hover:border-[#2E7CF6]/50 hover:bg-[#16244A]'
                      }`}
                    >
                      {copiedRoomCode ? (
                        <Check className="h-3.5 w-3.5 text-[#34D399]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-[#2E7CF6]" />
                      )}
                      <span>{copiedRoomCode ? 'تم النسخ!' : 'نسخ كود الغرفة'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void onEndSession()}
                      disabled={endingSession}
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/15 px-2 font-semibold text-[#FB7185] hover:bg-[#FB7185]/25 disabled:opacity-50 cursor-pointer"
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>{endingSession ? 'إنهاء…' : 'إنهاء الحصة'}</span>
                    </button>
                  </div>
                </div>

                <AiAgentPanel session={session} userId={perms.userId} userName={perms.userName} isTeacher mediaAdapter={mediaAdapter} />

                {/* Waiting Room */}
                {waitingParticipants.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-bold text-[#FBBF24]">
                        غرفة الانتظار ({waitingParticipants.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleAdmitAll()}
                        className="inline-flex items-center gap-1 rounded-md bg-[#34D399]/20 px-2 py-0.5 text-[10.5px] font-bold text-[#34D399] hover:bg-[#34D399]/30 cursor-pointer"
                      >
                        <CheckCheck className="h-3 w-3" />
                        <span>قبول الكل</span>
                      </button>
                    </div>
                    {waitingParticipants.map((p) => {
                      const info = peerProfiles[p.user_id];
                      return (
                        <div
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-2.5 py-2"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{info?.full_name || 'طالب'}</div>
                            {info?.email && <div className="truncate text-[12px] text-[#A8B6D8]">{info.email}</div>}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button type="button" title="بيانات الطالب" aria-label="بيانات الطالب"
                              onClick={() => void openStudentDetails(p)}
                              className="grid h-7 w-7 place-items-center rounded-md bg-black/30 text-[#38BDF8] hover:bg-[#38BDF8]/20 cursor-pointer">
                              <Info className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleParticipantAction(p, { status: 'admitted' })}
                              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#34D399] px-2 text-[12px] font-bold text-[#050A18] cursor-pointer"
                            >
                              <UserCheck className="h-3.5 w-3.5" />
                              <span>قبول</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleParticipantAction(p, { status: 'rejected' })}
                              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#FB7185]/20 px-2 text-[12px] font-bold text-[#FB7185] cursor-pointer"
                            >
                              <UserX className="h-3.5 w-3.5" />
                              <span>رفض</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Admitted Students Single-Row Unified Controls */}
                <div className="space-y-1.5">
                  <div className="text-[12px] font-bold text-[#A8B6D8]">
                    الحاضرون ({admittedStudents.length})
                  </div>
                  {!admittedStudents.length ? (
                    <div className="rounded-xl bg-[#101B36]/50 py-6 text-center text-[#A8B6D8]">
                      لا يوجد طلاب منضمون بعد
                    </div>
                  ) : (
                    admittedStudents.map((p) => {
                      const info = peerProfiles[p.user_id];
                      const mediaState = mediaByUserId.get(p.user_id);
                      const effectiveCanDraw =
                        p.can_draw_override !== null && p.can_draw_override !== undefined
                          ? p.can_draw_override
                          : Boolean(session.students_can_draw);
                      const isPinned = Boolean(mediaState?.pinned);

                      return (
                        <div
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#101B36]/80 px-2.5 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`h-2 w-2 rounded-full shrink-0 ${
                                  mediaState?.isSpeaking
                                    ? 'bg-[#34D399] ring-2 ring-[#34D399]/40'
                                    : peers.some((pr) => pr.userId === p.user_id)
                                    ? 'bg-[#34D399]'
                                    : 'bg-[#7286B3]'
                                }`}
                              />
                              <span className="truncate font-semibold">{info?.full_name || 'طالب'}</span>
                            </div>
                          </div>

                          {/* Single-row 7 uniform control buttons (identical for P2P & Daily) */}
                          <div className="flex items-center gap-1 shrink-0">
                            <button type="button" title="بيانات الطالب ولقطة سبورته" aria-label="بيانات الطالب"
                              onClick={() => void openStudentDetails(p)}
                              className="grid h-7 w-7 place-items-center rounded-md bg-black/30 text-[#38BDF8] hover:bg-[#38BDF8]/20 cursor-pointer">
                              <Info className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="كتم الصوت الفوري"
                              onClick={() => void mediaAdapter?.muteStudent(p.user_id)}
                              className="grid h-7 w-7 place-items-center rounded-md bg-black/30 text-[#C9D6F5] hover:bg-[#FB7185]/20 hover:text-[#FB7185] cursor-pointer"
                            >
                              <MicOff className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              title={p.mic_allowed ? 'إلغاء إذن الميكروفون' : 'منح إذن الميكروفون'}
                              onClick={() =>
                                void mediaAdapter?.setStudentMediaPermission(p.user_id, {
                                  mic: !p.mic_allowed
                                })
                              }
                              className={`grid h-7 w-7 place-items-center rounded-md cursor-pointer ${
                                p.mic_allowed
                                  ? 'bg-[#34D399]/20 text-[#34D399]'
                                  : 'bg-black/30 text-[#7286B3] hover:text-[#C9D6F5]'
                              }`}
                            >
                              <Mic className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              title={p.cam_allowed ? 'إلغاء إذن الكاميرا' : 'منح إذن الكاميرا'}
                              onClick={() =>
                                void mediaAdapter?.setStudentMediaPermission(p.user_id, {
                                  cam: !p.cam_allowed
                                })
                              }
                              className={`grid h-7 w-7 place-items-center rounded-md cursor-pointer ${
                                p.cam_allowed
                                  ? 'bg-[#34D399]/20 text-[#34D399]'
                                  : 'bg-black/30 text-[#7286B3] hover:text-[#C9D6F5]'
                              }`}
                            >
                              <Video className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              title={p.screen_allowed ? 'إلغاء إذن مشاركة الشاشة' : 'منح إذن مشاركة الشاشة'}
                              onClick={() =>
                                void mediaAdapter?.setStudentMediaPermission(p.user_id, {
                                  screen: !p.screen_allowed
                                })
                              }
                              className={`grid h-7 w-7 place-items-center rounded-md cursor-pointer ${
                                p.screen_allowed
                                  ? 'bg-[#2E7CF6]/20 text-[#2E7CF6]'
                                  : 'bg-black/30 text-[#7286B3] hover:text-[#C9D6F5]'
                              }`}
                            >
                              <MonitorUp className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              title={effectiveCanDraw ? 'منع الرسم' : 'السماح بالرسم'}
                              onClick={() =>
                                void handleParticipantAction(p, {
                                  can_draw_override: !effectiveCanDraw
                                })
                              }
                              className={`grid h-7 w-7 place-items-center rounded-md cursor-pointer ${
                                effectiveCanDraw
                                  ? 'bg-[#34D399]/20 text-[#34D399]'
                                  : 'bg-black/30 text-[#7286B3] hover:text-[#C9D6F5]'
                              }`}
                            >
                              <PenTool className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              title={isPinned ? 'إلغاء التثبيت للجميع' : 'تثبيت (Spotlight)'}
                              onClick={() =>
                                void mediaAdapter?.pinParticipant(isPinned ? null : p.user_id)
                              }
                              className={`grid h-7 w-7 place-items-center rounded-md cursor-pointer ${
                                isPinned
                                  ? 'bg-[#FBBF24]/25 text-[#FBBF24]'
                                  : 'bg-black/30 text-[#A8B6D8] hover:text-white'
                              }`}
                            >
                              {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                            </button>

                            <button
                              type="button"
                              title="طرد من الحصة"
                              onClick={() => {
                                void mediaAdapter?.ejectStudent(p.user_id);
                                toast(`تم إخراج ${info?.full_name || 'الطالب'} من الحصة`);
                              }}
                              className="grid h-7 w-7 place-items-center rounded-md bg-black/30 text-[#FB7185]/80 hover:bg-[#FB7185]/25 hover:text-[#FB7185] cursor-pointer"
                            >
                              <UserX className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              /* Student Session Info & Media Permissions Summary */
              <div className="space-y-2.5">
                <AiAgentPanel session={session} userId={perms.userId} userName={perms.userName} isTeacher={false} mediaAdapter={mediaAdapter} />
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#050A18]/70 px-3 py-2">
                  <span className="text-[#A8B6D8]">الحصة</span>
                  <span className="font-bold text-[#F4F7FF] truncate max-w-[160px]">{session.title}</span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#050A18]/70 px-3 py-2">
                  <span className="text-[#A8B6D8]">كود الغرفة</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyRoomCode()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-2 py-0.5 font-mono text-[12px] font-bold text-[#2E7CF6] hover:bg-white/10 cursor-pointer"
                  >
                    <span>{session.room_code}</span>
                    {copiedRoomCode ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
                  </button>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#050A18]/70 px-3 py-2">
                  <span className="text-[#A8B6D8]">صلاحية الرسم</span>
                  <span className={`font-bold ${perms.canDraw ? 'text-[#34D399]' : 'text-[#FBBF24]'}`}>
                    {perms.canDraw ? 'مسموح لك بالرسم' : 'وضع المشاهدة فقط'}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#050A18]/70 px-3 py-2">
                  <span className="text-[#A8B6D8]">متابعة شاشة المعلم</span>
                  <span className={`font-bold ${perms.followTeacher ? 'text-[#2E7CF6]' : 'text-[#A8B6D8]'}`}>
                    {perms.followTeacher ? 'مفعلة' : 'حرة'}
                  </span>
                </div>
                <div className="rounded-xl border border-white/5 bg-[#050A18]/70 p-2.5 space-y-1.5">
                  <div className="text-[12px] font-semibold text-[#A8B6D8]">صلاحيات الوسائط:</div>
                  <div className="flex flex-wrap gap-1.5">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        perms.micAllowed ? 'bg-[#34D399]/15 text-[#34D399]' : 'bg-white/5 text-[#7286B3]'
                      }`}
                    >
                      الميكروفون: {perms.micAllowed ? 'مسموح' : 'مقفل'}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        perms.camAllowed ? 'bg-[#34D399]/15 text-[#34D399]' : 'bg-white/5 text-[#7286B3]'
                      }`}
                    >
                      الكاميرا: {perms.camAllowed ? 'مسموح' : 'مقفل'}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        perms.screenAllowed ? 'bg-[#2E7CF6]/15 text-[#2E7CF6]' : 'bg-white/5 text-[#7286B3]'
                      }`}
                    >
                      مشاركة الشاشة: {perms.screenAllowed ? 'مسموح' : 'مقفل'}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'tools' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-3 text-xs space-y-3">
            {isTeacher ? (
              <>
                <div className="rounded-xl border border-[#FBBF24]/30 bg-[#050A18]/75 p-3 space-y-2.5">
                  <div className="flex items-center justify-between font-bold text-[#F4F7FF]">
                    <span>⭐ نقاط الطلاب والمستويات</span>
                    <label className="flex items-center gap-2 text-[12px] cursor-pointer">
                      <span>{pointsCfg.enabled ? 'مفعّلة' : 'موقوفة'}</span>
                      <input type="checkbox" checked={pointsCfg.enabled} className="h-4 w-4 accent-[#FBBF24]"
                        onChange={(e)=>setPointsCfg(c=>({...c,enabled:e.target.checked}))} />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1"><span className="text-[#A8B6D8]">نقاط الإجابة الصح</span>
                      <input type="number" min={0} max={1000} value={pointsCfg.correct}
                        onChange={(e)=>setPointsCfg(c=>({...c,correct:Number(e.target.value)}))}
                        className="h-9 w-full rounded-lg border border-white/12 bg-[#101B36] px-2 text-[#F4F7FF]" /></label>
                    <label className="space-y-1"><span className="text-[#A8B6D8]">نقاط المشاركة</span>
                      <input type="number" min={0} max={1000} value={pointsCfg.participation}
                        onChange={(e)=>setPointsCfg(c=>({...c,participation:Number(e.target.value)}))}
                        className="h-9 w-full rounded-lg border border-white/12 bg-[#101B36] px-2 text-[#F4F7FF]" /></label>
                  </div>
                  <label className="flex items-center justify-between gap-2 rounded-lg bg-white/5 px-2.5 py-2 cursor-pointer">
                    <span>يدوي بس — أنا اللي أقيّم وأزوّد النقاط بنفسي</span>
                    <input type="checkbox" checked={autoCfg.manualOnly} className="h-4 w-4 accent-[#FBBF24]"
                      onChange={(e)=>setAutoCfg(c=>({...c,manualOnly:e.target.checked}))} />
                  </label>
                  <div className="space-y-1.5">
                    <div className="font-bold text-[#F4F7FF]">🤖 التقييم التلقائي</div>
                    {AUTO_EVENTS.map(ev=>(
                      <div key={ev.id} className={`flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-1.5 ${autoCfg.manualOnly?'opacity-45':''}`}>
                        <label className="flex flex-1 items-center gap-2 cursor-pointer">
                          <input type="checkbox" checked={autoCfg.events[ev.id].enabled} disabled={autoCfg.manualOnly}
                            className="h-4 w-4 accent-[#FBBF24]"
                            onChange={(e)=>setAutoCfg(c=>({...c,events:{...c.events,[ev.id]:{...c.events[ev.id],enabled:e.target.checked}}}))} />
                          <span><span className="block font-semibold">{ev.label}</span>
                          <span className="block text-[10.5px] text-[#A8B6D8]">{ev.hint} · {ev.cooldown}</span></span>
                        </label>
                        <input type="number" min={0} max={1000} value={autoCfg.events[ev.id].points} disabled={autoCfg.manualOnly}
                          aria-label={`نقاط ${ev.label}`}
                          onChange={(e)=>setAutoCfg(c=>({...c,events:{...c.events,[ev.id]:{...c.events[ev.id],points:Number(e.target.value)}}}))}
                          className="h-8 w-16 rounded-lg border border-white/12 bg-[#101B36] px-2 text-center text-[#F4F7FF]" />
                      </div>))}
                  </div>
                  <details className="rounded-lg bg-white/5 px-2.5 py-2">
                    <summary className="cursor-pointer font-bold text-[#F4F7FF]">🏆 ألقاب المستويات (12 مستوى)</summary>
                    <div className="mt-2 grid grid-cols-1 gap-1.5">
                      {levelTitles.map((t,i)=>(
                        <label key={i} className="flex items-center gap-2">
                          <span className="w-16 shrink-0 text-[#A8B6D8]">مستوى {i+1}</span>
                          <input value={t} maxLength={60} aria-label={`لقب المستوى ${i+1}`}
                            onChange={(e)=>setLevelTitles(prev=>prev.map((x,j)=>j===i?e.target.value:x))}
                            className="h-8 flex-1 rounded-lg border border-white/12 bg-[#101B36] px-2 text-[#F4F7FF]" />
                        </label>))}
                    </div>
                  </details>
                  <button type="button" className="h-9 w-full rounded-lg bg-[#FBBF24] font-bold text-[#2A1D05] cursor-pointer"
                    onClick={async()=>{ if(!supabase) return;
                      const cfg={...autoCfg,enabled:pointsCfg.enabled,events:{...autoCfg.events,
                        poll_correct:{...autoCfg.events.poll_correct,points:pointsCfg.correct},
                        reaction:{...autoCfg.events.reaction,points:pointsCfg.participation}}};
                      saveLocalGamification(levelTitles,cfg); setAutoCfg(cfg);
                      const {error}=await supabase.rpc('teacher_set_points_settings',{p_session_id:session.id,p_enabled:pointsCfg.enabled,p_correct:pointsCfg.correct,p_participation:pointsCfg.participation});
                      const {error:gErr}=await supabase.rpc('teacher_save_gamification',{p_level_titles:normalizeTitles(levelTitles),p_auto_config:cfg});
                      toast(error||gErr?(error||gErr)!.message:'اتحفظت إعدادات النقاط والألقاب والتقييم التلقائي', error||gErr?'err':'ok');
                      window.dispatchEvent(new Event('nb-points-refresh')); }}>حفظ إعدادات النقاط والألقاب</button>
                  <div className="grid grid-cols-[1fr_76px] gap-2">
                    <select value={pointsStudentId} onChange={(e)=>setPointsStudentId(e.target.value)}
                      className="h-9 rounded-lg border border-white/12 bg-[#101B36] px-2 text-[#F4F7FF]">
                      <option value="">كل الطلاب الحاضرين</option>
                      {admittedStudents.map((st)=>(<option key={st.user_id} value={st.user_id}>{peerProfiles[st.user_id]?.full_name || 'طالب'}</option>))}
                    </select>
                    <input type="number" value={pointsDelta} onChange={(e)=>setPointsDelta(Number(e.target.value))}
                      className="h-9 rounded-lg border border-white/12 bg-[#101B36] px-2 text-[#F4F7FF]" aria-label="عدد النقاط" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[1,-1].map((sign)=>(
                      <button key={sign} type="button"
                        className={`h-9 rounded-lg font-bold cursor-pointer ${sign>0?'bg-[#34D399]/20 text-[#34D399]':'bg-[#FB7185]/20 text-[#FB7185]'}`}
                        onClick={async()=>{ if(!supabase) return;
                          const {error}=await supabase.rpc('teacher_adjust_points',{p_session_id:session.id,p_student_id:pointsStudentId||null,p_delta:sign*Math.abs(pointsDelta)});
                          toast(error?error.message:(sign>0?'اتزودت النقاط':'اتنقصت النقاط'), error?'err':'ok');
                          window.dispatchEvent(new Event('nb-points-refresh')); }}>
                        {sign>0?'➕ زوّد نقاط':'➖ نقص نقاط'}</button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {TOOL_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => void handleApplyToolPreset(preset)}
                      className="rounded-lg border border-white/10 bg-[#101B36] px-2.5 py-1.5 text-[12px] font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/50 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5">
                  {TOOL_DEFS.map((t) => {
                    const checked = allowedToolSet.has(t.id);
                    return (
                      <label
                        key={t.id}
                        className="flex items-center justify-between rounded-xl border border-white/10 bg-[#101B36]/70 px-3 py-2 cursor-pointer hover:bg-[#101B36]"
                      >
                        <span className="font-semibold text-[#F4F7FF]">{t.name}</span>
                        <span className="relative inline-flex items-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => void handleToggleAllowedTool(t.id)}
                            className="peer sr-only"
                          />
                          <span className="h-5 w-9 rounded-full bg-[#050A18] border border-white/15 transition peer-checked:bg-[#2E7CF6] after:content-[''] after:absolute after:top-0.5 after:right-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition peer-checked:after:-translate-x-4" />
                        </span>
                      </label>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="space-y-2">
                <div className="text-[12px] font-semibold text-[#A8B6D8]">
                  الأدوات المصرح لك باستخدامها حالياً:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(perms.allowedTools || []).map((tid) => {
                    const def = TOOL_DEFS.find((d) => d.id === tid);
                    return (
                      <span
                        key={tid}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#2E7CF6]/35 bg-[#2E7CF6]/12 px-2.5 py-1 text-[12px] font-semibold text-[#F4F7FF]"
                      >
                        <Check className="h-3 w-3 text-[#2E7CF6]" />
                        <span>{def?.name || tid}</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'activities' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-3 text-xs space-y-3.5">
            {/* 0. Live Motivational Effects for Students */}
            <div className="rounded-xl border border-white/10 bg-[#050A18]/75 p-2.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-bold text-[#F4F7FF]">
                  <Sparkles className="h-3.5 w-3.5 text-[#FBBF24]" />
                  <span>التأثيرات التحفيزية للطلاب</span>
                </span>
                {isTeacher && studentOptions.length > 0 && (
                  <select
                    value={reactionTargetStudentId}
                    onChange={(e) => setReactionTargetStudentId(e.target.value)}
                    className="h-7 max-w-[140px] rounded-lg border border-white/10 bg-[#0A1226] px-2 text-[12px] text-[#F4F7FF] outline-none"
                    title="توجيه التفاعل إلى"
                  >
                    <option value="">للجميع</option>
                    {studentOptions.map((st) => (
                      <option key={st.userId} value={st.userId}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-5 gap-1.5">
                {MOTIVATIONAL_EFFECTS.map((eff) => {
                  const thumb = getEffectThumbUrl(eff);
                  return (
                    <button
                      key={eff.id}
                      type="button"
                      onClick={() => handleTriggerReaction(eff.id)}
                      title={`إطلاق تأثير: ${eff.label}`}
                      className="group relative flex flex-col items-center justify-center gap-1 rounded-xl border border-white/10 bg-[#0A1226] px-1 py-2 text-center transition hover:-translate-y-0.5 hover:border-[#2E7CF6]/45 hover:bg-[#101B36] active:scale-95 cursor-pointer"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={eff.label}
                          loading="lazy"
                          className="h-7 w-7 object-contain transition-transform group-hover:scale-110"
                        />
                      ) : (
                        <span className="text-xl leading-none">{eff.fallbackEmoji}</span>
                      )}
                      <span className="w-full truncate text-[12px] font-semibold text-[#C9D6F5] group-hover:text-white">
                        {eff.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 1. Hand Raise Queue */}
            <div className="rounded-xl border border-white/10 bg-[#050A18]/75 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-[#F4F7FF]">
                  <Hand className="h-3.5 w-3.5 text-[#FBBF24]" />
                  <span>طابور رفع اليد ({allRaisedHands.length})</span>
                </span>
                {!isTeacher && (
                  <button
                    type="button"
                    onClick={() => void handleToggleHandRaise()}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-bold cursor-pointer ${
                      myHandRaised
                        ? 'bg-[#FBBF24] text-[#050A18]'
                        : 'bg-[#101B36] text-[#F4F7FF] hover:bg-[#16244A]'
                    }`}
                  >
                    <Hand className="h-3.5 w-3.5" />
                    <span>{myHandRaised ? 'خفض يدي' : 'رفع اليد'}</span>
                  </button>
                )}
              </div>

              {allRaisedHands.length === 0 ? (
                <div className="text-[12px] text-[#7286B3]">لا توجد أيادٍ مرفوعة حالياً</div>
              ) : (
                <div className="space-y-1.5">
                  {allRaisedHands.map((entry, idx) => (
                    <div
                      key={entry.userId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#FBBF24]/25 bg-[#FBBF24]/10 px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="grid h-5 w-5 place-items-center rounded-full bg-[#FBBF24] text-[12px] font-bold text-[#050A18] shrink-0">
                          {idx + 1}
                        </span>
                        <span className="truncate font-semibold text-[#F4F7FF]">{entry.name}</span>
                      </div>
                      {isTeacher && !entry.userId.startsWith('ai-agent:') && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleGrantStudentTurn(entry)}
                            className="rounded-md bg-[#34D399] px-2 py-1 text-[12px] font-bold text-[#050A18] cursor-pointer"
                          >
                            السماح بالتحدث والكتابة
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDismissHand(entry)}
                            className="rounded-md bg-white/10 px-2 py-1 text-[12px] font-semibold text-[#C9D6F5] hover:bg-white/20 cursor-pointer"
                          >
                            خفض اليد
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Synced Countdown Timer */}
            <div className="rounded-xl border border-white/10 bg-[#050A18]/75 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-[#F4F7FF]">
                  <Timer className="h-3.5 w-3.5 text-[#2E7CF6]" />
                  <span>مؤقت الحصة التنازلي</span>
                </span>
                <span className="font-mono text-sm font-bold text-[#FBBF24] nb-tabular">
                  {formatTimerClock(displaySeconds)}
                </span>
              </div>

              {isTeacher && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={90}
                    value={timerMinInput}
                    onChange={(e) => setTimerMinInput(Math.max(0, Number(e.target.value) || 0))}
                    className="h-7 w-14 rounded-lg border border-white/10 bg-[#0A1226] px-2 text-center font-mono text-[#F4F7FF] outline-none"
                    title="الدقائق"
                  />
                  <span className="text-[#A8B6D8]">د</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={timerSecInput}
                    onChange={(e) => setTimerSecInput(Math.min(59, Math.max(0, Number(e.target.value) || 0)))}
                    className="h-7 w-14 rounded-lg border border-white/10 bg-[#0A1226] px-2 text-center font-mono text-[#F4F7FF] outline-none"
                    title="الثواني"
                  />
                  <span className="text-[#A8B6D8]">ث</span>

                  {timerState.status === 'running' ? (
                    <button
                      type="button"
                      onClick={() => void handlePauseTimer()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#FBBF24] px-2.5 text-[12px] font-bold text-[#050A18] cursor-pointer"
                    >
                      <Pause className="h-3 w-3" />
                      <span>إيقاف مؤقت</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartTimer()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#34D399] px-2.5 text-[12px] font-bold text-[#050A18] cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      <span>تشغيل</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleResetTimer()}
                    className="grid h-7 w-7 place-items-center rounded-lg bg-[#101B36] text-[#A8B6D8] hover:text-white cursor-pointer"
                    title="إعادة ضبط"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* 3. Polls / Quick Quizzes */}
            <div className="rounded-xl border border-white/10 bg-[#050A18]/75 p-2.5 space-y-2.5">
              <div className="flex items-center gap-1.5 font-bold text-[#F4F7FF]">
                <BarChart3 className="h-3.5 w-3.5 text-[#34D399]" />
                <span>الاستطلاعات والاختبارات السريعة ({polls.length})</span>
              </div>

              {isTeacher && (
                <form onSubmit={(e) => void handleCreatePoll(e)} className="space-y-2 border-b border-white/10 pb-2.5">
                  <input
                    type="text"
                    value={pollQuestion}
                    onChange={(e) => { setPollQuestion(e.target.value); setPollFormError(null); }}
                    placeholder="اكتب سؤالاً سريعاً للطلاب…"
                    className="h-8 w-full rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-[#F4F7FF] placeholder:text-[#7286B3] outline-none focus:border-[#2E7CF6]"
                  />

                  <div className="space-y-1.5">
                    {pollOptions.map((opt, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={opt.label}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            setPollFormError(null);
                            setPollOptions((prev) =>
                              prev.map((o, i) => (i === idx ? { ...o, label: e.target.value } : o))
                            );
                          }}
                          placeholder={`الخيار ${idx + 1}`}
                          className="h-7 flex-1 rounded-lg border border-white/10 bg-[#0A1226] px-2 text-[#F4F7FF] placeholder:text-[#7286B3] outline-none"
                        />
                        <button
                          type="button"
                          title="تحديد كإجابة صحيحة (اختياري)"
                          onClick={() =>
                            setPollOptions((prev) =>
                              prev.map((o, i) =>
                                i === idx
                                  ? { ...o, isCorrect: !o.isCorrect }
                                  : pollAllowMulti
                                    ? o
                                    : { ...o, isCorrect: false }
                              )
                            )
                          }
                          className={`grid h-7 w-7 place-items-center rounded-lg border cursor-pointer ${
                            opt.isCorrect
                              ? 'border-[#34D399]/50 bg-[#34D399]/20 text-[#34D399]'
                              : 'border-white/10 bg-[#0A1226] text-[#7286B3]'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        {pollOptions.length > 2 && (
                          <button
                            type="button"
                            onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                            className="grid h-7 w-7 place-items-center rounded-lg bg-[#0A1226] text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  {pollFormError && (
                    <div role="alert" className="rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#FDA4AF]">
                      {pollFormError}
                    </div>
                  )}
                  <div className="text-[10.5px] text-[#7286B3]">من 2 إلى 10 خيارات — علامة ✓ للإجابة الصحيحة (اختياري)</div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {pollOptions.length < 10 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPollOptions((prev) => [...prev, { label: '', isCorrect: false }])
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#101B36] px-2 text-[10.5px] font-semibold text-[#C9D6F5] hover:bg-[#16244A] cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          <span>خيار</span>
                        </button>
                      )}
                      <label className="flex items-center gap-1 text-[10.5px] text-[#A8B6D8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pollAllowMulti}
                          onChange={(e) => setPollAllowMulti(e.target.checked)}
                          className="accent-[#2E7CF6]"
                        />
                        <span>متعدد</span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={creatingPoll}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#2E7CF6] px-3 text-[12px] font-bold text-[#050A18] disabled:opacity-50 cursor-pointer"
                    >
                      <span>{creatingPoll ? 'نشر…' : 'نشر الاستطلاع'}</span>
                    </button>
                  </div>
                </form>
              )}

              {/* Polls Results / Student Voting List */}
              {polls.length === 0 ? (
                <div className="text-[12px] text-[#7286B3]">لم تُنشأ استطلاعات في هذه الحصة بعد</div>
              ) : (
                <div className="space-y-2">
                  {polls.map((poll) => {
                    const responses = pollResponses.filter((r) => r.poll_id === poll.id);
                    const totalVotes = responses.length;
                    const opts = Array.isArray(poll.options) ? poll.options : [];
                    const myResp = responses.find((r) => r.student_id === perms.userId);

                    return (
                      <div
                        key={poll.id}
                        className="rounded-lg border border-white/10 bg-[#0A1226] p-2.5 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-bold text-[#F4F7FF] leading-5">{poll.question}</div>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold shrink-0 ${
                              poll.is_active
                                ? 'bg-[#34D399]/15 text-[#34D399]'
                                : 'bg-white/10 text-[#A8B6D8]'
                            }`}
                          >
                            {poll.is_active ? 'نشط' : 'مغلق'}
                          </span>
                        </div>

                        {(isTeacher || !poll.is_active || myResp) && (
                          <div className="space-y-1">
                            {opts.map((opt, idx) => {
                              const label = formatPollOptionLabel(opt, idx);
                              const count = responses.filter(
                                (r) => Array.isArray(r.selected_options) && r.selected_options.includes(idx)
                              ).length;
                              const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                              return (
                                <div key={idx} className="space-y-0.5">
                                  <div className="flex items-center justify-between text-[10.5px]">
                                    <span className="text-[#C9D6F5]">{label}</span>
                                    {isTeacher && (
                                      <span className="font-mono text-[#A8B6D8] nb-tabular">
                                        {pct}% ({count})
                                      </span>
                                    )}
                                  </div>
                                  {isTeacher && (
                                    <div className="h-1.5 overflow-hidden rounded-full bg-[#050A18]">
                                      <div
                                        className="h-full rounded-full bg-[#2E7CF6]"
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {!isTeacher && poll.is_active && !myResp && (
                          <button
                            type="button"
                            onClick={() => openStudentPollModal(poll)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#2E7CF6] px-3 text-[12px] font-bold text-[#050A18] cursor-pointer"
                          >
                            <span>فتح نافذة التصويت</span>
                          </button>
                        )}

                        {isTeacher && (
                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                            <span className="text-[12px] text-[#A8B6D8]">{totalVotes} مشارك</span>
                            <div className="flex items-center gap-1.5">
                              {poll.is_active && (
                                <button
                                  type="button"
                                  onClick={() => void handleClosePoll(poll.id)}
                                  className="rounded-md bg-[#FB7185]/15 px-2 py-1 text-[12px] font-semibold text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
                                >
                                  إغلاق الاستطلاع
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleInsertPollMarkdown(poll)}
                                className="inline-flex items-center gap-1 rounded-md bg-[#2E7CF6]/15 px-2 py-1 text-[12px] font-semibold text-[#2E7CF6] hover:bg-[#2E7CF6]/25 cursor-pointer"
                              >
                                <FileText className="h-3 w-3" />
                                <span>إدراج النتائج في السبورة</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'chat' && (
          <div className="flex flex-1 min-h-0 flex-col">
            {/* Teacher Chat Enable/Disable Switch */}
            <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#0A1226]/80 px-3 py-2 text-[12px] shrink-0">
              <span className={session.chat_enabled ? 'text-[#34D399] font-semibold' : 'text-[#FB7185] font-semibold'}>
                {session.chat_enabled ? 'الدردشة مفتوحة للجميع' : 'الدردشة مغلقة للطلاب'}
              </span>
              {isTeacher && (
                <button
                  type="button"
                  onClick={() =>
                    void permHandle
                      ?.updateSessionPolicy({ chat_enabled: !session.chat_enabled })
                      .then(({ error }) => {
                        if (error) toast(error, 'err');
                      })
                  }
                  className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] font-bold cursor-pointer ${
                    session.chat_enabled
                      ? 'bg-[#FB7185]/15 text-[#FB7185]'
                      : 'bg-[#34D399]/20 text-[#34D399]'
                  }`}
                >
                  {session.chat_enabled ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                  <span>{session.chat_enabled ? 'إغلاق الدردشة' : 'فتح الدردشة'}</span>
                </button>
              )}
            </div>

            {/* Messages Timeline */}
            <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2 select-text">
              {mergedMessages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-xs text-[#7286B3]">
                  <MessageSquare className="h-6 w-6 opacity-60" />
                  <span>لا توجد رسائل بعد في هذه الحصة</span>
                </div>
              ) : (
                mergedMessages.map((m) => {
                  const mine = m.senderId === perms.userId;
                  return (
                    <div
                      key={m.id}
                      className={`rounded-xl border p-2.5 text-xs ${
                        mine
                          ? 'border-[#2E7CF6]/35 bg-[#2E7CF6]/10'
                          : 'border-white/10 bg-[#050A18]/80'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate font-bold text-[#F4F7FF]">{m.senderName}</span>
                          {m.isTeacherSender && (
                            <span className="rounded bg-[#FBBF24]/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#FBBF24]">
                              معلم
                            </span>
                          )}
                          {m.isPrivate && (
                            <span className="rounded bg-[#FBBF24]/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#FBBF24]">
                              {mine || isTeacher ? `خاص ← ${m.recipientName}` : 'خاص لك من المعلم'}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[12px] text-[#7286B3] nb-tabular shrink-0">
                          {formatMsgTime(m.createdAt)}
                        </span>
                      </div>

                      {m.content && (
                        <p className="whitespace-pre-wrap break-words leading-5 text-[#F4F7FF]">{m.content}</p>
                      )}

                      {m.attachments.length > 0 && (
                        <div className="mt-1.5 space-y-1.5">
                          {m.attachments.map((att) => {
                            const rawUrl = att.storagePath ? signedUrls[att.storagePath] : att.inlineUrl;
                            const safeUrl = isSafeAttachmentUrl(rawUrl) ? rawUrl : undefined;
                            const AttIcon = getAttachmentIcon(att.mimeType, att.name);
                            const isImg = att.mimeType.startsWith('image/') && safeUrl;
                            const isVid = att.mimeType.startsWith('video/') && safeUrl;
                            const isAud =
                              (att.kind === 'voice' || att.mimeType.startsWith('audio/')) && safeUrl;

                            return (
                              <div
                                key={att.id}
                                className="rounded-lg border border-white/10 bg-[#0A1226]/90 p-2 space-y-1.5"
                              >
                                {isImg && (
                                  <img
                                    src={safeUrl}
                                    alt={att.name}
                                    className="max-h-40 w-full rounded-md object-contain bg-[#050A18]"
                                  />
                                )}
                                {isVid && (
                                  <video
                                    data-nb-board-audio="1"
                                    src={safeUrl}
                                    controls
                                    onPlay={(e) => {
                                      e.currentTarget.volume = boardVolume01;
                                      e.currentTarget.muted = boardVolume01 <= 0;
                                    }}
                                    className="max-h-44 w-full rounded-md bg-[#050A18]"
                                  />
                                )}
                                {isAud && (
                                  <div className="space-y-1">
                                    {att.kind === 'voice' && (
                                      <div className="flex items-center justify-between text-[12px] text-[#34D399] font-semibold">
                                        <span className="flex items-center gap-1">
                                          <Mic className="h-3 w-3" />
                                          <span>رسالة صوتية</span>
                                        </span>
                                        {att.durationSec ? (
                                          <span className="font-mono nb-tabular">
                                            {formatTimerClock(att.durationSec)}
                                          </span>
                                        ) : null}
                                      </div>
                                    )}
                                    <audio
                                      data-nb-board-audio="1"
                                      src={safeUrl}
                                      controls
                                      onPlay={(e) => {
                                        e.currentTarget.volume = boardVolume01;
                                        e.currentTarget.muted = boardVolume01 <= 0;
                                      }}
                                      className="w-full h-8"
                                    />
                                  </div>
                                )}
                                {att.kind === 'voice' && !safeUrl && (
                                  <div className="flex items-center justify-between text-[12px] text-[#34D399] font-semibold">
                                    <span className="flex items-center gap-1">
                                      <Mic className="h-3 w-3" />
                                      <span>
                                        {att.storagePath && failedUrlPaths[att.storagePath]
                                          ? 'تعذر تحميل الرسالة الصوتية'
                                          : 'رسالة صوتية — جارٍ التحميل…'}
                                      </span>
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      {att.storagePath && failedUrlPaths[att.storagePath] && (
                                        <button
                                          type="button"
                                          onClick={() => void resolveAttachmentPath(att.storagePath!, true)}
                                          className="inline-flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 text-[9.5px] text-[#F4F7FF] hover:bg-white/20 cursor-pointer"
                                        >
                                          <RotateCcw className="h-2.5 w-2.5" />
                                          <span>إعادة</span>
                                        </button>
                                      )}
                                      {att.durationSec ? (
                                        <span className="font-mono nb-tabular">
                                          {formatTimerClock(att.durationSec)}
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                )}
                                {(!isAud || att.kind !== 'voice') && !(att.kind === 'voice' && !safeUrl) && (
                                  <div className="flex items-center justify-between gap-2 text-[12px]">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <AttIcon className="h-3.5 w-3.5 shrink-0 text-[#2E7CF6]" />
                                      <span className="truncate font-semibold text-[#F4F7FF]" title={att.name}>
                                        {att.name}
                                      </span>
                                      <span className="font-mono text-[12px] text-[#A8B6D8] nb-tabular shrink-0">
                                        {formatFileSize(att.size)}
                                      </span>
                                    </div>
                                    {safeUrl ? (
                                      <a
                                        href={safeUrl}
                                        download={att.name}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="تنزيل الملف"
                                        className="inline-flex h-6 items-center gap-1 rounded-md bg-white/10 px-2 text-[12px] font-semibold text-[#F4F7FF] hover:bg-[#2E7CF6] hover:text-[#050A18] shrink-0"
                                      >
                                        <Download className="h-3 w-3" />
                                        <span>تنزيل</span>
                                      </a>
                                    ) : att.storagePath && failedUrlPaths[att.storagePath] ? (
                                      <button
                                        type="button"
                                        onClick={() => void resolveAttachmentPath(att.storagePath!, true)}
                                        className="inline-flex h-6 items-center gap-1 rounded-md bg-white/10 px-2 text-[12px] font-semibold text-[#F4F7FF] hover:bg-white/20 shrink-0 cursor-pointer"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        <span>إعادة</span>
                                      </button>
                                    ) : (
                                      <span className="text-[12px] text-[#A8B6D8] shrink-0">جارٍ التحميل…</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Chat Input & Teacher Audience Selector + Any-File + Voice Note */}
            <form
              onSubmit={(e) => void handleSendChat(e)}
              className="border-t border-white/10 bg-[#0A1226] p-2.5 space-y-2 shrink-0"
            >
              {isTeacher && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[12px]">
                  <div className="flex items-center gap-1 rounded-lg bg-[#050A18] p-0.5">
                    <button
                      type="button"
                      onClick={() => setChatTarget('group')}
                      className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${
                        chatTarget === 'group' ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8]'
                      }`}
                    >
                      المجموعة
                    </button>
                    <button
                      type="button"
                      onClick={() => setChatTarget('student')}
                      className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${
                        chatTarget === 'student' ? 'bg-[#FBBF24] text-[#050A18]' : 'text-[#A8B6D8]'
                      }`}
                    >
                      طالب محدد
                    </button>
                  </div>
                  {chatTarget === 'student' && (
                    <select
                      value={selectedStudentId}
                      onChange={(e) => setSelectedStudentId(e.target.value)}
                      className="h-7 max-w-[170px] rounded-lg border border-[#FBBF24]/35 bg-[#050A18] px-2 text-[#F4F7FF] outline-none"
                    >
                      {!studentOptions.length ? (
                        <option value="">لا يوجد طلاب</option>
                      ) : (
                        studentOptions.map((s) => (
                          <option key={s.userId} value={s.userId}>
                            {s.name}
                          </option>
                        ))
                      )}
                    </select>
                  )}
                </div>
              )}

              {/* Pending Attachments & Voice Notes Queue */}
              {pendingAttachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {pendingAttachments.map((item) => (
                    <div
                      key={item.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10.5px] text-[#F4F7FF] max-w-full ${
                        item.kind === 'voice'
                          ? 'border-[#34D399]/40 bg-[#34D399]/12'
                          : 'border-[#2E7CF6]/35 bg-[#2E7CF6]/10'
                      }`}
                    >
                      {item.kind === 'voice' ? (
                        <Mic className="h-3 w-3 shrink-0 text-[#34D399]" />
                      ) : (
                        <Paperclip className="h-3 w-3 shrink-0 text-[#2E7CF6]" />
                      )}
                      <span className="truncate max-w-[140px]" title={item.file.name}>
                        {item.kind === 'voice'
                          ? `رسالة صوتية (${formatTimerClock(item.durationSec || 1)})`
                          : item.file.name}
                      </span>
                      <span className="font-mono text-[9.5px] text-[#A8B6D8] nb-tabular shrink-0">
                        {formatFileSize(item.file.size)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
                          setPendingAttachments((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                        title="إزالة المرفق"
                        className="text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Voice Note Recording Banner */}
              {isRecordingVoice && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/12 px-2.5 py-1.5 text-[12px]">
                  <div className="flex items-center gap-2 text-[#FB7185] font-semibold">
                    <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#FB7185]" />
                    <span>جارٍ تسجيل رسالة صوتية…</span>
                    <span className="font-mono nb-tabular">{formatTimerClock(voiceRecordSec)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleAttachRecordedVoice()}
                      title="إيقاف وإرفاق للمعاينة"
                      className="inline-flex h-6 items-center gap-1 rounded bg-[#101B36] px-2 text-[12px] font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      <span>إيقاف</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelVoiceRecording}
                      title="إلغاء التسجيل"
                      className="grid h-6 w-6 place-items-center rounded bg-black/30 text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <input
                ref={chatFileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const chosen = Array.from(e.target.files || []);
                  if (chosen.length) {
                    setPendingAttachments((prev) => [
                      ...prev,
                      ...chosen.map((file) => ({
                        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        file,
                        kind: 'file' as const
                      }))
                    ]);
                  }
                  e.target.value = '';
                }}
              />

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!isTeacher && !session.chat_enabled}
                  onClick={() => chatFileInputRef.current?.click()}
                  title="إرفاق أي نوع من الملفات"
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-[#2E7CF6]/50 hover:text-[#2E7CF6] disabled:opacity-40 cursor-pointer"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  disabled={(!isTeacher && !session.chat_enabled) || sendingChat}
                  onClick={() =>
                    isRecordingVoice ? void handleAttachRecordedVoice() : void handleStartVoiceRecording()
                  }
                  title={isRecordingVoice ? 'إيقاف التسجيل' : 'تسجيل رسالة صوتية (Voice Note)'}
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition disabled:opacity-40 cursor-pointer ${
                    isRecordingVoice
                      ? 'border-[#FB7185]/60 bg-[#FB7185]/20 text-[#FB7185]'
                      : 'border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-[#34D399]/50 hover:text-[#34D399]'
                  }`}
                >
                  {isRecordingVoice ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-3.5 w-3.5" />}
                </button>

                <input
                  type="text"
                  value={chatDraft}
                  disabled={!isTeacher && !session.chat_enabled}
                  onChange={(e) => setChatDraft(e.target.value)}
                  placeholder={
                    !isTeacher && !session.chat_enabled
                      ? 'أغلق المعلم الدردشة مؤقتاً'
                      : isTeacher && chatTarget === 'student'
                      ? `رسالة خاصة إلى ${
                          studentOptions.find((s) => s.userId === selectedStudentId)?.name || 'طالب'
                        }…`
                      : 'اكتب رسالتك هنا…'
                  }
                  className="h-8 w-0 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#050A18] px-2.5 text-xs text-[#F4F7FF] placeholder:text-[#7286B3] outline-none focus:border-[#2E7CF6] disabled:opacity-50"
                />

                <button
                  type="submit"
                  disabled={
                    sendingChat ||
                    (!chatDraft.trim() && pendingAttachments.length === 0 && !isRecordingVoice) ||
                    (!isTeacher && !session.chat_enabled) ||
                    (isTeacher && chatTarget === 'student' && !selectedStudentId)
                  }
                  className="grid h-8 w-9 shrink-0 place-items-center rounded-lg bg-[#2E7CF6] text-[#050A18] disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          </div>
        )}
      </FloatingWindow>
      {studentDetails && (() => {
        const total = studentDetails.total_points;
        const lvl = total === null ? null : levelFor(total);
        const online = peers.some(pr => pr.userId === studentDetails.student_id);
        const rows: Array<[string, string]> = [
          ['الحالة', studentDetails.status === 'admitted' ? (online ? 'حاضر ومتصل' : 'مقبول وغير متصل الآن') : studentDetails.status === 'waiting' ? 'في غرفة الانتظار' : studentDetails.status],
          ['المستوى', lvl ? `مستوى ${lvl.level} · ${levelTitle(lvl.level, studentDetails.level_titles)}` : '—'],
          ['تقدم المستوى', lvl ? `${lvl.progress}% — المستوى التالي عند ${lvl.nextAt} نقطة` : '—'],
          ['نقاط الحصة', studentDetails.session_points === null ? '—' : String(studentDetails.session_points)],
          ['إجمالي النقاط', total === null ? '—' : String(total)],
          ['طلب الانضمام', fmtDateTime(studentDetails.joined_at)],
          ['دخل الحصة', fmtDateTime(studentDetails.admitted_at)],
          ['مدة الحضور', fmtDuration(liveDurationSec(studentDetails))],
          ...(studentDetails.left_at ? [['آخر خروج', fmtDateTime(studentDetails.left_at)] as [string, string]] : []),
          ...(studentDetails.email ? [['البريد', studentDetails.email] as [string, string]] : []),
        ];
        return (
          <div dir="rtl" className="fixed inset-0 z-[90] grid place-items-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label="بيانات الطالب"
            onClick={() => setStudentDetails(null)}>
            <div className="max-h-[92dvh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-white/12 bg-[#0A1226] p-4 text-[#F4F7FF] shadow-2xl"
              onClick={(e) => e.stopPropagation()}>
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {studentDetails.avatar_url
                    ? <img src={studentDetails.avatar_url} alt="" className="h-10 w-10 rounded-full object-cover" />
                    : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#2E7CF6]/20 text-base font-black text-[#38BDF8]">{studentDetails.full_name.slice(0, 1)}</span>}
                  <div className="min-w-0">
                    <div className="truncate text-base font-black">{studentDetails.full_name}</div>
                    <div className="text-[12px] text-[#A8B6D8]">بيانات الطالب في الحصة</div>
                  </div>
                </div>
                <button type="button" aria-label="إغلاق" onClick={() => setStudentDetails(null)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer"><X className="h-4 w-4" /></button>
              </div>
              {detailsLoading && <div className="mb-2 text-[12px] text-[#A8B6D8]">جارٍ تحميل البيانات…</div>}
              {detailsError && <div className="mb-2 rounded-lg bg-[#FBBF24]/10 px-2.5 py-1.5 text-[12px] text-[#FBBF24]">{detailsError}</div>}
              <div className="grid grid-cols-2 gap-1.5">
                {rows.map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-white/8 bg-[#050A18]/70 px-2.5 py-2">
                    <div className="text-[11px] text-[#A8B6D8]">{k}</div>
                    <div className="mt-0.5 break-words text-[13px] font-bold">{v}</div>
                  </div>
                ))}
              </div>
              {lvl && (
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                  <div className="h-full rounded-full bg-[#FBBF24]" style={{ width: `${lvl.progress}%` }} />
                </div>
              )}
              <div className="mt-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-black"><Eye className="h-4 w-4 text-[#38BDF8]" /> لقطة سبورة الطالب</div>
                <button type="button" disabled={snapshotLoading || !online || studentDetails.status !== 'admitted'}
                  onClick={() => void loadBoardSnapshot(studentDetails.student_id)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#101B36] px-2.5 text-[12px] font-bold disabled:opacity-40 cursor-pointer">
                  <RotateCcw className="h-3.5 w-3.5" /> لقطة جديدة
                </button>
              </div>
              <div className="mt-2 overflow-hidden rounded-xl border border-white/10 bg-[#050A18]">
                {snapshotLoading ? (
                  <div className="grid aspect-video place-items-center text-[12px] text-[#A8B6D8]">جارٍ طلب اللقطة من جهاز الطالب…</div>
                ) : boardSnapshot ? (
                  <img src={boardSnapshot.dataUrl} alt={`لقطة سبورة ${studentDetails.full_name}`} className="block w-full" />
                ) : (
                  <div className="grid aspect-video place-items-center px-4 text-center text-[12px] text-[#A8B6D8]">{snapshotError || 'لا توجد لقطة بعد'}</div>
                )}
              </div>
              {boardSnapshot && (
                <div className="mt-1.5 text-[11px] text-[#A8B6D8]">
                  التُقطت {new Date(boardSnapshot.capturedAt).toLocaleTimeString('ar-EG')} · زوم {Math.round(boardSnapshot.viewport.zoom * 100)}% ·
                  {boardSnapshot.followTeacher ? ' متابع لشاشة المعلم' : ' يتصفح السبورة بنفسه'} · الأداة الحالية: {boardSnapshot.activeTool}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </>
  );
};
