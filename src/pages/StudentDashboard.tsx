import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Eye,
  FileCode2,
  GraduationCap,
  KeyRound,
  Lock,
  LogIn,
  MessageCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Trash2,
  Users,
  XCircle
} from 'lucide-react';
import { RoleGuard } from '../components/RoleGuard';
import { StudentAssignmentsTab } from '../components/StudentAssignmentsTab';
import { WeeklyCalendarTab } from '../components/WeeklyCalendarTab';
import { toast } from '../core/dom';
import { callGeminiAssist } from '../features/ai-studio';
import { isMissingAssessmentTablesError } from '../lib/assessment-helpers';
import {
  attendanceStateLabel,
  confirmScheduleConflicts,
  computeDurationMinutes,
  countRollingWeekItems,
  findScheduleConflicts,
  normalizeGroupScheduleSlots,
  participantAttendanceState,
  computeStudentQuizAverage,
  copyToClipboard,
  downloadSnapshotNboard,
  evaluatePollScore,
  formatGroupPricingSummary,
  formatGroupScheduleSlots,
  getEffectiveGroupPaymentModes,
  isMissingCouponsTableError,
  parseCouponRequiredError,
  sessionStatusText,
  translateCouponError
} from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import { levelTitle, localTitles, normalizeTitles } from '../lib/gamification.js';
import { levelFor } from '../components/RoomPoints';
import { buildTeacherWhatsAppMessage, buildWhatsAppUrl } from '../lib/whatsapp';
import { navigate } from '../router';
import { translateSupabaseAuthError, useAuth } from '../state/auth';
import type {
  BoardSnapshotRow,
  ChatMessageRow,
  CouponRedemptionRow,
  EngagementLogRow,
  GroupMemberRow,
  GroupRow,
  PaymentPlanType,
  PollResponseRow,
  PollRow,
  ProfileRow,
  RegistrationGroupOption,
  RegistrationTeacherOption,
  SessionParticipantRow,
  SessionRow,
  StudentAccessGrantRow,
  StudentJoinRequestRow
} from '../types/classroom';
import type { AssignmentRow, AssignmentSubmissionRow } from '../types/assessment';

