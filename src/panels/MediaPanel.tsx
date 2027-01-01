import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  LayoutGrid,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorOff,
  MonitorUp,
  Pin,
  PinOff,
  Radio,
  Settings2,
  Signal,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX
} from 'lucide-react';
import { FloatingWindow } from '../components/FloatingWindow';
import { useAudioOutput } from '../core/audio-output';
import { $, toast } from '../core/dom';
import { ic } from '../core/icons';
import {
  isFloatingWinPinned,
  registerExtraPanel,
  resetFloatingWinLayout,
  toggleFloatingWinPin
} from '../core/panel-registry';
import {
  captureCanvasFallbackStream,
  isDisplayCapturePolicyBlocked,
  MediaRequestError,
  type MediaPermissionKind
} from '../core/media-permissions';
import { hooks, registerHooks } from '../core/state';
import { getMediaPrefs, saveMediaPrefs } from '../core/storage';
import type {
  MediaAdapter,
  MediaConnectionQuality,
  MediaParticipantState
} from '../media/MediaAdapter';

export interface MediaPanelProps {
  adapter: MediaAdapter | null;
  participants: MediaParticipantState[];
  isTeacher: boolean;
  canUseAudio: boolean;
  canUseCamera: boolean;
  canShareScreen: boolean;
  overallQuality: MediaConnectionQuality;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  embedded?: boolean;
}

const TrackVideo: React.FC<{
  track: MediaStreamTrack | null;
  muted?: boolean;
  className?: string;
}> = ({ track, muted = false, className = '' }) => {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!track) {
      el.srcObject = null;
      return;
    }
    const stream = new MediaStream([track]);
    el.srcObject = stream;
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [track]);

  return <video ref={ref} autoPlay playsInline muted={muted} className={className} />;
};

const RemoteAudioPlayer: React.FC<{
  track: MediaStreamTrack;
  enabled: boolean;
  mutedLocally: boolean;
  masterVolume: number;
  outputDeviceId?: string;
  unlockNonce: number;
  onAutoplayBlocked: () => void;
}> = ({ track, enabled, mutedLocally, masterVolume, outputDeviceId, unlockNonce, onAutoplayBlocked }) => {
  const ref = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stream = new MediaStream([track]);
    el.srcObject = stream;
    const effVol = mutedLocally || !enabled ? 0 : Math.max(0, Math.min(1, masterVolume));
    el.volume = effVol;
    el.muted = effVol <= 0;
    if (outputDeviceId && typeof (el as any).setSinkId === 'function') {
      void (el as any).setSinkId(outputDeviceId).catch(() => {});
    }
    if (effVol > 0) {
      void el.play().catch((err) => {
        if (err && (err.name === 'NotAllowedError' || String(err).includes('NotAllowed'))) {
          onAutoplayBlocked();
        }
      });
    }
    return () => {
      el.srcObject = null;
    };
  }, [track, outputDeviceId]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const effVol = mutedLocally || !enabled ? 0 : Math.max(0, Math.min(1, masterVolume));
    el.volume = effVol;
    el.muted = effVol <= 0;
    if (effVol > 0) {
      void el.play().catch((err) => {
        if (err && (err.name === 'NotAllowedError' || String(err).includes('NotAllowed'))) {
          onAutoplayBlocked();
        }
      });
    }
  }, [enabled, masterVolume, mutedLocally, unlockNonce, onAutoplayBlocked]);

  return <audio ref={ref} autoPlay playsInline className="hidden" />;
};

function qualityMeta(q: MediaConnectionQuality): { label: string; color: string } {
  if (q === 'good') return { label: 'ممتاز', color: 'text-[#34D399]' };
  if (q === 'fair') return { label: 'متوسط', color: 'text-[#FBBF24]' };
  if (q === 'poor') return { label: 'ضعيف', color: 'text-[#FB7185]' };
  return { label: 'متصل', color: 'text-[#A8B6D8]' };
}

