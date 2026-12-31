import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileText,
  FileVideo,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  Paperclip,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Users,
  Video,
  VideoOff,
  X
} from 'lucide-react';
import { syncBoardMediaDom, useAudioOutput } from '../core/audio-output';
import { $, toast } from '../core/dom';
import { ic } from '../core/icons';
import {
  captureCanvasFallbackStream,
  isDisplayCapturePolicyBlocked,
  MediaRequestError,
  type MediaPermissionKind,
  type PermissionStateValue,
  requestCameraStream,
  requestMicrophoneStream,
  requestScreenShareStream,
  setActiveRoomStreams,
  stopMediaStream,
  watchMediaPermission
} from '../core/media-permissions';
import { hooks, registerHooks } from '../core/state';
import {
  isFloatingWinPinned,
  registerExtraPanel,
  resetFloatingWinLayout,
  toggleFloatingWinPin
} from '../core/panel-registry';
import { getMediaPrefs, idb } from '../core/storage';
import { BOARD_ASSETS_BUCKET, isSupabaseConfigured, supabase } from '../lib/supabase.js';
import { useAuth } from '../state/auth';
import { FloatingWindow } from './FloatingWindow';

export interface RoomMediaStreams {
  audio: MediaStream | null;
  camera: MediaStream | null;
  screen: MediaStream | null;
}

export type ChatTarget = 'group' | 'teacher' | 'student';

export interface ChatStudentOption {
  userId: string;
  name: string;
  email?: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  url?: string;
  idbKey?: string;
}

export interface ChatMessage {
  id: string;
  senderId?: string;
  senderName: string;
  senderRole: 'teacher' | 'student' | 'guest';
  target: ChatTarget;
  recipientId?: string | null;
  recipientName?: string | null;
  text: string;
  attachments?: ChatAttachment[];
  createdAt: number;
  isSelf?: boolean;
}

interface RoomMediaControlsProps {
  roomCode: string;
  isTeacher?: boolean;
  students?: ChatStudentOption[];
  canUseAudio?: boolean;
  canUseCamera?: boolean;
  canShareScreen?: boolean;
  onStreamsChange?: (streams: RoomMediaStreams) => void;
}

function loadChatMessages(roomCode: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem('nb:chat:' + roomCode);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-150) : [];
  } catch {
    return [];
  }
}

function saveChatMessages(roomCode: string, messages: ChatMessage[]): void {
  try {
    // Strip transient blob: URLs before serializing so idbKey hydration handles them cleanly
    const serializable = messages.slice(-150).map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) =>
        a.idbKey && a.url?.startsWith('blob:') ? { ...a, url: undefined } : a
      )
    }));
    localStorage.setItem('nb:chat:' + roomCode, JSON.stringify(serializable));
  } catch {}
}

function formatChatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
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

