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
  Hand,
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
import { formatPollOptionLabel } from '../lib/classroom-helpers';
import { BOARD_ASSETS_BUCKET, supabase } from '../lib/supabase.js';
import type { MediaAdapter, MediaParticipantState } from '../media/MediaAdapter';
import type { BoardSyncController, PresencePeer } from '../realtime/board-sync';
import {
  DEFAULT_ALLOWED_TOOLS,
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

export type ClassroomTabId = 'participants' | 'tools' | 'activities' | 'chat';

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
  endingSession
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

  // Hand Raise Queue (synced via Realtime Presence + broadcast)
  const [raisedHands, setRaisedHands] = useState<RaisedHandEntry[]>([]);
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
    { label: '', isCorrect: false },
    { label: '', isCorrect: false }
  ]);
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

  // Register top-bar buttons (#nb-btn-classroom & #nb-btn-chat)
  const refreshClassroomBtn = useCallback(() => {
    const btn = $<HTMLButtonElement>('#nb-btn-classroom');
    if (btn) {
      btn.style.display = '';
      const alertCount = isTeacher ? waitingParticipants.length + raisedHands.length : 0;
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

    return () => {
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
        { style: 'font-size:15px;font-weight:700;color:#e7e9f0;line-height:1.6' },
        esc(poll.question)
      );
      wrap.appendChild(qEl);

      if (poll.allow_multiple) {
        wrap.appendChild(
          el('div', { style: 'font-size:11px;color:#8b93a7' }, 'يمكنك اختيار أكثر من إجابة')
        );
      }

      const list = el('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-top:4px' });
      opts.forEach((opt, idx) => {
        const label = formatPollOptionLabel(opt, idx);
        const row = el('label', {
          style:
            'display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:#161922;cursor:pointer;color:#e7e9f0;font-size:13px'
        });
        const inp = el('input', {
          type: poll.allow_multiple ? 'checkbox' : 'radio',
          name: `poll_${poll.id}`,
          style: 'accent-color:#7aa2ff;width:16px;height:16px'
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
              toast(error.message || 'تعذر إرسال الإجابة', 'err');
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
    const { error } = await supabase
      .from('session_participants')
      .update({ status: 'admitted' })
      .eq('session_id', session.id)
      .eq('status', 'waiting');
    if (error) toast(error.message, 'err');
    else toast(`تم قبول جميع المنتظرين (${waitingParticipants.length})`, 'ok');
  };

  const handleDisableDrawForAll = async () => {
    if (!permHandle || !supabase) return;
    await permHandle.updateSessionPolicy({ students_can_draw: false });
    await supabase
      .from('session_participants')
      .update({ can_draw_override: null })
      .eq('session_id', session.id)
      .eq('status', 'admitted');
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
    const cleanedOpts = pollOptions
      .map((o) => ({ label: o.label.trim(), isCorrect: o.isCorrect }))
      .filter((o) => o.label.length > 0);
    if (!q) {
      toast('أدخل نص السؤال أولاً', 'err');
      return;
    }
    if (cleanedOpts.length < 2) {
      toast('أدخل خيارين على الأقل', 'err');
      return;
    }
    setCreatingPoll(true);
    const { error } = await supabase.from('polls').insert({
      session_id: session.id,
      teacher_id: perms.userId,
      question: q,
      options: cleanedOpts,
      allow_multiple: pollAllowMulti,
      is_active: true
    });
    setCreatingPoll(false);
    if (error) {
      toast(error.message, 'err');
      return;
    }
    setPollQuestion('');
    setPollOptions([
      { label: '', isCorrect: false },
      { label: '', isCorrect: false }
    ]);
    setPollAllowMulti(false);
    toast('تم إرسال الاستطلاع لجميع الطلاب', 'ok');
    void loadPollsAndResponses();
  };

  const handleClosePoll = async (pollId: string) => {
    if (!supabase || !isTeacher) return;
    const { error } = await supabase
      .from('polls')
      .update({ is_active: false, closed_at: new Date().toISOString() })
      .eq('id', pollId);
    if (error) toast(error.message, 'err');
    else toast('تم إغلاق الاستطلاع');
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
    let lastUploadErr: string | undefined;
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
      lastUploadErr = upErr.message;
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

    throw new Error(
      lastUploadErr
        ? `تعذر رفع الملف "${item.file.name}": ${lastUploadErr}`
        : `تعذر رفع الملف "${item.file.name}". تأكد من اتصالك وصلاحية التخزين.`
    );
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

        const { data, error } = await supabase
          .from('chat_messages')
          .insert({
            session_id: session.id,
            sender_id: perms.userId,
            content: serialized
          })
          .select('*')
          .single();
        if (error) {
          toast(error.message || 'تعذر إرسال الرسالة', 'err');
          return;
        }
        if (data) {
          const inserted = data as ChatMessageRow;
          setDbMessages((prev) =>
            prev.some((m) => m.id === inserted.id) ? prev : [...prev, inserted]
          );
          if (activityChannelRef.current && activitySubscribedRef.current) {
            void activityChannelRef.current.send({
              type: 'broadcast',
              event: 'public-chat',
              payload: { row: inserted, senderName: userNameRef.current }
            });
          }
        }
        if (perms.role === 'student') {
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
      toast(err?.message || 'تعذر إرسال الرسالة أو المرفقات', 'err');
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

  return (
    <>
      {/* Live Floating Synced Timer Pill (visible whenever timer is running/paused) */}
      {timerState.status !== 'idle' && (
        <div
          className="fixed left-1/2 top-16 z-[58] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-[#f2c25b]/45 bg-[#161922]/95 px-3.5 py-1.5 text-xs font-bold text-[#e7e9f0] shadow-lg backdrop-blur"
          dir="rtl"
        >
          <Timer className={`h-4 w-4 ${displaySeconds <= 15 ? 'animate-pulse text-[#ff7b7b]' : 'text-[#f2c25b]'}`} />
          <span className="font-mono text-sm nb-tabular">{formatTimerClock(displaySeconds)}</span>
          {timerState.status === 'paused' && (
            <span className="text-[10px] text-[#8b93a7]">(متوقف مؤقتاً)</span>
          )}
        </div>
      )}

      <FloatingWindow
        id="classroom"
        title={isTeacher ? 'إدارة الحصة التفاعلية' : 'الحصة والأنشطة'}
        icon={<Shield className="h-3.5 w-3.5 text-[#7aa2ff]" />}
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
        bodyClassName="!p-0 !flex !flex-col !overflow-hidden"
        headerExtra={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleMediaPanel}
              title={mediaPanelOpen ? 'إخفاء نافذة الوسائط' : 'إظهار نافذة الوسائط'}
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold cursor-pointer ${
                mediaPanelOpen
                  ? 'bg-[#5fd4a0]/20 text-[#5fd4a0]'
                  : 'bg-white/10 text-[#8b93a7] hover:text-white'
              }`}
            >
              <Radio className="h-3 w-3" />
              <span>الوسائط</span>
            </button>
            <span
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                syncStatus === 'connected'
                  ? 'bg-[#5fd4a0]/15 text-[#5fd4a0]'
                  : syncStatus === 'offline'
                  ? 'bg-[#ff7b7b]/15 text-[#ff7b7b]'
                  : 'bg-[#f2c25b]/15 text-[#f2c25b]'
              }`}
              title={`غرفة: ${session.room_code}`}
            >
              {syncStatus === 'offline' ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
              <span>{peers.length}</span>
            </span>
          </div>
        }
      >
        {/* 4 Inner Tabs */}
        <div className="grid grid-cols-4 gap-1 border-b border-white/10 bg-[#161922]/90 p-1.5 text-[11px] shrink-0">
          <button
            type="button"
            onClick={() => onActiveTabChange('participants')}
            className={`flex h-7 items-center justify-center gap-1 rounded-lg font-semibold transition cursor-pointer ${
              activeTab === 'participants'
                ? 'bg-[#1f2331] text-[#7aa2ff] ring-1 ring-[#7aa2ff]/35'
                : waitingParticipants.length > 0 && isTeacher
                ? 'text-[#f2c25b]'
                : 'text-[#8b93a7] hover:text-[#e7e9f0]'
            }`}
          >
            <Users className="h-3 w-3" />
            <span>المشاركون</span>
            {isTeacher && waitingParticipants.length > 0 && (
              <span className="rounded bg-[#f2c25b] px-1 text-[9.5px] font-bold text-[#0b1020]">
                {waitingParticipants.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onActiveTabChange('tools')}
            className={`flex h-7 items-center justify-center gap-1 rounded-lg font-semibold transition cursor-pointer ${
              activeTab === 'tools'
                ? 'bg-[#1f2331] text-[#7aa2ff] ring-1 ring-[#7aa2ff]/35'
                : 'text-[#8b93a7] hover:text-[#e7e9f0]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>الأدوات</span>
          </button>

          <button
            type="button"
            onClick={() => onActiveTabChange('activities')}
            className={`flex h-7 items-center justify-center gap-1 rounded-lg font-semibold transition cursor-pointer ${
              activeTab === 'activities'
                ? 'bg-[#1f2331] text-[#7aa2ff] ring-1 ring-[#7aa2ff]/35'
                : raisedHands.length > 0 && isTeacher
                ? 'text-[#f2c25b]'
                : 'text-[#8b93a7] hover:text-[#e7e9f0]'
            }`}
          >
            <BarChart3 className="h-3 w-3" />
            <span>الأنشطة</span>
            {isTeacher && raisedHands.length > 0 && (
              <span className="rounded bg-[#f2c25b] px-1 text-[9.5px] font-bold text-[#0b1020]">
                {raisedHands.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onActiveTabChange('chat')}
            className={`flex h-7 items-center justify-center gap-1 rounded-lg font-semibold transition cursor-pointer ${
              activeTab === 'chat'
                ? 'bg-[#1f2331] text-[#7aa2ff] ring-1 ring-[#7aa2ff]/35'
                : 'text-[#8b93a7] hover:text-[#e7e9f0]'
            }`}
          >
            <MessageSquare className="h-3 w-3" />
            <span>الدردشة</span>
            {unreadChat > 0 && activeTab !== 'chat' && (
              <span className="rounded bg-[#7aa2ff] px-1 text-[9.5px] font-bold text-[#0b1020]">
                {unreadChat}
              </span>
            )}
          </button>
        </div>

        {/* Tab Body */}
        {activeTab === 'participants' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-3 text-xs space-y-3">
            {isTeacher ? (
              <>
                {/* Room Status & Teacher Policies */}
                <div className="rounded-xl border border-white/10 bg-[#0f1117]/75 p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#8b93a7]">
                      غرفة: <b className="font-mono text-[#e7e9f0]">{session.room_code}</b>
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        session.media_provider === 'daily'
                          ? 'bg-[#7aa2ff]/15 text-[#7aa2ff]'
                          : 'bg-[#5fd4a0]/15 text-[#5fd4a0]'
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
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#1f2331] px-2 text-[11px] font-semibold text-[#e7e9f0] hover:border-[#ff7b7b]/50 cursor-pointer"
                    >
                      <VolumeX className="h-3.5 w-3.5 text-[#ff7b7b]" />
                      <span>كتم الجميع</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDisableDrawForAll()}
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#1f2331] px-2 text-[11px] font-semibold text-[#e7e9f0] hover:border-[#f2c25b]/50 cursor-pointer"
                    >
                      <Lock className="h-3.5 w-3.5 text-[#f2c25b]" />
                      <span>منع الرسم</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleToggleLockRoom()}
                      className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-semibold cursor-pointer ${
                        session.waiting_room_enabled
                          ? 'border-[#f2c25b]/45 bg-[#f2c25b]/15 text-[#f2c25b]'
                          : 'border-white/10 bg-[#1f2331] text-[#c5cce0]'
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
                        void permHandle?.updateSessionPolicy({ follow_teacher: !session.follow_teacher })
                      }
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                        session.follow_teacher
                          ? 'border-[#7aa2ff]/45 bg-[#7aa2ff]/15 text-[#e7e9f0]'
                          : 'border-white/10 bg-[#1f2331]/60 text-[#8b93a7]'
                      }`}
                    >
                      <span className="flex items-center gap-1">
                        <Compass className="h-3.5 w-3.5 text-[#7aa2ff]" />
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
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                        perms.lockTeacherElements
                          ? 'border-[#f2c25b]/45 bg-[#f2c25b]/15 text-[#e7e9f0]'
                          : 'border-white/10 bg-[#1f2331]/60 text-[#8b93a7]'
                      }`}
                    >
                      <span className="flex items-center gap-1">
                        <Lock className="h-3.5 w-3.5 text-[#f2c25b]" />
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
                          ? 'border-[#5fd4a0]/50 bg-[#5fd4a0]/15 text-[#5fd4a0]'
                          : 'border-white/10 bg-[#1f2331] text-[#e7e9f0] hover:border-[#7aa2ff]/50 hover:bg-[#282d3e]'
                      }`}
                    >
                      {copiedRoomCode ? (
                        <Check className="h-3.5 w-3.5 text-[#5fd4a0]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-[#7aa2ff]" />
                      )}
                      <span>{copiedRoomCode ? 'تم النسخ!' : 'نسخ كود الغرفة'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void onEndSession()}
                      disabled={endingSession}
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#ff7b7b]/40 bg-[#ff7b7b]/15 px-2 font-semibold text-[#ff7b7b] hover:bg-[#ff7b7b]/25 disabled:opacity-50 cursor-pointer"
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>{endingSession ? 'إنهاء…' : 'إنهاء الحصة'}</span>
                    </button>
                  </div>
                </div>

                {/* Waiting Room */}
                {waitingParticipants.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-[#f2c25b]">
                        غرفة الانتظار ({waitingParticipants.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleAdmitAll()}
                        className="inline-flex items-center gap-1 rounded-md bg-[#5fd4a0]/20 px-2 py-0.5 text-[10.5px] font-bold text-[#5fd4a0] hover:bg-[#5fd4a0]/30 cursor-pointer"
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
                          className="flex items-center justify-between gap-2 rounded-xl border border-[#f2c25b]/30 bg-[#f2c25b]/10 px-2.5 py-2"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{info?.full_name || 'طالب'}</div>
                            {info?.email && <div className="truncate text-[10px] text-[#8b93a7]">{info.email}</div>}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleParticipantAction(p, { status: 'admitted' })}
                              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#5fd4a0] px-2 text-[11px] font-bold text-[#0b1020] cursor-pointer"
                            >
                              <UserCheck className="h-3.5 w-3.5" />
                              <span>قبول</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleParticipantAction(p, { status: 'rejected' })}
                              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#ff7b7b]/20 px-2 text-[11px] font-bold text-[#ff7b7b] cursor-pointer"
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
                  <div className="text-[11px] font-bold text-[#8b93a7]">
                    الحاضرون ({admittedStudents.length})
                  </div>
                  {!admittedStudents.length ? (
                    <div className="rounded-xl bg-[#1f2331]/50 py-6 text-center text-[#8b93a7]">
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
                          className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#1f2331]/80 px-2.5 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`h-2 w-2 rounded-full shrink-0 ${
                                  mediaState?.isSpeaking
                                    ? 'bg-[#5fd4a0] ring-2 ring-[#5fd4a0]/40'
                                    : peers.some((pr) => pr.userId === p.user_id)
                                    ? 'bg-[#5fd4a0]'
                                    : 'bg-[#5b6378]'
                                }`}
                              />
                              <span className="truncate font-semibold">{info?.full_name || 'طالب'}</span>
                            </div>
                          </div>

                          {/* Single-row 7 uniform control buttons (identical for P2P & Daily) */}
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              title="كتم الصوت الفوري"
                              onClick={() => void mediaAdapter?.muteStudent(p.user_id)}
                              className="grid h-7 w-7 place-items-center rounded-md bg-black/30 text-[#c5cce0] hover:bg-[#ff7b7b]/20 hover:text-[#ff7b7b] cursor-pointer"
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
                                  ? 'bg-[#5fd4a0]/20 text-[#5fd4a0]'
                                  : 'bg-black/30 text-[#5b6378] hover:text-[#c5cce0]'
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
                                  ? 'bg-[#5fd4a0]/20 text-[#5fd4a0]'
                                  : 'bg-black/30 text-[#5b6378] hover:text-[#c5cce0]'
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
                                  ? 'bg-[#7aa2ff]/20 text-[#7aa2ff]'
                                  : 'bg-black/30 text-[#5b6378] hover:text-[#c5cce0]'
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
                                  ? 'bg-[#5fd4a0]/20 text-[#5fd4a0]'
                                  : 'bg-black/30 text-[#5b6378] hover:text-[#c5cce0]'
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
                                  ? 'bg-[#f2c25b]/25 text-[#f2c25b]'
                                  : 'bg-black/30 text-[#8b93a7] hover:text-white'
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
                              className="grid h-7 w-7 place-items-center rounded-md bg-black/30 text-[#ff7b7b]/80 hover:bg-[#ff7b7b]/25 hover:text-[#ff7b7b] cursor-pointer"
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
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#0f1117]/70 px-3 py-2">
                  <span className="text-[#8b93a7]">الحصة</span>
                  <span className="font-bold text-[#e7e9f0] truncate max-w-[160px]">{session.title}</span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#0f1117]/70 px-3 py-2">
                  <span className="text-[#8b93a7]">كود الغرفة</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyRoomCode()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-2 py-0.5 font-mono text-[11px] font-bold text-[#7aa2ff] hover:bg-white/10 cursor-pointer"
                  >
                    <span>{session.room_code}</span>
                    {copiedRoomCode ? <Check className="h-3 w-3 text-[#5fd4a0]" /> : <Copy className="h-3 w-3" />}
                  </button>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#0f1117]/70 px-3 py-2">
                  <span className="text-[#8b93a7]">صلاحية الرسم</span>
                  <span className={`font-bold ${perms.canDraw ? 'text-[#5fd4a0]' : 'text-[#f2c25b]'}`}>
                    {perms.canDraw ? 'مسموح لك بالرسم' : 'وضع المشاهدة فقط'}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#0f1117]/70 px-3 py-2">
                  <span className="text-[#8b93a7]">متابعة شاشة المعلم</span>
                  <span className={`font-bold ${perms.followTeacher ? 'text-[#7aa2ff]' : 'text-[#8b93a7]'}`}>
                    {perms.followTeacher ? 'مفعلة' : 'حرة'}
                  </span>
                </div>
                <div className="rounded-xl border border-white/5 bg-[#0f1117]/70 p-2.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#8b93a7]">صلاحيات الوسائط:</div>
                  <div className="flex flex-wrap gap-1.5">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        perms.micAllowed ? 'bg-[#5fd4a0]/15 text-[#5fd4a0]' : 'bg-white/5 text-[#5b6378]'
                      }`}
                    >
                      الميكروفون: {perms.micAllowed ? 'مسموح' : 'مقفل'}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        perms.camAllowed ? 'bg-[#5fd4a0]/15 text-[#5fd4a0]' : 'bg-white/5 text-[#5b6378]'
                      }`}
                    >
                      الكاميرا: {perms.camAllowed ? 'مسموح' : 'مقفل'}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        perms.screenAllowed ? 'bg-[#7aa2ff]/15 text-[#7aa2ff]' : 'bg-white/5 text-[#5b6378]'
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
                <div className="flex flex-wrap gap-1.5">
                  {TOOL_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => void handleApplyToolPreset(preset)}
                      className="rounded-lg border border-white/10 bg-[#1f2331] px-2.5 py-1.5 text-[11px] font-semibold text-[#e7e9f0] hover:border-[#7aa2ff]/50 cursor-pointer"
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
                        className="flex items-center justify-between rounded-xl border border-white/10 bg-[#1f2331]/70 px-3 py-2 cursor-pointer hover:bg-[#1f2331]"
                      >
                        <span className="font-semibold text-[#e7e9f0]">{t.name}</span>
                        <span className="relative inline-flex items-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => void handleToggleAllowedTool(t.id)}
                            className="peer sr-only"
                          />
                          <span className="h-5 w-9 rounded-full bg-[#0f1117] border border-white/15 transition peer-checked:bg-[#7aa2ff] after:content-[''] after:absolute after:top-0.5 after:right-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition peer-checked:after:-translate-x-4" />
                        </span>
                      </label>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[#8b93a7]">
                  الأدوات المصرح لك باستخدامها حالياً:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(perms.allowedTools || []).map((tid) => {
                    const def = TOOL_DEFS.find((d) => d.id === tid);
                    return (
                      <span
                        key={tid}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#7aa2ff]/35 bg-[#7aa2ff]/12 px-2.5 py-1 text-[11px] font-semibold text-[#e7e9f0]"
                      >
                        <Check className="h-3 w-3 text-[#7aa2ff]" />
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
            <div className="rounded-xl border border-white/10 bg-[#0f1117]/75 p-2.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-bold text-[#e7e9f0]">
                  <Sparkles className="h-3.5 w-3.5 text-[#f2c25b]" />
                  <span>التأثيرات التحفيزية للطلاب</span>
                </span>
                {isTeacher && studentOptions.length > 0 && (
                  <select
                    value={reactionTargetStudentId}
                    onChange={(e) => setReactionTargetStudentId(e.target.value)}
                    className="h-7 max-w-[140px] rounded-lg border border-white/10 bg-[#161922] px-2 text-[11px] text-[#e7e9f0] outline-none"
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

              <div className="grid grid-cols-4 gap-1.5">
                {MOTIVATIONAL_EFFECTS.map((eff) => {
                  const thumb = getEffectThumbUrl(eff);
                  return (
                    <button
                      key={eff.id}
                      type="button"
                      onClick={() => handleTriggerReaction(eff.id)}
                      title={`إطلاق تأثير: ${eff.label}`}
                      className="group relative flex flex-col items-center justify-center gap-1 rounded-xl border border-white/10 bg-[#161922] px-1 py-2 text-center transition hover:-translate-y-0.5 hover:border-[#7aa2ff]/45 hover:bg-[#1f2331] active:scale-95 cursor-pointer"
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
                      <span className="w-full truncate text-[10px] font-semibold text-[#c5cce0] group-hover:text-white">
                        {eff.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 1. Hand Raise Queue */}
            <div className="rounded-xl border border-white/10 bg-[#0f1117]/75 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-[#e7e9f0]">
                  <Hand className="h-3.5 w-3.5 text-[#f2c25b]" />
                  <span>طابور رفع اليد ({raisedHands.length})</span>
                </span>
                {!isTeacher && (
                  <button
                    type="button"
                    onClick={() => void handleToggleHandRaise()}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-bold cursor-pointer ${
                      myHandRaised
                        ? 'bg-[#f2c25b] text-[#0b1020]'
                        : 'bg-[#1f2331] text-[#e7e9f0] hover:bg-[#282d3e]'
                    }`}
                  >
                    <Hand className="h-3.5 w-3.5" />
                    <span>{myHandRaised ? 'خفض يدي' : 'رفع اليد'}</span>
                  </button>
                )}
              </div>

              {raisedHands.length === 0 ? (
                <div className="text-[11px] text-[#5b6378]">لا توجد أيادٍ مرفوعة حالياً</div>
              ) : (
                <div className="space-y-1.5">
                  {raisedHands.map((entry, idx) => (
                    <div
                      key={entry.userId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#f2c25b]/25 bg-[#f2c25b]/10 px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="grid h-5 w-5 place-items-center rounded-full bg-[#f2c25b] text-[10px] font-bold text-[#0b1020] shrink-0">
                          {idx + 1}
                        </span>
                        <span className="truncate font-semibold text-[#e7e9f0]">{entry.name}</span>
                      </div>
                      {isTeacher && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleGrantStudentTurn(entry)}
                            className="rounded-md bg-[#5fd4a0] px-2 py-1 text-[10px] font-bold text-[#0b1020] cursor-pointer"
                          >
                            السماح بالتحدث والكتابة
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDismissHand(entry)}
                            className="rounded-md bg-white/10 px-2 py-1 text-[10px] font-semibold text-[#c5cce0] hover:bg-white/20 cursor-pointer"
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
            <div className="rounded-xl border border-white/10 bg-[#0f1117]/75 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-[#e7e9f0]">
                  <Timer className="h-3.5 w-3.5 text-[#7aa2ff]" />
                  <span>مؤقت الحصة التنازلي</span>
                </span>
                <span className="font-mono text-sm font-bold text-[#f2c25b] nb-tabular">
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
                    className="h-7 w-14 rounded-lg border border-white/10 bg-[#161922] px-2 text-center font-mono text-[#e7e9f0] outline-none"
                    title="الدقائق"
                  />
                  <span className="text-[#8b93a7]">د</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={timerSecInput}
                    onChange={(e) => setTimerSecInput(Math.min(59, Math.max(0, Number(e.target.value) || 0)))}
                    className="h-7 w-14 rounded-lg border border-white/10 bg-[#161922] px-2 text-center font-mono text-[#e7e9f0] outline-none"
                    title="الثواني"
                  />
                  <span className="text-[#8b93a7]">ث</span>

                  {timerState.status === 'running' ? (
                    <button
                      type="button"
                      onClick={() => void handlePauseTimer()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#f2c25b] px-2.5 text-[11px] font-bold text-[#0b1020] cursor-pointer"
                    >
                      <Pause className="h-3 w-3" />
                      <span>إيقاف مؤقت</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartTimer()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#5fd4a0] px-2.5 text-[11px] font-bold text-[#0b1020] cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      <span>تشغيل</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleResetTimer()}
                    className="grid h-7 w-7 place-items-center rounded-lg bg-[#1f2331] text-[#8b93a7] hover:text-white cursor-pointer"
                    title="إعادة ضبط"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* 3. Polls / Quick Quizzes */}
            <div className="rounded-xl border border-white/10 bg-[#0f1117]/75 p-2.5 space-y-2.5">
              <div className="flex items-center gap-1.5 font-bold text-[#e7e9f0]">
                <BarChart3 className="h-3.5 w-3.5 text-[#5fd4a0]" />
                <span>الاستطلاعات والاختبارات السريعة ({polls.length})</span>
              </div>

              {isTeacher && (
                <form onSubmit={(e) => void handleCreatePoll(e)} className="space-y-2 border-b border-white/10 pb-2.5">
                  <input
                    type="text"
                    value={pollQuestion}
                    onChange={(e) => setPollQuestion(e.target.value)}
                    placeholder="اكتب سؤالاً سريعاً للطلاب…"
                    className="h-8 w-full rounded-lg border border-white/10 bg-[#161922] px-2.5 text-[#e7e9f0] placeholder:text-[#5b6378] outline-none focus:border-[#7aa2ff]"
                  />

                  <div className="space-y-1.5">
                    {pollOptions.map((opt, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={opt.label}
                          onChange={(e) =>
                            setPollOptions((prev) =>
                              prev.map((o, i) => (i === idx ? { ...o, label: e.target.value } : o))
                            )
                          }
                          placeholder={`الخيار ${idx + 1}`}
                          className="h-7 flex-1 rounded-lg border border-white/10 bg-[#161922] px-2 text-[#e7e9f0] placeholder:text-[#5b6378] outline-none"
                        />
                        <button
                          type="button"
                          title="تحديد كإجابة صحيحة (اختياري)"
                          onClick={() =>
                            setPollOptions((prev) =>
                              prev.map((o, i) => (i === idx ? { ...o, isCorrect: !o.isCorrect } : o))
                            )
                          }
                          className={`grid h-7 w-7 place-items-center rounded-lg border cursor-pointer ${
                            opt.isCorrect
                              ? 'border-[#5fd4a0]/50 bg-[#5fd4a0]/20 text-[#5fd4a0]'
                              : 'border-white/10 bg-[#161922] text-[#5b6378]'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        {pollOptions.length > 2 && (
                          <button
                            type="button"
                            onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                            className="grid h-7 w-7 place-items-center rounded-lg bg-[#161922] text-[#8b93a7] hover:text-[#ff7b7b] cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {pollOptions.length < 6 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPollOptions((prev) => [...prev, { label: '', isCorrect: false }])
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#1f2331] px-2 text-[10.5px] font-semibold text-[#c5cce0] hover:bg-[#282d3e] cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          <span>خيار</span>
                        </button>
                      )}
                      <label className="flex items-center gap-1 text-[10.5px] text-[#8b93a7] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pollAllowMulti}
                          onChange={(e) => setPollAllowMulti(e.target.checked)}
                          className="accent-[#7aa2ff]"
                        />
                        <span>متعدد</span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={creatingPoll}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#7aa2ff] px-3 text-[11px] font-bold text-[#0b1020] disabled:opacity-50 cursor-pointer"
                    >
                      <span>{creatingPoll ? 'نشر…' : 'نشر الاستطلاع'}</span>
                    </button>
                  </div>
                </form>
              )}

              {/* Polls Results / Student Voting List */}
              {polls.length === 0 ? (
                <div className="text-[11px] text-[#5b6378]">لم تُنشأ استطلاعات في هذه الحصة بعد</div>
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
                        className="rounded-lg border border-white/10 bg-[#161922] p-2.5 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-bold text-[#e7e9f0] leading-5">{poll.question}</div>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold shrink-0 ${
                              poll.is_active
                                ? 'bg-[#5fd4a0]/15 text-[#5fd4a0]'
                                : 'bg-white/10 text-[#8b93a7]'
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
                                    <span className="text-[#c5cce0]">{label}</span>
                                    {isTeacher && (
                                      <span className="font-mono text-[#8b93a7] nb-tabular">
                                        {pct}% ({count})
                                      </span>
                                    )}
                                  </div>
                                  {isTeacher && (
                                    <div className="h-1.5 overflow-hidden rounded-full bg-[#0f1117]">
                                      <div
                                        className="h-full rounded-full bg-[#7aa2ff]"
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
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#7aa2ff] px-3 text-[11px] font-bold text-[#0b1020] cursor-pointer"
                          >
                            <span>فتح نافذة التصويت</span>
                          </button>
                        )}

                        {isTeacher && (
                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                            <span className="text-[10px] text-[#8b93a7]">{totalVotes} مشارك</span>
                            <div className="flex items-center gap-1.5">
                              {poll.is_active && (
                                <button
                                  type="button"
                                  onClick={() => void handleClosePoll(poll.id)}
                                  className="rounded-md bg-[#ff7b7b]/15 px-2 py-1 text-[10px] font-semibold text-[#ff7b7b] hover:bg-[#ff7b7b]/25 cursor-pointer"
                                >
                                  إغلاق الاستطلاع
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleInsertPollMarkdown(poll)}
                                className="inline-flex items-center gap-1 rounded-md bg-[#7aa2ff]/15 px-2 py-1 text-[10px] font-semibold text-[#7aa2ff] hover:bg-[#7aa2ff]/25 cursor-pointer"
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
            <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#161922]/80 px-3 py-2 text-[11px] shrink-0">
              <span className={session.chat_enabled ? 'text-[#5fd4a0] font-semibold' : 'text-[#ff7b7b] font-semibold'}>
                {session.chat_enabled ? 'الدردشة مفتوحة للجميع' : 'الدردشة مغلقة للطلاب'}
              </span>
              {isTeacher && (
                <button
                  type="button"
                  onClick={() =>
                    void permHandle?.updateSessionPolicy({ chat_enabled: !session.chat_enabled })
                  }
                  className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] font-bold cursor-pointer ${
                    session.chat_enabled
                      ? 'bg-[#ff7b7b]/15 text-[#ff7b7b]'
                      : 'bg-[#5fd4a0]/20 text-[#5fd4a0]'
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
                <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-xs text-[#5b6378]">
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
                          ? 'border-[#7aa2ff]/35 bg-[#7aa2ff]/10'
                          : 'border-white/10 bg-[#0f1117]/80'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate font-bold text-[#e7e9f0]">{m.senderName}</span>
                          {m.isTeacherSender && (
                            <span className="rounded bg-[#f2c25b]/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#f2c25b]">
                              معلم
                            </span>
                          )}
                          {m.isPrivate && (
                            <span className="rounded bg-[#f2c25b]/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#f2c25b]">
                              {mine || isTeacher ? `خاص ← ${m.recipientName}` : 'خاص لك من المعلم'}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-[#5b6378] nb-tabular shrink-0">
                          {formatMsgTime(m.createdAt)}
                        </span>
                      </div>

                      {m.content && (
                        <p className="whitespace-pre-wrap break-words leading-5 text-[#e7e9f0]">{m.content}</p>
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
                                className="rounded-lg border border-white/10 bg-[#161922]/90 p-2 space-y-1.5"
                              >
                                {isImg && (
                                  <img
                                    src={safeUrl}
                                    alt={att.name}
                                    className="max-h-40 w-full rounded-md object-contain bg-[#0b0d12]"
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
                                    className="max-h-44 w-full rounded-md bg-[#0b0d12]"
                                  />
                                )}
                                {isAud && (
                                  <div className="space-y-1">
                                    {att.kind === 'voice' && (
                                      <div className="flex items-center justify-between text-[10px] text-[#5fd4a0] font-semibold">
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
                                  <div className="flex items-center justify-between text-[10px] text-[#5fd4a0] font-semibold">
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
                                          className="inline-flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 text-[9.5px] text-[#e7e9f0] hover:bg-white/20 cursor-pointer"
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
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <AttIcon className="h-3.5 w-3.5 shrink-0 text-[#7aa2ff]" />
                                      <span className="truncate font-semibold text-[#e7e9f0]" title={att.name}>
                                        {att.name}
                                      </span>
                                      <span className="font-mono text-[10px] text-[#8b93a7] nb-tabular shrink-0">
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
                                        className="inline-flex h-6 items-center gap-1 rounded-md bg-white/10 px-2 text-[10px] font-semibold text-[#e7e9f0] hover:bg-[#7aa2ff] hover:text-[#0b1020] shrink-0"
                                      >
                                        <Download className="h-3 w-3" />
                                        <span>تنزيل</span>
                                      </a>
                                    ) : att.storagePath && failedUrlPaths[att.storagePath] ? (
                                      <button
                                        type="button"
                                        onClick={() => void resolveAttachmentPath(att.storagePath!, true)}
                                        className="inline-flex h-6 items-center gap-1 rounded-md bg-white/10 px-2 text-[10px] font-semibold text-[#e7e9f0] hover:bg-white/20 shrink-0 cursor-pointer"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        <span>إعادة</span>
                                      </button>
                                    ) : (
                                      <span className="text-[10px] text-[#8b93a7] shrink-0">جارٍ التحميل…</span>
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
              className="border-t border-white/10 bg-[#161922] p-2.5 space-y-2 shrink-0"
            >
              {isTeacher && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                  <div className="flex items-center gap-1 rounded-lg bg-[#0f1117] p-0.5">
                    <button
                      type="button"
                      onClick={() => setChatTarget('group')}
                      className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${
                        chatTarget === 'group' ? 'bg-[#7aa2ff] text-[#0b1020]' : 'text-[#8b93a7]'
                      }`}
                    >
                      المجموعة
                    </button>
                    <button
                      type="button"
                      onClick={() => setChatTarget('student')}
                      className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${
                        chatTarget === 'student' ? 'bg-[#f2c25b] text-[#0b1020]' : 'text-[#8b93a7]'
                      }`}
                    >
                      طالب محدد
                    </button>
                  </div>
                  {chatTarget === 'student' && (
                    <select
                      value={selectedStudentId}
                      onChange={(e) => setSelectedStudentId(e.target.value)}
                      className="h-7 max-w-[170px] rounded-lg border border-[#f2c25b]/35 bg-[#0f1117] px-2 text-[#e7e9f0] outline-none"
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
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10.5px] text-[#e7e9f0] max-w-full ${
                        item.kind === 'voice'
                          ? 'border-[#5fd4a0]/40 bg-[#5fd4a0]/12'
                          : 'border-[#7aa2ff]/35 bg-[#7aa2ff]/10'
                      }`}
                    >
                      {item.kind === 'voice' ? (
                        <Mic className="h-3 w-3 shrink-0 text-[#5fd4a0]" />
                      ) : (
                        <Paperclip className="h-3 w-3 shrink-0 text-[#7aa2ff]" />
                      )}
                      <span className="truncate max-w-[140px]" title={item.file.name}>
                        {item.kind === 'voice'
                          ? `رسالة صوتية (${formatTimerClock(item.durationSec || 1)})`
                          : item.file.name}
                      </span>
                      <span className="font-mono text-[9.5px] text-[#8b93a7] nb-tabular shrink-0">
                        {formatFileSize(item.file.size)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
                          setPendingAttachments((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                        title="إزالة المرفق"
                        className="text-[#8b93a7] hover:text-[#ff7b7b] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Voice Note Recording Banner */}
              {isRecordingVoice && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#ff7b7b]/40 bg-[#ff7b7b]/12 px-2.5 py-1.5 text-[11px]">
                  <div className="flex items-center gap-2 text-[#ff7b7b] font-semibold">
                    <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#ff7b7b]" />
                    <span>جارٍ تسجيل رسالة صوتية…</span>
                    <span className="font-mono nb-tabular">{formatTimerClock(voiceRecordSec)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleAttachRecordedVoice()}
                      title="إيقاف وإرفاق للمعاينة"
                      className="inline-flex h-6 items-center gap-1 rounded bg-[#1f2331] px-2 text-[10px] font-semibold text-[#e7e9f0] hover:bg-[#282d3e] cursor-pointer"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      <span>إيقاف</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelVoiceRecording}
                      title="إلغاء التسجيل"
                      className="grid h-6 w-6 place-items-center rounded bg-black/30 text-[#ff7b7b] hover:bg-[#ff7b7b]/25 cursor-pointer"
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
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-[#0f1117] text-[#c5cce0] hover:border-[#7aa2ff]/50 hover:text-[#7aa2ff] disabled:opacity-40 cursor-pointer"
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
                      ? 'border-[#ff7b7b]/60 bg-[#ff7b7b]/20 text-[#ff7b7b]'
                      : 'border-white/10 bg-[#0f1117] text-[#c5cce0] hover:border-[#5fd4a0]/50 hover:text-[#5fd4a0]'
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
                  className="h-8 w-0 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0f1117] px-2.5 text-xs text-[#e7e9f0] placeholder:text-[#5b6378] outline-none focus:border-[#7aa2ff] disabled:opacity-50"
                />

                <button
                  type="submit"
                  disabled={
                    sendingChat ||
                    (!chatDraft.trim() && pendingAttachments.length === 0 && !isRecordingVoice) ||
                    (!isTeacher && !session.chat_enabled) ||
                    (isTeacher && chatTarget === 'student' && !selectedStudentId)
                  }
                  className="grid h-8 w-9 shrink-0 place-items-center rounded-lg bg-[#7aa2ff] text-[#0b1020] disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          </div>
        )}
      </FloatingWindow>
    </>
  );
};
