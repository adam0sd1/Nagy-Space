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
import { navigate, useRouter } from '../router';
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
  const [classroomTab, setClassroomTab] = useState<ClassroomTabId>('participants');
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

  // Unified MediaAdapter State
  const [mediaAdapter, setMediaAdapter] = useState<MediaAdapter | null>(null);
  const [mediaParticipants, setMediaParticipants] = useState<MediaParticipantState[]>([]);
  const [overallQuality, setOverallQuality] = useState<MediaConnectionQuality>('unknown');

  useEffect(() => {
    latestPermsRef.current = permSnap?.permissions || null;
  }, [permSnap]);

  // Redirect unauthenticated or unapproved users entering a live classroom
  useEffect(() => {
    if (!isLiveClassroom || authLoading) return;
    if (!isConfigured) {
      setRoomError('خدمة Supabase غير مهيأة لتشغيل الغرف التفاعلية.');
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
      setPermLoading(false);
      return;
    }
    if (authLoading || !isConfigured || !user || !profile || profile.account_status !== 'approved') return;

    let cancelled = false;
    setPermLoading(true);
    setRoomError(null);

    void (async () => {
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
          setPermSnap(snap);
          setPermLoading(false);
          setRoomError(null);
          if (snap.session.status === 'live') {
            setEndedSummary(null);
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
    void supabase
      .from('profiles')
      .select('id, full_name, email')
      .in('id', missing)
      .then(({ data }) => {
        if (!active || !data?.length) return;
        setPeerProfiles((prev) => {
          const next = { ...prev };
          for (const row of data) {
            next[row.id] = { full_name: row.full_name, email: row.email };
          }
          return next;
        });
      });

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
    if (!permSnap || roomError || endedSummary) return false;
    if (sessionStatus === 'ended') return false;
    if (effectiveRole === 'teacher') return true;
    return participantStatus === 'admitted';
  }, [
    isReadOnlySnapshot,
    isLocalSandbox,
    permSnap,
    roomError,
    endedSummary,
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
        } else if (effectiveRole === 'teacher') {
          navigate('/teacher');
        } else if (effectiveRole === 'student') {
          navigate('/student');
        } else {
          navigate('/');
        }
      },
      onApiReady: () => {
        if (disposed) return;

        if (snapshotId) {
          if (!supabase) {
            toast('تعذر الاتصال بـ Supabase لتحميل اللقطة', 'err');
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
    effectiveRole
  ]);

  // Handle End Session (Save final .nboard snapshot -> mark ended -> disconnect media -> show summary)
  const handleEndSession = async () => {
    if (!permHandleRef.current || !session || endingSession) return;
    setEndingSession(true);

    let snapshotSaved = false;
    if (syncRef.current) {
      const snapRes = await syncRef.current.saveSnapshot('end');
      snapshotSaved = snapRes.ok;
    }

    const { error } = await permHandleRef.current.updateSessionPolicy({ status: 'ended' });
    if (error) {
      setEndingSession(false);
      toast(error, 'err');
      return;
    }

    await mediaAdapterRef.current?.disconnect().catch(() => {});
    await attendanceRef.current?.flushNow(true);

    const startedMs = session.started_at
      ? new Date(session.started_at).getTime()
      : new Date(session.created_at).getTime();
    const durationMinutes = Math.max(1, Math.round((Date.now() - startedMs) / 60_000));

    setEndingSession(false);
    setEndedSummary({
      title: session.title,
      snapshotSaved,
      participantsCount: admittedStudents.length,
      durationMinutes
    });
    toast('تم إنهاء الحصة وحفظ لقطة السبورة النهائية بنجاح', 'ok');
  };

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

  // Non-board states (Loading, Error, Ended Summary, Waiting Room, Rejected/Kicked)
  if (isLiveClassroom && (authLoading || permLoading)) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0f1117] text-[#e7e9f0]" dir="rtl">
        <div className="rounded-2xl border border-white/10 bg-[#161922] px-8 py-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 h-9 w-9 animate-spin rounded-full border-2 border-[#7aa2ff] border-t-transparent" />
          <div className="text-sm font-bold">جارٍ التحقق من صلاحيات الحصة والاتصال بالسبورة…</div>
          <div className="mt-1 text-xs text-[#8b93a7]">غرفة: {cleanRoomCode}</div>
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
        onExit={() => navigate('/student')}
      />
    );
  }

  if (isLiveClassroom && roomError) {
    const couponReq = parseCouponRequiredError(roomError);
    if (couponReq.required && couponReq.targetType && couponReq.targetId) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-[#0f1117] p-4 text-[#e7e9f0]" dir="rtl">
          <div className="w-full max-w-md rounded-2xl border border-[#f2c25b]/35 bg-[#161922] p-7 text-center shadow-2xl space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#f2c25b]/15 text-[#f2c25b]">
              <Ticket className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-bold">تفعيل كوبون الاشتراك للحصة</h2>
            <p className="text-xs leading-relaxed text-[#8b93a7]">
              الحصة <strong className="text-[#e7e9f0]">«{couponReq.targetTitle || cleanRoomCode}»</strong> تتطلب تفعيل كوبون دفع أو اشتراك للدخول.
            </p>
            {roomCouponError && (
              <div className="rounded-xl border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 p-3 text-xs text-[#ff7b7b]">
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
                const { error } = await supabase.rpc('redeem_payment_coupon', {
                  p_code: clean,
                  p_target_type: couponReq.targetType,
                  p_target_id: couponReq.targetId
                });
                setRedeemingRoomCoupon(false);
                if (error) {
                  setRoomCouponError(translateCouponError(error.message));
                  return;
                }
                toast('تم تفعيل الكوبون بنجاح! جارٍ دخول الحصة…', 'ok');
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
                className="nb-tabular h-11 w-full rounded-xl border border-white/15 bg-[#0f1117] px-3.5 text-center font-mono text-sm uppercase tracking-wider text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#f2c25b] focus:outline-none"
              />
              <button
                type="submit"
                disabled={redeemingRoomCoupon}
                className="h-11 w-full rounded-xl bg-[#f2c25b] text-xs font-bold text-[#191205] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {redeemingRoomCoupon ? 'جارٍ التفعيل…' : 'تفعيل الكوبون ودخول الحصة'}
              </button>
            </form>
            <button
              type="button"
              onClick={() => navigate('/student')}
              className="text-xs font-semibold text-[#8b93a7] hover:text-[#e7e9f0] cursor-pointer"
            >
              العودة إلى لوحة الطالب
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0f1117] p-4 text-[#e7e9f0]" dir="rtl">
        <div className="max-w-md rounded-2xl border border-[#ff7b7b]/30 bg-[#161922] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#ff7b7b]/15 text-[#ff7b7b]">
            <WifiOff className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">تعذر دخول الحصة</h2>
          <p className="mt-2 text-sm text-[#8b93a7]">{roomError}</p>
          <button
            type="button"
            onClick={() => navigate(profile?.role === 'teacher' ? '/teacher' : '/student')}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-5 text-sm font-bold text-[#0b1020] hover:brightness-110 cursor-pointer"
          >
            العودة إلى لوحة التحكم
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
      <div className="flex h-full w-full items-center justify-center bg-[#0f1117] p-4 text-[#e7e9f0]" dir="rtl">
        <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#161922] p-7 shadow-2xl space-y-5">
          <div className="flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-xl bg-[#5fd4a0]/15 text-[#5fd4a0]">
              {effectiveRole === 'teacher' ? <CheckCircle2 className="h-6 w-6" /> : <Power className="h-6 w-6" />}
            </div>
            <div>
              <h2 className="text-lg font-bold">انتهت الحصة</h2>
              <p className="text-xs text-[#8b93a7]">{title}</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 text-center text-xs">
            <div className="rounded-xl border border-white/10 bg-[#0f1117] p-3">
              <div className="text-[#8b93a7]">المدة التقريبية</div>
              <div className="mt-1 font-mono text-base font-bold text-[#7aa2ff] nb-tabular">
                {durationMin} د
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#0f1117] p-3">
              <div className="text-[#8b93a7]">الحاضرون</div>
              <div className="mt-1 font-mono text-base font-bold text-[#5fd4a0] nb-tabular">
                {endedSummary?.participantsCount ?? admittedStudents.length}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#0f1117] p-3">
              <div className="text-[#8b93a7]">حفظ السبورة</div>
              <div className="mt-1 text-xs font-bold text-[#f2c25b]">
                {endedSummary?.snapshotSaved ? 'تم الحفظ' : 'محفوظة'}
              </div>
            </div>
          </div>

          <p className="text-xs leading-6 text-[#8b93a7]">
            {effectiveRole === 'teacher'
              ? 'تم حفظ آخر لقطة للسبورة وإغلاق البث وتحديث سجلات الحضور والتفاعل في لوحة التقارير. يمكنك إعادة تفعيل الحصة والعودة للبث في أي وقت.'
              : 'أنهى المعلم هذه الحصة. يمكنك مراجعة لقطات السبورة وتقاريرك من لوحة الطالب.'}
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1 text-xs">
            {effectiveRole === 'teacher' && (
              <button
                type="button"
                disabled={reactivatingSession}
                onClick={() => void handleReactivateSession()}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#5fd4a0]/40 bg-[#5fd4a0]/15 px-4 font-bold text-[#5fd4a0] hover:bg-[#5fd4a0]/25 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="h-4 w-4" />
                <span>{reactivatingSession ? 'جارٍ التفعيل…' : 'إعادة تفعيل الحصة والعودة للبث'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => navigate(effectiveRole === 'teacher' ? '/teacher' : '/student')}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-5 font-bold text-[#0b1020] hover:brightness-110 cursor-pointer whitespace-nowrap"
            >
              <Users className="h-4 w-4" />
              <span>{effectiveRole === 'teacher' ? 'العودة للوحة المعلم والتقارير' : 'العودة إلى لوحة الطالب'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isLiveClassroom && effectiveRole === 'student' && participantStatus === 'waiting') {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0f1117] p-4 text-[#e7e9f0]" dir="rtl">
        <div className="max-w-md rounded-2xl border border-[#f2c25b]/30 bg-[#161922] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#f2c25b]/15 text-[#f2c25b]">
            <Clock className="h-6 w-6 animate-pulse" />
          </div>
          <h2 className="text-lg font-bold">أنت الآن في غرفة الانتظار</h2>
          <p className="mt-2 text-sm text-[#8b93a7]">
            الحصة: <span className="font-semibold text-[#e7e9f0]">{session?.title || cleanRoomCode}</span>
          </p>
          <p className="mt-1 text-xs text-[#8b93a7]">
            سيتم فتح السبورة والوسائط تلقائياً بمجرد قبول المعلم لانضمامك.
          </p>
          <button
            type="button"
            onClick={() => navigate('/student')}
            className="mt-5 inline-flex h-9 items-center gap-2 rounded-xl border border-white/10 bg-[#1f2331] px-4 text-xs font-semibold text-[#e7e9f0] hover:bg-[#282d3e] cursor-pointer"
          >
            مغادرة الانتظار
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
      <div className="flex h-full w-full items-center justify-center bg-[#0f1117] p-4 text-[#e7e9f0]" dir="rtl">
        <div className="max-w-md rounded-2xl border border-[#ff7b7b]/30 bg-[#161922] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#ff7b7b]/15 text-[#ff7b7b]">
            <UserX className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-bold">
            {participantStatus === 'rejected' ? 'لم يتم قبول طلب الانضمام' : 'تم إخراجك من الحصة'}
          </h2>
          <p className="mt-2 text-sm text-[#8b93a7]">تواصل مع معلم المجموعة لمزيد من التفاصيل.</p>
          <button
            type="button"
            onClick={() => navigate('/student')}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-5 text-sm font-bold text-[#0b1020] cursor-pointer"
          >
            العودة إلى لوحة الطالب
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
            <div className="flex items-center gap-2 rounded-xl border border-[#7aa2ff]/50 bg-[#161922]/95 px-3.5 py-1.5 text-xs font-bold text-[#e7e9f0] shadow-lg backdrop-blur">
              <Compass className="h-4 w-4 animate-pulse text-[#7aa2ff]" />
              <span>أنت تتابع شاشة {followBanner.teacherName}</span>
            </div>
          )}
          {!perms?.canDraw && (
            <div className="flex items-center gap-1.5 rounded-xl border border-[#f2c25b]/40 bg-[#161922]/95 px-3 py-1.5 text-xs font-semibold text-[#f2c25b] shadow-lg backdrop-blur">
              <Lock className="h-3.5 w-3.5" />
              <span>وضع المشاهدة فقط</span>
            </div>
          )}
        </div>
      )}

      {/* Read-Only Snapshot Banner */}
      {snapshotId && (
        <div
          className="fixed left-1/2 top-14 sm:top-16 z-[55] flex max-w-[calc(100vw-20px)] -translate-x-1/2 items-center gap-2 rounded-xl border border-[#7aa2ff]/35 bg-[#161922]/95 px-3.5 py-1.5 text-xs font-semibold text-[#e7e9f0] shadow-lg backdrop-blur"
          dir="rtl"
        >
          <FileCode2 className="h-3.5 w-3.5 text-[#7aa2ff]" />
          <span>عرض لقطة سبورة محفوظة (للقراءة فقط)</span>
        </div>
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
          />

          <MediaPanel
            adapter={mediaAdapter}
            participants={mediaParticipants}
            isTeacher={effectiveRole === 'teacher'}
            canUseAudio={perms.micAllowed}
            canUseCamera={perms.camAllowed}
            canShareScreen={perms.screenAllowed}
            overallQuality={overallQuality}
            open={mediaPanelOpen}
            onOpenChange={setMediaPanelOpen}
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
