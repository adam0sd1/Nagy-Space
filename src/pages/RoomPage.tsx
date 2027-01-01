import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Compass,
  ExternalLink,
  FileCode2,
  Lock,
  Power,
  RotateCcw,
  Ticket,
  Users,
  UserX,
  WifiOff
} from 'lucide-react';
import { RoomMediaControls } from '../components/RoomMediaControls';
import { StudentPointsBar, StudentReactionBar } from '../components/RoomPoints';
import { setClassroomRuntime } from '../core/state';
import { SessionPreQuizGate } from '../components/SessionPreQuizGate';
import { mountBoardEngine, type BoardEngineController } from '../core/board-engine';
import { toast } from '../core/dom';
import {
  isFloatingWinPinned,
  registerExtraPanel,
  resetFloatingWinLayout,
  toggleFloatingWinPin
} from '../core/panel-registry';
import { loadNboardText } from '../features/board-io';
import { fetchSnapshotFileText, parseCouponRequiredError, translateCouponError } from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import { createMediaAdapter } from '../media/createMediaAdapter';
import type {
  MediaAdapter,
  MediaConnectionQuality,
  MediaParticipantState
} from '../media/MediaAdapter';
import { ClassroomPanel, type ClassroomTabId } from '../panels/ClassroomPanel';
import { MediaPanel } from '../panels/MediaPanel';
import { startAttendanceTracker, type AttendanceTrackerHandle } from '../realtime/attendance';
import {
  createBoardSyncSession,
  type BoardSyncController,
  type PresencePeer
} from '../realtime/board-sync';
import {
  subscribeRoomPermissions,
  type EffectivePermissions,
  type RoomPermissionsHandle,
  type RoomPermissionsSnapshot
} from '../realtime/permissions';
import {
  formatArabicCountdown,
  formatArabicSessionDateTime,
  getEarlySessionEntry,
  navigate,
  useRouter,
  type EarlySessionEntry
} from '../router';
import { useAuth } from '../state/auth';
import type { SessionPreQuizStatusResponse } from '../types/assessment';