export const MediaPanel: React.FC<MediaPanelProps> = ({
  adapter,
  participants,
  isTeacher,
  canUseAudio,
  canUseCamera,
  canShareScreen,
  overallQuality,
  open,
  onOpenChange,
  embedded = false
}) => {
  const [withSystemAudio, setWithSystemAudio] = useState(true);
  const [showDevices, setShowDevices] = useState(false);
  const [devices, setDevices] = useState<{
    mics: MediaDeviceInfo[];
    cams: MediaDeviceInfo[];
    speakers: MediaDeviceInfo[];
  }>({ mics: [], cams: [], speakers: [] });
  const [selectedMicId, setSelectedMicId] = useState<string>(() => getMediaPrefs().audioInputId || '');
  const [selectedCamId, setSelectedCamId] = useState<string>(() => getMediaPrefs().videoInputId || '');
  const [selectedSpeakerId, setSelectedSpeakerId] = useState<string>('');
  const [screenExpanded, setScreenExpanded] = useState(false);
  const [screenDocked, setScreenDocked] = useState(false);
  const [focusedScreenId, setFocusedScreenId] = useState<string>('all');
  const [locallyMutedIds, setLocallyMutedIds] = useState<Record<string, boolean>>({});
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [unlockNonce, setUnlockNonce] = useState(0);
  const [busyAction, setBusyAction] = useState<'mic' | 'cam' | 'screen' | null>(null);
  const [permModal, setPermModal] = useState<{
    kind: MediaPermissionKind;
    message: string;
    policyBlocked?: boolean;
  } | null>(null);

  const screenBoxRef = useRef<HTMLDivElement | null>(null);
  const {
    participantsVolume,
    participantsMuted,
    participantsVolume01,
    setAudioOutputState
  } = useAudioOutput();

  const localMe = useMemo(
    () => participants.find((p) => p.isLocal) || null,
    [participants]
  );

  const micActive = Boolean(localMe?.audioEnabled);
  const camActive = Boolean(localMe?.videoEnabled);
  const screenActive = Boolean(localMe?.screenEnabled);

  // ALL active screen sharers (teacher and students) visible to everyone
  const screenSharers = useMemo(
    () => participants.filter((p) => p.screenEnabled && p.screenVideoTrack),
    [participants]
  );

  // Active audio feeds (microphones, screen audio & AI-agent virtual mic)
  // for display inside MediaPanel
  const activeAudioParticipants = useMemo(
    () =>
      participants.filter(
        (p) =>
          p.audioEnabled ||
          (p.screenEnabled && Boolean(p.screenAudioTrack)) ||
          Boolean(p.agentAudioTrack)
      ),
    [participants]
  );

  // Keep focusedScreenId valid when sharers change
  useEffect(() => {
    if (screenSharers.length === 0) {
      setFocusedScreenId('all');
      return;
    }
    if (
      focusedScreenId !== 'all' &&
      !screenSharers.some((s) => s.userId === focusedScreenId)
    ) {
      setFocusedScreenId('all');
    }
  }, [focusedScreenId, screenSharers]);

  const handleUnlockAudio = useCallback(() => {
    setAudioBlocked(false);
    setUnlockNonce((n) => n + 1);
  }, []);

  const handleAutoplayBlocked = useCallback(() => {
    setAudioBlocked(true);
  }, []);

  // Automatically unlock audio on next user pointer/key gesture if browser blocked autoplay
  useEffect(() => {
    if (!audioBlocked) return;
    const onGesture = () => {
      handleUnlockAudio();
    };
    window.addEventListener('pointerdown', onGesture, { once: true, capture: true });
    window.addEventListener('keydown', onGesture, { once: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture, { capture: true });
      window.removeEventListener('keydown', onGesture, { capture: true });
    };
  }, [audioBlocked, handleUnlockAudio]);

  // Listen for unified MediaAdapter errors & forced mute events
  useEffect(() => {
    if (!adapter) return;
    const unsubErr = adapter.onMediaError((err, kind) => {
      if (err instanceof MediaRequestError && err.code === 'CANCELLED') {
        toast(err.message);
        return;
      }
      const policyBlocked = kind === 'screen' && isDisplayCapturePolicyBlocked(err);
      const message =
        err instanceof Error
          ? err.message
          : kind === 'microphone'
          ? 'تعذر تشغيل الميكروفون'
          : kind === 'camera'
          ? 'تعذر تشغيل الكاميرا'
          : 'تعذر مشاركة الشاشة';
      setPermModal({ kind, message, policyBlocked });
    });

    const unsubForce = adapter.onForceMuted((payload) => {
      if (payload.reason) toast(payload.reason, 'err');
    });

    return () => {
      unsubErr();
      unsubForce();
    };
  }, [adapter]);

  const loadDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices({
        mics: list.filter((d) => d.kind === 'audioinput'),
        cams: list.filter((d) => d.kind === 'videoinput'),
        speakers: list.filter((d) => d.kind === 'audiooutput')
      });
    } catch {}
  }, []);

  useEffect(() => {
    if (!showDevices) return;
    void loadDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', loadDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', loadDevices);
    };
  }, [showDevices, loadDevices]);

  const handleToggleMic = useCallback(async () => {
    if (!adapter || busyAction) return;
    if (!micActive && !canUseAudio && !isTeacher) {
      toast('لم يمنحك المعلم إذن تشغيل الميكروفون بعد', 'err');
      return;
    }
    setBusyAction('mic');
    try {
      const next = await adapter.toggleMic(!micActive, selectedMicId || undefined);
      if (next) toast('تم تفعيل الميكروفون وبث الصوت للمشتركين', 'ok');
      else if (micActive) toast('تم كتم الميكروفون');
    } finally {
      setBusyAction(null);
    }
  }, [adapter, busyAction, canUseAudio, isTeacher, micActive, selectedMicId]);

  const handleToggleCam = useCallback(async () => {
    if (!adapter || busyAction) return;
    if (!camActive && !canUseCamera && !isTeacher) {
      toast('لم يمنحك المعلم إذن تشغيل الكاميرا بعد', 'err');
      return;
    }
    setBusyAction('cam');
    try {
      const next = await adapter.toggleCam(!camActive, selectedCamId || undefined);
      if (next) {
        onOpenChange(true);
        toast('تم تشغيل الكاميرا للجميع', 'ok');
      } else if (camActive) {
        toast('تم إيقاف الكاميرا');
      }
    } finally {
      setBusyAction(null);
    }
  }, [adapter, busyAction, camActive, canUseCamera, isTeacher, onOpenChange, selectedCamId]);

  const handleToggleScreen = useCallback(async () => {
    if (!adapter || busyAction) return;
    if (!screenActive && !canShareScreen && !isTeacher) {
      toast('لم يمنحك المعلم إذن مشاركة الشاشة بعد', 'err');
      return;
    }
    setBusyAction('screen');
    try {
      const next = await adapter.toggleScreenShare(!screenActive, {
        withAudio: withSystemAudio
      });
      if (next) toast('بدأت مشاركة الشاشة لجميع المشاركين', 'ok');
      else if (screenActive) toast('تم إيقاف مشاركة الشاشة');
    } finally {
      setBusyAction(null);
    }
  }, [adapter, busyAction, canShareScreen, isTeacher, screenActive, withSystemAudio]);

  const handleStartBoardFallbackScreen = async () => {
    if (!adapter) return;
    const stream = captureCanvasFallbackStream(24);
    if (!stream) {
      toast('تعذر التقاط مساحة السبورة حالياً', 'err');
      return;
    }
    const ok = await adapter.toggleScreenShare(true, { fallbackStream: stream });
    if (ok) {
      setPermModal(null);
      toast('تم تشغيل بث السبورة كمشاركة شاشة للجميع', 'ok');
    }
  };

  const handleDeviceChange = async (
    kind: 'mic' | 'cam' | 'speaker',
    deviceId: string
  ) => {
    if (kind === 'mic') {
      setSelectedMicId(deviceId);
      saveMediaPrefs({ audioInputId: deviceId, videoInputId: selectedCamId });
      await adapter?.setDevices({ audioInputId: deviceId });
    } else if (kind === 'cam') {
      setSelectedCamId(deviceId);
      saveMediaPrefs({ audioInputId: selectedMicId, videoInputId: deviceId });
      await adapter?.setDevices({ videoInputId: deviceId });
    } else {
      setSelectedSpeakerId(deviceId);
      await adapter?.setDevices({ audioOutputId: deviceId });
    }
  };

  const refreshMediaBarBtns = useCallback(() => {
    const micBtn = $<HTMLButtonElement>('#nb-btn-mic');
    if (micBtn) {
      micBtn.style.display = isTeacher || canUseAudio ? '' : 'none';
      micBtn.innerHTML = ic(micActive ? 'mic' : 'micOff', 17);
      micBtn.classList.toggle('on-ok', micActive);
      micBtn.setAttribute(
        'data-tip',
        micActive ? 'إيقاف الميكروفون (الصوت نشط)' : 'تشغيل الميكروفون'
      );
    }

    const camBtn = $<HTMLButtonElement>('#nb-btn-cam');
    if (camBtn) {
      camBtn.style.display = isTeacher || canUseCamera ? '' : 'none';
      camBtn.innerHTML = ic(camActive ? 'video' : 'videoOff', 17);
      camBtn.classList.toggle('on-ok', camActive);
      camBtn.setAttribute('data-tip', camActive ? 'إيقاف الكاميرا' : 'تشغيل الكاميرا');
    }

    const scrBtn = $<HTMLButtonElement>('#nb-btn-screen');
    if (scrBtn) {
      scrBtn.style.display = isTeacher || canShareScreen ? '' : 'none';
      scrBtn.innerHTML = ic(screenActive ? 'screenShareOff' : 'screenShare', 17);
      scrBtn.classList.toggle('on', screenActive);
      scrBtn.setAttribute('data-tip', screenActive ? 'إيقاف مشاركة الشاشة' : 'مشاركة الشاشة');
    }

    const volBtn = $<HTMLButtonElement>('#nb-btn-volume');
    if (volBtn) {
      volBtn.style.display = '';
    }
    hooks.applyLayout?.('toolbar');
  }, [camActive, canShareScreen, canUseAudio, canUseCamera, isTeacher, micActive, screenActive]);

  useEffect(() => {
    registerHooks({
      toggleMic: () => void handleToggleMic(),
      toggleCam: () => void handleToggleCam(),
      toggleScreenShare: () => void handleToggleScreen(),
      refreshMediaBarBtns
    });
    refreshMediaBarBtns();
  }, [handleToggleCam, handleToggleMic, handleToggleScreen, refreshMediaBarBtns]);

  const screenDockedRef = useRef(screenDocked);
  screenDockedRef.current = screenDocked;
  const screenSharersCountRef = useRef(screenSharers.length);
  screenSharersCountRef.current = screenSharers.length;

  useEffect(() => {
    return registerExtraPanel({
      id: 'screen-viewer',
      title: 'الشاشات المشاركة',
      icon: 'screenShare',
      desc: 'نافذة عرض الشاشات المشاركة العائمة',
      order: 45,
      hasPin: true,
      isOpen: () => !screenDockedRef.current && screenSharersCountRef.current > 0,
      setOpen: (nextOpen) => {
        if (screenSharersCountRef.current === 0) {
          if (nextOpen) toast('لا توجد شاشات مشاركة حالياً');
          return;
        }
        setScreenDocked(!nextOpen);
      },
      isPinned: () => isFloatingWinPinned('screen-viewer'),
      togglePin: () => {
        const pinned = toggleFloatingWinPin('screen-viewer');
        toast(pinned ? 'تم قفل نافذة الشاشات المشاركة في مكانها' : 'نافذة الشاشات المشاركة حرة الحركة الآن');
      },
      resetLayout: () => {
        resetFloatingWinLayout('screen-viewer');
        toast('تمت إعادة تعيين موضع نافذة الشاشات المشاركة', 'ok');
      }
    });
  }, []);

  useEffect(() => {
    refreshMediaBarBtns();
  }, [refreshMediaBarBtns]);

  const handleFullscreenScreen = async () => {
    const box = screenBoxRef.current;
    if (!box) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await box.requestFullscreen();
      }
    } catch {
      toast('تعذر تفعيل وضع ملء الشاشة هنا', 'err');
    }
  };

  const handleStopSharerScreen = async (sharer: MediaParticipantState) => {
    if (!adapter) return;
    if (sharer.isLocal) {
      await adapter.toggleScreenShare(false);
    } else if (isTeacher) {
      await adapter.stopStudentScreenShare(sharer.userId);
      toast(`تم إيقاف مشاركة شاشة ${sharer.name}`, 'ok');
    }
  };

  const toggleLocalAudioMute = (userId: string) => {
    setLocallyMutedIds((prev) => ({
      ...prev,
      [userId]: !prev[userId]
    }));
  };

  const qMeta = qualityMeta(overallQuality);
  const providerLabel = adapter?.provider === 'daily' ? 'Daily.co SFU' : 'P2P مباشر';
  const defaultMediaX = Math.max(16, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 385);
  const defaultMediaY = Math.max(74, (typeof window !== 'undefined' ? window.innerHeight : 760) - 470);

  const visibleSharers = useMemo(() => {
    if (focusedScreenId === 'all') return screenSharers;
    const match = screenSharers.find((s) => s.userId === focusedScreenId);
    return match ? [match] : screenSharers;
  }, [focusedScreenId, screenSharers]);

  const renderScreenStage = () => {
    if (screenSharers.length === 0) return null;
    const isGrid = visibleSharers.length > 1;
    return (
      <div
        ref={screenBoxRef}
        className="relative flex flex-col overflow-hidden bg-[#050A18] h-full w-full"
      >
        {/* Multi-sharer selector strip when >1 screen share is active */}
        {screenSharers.length > 1 && (
          <div className="flex items-center gap-1 overflow-x-auto border-b border-white/10 bg-[#0A1226] px-2 py-1 text-[10.5px] shrink-0">
            <button
              type="button"
              onClick={() => setFocusedScreenId('all')}
              className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 font-semibold cursor-pointer ${
                focusedScreenId === 'all'
                  ? 'bg-[#2E7CF6] text-[#050A18]'
                  : 'bg-[#101B36] text-[#C9D6F5] hover:bg-[#16244A]'
              }`}
            >
              <LayoutGrid className="h-3 w-3" />
              <span>كل الشاشات ({screenSharers.length})</span>
            </button>
            {screenSharers.map((s) => (
              <button
                key={s.userId}
                type="button"
                onClick={() => setFocusedScreenId(s.userId)}
                className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 font-semibold cursor-pointer ${
                  focusedScreenId === s.userId
                    ? 'bg-[#34D399] text-[#050A18]'
                    : 'bg-[#101B36] text-[#C9D6F5] hover:bg-[#16244A]'
                }`}
              >
                <MonitorUp className="h-3 w-3" />
                <span className="truncate max-w-[110px]">
                  {s.name}
                  {s.isLocal ? ' (أنت)' : ''}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Screens Stage (supports 1 focused or multiple simultaneous screens in grid) */}
        <div
          className={`flex-1 min-h-0 bg-black p-1 gap-1 ${
            isGrid ? 'grid grid-cols-2 auto-rows-fr overflow-y-auto' : 'flex'
          }`}
        >
          {visibleSharers.map((sharer) => (
            <div
              key={sharer.userId}
              className="relative flex-1 min-h-0 overflow-hidden rounded-lg border border-white/10 bg-[#050608]"
            >
              <TrackVideo
                track={sharer.screenVideoTrack}
                muted
                className="h-full w-full object-contain"
              />
              <div className="absolute inset-x-1.5 top-1.5 flex items-center justify-between gap-1 pointer-events-none">
                <div className="flex items-center gap-1.5 rounded-lg bg-black/75 px-2 py-0.5 text-[10.5px] font-semibold text-[#F4F7FF] backdrop-blur">
                  <MonitorUp className="h-3 w-3 text-[#2E7CF6]" />
                  <span className="truncate max-w-[140px]">
                    شاشة {sharer.name}
                    {sharer.isLocal ? ' (أنت)' : ''}
                  </span>
                </div>
                <div className="pointer-events-auto flex items-center gap-1">
                  {screenSharers.length > 1 && focusedScreenId === 'all' && (
                    <button
                      type="button"
                      onClick={() => setFocusedScreenId(sharer.userId)}
                      title="تكبير هذه الشاشة"
                      className="grid h-6 w-6 place-items-center rounded bg-black/70 text-[#F4F7FF] hover:bg-[#2E7CF6] hover:text-[#050A18] cursor-pointer"
                    >
                      <Maximize2 className="h-3 w-3" />
                    </button>
                  )}
                  {(sharer.isLocal || isTeacher) && (
                    <button
                      type="button"
                      onClick={() => void handleStopSharerScreen(sharer)}
                      title="إيقاف مشاركة هذه الشاشة"
                      className="grid h-6 w-6 place-items-center rounded bg-black/70 text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
                    >
                      <MonitorOff className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Footer Controls */}
        <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-[#0A1226] px-2.5 py-1.5 text-[12px] shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setScreenDocked((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#101B36] px-2 font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
              title={screenDocked ? 'فصل في نافذة عائمة' : 'دمج داخل لوحة الوسائط'}
            >
              {screenDocked ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
              <span>{screenDocked ? 'نافذة منفصلة' : 'دمج باللوحة'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleFullscreenScreen()}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#101B36] px-2 font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
            >
              <Maximize2 className="h-3 w-3 text-[#2E7CF6]" />
              <span>ملء الشاشة</span>
            </button>
          </div>
          {visibleSharers.length === 1 && (visibleSharers[0].isLocal || isTeacher) && (
            <button
              type="button"
              onClick={() => void handleStopSharerScreen(visibleSharers[0])}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#FB7185]/15 px-2.5 font-semibold text-[#FB7185] hover:bg-[#FB7185]/25 cursor-pointer"
            >
              <MonitorOff className="h-3 w-3" />
              <span>إيقاف المشاركة</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const gridColsClass =
    participants.length <= 1
      ? 'grid-cols-1'
      : participants.length <= 4
      ? 'grid-cols-2'
      : 'grid-cols-3';

  const mediaMainContent = (<>
        {/* Autoplay Blocked Unlock Banner */}
        {audioBlocked && (
          <button
            type="button"
            onClick={handleUnlockAudio}
            className="flex items-center justify-center gap-2 border-b border-[#FBBF24]/35 bg-[#FBBF24]/15 px-3 py-2 text-[12px] font-bold text-[#FBBF24] hover:bg-[#FBBF24]/25 cursor-pointer shrink-0"
          >
            <Volume2 className="h-4 w-4 animate-pulse" />
            <span>اضغط هنا لتشغيل سماع صوت المشاركين</span>
          </button>
        )}

        {/* Optional Docked Multi-Screen Share View inside MediaPanel */}
        {screenDocked && screenSharers.length > 0 && (
          <div className="h-48 shrink-0 border-b border-white/10">
            {renderScreenStage()}
          </div>
        )}

        {/* Scrollable Content: Cameras Grid + Active Audio Channels */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
          {participants.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-2 text-center text-xs text-[#A8B6D8]">
              <Users className="h-6 w-6 opacity-60" />
              <span>جارٍ ربط غرفة الصوت والفيديو…</span>
            </div>
          ) : (
            <div className={`grid gap-2 ${gridColsClass}`}>
              {participants.map((p) => {
                const initials = p.name
                  .trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((w) => w[0] || '')
                  .join('');
                const mutedLocally = Boolean(locallyMutedIds[p.userId]);
                return (
                  <div
                    key={p.userId}
                    className={`group relative flex aspect-video flex-col items-center justify-center overflow-hidden rounded-xl border bg-[#191c26] transition ${
                      p.isSpeaking
                        ? 'border-[#34D399] ring-2 ring-[#34D399]/35'
                        : p.pinned
                        ? 'border-[#FBBF24] ring-1 ring-[#FBBF24]/40'
                        : 'border-white/10'
                    }`}
                  >
                    {p.videoEnabled && p.videoTrack ? (
                      <TrackVideo
                        track={p.videoTrack}
                        muted={p.isLocal}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1.5">
                        <div
                          className={`grid h-11 w-11 place-items-center rounded-full text-sm font-bold ${
                            p.role === 'teacher'
                              ? 'bg-[#FBBF24]/20 text-[#FBBF24]'
                              : 'bg-[#2E7CF6]/20 text-[#2E7CF6]'
                          }`}
                        >
                          {initials || 'م'}
                        </div>
                      </div>
                    )}

                    {/* Top Overlay Badges */}
                    <div className="absolute inset-x-1.5 top-1.5 flex items-center justify-between gap-1">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold backdrop-blur ${
                          p.role === 'teacher'
                            ? 'bg-[#FBBF24]/25 text-[#FBBF24]'
                            : 'bg-black/55 text-[#C9D6F5]'
                        }`}
                      >
                        {p.role === 'teacher' ? 'المعلم' : 'طالب'}
                      </span>

                      <div className="flex items-center gap-1">
                        {p.screenEnabled && (
                          <button
                            type="button"
                            onClick={() => {
                              setFocusedScreenId(p.userId);
                            }}
                            className="rounded bg-[#2E7CF6]/35 p-0.5 text-[#2E7CF6] hover:bg-[#2E7CF6] hover:text-[#050A18] cursor-pointer"
                            title="عرض شاشة هذا المشارك"
                          >
                            <MonitorUp className="h-3 w-3" />
                          </button>
                        )}
                        {!p.isLocal && p.audioEnabled && (
                          <button
                            type="button"
                            onClick={() => toggleLocalAudioMute(p.userId)}
                            title={mutedLocally ? 'تشغيل سماع صوته' : 'كتم صوته محلياً'}
                            className={`grid h-5 w-5 place-items-center rounded bg-black/65 transition cursor-pointer ${
                              mutedLocally
                                ? 'text-[#FB7185]'
                                : 'text-[#34D399] opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            {mutedLocally ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                          </button>
                        )}
                        {isTeacher && !p.isLocal && (
                          <>
                            <button
                              type="button"
                              onClick={() => void adapter?.pinParticipant(p.pinned ? null : p.userId)}
                              title={p.pinned ? 'إلغاء التثبيت' : 'تثبيت للجميع'}
                              className={`grid h-5 w-5 place-items-center rounded bg-black/65 text-[#F4F7FF] opacity-0 group-hover:opacity-100 transition cursor-pointer ${
                                p.pinned ? '!opacity-100 text-[#FBBF24]' : ''
                              }`}
                            >
                              {p.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                            </button>
                            {p.audioEnabled && (
                              <button
                                type="button"
                                onClick={() => void adapter?.muteStudent(p.userId)}
                                title="كتم الصوت عن الجميع"
                                className="grid h-5 w-5 place-items-center rounded bg-black/65 text-[#FB7185] opacity-0 group-hover:opacity-100 transition cursor-pointer"
                              >
                                <MicOff className="h-3 w-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Bottom Name + Mic Status + Live Audio Level Bar */}
                    <div className="absolute inset-x-1.5 bottom-1.5 flex flex-col gap-0.5 rounded-lg bg-black/65 px-2 py-1 text-[10.5px] backdrop-blur">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-semibold text-[#F4F7FF]">
                          {p.name}
                          {p.isLocal ? ' (أنت)' : ''}
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          {p.audioEnabled ? (
                            <Mic
                              className={`h-3 w-3 ${
                                p.isSpeaking ? 'text-[#34D399]' : 'text-[#C9D6F5]'
                              }`}
                            />
                          ) : (
                            <MicOff className="h-3 w-3 text-[#FB7185]/80" />
                          )}
                        </span>
                      </div>
                      {p.audioEnabled && (
                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                          <div
                            className={`h-full rounded-full transition-all duration-150 ${
                              p.isSpeaking ? 'bg-[#34D399]' : 'bg-[#2E7CF6]/80'
                            }`}
                            style={{ width: `${Math.max(4, Math.min(100, p.audioLevel))}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Live Audio Channels & Microphone Streams Section */}
          <div className="rounded-xl border border-white/10 bg-[#0A1226]/85 p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="flex items-center gap-1.5 font-bold text-[#F4F7FF]">
                <Volume2 className="h-3.5 w-3.5 text-[#34D399]" />
                <span>الأصوات والبث الصوتي ({activeAudioParticipants.length})</span>
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setAudioOutputState({
                      participantsMuted: !participantsMuted && participantsVolume > 0,
                      participantsVolume:
                        participantsMuted && participantsVolume === 0 ? 100 : participantsVolume
                    })
                  }
                  title="مستوى صوت السماع من المشاركين (انقر لكتم/تشغيل)"
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-bold cursor-pointer ${
                    participantsVolume01 <= 0
                      ? 'bg-[#FB7185]/15 text-[#FB7185]'
                      : 'bg-white/10 text-[#C9D6F5] hover:bg-white/15'
                  }`}
                >
                  {participantsVolume01 <= 0 ? (
                    <VolumeX className="h-3 w-3" />
                  ) : (
                    <Volume2 className="h-3 w-3 text-[#34D399]" />
                  )}
                  <span className="font-mono nb-tabular">
                    {participantsVolume01 <= 0 ? 'مكتوم' : `${participantsVolume}%`}
                  </span>
                </button>
                {activeAudioParticipants.some((p) => p.isSpeaking) && (
                  <span className="rounded bg-[#34D399]/15 px-1.5 py-0.5 text-[9.5px] font-bold text-[#34D399]">
                    بث صوتي نشط
                  </span>
                )}
              </div>
            </div>

            {activeAudioParticipants.length === 0 ? (
              <div className="text-[10.5px] text-[#7286B3] px-1 py-0.5">
                لا يوجد ميكروفون مفعّل حالياً. شغّل الميكروفون ليسمعك جميع المشاركين.
              </div>
            ) : (
              <div className="space-y-1.5">
                {activeAudioParticipants.map((p) => {
                  const mutedLocally = Boolean(locallyMutedIds[p.userId]);
                  return (
                    <div
                      key={`voice-${p.userId}`}
                      className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[12px] ${
                        p.isSpeaking
                          ? 'border-[#34D399]/45 bg-[#34D399]/10'
                          : 'border-white/5 bg-[#050A18]/80'
                      }`}
                    >
                      <span
                        className={`grid h-6 w-6 shrink-0 place-items-center rounded-md ${
                          p.isSpeaking
                            ? 'bg-[#34D399]/25 text-[#34D399]'
                            : 'bg-white/5 text-[#A8B6D8]'
                        }`}
                      >
                        <Mic className="h-3.5 w-3.5" />
                      </span>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-semibold text-[#F4F7FF]">
                            {p.name}
                            {p.isLocal ? ' (أنت)' : ''}
                          </span>
                          <div className="flex items-center gap-1 shrink-0 text-[9.5px]">
                            <span
                              className={`rounded px-1 py-0.2 font-bold ${
                                p.role === 'teacher'
                                  ? 'bg-[#FBBF24]/15 text-[#FBBF24]'
                                  : 'bg-white/10 text-[#A8B6D8]'
                              }`}
                            >
                              {p.role === 'teacher' ? 'المعلم' : 'طالب'}
                            </span>
                            {p.screenEnabled && p.screenAudioTrack && (
                              <span className="rounded bg-[#2E7CF6]/15 px-1 text-[#2E7CF6]">
                                صوت الشاشة
                              </span>
                            )}
                            {p.agentAudioTrack && (
                              <span className="rounded bg-[#A78BFA]/15 px-1 text-[#A78BFA]">
                                وكيل AI
                              </span>
                            )}
                            <span className="font-mono text-[#A8B6D8] nb-tabular">
                              {p.audioLevel}%
                            </span>
                          </div>
                        </div>

                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#101B36]">
                          <div
                            className={`h-full rounded-full transition-all duration-150 ${
                              mutedLocally
                                ? 'bg-[#7286B3]'
                                : p.isSpeaking
                                ? 'bg-[#34D399]'
                                : 'bg-[#2E7CF6]'
                            }`}
                            style={{ width: `${Math.max(4, Math.min(100, p.audioLevel))}%` }}
                          />
                        </div>
                      </div>

                      {!p.isLocal && (
                        <button
                          type="button"
                          onClick={() => toggleLocalAudioMute(p.userId)}
                          title={mutedLocally ? 'تشغيل الاستماع' : 'كتم محلي'}
                          className={`grid h-6 w-6 shrink-0 place-items-center rounded-md cursor-pointer ${
                            mutedLocally
                              ? 'bg-[#FB7185]/15 text-[#FB7185]'
                              : 'bg-white/5 text-[#34D399] hover:bg-white/15'
                          }`}
                        >
                          {mutedLocally ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                        </button>
                      )}
                      {isTeacher && !p.isLocal && (
                        <button
                          type="button"
                          onClick={() => void adapter?.muteStudent(p.userId)}
                          title="كتم الطالب عن الجميع"
                          className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-white/5 text-[#FB7185] hover:bg-[#FB7185]/20 cursor-pointer"
                        >
                          <MicOff className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Device Selection Drawer */}
        {showDevices && (
          <div className="border-t border-white/10 bg-[#0A1226] p-2.5 text-[12px] space-y-2 shrink-0">
            <div className="grid grid-cols-1 gap-1.5">
              <label className="flex items-center justify-between gap-2">
                <span className="text-[#A8B6D8] shrink-0">الميكروفون</span>
                <select
                  value={selectedMicId}
                  onChange={(e) => void handleDeviceChange('mic', e.target.value)}
                  className="h-7 flex-1 rounded-lg border border-white/10 bg-[#050A18] px-2 text-[#F4F7FF] outline-none"
                >
                  <option value="">الافتراضي</option>
                  {devices.mics.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `ميكروفون ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center justify-between gap-2">
                <span className="text-[#A8B6D8] shrink-0">الكاميرا</span>
                <select
                  value={selectedCamId}
                  onChange={(e) => void handleDeviceChange('cam', e.target.value)}
                  className="h-7 flex-1 rounded-lg border border-white/10 bg-[#050A18] px-2 text-[#F4F7FF] outline-none"
                >
                  <option value="">الافتراضي</option>
                  {devices.cams.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `كاميرا ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              {devices.speakers.length > 0 && (
                <label className="flex items-center justify-between gap-2">
                  <span className="text-[#A8B6D8] shrink-0">السماعة</span>
                  <select
                    value={selectedSpeakerId}
                    onChange={(e) => void handleDeviceChange('speaker', e.target.value)}
                    className="h-7 flex-1 rounded-lg border border-white/10 bg-[#050A18] px-2 text-[#F4F7FF] outline-none"
                  >
                    <option value="">الافتراضي</option>
                    {devices.speakers.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `سماعة ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <label className="flex items-center justify-between pt-0.5 text-[#C9D6F5] cursor-pointer">
              <span className="flex items-center gap-1.5">
                <Volume2 className="h-3.5 w-3.5 text-[#2E7CF6]" />
                <span>تضمين صوت النظام عند مشاركة الشاشة</span>
              </span>
              <input
                type="checkbox"
                checked={withSystemAudio}
                onChange={(e) => setWithSystemAudio(e.target.checked)}
                className="accent-[#2E7CF6]"
              />
            </label>
          </div>
        )}

        {/* Bottom Controls Bar */}
        <div className="flex items-center justify-between gap-1.5 border-t border-white/10 bg-[#0A1226] px-2.5 py-2 text-[12px] shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busyAction === 'mic' || (!isTeacher && !canUseAudio)}
              onClick={() => void handleToggleMic()}
              title={!isTeacher && !canUseAudio ? 'غير مصرح من المعلم' : 'الميكروفون'}
              className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer disabled:opacity-40 ${
                micActive
                  ? 'bg-[#34D399]/20 text-[#34D399]'
                  : 'bg-[#101B36] text-[#C9D6F5] hover:bg-[#16244A]'
              }`}
            >
              {micActive ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
              <span>صوت</span>
            </button>

            <button
              type="button"
              disabled={busyAction === 'cam' || (!isTeacher && !canUseCamera)}
              onClick={() => void handleToggleCam()}
              title={!isTeacher && !canUseCamera ? 'غير مصرح من المعلم' : 'الكاميرا'}
              className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer disabled:opacity-40 ${
                camActive
                  ? 'bg-[#34D399]/20 text-[#34D399]'
                  : 'bg-[#101B36] text-[#C9D6F5] hover:bg-[#16244A]'
              }`}
            >
              {camActive ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5" />}
              <span>كاميرا</span>
            </button>

            <button
              type="button"
              disabled={busyAction === 'screen' || (!isTeacher && !canShareScreen)}
              onClick={() => void handleToggleScreen()}
              title={!isTeacher && !canShareScreen ? 'غير مصرح من المعلم' : 'مشاركة الشاشة'}
              className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 font-semibold transition cursor-pointer disabled:opacity-40 ${
                screenActive
                  ? 'bg-[#2E7CF6] text-[#050A18]'
                  : 'bg-[#101B36] text-[#C9D6F5] hover:bg-[#16244A]'
              }`}
            >
              {screenActive ? <MonitorOff className="h-3.5 w-3.5" /> : <MonitorUp className="h-3.5 w-3.5" />}
              <span>شاشة</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowDevices((v) => !v)}
            title="إعدادات الأجهزة والصوت"
            className={`grid h-8 w-8 place-items-center rounded-lg transition cursor-pointer ${
              showDevices
                ? 'bg-[#2E7CF6]/20 text-[#2E7CF6]'
                : 'bg-[#101B36] text-[#A8B6D8] hover:text-[#F4F7FF]'
            }`}
          >
            <Settings2 className="h-4 w-4" />
          </button>
        </div>
      </>);

  return (
    <>
      {/* Hidden Remote Audio Renderers for ALL participants' microphones & screen audio */}
      {participants
        .filter((p) => !p.isLocal)
        .map((p) => {
          const mutedLocally = Boolean(locallyMutedIds[p.userId]);
          return (
            <React.Fragment key={`aud-${p.userId}`}>
              {p.audioTrack && (
                <RemoteAudioPlayer
                  track={p.audioTrack}
                  enabled={p.audioEnabled}
                  mutedLocally={mutedLocally}
                  masterVolume={participantsVolume01}
                  outputDeviceId={selectedSpeakerId}
                  unlockNonce={unlockNonce}
                  onAutoplayBlocked={handleAutoplayBlocked}
                />
              )}
              {p.screenAudioTrack && (
                <RemoteAudioPlayer
                  track={p.screenAudioTrack}
                  enabled={p.screenEnabled}
                  mutedLocally={mutedLocally}
                  masterVolume={participantsVolume01}
                  outputDeviceId={selectedSpeakerId}
                  unlockNonce={unlockNonce}
                  onAutoplayBlocked={handleAutoplayBlocked}
                />
              )}
              {p.agentAudioTrack && (
                // Virtual-mic (AI agent) audio: always enabled while the
                // track is published (independent of the publisher's mic),
                // still respecting this listener's local mute + master volume.
                <RemoteAudioPlayer
                  track={p.agentAudioTrack}
                  enabled
                  mutedLocally={mutedLocally}
                  masterVolume={participantsVolume01}
                  outputDeviceId={selectedSpeakerId}
                  unlockNonce={unlockNonce}
                  onAutoplayBlocked={handleAutoplayBlocked}
                />
              )}
            </React.Fragment>
          );
        })}

      {embedded ? (
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-[#11131a]">{mediaMainContent}</div>
      ) : (
      <FloatingWindow
        id="media"
        title="الوسائط والبث"
        icon={<Radio className="h-3.5 w-3.5 text-[#34D399]" />}
        open={open}
        onClose={() => onOpenChange(false)}
        defaultLayout={{ x: defaultMediaX, y: defaultMediaY, w: 375, h: 430 }}
        minW={265}
        minH={240}
        bodyClassName="!p-0 !flex !flex-col !overflow-hidden bg-[#11131a]"
        headerExtra={
          <div className="flex items-center gap-1.5">
            {activeAudioParticipants.length > 0 && (
              <span
                className="inline-flex items-center gap-1 rounded-md bg-[#34D399]/15 px-1.5 py-0.5 text-[12px] font-bold text-[#34D399]"
                title="قنوات الصوت النشطة"
              >
                <Volume2 className="h-3 w-3" />
                <span>{activeAudioParticipants.length}</span>
              </span>
            )}
            <span
              className={`rounded-md px-1.5 py-0.5 text-[12px] font-bold ${
                adapter?.provider === 'daily'
                  ? 'bg-[#2E7CF6]/15 text-[#2E7CF6]'
                  : 'bg-[#34D399]/15 text-[#34D399]'
              }`}
              title="مزود البث النشط تلقائياً"
            >
              {providerLabel}
            </span>
            <span className={`inline-flex items-center gap-0.5 text-[12px] font-semibold ${qMeta.color}`}>
              <Signal className="h-3 w-3" />
            </span>
          </div>
        }
      >
        {mediaMainContent}
      </FloatingWindow>
      )}

      {/* Smart PiP Floating Multi-Screen Share Viewer */}
      {!screenDocked && screenSharers.length > 0 && (
        <FloatingWindow
          id="screen-viewer"
          title={
            screenSharers.length > 1
              ? `الشاشات المشاركة (${screenSharers.length})`
              : `عرض شاشة: ${screenSharers[0]?.name || ''}`
          }
          icon={<MonitorUp className="h-3.5 w-3.5 text-[#2E7CF6]" />}
          open={true}
          onClose={() => {
            const ownShare = screenSharers.find((s) => s.isLocal);
            if (ownShare && screenSharers.length === 1) {
              void handleStopSharerScreen(ownShare);
            } else {
              setScreenDocked(true);
            }
          }}
          defaultLayout={{
            x: 80,
            y: 74,
            w: screenExpanded ? 780 : screenSharers.length > 1 ? 640 : 500,
            h: screenExpanded ? 520 : screenSharers.length > 1 ? 400 : 340
          }}
          minW={280}
          minH={210}
          bodyClassName="!p-0 !flex !flex-col !overflow-hidden bg-[#050A18]"
          headerExtra={
            <button
              type="button"
              onClick={() => setScreenExpanded((v) => !v)}
              title={screenExpanded ? 'تصغير' : 'تكبير'}
              className="grid h-6 w-6 place-items-center rounded text-[#A8B6D8] hover:bg-white/10 hover:text-[#F4F7FF] cursor-pointer"
            >
              {screenExpanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
            </button>
          }
        >
          {renderScreenStage()}
        </FloatingWindow>
      )}

      {/* Permission / Embedded Policy Error Modal */}
      {permModal && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          dir="rtl"
          onClick={() => setPermModal(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-white/10 bg-[#181b24] p-5 text-[#F4F7FF] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center gap-2.5">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-[#FB7185]/15 text-[#FB7185]">
                <AlertCircle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold">
                  {permModal.kind === 'microphone'
                    ? 'إذن استخدام الميكروفون'
                    : permModal.kind === 'camera'
                    ? 'إذن استخدام الكاميرا'
                    : 'صلاحية مشاركة الشاشة'}
                </h3>
                <p className="text-[12px] text-[#A8B6D8]">يتطلب المتصفح السماح بالوصول للمتابعة</p>
              </div>
            </div>

            <p className="rounded-xl border border-white/5 bg-[#050A18] p-3 text-xs leading-6 text-[#C9D6F5]">
              {permModal.message}
            </p>

            {permModal.kind === 'screen' && permModal.policyBlocked && (
              <div className="mt-3 rounded-xl border border-[#2E7CF6]/25 bg-[#2E7CF6]/10 p-3 text-xs leading-6 text-[#d6e0f5]">
                تم تقييد <code className="font-mono text-[#2E7CF6]">getDisplayMedia</code> داخل هذا
                الإطار المضمّن. يمكنك مشاركة مساحة السبورة مباشرة أو فتح الغرفة في تبويب مستقل.
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setPermModal(null)}
                className="h-9 rounded-lg border border-white/10 px-4 font-semibold text-[#C9D6F5] hover:bg-white/5 cursor-pointer"
              >
                إغلاق
              </button>
              {permModal.kind === 'screen' && permModal.policyBlocked ? (
                <>
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-[#101B36] px-3.5 font-semibold text-[#F4F7FF] hover:bg-[#16244A]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>فتح في تبويب جديد</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleStartBoardFallbackScreen()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-4 font-bold text-[#050A18] cursor-pointer"
                  >
                    <MonitorUp className="h-3.5 w-3.5" />
                    <span>بث السبورة بدلاً منها</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const kind = permModal.kind;
                    setPermModal(null);
                    if (kind === 'microphone') void handleToggleMic();
                    else if (kind === 'camera') void handleToggleCam();
                    else void handleToggleScreen();
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-4 font-bold text-[#050A18] cursor-pointer"
                >
                  <span>إعادة المحاولة</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