function readFileAsDataUrl(file: File): Promise<string> {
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

export const RoomMediaControls: React.FC<RoomMediaControlsProps> = ({
  roomCode,
  isTeacher,
  students = [],
  canUseAudio = true,
  canUseCamera = true,
  canShareScreen = true,
  onStreamsChange
}) => {
  const { user, profile } = useAuth();
  const effectiveIsTeacher = Boolean(isTeacher || profile?.role === 'teacher');

  const [micPerm, setMicPerm] = useState<PermissionStateValue>('prompt');
  const [camPerm, setCamPerm] = useState<PermissionStateValue>('prompt');

  const [micActive, setMicActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [camActive, setCamActive] = useState(false);
  const [camInfo, setCamInfo] = useState('');
  const [screenActive, setScreenActive] = useState(false);
  const [screenInfo, setScreenInfo] = useState('');
  const [screenSourceLabel, setScreenSourceLabel] = useState('شاشة / نافذة');

  // Chat state
  const [chatOpen, setChatOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<ChatTarget>('group');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [chatFilter, setChatFilter] = useState<'all' | 'group' | 'private'>('all');
  const [chatDraft, setChatDraft] = useState('');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [sendingChat, setSendingChat] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadChatMessages(roomCode));
  const [hydratedUrls, setHydratedUrls] = useState<Record<string, string>>({});
  const [unreadCount, setUnreadCount] = useState(0);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceRecordSec, setVoiceRecordSec] = useState(0);

  // Permission / Policy error modal state
  const [permModal, setPermModal] = useState<{
    kind: MediaPermissionKind;
    message: string;
    policyBlocked?: boolean;
  } | null>(null);

  const micStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micRafRef = useRef<number>(0);

  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatFileInputRef = useRef<HTMLInputElement | null>(null);
  const chatChannelRef = useRef<any>(null);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voiceStartedAtRef = useRef<number>(0);
  const clientIdRef = useRef<string>(
    typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())
  );

  // Ensure teacher selected student stays valid and resets 'teacher' target if role switches
  useEffect(() => {
    if (effectiveIsTeacher && chatTarget === 'teacher') {
      setChatTarget('group');
    }
    if (!effectiveIsTeacher && chatTarget === 'student') {
      setChatTarget('group');
    }
  }, [effectiveIsTeacher, chatTarget]);

  useEffect(() => {
    if (!students.length) {
      if (selectedStudentId) setSelectedStudentId('');
      return;
    }
    if (!selectedStudentId || !students.some((s) => s.userId === selectedStudentId)) {
      setSelectedStudentId(students[0].userId);
    }
  }, [students, selectedStudentId]);

  // Keep fresh refs for imperative top-bar hook clicks
  const stateRef = useRef({
    micActive,
    camActive,
    screenActive,
    chatOpen,
    micPerm,
    camPerm,
    unreadCount,
    userId: user?.id || '',
    effectiveIsTeacher
  });
  const { boardVolume01 } = useAudioOutput();
  useEffect(() => {
    syncBoardMediaDom();
  }, [boardVolume01, messages.length]);
  stateRef.current = {
    micActive,
    camActive,
    screenActive,
    chatOpen,
    micPerm,
    camPerm,
    unreadCount,
    userId: user?.id || '',
    effectiveIsTeacher
  };

  const emitStreams = useCallback(() => {
    const next: RoomMediaStreams = {
      audio: micStreamRef.current,
      camera: camStreamRef.current,
      screen: screenStreamRef.current
    };
    setActiveRoomStreams(next);
    onStreamsChange?.(next);
  }, [onStreamsChange]);

  const refreshMediaBarBtns = useCallback(() => {
    const s = stateRef.current;

    const micBtn = $<HTMLButtonElement>('#nb-btn-mic');
    if (micBtn) {
      micBtn.style.display = canUseAudio ? '' : 'none';
      micBtn.innerHTML = ic(s.micActive ? 'mic' : 'micOff', 17);
      micBtn.classList.toggle('on-ok', s.micActive);
      micBtn.classList.toggle('is-err', !s.micActive && s.micPerm === 'denied');
      micBtn.setAttribute(
        'data-tip',
        s.micActive ? 'إيقاف الميكروفون (الصوت نشط)' : 'تشغيل الميكروفون (الصوت)'
      );
    }

    const camBtn = $<HTMLButtonElement>('#nb-btn-cam');
    if (camBtn) {
      camBtn.style.display = canUseCamera ? '' : 'none';
      camBtn.innerHTML = ic(s.camActive ? 'video' : 'videoOff', 17);
      camBtn.classList.toggle('on-ok', s.camActive);
      camBtn.classList.toggle('is-err', !s.camActive && s.camPerm === 'denied');
      camBtn.setAttribute('data-tip', s.camActive ? 'إغلاق نافذة الكاميرا' : 'تشغيل الكاميرا');
    }

    const scrBtn = $<HTMLButtonElement>('#nb-btn-screen');
    if (scrBtn) {
      scrBtn.style.display = canShareScreen ? '' : 'none';
      scrBtn.innerHTML = ic(s.screenActive ? 'screenShareOff' : 'screenShare', 17);
      scrBtn.classList.toggle('on', s.screenActive);
      scrBtn.setAttribute('data-tip', s.screenActive ? 'إيقاف مشاركة الشاشة' : 'مشاركة الشاشة');
    }

    const chatBtn = $<HTMLButtonElement>('#nb-btn-chat');
    if (chatBtn) {
      const badge = !s.chatOpen && s.unreadCount > 0 ? `<span class="nb-badge">${Math.min(99, s.unreadCount)}</span>` : '';
      chatBtn.innerHTML = ic('messageSquare', 17) + badge;
      chatBtn.classList.toggle('on', s.chatOpen);
      chatBtn.setAttribute('data-tip', s.chatOpen ? 'إغلاق الشات النصي' : 'شات المجموعة والمعلم');
    }

    const volBtn = $<HTMLButtonElement>('#nb-btn-volume');
    if (volBtn) {
      volBtn.style.display = '';
    }
    hooks.applyLayout?.('toolbar');
  }, [canShareScreen, canUseAudio, canUseCamera]);

  const stopMic = useCallback(() => {
    if (micRafRef.current) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = 0;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    stopMediaStream(micStreamRef.current);
    micStreamRef.current = null;
    setMicLevel(0);
    setMicActive(false);
    emitStreams();
  }, [emitStreams]);

  const stopCamera = useCallback(() => {
    stopMediaStream(camStreamRef.current);
    camStreamRef.current = null;
    if (camVideoRef.current) camVideoRef.current.srcObject = null;
    setCamInfo('');
    setCamActive(false);
    emitStreams();
  }, [emitStreams]);

  const stopScreen = useCallback(() => {
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
    setScreenInfo('');
    setScreenActive(false);
    emitStreams();
  }, [emitStreams]);

  const startMic = useCallback(async () => {
    try {
      const prefs = getMediaPrefs();
      const stream = await requestMicrophoneStream(prefs.audioInputId || undefined);
      stopMic();
      micStreamRef.current = stream;
      setMicPerm('granted');

      const track = stream.getAudioTracks()[0];
      track?.addEventListener('ended', () => {
        stopMic();
      });

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (!micStreamRef.current) return;
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          setMicLevel(Math.min(100, Math.round((sum / data.length / 128) * 100)));
          micRafRef.current = requestAnimationFrame(tick);
        };
        micRafRef.current = requestAnimationFrame(tick);
      }

      setMicActive(true);
      setPermModal(null);
      emitStreams();
      toast('تم تفعيل الميكروفون بنجاح', 'ok');
    } catch (err: any) {
      setPermModal({
        kind: 'microphone',
        message: err?.message || 'تعذر تشغيل الميكروفون. تحقق من أذونات المتصفح.'
      });
    }
  }, [emitStreams, stopMic]);

  const startCamera = useCallback(async () => {
    try {
      const prefs = getMediaPrefs();
      const stream = await requestCameraStream(prefs.videoInputId || undefined);
      stopCamera();
      camStreamRef.current = stream;
      setCamPerm('granted');

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      if (settings?.width && settings?.height) {
        setCamInfo(`${settings.width} × ${settings.height}`);
      }
      track?.addEventListener('ended', () => {
        stopCamera();
      });

      setCamActive(true);
      setPermModal(null);
      emitStreams();
      toast('تم تشغيل الكاميرا في نافذة عائمة', 'ok');
    } catch (err: any) {
      setPermModal({
        kind: 'camera',
        message: err?.message || 'تعذر تشغيل الكاميرا. تحقق من أذونات المتصفح.'
      });
    }
  }, [emitStreams, stopCamera]);

  const startScreenShare = useCallback(async () => {
    try {
      // Call getDisplayMedia immediately to preserve transient user gesture
      const stream = await requestScreenShareStream(true);
      stopScreen();
      screenStreamRef.current = stream;

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      if (settings?.width && settings?.height) {
        setScreenInfo(`${settings.width} × ${settings.height}`);
      }
      setScreenSourceLabel(track?.label ? track.label.slice(0, 28) : 'شاشة / نافذة');
      track?.addEventListener('ended', () => {
        stopScreen();
        toast('تم إيقاف مشاركة الشاشة');
      });

      setScreenActive(true);
      setPermModal(null);
      emitStreams();
      toast('بدأت مشاركة الشاشة بنجاح', 'ok');
    } catch (err: any) {
      if (err instanceof MediaRequestError && err.code === 'CANCELLED') {
        toast(err.message);
        return;
      }
      const policyBlocked = isDisplayCapturePolicyBlocked(err);
      setPermModal({
        kind: 'screen',
        message: err?.message || 'تعذر بدء مشاركة الشاشة.',
        policyBlocked
      });
    }
  }, [emitStreams, stopScreen]);

  const startBoardCanvasShare = useCallback(() => {
    const stream = captureCanvasFallbackStream(24);
    if (!stream) {
      toast('تعذر التقاط مساحة السبورة حالياً', 'err');
      return;
    }
    stopScreen();
    screenStreamRef.current = stream;
    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.();
    if (settings?.width && settings?.height) {
      setScreenInfo(`${settings.width} × ${settings.height}`);
    }
    setScreenSourceLabel('بث مباشر لمساحة السبورة');
    track?.addEventListener('ended', () => {
      stopScreen();
    });
    setScreenActive(true);
    setPermModal(null);
    emitStreams();
    toast('تم تشغيل بث السبورة داخل نافذة المشاركة', 'ok');
  }, [emitStreams, stopScreen]);

  // Register imperative hooks for the top bar (#panel-main)
  useEffect(() => {
    registerHooks({
      toggleMic: () => {
        if (!canUseAudio) return;
        if (stateRef.current.micActive) {
          stopMic();
          toast('تم إيقاف الميكروفون');
        } else {
          void startMic();
        }
      },
      toggleCam: () => {
        if (!canUseCamera) return;
        if (stateRef.current.camActive) {
          stopCamera();
          toast('تم إيقاف الكاميرا');
        } else {
          void startCamera();
        }
      },
      toggleScreenShare: () => {
        if (!canShareScreen) return;
        if (stateRef.current.screenActive) {
          stopScreen();
          toast('تم إيقاف مشاركة الشاشة');
        } else {
          void startScreenShare();
        }
      },
      toggleChat: () => {
        setChatOpen((prev) => {
          const next = !prev;
          if (next) setUnreadCount(0);
          return next;
        });
      },
      refreshMediaBarBtns
    });
    refreshMediaBarBtns();
  }, [
    canShareScreen,
    canUseAudio,
    canUseCamera,
    refreshMediaBarBtns,
    startCamera,
    startMic,
    startScreenShare,
    stopCamera,
    stopMic,
    stopScreen
  ]);

  useEffect(() => {
    const unregChat = registerExtraPanel({
      id: 'chat',
      title: 'شات المجموعة والمعلم',
      icon: 'messageSquare',
      desc: 'المحادثة النصية والملفات والرسائل الصوتية',
      order: 50,
      hasPin: true,
      isOpen: () => stateRef.current.chatOpen,
      setOpen: (v) => {
        setChatOpen(v);
        if (v) setUnreadCount(0);
      },
      isPinned: () => isFloatingWinPinned('chat'),
      togglePin: () => {
        const pinned = toggleFloatingWinPin('chat');
        toast(pinned ? 'تم قفل نافذة الشات في مكانها' : 'نافذة الشات حرة الحركة الآن');
      },
      resetLayout: () => {
        resetFloatingWinLayout('chat');
        toast('تمت إعادة تعيين موضع نافذة الشات', 'ok');
      }
    });
    const unregCam = registerExtraPanel({
      id: 'camera',
      title: 'الكاميرا',
      icon: 'video',
      desc: 'نافذة الكاميرا العائمة',
      order: 55,
      hasPin: true,
      isOpen: () => stateRef.current.camActive,
      setOpen: (v) => {
        if (v) {
          if (canUseCamera && !stateRef.current.camActive) void startCamera();
        } else if (stateRef.current.camActive) {
          stopCamera();
          toast('تم إيقاف الكاميرا');
        }
      },
      isPinned: () => isFloatingWinPinned('camera'),
      togglePin: () => {
        const pinned = toggleFloatingWinPin('camera');
        toast(pinned ? 'تم قفل نافذة الكاميرا في مكانها' : 'نافذة الكاميرا حرة الحركة الآن');
      },
      resetLayout: () => {
        resetFloatingWinLayout('camera');
        toast('تمت إعادة تعيين موضع نافذة الكاميرا', 'ok');
      }
    });
    const unregScreen = registerExtraPanel({
      id: 'screen',
      title: 'مشاركة الشاشة',
      icon: 'screenShare',
      desc: 'نافذة بث ومشاركة الشاشة',
      order: 60,
      hasPin: true,
      isOpen: () => stateRef.current.screenActive,
      setOpen: (v) => {
        if (v) {
          if (canShareScreen && !stateRef.current.screenActive) void startScreenShare();
        } else if (stateRef.current.screenActive) {
          stopScreen();
          toast('تم إيقاف مشاركة الشاشة');
        }
      },
      isPinned: () => isFloatingWinPinned('screen'),
      togglePin: () => {
        const pinned = toggleFloatingWinPin('screen');
        toast(pinned ? 'تم قفل نافذة مشاركة الشاشة في مكانها' : 'نافذة مشاركة الشاشة حرة الحركة الآن');
      },
      resetLayout: () => {
        resetFloatingWinLayout('screen');
        toast('تمت إعادة تعيين موضع نافذة مشاركة الشاشة', 'ok');
      }
    });
    return () => {
      unregChat();
      unregCam();
      unregScreen();
    };
  }, [canShareScreen, canUseCamera, startCamera, startScreenShare, stopCamera, stopScreen]);

  useEffect(() => {
    refreshMediaBarBtns();
  }, [micActive, micPerm, camActive, camPerm, screenActive, chatOpen, unreadCount, refreshMediaBarBtns]);

  // Watch browser permission status silently without prompting
  useEffect(() => {
    let unwatchMic: (() => void) | undefined;
    let unwatchCam: (() => void) | undefined;
    void watchMediaPermission('microphone', setMicPerm).then((fn) => {
      unwatchMic = fn;
    });
    void watchMediaPermission('camera', setCamPerm).then((fn) => {
      unwatchCam = fn;
    });
    return () => {
      unwatchMic?.();
      unwatchCam?.();
      stopMic();
      stopCamera();
      stopScreen();
      setActiveRoomStreams({ audio: null, camera: null, screen: null });
    };
  }, [stopCamera, stopMic, stopScreen]);

  // Attach MediaStreams whenever floating video windows mount/update
  useEffect(() => {
    if (camActive && camVideoRef.current && camStreamRef.current) {
      camVideoRef.current.srcObject = camStreamRef.current;
      void camVideoRef.current.play().catch(() => {});
    }
  }, [camActive]);

  useEffect(() => {
    if (screenActive && screenVideoRef.current && screenStreamRef.current) {
      screenVideoRef.current.srcObject = screenStreamRef.current;
      void screenVideoRef.current.play().catch(() => {});
    }
  }, [screenActive]);

  // Load & sync Group / Teacher chat per room (localStorage + Supabase Broadcast if configured)
  useEffect(() => {
    setMessages(loadChatMessages(roomCode));
    setUnreadCount(0);

    const client = supabase;
    if (!isSupabaseConfigured || !client) return;
    const channel = client.channel(`room-chat:${roomCode}`, {
      config: { broadcast: { self: false } }
    });

    channel
      .on('broadcast', { event: 'chat-msg' }, ({ payload }: any) => {
        if (!payload || payload.clientId === clientIdRef.current) return;
        const incomingAtts: ChatAttachment[] = Array.isArray(payload.attachments)
          ? payload.attachments
              .filter((a: any) => a && typeof a.name === 'string' && isSafeAttachmentUrl(a.url))
              .map((a: any) => ({
                id: String(a.id || Date.now()),
                name: String(a.name),
                size: Number(a.size) || 0,
                mimeType: String(a.mimeType || 'application/octet-stream'),
                url: String(a.url)
              }))
          : [];
        const target: ChatTarget =
          payload.target === 'teacher'
            ? 'teacher'
            : payload.target === 'student'
            ? 'student'
            : 'group';
        const recipientId = payload.recipientId ? String(payload.recipientId) : null;
        const senderId = payload.senderId ? String(payload.senderId) : undefined;
        const myUid = stateRef.current.userId;
        const amTeacher = stateRef.current.effectiveIsTeacher;

        // Enforce private message delivery visibility
        if (target === 'student') {
          if (!amTeacher && myUid !== recipientId && myUid !== senderId) return;
        } else if (target === 'teacher') {
          if (!amTeacher && myUid !== senderId) return;
        }

        const incoming: ChatMessage = {
          id: String(payload.id || Date.now()),
          senderId,
          senderName: String(payload.senderName || 'مشارك'),
          senderRole:
            payload.senderRole === 'teacher' || payload.senderRole === 'student'
              ? payload.senderRole
              : 'guest',
          target,
          recipientId,
          recipientName: payload.recipientName ? String(payload.recipientName) : null,
          text: String(payload.text || ''),
          attachments: incomingAtts.length ? incomingAtts : undefined,
          createdAt: Number(payload.createdAt) || Date.now(),
          isSelf: false
        };
        if (!incoming.text && !incoming.attachments?.length) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === incoming.id)) return prev;
          const next = [...prev, incoming].slice(-150);
          saveChatMessages(roomCode, next);
          return next;
        });
        if (!stateRef.current.chatOpen) {
          setUnreadCount((c) => c + 1);
        }
      })
      .subscribe();

    chatChannelRef.current = channel;
    return () => {
      chatChannelRef.current = null;
      void client.removeChannel(channel);
    };
  }, [roomCode]);

  // Hydrate IndexedDB-backed local file attachments into temporary blob URLs
  useEffect(() => {
    let cancelled = false;
    const missingKeys: { id: string; key: string }[] = [];
    for (const m of messages) {
      for (const att of m.attachments || []) {
        if (att.idbKey && !att.url && !hydratedUrls[att.id]) {
          missingKeys.push({ id: att.id, key: att.idbKey });
        }
      }
    }
    if (!missingKeys.length) return;
    void (async () => {
      const additions: Record<string, string> = {};
      for (const item of missingKeys) {
        try {
          const blob = await idb.get<Blob>(item.key);
          if (blob instanceof Blob) {
            additions[item.id] = URL.createObjectURL(blob);
          }
        } catch {}
      }
      if (!cancelled && Object.keys(additions).length) {
        setHydratedUrls((prev) => ({ ...prev, ...additions }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [messages, hydratedUrls]);

  useEffect(() => {
    if (chatOpen && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatOpen, messages, chatFilter]);

  const prepareAttachment = async (file: File): Promise<ChatAttachment> => {
    const attId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const mimeType = file.type || 'application/octet-stream';

    // 1. Upload to Supabase Storage when authenticated & configured (shareable across peers)
    if (isSupabaseConfigured() && supabase && user) {
      try {
        const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment';
        const path = `chat-attachments/${roomCode}/${user.id}/${Date.now()}-${cleanName}`;
        const { error: upErr } = await supabase.storage.from(BOARD_ASSETS_BUCKET).upload(path, file, {
          contentType: mimeType,
          upsert: false
        });
        if (!upErr) {
          const { data } = supabase.storage.from(BOARD_ASSETS_BUCKET).getPublicUrl(path);
          if (data?.publicUrl) {
            return { id: attId, name: file.name, size: file.size, mimeType, url: data.publicUrl };
          }
        }
      } catch {}
    }

    // 2. Compact files (<= 350 KB) as Data URL so they can travel over broadcast + localStorage
    if (file.size <= 350 * 1024) {
      try {
        const dataUrl = await readFileAsDataUrl(file);
        return { id: attId, name: file.name, size: file.size, mimeType, url: dataUrl };
      } catch {}
    }

    // 3. Larger local files stored in IndexedDB + temporary Blob URL for instant open/download
    const idbKey = `chat-file:${roomCode}:${attId}`;
    await idb.set(idbKey, file).catch(() => {});
    const blobUrl = URL.createObjectURL(file);
    return { id: attId, name: file.name, size: file.size, mimeType, url: blobUrl, idbKey };
  };

  const stopVoiceStreamAndTimer = useCallback(() => {
    if (voiceTimerRef.current) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
    voiceStreamRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      try {
        if (voiceRecorderRef.current && voiceRecorderRef.current.state !== 'inactive') {
          voiceRecorderRef.current.stop();
        }
      } catch {}
      stopVoiceStreamAndTimer();
    };
  }, [stopVoiceStreamAndTimer]);

  const startVoiceRecording = async () => {
    if (isRecordingVoice) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('المتصفح الحالي لا يدعم تسجيل الرسائل الصوتية', 'err');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      const mime =
        ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
          MediaRecorder.isTypeSupported?.(m)
        ) || '';
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      voiceRecorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };
      voiceStartedAtRef.current = Date.now();
      setVoiceRecordSec(0);
      setIsRecordingVoice(true);
      rec.start(250);
      voiceTimerRef.current = setInterval(() => {
        setVoiceRecordSec(Math.max(1, Math.round((Date.now() - voiceStartedAtRef.current) / 1000)));
      }, 300);
    } catch {
      stopVoiceStreamAndTimer();
      toast('تعذر الوصول إلى الميكروفون لتسجيل رسالة صوتية', 'err');
    }
  };

  const finalizeVoiceRecording = (): Promise<File | null> =>
    new Promise((resolve) => {
      const rec = voiceRecorderRef.current;
      if (!rec || rec.state === 'inactive') {
        stopVoiceStreamAndTimer();
        setIsRecordingVoice(false);
        setVoiceRecordSec(0);
        resolve(null);
        return;
      }
      rec.onstop = () => {
        const mimeType = rec.mimeType || 'audio/webm';
        const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(voiceChunksRef.current, { type: mimeType });
        voiceChunksRef.current = [];
        stopVoiceStreamAndTimer();
        voiceRecorderRef.current = null;
        setIsRecordingVoice(false);
        setVoiceRecordSec(0);
        if (blob.size < 256) {
          resolve(null);
          return;
        }
        resolve(new File([blob], `voice-note-${Date.now()}.${ext}`, { type: mimeType }));
      };
      try {
        rec.stop();
      } catch {
        stopVoiceStreamAndTimer();
        setIsRecordingVoice(false);
        resolve(null);
      }
    });

  const cancelVoiceRecording = () => {
    const rec = voiceRecorderRef.current;
    voiceRecorderRef.current = null;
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

  const attachRecordedVoice = async () => {
    const f = await finalizeVoiceRecording();
    if (f) setPendingFiles((prev) => [...prev, f]);
  };

  const selectedStudent = students.find((s) => s.userId === selectedStudentId) || null;

  const sendChatMessage = async () => {
    const clean = chatDraft.trim();
    let filesToSend = pendingFiles;
    if (isRecordingVoice) {
      const recorded = await finalizeVoiceRecording();
      if (recorded) filesToSend = [...filesToSend, recorded];
    }
    if ((!clean && filesToSend.length === 0) || sendingChat) return;
    if (effectiveIsTeacher && chatTarget === 'student' && !selectedStudent) {
      toast('اختر طالباً محدداً لإرسال الرسالة إليه', 'err');
      return;
    }
    setSendingChat(true);
    try {
      const attachments: ChatAttachment[] = [];
      for (const file of filesToSend) {
        attachments.push(await prepareAttachment(file));
      }

      const msgId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const senderName = profile?.full_name || user?.email?.split('@')[0] || 'أنت';
      const senderRole: ChatMessage['senderRole'] = effectiveIsTeacher
        ? 'teacher'
        : profile?.role === 'student'
        ? 'student'
        : 'guest';

      const newMsg: ChatMessage = {
        id: msgId,
        senderId: user?.id,
        senderName,
        senderRole,
        target: chatTarget,
        recipientId: chatTarget === 'student' && selectedStudent ? selectedStudent.userId : null,
        recipientName: chatTarget === 'student' && selectedStudent ? selectedStudent.name : null,
        text: clean,
        attachments: attachments.length ? attachments : undefined,
        createdAt: Date.now(),
        isSelf: true
      };

      setMessages((prev) => {
        const next = [...prev, newMsg].slice(-150);
        saveChatMessages(roomCode, next);
        return next;
      });
      setChatDraft('');
      setPendingFiles([]);

      if (chatChannelRef.current) {
        const shareableAtts = attachments.filter((a) => a.url && !a.url.startsWith('blob:'));
        void chatChannelRef.current.send({
          type: 'broadcast',
          event: 'chat-msg',
          payload: {
            ...newMsg,
            attachments: shareableAtts.length ? shareableAtts : undefined,
            clientId: clientIdRef.current
          }
        });
      }
    } catch {
      toast('تعذر إرفاق بعض الملفات', 'err');
    } finally {
      setSendingChat(false);
    }
  };

  const clearChat = () => {
    setMessages([]);
    saveChatMessages(roomCode, []);
    toast('تم مسح سجل الشات المحلي');
  };

  const visibleMessages = messages.filter((m) => {
    // Also filter stored local messages cleanly for privacy
    if (m.target === 'student' && !effectiveIsTeacher && user?.id) {
      if (m.recipientId && m.recipientId !== user.id && m.senderId !== user.id) return false;
    }
    if (chatFilter === 'all') return true;
    if (chatFilter === 'group') return m.target === 'group';
    return m.target === 'teacher' || m.target === 'student';
  });

  const defaultCamX = Math.max(16, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 340);
  const defaultCamY = Math.max(64, (typeof window !== 'undefined' ? window.innerHeight : 760) - 290);
  const defaultScreenX = 76;
  const defaultScreenY = 72;
  const defaultChatX = Math.max(16, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 390);
  const defaultChatY = 72;

  return (
    <>
      {/* Floating Draggable & Resizable Camera Window */}
      <FloatingWindow
        id="camera"
        title="الكاميرا"
        icon={<Video className="h-3.5 w-3.5 text-[#34D399]" />}
        open={camActive}
        onClose={() => {
          stopCamera();
          toast('تم إيقاف الكاميرا');
        }}
        defaultLayout={{ x: defaultCamX, y: defaultCamY, w: 310, h: 245 }}
        minW={220}
        minH={175}
        bodyClassName="!p-0 !flex !flex-col !overflow-hidden bg-[#050A18]"
        headerExtra={
          camInfo ? (
            <span className="font-mono text-[12px] text-[#A8B6D8] nb-tabular px-1">{camInfo}</span>
          ) : null
        }
      >
        <div className="relative flex-1 min-h-0 bg-[#050A18]">
          <video
            ref={camVideoRef}
            autoPlay
            playsInline
            muted
            className="h-full w-full object-cover"
          />
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-[#0A1226] px-2.5 py-1.5 text-[12px]">
          <button
            type="button"
            onClick={() => (micActive ? stopMic() : void startMic())}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
              micActive
                ? 'bg-[#34D399]/15 text-[#34D399]'
                : 'bg-[#101B36] text-[#C9D6F5] hover:bg-[#16244A]'
            }`}
          >
            {micActive ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
            <span>{micActive ? `الصوت (${micLevel}%)` : 'تشغيل الصوت'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              toast('تم إيقاف الكاميرا');
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[#FB7185]/15 px-2.5 py-1 font-semibold text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
          >
            <VideoOff className="h-3.5 w-3.5" />
            <span>إيقاف</span>
          </button>
        </div>
      </FloatingWindow>

      {/* Floating Draggable & Resizable Screen Share Window */}
      <FloatingWindow
        id="screen"
        title="مشاركة الشاشة"
        icon={<MonitorUp className="h-3.5 w-3.5 text-[#2E7CF6]" />}
        open={screenActive}
        onClose={() => {
          stopScreen();
          toast('تم إيقاف مشاركة الشاشة');
        }}
        defaultLayout={{ x: defaultScreenX, y: defaultScreenY, w: 500, h: 350 }}
        minW={280}
        minH={220}
        bodyClassName="!p-0 !flex !flex-col !overflow-hidden bg-[#050A18]"
        headerExtra={
          screenInfo ? (
            <span className="font-mono text-[12px] text-[#A8B6D8] nb-tabular px-1">{screenInfo}</span>
          ) : null
        }
      >
        <div className="relative flex-1 min-h-0 bg-[#050A18]">
          <video
            ref={screenVideoRef}
            autoPlay
            playsInline
            muted
            className="h-full w-full object-contain"
          />
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-[#0A1226] px-2.5 py-1.5 text-[12px]">
          <span className="truncate text-[#A8B6D8]" title={screenSourceLabel}>
            المصدر: <b className="text-[#F4F7FF]">{screenSourceLabel}</b>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void startScreenShare()}
              className="inline-flex items-center gap-1 rounded-lg bg-[#101B36] px-2.5 py-1 font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
            >
              <RefreshCw className="h-3 w-3 text-[#2E7CF6]" />
              <span>تبديل</span>
            </button>
            <button
              type="button"
              onClick={() => {
                stopScreen();
                toast('تم إيقاف مشاركة الشاشة');
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#FB7185]/15 px-2.5 py-1 font-semibold text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
            >
              <MonitorOff className="h-3 w-3" />
              <span>إيقاف</span>
            </button>
          </div>
        </div>
      </FloatingWindow>

      {/* Floating Draggable & Resizable Group & Teacher Text Chat Window */}
      <FloatingWindow
        id="chat"
        title="شات المجموعة والمعلم"
        icon={<MessageSquare className="h-3.5 w-3.5 text-[#2E7CF6]" />}
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        defaultLayout={{ x: defaultChatX, y: defaultChatY, w: 350, h: 460 }}
        minW={270}
        minH={290}
        stopKeyboardPropagation
        bodyClassName="!p-0 !flex !flex-col !overflow-hidden"
        headerExtra={
          <span className="font-mono text-[12px] text-[#A8B6D8] nb-tabular px-1">
            {messages.length}
          </span>
        }
      >
        {/* Filter & Audience Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#0A1226]/80 px-2.5 py-2 shrink-0">
          <div className="flex items-center gap-1 rounded-lg bg-[#050A18] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setChatFilter('all')}
              className={`rounded-md px-2 py-1 font-semibold transition-colors cursor-pointer ${
                chatFilter === 'all' ? 'bg-[#101B36] text-[#F4F7FF]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              الكل
            </button>
            <button
              type="button"
              onClick={() => setChatFilter('group')}
              className={`rounded-md px-2 py-1 font-semibold transition-colors cursor-pointer ${
                chatFilter === 'group' ? 'bg-[#2E7CF6]/20 text-[#2E7CF6]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              المجموعة
            </button>
            <button
              type="button"
              onClick={() => setChatFilter('private')}
              className={`rounded-md px-2 py-1 font-semibold transition-colors cursor-pointer ${
                chatFilter === 'private' ? 'bg-[#34D399]/20 text-[#34D399]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              {effectiveIsTeacher ? 'خاص / طالب' : 'المعلم'}
            </button>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={clearChat}
              title="مسح الشات"
              className="grid h-7 w-7 place-items-center rounded-lg text-[#A8B6D8] hover:bg-white/10 hover:text-[#FB7185] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Messages Feed */}
        <div
          ref={chatScrollRef}
          className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5 select-text"
        >
          {visibleMessages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-[#7286B3] px-4">
              <Users className="h-6 w-6 opacity-70" />
              <p className="leading-5">
                لا توجد رسائل بعد في {chatFilter === 'private' ? (effectiveIsTeacher ? 'الرسائل الخاصة' : 'محادثة المعلم') : 'شات المجموعة'}. اكتب رسالتك بالأسفل للتواصل الفوري.
              </p>
            </div>
          ) : (
            visibleMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col gap-1 rounded-xl border p-2.5 text-xs ${
                  msg.isSelf
                    ? 'border-[#2E7CF6]/30 bg-[#2E7CF6]/10'
                    : 'border-white/10 bg-[#050A18]/80'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-bold text-[#F4F7FF] truncate">{msg.senderName}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                        msg.senderRole === 'teacher'
                          ? 'bg-[#FBBF24]/15 text-[#FBBF24]'
                          : 'bg-white/10 text-[#A8B6D8]'
                      }`}
                    >
                      {msg.senderRole === 'teacher' ? 'معلم' : msg.senderRole === 'student' ? 'طالب' : 'مشارك'}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                        msg.target === 'student'
                          ? 'bg-[#FBBF24]/15 text-[#FBBF24]'
                          : msg.target === 'teacher'
                          ? 'bg-[#34D399]/15 text-[#34D399]'
                          : 'bg-[#2E7CF6]/15 text-[#2E7CF6]'
                      }`}
                    >
                      {msg.target === 'student'
                        ? msg.isSelf || effectiveIsTeacher
                          ? `إلى: ${msg.recipientName || 'طالب'}`
                          : 'خاص لك من المعلم'
                        : msg.target === 'teacher'
                        ? 'للمعلم'
                        : 'للمجموعة'}
                    </span>
                  </div>
                  <span className="font-mono text-[12px] text-[#7286B3] nb-tabular shrink-0">
                    {formatChatTime(msg.createdAt)}
                  </span>
                </div>
                {msg.text && (
                  <p className="whitespace-pre-wrap break-words leading-5 text-[#F4F7FF]">{msg.text}</p>
                )}
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="mt-1 space-y-1.5">
                    {msg.attachments.map((att) => {
                      const resolvedUrl = att.url || hydratedUrls[att.id];
                      const safeUrl = isSafeAttachmentUrl(resolvedUrl) ? resolvedUrl : undefined;
                      const AttIcon = getAttachmentIcon(att.mimeType, att.name);
                      const isImg = att.mimeType.startsWith('image/') && safeUrl;
                      const isVid = att.mimeType.startsWith('video/') && safeUrl;
                      const isAud = att.mimeType.startsWith('audio/') && safeUrl;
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
                          )}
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
                            {safeUrl && (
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
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Composer */}
        <div className="border-t border-white/10 bg-[#0A1226] p-2.5 space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-2 text-[12px] text-[#A8B6D8]">
            <span>إرسال إلى:</span>
            <div className="flex items-center gap-1 rounded-lg bg-[#050A18] p-0.5">
              <button
                type="button"
                onClick={() => setChatTarget('group')}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                  chatTarget === 'group' ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                }`}
              >
                المجموعة
              </button>
              {effectiveIsTeacher ? (
                <button
                  type="button"
                  onClick={() => setChatTarget('student')}
                  className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                    chatTarget === 'student' ? 'bg-[#FBBF24] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  طالب محدد
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setChatTarget('teacher')}
                  className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                    chatTarget === 'teacher' ? 'bg-[#34D399] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  المعلم
                </button>
              )}
            </div>
          </div>

          {effectiveIsTeacher && chatTarget === 'student' && (
            <div className="flex items-center gap-2">
              {students.length > 0 ? (
                <select
                  value={selectedStudentId}
                  onChange={(e) => setSelectedStudentId(e.target.value)}
                  className="h-8 w-full rounded-lg border border-[#FBBF24]/35 bg-[#050A18] px-2.5 text-xs text-[#F4F7FF] focus:border-[#FBBF24] focus:outline-none"
                >
                  {students.map((s) => (
                    <option key={s.userId} value={s.userId}>
                      {s.name}
                      {s.email ? ` (${s.email})` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="w-full rounded-lg border border-white/10 bg-[#050A18] px-2.5 py-1.5 text-[12px] text-[#A8B6D8]">
                  لا يوجد طلاب منضمون في الغرفة حالياً لاختيار طالب
                </div>
              )}
            </div>
          )}

          {pendingFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
              {pendingFiles.map((f, idx) => (
                <div
                  key={`${f.name}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2E7CF6]/35 bg-[#2E7CF6]/10 px-2 py-1 text-[10.5px] text-[#F4F7FF] max-w-full"
                >
                  <Paperclip className="h-3 w-3 shrink-0 text-[#2E7CF6]" />
                  <span className="truncate max-w-[140px]" title={f.name}>
                    {f.name}
                  </span>
                  <span className="font-mono text-[9.5px] text-[#A8B6D8] nb-tabular shrink-0">
                    {formatFileSize(f.size)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                    title="إزالة المرفق"
                    className="text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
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
                setPendingFiles((prev) => [...prev, ...chosen]);
              }
              e.target.value = '';
            }}
          />

          {isRecordingVoice && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/12 px-2.5 py-1.5 text-[12px]">
              <div className="flex items-center gap-2 font-semibold text-[#FB7185]">
                <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#FB7185]" />
                <span>جارٍ تسجيل رسالة صوتية…</span>
                <span className="font-mono nb-tabular">
                  {String(Math.floor(voiceRecordSec / 60)).padStart(2, '0')}:
                  {String(voiceRecordSec % 60).padStart(2, '0')}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void attachRecordedVoice()}
                  className="inline-flex h-6 items-center gap-1 rounded bg-[#101B36] px-2 text-[12px] font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>إيقاف</span>
                </button>
                <button
                  type="button"
                  onClick={cancelVoiceRecording}
                  title="إلغاء"
                  className="grid h-6 w-6 place-items-center rounded bg-black/30 text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <div className="flex items-end gap-1.5">
            <button
              type="button"
              onClick={() => chatFileInputRef.current?.click()}
              title="إرفاق أي نوع من الملفات"
              className="grid h-10 w-9 shrink-0 place-items-center rounded-xl border border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-[#2E7CF6]/50 hover:text-[#2E7CF6] cursor-pointer"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={sendingChat}
              onClick={() =>
                isRecordingVoice ? void attachRecordedVoice() : void startVoiceRecording()
              }
              title={isRecordingVoice ? 'إيقاف التسجيل' : 'تسجيل رسالة صوتية (Voice Note)'}
              className={`grid h-10 w-9 shrink-0 place-items-center rounded-xl border transition disabled:opacity-40 cursor-pointer ${
                isRecordingVoice
                  ? 'border-[#FB7185]/60 bg-[#FB7185]/20 text-[#FB7185]'
                  : 'border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-[#34D399]/50 hover:text-[#34D399]'
              }`}
            >
              {isRecordingVoice ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-4 w-4" />}
            </button>
            <textarea
              rows={2}
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendChatMessage();
                }
              }}
              placeholder={
                chatTarget === 'student'
                  ? selectedStudent
                    ? `اكتب رسالة خاصة إلى ${selectedStudent.name}...`
                    : 'اختر طالباً لإرسال رسالة خاصة...'
                  : chatTarget === 'teacher'
                  ? 'اكتب رسالة موجّهة للمعلم...'
                  : 'اكتب رسالة للمجموعة...'
              }
              className="w-0 min-w-0 flex-1 resize-none rounded-xl border border-white/10 bg-[#050A18] px-3 py-2 text-xs text-[#F4F7FF] placeholder-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void sendChatMessage()}
              disabled={
                sendingChat ||
                (!chatDraft.trim() && pendingFiles.length === 0 && !isRecordingVoice) ||
                (effectiveIsTeacher && chatTarget === 'student' && !selectedStudent)
              }
              title="إرسال"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#2E7CF6] text-[#050A18] hover:brightness-110 disabled:opacity-40 cursor-pointer"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </div>
      </FloatingWindow>

      {/* Permission / Display-Capture Policy Fallback Modal */}
      {permModal && (
        <div
          dir="rtl"
          className="fixed inset-0 z-[520] grid place-items-center bg-black/65 p-4 backdrop-blur-sm"
          onClick={() => setPermModal(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-white/12 bg-[#0A1226] p-5 text-[#F4F7FF] shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[#FB7185]/35 bg-[#FB7185]/12 text-[#FB7185]">
                  <AlertCircle className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    {permModal.kind === 'screen'
                      ? 'تعذر مشاركة الشاشة'
                      : permModal.kind === 'camera'
                      ? 'تعذر تشغيل الكاميرا'
                      : 'تعذر تشغيل الميكروفون'}
                  </h3>
                  <p className="text-[12px] text-[#A8B6D8]">إدارة الصلاحيات والأذونات</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPermModal(null)}
                className="grid h-8 w-8 place-items-center rounded-lg text-[#A8B6D8] hover:bg-white/10 hover:text-[#F4F7FF] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs leading-6 text-[#cfd6ea]">{permModal.message}</p>

            {permModal.policyBlocked && permModal.kind === 'screen' && (
              <div className="space-y-2 rounded-xl border border-[#2E7CF6]/25 bg-[#050A18] p-3 text-xs text-[#b5bdd0]">
                <p className="leading-5">
                  المعاينة الحالية تعمل داخل إطار مضمّن يقيّد التقاط سطح المكتب الكامل. يمكنك فتح الغرفة في تبويب مستقل أو بث مساحة السبورة مباشرة:
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-[#101B36] px-3 text-[12px] font-semibold text-[#F4F7FF] hover:bg-[#16244A]"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-[#2E7CF6]" />
                    <span>فتح في تبويب مستقل</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(window.location.href).then(() => {
                        toast('تم نسخ رابط الغرفة', 'ok');
                      });
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-[#101B36] px-3 text-[12px] font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>نسخ الرابط</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPermModal(null)}
                className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#C9D6F5] hover:bg-[#16244A] cursor-pointer"
              >
                إغلاق
              </button>
              {permModal.policyBlocked && permModal.kind === 'screen' && (
                <button
                  type="button"
                  onClick={startBoardCanvasShare}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#34D399]/40 bg-[#34D399]/15 px-4 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/25 cursor-pointer"
                >
                  <MonitorUp className="h-3.5 w-3.5" />
                  <span>بث السبورة كبديل</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (permModal.kind === 'microphone') void startMic();
                  else if (permModal.kind === 'camera') void startCamera();
                  else void startScreenShare();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-4 text-xs font-bold text-[#050A18] hover:brightness-110 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>إعادة المحاولة</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