export const RoomPage: React.FC<{ roomCode: string }> = ({ roomCode }) => {
  const { query } = useRouter();
  const snapshotId = query.get('snapshot') || '';
  const isReadOnlySnapshot = query.get('readonly') === '1' || Boolean(snapshotId);
  const cleanRoomCode = (roomCode || 'local').trim() || 'local';
  const isLocalSandbox = !snapshotId && cleanRoomCode.toLowerCase() === 'local';
  const isLiveClassroom = !snapshotId && !isLocalSandbox;

  const { isConfigured, loading: authLoading, user, profile } = useAuth();

  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<BoardEngineController | null>(null);
  const syncRef = useRef<BoardSyncController | null>(null);
  const permHandleRef = useRef<RoomPermissionsHandle | null>(null);
  const latestPermsRef = useRef<EffectivePermissions | null>(null);
  const mediaAdapterRef = useRef<MediaAdapter | null>(null);
  const attendanceRef = useRef<AttendanceTrackerHandle | null>(null);

  const [permSnap, setPermSnap] = useState<RoomPermissionsSnapshot | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [permLoading, setPermLoading] = useState<boolean>(isLiveClassroom);
  const [syncStatus, setSyncStatus] = useState<'connecting' | 'connected' | 'reconnecting' | 'offline'>('connecting');
  const [peers, setPeers] = useState<PresencePeer[]>([]);
  const [followBanner, setFollowBanner] = useState<{ active: boolean; teacherName: string }>({
    active: false,
    teacherName: 'المعلم'
  });

  // Floating Panels State
  const [classroomWinOpen, setClassroomWinOpen] = useState<boolean>(true);
  const [classroomTab, setClassroomTab] = useState<ClassroomTabId>('properties');
  const [mediaPanelOpen, setMediaPanelOpen] = useState<boolean>(true);
  const [endingSession, setEndingSession] = useState(false);
  const [reactivatingSession, setReactivatingSession] = useState(false);
  const [permRetryTrigger, setPermRetryTrigger] = useState(0);
  const [roomCouponCode, setRoomCouponCode] = useState('');
  const [redeemingRoomCoupon, setRedeemingRoomCoupon] = useState(false);
  const [roomCouponError, setRoomCouponError] = useState('');
  const [preQuizState, setPreQuizState] = useState<SessionPreQuizStatusResponse | null>(null);
  const [endedSummary, setEndedSummary] = useState<{
    title: string;
    snapshotSaved: boolean;
    participantsCount: number;
    durationMinutes: number;
  } | null>(null);
  const [peerProfiles, setPeerProfiles] = useState<Record<string, { full_name: string; email: string }>>({});
  const [earlyEntry, setEarlyEntry] = useState<(EarlySessionEntry & { title: string }) | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const prevSessionStatusRef = useRef<string | null>(null);
  const endingSessionRef = useRef(false);

  // Unified MediaAdapter State
  const [mediaAdapter, setMediaAdapter] = useState<MediaAdapter | null>(null);
  const [mediaParticipants, setMediaParticipants] = useState<MediaParticipantState[]>([]);
  const [overallQuality, setOverallQuality] = useState<MediaConnectionQuality>('unknown');

  useEffect(() => {
    latestPermsRef.current = permSnap?.permissions || null;
  }, [permSnap]);

  // Tick the early-entry countdown, then retry automatically once entry opens.
  useEffect(() => {
    if (!earlyEntry) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [earlyEntry]);

  useEffect(() => {
    if (earlyEntry && nowMs >= earlyEntry.opensAtMs) {
      setEarlyEntry(null);
      setPermLoading(true);
      setPermRetryTrigger((n) => n + 1);
    }
  }, [earlyEntry, nowMs]);

  // Live classes are always allowed: if the teacher starts early (or the
  // schedule moves) while this page is open, re-check and open the gate.
  // Read-only select — still no join request until entry is allowed.
  useEffect(() => {
    if (!earlyEntry || !supabase || !isLiveClassroom) return;
    const client = supabase;
    const id = window.setInterval(() => {
      void (async () => {
        const { data: sessRow } = await client
          .from('sessions')
          .select('title, status, scheduled_at')
          .eq('room_code', cleanRoomCode.toUpperCase())
          .maybeSingle();
        if (!sessRow) return;
        const early = getEarlySessionEntry(sessRow.status, sessRow.scheduled_at);
        if (!early) {
          setEarlyEntry(null);
          setPermLoading(true);
          setPermRetryTrigger((n) => n + 1);
        } else if (
          early.scheduledAtMs !== earlyEntry.scheduledAtMs ||
          early.opensAtMs !== earlyEntry.opensAtMs
        ) {
          setEarlyEntry({ ...early, title: sessRow.title || earlyEntry.title });
        }
      })();
    }, 15000);
    return () => window.clearInterval(id);
  }, [earlyEntry, isLiveClassroom, cleanRoomCode]);

  // Redirect unauthenticated or unapproved users entering a live classroom
  useEffect(() => {
    if (!isLiveClassroom || authLoading) return;
    if (!isConfigured) {
      setRoomError('معلش، الحصة مش جاهزة دلوقتي — ارجع لمساحتك وحاول تاني بعد شوية.');
      setPermLoading(false);
      return;
    }
    if (!user) {
      navigate(`/auth?redirect=${encodeURIComponent(`/room/${cleanRoomCode}`)}`);
      return;
    }
    if (profile && profile.account_status !== 'approved') {
      navigate('/pending', true);
    }
  }, [isLiveClassroom, authLoading, isConfigured, user, profile, cleanRoomCode]);

  // Subscribe to live session & participant permissions (checking Pre-Waiting-Room Mini-Quiz first for students)
  useEffect(() => {
    if (!isLiveClassroom) {
      setPermSnap(null);
      setPreQuizState(null);
      setRoomError(null);
      setEarlyEntry(null);
      setPermLoading(false);
      return;
    }
    if (authLoading || !isConfigured || !user || !profile || profile.account_status !== 'approved') return;

    let cancelled = false;
    prevSessionStatusRef.current = null;
    setPermLoading(true);
    setRoomError(null);

    void (async () => {
      // Time gate (students/non-teachers only; teachers always allowed,
      // live classes always allowed): entry/waiting opens 15 minutes
      // before scheduled_at. Check BEFORE the pre-quiz and BEFORE
      // subscribeRoomPermissions, which sends the join/waiting request.
      if (profile.role !== 'teacher' && supabase) {
        const { data: sessRow, error: sessLookupErr } = await supabase
          .from('sessions')
          .select('title, status, scheduled_at')
          .eq('room_code', cleanRoomCode.toUpperCase())
          .maybeSingle();
        if (cancelled) return;
        if (sessLookupErr) {
          setRoomError('مقدرناش نتأكد من موعد الحصة دلوقتي — ارجع لمساحتك وجرّب تاني بعد شوية.');
          setPermLoading(false);
          return;
        }
        const early = getEarlySessionEntry(sessRow?.status, sessRow?.scheduled_at);
        if (early) {
          setNowMs(Date.now());
          setEarlyEntry({ ...early, title: sessRow?.title || cleanRoomCode });
          setPermLoading(false);
          return;
        }
        setEarlyEntry(null);
      }

      if (profile.role === 'student' && supabase) {
        const { data: pqData, error: pqErr } = await supabase.rpc('get_session_pre_quiz_status', {
          p_room_code: cleanRoomCode
        });
        if (cancelled) return;
        if (!pqErr && pqData) {
          const status = pqData as SessionPreQuizStatusResponse;
          if (status.quiz_required && status.quiz && status.quiz.questions?.length > 0) {
            setPreQuizState(status);
            setPermLoading(false);
            return;
          }
        }
      }
      setPreQuizState(null);

      const handle = await subscribeRoomPermissions({
        roomCode: cleanRoomCode,
        userId: user.id,
        userName: profile.full_name || user.email || 'مستخدم',
        userRole: profile.role === 'teacher' ? 'teacher' : 'student',
        onUpdate: (snap) => {
          if (cancelled) return;
          const prevStatus = prevSessionStatusRef.current;
          prevSessionStatusRef.current = snap.session.status;
          setPermSnap(snap);
          setPermLoading(false);
          setRoomError(null);
          if (snap.session.status === 'live') {
            setEndedSummary(null);
          }
          // Class ended while we are in the room: go straight back to the
          // dashboard instead of leaving a blank dark room page. Entering
          // an already-ended room (prevStatus === null) still shows the
          // summary/reactivate card. The teacher who clicked "end" is
          // navigated by handleEndSession once saving/disconnect finishes.
          if (
            snap.session.status === 'ended' &&
            prevStatus !== null &&
            prevStatus !== 'ended' &&
            !endingSessionRef.current
          ) {
            const isTeacher = snap.permissions.role === 'teacher';
            toast(
              isTeacher ? 'انتهت الحصة، راجعين لمساحتك' : 'خلصت الحصة — عاش يا بطل! راجعين لمساحتك',
              'ok'
            );
            navigate(isTeacher ? '/teacher' : '/student', true);
            return;
          }
          latestPermsRef.current = snap.permissions;
          if (syncRef.current) {
            syncRef.current.updatePermissions(snap.permissions);
          } else if (ctrlRef.current) {
            ctrlRef.current.setReadOnly(!snap.permissions.canDraw);
            ctrlRef.current.setAllowedTools(snap.permissions.allowedTools);
          }
          mediaAdapterRef.current?.applyLocalPermissions({
            mic: snap.permissions.micAllowed,
            cam: snap.permissions.camAllowed,
            screen: snap.permissions.screenAllowed
          });
        },
        onError: (msg) => {
          if (cancelled) return;
          if (msg.includes('PRE_QUIZ_REQUIRED:')) {
            setPermRetryTrigger((n) => n + 1);
            return;
          }
          setRoomError(msg);
          setPermLoading(false);
        }
      });

      if (cancelled) {
        handle?.unsubscribe();
        return;
      }
      permHandleRef.current = handle;
    })();

    return () => {
      cancelled = true;
      permHandleRef.current?.unsubscribe();
      permHandleRef.current = null;
    };
  }, [isLiveClassroom, authLoading, isConfigured, user?.id, profile?.role, profile?.full_name, cleanRoomCode, permRetryTrigger]);

  // Fetch profile display names for participants (Teacher + Student chat/media display)
  useEffect(() => {
    if (!permSnap || !supabase) return;
    const idsToLoad = new Set<string>();
    permSnap.participants.forEach((p) => idsToLoad.add(p.user_id));
    peers.forEach((p) => idsToLoad.add(p.userId));
    if (permSnap.session.teacher_id) idsToLoad.add(permSnap.session.teacher_id);

    const missing = Array.from(idsToLoad).filter((uid) => !peerProfiles[uid]);
    if (!missing.length) return;

    let active = true;
    const client = supabase;
    const sessionIdForProfiles = permSnap.session.id;
    void (async () => {
      const found: Record<string, { full_name: string; email: string }> = {};

      // Preferred: session-scoped RPC (works even when direct profiles
      // reads are restricted for other participants).
      const { data: rpcData, error: rpcError } = await client.rpc(
        'get_session_participant_profiles',
        { p_session_id: sessionIdForProfiles }
      );
      if (!active) return;
      if (!rpcError && rpcData) {
        const rows = Array.isArray(rpcData) ? rpcData : [rpcData];
        for (const row of rows as Array<Record<string, unknown>>) {
          const uid = String(row?.id || row?.user_id || row?.profile_id || '');
          const fullName = String(row?.full_name || row?.name || '');
          if (uid && fullName) {
            found[uid] = { full_name: fullName, email: String(row?.email || '') };
          }
        }
      }

      // Fallback (RPC missing/failed, or ids it does not cover such as
      // presence-only peers): direct profiles query for what's still missing.
      const stillMissing = missing.filter((uid) => !found[uid]);
      if (stillMissing.length) {
        const { data } = await client
          .from('profiles')
          .select('id, full_name, email')
          .in('id', stillMissing);
        if (!active) return;
        for (const row of data || []) {
          if (row?.id && row?.full_name) {
            found[row.id] = { full_name: row.full_name, email: row.email || '' };
          }
        }
      }

      if (!active || !Object.keys(found).length) return;
      setPeerProfiles((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [uid, prof] of Object.entries(found)) {
          if (!next[uid] || next[uid].full_name !== prof.full_name) {
            next[uid] = prof;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    })();

    return () => {
      active = false;
    };
  }, [permSnap, peers, peerProfiles]);

  const effectiveRole = permSnap?.permissions.role || 'local';
  const sessionStatus = permSnap?.session.status || 'live';
  const participantStatus = permSnap?.permissions.participantStatus;
  const sessionId = permSnap?.session.id || null;
  const mediaProvider = permSnap?.session.media_provider || 'p2p';

  const perms = permSnap?.permissions || null;
  const session = permSnap?.session || null;
  const participants = permSnap?.participants || [];
  const admittedStudents = participants.filter((p) => p.status === 'admitted');

  const canMountBoard = useMemo(() => {
    if (isReadOnlySnapshot || isLocalSandbox) return true;
    if (!permSnap || roomError || endedSummary || earlyEntry) return false;
    if (sessionStatus === 'ended') return false;
    if (effectiveRole === 'teacher') return true;
    return participantStatus === 'admitted';
  }, [
    isReadOnlySnapshot,
    isLocalSandbox,
    permSnap,
    roomError,
    endedSummary,
    earlyEntry,
    sessionStatus,
    effectiveRole,
    participantStatus
  ]);

  const classroomWinOpenRef = useRef(classroomWinOpen);
  classroomWinOpenRef.current = classroomWinOpen;
  const mediaPanelOpenRef = useRef(mediaPanelOpen);
  mediaPanelOpenRef.current = mediaPanelOpen;

  useEffect(() => {
    if (!isLiveClassroom || !canMountBoard) return;
    const isT = effectiveRole === 'teacher';
    const unregClassroom = registerExtraPanel({
      id: 'classroom',
      title: isT ? 'إدارة الحصة التفاعلية' : 'الحصة والأنشطة',
      icon: 'shield',
      desc: isT ? 'المشاركون، الأدوات، الأنشطة، والدردشة' : 'الحضور، الأنشطة، والدردشة',
      order: 30,
      hasPin: true,
      isOpen: () => classroomWinOpenRef.current,
      setOpen: (v) => setClassroomWinOpen(v),
      isPinned: () => isFloatingWinPinned('classroom'),
      togglePin: () => {
        const pinned = toggleFloatingWinPin('classroom');
        toast(pinned ? 'تم قفل نافذة الحصة في مكانها' : 'نافذة الحصة حرة الحركة الآن');
      },
      resetLayout: () => {
        resetFloatingWinLayout('classroom');
        toast('تمت إعادة تعيين موضع نافذة الحصة', 'ok');
      }
    });
    const unregMedia = registerExtraPanel({
      id: 'media',
      title: 'الوسائط والبث',
      icon: 'radio',
      desc: 'الميكروفون، الكاميرات، الأصوات، ومشاركة الشاشة',
      order: 40,
      hasPin: true,
      isOpen: () => mediaPanelOpenRef.current,
      setOpen: (v) => setMediaPanelOpen(v),
      isPinned: () => isFloatingWinPinned('media'),
      togglePin: () => {
        const pinned = toggleFloatingWinPin('media');
        toast(pinned ? 'تم قفل نافذة الوسائط في مكانها' : 'نافذة الوسائط حرة الحركة الآن');
      },
      resetLayout: () => {
        resetFloatingWinLayout('media');
        toast('تمت إعادة تعيين موضع نافذة الوسائط', 'ok');
      }
    });
    return () => {
      unregClassroom();
      unregMedia();
    };
  }, [isLiveClassroom, canMountBoard, effectiveRole]);

  // Accurate Attendance Heartbeat (30s + visibilitychange/pagehide)
  useEffect(() => {
    if (!isLiveClassroom || !canMountBoard || !sessionId || !user || !perms) return;
    if (effectiveRole !== 'student' || participantStatus !== 'admitted') return;

    const tracker = startAttendanceTracker({
      sessionId,
      userId: user.id,
      participantId: perms.participantId,
      role: 'student',
      initialTotalSeconds: permSnap?.participant?.total_seconds || 0
    });
    attendanceRef.current = tracker;

    return () => {
      tracker.destroy();
      attendanceRef.current = null;
    };
  }, [
    isLiveClassroom,
    canMountBoard,
    sessionId,
    user?.id,
    effectiveRole,
    participantStatus,
    perms?.participantId
  ]);

  // Auto-select & connect Unified MediaAdapter (P2PAdapter for < 3 students, DailyAdapter for >= 3)
  useEffect(() => {
    if (!isLiveClassroom || !canMountBoard || !session || !perms || !user) return;
    let cancelled = false;

    const adapter = createMediaAdapter(mediaProvider);
    mediaAdapterRef.current = adapter;
    setMediaAdapter(adapter);
    setMediaParticipants([]);
    setOverallQuality('unknown');

    const unsubParts = adapter.onParticipantsChanged((list) => {
      if (!cancelled) setMediaParticipants(list);
    });
    const unsubQual = adapter.onConnectionQuality((q) => {
      if (!cancelled) setOverallQuality(q);
    });

    void adapter
      .connect(
        session,
        {
          id: user.id,
          full_name: perms.userName,
          role: effectiveRole === 'teacher' ? 'teacher' : 'student'
        },
        {
          mic: perms.micAllowed,
          cam: perms.camAllowed,
          screen: perms.screenAllowed
        }
      )
      .catch((err: any) => {
        if (!cancelled) {
          toast(err?.message || 'تعذر الاتصال بمحرك الصوت والفيديو', 'err');
        }
      });

    return () => {
      cancelled = true;
      unsubParts();
      unsubQual();
      mediaAdapterRef.current = null;
      setMediaAdapter(null);
      setMediaParticipants([]);
      void adapter.disconnect();
    };
  }, [isLiveClassroom, canMountBoard, session?.id, mediaProvider, user?.id, effectiveRole]);

  // Mount Nagy-Board engine + attach Realtime sync session
  useEffect(() => {
    if (!canMountBoard) return;
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;

    const initialPerms = latestPermsRef.current;
    const engineRoomId = snapshotId
      ? `snapshot-${snapshotId}`
      : isLiveClassroom && sessionId
      ? `class-${sessionId}`
      : 'local';

    const controller = mountBoardEngine(host, {
      roomId: engineRoomId,
      role: isLiveClassroom && initialPerms ? initialPerms.role : 'local',
      readOnly: isReadOnlySnapshot || (isLiveClassroom && initialPerms ? !initialPerms.canDraw : false),
      allowedTools: isLiveClassroom && initialPerms ? initialPerms.allowedTools : null,
      showWelcomeToast: isLocalSandbox,
      onLocalChange: (elements, appState, files) => {
        syncRef.current?.handleLocalChange(elements, appState, files);
      },
      onExitRoom: () => {
        if (snapshotId && window.history.length > 1) {
          window.history.back();
        } else if (effectiveRole === 'teacher' || profile?.role === 'teacher') {
          navigate('/teacher', true);
        } else if (effectiveRole === 'student' || profile?.role === 'student') {
          navigate('/student', true);
        } else if (profile?.role === 'admin') {
          navigate('/admin', true);
        } else {
          navigate('/', true);
        }
      },
      onApiReady: () => {
        if (disposed) return;

        if (snapshotId) {
          if (!supabase) {
            toast('معلش، ما قدرناش نحمّل لقطة السبورة دلوقتي — حاول تاني.', 'err');
            return;
          }
          void (async () => {
            try {
              const { data, error } = await supabase
                .from('board_snapshots')
                .select('file_path, summary_json')
                .eq('id', snapshotId)
                .maybeSingle();
              if (disposed) return;
              if (error || !data) {
                toast('تعذر العثور على لقطة السبورة المطلوبة', 'err');
                return;
              }
              const text = await fetchSnapshotFileText(data.file_path, data.summary_json);
              if (disposed) return;
              if (!text) {
                toast('ملف اللقطة غير متوفر', 'err');
                return;
              }
              loadNboardText(text);
            } catch (err: any) {
              if (!disposed) toast(err?.message || 'تعذر تحميل لقطة السبورة', 'err');
            }
          })();
          return;
        }

        if (isLiveClassroom && sessionId && user && latestPermsRef.current) {
          const activePerms = latestPermsRef.current;
          const syncSession = createBoardSyncSession({
            sessionId,
            teacherId: permSnap?.session?.teacher_id,
            roomCode: cleanRoomCode,
            userId: user.id,
            userName: activePerms.userName,
            role: activePerms.role === 'teacher' ? 'teacher' : 'student',
            hostEl: host,
            boardController: controller,
            initialPermissions: activePerms,
            onPresenceChange: (nextPeers) => {
              if (!disposed) setPeers(nextPeers);
            },
            onSyncStatusChange: (status) => {
              if (!disposed) setSyncStatus(status);
            },
            onFollowViewportApplied: (active, teacherName) => {
              if (!disposed) {
                setFollowBanner({
                  active,
                  teacherName: teacherName || 'المعلم'
                });
              }
            },
            onPolicySync: (patch) => {
              if (!disposed && typeof patch.lockTeacherElements === 'boolean') {
                permHandleRef.current?.setLocalLockTeacherElements(patch.lockTeacherElements);
              }
            }
          });
          syncRef.current = syncSession;
          if (latestPermsRef.current) {
            syncSession.updatePermissions(latestPermsRef.current);
          }
        }
      }
    });

    ctrlRef.current = controller;

    return () => {
      disposed = true;
      syncRef.current?.destroy();
      syncRef.current = null;
      controller.unmount();
      ctrlRef.current = null;
      setPeers([]);
      setFollowBanner({ active: false, teacherName: 'المعلم' });
    };
  }, [
    canMountBoard,
    snapshotId,
    isReadOnlySnapshot,
    isLocalSandbox,
    isLiveClassroom,
    sessionId,
    cleanRoomCode,
    user?.id,
    effectiveRole,
    profile?.role
  ]);

  // Handle End Session (Save final .nboard snapshot -> mark ended ->
  // disconnect media -> back to the teacher dashboard, never a blank room)
  const handleEndSession = async () => {
    if (!permHandleRef.current || !session || endingSession) return;
    endingSessionRef.current = true;
    setEndingSession(true);

    let snapshotSaved = false;
    if (syncRef.current) {
      const snapRes = await syncRef.current.saveSnapshot('end');
      snapshotSaved = snapRes.ok;
    }

    const { error } = await permHandleRef.current.updateSessionPolicy({ status: 'ended' });
    if (error) {
      endingSessionRef.current = false;
      setEndingSession(false);
      toast(error, 'err');
      return;
    }

    await mediaAdapterRef.current?.disconnect().catch(() => {});
    await attendanceRef.current?.flushNow(true).catch(() => {});

    setEndingSession(false);
    toast(
      snapshotSaved
        ? 'تم إنهاء الحصة وحفظ لقطة السبورة النهائية بنجاح'
        : 'تم إنهاء الحصة، راجعين لمساحة المعلم',
      'ok'
    );
    navigate('/teacher', true);
  };

  useEffect(() => {
    if (!isLiveClassroom || !session) return;
    setClassroomRuntime({ roomTitle: session.title, roomCode: session.room_code, onEndSession: () => void handleEndSession() });
    return () => setClassroomRuntime({ roomTitle: undefined, roomCode: undefined, onEndSession: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLiveClassroom, session?.id, session?.title, session?.room_code]);

  const handleReactivateSession = async () => {
    if (!session || !supabase || reactivatingSession) return;
    setReactivatingSession(true);
    try {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('reactivate_session', {
        p_session_id: session.id,
        p_status: 'live'
      });

      let updatedSession: any = rpcData || null;
      if (rpcErr) {
        const msg = String(rpcErr.message || '').toLowerCase();
        if (msg.includes('function') || msg.includes('schema cache')) {
          const { data: fbData, error: fbErr } = await supabase
            .from('sessions')
            .update({ status: 'live', ended_at: null, started_at: new Date().toISOString() })
            .eq('id', session.id)
            .select('*')
            .single();
          if (fbErr) throw fbErr;
          updatedSession = fbData;
        } else {
          throw rpcErr;
        }
      }

      if (updatedSession) {
        setPermSnap((prev) => (prev ? { ...prev, session: updatedSession } : prev));
      }
      setEndedSummary(null);
      setPermRetryTrigger((n) => n + 1);
      toast('تمت إعادة تفعيل الحصة والعودة للبث المباشر', 'ok');
    } catch (err: any) {
      toast(err?.message || 'تعذر إعادة تفعيل الحصة', 'err');
    } finally {
      setReactivatingSession(false);
    }
  };

  // Non-board states (Loading, Early Entry, Error, Ended Summary, Waiting Room, Rejected/Kicked)
  // min-h-screen (not h-full): RoomPage is rendered without a sized parent,
  // so h-full collapsed these cards into a blank-looking dark page.
  if (isLiveClassroom && (authLoading || permLoading)) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#050A18] text-[#F4F7FF]" dir="rtl">
        <div className="rounded-2xl border border-white/10 bg-[#0A1226] px-8 py-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 h-9 w-9 animate-spin rounded-full border-2 border-[#2E7CF6] border-t-transparent" />
          <div className="text-sm font-bold">بنجهّز لك السبورة… ثواني وتدخل حصتك</div>
          <div className="mt-1 text-xs text-[#A8B6D8]">غرفة: {cleanRoomCode}</div>
        </div>
      </div>
    );
  }

  if (isLiveClassroom && earlyEntry) {
    return (
      <div className="nb-starfield flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
        <div className="nb-card w-full max-w-md p-7 text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#FBBF24]/15 text-[#FBBF24]">
            <Clock className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">الحصة دي لسه ما بدأتش يا بطل</h2>
          <p className="text-sm leading-relaxed text-[#A8B6D8]">
            حصة <strong className="text-[#F4F7FF]">«{earlyEntry.title}»</strong> موعدها:{' '}
            <strong className="nb-tabular text-[#F4F7FF]">
              {formatArabicSessionDateTime(earlyEntry.scheduledAtMs)}
            </strong>
          </p>
          <p className="nb-tabular text-sm leading-relaxed text-[#A8B6D8]">
            الدخول بيفتح قبل الموعد بـ 15 دقيقة — فاضل على فتح الدخول:{' '}
            <strong className="text-[#FBBF24]">{formatArabicCountdown(earlyEntry.opensAtMs - nowMs)}</strong>
            <br />
            وفاضل على بداية الحصة:{' '}
            <strong className="text-[#F4F7FF]">{formatArabicCountdown(earlyEntry.scheduledAtMs - nowMs)}</strong>
          </p>
          <p className="text-xs leading-relaxed text-[#7286B3]">
            لسه ما بعتناش أي طلب دخول. سيب الصفحة دي مفتوحة، وأول ما ييجي وقت الدخول هنفتحلك على طول.
          </p>
          <button
            type="button"
            onClick={() => navigate('/student', true)}
            className="nb-btn-primary inline-flex h-10 items-center gap-2 px-5 text-sm cursor-pointer"
          >
            ارجع لمساحتي
          </button>
        </div>
      </div>
    );
  }

  if (isLiveClassroom && preQuizState && preQuizState.quiz) {
    return (
      <SessionPreQuizGate
        roomCode={cleanRoomCode}
        quizState={preQuizState}
        onPassed={() => {
          setPreQuizState(null);
          setPermRetryTrigger((n) => n + 1);
        }}
        onExit={() => navigate('/student', true)}
      />
    );
  }

  if (isLiveClassroom && roomError) {
    const couponReq = parseCouponRequiredError(roomError);
    if (couponReq.required && couponReq.targetType && couponReq.targetId) {
      return (
        <div className="flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
          <div className="w-full max-w-md rounded-2xl border border-[#FBBF24]/35 bg-[#0A1226] p-7 text-center shadow-2xl space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#FBBF24]/15 text-[#FBBF24]">
              <Ticket className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-bold">اشتراكي وباقتي — خطوة واحدة وتدخل</h2>
            <p className="text-xs leading-relaxed text-[#A8B6D8]">
              الحصة <strong className="text-[#F4F7FF]">«{couponReq.targetTitle || cleanRoomCode}»</strong> محتاجة كود باقتك عشان تدخلها. حط الكود اللي المستر بعتهولك.
            </p>
            {roomCouponError && (
              <div className="rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3 text-xs text-[#FB7185]">
                {roomCouponError}
              </div>
            )}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!supabase || !couponReq.targetType || !couponReq.targetId) return;
                const clean = roomCouponCode.trim().toUpperCase();
                if (clean.length < 3) {
                  setRoomCouponError('أدخل كود الكوبون أولاً (3 أحرف على الأقل).');
                  return;
                }
                setRedeemingRoomCoupon(true);
                setRoomCouponError('');
                const { data, error } = await supabase.rpc('redeem_payment_coupon', {
                  p_code: clean,
                  p_target_type: couponReq.targetType,
                  p_target_id: couponReq.targetId
                });
                setRedeemingRoomCoupon(false);
                if (error) {
                  setRoomCouponError(translateCouponError(error.message));
                  return;
                }
                const res = (data || {}) as { partial_pending?: boolean; amount_remaining?: number };
                if (res.partial_pending) {
                  setRoomCouponError(
                    `اتسجلت دفعة جزئية — لسه باقي ${res.amount_remaining ?? ''} ج.م، والوصول هيتفتح لما تكمل الباقي بكوبون تاني أو المستر يؤكد استلامه.`
                  );
                  setRoomCouponCode('');
                  return;
                }
                toast('تمام يا بطل، باقتك اتفعّلت! داخل حصتك دلوقتي…', 'ok');
                setRoomCouponCode('');
                setRoomError(null);
                setPermRetryTrigger((n) => n + 1);
              }}
              className="space-y-3"
            >
              <input
                type="text"
                dir="ltr"
                value={roomCouponCode}
                onChange={(e) => setRoomCouponCode(e.target.value)}
                placeholder="NB-XXXXXXXX"
                className="nb-tabular h-11 w-full rounded-xl border border-white/15 bg-[#050A18] px-3.5 text-center font-mono text-sm uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#FBBF24] focus:outline-none"
              />
              <button
                type="submit"
                disabled={redeemingRoomCoupon}
                className="h-11 w-full rounded-xl bg-[#FBBF24] text-xs font-bold text-[#2A1D05] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {redeemingRoomCoupon ? 'بنفعّل باقتك…' : 'فعّل باقتي وادخل الحصة'}
              </button>
            </form>
            <button
              type="button"
              onClick={() => navigate('/student', true)}
              className="text-xs font-semibold text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
            >
              ارجع لمساحتي
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
        <div className="max-w-md rounded-2xl border border-[#FB7185]/30 bg-[#0A1226] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#FB7185]/15 text-[#FB7185]">
            <WifiOff className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">معلش، ما قدرناش ندخّلك الحصة</h2>
          <p className="mt-2 text-sm text-[#A8B6D8]">{roomError}</p>
          <button
            type="button"
            onClick={() =>
              navigate(
                profile?.role === 'teacher' ? '/teacher' : profile?.role === 'admin' ? '/admin' : '/student',
                true
              )
            }
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#2E7CF6] px-5 text-sm font-bold text-[#050A18] hover:brightness-110 cursor-pointer"
          >
            ارجع لمساحتي
          </button>
        </div>
      </div>
    );
  }

  if (isLiveClassroom && (endedSummary || sessionStatus === 'ended')) {
    const startedMs = session?.started_at
      ? new Date(session.started_at).getTime()
      : session?.created_at
      ? new Date(session.created_at).getTime()
      : Date.now();
    const durationMin =
      endedSummary?.durationMinutes || Math.max(1, Math.round((Date.now() - startedMs) / 60_000));
    const title = endedSummary?.title || session?.title || cleanRoomCode;

    return (
      <div className="nb-starfield flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
        <div className="nb-card w-full max-w-lg p-7 space-y-5">
          <div className="flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-xl bg-[#34D399]/15 text-[#34D399]">
              {effectiveRole === 'teacher' ? <CheckCircle2 className="h-6 w-6" /> : <Power className="h-6 w-6" />}
            </div>
            <div>
              <h2 className="text-lg font-bold">{effectiveRole === 'teacher' ? 'انتهت الحصة' : 'خلصت الحصة — عاش يا بطل'}</h2>
              <p className="text-xs text-[#A8B6D8]">{title}</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 text-center text-xs">
            <div className="rounded-xl border border-white/10 bg-[#050A18] p-3">
              <div className="text-[#A8B6D8]">المدة التقريبية</div>
              <div className="mt-1 font-mono text-base font-bold text-[#2E7CF6] nb-tabular">
                {durationMin} د
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#050A18] p-3">
              <div className="text-[#A8B6D8]">الحاضرون</div>
              <div className="mt-1 font-mono text-base font-bold text-[#34D399] nb-tabular">
                {endedSummary?.participantsCount ?? admittedStudents.length}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#050A18] p-3">
              <div className="text-[#A8B6D8]">حفظ السبورة</div>
              <div className="mt-1 text-xs font-bold text-[#FBBF24]">
                {endedSummary?.snapshotSaved ? 'تم الحفظ' : 'محفوظة'}
              </div>
            </div>
          </div>

          <p className="text-xs leading-6 text-[#A8B6D8]">
            {effectiveRole === 'teacher'
              ? 'حفظنا آخر لقطة للسبورة وقفلنا البث، وحضور طلابك وتفاعلهم جاهزين في تقاريرك. تقدر ترجع تفتح الحصة في أي وقت.'
              : 'المستر أنهى الحصة. راجع لقطات السبورة ومهمة النهاردة من مساحتك، واستعد للحصة الجاية.'}
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1 text-xs">
            {effectiveRole === 'teacher' && (
              <button
                type="button"
                disabled={reactivatingSession}
                onClick={() => void handleReactivateSession()}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#34D399]/40 bg-[#34D399]/15 px-4 font-bold text-[#34D399] hover:bg-[#34D399]/25 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="h-4 w-4" />
                <span>{reactivatingSession ? 'جارٍ التفعيل…' : 'إعادة تفعيل الحصة والعودة للبث'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => navigate(effectiveRole === 'teacher' ? '/teacher' : '/student', true)}
              className="nb-btn-primary inline-flex h-10 items-center gap-2 px-5 cursor-pointer whitespace-nowrap"
            >
              <Users className="h-4 w-4" />
              <span>{effectiveRole === 'teacher' ? 'ارجع لمساحة المعلم والتقارير' : 'ارجع لمساحتي'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isLiveClassroom && effectiveRole === 'student' && participantStatus === 'waiting') {
    return (
      <div className="nb-starfield flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
        <div className="nb-card max-w-md p-7 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#FBBF24]/15 text-[#FBBF24]">
            <Clock className="nb-live-pulse h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">استعد يا بطل، حصتك على وشك تبدأ</h2>
          <p className="mt-2 text-sm text-[#A8B6D8]">
            الحصة: <span className="font-semibold text-[#F4F7FF]">{session?.title || cleanRoomCode}</span>
          </p>
          <p className="mt-1 text-xs text-[#A8B6D8]">
            طلبك وصل للمستر، وأول ما يقبل انضمامك هتفتح السبورة والصوت تلقائياً.
          </p>
          <button
            type="button"
            onClick={() => navigate('/student', true)}
            className="mt-5 inline-flex h-9 items-center gap-2 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] hover:bg-[#16244A] cursor-pointer"
          >
            ارجع لمساحتي
          </button>
        </div>
      </div>
    );
  }

  if (
    isLiveClassroom &&
    effectiveRole === 'student' &&
    (participantStatus === 'rejected' || participantStatus === 'kicked')
  ) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
        <div className="max-w-md rounded-2xl border border-[#FB7185]/30 bg-[#0A1226] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#FB7185]/15 text-[#FB7185]">
            <UserX className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">
            {participantStatus === 'rejected' ? 'طلبك ما اتقبلش المرة دي' : 'خرجت من الحصة'}
          </h2>
          <p className="mt-2 text-sm text-[#A8B6D8]">كلّم المستر وهو هيقولك الخطوة الجاية — ومتقلقش، حصصك الجاية لسه مستنياك في مساحتك.</p>
          <button
            type="button"
            onClick={() => navigate('/student', true)}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#2E7CF6] px-5 text-sm font-bold text-[#050A18] cursor-pointer"
          >
            ارجع لمساحتي
          </button>
        </div>
      </div>
    );
  }

  // Never fall through to an empty board host: any live-room state that is
  // not mountable and matched no card above (e.g. no participant row yet)
  // gets an explicit way back to the dashboard.
  if (isLiveClassroom && !canMountBoard) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#050A18] p-4 text-[#F4F7FF]" dir="rtl">
        <div className="max-w-md rounded-2xl border border-white/10 bg-[#0A1226] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#2E7CF6]/15 text-[#38BDF8]">
            <Clock className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">الغرفة لسه مش جاهزة للدخول</h2>
          <p className="mt-2 text-sm text-[#A8B6D8]">
            ارجع لمساحتك وادخل الحصة من هناك أول ما تفتح، أو جرّب تاني بعد شوية.
          </p>
          <button
            type="button"
            onClick={() =>
              navigate(
                profile?.role === 'teacher' ? '/teacher' : profile?.role === 'admin' ? '/admin' : '/student',
                true
              )
            }
            className="nb-btn-primary mt-5 inline-flex h-10 items-center gap-2 px-5 text-sm cursor-pointer"
          >
            ارجع لمساحتي
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      <div ref={hostRef} className="nb-room-host" />

      {/* Student Follow-Teacher & View-Only Top Indicator */}
      {isLiveClassroom && effectiveRole === 'student' && (followBanner.active || !perms?.canDraw) && (
        <div
          className="pointer-events-none fixed left-1/2 top-14 sm:top-16 z-[55] flex max-w-[calc(100vw-20px)] -translate-x-1/2 flex-wrap items-center justify-center gap-2"
          dir="rtl"
        >
          {followBanner.active && (
            <div className="flex items-center gap-2 rounded-xl border border-[#2E7CF6]/50 bg-[#0A1226]/95 px-3.5 py-1.5 text-xs font-bold text-[#F4F7FF] shadow-lg backdrop-blur">
              <Compass className="h-4 w-4 animate-pulse text-[#2E7CF6]" />
              <span>أنت تتابع شاشة {followBanner.teacherName}</span>
            </div>
          )}
          {!perms?.canDraw && (
            <div className="flex items-center gap-1.5 rounded-xl border border-[#FBBF24]/40 bg-[#0A1226]/95 px-3 py-1.5 text-xs font-semibold text-[#FBBF24] shadow-lg backdrop-blur">
              <Lock className="h-3.5 w-3.5" />
              <span>بتتفرج دلوقتي — الرسم مع المستر</span>
            </div>
          )}
        </div>
      )}

      {/* Read-Only Snapshot Banner */}
      {snapshotId && (
        <div
          className="fixed left-1/2 top-14 sm:top-16 z-[55] flex max-w-[calc(100vw-20px)] -translate-x-1/2 items-center gap-2 rounded-xl border border-[#2E7CF6]/35 bg-[#0A1226]/95 px-3.5 py-1.5 text-xs font-semibold text-[#F4F7FF] shadow-lg backdrop-blur"
          dir="rtl"
        >
          <FileCode2 className="h-3.5 w-3.5 text-[#2E7CF6]" />
          <span>لقطة سبورة محفوظة من حصتك</span>
        </div>
      )}

      {isLiveClassroom && effectiveRole === 'student' && canMountBoard && sessionId && (
        <>
          <StudentPointsBar sessionId={sessionId} />
          <StudentReactionBar />
        </>
      )}

      {/* Live Classroom Floating Panels (ClassroomPanel + MediaPanel) */}
      {isLiveClassroom && perms && session && canMountBoard && (
        <>
          <ClassroomPanel
            open={classroomWinOpen}
            onOpenChange={setClassroomWinOpen}
            activeTab={classroomTab}
            onActiveTabChange={setClassroomTab}
            session={session}
            perms={perms}
            participants={participants}
            peers={peers}
            peerProfiles={peerProfiles}
            syncStatus={syncStatus}
            mediaAdapter={mediaAdapter}
            mediaParticipants={mediaParticipants}
            mediaPanelOpen={mediaPanelOpen}
            onToggleMediaPanel={() => setMediaPanelOpen((v) => !v)}
            permHandle={permHandleRef.current}
            boardSync={syncRef.current}
            onEndSession={handleEndSession}
            endingSession={endingSession}
            mediaNode={<MediaPanel embedded
            adapter={mediaAdapter}
            participants={mediaParticipants}
            isTeacher={effectiveRole === 'teacher'}
            canUseAudio={perms.micAllowed}
            canUseCamera={perms.camAllowed}
            canShareScreen={perms.screenAllowed}
            overallQuality={overallQuality}
            open={mediaPanelOpen}
            onOpenChange={setMediaPanelOpen}
          />}
          />

        </>
      )}

      {/* Local Sandbox Mode keeps local camera/mic/screen/chat controls */}
      {isLocalSandbox && canMountBoard && (
        <RoomMediaControls
          roomCode={cleanRoomCode}
          isTeacher={false}
          students={[]}
          canUseAudio
          canUseCamera
          canShareScreen
        />
      )}
    </div>
  );
};

// Reference check to keep unused icon imports clean if unused
void ExternalLink;