export const StudentDashboard: React.FC = () => {
  const { user, profile, submitStudentOnboarding } = useAuth();

  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [sigmaQ, setSigmaQ] = useState('');
  const [sigmaA, setSigmaA] = useState('');
  const [sigmaBusy, setSigmaBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [memberships, setMemberships] = useState<GroupMemberRow[]>([]);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [teachersById, setTeachersById] = useState<Map<string, ProfileRow>>(new Map());
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [participants, setParticipants] = useState<SessionParticipantRow[]>([]);
  const [snapshots, setSnapshots] = useState<BoardSnapshotRow[]>([]);
  const [polls, setPolls] = useState<PollRow[]>([]);
  const [pollResponses, setPollResponses] = useState<PollResponseRow[]>([]);
  const [engagementLogs, setEngagementLogs] = useState<EngagementLogRow[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageRow[]>([]);

  const [studentTab, setStudentTab] = useState<'overview' | 'assignments' | 'calendar'>('overview');
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [assignmentSubmissions, setAssignmentSubmissions] = useState<AssignmentSubmissionRow[]>([]);
  const [assessmentsSchemaMissing, setAssessmentsSchemaMissing] = useState(false);

  const [directory, setDirectory] = useState<RegistrationTeacherOption[]>([]);
  const [joinRequests, setJoinRequests] = useState<StudentJoinRequestRow[]>([]);
  const [browseTeacherId, setBrowseTeacherId] = useState('');
  const [browseGroupId, setBrowseGroupId] = useState('');
  const [browsePaymentPlan, setBrowsePaymentPlan] = useState<PaymentPlanType>('bundle');
  const [browseNote, setBrowseNote] = useState('');
  const [submittingJoinRequest, setSubmittingJoinRequest] = useState(false);
  const [busyCancelReqId, setBusyCancelReqId] = useState<string | null>(null);

  const [inviteCode, setInviteCode] = useState('');
  const [joiningGroup, setJoiningGroup] = useState(false);

  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [joiningSessionCode, setJoiningSessionCode] = useState<string | null>(null);

  // Coupons & Access Grants
  const [accessGrants, setAccessGrants] = useState<StudentAccessGrantRow[]>([]);
  const [couponRedemptions, setCouponRedemptions] = useState<CouponRedemptionRow[]>([]);
  const [redeemedCouponsMeta, setRedeemedCouponsMeta] = useState<
    Map<string, { id: string; code: string; title: string; discount_type: string; discount_value: number }>
  >(new Map());
  const [couponsSchemaReady, setCouponsSchemaReady] = useState(true);
  const [couponCodeInput, setCouponCodeInput] = useState('');
  const [couponTargetChoice, setCouponTargetChoice] = useState('');
  const [redeemingCoupon, setRedeemingCoupon] = useState(false);

  // Inline gate when joining a coupon-required group or session
  const [pendingCouponGate, setPendingCouponGate] = useState<{
    targetType: 'group' | 'session';
    targetId: string;
    targetTitle: string;
    retryAction:
      | { type: 'invite'; code: string }
      | { type: 'session'; roomCode: string }
      | { type: 'browse'; teacherId: string; groupId: string };
  } | null>(null);
  const [gateCouponCode, setGateCouponCode] = useState('');
  const [redeemingGateCoupon, setRedeemingGateCoupon] = useState(false);
  const [joiningPerSessionInGate, setJoiningPerSessionInGate] = useState(false);

  const loadData = useCallback(
    async (silent = false) => {
      if (!supabase || !user) return;
      if (silent) setRefreshing(true);
      else setLoading(true);

      try {
        const [
          { data: memData, error: memErr },
          { data: grpData, error: grpErr },
          { data: sessData, error: sessErr },
          { data: partData, error: partErr },
          { data: snapData },
          { data: pollData },
          { data: respData },
          { data: engData },
          { data: chatData },
          { data: reqData },
          { data: dirData },
          { data: grantData, error: grantErr },
          { data: redempData, error: redempErr },
          { data: assignData, error: assignErr },
          { data: assignSubData, error: assignSubErr }
        ] = await Promise.all([
          supabase
            .from('group_members')
            .select('*')
            .eq('student_id', user.id)
            .order('joined_at', { ascending: false }),
          supabase.from('groups').select('*').order('created_at', { ascending: false }),
          supabase.from('sessions').select('*').order('created_at', { ascending: false }),
          supabase
            .from('session_participants')
            .select('*')
            .eq('user_id', user.id)
            .order('joined_at', { ascending: false }),
          supabase.from('board_snapshots').select('*').order('created_at', { ascending: false }),
          supabase.from('polls').select('*').order('created_at', { ascending: false }),
          supabase
            .from('poll_responses')
            .select('*')
            .eq('student_id', user.id)
            .order('created_at', { ascending: false }),
          supabase.from('engagement_logs').select('*').eq('student_id', user.id),
          supabase.from('chat_messages').select('*').eq('sender_id', user.id),
          supabase
            .from('student_join_requests')
            .select('*')
            .eq('student_id', user.id)
            .order('created_at', { ascending: false }),
          supabase.rpc('get_registration_directory'),
          supabase
            .from('student_access_grants')
            .select('*')
            .eq('student_id', user.id)
            .order('granted_at', { ascending: false }),
          supabase
            .from('coupon_redemptions')
            .select('*')
            .eq('student_id', user.id)
            .order('redeemed_at', { ascending: false }),
          supabase.from('assignments').select('*').order('created_at', { ascending: false }),
          supabase
            .from('assignment_submissions')
            .select('*')
            .eq('student_id', user.id)
            .order('submitted_at', { ascending: false })
        ]);

        if (memErr) throw memErr;
        if (grpErr) throw grpErr;
        if (sessErr) throw sessErr;
        if (partErr) throw partErr;

        const grpList = (grpData || []) as GroupRow[];
        const sessList = (sessData || []) as SessionRow[];

        const teacherIds = Array.from(
          new Set([
            ...grpList.map((g) => g.teacher_id),
            ...sessList.map((s) => s.teacher_id)
          ])
        ).filter(Boolean);

        let teacherMap = new Map<string, ProfileRow>();
        if (teacherIds.length) {
          const { data: profData } = await supabase
            .from('profiles')
            .select('*')
            .in('id', teacherIds);
          if (profData) {
            teacherMap = new Map((profData as ProfileRow[]).map((p) => [p.id, p]));
          }
        }

        const dirList = Array.isArray(dirData)
          ? (dirData as RegistrationTeacherOption[]).map((t) => ({
              ...t,
              groups: Array.isArray(t.groups) ? t.groups : []
            }))
          : [];

        if (isMissingCouponsTableError(grantErr) || isMissingCouponsTableError(redempErr)) {
          setCouponsSchemaReady(false);
          setAccessGrants([]);
          setCouponRedemptions([]);
          setRedeemedCouponsMeta(new Map());
        } else {
          setCouponsSchemaReady(true);
          const grantsList = (grantData || []) as StudentAccessGrantRow[];
          const redempList = (redempData || []) as CouponRedemptionRow[];
          setAccessGrants(grantsList);
          setCouponRedemptions(redempList);

          const couponIds = Array.from(
            new Set([
              ...redempList.map((r) => r.coupon_id),
              ...grantsList.map((g) => g.coupon_id).filter((id): id is string => Boolean(id))
            ])
          );
          if (couponIds.length > 0) {
            const { data: cMeta } = await supabase
              .from('coupons')
              .select('id, code, title, discount_type, discount_value')
              .in('id', couponIds);
            if (cMeta) {
              setRedeemedCouponsMeta(new Map(cMeta.map((c: any) => [c.id, c])));
            }
          } else {
            setRedeemedCouponsMeta(new Map());
          }
        }

        setMemberships((memData || []) as GroupMemberRow[]);
        setGroups(grpList);
        setTeachersById(teacherMap);
        setSessions(sessList);
        setParticipants((partData || []) as SessionParticipantRow[]);
        setSnapshots((snapData || []) as BoardSnapshotRow[]);
        setPolls((pollData || []) as PollRow[]);
        setPollResponses((respData || []) as PollResponseRow[]);
        setEngagementLogs((engData || []) as EngagementLogRow[]);
        setChatMessages((chatData || []) as ChatMessageRow[]);
        setJoinRequests((reqData || []) as StudentJoinRequestRow[]);
        setDirectory(dirList);

        if (isMissingAssessmentTablesError(assignErr) || isMissingAssessmentTablesError(assignSubErr)) {
          setAssessmentsSchemaMissing(true);
          setAssignments([]);
          setAssignmentSubmissions([]);
        } else {
          setAssessmentsSchemaMissing(false);
          setAssignments((assignData || []) as AssignmentRow[]);
          setAssignmentSubmissions((assignSubData || []) as AssignmentSubmissionRow[]);
        }
      } catch (err: any) {
        toast(err?.message || 'تعذر تحميل بيانات الطالب', 'err');
      } finally {
        setHasLoaded(true);
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user]
  );

  useEffect(() => {
    if (user && profile?.role === 'student' && profile.account_status === 'approved') {
      void loadData(false);
    }
  }, [loadData, profile?.account_status, profile?.role, user]);

  const joinedGroupIds = useMemo(() => new Set(memberships.map((m) => m.group_id)), [memberships]);

  const joinedGroups = useMemo(
    () => groups.filter((g) => joinedGroupIds.has(g.id)),
    [groups, joinedGroupIds]
  );
  const distinctTeachersCount = useMemo(() => {
    const ids = new Set(joinedGroups.map((g) => g.teacher_id));
    return ids.size;
  }, [joinedGroups]);
  const totalPoints = useMemo(
    () => assignmentSubmissions.reduce((acc, s) => acc + (Number(s.total_score) || 0), 0),
    [assignmentSubmissions]
  );
  const [livePoints, setLivePoints] = useState<{total:number;titles:string[]}|null>(null);
  useEffect(() => {
    if (!supabase || !user) return;
    void supabase.rpc('get_my_gamification').then(({data}) => {
      if (data) { const d=data as any; setLivePoints({total:Number(d.total_points??0), titles:normalizeTitles(d.level_titles??localTitles())}); }
    }, () => {});
  }, [user]);
  const pendingAssignments = useMemo(() => {
    const done = new Set(assignmentSubmissions.map((s) => s.assignment_id));
    return assignments.filter((a) => !done.has(a.id));
  }, [assignments, assignmentSubmissions]);

  const directoryByTeacherId = useMemo(
    () => new Map(directory.map((t) => [t.teacher_id, t])),
    [directory]
  );

  const directoryGroupById = useMemo(() => {
    const map = new Map<string, { group: RegistrationGroupOption; teacher: RegistrationTeacherOption }>();
    for (const t of directory) {
      for (const g of t.groups) {
        map.set(g.id, { group: g, teacher: t });
      }
    }
    return map;
  }, [directory]);

  const selectedBrowseTeacher = useMemo(
    () => directoryByTeacherId.get(browseTeacherId) || null,
    [browseTeacherId, directoryByTeacherId]
  );

  const browseTeacherGroups = selectedBrowseTeacher?.groups || [];
  const selectedBrowseGroup = useMemo(
    () => browseTeacherGroups.find((g) => g.id === browseGroupId) || null,
    [browseGroupId, browseTeacherGroups]
  );

  useEffect(() => {
    if (!selectedBrowseGroup) return;
    const modes = getEffectiveGroupPaymentModes(selectedBrowseGroup);
    if (!modes.allowBundle && modes.allowPerSession) {
      setBrowsePaymentPlan('per_session');
    } else {
      setBrowsePaymentPlan('bundle');
    }
  }, [selectedBrowseGroup]);

  const activeGroupGrantById = useMemo(() => {
    const map = new Map<string, StudentAccessGrantRow>();
    for (const g of accessGrants) {
      if (g.target_type === 'group') {
        map.set(g.target_id, g);
      }
    }
    return map;
  }, [accessGrants]);

  const grantedGroupIds = useMemo(
    () =>
      new Set(
        accessGrants
          .filter(
            (g) =>
              g.target_type === 'group' &&
              (g.remaining_sessions == null || g.remaining_sessions > 0)
          )
          .map((g) => g.target_id)
      ),
    [accessGrants]
  );
  const grantedSessionIds = useMemo(
    () =>
      new Set(
        accessGrants
          .filter(
            (g) =>
              g.target_type === 'session' &&
              (g.remaining_sessions == null || g.remaining_sessions > 0)
          )
          .map((g) => g.target_id)
      ),
    [accessGrants]
  );

  const handleBrowseTeacherChange = (tid: string) => {
    setBrowseTeacherId(tid);
    const t = directoryByTeacherId.get(tid);
    const firstAvailable = t?.groups.find(
      (g) => !joinedGroupIds.has(g.id) && !g.is_full && g.is_open_for_join !== false
    );
    setBrowseGroupId(firstAvailable?.id || t?.groups?.[0]?.id || '');
  };

  const handleSubmitJoinTeacherGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!browseTeacherId || !browseGroupId) {
      toast('اختر المعلم والمجموعة أولاً', 'err');
      return;
    }
    if (joinedGroupIds.has(browseGroupId)) {
      toast('أنت مسجل بالفعل في هذه المجموعة', 'info');
      return;
    }
    if (selectedBrowseGroup) {
      const conflicts = findScheduleConflicts(normalizeGroupScheduleSlots(selectedBrowseGroup), joinedGroups);
      if (!confirmScheduleConflicts(conflicts, `مواعيد مجموعة «${selectedBrowseGroup.name}» بتتعارض مع مجموعاتك الحالية:`)) return;
    }

    if (
      browsePaymentPlan === 'bundle' &&
      selectedBrowseGroup?.requires_coupon &&
      !grantedGroupIds.has(browseGroupId)
    ) {
      setGateCouponCode('');
      setPendingCouponGate({
        targetType: 'group',
        targetId: browseGroupId,
        targetTitle: selectedBrowseGroup.name,
        retryAction: { type: 'browse', teacherId: browseTeacherId, groupId: browseGroupId }
      });
      toast('لاشتراك الباقة المجمعة، فعّل كوبون الباقة أولاً أو اختر الدفع حصة بحصة', 'info');
      return;
    }

    setSubmittingJoinRequest(true);
    const res = await submitStudentOnboarding({
      teacherId: browseTeacherId,
      groupId: browseGroupId,
      studentNote: browseNote.trim() || null,
      paymentPlan: browsePaymentPlan
    });
    setSubmittingJoinRequest(false);

    if (res.error) {
      const parsed = parseCouponRequiredError(res.error);
      if (parsed.required && parsed.targetType && parsed.targetId) {
        setGateCouponCode('');
        setPendingCouponGate({
          targetType: parsed.targetType,
          targetId: parsed.targetId,
          targetTitle: parsed.targetTitle || selectedBrowseGroup?.name || 'المجموعة',
          retryAction: { type: 'browse', teacherId: browseTeacherId, groupId: browseGroupId }
        });
        toast('هذه المجموعة تتطلب تفعيل كوبون اشتراك أولاً', 'info');
        return;
      }
      toast(res.error, 'err');
      return;
    }
    setBrowseNote('');
    if (res.autoApproved) {
      toast(`تم اشتراكك وانضمامك مباشرة إلى مجموعة «${res.groupName || ''}»!`, 'ok');
    } else {
      toast('تم إرسال طلب الانضمام للمعلم — يمكنك تأكيده عبر واتساب من قائمة الطلبات أدناه.', 'ok');
    }
    await loadData(true);
  };

  const handleCancelPendingRequest = async (reqId: string) => {
    if (!supabase || !user) return;
    setBusyCancelReqId(reqId);
    const { error } = await supabase
      .from('student_join_requests')
      .delete()
      .eq('id', reqId)
      .eq('student_id', user.id);
    setBusyCancelReqId(null);
    if (error) {
      toast(error.message || 'تعذر إلغاء الطلب', 'err');
      return;
    }
    toast('تم إلغاء طلب الانضمام', 'ok');
    await loadData(true);
  };

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const sessionMap = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const participantBySession = useMemo(
    () => new Map(participants.map((p) => [p.session_id, p])),
    [participants]
  );
  const pollMap = useMemo(() => new Map(polls.map((p) => [p.id, p])), [polls]);

  const membershipJoinedAtByGroup = useMemo(
    () => new Map(memberships.map((m) => [m.group_id, m.joined_at])),
    [memberships]
  );

  const upcomingOrLiveSessions = useMemo(() => {
    const now = Date.now();
    const horizon = now + 14 * 24 * 60 * 60 * 1000;
    return sessions
      .filter((s) => {
        if (s.status === 'live') return true;
        if (s.status !== 'scheduled') return false;
        const t = new Date(s.scheduled_at || s.created_at).getTime();
        return Number.isFinite(t) && t >= now - 2 * 60 * 60 * 1000 && t <= horizon;
      })
      .sort((a, b) => {
        if (a.status === 'live' && b.status !== 'live') return -1;
        if (b.status === 'live' && a.status !== 'live') return 1;
        const ta = new Date(a.started_at || a.scheduled_at || a.created_at).getTime();
        const tb = new Date(b.started_at || b.scheduled_at || b.created_at).getTime();
        return ta - tb;
      });
  }, [sessions]);

  const attendedParticipants = useMemo(
    () => participants.filter((p) => p.status === 'admitted'),
    [participants]
  );

  const attendedSessionIds = useMemo(
    () => new Set(attendedParticipants.map((p) => p.session_id)),
    [attendedParticipants]
  );

  const totalMinutes = useMemo(
    () => attendedParticipants.reduce((acc, p) => acc + computeDurationMinutes(p), 0),
    [attendedParticipants]
  );

  const interactionsBySession = useMemo(() => {
    const map = new Map<string, number>();
    for (const log of engagementLogs) {
      map.set(log.session_id, (map.get(log.session_id) || 0) + 1);
    }
    for (const msg of chatMessages) {
      map.set(msg.session_id, (map.get(msg.session_id) || 0) + 1);
    }
    for (const resp of pollResponses) {
      const p = pollMap.get(resp.poll_id);
      if (p) map.set(p.session_id, (map.get(p.session_id) || 0) + 1);
    }
    return map;
  }, [engagementLogs, chatMessages, pollResponses, pollMap]);

  const quizSummary = useMemo(
    () => computeStudentQuizAverage(attendedSessionIds, polls, pollResponses),
    [attendedSessionIds, polls, pollResponses]
  );

  const latestSnapshotsBySession = useMemo(() => {
    const seen = new Set<string>();
    const list: BoardSnapshotRow[] = [];
    for (const snap of snapshots) {
      if (seen.has(snap.session_id)) continue;
      seen.add(snap.session_id);
      list.push(snap);
    }
    return list;
  }, [snapshots]);

  const handleJoinGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const clean = inviteCode.trim().toUpperCase();
    if (!clean) {
      toast('أدخل كود دعوة المجموعة أولاً', 'err');
      return;
    }

    setJoiningGroup(true);
    try {
      // Schedule-conflict warning before joining (continue/cancel).
      let validated: any = null;
      try {
        const { data: vData } = await supabase.rpc('validate_group_code', { p_invite_code: clean });
        const vRow: any = Array.isArray(vData) ? vData[0] : vData;
        if (vRow?.valid) validated = vRow;
        if (vRow?.valid) {
          const targetSlots = normalizeGroupScheduleSlots({
            schedule_slots: vRow.schedule_slots,
            schedule_days: vRow.schedule_days,
            schedule_time: vRow.schedule_time,
            session_duration_minutes: vRow.session_duration_minutes
          });
          const conflicts = findScheduleConflicts(targetSlots, joinedGroups);
          if (!confirmScheduleConflicts(conflicts, `مواعيد مجموعة «${vRow.group_name || ''}» بتتعارض مع مجموعاتك الحالية:`)) {
            setJoiningGroup(false);
            return;
          }
        }
      } catch { /* validation unavailable: join RPC still validates the code */ }
      const { error } = await supabase.rpc('join_group_by_invite_code', {
        p_invite_code: clean
      });
      if (error) throw error;
      toast(validated?.auto_approve === false
        ? 'طلبك وصل للمستر ومستني موافقته — هتلاقي رسالة واتساب جاهزة تحت في طلباتك'
        : 'تم انضمامك إلى المجموعة بنجاح', 'ok');
      setInviteCode('');
      await loadData(true);
    } catch (err: any) {
      const msg = String(err?.message || '');
      const parsed = parseCouponRequiredError(msg);
      if (parsed.required && parsed.targetType && parsed.targetId) {
        setGateCouponCode('');
        setPendingCouponGate({
          targetType: parsed.targetType,
          targetId: parsed.targetId,
          targetTitle: parsed.targetTitle || 'المجموعة',
          retryAction: { type: 'invite', code: clean }
        });
        toast('تتطلب هذه المجموعة إدخال كوبون الدفع أو الاشتراك أولاً', 'info');
      } else if (msg.includes('Invalid group invite code')) {
        toast('كود دعوة المجموعة غير صحيح', 'err');
      } else {
        toast(translateSupabaseAuthError(err), 'err');
      }
    } finally {
      setJoiningGroup(false);
    }
  };

  const handleJoinSession = async (rawCode: string) => {
    if (!supabase) return;
    const clean = rawCode.trim().toUpperCase();
    if (!clean) {
      toast('أدخل كود الحصة أولاً', 'err');
      return;
    }

    const known = sessions.find((s) => s.room_code?.toUpperCase() === clean);
    if (known && known.status === 'scheduled' && known.scheduled_at) {
      const start = new Date(known.scheduled_at).getTime();
      if (Number.isFinite(start) && start - Date.now() > 15 * 60 * 1000) {
        toast(`الحصة دي لسه ما بدأتش — موعدها ${new Date(start).toLocaleString('ar-EG')}، والدخول بيفتح قبلها بـ 15 دقيقة.`, 'info');
        return;
      }
    }
    setJoiningSessionCode(clean);
    try {
      const { data, error } = await supabase.rpc('join_session_by_room_code', {
        p_room_code: clean
      });
      if (error) throw error;
      if (data?.status === 'waiting') {
        toast('تم إرسالك لغرفة الانتظار — جارٍ فتح الحصة', 'ok');
      } else {
        toast('جارٍ الدخول إلى غرفة الحصة…', 'ok');
      }
      navigate(`/room/${encodeURIComponent(clean)}`);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('PRE_QUIZ_REQUIRED:')) {
        toast('تتطلب هذه الحصة اجتياز اختبار مصغر قبل دخول غرفة الانتظار', 'info');
        navigate(`/room/${encodeURIComponent(clean)}`);
        return;
      }
      const parsed = parseCouponRequiredError(msg);
      if (parsed.required && parsed.targetType && parsed.targetId) {
        setGateCouponCode('');
        setPendingCouponGate({
          targetType: parsed.targetType,
          targetId: parsed.targetId,
          targetTitle: parsed.targetTitle || clean,
          retryAction: { type: 'session', roomCode: clean }
        });
        toast('تتطلب هذه الحصة تفعيل كوبون اشتراك أولاً', 'info');
      } else if (msg.includes('Session room code not found')) {
        toast('كود الحصة غير موجود', 'err');
      } else if (msg.includes('already ended')) {
        toast('انتهت هذه الحصة بالفعل', 'err');
      } else if (msg.includes('not enrolled')) {
        toast('هذه الحصة مخصصة لمجموعة غير مسجل بها', 'err');
      } else if (msg.includes('not permitted')) {
        toast('غير مسموح لك بدخول هذه الحصة', 'err');
      } else {
        toast(msg || 'تعذر الانضمام إلى الحصة', 'err');
      }
    } finally {
      setJoiningSessionCode(null);
    }
  };

  const handleRedeemCouponStandalone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const code = couponCodeInput.trim().toUpperCase();
    if (code.length < 3) {
      toast('أدخل كود الكوبون أولاً (3 أحرف على الأقل)', 'err');
      return;
    }

    let targetType: 'group' | 'session' | null = null;
    let targetId: string | null = null;
    if (couponTargetChoice.startsWith('group:')) {
      targetType = 'group';
      targetId = couponTargetChoice.slice('group:'.length);
    } else if (couponTargetChoice.startsWith('session:')) {
      targetType = 'session';
      targetId = couponTargetChoice.slice('session:'.length);
    }

    setRedeemingCoupon(true);
    let rpcRes = await supabase.rpc('redeem_payment_coupon', {
      p_code: code,
      p_target_type: targetType,
      p_target_id: targetId,
      p_plan_type: targetType === 'session' ? 'session' : 'bundle'
    });
    if (
      rpcRes.error &&
      String(rpcRes.error.message || '').toLowerCase().includes('p_plan_type')
    ) {
      rpcRes = await supabase.rpc('redeem_payment_coupon', {
        p_code: code,
        p_target_type: targetType,
        p_target_id: targetId
      });
    }
    const { data, error } = rpcRes;
    setRedeemingCoupon(false);

    if (error) {
      toast(translateCouponError(error.message), 'err');
      return;
    }

    const res = (data || {}) as {
      already_redeemed?: boolean;
      partial_pending?: boolean;
      amount_remaining?: number;
      target_title?: string;
      final_price?: number;
      discount_applied?: number;
      total_sessions?: number | null;
      granted_sessions?: number | null;
    };
    if (res.partial_pending) {
      toast(
        `اتسجلت دفعة جزئية لـ «${res.target_title || ''}» — لسه باقي ${res.amount_remaining ?? res.final_price ?? ''} ج.م، والوصول هيتفتح لما تكمل الباقي بكوبون تاني أو المستر يؤكد استلامه`,
        'info'
      );
    } else if (res.already_redeemed) {
      toast(`الكوبون مفعّل مسبقاً لـ «${res.target_title || 'الهدف'}»`, 'info');
    } else {
      const sessions = res.total_sessions ?? res.granted_sessions;
      const sessionsNote =
        typeof sessions === 'number' && sessions > 0 ? ` · رصيد ${sessions} حصص` : '';
      toast(`تم تفعيل الكوبون بنجاح لـ «${res.target_title || ''}» (وصول كامل)${sessionsNote}`, 'ok');
    }
    setCouponCodeInput('');
    setCouponTargetChoice('');
    await loadData(true);
  };

  const handleRedeemGateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !pendingCouponGate) return;
    const code = gateCouponCode.trim().toUpperCase();
    if (code.length < 3) {
      toast('أدخل كود الكوبون أولاً', 'err');
      return;
    }

    setRedeemingGateCoupon(true);
    let rpcRes = await supabase.rpc('redeem_payment_coupon', {
      p_code: code,
      p_target_type: pendingCouponGate.targetType,
      p_target_id: pendingCouponGate.targetId,
      p_plan_type: pendingCouponGate.targetType === 'session' ? 'session' : 'bundle'
    });
    if (
      rpcRes.error &&
      String(rpcRes.error.message || '').toLowerCase().includes('p_plan_type')
    ) {
      rpcRes = await supabase.rpc('redeem_payment_coupon', {
        p_code: code,
        p_target_type: pendingCouponGate.targetType,
        p_target_id: pendingCouponGate.targetId
      });
    }
    const { data: gateData, error } = rpcRes;
    setRedeemingGateCoupon(false);

    if (error) {
      toast(translateCouponError(error.message), 'err');
      return;
    }
    const gateRes = (gateData || {}) as { partial_pending?: boolean; amount_remaining?: number };
    if (gateRes.partial_pending) {
      toast(
        `اتسجلت دفعة جزئية — لسه باقي ${gateRes.amount_remaining ?? ''} ج.م، والوصول هيتفتح لما تكمل الباقي بكوبون تاني أو المستر يؤكد استلامه`,
        'info'
      );
      setGateCouponCode('');
      await loadData(true);
      return;
    }

    const retry = pendingCouponGate.retryAction;
    setPendingCouponGate(null);
    setGateCouponCode('');
    toast('تم تفعيل الكوبون وفتح الصلاحية بنجاح!', 'ok');
    await loadData(true);

    if (retry.type === 'session') {
      await handleJoinSession(retry.roomCode);
    } else if (retry.type === 'invite') {
      let joinRes = await supabase.rpc('join_group_by_invite_code', {
        p_invite_code: retry.code,
        p_payment_plan: 'bundle'
      });
      if (
        joinRes.error &&
        String(joinRes.error.message || '').toLowerCase().includes('p_payment_plan')
      ) {
        joinRes = await supabase.rpc('join_group_by_invite_code', {
          p_invite_code: retry.code
        });
      }
      if (!joinRes.error) {
        setInviteCode('');
        await loadData(true);
      }
    } else if (retry.type === 'browse') {
      const sub = await submitStudentOnboarding({
        teacherId: retry.teacherId,
        groupId: retry.groupId,
        studentNote: browseNote.trim() || null,
        paymentPlan: 'bundle'
      });
      if (!sub.error) {
        setBrowseNote('');
        await loadData(true);
      }
    }
  };

  const handleJoinPerSessionFromGate = async () => {
    if (!supabase || !pendingCouponGate || pendingCouponGate.targetType !== 'group') return;
    const retry = pendingCouponGate.retryAction;
    setJoiningPerSessionInGate(true);
    try {
      if (retry.type === 'invite') {
        const { error } = await supabase.rpc('join_group_by_invite_code', {
          p_invite_code: retry.code,
          p_payment_plan: 'per_session'
        });
        if (error) throw error;
        setInviteCode('');
        setPendingCouponGate(null);
        toast('تم انضمامك للمجموعة بنظام الدفع حصة بحصة', 'ok');
        await loadData(true);
      } else if (retry.type === 'browse') {
        const res = await submitStudentOnboarding({
          teacherId: retry.teacherId,
          groupId: retry.groupId,
          studentNote: browseNote.trim() || null,
          paymentPlan: 'per_session'
        });
        if (res.error) throw new Error(res.error);
        setBrowseNote('');
        setPendingCouponGate(null);
        toast(
          res.autoApproved
            ? `تم اشتراكك بنظام حصة بحصة في «${res.groupName || ''}»`
            : 'تم إرسال طلب الانضمام بنظام حصة بحصة',
          'ok'
        );
        await loadData(true);
      }
    } catch (err: any) {
      toast(translateCouponError(err?.message) || err?.message || 'تعذر الاشتراك حصة بحصة', 'err');
    } finally {
      setJoiningPerSessionInGate(false);
    }
  };

  const handleAskSigma = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = sigmaQ.trim();
    if (!q || sigmaBusy) return;
    setSigmaBusy(true); setSigmaA('');
    try {
      const data = await callGeminiAssist({ mode: 'analyze', prompt: `اشرح للطالب ببساطة وبالمصري: ${q}` });
      setSigmaA(String(data?.markdown || data?.text || 'سيجما (Σ) ما ردش المرة دي — جرّب تاني.'));
    } catch {
      setSigmaA('معلش، اسأل سيجما (Σ) مش متاح دلوقتي — جرّب تاني بعد شوية.');
    } finally { setSigmaBusy(false); }
  };

  return (
    <RoleGuard requiredRole="student">
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] nb-starfield bg-[#050A18] px-4 py-8 text-[#F4F7FF] sm:px-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* Header */}
          <div className="nb-card nb-starfield relative flex flex-col gap-4 overflow-hidden p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
            <div>
              <div className="text-xs font-bold tracking-wide text-[#38BDF8]">مساحتي · رحلة البطل في مدار الفيزياء</div>
              <h1 className="mt-2 text-3xl font-black text-[#F4F7FF] sm:text-4xl" style={{ fontFamily: "'Cairo', sans-serif" }}>
                أهلاً يا {profile?.full_name || 'بطل'}
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-6 text-[#A8B6D8]">
                حصتك الجاية ومهمة النهاردة وتقدّمك — كل رحلتك في مكان واحد. يلا نكمل يا بطل!
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadData(true)}
              disabled={refreshing || loading}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-[#38BDF8]/20 bg-[#050A18] px-4 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/50 disabled:opacity-50 cursor-pointer self-start sm:self-auto"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-[#2E7CF6]' : 'text-[#A8B6D8]'}`} />
              <span>تحديث</span>
            </button>
          </div>

          {/* Quick Join Forms */}
          <div className="grid gap-4 lg:grid-cols-2">
            <form
              onSubmit={handleJoinGroup}
              className="nb-card p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                <KeyRound className="h-4 w-4 text-[#2E7CF6]" />
                <span>معاك كود مجموعة؟ ادخل على طول</span>
              </div>
              <p className="text-xs text-[#A8B6D8]">حط كود الدعوة اللي المستر بعتهولك وهتنضم لمجموعتك في ثواني.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  dir="ltr"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder="GRP-XXXXXX"
                  className="nb-tabular h-10 flex-1 rounded-xl border border-white/10 bg-[#050A18] px-3.5 font-mono text-sm uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={joiningGroup}
                  className="nb-btn-primary h-10 px-5 text-xs disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {joiningGroup ? 'جارٍ الانضمام…' : 'انضمام للمجموعة'}
                </button>
              </div>
            </form>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleJoinSession(roomCodeInput);
              }}
              className="nb-card p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                <LogIn className="h-4 w-4 text-[#34D399]" />
                <span>حصتك بدأت؟ ادخل بكود الغرفة</span>
              </div>
              <p className="text-xs text-[#A8B6D8]">حط كود الحصة وادخل السبورة والبث مباشرة من غير ما تستنى.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  dir="ltr"
                  value={roomCodeInput}
                  onChange={(e) => setRoomCodeInput(e.target.value)}
                  placeholder="ROOM-XXXXXX"
                  className="nb-tabular h-10 flex-1 rounded-xl border border-white/10 bg-[#050A18] px-3.5 font-mono text-sm uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#34D399] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={joiningSessionCode !== null}
                  className="nb-btn-primary h-10 px-5 text-xs disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {joiningSessionCode ? 'جارٍ الدخول…' : 'دخول الحصة'}
                </button>
              </div>
            </form>
          </div>

          {/* Coupon Redemption Modal / Gate when joining a coupon-required item */}
          {pendingCouponGate && (() => {
            const gateGroup =
              pendingCouponGate.targetType === 'group'
                ? directoryGroupById.get(pendingCouponGate.targetId)?.group ||
                  groupMap.get(pendingCouponGate.targetId) ||
                  null
                : null;
            const gateModes = gateGroup ? getEffectiveGroupPaymentModes(gateGroup) : null;
            const canPickPerSessionInGate =
              pendingCouponGate.targetType === 'group' &&
              pendingCouponGate.retryAction.type !== 'session' &&
              (gateModes ? gateModes.allowPerSession : true);

            return (
              <section className="rounded-2xl border border-[#FBBF24]/40 bg-[#0A1226] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold text-[#FBBF24]">
                    <Lock className="h-4 w-4" />
                    <span>
                      اشتراكي وباقتي — فعّل كودك عشان تدخل {pendingCouponGate.targetType === 'group' ? 'المجموعة' : 'الحصة'}:{' '}
                      «{pendingCouponGate.targetTitle}»
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingCouponGate(null)}
                    className="text-xs font-semibold text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
                <p className="text-xs text-[#A8B6D8]">
                  {pendingCouponGate.targetType === 'group'
                    ? 'حط كود الباقة اللي المستر بعتهولك، أو ادخل حصة بحصة وفعّل كل حصة وقت حضورها.'
                    : 'حط الكود اللي المستر بعتهولك وهتدخل حصتك على طول.'}
                </p>
                <form onSubmit={handleRedeemGateCoupon} className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    dir="ltr"
                    value={gateCouponCode}
                    onChange={(e) => setGateCouponCode(e.target.value)}
                    placeholder="NB-XXXXXXXX"
                    className="nb-tabular h-10 flex-1 rounded-xl border border-white/10 bg-[#050A18] px-3.5 font-mono text-sm uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#FBBF24] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={redeemingGateCoupon}
                    className="h-10 rounded-xl bg-[#FBBF24] px-5 text-xs font-bold text-[#2A1D05] hover:brightness-110 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {redeemingGateCoupon ? 'جارٍ التفعيل…' : 'تفعيل الباقة والدخول'}
                  </button>
                  {canPickPerSessionInGate && (
                    <button
                      type="button"
                      disabled={joiningPerSessionInGate}
                      onClick={() => void handleJoinPerSessionFromGate()}
                      className="h-10 rounded-xl border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-4 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {joiningPerSessionInGate
                        ? 'جارٍ الاشتراك…'
                        : gateModes?.perSessionPrice
                        ? `أو حصة بحصة (${gateModes.perSessionPrice} ج.م)`
                        : 'أو الاشتراك حصة بحصة'}
                    </button>
                  )}
                </form>
              </section>
            );
          })()}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>مجموعاتي / المعلمون</span>
                <Users className="h-4 w-4 text-[#2E7CF6]" />
              </div>
              <div className="nb-tabular mt-2 text-2xl font-bold text-[#F4F7FF]">
                {hasLoaded ? joinedGroups.length : '—'}
                <span className="text-xs font-normal text-[#A8B6D8]"> · {hasLoaded ? distinctTeachersCount : '—'} معلم</span>
              </div>
            </div>

            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>حصص حضرتها</span>
                <BookOpen className="h-4 w-4 text-[#34D399]" />
              </div>
              <div className="nb-tabular mt-2 text-2xl font-bold text-[#F4F7FF]">{hasLoaded ? attendedParticipants.length : '—'}</div>
            </div>

            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>دقايق حضرتها وذاكرتها</span>
                <Clock className="h-4 w-4 text-[#FBBF24]" />
              </div>
              <div className="nb-tabular mt-2 text-2xl font-bold text-[#F4F7FF]">{hasLoaded ? `${totalMinutes} د` : '—'}</div>
            </div>

            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>مستواك ولقبك · نقطك (XP)</span>
                <Award className="h-4 w-4 text-[#FBBF24]" />
              </div>
              <div className="nb-tabular mt-2 text-base font-bold text-[#F4F7FF] truncate" title={quizSummary.label}>
                {hasLoaded ? (livePoints
                  ? `مستوى ${levelFor(livePoints.total).level} · ${levelTitle(levelFor(livePoints.total).level, livePoints.titles)} · ${livePoints.total} نقطة`
                  : `${totalPoints} نقطة · ${quizSummary.label}`) : '—'}
              </div>
            </div>
          </div>

          {/* Student Dashboard View Switcher */}
          <nav
            aria-label="تبويبات مساحتي"
            className="flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0A1226] p-1.5"
          >
            <button
              type="button"
              onClick={() => setStudentTab('overview')}
              className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                studentTab === 'overview'
                  ? 'bg-[#2E7CF6] text-[#050A18]'
                  : 'text-[#A8B6D8] hover:bg-[#101B36] hover:text-[#F4F7FF]'
              }`}
            >
              <BookOpen className="h-4 w-4 shrink-0" />
              <span>رحلتي وحصصي</span>
            </button>
            <button
              type="button"
              onClick={() => setStudentTab('assignments')}
              className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                studentTab === 'assignments'
                  ? 'bg-[#2E7CF6] text-[#050A18]'
                  : 'text-[#A8B6D8] hover:bg-[#101B36] hover:text-[#F4F7FF]'
              }`}
            >
              <ClipboardList className="h-4 w-4 shrink-0" />
              <span>واجباتي ومهامي</span>
              <span
                className={`font-mono text-[12px] nb-tabular ${
                  studentTab === 'assignments' ? 'text-[#050A18]/80' : 'text-[#7286B3]'
                }`}
              >
                ({hasLoaded ? pendingAssignments.length : '—'})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setStudentTab('calendar')}
              className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                studentTab === 'calendar'
                  ? 'bg-[#2E7CF6] text-[#050A18]'
                  : 'text-[#A8B6D8] hover:bg-[#101B36] hover:text-[#F4F7FF]'
              }`}
            >
              <CalendarDays className="h-4 w-4 shrink-0" />
              <span>جدولي الأسبوعي</span>
              <span
                className={`font-mono text-[12px] nb-tabular ${
                  studentTab === 'calendar' ? 'text-[#050A18]/80' : 'text-[#7286B3]'
                }`}
              >
                ({hasLoaded ? countRollingWeekItems(sessions, groups) : '—'})
              </span>
            </button>
          </nav>

          {studentTab === 'calendar' ? (
            <WeeklyCalendarTab
              mode="student"
              sessions={sessions}
              groups={groups}
              snapshots={snapshots}
              participants={participants}
              teachersById={teachersById}
              onJoinSession={handleJoinSession}
            />
          ) : studentTab === 'assignments' ? (
            <StudentAssignmentsTab
              studentId={user!.id}
              schemaMissing={assessmentsSchemaMissing}
              assignments={assignments}
              submissions={assignmentSubmissions}
              groupsById={groupMap}
              sessionsById={sessionMap}
              teachersById={teachersById}
              onReload={() => loadData(true)}
            />
          ) : (
            <>

          {/* Notifications (derived from real data) + Ask Sigma */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="nb-card p-5 space-y-3">
              <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>تنبيهاتي</h2>
              {!hasLoaded ? <div className="h-16 animate-pulse rounded-xl bg-[#0A1226]" /> : (() => {
                const notes: string[] = [];
                const live = upcomingOrLiveSessions.find((x) => x.status === 'live');
                if (live) notes.push(`حصتك «${live.title}» مباشرة دلوقتي — ادخل على طول!`);
                const scheduledNext = upcomingOrLiveSessions.filter((x) => x.status === 'scheduled' && x.scheduled_at);
                const next = scheduledNext[0];
                if (next?.scheduled_at) {
                  // Nearest first; on a tie (two groups same time) show both.
                  const tied = scheduledNext.filter((x) => x.scheduled_at === next.scheduled_at);
                  if (tied.length > 1) {
                    notes.push(`عندك ${tied.length} حصص في نفس المعاد ${new Date(next.scheduled_at).toLocaleString('ar-EG')}: ${tied.map((x) => `«${x.title}»`).join(' و')} — اختار واحدة تحضرها.`);
                  } else {
                    notes.push(`حصتك الجاية «${next.title}» موعدها ${new Date(next.scheduled_at).toLocaleString('ar-EG')}.`);
                  }
                }
                if (pendingAssignments.length) notes.push(`عندك ${pendingAssignments.length} واجب لسه ما سلّمتوش — افتح تبويب واجباتي.`);
                for (const g of accessGrants) {
                  if (g.remaining_sessions == null) continue;
                  const label = g.target_type === 'group'
                    ? (groupMap.get(g.target_id)?.name || 'مجموعتك')
                    : (sessionMap.get(g.target_id)?.title || 'حصتك');
                  if (g.remaining_sessions <= 0) notes.push(`رصيد باقتك في «${label}» خلص — فعّل كود جديد عشان تكمل.`);
                  else if (g.remaining_sessions === 1) notes.push(`فاضل حصة واحدة بس في رصيد باقتك في «${label}» — جدّد قبل ما تخلص.`);
                  else if (g.remaining_sessions === 2) notes.push(`فاضل حصتين في رصيد باقتك في «${label}».`);
                }
                for (const r of couponRedemptions.filter((x) => x.status === 'pending_partial')) {
                  notes.push(`عندك دفعة جزئية مستنية تكملة ${r.amount_remaining ?? r.final_price} ج.م — كمّلها بكوبون تاني أو كلّم المستر يؤكد استلام الباقي عشان الوصول يتفتح.`);
                }
                for (const r of joinRequests.filter((x) => x.status === 'pending')) notes.push('طلب انضمامك لسه مستني موافقة المستر.');
                return notes.length ? (
                  <ul className="space-y-2 text-xs text-[#A8B6D8]">{notes.map((n, i) => <li key={i} className="rounded-lg border border-white/[0.06] bg-[#050A18] px-3 py-2">{n}</li>)}</ul>
                ) : <p className="text-xs text-[#A8B6D8]">مفيش تنبيهات جديدة دلوقتي — أول ما يبقى فيه حصة أو واجب هيظهر هنا.</p>;
              })()}
            </section>
            <section className="nb-card p-5 space-y-3">
              <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>اسأل سيجما (Σ)</h2>
              <form onSubmit={handleAskSigma} className="flex gap-2">
                <input value={sigmaQ} onChange={(e) => setSigmaQ(e.target.value)} placeholder="اسأل عن أي درس واقف معاك…" className="h-10 flex-1 rounded-xl border border-white/10 bg-[#050A18] px-3.5 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none" />
                <button type="submit" disabled={sigmaBusy || !sigmaQ.trim()} className="nb-btn-primary h-10 px-5 text-xs disabled:opacity-50 cursor-pointer whitespace-nowrap">{sigmaBusy ? 'سيجما (Σ) بيفكر…' : 'اسأل'}</button>
              </form>
              {sigmaA && <div className="whitespace-pre-wrap rounded-xl border border-white/[0.06] bg-[#050A18] px-3 py-2 text-xs leading-6 text-[#C9D6F5]">{sigmaA}</div>}
            </section>
          </div>

          {/* Payment & Subscription Coupons Card */}
          {couponsSchemaReady && (
            <section className="nb-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    <Ticket className="h-5 w-5 text-[#FBBF24]" />
                    <span>اشتراكي وباقتي</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-[#A8B6D8]">
                    معاك كود من المستر؟ فعّله هنا وافتح مجموعتك أو حصتك على طول.
                  </p>
                </div>
                <span className="nb-tabular text-xs font-semibold text-[#34D399]">
                  {hasLoaded ? accessGrants.filter((g) => g.remaining_sessions == null || g.remaining_sessions > 0).length : '—'} وصول مفعّل
                </span>
              </div>

              <form onSubmit={handleRedeemCouponStandalone} className="grid gap-2.5 md:grid-cols-12">
                <div className="md:col-span-5">
                  <input
                    type="text"
                    dir="ltr"
                    value={couponCodeInput}
                    onChange={(e) => setCouponCodeInput(e.target.value)}
                    placeholder="NB-XXXX-XXXX"
                    className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3.5 font-mono text-sm uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#FBBF24] focus:outline-none"
                  />
                </div>
                <div className="md:col-span-4">
                  <select
                    value={couponTargetChoice}
                    onChange={(e) => setCouponTargetChoice(e.target.value)}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#FBBF24] focus:outline-none"
                  >
                    <option value="">تحديد تلقائي حسب الكوبون</option>
                    {joinedGroups.map((g) => (
                      <option key={`group:${g.id}`} value={`group:${g.id}`}>
                        مجموعة: {g.name} ({teachersById.get(g.teacher_id)?.full_name || 'المستر'})
                      </option>
                    ))}
                    {upcomingOrLiveSessions.map((s) => (
                      <option key={`session:${s.id}`} value={`session:${s.id}`}>
                        حصة: {s.title} ({s.room_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-3">
                  <button
                    type="submit"
                    disabled={redeemingCoupon}
                    className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#FBBF24] px-4 text-xs font-bold text-[#2A1D05] hover:brightness-110 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Ticket className="h-3.5 w-3.5" />
                    <span>{redeemingCoupon ? 'جارٍ التفعيل…' : 'تفعيل الكوبون'}</span>
                  </button>
                </div>
              </form>

              {(accessGrants.length > 0 || couponRedemptions.length > 0) && (
                <div className="grid gap-3 border-t border-white/[0.06] pt-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-[#A8B6D8]">باقتي المفعّلة</div>
                    {accessGrants.length === 0 ? (
                      <div className="text-xs text-[#7286B3]">لسه مفيش باقة مفعّلة — فعّل كودك من فوق وابدأ رحلتك.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {accessGrants.slice(0, 6).map((g) => {
                          const label =
                            g.target_type === 'group'
                              ? directoryGroupById.get(g.target_id)?.group.name || groupMap.get(g.target_id)?.name || 'مجموعة دراسية'
                              : sessionMap.get(g.target_id)?.title || 'حصة مباشرة';
                          const hasSessionCounter = typeof g.total_sessions === 'number' && g.total_sessions > 0;
                          const rem = g.remaining_sessions ?? g.total_sessions ?? 0;
                          const depleted = hasSessionCounter && rem <= 0;
                          return (
                            <div
                              key={g.id}
                              className={`flex items-center justify-between gap-2 rounded-lg border bg-[#050A18] px-3 py-2 text-xs ${
                                depleted ? 'border-[#FB7185]/30' : 'border-[#34D399]/25'
                              }`}
                            >
                              <span className="flex items-center gap-1.5 font-semibold text-[#F4F7FF] truncate">
                                <ShieldCheck className={`h-3.5 w-3.5 shrink-0 ${depleted ? 'text-[#FB7185]' : 'text-[#34D399]'}`} />
                                <span className="truncate">
                                  {g.target_type === 'group' ? 'مجموعة' : 'حصة'}: {label}
                                </span>
                              </span>
                              <span className="nb-tabular text-[12px] text-[#A8B6D8] shrink-0">
                                {hasSessionCounter ? (
                                  <span className={depleted ? 'text-[#FB7185] font-bold' : 'text-[#34D399] font-semibold'}>
                                    متبقي {rem} من {g.total_sessions} حصص
                                  </span>
                                ) : (
                                  new Date(g.granted_at).toLocaleDateString('ar-EG')
                                )}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-bold text-[#A8B6D8]">سجل الكوبونات المستخدمة</div>
                    {couponRedemptions.length === 0 ? (
                      <div className="text-xs text-[#7286B3]">لسه ما فعّلتش كود — أول كود من المستر هيظهر هنا بعد تفعيله.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {couponRedemptions.slice(0, 6).map((r) => {
                          const cMeta = redeemedCouponsMeta.get(r.coupon_id);
                          return (
                            <div
                              key={r.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#050A18] px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <span dir="ltr" className="nb-tabular font-mono font-bold text-[#FBBF24]">
                                  {cMeta?.code || 'COUPON'}
                                </span>
                                {cMeta?.title && (
                                  <span className="mr-1.5 text-[#A8B6D8]">· {cMeta.title}</span>
                                )}
                              </div>
                              <div className="nb-tabular text-[12px] shrink-0">
                                {r.status === 'pending_partial' ? (
                                  <span className="font-semibold text-[#FBBF24]">دفعة جزئية — باقي {r.amount_remaining ?? r.final_price} ج.م</span>
                                ) : r.status === 'partial_applied' ? (
                                  <span className="text-[#FBBF24]">مساهمة جزئية</span>
                                ) : r.status === 'revoked' ? (
                                  <span className="text-[#FB7185]">تم إلغاء الوصول</span>
                                ) : (
                                  <span className="text-[#34D399]">مفعّل بالكامل</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {loading ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="h-44 rounded-2xl border border-white/[0.08] bg-[#0A1226] animate-pulse" />
              <div className="h-44 rounded-2xl border border-white/[0.08] bg-[#0A1226] animate-pulse" />
            </div>
          ) : (
            <>
              {/* Live & Scheduled Sessions */}
              <section className="nb-card p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="flex items-center gap-2 text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    <CalendarClock className="h-5 w-5 text-[#34D399]" />
                    <span>حصصك الجاية والمباشرة</span>
                  </h2>
                  <span className="nb-tabular text-xs text-[#A8B6D8]">{upcomingOrLiveSessions.length} حصة</span>
                </div>

                {upcomingOrLiveSessions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18]/60 px-4 py-8 text-center text-xs text-[#A8B6D8]">
                    لسه مفيش حصة جاية في جدولك — انضم لمجموعة بكود الدعوة أو اختار مسترك من تحت، وأول ما تتجدول حصتك هتلاقيها هنا.
                  </div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2">
                    {upcomingOrLiveSessions.map((sess) => {
                      const teacher = teachersById.get(sess.teacher_id);
                      const group = sess.group_id ? groupMap.get(sess.group_id) : null;
                      const part = participantBySession.get(sess.id);
                      const isLive = sess.status === 'live';
                      const blocked = part?.status === 'rejected' || part?.status === 'kicked';

                      return (
                        <div
                          key={sess.id}
                          className="flex flex-col justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#050A18] p-4"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[12px] font-bold ${
                                  isLive ? 'nb-live-pulse text-[#34D399]' : 'text-[#FBBF24]'
                                }`}
                              >
                                {isLive ? '● مباشرة الآن' : `◷ ${sessionStatusText(sess.status)}`}
                              </span>
                              <span dir="ltr" className="nb-tabular font-mono text-[12px] text-[#A8B6D8]">
                                {sess.room_code}
                              </span>
                            </div>

                            <h3 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                              {sess.title}
                            </h3>

                            <div className="text-xs text-[#A8B6D8] space-y-0.5">
                              <div>
                                المعلم: <span className="text-[#F4F7FF]">{teacher?.full_name || 'المعلم'}</span>
                                {group ? ` · المجموعة: ${group.name}` : ' · حصة عامة'}
                              </div>
                              {sess.scheduled_at && (
                                <div className="nb-tabular">
                                  الموعد: {new Date(sess.scheduled_at).toLocaleString('ar-EG')}
                                  {sess.duration_minutes ? ` · ${sess.duration_minutes} د` : ''}
                                </div>
                              )}
                              {(sess.requires_coupon || (sess.price ?? 0) > 0) && (
                                <div className="nb-tabular text-[12px] font-semibold text-[#FBBF24]">
                                  {grantedSessionIds.has(sess.id) || (sess.group_id ? grantedGroupIds.has(sess.group_id) : false)
                                    ? '✓ صلاحية الوصول مفعلة بالكوبون'
                                    : `${sess.price && sess.price > 0 ? `الرسوم: ${sess.price} ج.م · ` : ''}تتطلب كوبون اشتراك`}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                            <span className="text-[12px] text-[#7286B3]">
                              {part?.status === 'waiting'
                                ? 'طلبك وصل للمستر'
                                : part?.status === 'admitted'
                                ? 'مقبول في الحصة'
                                : blocked
                                ? 'تم تقييد الدخول'
                                : sess.waiting_room_enabled
                                ? 'تتطلب غرفة انتظار'
                                : 'دخول فوري'}
                            </span>

                            <button
                              type="button"
                              disabled={blocked || joiningSessionCode === sess.room_code || (!isLive && !!sess.scheduled_at && new Date(sess.scheduled_at).getTime() - Date.now() > 15 * 60 * 1000)}
                              onClick={() => void handleJoinSession(sess.room_code)}
                              className="nb-btn-primary inline-flex h-9 items-center gap-1.5 px-3.5 text-xs disabled:opacity-45 cursor-pointer"
                            >
                              <LogIn className="h-3.5 w-3.5" />
                              <span>{joiningSessionCode === sess.room_code ? 'جارٍ الدخول…' : (!isLive && sess.scheduled_at && new Date(sess.scheduled_at).getTime() - Date.now() > 15 * 60 * 1000) ? `الدخول يفتح قبل الموعد بـ 15 دقيقة` : 'دخول الحصة'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

{/* Pending / Rejected Join Requests */}
              {joinRequests.some((r) => r.status !== 'approved') && (
              <section className="nb-card p-5">
                {joinRequests.some((r) => r.status !== 'approved') && (
                  <div className="border-t border-white/[0.07] pt-4 space-y-2.5">
                    <h3 className="text-xs font-bold text-[#A8B6D8]">طلباتي اللي وصلت للمستر</h3>
                    <div className="space-y-2.5">
                      {joinRequests
                        .filter((r) => r.status !== 'approved')
                        .map((req) => {
                          const dirEntry = directoryGroupById.get(req.group_id);
                          const teacherInfo = dirEntry?.teacher || directoryByTeacherId.get(req.teacher_id);
                          const groupName = dirEntry?.group.name || 'مجموعة دراسية';
                          const teacherName = teacherInfo?.full_name || 'المعلم';
                          const msg = buildTeacherWhatsAppMessage({
                            teacherName,
                            studentName: profile?.full_name || 'طالب',
                            studentEmail: profile?.email || user?.email || '',
                            groupName
                          });
                          const waUrl = buildWhatsAppUrl(teacherInfo?.whatsapp_phone, msg);

                          return (
                            <div
                              key={req.id}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#050A18] p-3.5 sm:flex-row sm:items-center"
                            >
                              <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-bold text-[#F4F7FF]">{groupName}</span>
                                  <span className="text-xs text-[#A8B6D8]">· أ. {teacherName}</span>
                                  <span
                                    className={`rounded-md border px-2 py-0.5 text-[12px] font-bold ${
                                      req.status === 'pending'
                                        ? 'border-[#FBBF24]/35 bg-[#FBBF24]/12 text-[#FBBF24]'
                                        : 'border-[#FB7185]/35 bg-[#FB7185]/12 text-[#FB7185]'
                                    }`}
                                  >
                                    {req.status === 'pending' ? 'طلبك وصل للمستر' : 'مرفوض'}
                                  </span>
                                </div>
                                <div className="nb-tabular text-[12px] text-[#7286B3]">
                                  تاريخ الطلب: {new Date(req.created_at).toLocaleDateString('ar-EG')}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                {req.status === 'pending' && waUrl && (
                                  <a
                                    href={waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#25D366] px-3 text-xs font-bold text-[#062413] no-underline hover:brightness-105"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" />
                                    <span>واتساب للتأكيد</span>
                                  </a>
                                )}
                                {req.status === 'pending' && (
                                  <button
                                    type="button"
                                    onClick={() => void copyToClipboard(msg, 'تم نسخ رسالة التأكيد')}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-xs text-[#F4F7FF] cursor-pointer"
                                  >
                                    <Copy className="h-3 w-3 text-[#2E7CF6]" />
                                    <span>نسخ الرسالة</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busyCancelReqId === req.id}
                                  onClick={() => void handleCancelPendingRequest(req.id)}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/30 bg-[#FB7185]/10 px-2.5 text-xs font-semibold text-[#FB7185] hover:bg-[#FB7185]/20 disabled:opacity-50 cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>{req.status === 'pending' ? 'إلغاء الطلب' : 'إزالة'}</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </section>
              )}

              {/* My Groups */}
              <section className="nb-card p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="flex items-center gap-2 text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    <Users className="h-5 w-5 text-[#2E7CF6]" />
                    <span>مجموعاتي</span>
                  </h2>
                  <span className="nb-tabular text-xs text-[#A8B6D8]">
                    {hasLoaded ? joinedGroups.length : '—'} مجموعة · {hasLoaded ? distinctTeachersCount : '—'} معلم
                  </span>
                </div>

                {joinedGroups.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18]/60 px-4 py-8 text-center text-xs text-[#A8B6D8]">
                    لسه ما انضمتش لمجموعة — اختار مسترك ومجموعتك من تحت أو استخدم كود الدعوة، وابدأ رحلتك النهاردة.
                  </div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {joinedGroups.map((grp) => {
                      const teacher = teachersById.get(grp.teacher_id);
                      const membership = memberships.find((m) => m.group_id === grp.id);
                      const joinedAt = membership?.joined_at || membershipJoinedAtByGroup.get(grp.id);
                      const groupSessCount = sessions.filter((s) => s.group_id === grp.id).length;
                      const scheduleText = formatGroupScheduleSlots(grp);
                      const pricingText = formatGroupPricingSummary(grp);
                      const grpGrant = activeGroupGrantById.get(grp.id);

                      return (
                        <article
                          key={grp.id}
                          className="rounded-xl border border-white/[0.08] bg-[#050A18] p-4 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <h3 className="text-sm font-bold text-[#F4F7FF] truncate" style={{ fontFamily: "'Cairo', sans-serif" }}>
                                {grp.name}
                              </h3>
                              {grp.subject && (
                                <span className="mt-0.5 block text-[12px] font-semibold text-[#2E7CF6]">
                                  {grp.subject}
                                </span>
                              )}
                            </div>
                            <span dir="ltr" className="nb-tabular font-mono text-[12px] text-[#2E7CF6] shrink-0">
                              {grp.invite_code}
                            </span>
                          </div>
                          {grp.description && (
                            <p className="text-xs text-[#A8B6D8] line-clamp-2">{grp.description}</p>
                          )}
                          {pricingText && (
                            <div className="text-[12px] text-[#FBBF24] nb-tabular font-semibold">
                              {pricingText}
                            </div>
                          )}
                          {(membership?.payment_plan || grpGrant) && (
                            <div className="flex flex-wrap items-center justify-between gap-1 text-[12px] nb-tabular">
                              <span className="text-[#C9D6F5]">
                                نظامك:{' '}
                                <strong className="text-[#F4F7FF]">
                                  {membership?.payment_plan === 'per_session' ? 'حصة بحصة' : 'باقة حصص'}
                                </strong>
                              </span>
                              {grpGrant && typeof grpGrant.total_sessions === 'number' && grpGrant.total_sessions > 0 && (
                                <span
                                  className={
                                    (grpGrant.remaining_sessions ?? 0) > 0
                                      ? 'font-bold text-[#34D399]'
                                      : 'font-bold text-[#FB7185]'
                                  }
                                >
                                  متبقي {grpGrant.remaining_sessions ?? 0} من {grpGrant.total_sessions} حصص
                                </span>
                              )}
                            </div>
                          )}
                          {scheduleText && (
                            <div className="flex items-start gap-1.5 text-[12px] text-[#C9D6F5] nb-tabular leading-relaxed">
                              <Clock className="h-3 w-3 text-[#FBBF24] shrink-0 mt-0.5" />
                              <span>{scheduleText}</span>
                            </div>
                          )}
                          {grp.teacher_notes && (
                            <div className="rounded-lg border border-white/[0.05] bg-[#0A1226] px-2.5 py-1.5 text-[12px] text-[#A8B6D8]">
                              {grp.teacher_notes}
                            </div>
                          )}
                          <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-[12px] text-[#A8B6D8]">
                            <span>المعلم: {teacher?.full_name || '—'}</span>
                            <span className="nb-tabular">{groupSessCount} حصة</span>
                          </div>
                          {joinedAt && (
                            <div className="nb-tabular text-[12px] text-[#7286B3]">
                              تاريخ الانضمام: {new Date(joinedAt).toLocaleDateString('ar-EG')}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Past Board Snapshots */}
              <section className="nb-card p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="flex items-center gap-2 text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    <FileCode2 className="h-5 w-5 text-[#FBBF24]" />
                    <span>لقطات سبوراتك السابقة</span>
                  </h2>
                  <span className="nb-tabular text-xs text-[#A8B6D8]">{latestSnapshotsBySession.length} لقطة</span>
                </div>

                {latestSnapshotsBySession.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18]/60 px-4 py-8 text-center text-xs text-[#A8B6D8]">
                    بعد أول حصة تحضرها هتلاقي هنا لقطات السبورة تراجعها في أي وقت.
                  </div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2">
                    {latestSnapshotsBySession.map((snap) => {
                      const sess = sessionMap.get(snap.session_id);
                      const teacher = sess ? teachersById.get(sess.teacher_id) : undefined;
                      const roomCode = sess?.room_code || 'local';

                      return (
                        <div
                          key={snap.id}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#050A18] p-4"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="text-sm font-bold text-[#F4F7FF]">
                                {sess?.title || 'لقطة حصة'}
                              </h3>
                              <span className="nb-tabular text-[12px] text-[#7286B3]">
                                {new Date(snap.created_at).toLocaleDateString('ar-EG')}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-[#A8B6D8]">
                              المعلم: {teacher?.full_name || '—'} · الكود:{' '}
                              <span dir="ltr" className="font-mono">
                                {roomCode}
                              </span>
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.06]">
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/room/${encodeURIComponent(roomCode)}?snapshot=${encodeURIComponent(snap.id)}&readonly=1`
                                )
                              }
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3 text-xs font-semibold text-[#2E7CF6] hover:bg-[#2E7CF6] hover:text-[#050A18] transition-colors cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>افتح اللقطة وشوفها</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                void downloadSnapshotNboard(
                                  snap.file_path,
                                  `${sess?.title || roomCode}-snapshot`,
                                  snap.summary_json
                                )
                              }
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-white/25 cursor-pointer"
                            >
                              <Download className="h-3.5 w-3.5 text-[#34D399]" />
                              <span>تنزيل لقطة السبورة</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Attendance & Quiz History */}
              <div className="grid gap-6 lg:grid-cols-12">
                <section className="lg:col-span-7 nb-card p-5">
                  <h2 className="mb-4 text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    حضورك وتقدّمك
                  </h2>
                  {participants.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18]/60 px-4 py-8 text-center text-xs text-[#A8B6D8]">
                      لسه ما حضرتش أول حصة — ادخل حصتك الجاية وابدأ تجمّع دقايقك ونقاطك.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-right text-xs">
                        <thead>
                          <tr className="border-b border-white/[0.08] text-[#A8B6D8]">
                            <th className="py-2.5 pl-3 font-semibold">الحصة</th>
                            <th className="py-2.5 px-3 font-semibold">الحالة</th>
                            <th className="py-2.5 px-3 font-semibold">المدة</th>
                            <th className="py-2.5 pr-3 font-semibold">التفاعل</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.05]">
                          {participants.map((p) => {
                            const sess = sessionMap.get(p.session_id);
                            const attState = participantAttendanceState(p.status, sess?.status);
                            const mins = computeDurationMinutes(p);
                            const inter = attState === 'admitted' || attState === 'kicked' ? interactionsBySession.get(p.session_id) || 0 : 0;
                            const statusLabel = attendanceStateLabel(attState);
                            return (
                              <tr key={p.id}>
                                <td className="py-2.5 pl-3">
                                  <div className="font-semibold text-[#F4F7FF]">{sess?.title || 'حصة'}</div>
                                  <div className="nb-tabular text-[12px] text-[#7286B3]">
                                    {new Date(p.admitted_at || p.joined_at).toLocaleDateString('ar-EG')}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3">
                                  <span
                                    className={
                                      p.status === 'admitted'
                                        ? 'text-[#34D399] font-semibold'
                                        : p.status === 'waiting'
                                        ? 'text-[#FBBF24]'
                                        : 'text-[#FB7185]'
                                    }
                                  >
                                    {statusLabel}
                                  </span>
                                </td>
                                <td className="nb-tabular py-2.5 px-3 text-[#F4F7FF]">{mins} د</td>
                                <td className="nb-tabular py-2.5 pr-3 text-[#A8B6D8]">{inter}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 nb-card p-5">
                  <h2 className="mb-4 text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    نتائج تحدياتك السريعة
                  </h2>
                  {pollResponses.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18]/60 px-4 py-8 text-center text-xs text-[#A8B6D8]">
                      لسه ما لعبتش أول تحدي — جاوب في حصتك الجاية واجمع نقاطك.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {pollResponses.map((resp) => {
                        const poll = pollMap.get(resp.poll_id);
                        if (!poll) return null;
                        const sess = sessionMap.get(poll.session_id);
                        const ev = evaluatePollScore(poll, resp);
                        return (
                          <div
                            key={resp.id}
                            className="rounded-xl border border-white/[0.07] bg-[#050A18] p-3 text-xs space-y-1"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-[#F4F7FF]">{poll.question}</span>
                              {ev.hasCorrectKey ? (
                                ev.isCorrect ? (
                                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
                                ) : (
                                  <XCircle className="h-4 w-4 shrink-0 text-[#FB7185]" />
                                )
                              ) : (
                                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2E7CF6]" />
                              )}
                            </div>
                            <div className="text-[#A8B6D8]">
                              إجابتك: <span className="text-[#F4F7FF]">{ev.answerLabel}</span>
                            </div>
                            <div className="flex items-center justify-between text-[12px] text-[#7286B3]">
                              <span>{sess?.title || 'حصة'}</span>
                              <span className="nb-tabular">
                                {new Date(resp.created_at).toLocaleDateString('ar-EG')}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
              </>
            )}
            </>
          )}
        </div>
      </main>
    </RoleGuard>
  );
};
