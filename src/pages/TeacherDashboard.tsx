import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  CalendarDays,
  Check,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Copy,
  Database,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  GraduationCap,
  Inbox,
  KeyRound,
  Layers,
  Link2,
  MessageCircle,
  Phone,
  Play,
  Plus,
  Printer,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Ticket,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X
} from 'lucide-react';
import { StudentReportButton } from '../components/StudentFullReport';
import { AssignmentsManager } from '../components/AssignmentsManager';
import { CouponsManager } from '../components/CouponsManager';
import { GroupScheduleEditor } from '../components/GroupScheduleEditor';
import { QuestionBanksManager } from '../components/QuestionBanksManager';
import { RoleGuard } from '../components/RoleGuard';
import { SessionPreQuizManagerModal } from '../components/SessionPreQuizManagerModal';
import { StudentReportsAnalytics } from '../components/StudentReportsAnalytics';
import { WeeklyCalendarTab } from '../components/WeeklyCalendarTab';
import { el, esc, nbCloseModal, nbModal, toast } from '../core/dom';
import { TOOL_DEFS } from '../features/tools';
import { formatArDateTime } from '../features/reports-export';
import {
  buildJoinLink,
  confirmScheduleConflicts,
  computeDurationMinutes,
  computeStudentQuizAverage,
  countRollingWeekItems,
  findScheduleConflicts,
  copyToClipboard,
  evaluatePollScore,
  formatCouponsLoadError,
  formatGroupPricingSummary,
  formatGroupScheduleSlots,
  generateUpcomingDatesForSlots,
  isMissingCouponsTableError,
  normalizeGroupScheduleSlots,
  sessionStatusText
} from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import { buildWhatsAppUrl, isValidWhatsAppPhone, normalizeWhatsApp } from '../lib/whatsapp';
import { navigate, useRouter } from '../router';
import { translateSupabaseAuthError, useAuth } from '../state/auth';
import type {
  AttendanceReportRow,
  BoardSnapshotRow,
  ChatMessageRow,
  CouponRedemptionRow,
  CouponRow,
  EngagementLogRow,
  GroupMemberRow,
  GroupRow,
  GroupScheduleSlot,
  PollResponseRow,
  PollRow,
  ProfileRow,
  SessionParticipantRow,
  SessionRow,
  StudentJoinRequestRow
} from '../types/classroom';

type TeacherTabId =
  | 'students'
  | 'groups'
  | 'sessions'
  | 'assignments'
  | 'banks'
  | 'calendar'
  | 'reports'
  | 'coupons'
  | 'requests';

interface TeacherWorkspaceData {
  groups: GroupRow[];
  members: GroupMemberRow[];
  sessions: SessionRow[];
  participants: SessionParticipantRow[];
  snapshots: BoardSnapshotRow[];
  polls: PollRow[];
  pollResponses: PollResponseRow[];
  chatMessages: ChatMessageRow[];
  engagementLogs: EngagementLogRow[];
  joinRequests: StudentJoinRequestRow[];
  coupons: CouponRow[];
  couponRedemptions: CouponRedemptionRow[];
  couponsTablesUnavailable: boolean;
  couponsTablesError: string | null;
  profilesMap: Map<string, ProfileRow>;
  assignmentsCount: number;
  banksCount: number;
  preQuizSessionIds: Set<string>;
}

const EMPTY_DATA: TeacherWorkspaceData = {
  groups: [],
  members: [],
  sessions: [],
  participants: [],
  snapshots: [],
  polls: [],
  pollResponses: [],
  chatMessages: [],
  engagementLogs: [],
  joinRequests: [],
  coupons: [],
  couponRedemptions: [],
  couponsTablesUnavailable: false,
  couponsTablesError: null,
  profilesMap: new Map(),
  assignmentsCount: 0,
  banksCount: 0,
  preQuizSessionIds: new Set()
};

const DEFAULT_STUDENT_TOOLS = ['selection', 'hand', 'laser'];

async function addStudentToGroup(
  groupId: string,
  emailRaw: string,
  knownProfiles: Map<string, ProfileRow>
): Promise<{ student?: ProfileRow; error?: string }> {
  if (!supabase) return { error: 'الخدمة مش جاهزة دلوقتي، حاول تاني بعد شوية.' };
  const email = emailRaw.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'أدخل بريداً إلكترونياً صحيحاً للطالب.' };
  }

  // 1. Prefer SECURITY DEFINER RPC (handles students not yet linked to this teacher under RLS)
  const rpcRes = await supabase.rpc('add_student_to_group_by_email', {
    p_group_id: groupId,
    p_email: email
  });

  if (!rpcRes.error && rpcRes.data) {
    return { student: rpcRes.data as ProfileRow };
  }

  const rpcMsg = (rpcRes.error?.message || '').toLowerCase();
  if (rpcMsg.includes('not found')) {
    return { error: 'لم يتم العثور على حساب طالب مسجل بهذا البريد الإلكتروني.' };
  }
  if (rpcMsg.includes('not a student')) {
    return { error: 'هذا البريد مسجل كحساب معلم وليس طالباً.' };
  }
  if (rpcMsg.includes('maximum student capacity')) {
    return { error: 'اكتمل العدد الأقصى للطلاب المسموح به في هذه المجموعة.' };
  }
  if (rpcMsg.includes('closed for new registrations')) {
    return { error: 'التسجيل في هذه المجموعة مغلق حالياً.' };
  }

  // 2. Fallback if RPC is not deployed yet: look up known student profiles visible under RLS
  let student = Array.from(knownProfiles.values()).find(
    (p) => p.email.toLowerCase() === email && p.role === 'student'
  );

  if (!student) {
    const { data: prof } = await supabase
      .from('profiles')
      .select('*')
      .ilike('email', email)
      .maybeSingle();
    if (prof) student = prof as ProfileRow;
  }

  if (!student) {
    return {
      error:
        'تعذر العثور على الطالب بهذا البريد أو أنه لم ينضم لأي مجموعة لك بعد — شاركه كود الدعوة للانضمام الفوري.'
    };
  }
  if (student.role !== 'student') {
    return { error: 'يمكن إضافة حسابات الطلاب فقط إلى المجموعات.' };
  }

  const { error: insErr } = await supabase
    .from('group_members')
    .upsert({ group_id: groupId, student_id: student.id }, { onConflict: 'group_id,student_id' });

  if (insErr) return { error: insErr.message };
  return { student };
}

export const TeacherDashboard: React.FC = () => {
  const { query } = useRouter();
  const { user, profile, updateProfile } = useAuth();

  const initialTab = (query.get('tab') as TeacherTabId) || 'sessions';
  const validTeacherTabs: TeacherTabId[] = [
    'students',
    'groups',
    'sessions',
    'assignments',
    'banks',
    'calendar',
    'reports',
    'coupons',
    'requests'
  ];
  const [activeTab, setActiveTab] = useState<TeacherTabId>(
    validTeacherTabs.includes(initialTab) ? initialTab : 'sessions'
  );

  useEffect(() => {
    const qTab = query.get('tab') as TeacherTabId | null;
    if (qTab && validTeacherTabs.includes(qTab)) {
      setActiveTab(qTab);
    }
  }, [query]);

  const [calendarBusySessionId, setCalendarBusySessionId] = useState<string | null>(null);

  const [data, setData] = useState<TeacherWorkspaceData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadWorkspace = useCallback(
    async (silent = false) => {
      if (!supabase || !user) return;
      if (silent) setRefreshing(true);
      else setLoading(true);

      try {
        const [groupsRes, sessionsRes] = await Promise.all([
          supabase
            .from('groups')
            .select('*')
            .eq('teacher_id', user.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('sessions')
            .select('*')
            .eq('teacher_id', user.id)
            .order('created_at', { ascending: false })
        ]);

        if (groupsRes.error) throw groupsRes.error;
        if (sessionsRes.error) throw sessionsRes.error;

        const groups = (groupsRes.data || []) as GroupRow[];
        const sessions = (sessionsRes.data || []) as SessionRow[];
        const groupIds = groups.map((g) => g.id);
        const sessionIds = sessions.map((s) => s.id);

        const [
          membersRes,
          participantsRes,
          snapshotsRes,
          pollsRes,
          pollResponsesRes,
          chatRes,
          engagementRes,
          joinReqRes,
          createdStudentsRes,
          couponsRes,
          redemptionsRes
        ] = await Promise.all([
          groupIds.length
            ? supabase
                .from('group_members')
                .select('id, group_id, student_id, joined_at, profiles(*)')
                .in('group_id', groupIds)
            : Promise.resolve({ data: [], error: null }),
          sessionIds.length
            ? supabase.from('session_participants').select('*').in('session_id', sessionIds)
            : Promise.resolve({ data: [], error: null }),
          sessionIds.length
            ? supabase
                .from('board_snapshots')
                .select('*')
                .in('session_id', sessionIds)
                .order('created_at', { ascending: false })
            : Promise.resolve({ data: [], error: null }),
          sessionIds.length
            ? supabase.from('polls').select('*').in('session_id', sessionIds)
            : Promise.resolve({ data: [], error: null }),
          sessionIds.length
            ? supabase.from('poll_responses').select('*').in('session_id', sessionIds)
            : Promise.resolve({ data: [], error: null }),
          sessionIds.length
            ? supabase.from('chat_messages').select('*').in('session_id', sessionIds)
            : Promise.resolve({ data: [], error: null }),
          sessionIds.length
            ? supabase.from('engagement_logs').select('*').in('session_id', sessionIds)
            : Promise.resolve({ data: [], error: null }),
          supabase
            .from('student_join_requests')
            .select('*')
            .eq('teacher_id', user.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('profiles')
            .select('*')
            .eq('role', 'student')
            .eq('approved_by', user.id),
          supabase
            .from('coupons')
            .select('*')
            .eq('teacher_id', user.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('coupon_redemptions')
            .select('*')
            .order('redeemed_at', { ascending: false })
        ]);

        if (membersRes.error) throw membersRes.error;
        if (participantsRes.error) throw participantsRes.error;

        const members = (membersRes.data || []) as unknown as GroupMemberRow[];
        const participants = (participantsRes.data || []) as SessionParticipantRow[];
        const snapshots = (snapshotsRes.data || []) as BoardSnapshotRow[];
        const polls = (pollsRes.data || []) as PollRow[];
        const pollResponses = (pollResponsesRes.data || []) as PollResponseRow[];
        const chatMessages = (chatRes.data || []) as ChatMessageRow[];
        const engagementLogs = (engagementRes.data || []) as EngagementLogRow[];
        const joinRequests = (joinReqRes.data || []) as StudentJoinRequestRow[];
        const createdStudents = (createdStudentsRes.data || []) as ProfileRow[];
        const couponsTablesUnavailable = isMissingCouponsTableError(couponsRes.error);
        const couponsTablesError = couponsTablesUnavailable
          ? null
          : formatCouponsLoadError(couponsRes.error || redemptionsRes.error);
        const coupons = couponsTablesUnavailable || couponsRes.error
          ? []
          : ((couponsRes.data || []) as CouponRow[]);
        const couponRedemptions = couponsTablesUnavailable || redemptionsRes.error
          ? []
          : ((redemptionsRes.data || []) as CouponRedemptionRow[]);

        const profilesMap = new Map<string, ProfileRow>();
        for (const s of createdStudents) {
          if (s && s.id) profilesMap.set(s.id, s);
        }
        for (const m of members) {
          if (m.profiles && m.profiles.id) {
            profilesMap.set(m.profiles.id, m.profiles);
          }
        }

        // Load any session participant or join-request student profiles not already cached
        const missingIds = Array.from(
          new Set(
            [
              ...participants.map((p) => p.user_id),
              ...joinRequests.map((r) => r.student_id),
              ...couponRedemptions.map((r) => r.student_id)
            ].filter((id) => id && !profilesMap.has(id))
          )
        );
        if (missingIds.length) {
          const { data: extraProfiles } = await supabase.from('profiles').select('*').in('id', missingIds);
          for (const p of (extraProfiles || []) as ProfileRow[]) {
            profilesMap.set(p.id, p);
          }
        }

        const [assignCountRes, bankCountRes, quizzesRes] = await Promise.all([
          supabase.from('assignments').select('id', { count: 'exact', head: true }).eq('teacher_id', user.id),
          supabase.from('question_banks').select('id', { count: 'exact', head: true }).eq('teacher_id', user.id),
          supabase.from('session_quizzes').select('session_id, is_enabled').eq('teacher_id', user.id)
        ]);
        const preQuizSessionIds = new Set<string>(
          Array.isArray(quizzesRes.data)
            ? quizzesRes.data.filter((q: any) => q.is_enabled).map((q: any) => String(q.session_id))
            : []
        );

        setData({
          groups,
          members,
          sessions,
          participants,
          snapshots,
          polls,
          pollResponses,
          chatMessages,
          engagementLogs,
          joinRequests,
          coupons,
          couponRedemptions,
          couponsTablesUnavailable,
          couponsTablesError,
          profilesMap,
          assignmentsCount: assignCountRes.count || 0,
          banksCount: bankCountRes.count || 0,
          preQuizSessionIds
        });
      } catch (err: any) {
        toast('معلش، ما قدرناش نحمّل مساحة المعلم دلوقتي — حاول تاني بعد شوية.', 'err');
      } finally {
        setHasLoaded(true);
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user]
  );

  useEffect(() => {
    if (user && profile?.role === 'teacher' && profile.account_status === 'approved') {
      void loadWorkspace(false);
    }
  }, [loadWorkspace, profile?.account_status, profile?.role, user]);

  const groupStudentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of data.groups) map.set(g.id, 0);
    const seen = new Set<string>();
    for (const m of data.members) {
      const k = `${m.group_id}:${m.student_id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      map.set(m.group_id, (map.get(m.group_id) || 0) + 1);
    }
    return map;
  }, [data.groups, data.members]);

  const uniqueStudentCount = useMemo(() => {
    const ids = new Set(data.members.map((m) => m.student_id));
    return ids.size;
  }, [data.members]);

  const liveSessionsCount = useMemo(
    () => data.sessions.filter((s) => s.status === 'live').length,
    [data.sessions]
  );

  const pendingRequestsCount = useMemo(
    () => data.joinRequests.filter((r) => r.status === 'pending').length,
    [data.joinRequests]
  );

  const handleCalendarOpenOrStart = async (s: SessionRow) => {
    if (!supabase) return;
    if (s.status === 'scheduled') {
      setCalendarBusySessionId(s.id);
      const { error } = await supabase
        .from('sessions')
        .update({ status: 'live', started_at: s.started_at || new Date().toISOString(), ended_at: null })
        .eq('id', s.id);
      setCalendarBusySessionId(null);
      if (error) {
        toast(error.message || 'تعذر بدء الحصة', 'err');
        return;
      }
    }
    navigate(`/room/${encodeURIComponent(s.room_code)}`);
  };

  const handleCalendarReactivate = async (s: SessionRow, openRoom = false) => {
    if (!supabase) return;
    setCalendarBusySessionId(s.id);
    let errMsg: string | null = null;
    const rpc = await supabase.rpc('reactivate_session', { p_session_id: s.id, p_status: 'live' });
    if (rpc.error) {
      const fallback = await supabase
        .from('sessions')
        .update({ status: 'live', ended_at: null, started_at: new Date().toISOString() })
        .eq('id', s.id);
      if (fallback.error) errMsg = fallback.error.message;
    }
    setCalendarBusySessionId(null);
    if (errMsg) {
      toast(errMsg || 'تعذر إعادة تفعيل الحصة', 'err');
      return;
    }
    toast(`تمت إعادة تفعيل حصة «${s.title}» وتعمل الآن كبث مباشر`, 'ok');
    await loadWorkspace(true);
    if (openRoom) navigate(`/room/${encodeURIComponent(s.room_code)}`);
  };

  const handleCalendarCreateSlotSession = async (
    group: GroupRow,
    slot: GroupScheduleSlot,
    scheduledIso: string
  ) => {
    if (!supabase || !user) return;
    const count = groupStudentCounts.get(group.id) || 0;
    const payload = {
      teacher_id: user.id,
      group_id: group.id,
      title: `${group.name} — حصة ${slot.day}`,
      status: 'scheduled',
      scheduled_at: scheduledIso,
      duration_minutes: slot.duration_minutes,
      is_recurring_weekly: group.schedule_recurring_weekly !== false,
      media_provider: count < 3 ? 'p2p' : 'daily',
      waiting_room_enabled: true,
      students_can_draw: false,
      allowed_tools: DEFAULT_STUDENT_TOOLS,
      chat_enabled: true,
      follow_teacher: true
    };
    let { error } = await supabase.from('sessions').insert(payload);
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('duration_minutes') || msg.includes('is_recurring_weekly') || msg.includes('column')) {
        const { duration_minutes: _d, is_recurring_weekly: _r, ...base } = payload;
        const retry = await supabase.from('sessions').insert(base);
        error = retry.error;
      }
    }
    if (error) {
      toast(error.message || 'تعذر تثبيت الحصة في التقويم', 'err');
      return;
    }
    toast(`تم تثبيت حصة «${group.name} — ${slot.day}» في التقويم`, 'ok');
    await loadWorkspace(true);
  };

  const tabs: {
    id: TeacherTabId;
    label: string;
    count: number;
    icon: React.ComponentType<any>;
    alertCount?: number;
  }[] = [
    { id: 'students', label: 'طلابي', count: uniqueStudentCount, icon: Users },
    { id: 'groups', label: 'المجموعات', count: data.groups.length, icon: FolderKanban },
    { id: 'sessions', label: 'حصصي', count: data.sessions.length, icon: Video },
    { id: 'assignments', label: 'مهام الطلاب', count: data.assignmentsCount, icon: ClipboardList },
    { id: 'banks', label: 'ميدان التدريب', count: data.banksCount, icon: Database },
    { id: 'calendar', label: 'التقويم الأسبوعي', count: countRollingWeekItems(data.sessions, data.groups), icon: CalendarDays },
    { id: 'reports', label: 'التقارير والتحليلات', count: data.participants.length, icon: BarChart3 },
    { id: 'coupons', label: 'الكوبونات والباقات', count: data.coupons.length, icon: Ticket },
    {
      id: 'requests',
      label: 'طلبات الطلاب',
      count: pendingRequestsCount,
      icon: Inbox,
      alertCount: pendingRequestsCount
    }
  ];

  return (
    <RoleGuard requiredRole="teacher">
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] nb-starfield bg-[#050A18] px-4 py-8 text-[#F4F7FF] sm:px-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* Header & Single Primary Action */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#38BDF8]/[0.12] pb-5">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-[#2E7CF6]">
                <GraduationCap className="h-4 w-4" />
                <span>مساحة المعلم · Nagy Space · {profile?.full_name || 'المعلم'}</span>
              </div>
              <h1 className="mt-1 text-2xl font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                فصولك وطلابك وتقاريرك في مكان واحد
              </h1>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                disabled={refreshing || loading}
                onClick={() => void loadWorkspace(true)}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#38BDF8]/15 bg-[#0A1226] px-4 text-xs font-semibold text-[#F4F7FF] hover:bg-[#101B36] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#2E7CF6] ${refreshing ? 'animate-spin' : ''}`} />
                <span>تحديث البيانات</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('sessions')}
                className="nb-btn-primary inline-flex h-10 items-center gap-2 px-4 text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>حصة جديدة</span>
              </button>
            </div>
          </div>

          {/* Summary Strip */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="nb-card p-4">
              <div className="text-xs text-[#A8B6D8]">الطلاب المسجلون</div>
              <div className="mt-1.5 text-2xl font-bold text-[#F4F7FF] nb-tabular">{hasLoaded ? uniqueStudentCount : '—'}</div>
            </div>
            <div className="nb-card p-4">
              <div className="text-xs text-[#A8B6D8]">المجموعات الدراسية</div>
              <div className="mt-1.5 text-2xl font-bold text-[#F4F7FF] nb-tabular">{hasLoaded ? data.groups.length : '—'}</div>
            </div>
            <div className="nb-card p-4">
              <div className="text-xs text-[#A8B6D8]">الحصص المباشرة / الإجمالي</div>
              <div className="mt-1.5 text-2xl font-bold text-[#F4F7FF] nb-tabular">
                <span className="text-[#34D399]">{hasLoaded ? liveSessionsCount : '—'}</span>
                <span className="text-sm font-normal text-[#7286B3]"> / {hasLoaded ? data.sessions.length : '—'}</span>
              </div>
            </div>
            <div className="nb-card p-4">
              <div className="text-xs text-[#A8B6D8]">لقطات السبورة المحفوظة</div>
              <div className="mt-1.5 text-2xl font-bold text-[#F4F7FF] nb-tabular">{hasLoaded ? data.snapshots.length : '—'}</div>
            </div>
          </div>

          {/* 4 Main Tabs */}
          <nav
            aria-label="أقسام مساحة المعلم"
            className="flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0A1226] p-1.5"
          >
            {tabs.map((t) => {
              const Icon = t.icon;
              const isOn = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isOn
                      ? 'bg-[#2E7CF6] text-[#050A18]'
                      : 'text-[#A8B6D8] hover:bg-[#101B36] hover:text-[#F4F7FF]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{t.label}</span>
                  {t.alertCount && t.alertCount > 0 ? (
                    <span
                      className={`rounded-md px-1.5 py-0.5 font-mono text-[12px] font-bold nb-tabular ${
                        isOn ? 'bg-[#050A18]/20 text-[#050A18]' : 'bg-[#FB7185]/20 text-[#FB7185]'
                      }`}
                    >
                      {t.alertCount} معلق
                    </span>
                  ) : (
                    <span
                      className={`font-mono text-[12px] nb-tabular ${
                        isOn ? 'text-[#050A18]/80' : 'text-[#7286B3]'
                      }`}
                    >
                      ({hasLoaded ? t.count : '—'})
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Loading Skeleton */}
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0A1226]"
                />
              ))}
            </div>
          ) : (
            <>
              {activeTab === 'students' && (
                <StudentsTab
                  teacherId={user!.id}
                  data={data}
                  groupStudentCounts={groupStudentCounts}
                  onRefresh={() => loadWorkspace(true)}
                  onOpenGroupsTab={() => setActiveTab('groups')}
                />
              )}
              {activeTab === 'groups' && (
                <GroupsTab
                  teacherId={user!.id}
                  data={data}
                  groupStudentCounts={groupStudentCounts}
                  onRefresh={() => loadWorkspace(true)}
                />
              )}
              {activeTab === 'sessions' && (
                <SessionsTab
                  teacherId={user!.id}
                  data={data}
                  groupStudentCounts={groupStudentCounts}
                  onRefresh={() => loadWorkspace(true)}
                />
              )}
              {activeTab === 'assignments' && (
                <AssignmentsManager
                  isAdmin={false}
                  currentUserId={user!.id}
                  groups={data.groups}
                  sessions={data.sessions}
                  students={Array.from(data.profilesMap.values()).filter((p) => p.role === 'student')}
                />
              )}
              {activeTab === 'banks' && (
                <QuestionBanksManager
                  isAdmin={false}
                  currentUserId={user!.id}
                />
              )}
              {activeTab === 'calendar' && (
                <WeeklyCalendarTab
                  mode="teacher"
                  sessions={data.sessions}
                  groups={data.groups}
                  snapshots={data.snapshots}
                  busySessionId={calendarBusySessionId}
                  onTeacherOpenOrStartSession={handleCalendarOpenOrStart}
                  onTeacherReactivateSession={handleCalendarReactivate}
                  onTeacherCreateSlotSession={handleCalendarCreateSlotSession}
                />
              )}
              {activeTab === 'reports' && <ReportsTab data={data} />}
              {activeTab === 'coupons' && (
                <CouponsManager
                  isAdmin={false}
                  currentUserId={user!.id}
                  groups={data.groups}
                  sessions={data.sessions}
                  students={Array.from(data.profilesMap.values()).filter((p) => p.role === 'student')}
                  coupons={data.coupons}
                  redemptions={data.couponRedemptions}
                  onReload={() => loadWorkspace(true)}
                  tablesUnavailable={data.couponsTablesUnavailable}
                  tablesError={data.couponsTablesError}
                />
              )}
              {activeTab === 'requests' && (
                <StudentRequestsTab
                  data={data}
                  autoApprove={Boolean(profile?.auto_approve_students)}
                  teacherWhatsapp={profile?.whatsapp_phone || ''}
                  onUpdateProfile={updateProfile}
                  onRefresh={() => loadWorkspace(true)}
                />
              )}
            </>
          )}
        </div>
      </main>
    </RoleGuard>
  );
};

/* ========================================================================== */
/* Tab 1: إدارة الطلاب (StudentsTab)                                          */
/* ========================================================================== */

interface StudentAggregated {
  profile: ProfileRow;
  groups: GroupRow[];
  totalSessions: number;
  attendedSessions: number;
  attendanceRate: number;
  totalMinutes: number;
  participationsCount: number;
  quizSummaryLabel: string;
}

function generateStudentPassword(length = 10): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$';
  const buf = new Uint32Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < length; i++) buf[i] = Math.floor(Math.random() * chars.length);
  }
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

const StudentsTab: React.FC<{
  teacherId: string;
  data: TeacherWorkspaceData;
  groupStudentCounts: Map<string, number>;
  onRefresh: () => Promise<void>;
  onOpenGroupsTab: () => void;
}> = ({ teacherId, data, groupStudentCounts, onRefresh, onOpenGroupsTab }) => {
  const [search, setSearch] = useState('');
  const [filterGroupId, setFilterGroupId] = useState<string>('all');
  const [addGroupId, setAddGroupId] = useState<string>(() => data.groups[0]?.id || '');
  const [addEmail, setAddEmail] = useState('');
  const [adding, setAdding] = useState(false);

  const [createStudentModal, setCreateStudentModal] = useState<{
    fullName: string;
    email: string;
    password: string;
    showPassword: boolean;
    whatsapp: string;
    groupId: string;
  } | null>(null);
  const [creatingStudent, setCreatingStudent] = useState(false);

  const [editingStudent, setEditingStudent] = useState<{
    profile: ProfileRow;
    fullName: string;
    email: string;
    whatsapp: string;
  } | null>(null);
  const [savingStudentEdit, setSavingStudentEdit] = useState(false);

  useEffect(() => {
    if (!addGroupId && data.groups.length) setAddGroupId(data.groups[0].id);
  }, [addGroupId, data.groups]);

  const students = useMemo<StudentAggregated[]>(() => {
    const groupById = new Map(data.groups.map((g) => [g.id, g]));
    const studentGroupsMap = new Map<string, GroupRow[]>();

    for (const m of data.members) {
      const g = groupById.get(m.group_id);
      if (!g) continue;
      const list = studentGroupsMap.get(m.student_id) || [];
      if (!list.some((x) => x.id === g.id)) list.push(g);
      studentGroupsMap.set(m.student_id, list);
    }

    for (const prof of data.profilesMap.values()) {
      if (prof.role === 'student' && prof.approved_by === teacherId && !studentGroupsMap.has(prof.id)) {
        studentGroupsMap.set(prof.id, []);
      }
    }

    const result: StudentAggregated[] = [];

    for (const [studentId, groups] of studentGroupsMap) {
      const prof = data.profilesMap.get(studentId);
      if (!prof) continue;

      const enrolledGroupIds = new Set(groups.map((g) => g.id));
      const participantRows = data.participants.filter((p) => p.user_id === studentId);
      const attendedRows = participantRows.filter((p) => p.status === 'admitted');
      const attendedSessionIds = new Set(attendedRows.map((p) => p.session_id));

      // Total relevant sessions = sessions belonging to student's groups + sessions student joined directly
      const relevantSessionIds = new Set<string>();
      for (const s of data.sessions) {
        if (s.group_id && enrolledGroupIds.has(s.group_id)) relevantSessionIds.add(s.id);
      }
      for (const p of participantRows) relevantSessionIds.add(p.session_id);

      const totalSessions = relevantSessionIds.size;
      const attendedSessions = attendedSessionIds.size;
      const attendanceRate = totalSessions > 0 ? Math.min(100, Math.round((attendedSessions / totalSessions) * 100)) : 0;
      const totalMinutes = attendedRows.reduce((acc, p) => acc + computeDurationMinutes(p), 0);

      const engCount = data.engagementLogs.filter((l) => l.student_id === studentId).length;
      const chatCount = data.chatMessages.filter((c) => c.sender_id === studentId).length;
      const participationsCount = engCount + chatCount;

      const studentPollResps = data.pollResponses.filter((r) => r.student_id === studentId);
      const quiz = computeStudentQuizAverage(attendedSessionIds, data.polls, studentPollResps);

      result.push({
        profile: prof,
        groups,
        totalSessions,
        attendedSessions,
        attendanceRate,
        totalMinutes,
        participationsCount,
        quizSummaryLabel: quiz.label
      });
    }

    return result.sort((a, b) => a.profile.full_name.localeCompare(b.profile.full_name, 'ar'));
  }, [data, teacherId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      if (filterGroupId !== 'all' && !s.groups.some((g) => g.id === filterGroupId)) return false;
      if (!q) return true;
      return (
        s.profile.full_name.toLowerCase().includes(q) ||
        s.profile.email.toLowerCase().includes(q) ||
        (s.profile.whatsapp_phone || '').includes(q)
      );
    });
  }, [filterGroupId, search, students]);

  const openEditStudentModal = (student: ProfileRow) => {
    setEditingStudent({
      profile: student,
      fullName: student.full_name || '',
      email: student.email || '',
      whatsapp: student.whatsapp_phone || ''
    });
  };

  const handleSaveStudentEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !editingStudent) return;
    const cleanName = editingStudent.fullName.trim();
    const cleanEmail = editingStudent.email.trim().toLowerCase();
    const rawWa = editingStudent.whatsapp.trim();

    if (cleanName.length < 2) {
      toast('الاسم الكامل يجب أن يكون حرفين على الأقل', 'err');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast('أدخل بريداً إلكترونياً صحيحاً', 'err');
      return;
    }
    if (rawWa && !isValidWhatsAppPhone(rawWa)) {
      toast('صيغة رقم الواتساب غير صحيحة (10 إلى 15 رقماً)', 'err');
      return;
    }

    setSavingStudentEdit(true);
    const { error } = await supabase.rpc('teacher_update_student_profile', {
      p_student_id: editingStudent.profile.id,
      p_full_name: cleanName,
      p_email: cleanEmail,
      p_whatsapp: rawWa === '' ? '' : normalizeWhatsApp(rawWa)
    });
    setSavingStudentEdit(false);

    if (error) {
      toast(translateSupabaseAuthError(error), 'err');
      return;
    }
    toast(`تم تحديث بيانات الطالب «${cleanName}»`, 'ok');
    setEditingStudent(null);
    await onRefresh();
  };

  const openCreateStudentModal = () => {
    const fallbackGroup = data.groups.find((g) => {
      const cnt = groupStudentCounts.get(g.id) || 0;
      return g.max_students == null || cnt < g.max_students;
    });
    const initialGroup =
      addGroupId &&
      (() => {
        const sel = data.groups.find((g) => g.id === addGroupId);
        if (!sel) return false;
        const cnt = groupStudentCounts.get(sel.id) || 0;
        return sel.max_students == null || cnt < sel.max_students;
      })()
        ? addGroupId
        : fallbackGroup?.id || '';
    setCreateStudentModal({
      fullName: '',
      email: '',
      password: '',
      showPassword: false,
      whatsapp: '',
      groupId: initialGroup
    });
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !createStudentModal) return;
    const cleanName = createStudentModal.fullName.trim();
    const cleanEmail = createStudentModal.email.trim().toLowerCase();
    const cleanPassword = createStudentModal.password;
    const rawWa = createStudentModal.whatsapp.trim();

    if (cleanName.length < 2) {
      toast('الاسم الكامل يجب أن يكون حرفين على الأقل', 'err');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast('أدخل بريداً إلكترونياً صحيحاً', 'err');
      return;
    }
    if (cleanPassword.length < 6) {
      toast('كلمة المرور يجب أن لا تقل عن 6 أحرف', 'err');
      return;
    }
    if (rawWa && !isValidWhatsAppPhone(rawWa)) {
      toast('صيغة رقم الواتساب غير صحيحة (10 إلى 15 رقماً)', 'err');
      return;
    }

    setCreatingStudent(true);
    try {
      const { error } = await supabase.rpc('teacher_create_student_account', {
        p_full_name: cleanName,
        p_email: cleanEmail,
        p_password: cleanPassword,
        p_whatsapp: rawWa === '' ? null : normalizeWhatsApp(rawWa),
        p_group_id: createStudentModal.groupId || null
      });
      if (error) {
        toast(translateSupabaseAuthError(error), 'err');
        return;
      }
      toast(`تم إنشاء وتفعيل حساب الطالب «${cleanName}» بنجاح`, 'ok');
      setCreateStudentModal(null);
      await onRefresh();
    } finally {
      setCreatingStudent(false);
    }
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addGroupId) {
      toast('اختر مجموعة أولاً لإضافة الطالب إليها', 'err');
      return;
    }
    setAdding(true);
    const res = await addStudentToGroup(addGroupId, addEmail, data.profilesMap);
    setAdding(false);
    if (res.error) {
      toast(res.error, 'err');
      return;
    }
    setAddEmail('');
    await onRefresh();
    toast(`تمت إضافة ${res.student?.full_name || 'الطالب'} إلى المجموعة`, 'ok');
  };

  const handleRemoveFromGroup = async (studentId: string, groupId: string, groupName: string) => {
    if (!supabase) return;
    const { error } = await supabase
      .from('group_members')
      .delete()
      .eq('group_id', groupId)
      .eq('student_id', studentId);
    if (error) {
      toast(error.message || 'تعذر إزالة الطالب من المجموعة', 'err');
      return;
    }
    await onRefresh();
    toast(`تمت إزالة الطالب من مجموعة «${groupName}»`, 'ok');
  };

  const openStudentDetailModal = (item: StudentAggregated) => {
    const body = el('div', { style: 'display:flex;flex-direction:column;gap:14px;direction:rtl' });

    const header = el(
      'div',
      {
        style:
          'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.08);background:#1b1f2a'
      },
      `<div><div style="font-size:15px;font-weight:700;color:#F4F7FF">${esc(
        item.profile.full_name || 'طالب'
      )}</div><div dir="ltr" style="font-size:12px;color:#A8B6D8;margin-top:2px">${esc(
        item.profile.email
      )}</div></div>` +
        `<div style="text-align:left;font-size:12px;color:#34D399;font-weight:700">${item.totalMinutes} دقيقة حضور</div>`
    );
    body.appendChild(header);

    const kpiGrid = el(
      'div',
      { style: 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px' },
      [
        ['إجمالي الحصص', `${item.attendedSessions} / ${item.totalSessions}`],
        ['نسبة الحضور', `${item.attendanceRate}%`],
        ['عدد المشاركات', `${item.participationsCount}`],
        ['متوسط الاختبارات السريعة', item.quizSummaryLabel]
      ]
        .map(
          ([lbl, val]) =>
            `<div style="border:1px solid rgba(255,255,255,.08);border-radius:12px;padding:10px 12px;background:#0A1226">` +
            `<div style="font-size:11px;color:#A8B6D8">${esc(lbl)}</div>` +
            `<div style="font-size:15px;font-weight:700;color:#F4F7FF;margin-top:4px;font-variant-numeric:tabular-nums">${esc(
              val
            )}</div></div>`
        )
        .join('')
    );
    body.appendChild(kpiGrid);

    const grpWrap = el('div', { style: 'display:flex;flex-direction:column;gap:8px' });
    grpWrap.appendChild(
      el('div', { style: 'font-size:12px;font-weight:700;color:#A8B6D8' }, 'المجموعات المنضم إليها:')
    );

    if (!item.groups.length) {
      grpWrap.appendChild(el('div', { style: 'font-size:12px;color:#7286B3' }, 'غير منضم لأي مجموعة حالياً.'));
    } else {
      item.groups.forEach((g) => {
        const row = el('div', {
          style:
            'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.08);background:#0A1226'
        });
        row.appendChild(el('span', { style: 'font-size:13px;font-weight:600;color:#F4F7FF' }, esc(g.name)));
        const rmBtn = el(
          'button',
          { class: 'nb-btn danger', style: 'height:30px;padding:0 10px;font-size:11px' },
          'إزالة من المجموعة'
        );
        rmBtn.onclick = async () => {
          rmBtn.setAttribute('disabled', 'disabled');
          await handleRemoveFromGroup(item.profile.id, g.id, g.name);
          row.remove();
          if (!grpWrap.querySelector('button')) nbCloseModal();
        };
        row.appendChild(rmBtn);
        grpWrap.appendChild(row);
      });
    }
    body.appendChild(grpWrap);

    nbModal(`تفاصيل الطالب — ${item.profile.full_name}`, 'user', body, [
      { label: 'إغلاق', icon: 'check', cls: 'primary', onClick: nbCloseModal }
    ]);
  };

  const selectedAddGroup = data.groups.find((g) => g.id === addGroupId);

  return (
    <div className="space-y-5">
      {/* Add Student by Email or Share Group Code */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              إضافة طالب إلى مجموعة
            </h2>
            <p className="text-xs text-[#A8B6D8]">
              أضف الطالب مباشرة عبر بريده الإلكتروني أو انسخ له كود الانضمام الخاص بالمجموعة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openCreateStudentModal}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-3.5 text-xs font-bold text-[#06231A] hover:brightness-105 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>إنشاء حساب طالب جديد</span>
            </button>
            {selectedAddGroup && (
              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(
                    selectedAddGroup.invite_code,
                    `تم نسخ كود مجموعة «${selectedAddGroup.name}»: ${selectedAddGroup.invite_code}`
                  )
                }
                className="inline-flex h-9 items-center gap-2 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5 text-[#2E7CF6]" />
                <span>كود المجموعة:</span>
                <span dir="ltr" className="font-mono text-[#FBBF24]">
                  {selectedAddGroup.invite_code}
                </span>
              </button>
            )}
          </div>
        </div>

        {data.groups.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#050A18] p-4 text-xs text-[#A8B6D8]">
            <span>أنشئ مجموعة دراسية أولاً لتتمكن من إضافة الطلاب إليها.</span>
            <button
              type="button"
              onClick={onOpenGroupsTab}
              className="rounded-lg bg-[#2E7CF6] px-3.5 py-2 font-bold text-[#050A18] whitespace-nowrap shrink-0 cursor-pointer"
            >
              الانتقال إلى المجموعات
            </button>
          </div>
        ) : (
          <form onSubmit={handleAddStudent} className="grid gap-3 md:grid-cols-12">
            <div className="md:col-span-4">
              <select
                value={addGroupId}
                onChange={(e) => setAddGroupId(e.target.value)}
                className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
              >
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-5">
              <input
                type="email"
                dir="ltr"
                value={addEmail}
                onChange={(e) => setAddEmail(e.target.value)}
                placeholder="student@example.com"
                className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>
            <div className="md:col-span-3">
              <button
                type="submit"
                disabled={adding}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#2E7CF6] px-4 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <UserPlus className="h-4 w-4" />
                <span>{adding ? 'جارٍ الإضافة…' : 'إضافة الطالب'}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Search & Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم الطالب أو بريده الإلكتروني…"
            className="h-10 w-full rounded-xl border border-white/10 bg-[#0A1226] pr-10 pl-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
          />
        </div>
        <select
          value={filterGroupId}
          onChange={(e) => setFilterGroupId(e.target.value)}
          className="h-10 rounded-xl border border-white/10 bg-[#0A1226] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
        >
          <option value="all">كل المجموعات ({students.length})</option>
          {data.groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </div>

      {/* Students Table */}
      {filtered.length === 0 ? (
        <div className="nb-card p-10 text-center space-y-2">
          <Users className="mx-auto h-8 w-8 text-[#7286B3]" />
          <div className="text-sm font-bold text-[#F4F7FF]">لسه مفيش طلاب هنا</div>
          <p className="text-xs text-[#A8B6D8]">
            ضيف طلابك ببريدهم من فوق، أو ابعتلهم كود الدعوة وينضموا لمجموعتك على طول.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0A1226]">
          <table className="w-full text-right text-sm">
            <thead>
              <tr className="border-b border-white/[0.08] bg-[#0A1226] text-xs font-semibold text-[#A8B6D8]">
                <th className="px-4 py-3">الطالب</th>
                <th className="px-4 py-3">المجموعات</th>
                <th className="px-4 py-3">الحصص والحضور</th>
                <th className="px-4 py-3">المشاركات</th>
                <th className="px-4 py-3">الاختبارات السريعة</th>
                <th className="px-4 py-3 text-left">إجراء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {filtered.map((item) => (
                <tr key={item.profile.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-bold text-[#F4F7FF]">{item.profile.full_name || 'طالب'}</div>
                    <div dir="ltr" className="text-xs text-[#A8B6D8] text-right">
                      {item.profile.email}
                    </div>
                    {item.profile.whatsapp_phone && (
                      <div dir="ltr" className="text-[12px] font-mono text-[#34D399] text-right nb-tabular">
                        +{item.profile.whatsapp_phone}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-[#C9D6F5]">
                    {item.groups.map((g) => g.name).join(' · ')}
                  </td>
                  <td className="px-4 py-3 text-xs nb-tabular">
                    <span className="font-bold text-[#34D399]">{item.attendanceRate}%</span>
                    <span className="text-[#A8B6D8]">
                      {' '}
                      · {item.attendedSessions}/{item.totalSessions} حصة · {item.totalMinutes} د
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-[#F4F7FF] nb-tabular">
                    {item.participationsCount}
                  </td>
                  <td className="px-4 py-3 text-xs text-[#FBBF24] nb-tabular">{item.quizSummaryLabel}</td>
                  <td className="px-4 py-3 text-left">
                    <div className="flex items-center justify-end gap-1.5">
                      <StudentReportButton studentId={item.profile.id} studentName={item.profile.full_name} />
                      <button
                        type="button"
                        onClick={() => openEditStudentModal(item.profile)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2E7CF6]/30 bg-[#2E7CF6]/12 px-2.5 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 whitespace-nowrap cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>تعديل</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openStudentDetailModal(item)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/50 hover:text-[#2E7CF6] whitespace-nowrap cursor-pointer"
                      >
                        <span>عرض التفاصيل</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Teacher Edit Student Modal */}
      {editingStudent && (
        <div
          dir="rtl"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <form
            onSubmit={handleSaveStudentEdit}
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
              <div>
                <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  تعديل بيانات الطالب
                </h2>
                <p className="text-xs text-[#A8B6D8]">{editingStudent.profile.full_name}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الاسم الكامل</label>
                <input
                  type="text"
                  required
                  value={editingStudent.fullName}
                  onChange={(e) => setEditingStudent({ ...editingStudent, fullName: e.target.value })}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">البريد الإلكتروني</label>
                <input
                  type="email"
                  dir="ltr"
                  required
                  value={editingStudent.email}
                  onChange={(e) => setEditingStudent({ ...editingStudent, email: e.target.value })}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">رقم الواتساب</label>
                <input
                  type="tel"
                  dir="ltr"
                  value={editingStudent.whatsapp}
                  onChange={(e) => setEditingStudent({ ...editingStudent, whatsapp: e.target.value })}
                  placeholder="01012345678 (أو اتركه فارغاً للإزالة)"
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] pt-3">
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingStudentEdit}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{savingStudentEdit ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create New Student Account Modal */}
      {createStudentModal && (
        <div
          dir="rtl"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm overflow-y-auto"
        >
          <form
            onSubmit={handleCreateStudent}
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4 my-auto"
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
              <div>
                <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  إنشاء حساب طالب جديد
                </h2>
                <p className="text-xs text-[#A8B6D8]">
                  يُفعَّل الحساب فوراً ليتمكن الطالب من الدخول مباشرة بالبريد وكلمة المرور.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateStudentModal(null)}
                className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الاسم الكامل للطالب</label>
                <input
                  type="text"
                  required
                  value={createStudentModal.fullName}
                  onChange={(e) => setCreateStudentModal({ ...createStudentModal, fullName: e.target.value })}
                  placeholder="أحمد محمود"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">البريد الإلكتروني</label>
                <input
                  type="email"
                  dir="ltr"
                  required
                  value={createStudentModal.email}
                  onChange={(e) => setCreateStudentModal({ ...createStudentModal, email: e.target.value })}
                  placeholder="student@example.com"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-[#A8B6D8]">كلمة المرور (6 أحرف على الأقل)</label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCreateStudentModal({
                          ...createStudentModal,
                          password: generateStudentPassword(10),
                          showPassword: true
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-0.5 text-[12px] font-semibold text-[#2E7CF6] hover:bg-white/[0.1] cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>توليد عشوائي</span>
                    </button>
                    {createStudentModal.email.trim() && createStudentModal.password.length >= 6 && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyToClipboard(
                            `البريد: ${createStudentModal.email.trim()}\nكلمة المرور: ${createStudentModal.password}`,
                            'تم نسخ بيانات دخول الطالب'
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-0.5 text-[12px] font-semibold text-[#34D399] hover:bg-white/[0.1] cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        <span>نسخ البيانات</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <input
                    type={createStudentModal.showPassword ? 'text' : 'password'}
                    dir="ltr"
                    required
                    minLength={6}
                    value={createStudentModal.password}
                    onChange={(e) => setCreateStudentModal({ ...createStudentModal, password: e.target.value })}
                    placeholder="••••••"
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] pl-10 pr-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setCreateStudentModal({
                        ...createStudentModal,
                        showPassword: !createStudentModal.showPassword
                      })
                    }
                    title={createStudentModal.showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                  >
                    {createStudentModal.showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">رقم الواتساب (اختياري)</label>
                <input
                  type="tel"
                  dir="ltr"
                  value={createStudentModal.whatsapp}
                  onChange={(e) => setCreateStudentModal({ ...createStudentModal, whatsapp: e.target.value })}
                  placeholder="01012345678"
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">
                  إلحاق بالمجموعة (اختياري)
                </label>
                <select
                  value={createStudentModal.groupId}
                  onChange={(e) => setCreateStudentModal({ ...createStudentModal, groupId: e.target.value })}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                >
                  <option value="">بدون مجموعة حالياً</option>
                  {data.groups.map((g) => {
                    const count = groupStudentCounts.get(g.id) || 0;
                    const isFull = g.max_students != null && count >= g.max_students;
                    const cap =
                      g.max_students != null
                        ? ` (${count}/${g.max_students}${isFull ? ' - مكتملة' : ''})`
                        : ` (${count})`;
                    return (
                      <option key={g.id} value={g.id} disabled={isFull}>
                        {g.name}
                        {cap}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] pt-3">
              <button
                type="button"
                onClick={() => setCreateStudentModal(null)}
                className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={creatingStudent}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-5 text-xs font-bold text-[#06231A] hover:brightness-105 disabled:opacity-50 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>{creatingStudent ? 'جارٍ الإنشاء…' : 'إنشاء حساب الطالب'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

/* ========================================================================== */
/* Tab 2: إدارة المجموعات (GroupsTab)                                         */
/* ========================================================================== */

interface GroupFormState {
  id?: string;
  name: string;
  subject: string;
  description: string;
  maxStudents: string;
  scheduleSlots: GroupScheduleSlot[];
  recurringWeekly: boolean;
  price: string;
  perSessionPrice: string;
  bundleSessionsCount: string;
  bundleDurationMonths: string;
  allowBundlePayment: boolean;
  allowPerSessionPayment: boolean;
  requiresCoupon: boolean;
  autoCreateSessions: boolean;
  autoCreateWeeks: number;
  isOpenForJoin: boolean;
  autoApproveMode: 'default' | 'auto' | 'manual';
  teacherNotes: string;
}

const EMPTY_GROUP_FORM: GroupFormState = {
  name: '',
  subject: '',
  description: '',
  maxStudents: '',
  scheduleSlots: [],
  recurringWeekly: true,
  price: '0',
  perSessionPrice: '0',
  bundleSessionsCount: '4',
  bundleDurationMonths: '0',
  allowBundlePayment: true,
  allowPerSessionPayment: true,
  requiresCoupon: false,
  autoCreateSessions: false,
  autoCreateWeeks: 4,
  isOpenForJoin: true,
  autoApproveMode: 'default',
  teacherNotes: ''
};

const GroupsTab: React.FC<{
  teacherId: string;
  data: TeacherWorkspaceData;
  groupStudentCounts: Map<string, number>;
  onRefresh: () => Promise<void>;
}> = ({ teacherId, data, groupStudentCounts, onRefresh }) => {
  const [createForm, setCreateForm] = useState<GroupFormState>(EMPTY_GROUP_FORM);
  const [showCreateAdvanced, setShowCreateAdvanced] = useState(false);
  const [creating, setCreating] = useState(false);

  const [editModal, setEditModal] = useState<GroupFormState | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expandedMembersGroupId, setExpandedMembersGroupId] = useState<string | null>(null);
  const [cardEmailInputs, setCardEmailInputs] = useState<Record<string, string>>({});
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);

  const parseGroupPayload = (form: GroupFormState) => {
    const cleanName = form.name.trim();
    if (!cleanName) return { error: 'أدخل اسم المجموعة أولاً' };

    let maxStudents: number | null = null;
    if (form.maxStudents.trim() !== '') {
      const parsedMax = Number(form.maxStudents.trim());
      if (!Number.isInteger(parsedMax) || parsedMax < 1) {
        return { error: 'الحد الأقصى للطلاب يجب أن يكون رقماً صحيحاً (1 فأكثر) أو فارغاً لمفتوح.' };
      }
      maxStudents = parsedMax;
    }

    const cleanSlots = form.scheduleSlots.map((s, idx) => ({
      id: s.id || `slot-${idx}`,
      day: s.day,
      time: s.time || '18:00',
      duration_minutes: Math.max(10, Math.min(480, Number(s.duration_minutes) || 60))
    }));
    const legacyDays = Array.from(new Set(cleanSlots.map((s) => s.day)));
    const legacyTime = cleanSlots[0]?.time || null;
    const legacyDuration = cleanSlots[0]?.duration_minutes || 60;
    const priceNum = Math.max(0, Number(form.price) || 0);
    const perSessionPriceNum = Math.max(0, Number(form.perSessionPrice) || 0);
    const bundleCountNum = Math.max(1, Math.min(200, Number(form.bundleSessionsCount) || 4));

    const autoApproveOverride =
      form.autoApproveMode === 'auto' ? true : form.autoApproveMode === 'manual' ? false : null;

    return {
      legacyPayload: {
        name: cleanName,
        subject: form.subject.trim() || null,
        description: form.description.trim(),
        max_students: maxStudents,
        schedule_days: legacyDays,
        schedule_time: legacyTime,
        session_duration_minutes: legacyDuration,
        is_open_for_join: form.isOpenForJoin,
        auto_approve_override: autoApproveOverride,
        teacher_notes: form.teacherNotes.trim() || null
      },
      extendedPayload: {
        schedule_slots: cleanSlots,
        schedule_recurring_weekly: form.recurringWeekly,
        price: priceNum,
        per_session_price: perSessionPriceNum,
        bundle_sessions_count: bundleCountNum,
        bundle_duration_months: Math.max(0, Math.min(36, Number(form.bundleDurationMonths) || 0)) || null,
        allow_bundle_payment: form.allowBundlePayment,
        allow_per_session_payment: form.allowPerSessionPayment,
        requires_coupon: form.requiresCoupon
      }
    };
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const conflicts = findScheduleConflicts(createForm.scheduleSlots, data.groups);
    if (!confirmScheduleConflicts(conflicts, 'مواعيد المجموعة الجديدة بتتعارض مع مجموعات تانية عندك:')) return;
    const parsed = parseGroupPayload(createForm);
    if (!('legacyPayload' in parsed) || !parsed.legacyPayload) {
      toast(parsed.error || 'بيانات المجموعة غير صالحة', 'err');
      return;
    }

    setCreating(true);
    let insertedGroup: GroupRow | null = null;
    const firstTry = await supabase
      .from('groups')
      .insert({
        teacher_id: teacherId,
        ...parsed.legacyPayload,
        ...parsed.extendedPayload
      })
      .select('*')
      .single();

    if (firstTry.error) {
      const msg = String(firstTry.error.message || '').toLowerCase();
      if (msg.includes('schedule_slots') || msg.includes('requires_coupon') || msg.includes('column')) {
        const fallback = await supabase
          .from('groups')
          .insert({ teacher_id: teacherId, ...parsed.legacyPayload })
          .select('*')
          .single();
        if (fallback.error) {
          setCreating(false);
          toast(fallback.error.message || 'تعذر إنشاء المجموعة', 'err');
          return;
        }
        insertedGroup = fallback.data as GroupRow;
      } else {
        setCreating(false);
        toast(firstTry.error.message || 'تعذر إنشاء المجموعة', 'err');
        return;
      }
    } else {
      insertedGroup = firstTry.data as GroupRow;
    }

    // Auto-create scheduled sessions from slots if requested
    if (insertedGroup && createForm.autoCreateSessions && parsed.extendedPayload.schedule_slots.length > 0) {
      const weeks = createForm.recurringWeekly ? createForm.autoCreateWeeks : 1;
      const occurrences = generateUpcomingDatesForSlots(parsed.extendedPayload.schedule_slots, weeks);
      if (occurrences.length > 0) {
        const sessionRows = occurrences.map((occ) => ({
          teacher_id: teacherId,
          group_id: insertedGroup!.id,
          title: `${insertedGroup!.name} — حصة ${occ.slot.day}`,
          status: 'scheduled',
          scheduled_at: occ.iso,
          duration_minutes: occ.slot.duration_minutes,
          is_recurring_weekly: createForm.recurringWeekly,
          media_provider: 'p2p',
          waiting_room_enabled: true,
          students_can_draw: false,
          allowed_tools: DEFAULT_STUDENT_TOOLS,
          chat_enabled: true,
          follow_teacher: true
        }));
        const insSess = await supabase.from('sessions').insert(sessionRows);
        if (insSess.error) {
          const fallbackRows = sessionRows.map(({ duration_minutes: _d, is_recurring_weekly: _r, ...rest }) => rest);
          await supabase.from('sessions').insert(fallbackRows);
        }
      }
    }

    setCreating(false);
    setCreateForm(EMPTY_GROUP_FORM);
    setShowCreateAdvanced(false);
    await onRefresh();
    toast('تم إنشاء المجموعة ومواعيدها بنجاح', 'ok');
  };

  const openEditGroupModal = (group: GroupRow) => {
    setEditModal({
      id: group.id,
      name: group.name,
      subject: group.subject || '',
      description: group.description || '',
      maxStudents: group.max_students != null ? String(group.max_students) : '',
      scheduleSlots: normalizeGroupScheduleSlots(group),
      recurringWeekly: group.schedule_recurring_weekly !== false,
      price: String(group.price ?? 0),
      perSessionPrice: String(group.per_session_price ?? 0),
      bundleSessionsCount: String(group.bundle_sessions_count ?? 4),
      bundleDurationMonths: String(group.bundle_duration_months ?? 0),
      allowBundlePayment: group.allow_bundle_payment !== false,
      allowPerSessionPayment: group.allow_per_session_payment !== false,
      requiresCoupon: Boolean(group.requires_coupon),
      autoCreateSessions: false,
      autoCreateWeeks: 4,
      isOpenForJoin: group.is_open_for_join !== false,
      autoApproveMode:
        group.auto_approve_override === true
          ? 'auto'
          : group.auto_approve_override === false
          ? 'manual'
          : 'default',
      teacherNotes: group.teacher_notes || ''
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !editModal?.id) return;
    const conflicts = findScheduleConflicts(editModal.scheduleSlots, data.groups, editModal.id);
    if (!confirmScheduleConflicts(conflicts, 'مواعيد المجموعة بعد التعديل بتتعارض مع مجموعات تانية عندك:')) return;
    const parsed = parseGroupPayload(editModal);
    if (!('legacyPayload' in parsed) || !parsed.legacyPayload) {
      toast(parsed.error || 'بيانات المجموعة غير صالحة', 'err');
      return;
    }
    setSavingEdit(true);
    const firstTry = await supabase
      .from('groups')
      .update({ ...parsed.legacyPayload, ...parsed.extendedPayload })
      .eq('id', editModal.id);

    if (firstTry.error) {
      const msg = String(firstTry.error.message || '').toLowerCase();
      if (msg.includes('schedule_slots') || msg.includes('requires_coupon') || msg.includes('column')) {
        const fallback = await supabase
          .from('groups')
          .update(parsed.legacyPayload)
          .eq('id', editModal.id);
        if (fallback.error) {
          setSavingEdit(false);
          toast(fallback.error.message || 'تعذر تحديث إعدادات المجموعة', 'err');
          return;
        }
      } else {
        setSavingEdit(false);
        toast(firstTry.error.message || 'تعذر تحديث إعدادات المجموعة', 'err');
        return;
      }
    }

    setSavingEdit(false);
    setEditModal(null);
    await onRefresh();
    toast('تم تحديث إعدادات المجموعة بنجاح', 'ok');
  };

  const handleDeleteGroup = async (groupId: string) => {
    if (!supabase) return;
    setBusyGroupId(groupId);
    const { error } = await supabase.from('groups').delete().eq('id', groupId);
    setBusyGroupId(null);
    if (error) {
      toast(error.message || 'تعذر حذف المجموعة', 'err');
      return;
    }
    setConfirmDeleteId(null);
    await onRefresh();
    toast('تم حذف المجموعة', 'ok');
  };

  const handleCardAddMember = async (groupId: string) => {
    const email = cardEmailInputs[groupId] || '';
    setBusyGroupId(groupId);
    const res = await addStudentToGroup(groupId, email, data.profilesMap);
    setBusyGroupId(null);
    if (res.error) {
      toast(res.error, 'err');
      return;
    }
    setCardEmailInputs((prev) => ({ ...prev, [groupId]: '' }));
    await onRefresh();
    toast(`تمت إضافة ${res.student?.full_name || 'الطالب'} إلى المجموعة`, 'ok');
  };

  const handleRemoveMember = async (groupId: string, studentId: string) => {
    if (!supabase) return;
    setBusyGroupId(groupId);
    const { error } = await supabase
      .from('group_members')
      .delete()
      .eq('group_id', groupId)
      .eq('student_id', studentId);
    setBusyGroupId(null);
    if (error) {
      toast(error.message || 'تعذر إزالة الطالب', 'err');
      return;
    }
    await onRefresh();
    toast('تمت إزالة الطالب من المجموعة', 'ok');
  };

  return (
    <div className="space-y-5">
      {/* Create Group Form */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
            إنشاء مجموعة دراسية جديدة
          </h2>
          <button
            type="button"
            onClick={() => setShowCreateAdvanced((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#2E7CF6] hover:border-[#2E7CF6]/40 cursor-pointer"
          >
            <Calendar className="h-3.5 w-3.5" />
            <span>{showCreateAdvanced ? 'إخفاء المواعيد والإعدادات' : 'تحديد مواعيد كل حصة والتسعير'}</span>
          </button>
        </div>

        <form onSubmit={handleCreateGroup} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-12">
            <div className="md:col-span-4">
              <label className="mb-1 block text-[12px] font-semibold text-[#A8B6D8]">اسم المجموعة *</label>
              <input
                type="text"
                value={createForm.name}
                onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                placeholder="مثال: الصف الثالث الثانوي — أ"
                className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>
            <div className="md:col-span-3">
              <label className="mb-1 block text-[12px] font-semibold text-[#A8B6D8]">المادة / الصف (اختياري)</label>
              <input
                type="text"
                value={createForm.subject}
                onChange={(e) => setCreateForm({ ...createForm, subject: e.target.value })}
                placeholder="مثال: الرياضيات البحتة"
                className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block text-[12px] font-semibold text-[#A8B6D8]">أقصى عدد طلاب</label>
              <input
                type="number"
                min={1}
                dir="ltr"
                value={createForm.maxStudents}
                onChange={(e) => setCreateForm({ ...createForm, maxStudents: e.target.value })}
                placeholder="مفتوح"
                className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>
            <div className="md:col-span-3 flex items-end">
              <button
                type="submit"
                disabled={creating}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#2E7CF6] px-4 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>{creating ? 'جارٍ الإنشاء…' : 'إنشاء المجموعة'}</span>
              </button>
            </div>
          </div>

          {showCreateAdvanced && (
            <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#050A18] p-4">
              <GroupScheduleEditor
                slots={createForm.scheduleSlots}
                onChangeSlots={(scheduleSlots) => setCreateForm((p) => ({ ...p, scheduleSlots }))}
                recurringWeekly={createForm.recurringWeekly}
                onChangeRecurringWeekly={(recurringWeekly) =>
                  setCreateForm((p) => ({ ...p, recurringWeekly }))
                }
                price={createForm.price}
                onChangePrice={(price) => setCreateForm((p) => ({ ...p, price }))}
                perSessionPrice={createForm.perSessionPrice}
                onChangePerSessionPrice={(perSessionPrice) =>
                  setCreateForm((p) => ({ ...p, perSessionPrice }))
                }
                bundleSessionsCount={createForm.bundleSessionsCount}
                onChangeBundleSessionsCount={(bundleSessionsCount) =>
                  setCreateForm((p) => ({ ...p, bundleSessionsCount }))
                }
                bundleDurationMonths={createForm.bundleDurationMonths}
                onChangeBundleDurationMonths={(bundleDurationMonths) =>
                  setCreateForm((p) => ({ ...p, bundleDurationMonths }))
                }
                allowBundlePayment={createForm.allowBundlePayment}
                onChangeAllowBundlePayment={(allowBundlePayment) =>
                  setCreateForm((p) => ({ ...p, allowBundlePayment }))
                }
                allowPerSessionPayment={createForm.allowPerSessionPayment}
                onChangeAllowPerSessionPayment={(allowPerSessionPayment) =>
                  setCreateForm((p) => ({ ...p, allowPerSessionPayment }))
                }
                requiresCoupon={createForm.requiresCoupon}
                onChangeRequiresCoupon={(requiresCoupon) =>
                  setCreateForm((p) => ({ ...p, requiresCoupon }))
                }
                autoCreateSessions={createForm.autoCreateSessions}
                onChangeAutoCreateSessions={(autoCreateSessions) =>
                  setCreateForm((p) => ({ ...p, autoCreateSessions }))
                }
                autoCreateWeeks={createForm.autoCreateWeeks}
                onChangeAutoCreateWeeks={(autoCreateWeeks) =>
                  setCreateForm((p) => ({ ...p, autoCreateWeeks }))
                }
                showAutoCreateOption
              />

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#A8B6D8]">سياسة قبول الطلاب</label>
                  <select
                    value={createForm.autoApproveMode}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        autoApproveMode: e.target.value as GroupFormState['autoApproveMode']
                      })
                    }
                    className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  >
                    <option value="default">حسب إعداد المعلم العام</option>
                    <option value="auto">أي طالب يشترك مباشرة</option>
                    <option value="manual">لازم أراجع الطالب وأوافق الأول</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <label className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs cursor-pointer">
                    <span className="text-[#F4F7FF]">مفتوحة للتسجيل</span>
                    <input
                      type="checkbox"
                      checked={createForm.isOpenForJoin}
                      onChange={(e) => setCreateForm({ ...createForm, isOpenForJoin: e.target.checked })}
                      className="accent-[#34D399]"
                    />
                  </label>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#A8B6D8]">وصف المجموعة (اختياري)</label>
                  <input
                    type="text"
                    value={createForm.description}
                    onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                    placeholder="تفاصيل المنهج أو المستوى…"
                    className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#A8B6D8]">ملاحظات للطلاب (اختياري)</label>
                  <input
                    type="text"
                    value={createForm.teacherNotes}
                    onChange={(e) => setCreateForm({ ...createForm, teacherNotes: e.target.value })}
                    placeholder="مثال: إحضار الآلة الحاسبة…"
                    className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}
        </form>
      </section>

      {/* Groups Grid */}
      {data.groups.length === 0 ? (
        <div className="nb-card p-10 text-center space-y-2">
          <FolderKanban className="mx-auto h-8 w-8 text-[#7286B3]" />
          <div className="text-sm font-bold text-[#F4F7FF]">أنشئ أول مجموعة ليك</div>
          <p className="text-xs text-[#A8B6D8]">
            اعمل أول مجموعة من النموذج اللي فوق، وخد كود الدعوة وابعته لطلابك عشان يبدأوا معاك.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.groups.map((group) => {
            const count = groupStudentCounts.get(group.id) || 0;
            const maxStudents = group.max_students ?? null;
            const isFull = maxStudents !== null && count >= maxStudents;
            const isOpen = group.is_open_for_join !== false;
            const isP2P = count < 3;
            const members = data.members.filter((m) => m.group_id === group.id);
            const membersExpanded = expandedMembersGroupId === group.id;
            const scheduleText = formatGroupScheduleSlots(group);
            const pricingText = formatGroupPricingSummary(group);

            return (
              <article
                key={group.id}
                className="flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4"
              >
                <div className="space-y-3">
                  {/* Top Title + Smart P2P / Daily Indicator */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3
                          className="text-lg font-bold text-[#F4F7FF] truncate"
                          style={{ fontFamily: "'Cairo', sans-serif" }}
                        >
                          {group.name}
                        </h3>
                        {group.subject && (
                          <span className="text-[12px] font-semibold text-[#2E7CF6]">
                            · {group.subject}
                          </span>
                        )}
                        {!isOpen && (
                          <span className="text-[12px] font-bold text-[#FB7185]">· مغلقة للانضمام</span>
                        )}
                      </div>

                      <p className="text-xs text-[#A8B6D8]">
                        {group.description || 'بدون وصف'} ·{' '}
                        <span
                          className={`nb-tabular font-bold ${
                            isFull ? 'text-[#FB7185]' : 'text-[#F4F7FF]'
                          }`}
                        >
                          {maxStudents ? `${count} / ${maxStudents} طالب` : `${count} طالب (مفتوح)`}
                        </span>
                        {isFull && <span className="text-[#FB7185] font-semibold"> (مكتملة)</span>}
                      </p>

                      {pricingText && (
                        <div className="text-[11.5px] font-semibold text-[#FBBF24] nb-tabular">
                          {pricingText}
                        </div>
                      )}

                      {scheduleText && (
                        <div className="flex items-start gap-1.5 text-xs text-[#C9D6F5] nb-tabular">
                          <Clock className="mt-0.5 h-3.5 w-3.5 text-[#FBBF24] shrink-0" />
                          <span>{scheduleText}</span>
                        </div>
                      )}

                      {group.teacher_notes && (
                        <div className="rounded-lg border border-white/[0.06] bg-[#050A18] px-2.5 py-1.5 text-[12px] text-[#A8B6D8]">
                          ملاحظة للطلاب: <span className="text-[#C9D6F5]">{group.teacher_notes}</span>
                        </div>
                      )}
                    </div>

                    {/* Smart Automatic Media Provider Indicator */}
                    <div
                      className={`inline-flex items-center gap-1.5 text-[11.5px] font-bold whitespace-nowrap shrink-0 ${
                        isP2P ? 'text-[#34D399]' : 'text-[#2E7CF6]'
                      }`}
                    >
                      {isP2P ? <Radio className="h-3.5 w-3.5" /> : <Users className="h-3.5 w-3.5" />}
                      <span>{isP2P ? 'مكالمة مباشرة' : 'بث جماعي'}</span>
                    </div>
                  </div>

                  {/* Invite Code & Quick Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                    <div className="flex items-center gap-2 text-xs text-[#A8B6D8]">
                      <span>كود الدعوة:</span>
                      <span dir="ltr" className="font-mono font-bold text-[#FBBF24] nb-tabular">
                        {group.invite_code}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void copyToClipboard(group.invite_code, `تم نسخ كود الدعوة: ${group.invite_code}`)
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2.5 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/40 cursor-pointer whitespace-nowrap"
                      >
                        <Copy className="h-3 w-3 text-[#2E7CF6]" />
                        <span>نسخ الكود</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void copyToClipboard(buildJoinLink(group.invite_code), 'تم نسخ رابط دعوة المجموعة')
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2.5 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/40 cursor-pointer whitespace-nowrap"
                      >
                        <Link2 className="h-3 w-3 text-[#34D399]" />
                        <span>نسخ الرابط</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditGroupModal(group)}
                        title="إعدادات وتعديل المجموعة"
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2E7CF6]/30 bg-[#2E7CF6]/12 px-2.5 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 cursor-pointer whitespace-nowrap"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>إعدادات</span>
                      </button>
                      {confirmDeleteId === group.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busyGroupId === group.id}
                            onClick={() => void handleDeleteGroup(group.id)}
                            className="h-8 rounded-lg bg-[#FB7185] px-2.5 text-xs font-bold text-[#050A18] cursor-pointer"
                          >
                            تأكيد الحذف
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="h-8 rounded-lg border border-white/10 bg-[#050A18] px-2 text-xs text-[#A8B6D8] cursor-pointer"
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(group.id)}
                          title="حذف المجموعة"
                          className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#FB7185]/40 hover:text-[#FB7185] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Manage Group Members Directly Inside Card */}
                <div className="border-t border-white/[0.06] pt-3 space-y-3">
                  <button
                    type="button"
                    onClick={() => setExpandedMembersGroupId(membersExpanded ? null : group.id)}
                    className="flex w-full items-center justify-between text-xs font-bold text-[#2E7CF6] hover:underline cursor-pointer"
                  >
                    <span>
                      أعضاء المجموعة ({members.length}
                      {maxStudents ? ` / ${maxStudents}` : ''})
                    </span>
                    <span>{membersExpanded ? 'إخفاء' : 'عرض وإضافة'}</span>
                  </button>

                  {membersExpanded && (
                    <div className="space-y-3 rounded-xl border border-white/[0.06] bg-[#050A18] p-3">
                      <div className="flex gap-2">
                        <input
                          type="email"
                          dir="ltr"
                          value={cardEmailInputs[group.id] || ''}
                          onChange={(e) =>
                            setCardEmailInputs((prev) => ({ ...prev, [group.id]: e.target.value }))
                          }
                          placeholder="بريد الطالب لإضافته مباشرة…"
                          className="h-9 flex-1 rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={busyGroupId === group.id}
                          onClick={() => void handleCardAddMember(group.id)}
                          className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#2E7CF6] px-3 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>إضافة</span>
                        </button>
                      </div>

                      {members.length === 0 ? (
                        <div className="py-2 text-center text-xs text-[#7286B3]">
                          لسه مفيش طلاب في المجموعة دي — ابعتلهم كود الدعوة وينضموا على طول.
                        </div>
                      ) : (
                        <ul className="max-h-44 space-y-1.5 overflow-y-auto">
                          {members.map((m) => {
                            const prof = m.profiles || data.profilesMap.get(m.student_id);
                            return (
                              <li
                                key={m.id}
                                className="flex items-center justify-between gap-2 rounded-lg bg-[#0A1226] px-2.5 py-1.5 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-semibold text-[#F4F7FF]">
                                    {prof?.full_name || 'طالب'}
                                  </div>
                                  <div dir="ltr" className="truncate text-[12px] text-[#A8B6D8] text-right">
                                    {prof?.email || m.student_id}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  disabled={busyGroupId === group.id}
                                  onClick={() => void handleRemoveMember(group.id, m.student_id)}
                                  title="إزالة من المجموعة"
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[#FB7185]/30 bg-[#FB7185]/10 px-2 text-[12px] font-semibold text-[#FB7185] hover:bg-[#FB7185]/20 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  <UserMinus className="h-3 w-3" />
                                  <span>إزالة</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Rich Group Settings & Edit Modal */}
      {editModal && (
        <div
          dir="rtl"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm overflow-y-auto"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-2xl rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4 my-auto"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
              <div>
                <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  إعدادات المجموعة — {editModal.name}
                </h2>
                <p className="text-xs text-[#A8B6D8]">
                  حدّد السعة القصوى، مواعيد الحصص الفردية، التسعير، وحالة استقبال طلاب جدد.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">اسم المجموعة *</label>
                <input
                  type="text"
                  required
                  value={editModal.name}
                  onChange={(e) => setEditModal({ ...editModal, name: e.target.value })}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">المادة / المرحلة الدراسية</label>
                <input
                  type="text"
                  value={editModal.subject}
                  onChange={(e) => setEditModal({ ...editModal, subject: e.target.value })}
                  placeholder="مثال: الفيزياء — الصف الثالث"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">
                  أقصى عدد مسموح من الطلاب (فارغ = مفتوح)
                </label>
                <input
                  type="number"
                  min={1}
                  dir="ltr"
                  value={editModal.maxStudents}
                  onChange={(e) => setEditModal({ ...editModal, maxStudents: e.target.value })}
                  placeholder="مثال: 25"
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">سياسة قبول الطلاب</label>
                <select
                  value={editModal.autoApproveMode}
                  onChange={(e) =>
                    setEditModal({
                      ...editModal,
                      autoApproveMode: e.target.value as GroupFormState['autoApproveMode']
                    })
                  }
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                >
                  <option value="default">افتراضي (حسب إعداد ملف المعلم)</option>
                  <option value="auto">قبول تلقائي فوري لهذه المجموعة</option>
                  <option value="manual">مراجعة وموافقة يدوية من المعلم</option>
                </select>
              </div>
            </div>

            <GroupScheduleEditor
              slots={editModal.scheduleSlots}
              onChangeSlots={(scheduleSlots) => setEditModal({ ...editModal, scheduleSlots })}
              recurringWeekly={editModal.recurringWeekly}
              onChangeRecurringWeekly={(recurringWeekly) =>
                setEditModal({ ...editModal, recurringWeekly })
              }
              price={editModal.price}
              onChangePrice={(price) => setEditModal({ ...editModal, price })}
              perSessionPrice={editModal.perSessionPrice}
              onChangePerSessionPrice={(perSessionPrice) =>
                setEditModal({ ...editModal, perSessionPrice })
              }
              bundleSessionsCount={editModal.bundleSessionsCount}
              onChangeBundleSessionsCount={(bundleSessionsCount) =>
                setEditModal({ ...editModal, bundleSessionsCount })
              }
              bundleDurationMonths={editModal.bundleDurationMonths}
              onChangeBundleDurationMonths={(bundleDurationMonths) =>
                setEditModal({ ...editModal, bundleDurationMonths })
              }
              allowBundlePayment={editModal.allowBundlePayment}
              onChangeAllowBundlePayment={(allowBundlePayment) =>
                setEditModal({ ...editModal, allowBundlePayment })
              }
              allowPerSessionPayment={editModal.allowPerSessionPayment}
              onChangeAllowPerSessionPayment={(allowPerSessionPayment) =>
                setEditModal({ ...editModal, allowPerSessionPayment })
              }
              requiresCoupon={editModal.requiresCoupon}
              onChangeRequiresCoupon={(requiresCoupon) =>
                setEditModal({ ...editModal, requiresCoupon })
              }
            />

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex items-end">
                <label className="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs cursor-pointer">
                  <span className="font-semibold text-[#F4F7FF]">مفتوحة للتسجيل</span>
                  <input
                    type="checkbox"
                    checked={editModal.isOpenForJoin}
                    onChange={(e) => setEditModal({ ...editModal, isOpenForJoin: e.target.checked })}
                    className="accent-[#34D399]"
                  />
                </label>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">وصف المجموعة</label>
                <input
                  type="text"
                  value={editModal.description}
                  onChange={(e) => setEditModal({ ...editModal, description: e.target.value })}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">ملاحظات للطلاب</label>
                <input
                  type="text"
                  value={editModal.teacherNotes}
                  onChange={(e) => setEditModal({ ...editModal, teacherNotes: e.target.value })}
                  placeholder="تظهر للطلاب عند التسجيل"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] pt-3">
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-5 text-xs font-bold text-[#06231A] hover:brightness-105 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{savingEdit ? 'جارٍ الحفظ…' : 'حفظ إعدادات المجموعة'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

/* ========================================================================== */
/* Tab 3: إدارة الحصص (SessionsTab)                                           */
/* ========================================================================== */

const SessionsTab: React.FC<{
  teacherId: string;
  data: TeacherWorkspaceData;
  groupStudentCounts: Map<string, number>;
  onRefresh: () => Promise<void>;
}> = ({ teacherId, data, groupStudentCounts, onRefresh }) => {
  const [title, setTitle] = useState('');
  const [groupId, setGroupId] = useState<string>('');
  const [freeProvider, setFreeProvider] = useState<'p2p' | 'daily'>('p2p');
  const [startMode, setStartMode] = useState<'live' | 'scheduled'>('live');
  const [scheduledAt, setScheduledAt] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('60');
  const [price, setPrice] = useState('0');
  const [requiresCoupon, setRequiresCoupon] = useState(false);
  const [waitingRoom, setWaitingRoom] = useState(true);
  const [studentsCanDraw, setStudentsCanDraw] = useState(false);
  const [chatEnabled, setChatEnabled] = useState(true);
  const [followTeacher, setFollowTeacher] = useState(true);
  const [allowedTools, setAllowedTools] = useState<string[]>(DEFAULT_STUDENT_TOOLS);
  const [creating, setCreating] = useState(false);

  const [statusFilter, setStatusFilter] = useState<'all' | 'live' | 'scheduled' | 'ended'>('all');
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [preQuizModalSession, setPreQuizModalSession] = useState<SessionRow | null>(null);

  const derivedProvider = useMemo<'p2p' | 'daily'>(() => {
    if (!groupId) return freeProvider;
    const count = groupStudentCounts.get(groupId) || 0;
    return count < 3 ? 'p2p' : 'daily';
  }, [freeProvider, groupId, groupStudentCounts]);

  const selectedGroupCount = groupId ? groupStudentCounts.get(groupId) || 0 : 0;

  const toggleTool = (toolId: string) => {
    setAllowedTools((prev) =>
      prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId]
    );
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      toast('أدخل عنوان الحصة أولاً', 'err');
      return;
    }
    if (startMode === 'scheduled' && !scheduledAt) {
      toast('حدد موعد الحصة المجدولة', 'err');
      return;
    }

    setCreating(true);
    const nowIso = new Date().toISOString();
    const basePayload: Record<string, any> = {
      teacher_id: teacherId,
      group_id: groupId || null,
      title: cleanTitle,
      status: startMode,
      scheduled_at: startMode === 'scheduled' ? new Date(scheduledAt).toISOString() : null,
      started_at: startMode === 'live' ? nowIso : null,
      media_provider: derivedProvider,
      waiting_room_enabled: waitingRoom,
      students_can_draw: studentsCanDraw,
      allowed_tools: allowedTools.length ? allowedTools : DEFAULT_STUDENT_TOOLS,
      chat_enabled: chatEnabled,
      follow_teacher: followTeacher
    };

    const fullPayload = {
      ...basePayload,
      duration_minutes: Math.max(10, Math.min(480, Number(durationMinutes) || 60)),
      price: Math.max(0, Number(price) || 0),
      requires_coupon: requiresCoupon
    };

    let { error } = await supabase.from('sessions').insert(fullPayload).select('*').single();
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('duration_minutes') || msg.includes('requires_coupon') || msg.includes('column')) {
        const retry = await supabase.from('sessions').insert(basePayload).select('*').single();
        error = retry.error;
      }
    }
    setCreating(false);
    if (error) {
      toast(error.message || 'تعذر إنشاء الحصة', 'err');
      return;
    }

    setTitle('');
    setScheduledAt('');
    setPrice('0');
    setRequiresCoupon(false);
    await onRefresh();
    toast(startMode === 'live' ? 'تم إنشاء الحصة المباشرة بنجاح' : 'تمت جدولة الحصة بنجاح', 'ok');
  };

  const handleEnterOrStartSession = async (s: SessionRow) => {
    if (!supabase) return;
    if (s.status === 'scheduled') {
      setBusySessionId(s.id);
      const { error } = await supabase
        .from('sessions')
        .update({ status: 'live', started_at: s.started_at || new Date().toISOString(), ended_at: null })
        .eq('id', s.id);
      setBusySessionId(null);
      if (error) {
        toast(error.message || 'تعذر بدء الحصة', 'err');
        return;
      }
    }
    navigate(`/room/${encodeURIComponent(s.room_code)}`);
  };

  const handleReactivateSession = async (s: SessionRow, openRoom = false) => {
    if (!supabase) return;
    setBusySessionId(s.id);
    let errMsg: string | null = null;
    const rpc = await supabase.rpc('reactivate_session', { p_session_id: s.id, p_status: 'live' });
    if (rpc.error) {
      const fallback = await supabase
        .from('sessions')
        .update({ status: 'live', ended_at: null, started_at: new Date().toISOString() })
        .eq('id', s.id);
      if (fallback.error) errMsg = fallback.error.message;
    }
    setBusySessionId(null);
    if (errMsg) {
      toast(errMsg || 'تعذر إعادة تفعيل الحصة', 'err');
      return;
    }
    await onRefresh();
    toast(`تمت إعادة تفعيل حصة «${s.title}» وتعمل الآن كبث مباشر`, 'ok');
    if (openRoom) navigate(`/room/${encodeURIComponent(s.room_code)}`);
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!supabase) return;
    setBusySessionId(sessionId);
    const { error } = await supabase.from('sessions').delete().eq('id', sessionId);
    setBusySessionId(null);
    if (error) {
      toast(error.message || 'تعذر حذف الحصة', 'err');
      return;
    }
    setConfirmDeleteId(null);
    await onRefresh();
    toast('تم حذف الحصة بنجاح', 'ok');
  };

  const handleEndSession = async (s: SessionRow) => {
    if (!supabase) return;
    setBusySessionId(s.id);
    const { error } = await supabase
      .from('sessions')
      .update({ status: 'ended', ended_at: new Date().toISOString() })
      .eq('id', s.id);
    setBusySessionId(null);
    if (error) {
      toast(error.message || 'تعذر إنهاء الحصة', 'err');
      return;
    }
    await onRefresh();
    toast(`تم إنهاء حصة «${s.title}»`, 'ok');
  };

  const latestSnapshotBySession = useMemo(() => {
    const map = new Map<string, BoardSnapshotRow>();
    for (const snap of data.snapshots) {
      if (!map.has(snap.session_id)) map.set(snap.session_id, snap);
    }
    return map;
  }, [data.snapshots]);

  const groupNameMap = useMemo(() => new Map(data.groups.map((g) => [g.id, g.name])), [data.groups]);

  const filteredSessions = useMemo(
    () =>
      (statusFilter === 'all' ? [...data.sessions] : data.sessions.filter((s) => s.status === statusFilter)).sort((a, b) => {
        if (a.status === 'live' && b.status !== 'live') return -1;
        if (b.status === 'live' && a.status !== 'live') return 1;
        const ta = new Date(a.scheduled_at || a.created_at).getTime();
        const tb = new Date(b.scheduled_at || b.created_at).getTime();
        const aEnded = a.status === 'ended'; const bEnded = b.status === 'ended';
        if (aEnded !== bEnded) return aEnded ? 1 : -1;
        return aEnded ? tb - ta : ta - tb;
      }),
    [data.sessions, statusFilter]
  );

  return (
    <div className="space-y-6">
      {/* Create Session Card */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
            إنشاء حصة تعليمية جديدة
          </h2>
          <div className="text-xs font-semibold text-[#A8B6D8]">
            نظام البث المختار:{' '}
            <span className={derivedProvider === 'p2p' ? 'text-[#34D399]' : 'text-[#2E7CF6]'}>
              {derivedProvider === 'p2p' ? 'مكالمة مباشرة (لعدد صغير)' : 'بث جماعي (لفصل كامل)'}
            </span>
          </div>
        </div>

        <form onSubmit={handleCreateSession} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-12">
            <div className="md:col-span-5">
              <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">عنوان الحصة</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="مثال: مراجعة التفاضل والتكامل — الحصة 4"
                className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>

            <div className="md:col-span-4">
              <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">المجموعة (أو حصة حرة)</label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
              >
                <option value="">حصة حرة بدون مجموعة</option>
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({groupStudentCounts.get(g.id) || 0} طلاب)
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">توقيت البدء</label>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-[#050A18] p-1">
                <button
                  type="button"
                  onClick={() => setStartMode('live')}
                  className={`h-8 rounded-lg text-xs font-bold cursor-pointer ${
                    startMode === 'live' ? 'bg-[#34D399] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  فورية الآن
                </button>
                <button
                  type="button"
                  onClick={() => setStartMode('scheduled')}
                  className={`h-8 rounded-lg text-xs font-bold cursor-pointer ${
                    startMode === 'scheduled' ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  مجدولة
                </button>
              </div>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-12 items-end">
            {!groupId ? (
              <div className="md:col-span-4">
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">
                  نظام البث للحصة الحرة
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-[#050A18] p-1">
                  <button
                    type="button"
                    onClick={() => setFreeProvider('p2p')}
                    className={`h-8 rounded-lg text-xs font-bold cursor-pointer ${
                      freeProvider === 'p2p' ? 'bg-[#34D399] text-[#050A18]' : 'text-[#A8B6D8]'
                    }`}
                  >
                    مكالمة مباشرة
                  </button>
                  <button
                    type="button"
                    onClick={() => setFreeProvider('daily')}
                    className={`h-8 rounded-lg text-xs font-bold cursor-pointer ${
                      freeProvider === 'daily' ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8]'
                    }`}
                  >
                    بث جماعي
                  </button>
                </div>
              </div>
            ) : (
              <div className="md:col-span-4 rounded-xl border border-white/[0.06] bg-[#050A18] px-3 py-2 text-xs text-[#A8B6D8]">
                تحديد تلقائي حسب المجموعة ({selectedGroupCount} طلاب):{' '}
                <strong className={derivedProvider === 'p2p' ? 'text-[#34D399]' : 'text-[#2E7CF6]'}>
                  {derivedProvider === 'p2p' ? 'مكالمة مباشرة (أقل من 3 طلاب)' : 'بث جماعي (3 طلاب أو أكتر)'}
                </strong>
              </div>
            )}

            {startMode === 'scheduled' && (
              <div className="md:col-span-4">
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">موعد الحصة</label>
                <input
                  type="datetime-local"
                  dir="ltr"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>
            )}

            <div className="md:col-span-2">
              <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">مدة الحصة (د)</label>
              <input
                type="number"
                min={10}
                max={480}
                dir="ltr"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">سعر الحصة (اختياري)</label>
              <input
                type="number"
                min={0}
                dir="ltr"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>

            <div className="md:col-span-4">
              <label className="flex h-10 items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs cursor-pointer">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#FBBF24]">
                  <Ticket className="h-3.5 w-3.5" />
                  <span>تتطلب كوبون دفع للدخول</span>
                </span>
                <input
                  type="checkbox"
                  checked={requiresCoupon}
                  onChange={(e) => setRequiresCoupon(e.target.checked)}
                  className="accent-[#FBBF24]"
                />
              </label>
            </div>

            {/* Policy Switches */}
            <div className="md:col-span-8 flex flex-wrap items-center gap-4 rounded-xl border border-white/[0.06] bg-[#050A18] px-3.5 py-2.5 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waitingRoom}
                  onChange={(e) => setWaitingRoom(e.target.checked)}
                  className="accent-[#2E7CF6]"
                />
                <span>تفعيل غرفة الانتظار</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={studentsCanDraw}
                  onChange={(e) => setStudentsCanDraw(e.target.checked)}
                  className="accent-[#2E7CF6]"
                />
                <span>السماح للطلاب بالرسم افتراضياً</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={chatEnabled}
                  onChange={(e) => setChatEnabled(e.target.checked)}
                  className="accent-[#2E7CF6]"
                />
                <span>تفعيل الشات</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={followTeacher}
                  onChange={(e) => setFollowTeacher(e.target.checked)}
                  className="accent-[#2E7CF6]"
                />
                <span>متابعة شاشة المعلم</span>
              </label>
            </div>
          </div>

          {/* Pre-selected Student Allowed Tools from TOOL_DEFS */}
          <div className="rounded-xl border border-white/[0.06] bg-[#050A18] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#F4F7FF]">
                الأدوات المسموحة للطلاب مسبقاً ({allowedTools.length} من {TOOL_DEFS.length})
              </span>
              <div className="flex items-center gap-2 text-[12px]">
                <button
                  type="button"
                  onClick={() => setAllowedTools(DEFAULT_STUDENT_TOOLS)}
                  className="rounded-md border border-white/10 bg-[#0A1226] px-2 py-1 text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                >
                  تحديد وتصفح فقط
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setAllowedTools(['selection', 'hand', 'freedraw', 'rectangle', 'ellipse', 'arrow', 'line', 'text', 'image', 'eraser', 'laser'])
                  }
                  className="rounded-md border border-white/10 bg-[#0A1226] px-2 py-1 text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                >
                  أدوات الرسم الأساسية
                </button>
                <button
                  type="button"
                  onClick={() => setAllowedTools(TOOL_DEFS.map((t) => t.id))}
                  className="rounded-md border border-white/10 bg-[#0A1226] px-2 py-1 text-[#2E7CF6] hover:bg-[#101B36] cursor-pointer"
                >
                  تحديد الكل
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-6">
              {TOOL_DEFS.map((t) => {
                const active = allowedTools.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleTool(t.id)}
                    className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[#2E7CF6]/50 bg-[#2E7CF6]/15 text-[#F4F7FF]'
                        : 'border-white/[0.06] bg-[#0A1226] text-[#A8B6D8] hover:text-[#F4F7FF]'
                    }`}
                  >
                    <span className="truncate">{t.name}</span>
                    {active && <Check className="h-3 w-3 shrink-0 text-[#2E7CF6]" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>{creating ? 'جارٍ إنشاء الحصة…' : startMode === 'live' ? 'إنشاء الحصة الآن' : 'حفظ الحصة المجدولة'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Filter & Sessions List */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
          قائمة الحصص ({filteredSessions.length})
        </h3>
        <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0A1226] p-1 text-xs">
          {(
            [
              ['all', 'الكل'],
              ['live', 'مباشرة'],
              ['scheduled', 'مجدولة'],
              ['ended', 'منتهية']
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setStatusFilter(id)}
              className={`h-8 rounded-lg px-3 font-bold transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === id ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {filteredSessions.length === 0 ? (
        <div className="nb-card p-10 text-center space-y-2">
          <Video className="mx-auto h-8 w-8 text-[#7286B3]" />
          <div className="text-sm font-bold text-[#F4F7FF]">لسه مفيش حصص هنا</div>
          <p className="text-xs text-[#A8B6D8]">اعمل حصة جديدة من النموذج اللي فوق، وهتلاقيها هنا جاهزة برابط الدعوة لطلابك.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredSessions.map((s) => {
            const latestSnap = latestSnapshotBySession.get(s.id);
            const gName = s.group_id ? groupNameMap.get(s.group_id) || 'مجموعة' : 'حصة حرة';
            const isBusy = busySessionId === s.id;
            const toolsCount = Array.isArray(s.allowed_tools) ? s.allowed_tools.length : 0;

            return (
              <article
                key={s.id}
                className="flex flex-col justify-between gap-4 nb-card p-4 sm:p-5 lg:flex-row lg:items-center"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`font-bold ${
                        s.status === 'live'
                          ? 'nb-live-pulse text-[#34D399]'
                          : s.status === 'scheduled'
                          ? 'text-[#2E7CF6]'
                          : 'text-[#A8B6D8]'
                      }`}
                    >
                      {sessionStatusText(s.status)}
                    </span>
                    <span className="text-[#7286B3]">·</span>
                    <span className="text-[#C9D6F5]">{gName}</span>
                    <span className="text-[#7286B3]">·</span>
                    <span className={s.media_provider === 'p2p' ? 'text-[#34D399]' : 'text-[#2E7CF6]'}>
                      {s.media_provider === 'p2p' ? 'مكالمة مباشرة' : 'بث جماعي'}
                    </span>
                    <span className="text-[#7286B3]">·</span>
                    <span dir="ltr" className="font-mono text-[#FBBF24] nb-tabular">
                      {s.room_code}
                    </span>
                  </div>

                  <h4
                    className="text-base font-bold text-[#F4F7FF] truncate"
                    style={{ fontFamily: "'Cairo', sans-serif" }}
                  >
                    {s.title}
                  </h4>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#A8B6D8] nb-tabular">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-[#7286B3]" />
                      {s.scheduled_at
                        ? `موعد: ${formatArDateTime(s.scheduled_at)}`
                        : `أُنشئت: ${formatArDateTime(s.created_at)}`}
                    </span>
                    <span>· {s.waiting_room_enabled ? 'غرفة انتظار مفعلة' : 'دخول مباشر'}</span>
                    <span>· {s.students_can_draw ? 'الرسم متاح' : 'القراءة فقط افتراضياً'}</span>
                    <span>· {toolsCount} أداة مسموحة</span>
                  </div>
                </div>

                {/* Session Action Buttons */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {s.status !== 'ended' ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleEnterOrStartSession(s)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-3.5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>{s.status === 'live' ? 'دخول الحصة' : 'بدء ودخول الحصة'}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleReactivateSession(s, false)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#34D399]/40 bg-[#34D399]/15 px-3.5 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/25 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>إعادة تفعيل الحصة</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleReactivateSession(s, true)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-3 text-xs font-bold text-[#06231A] hover:brightness-105 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>تفعيل ودخول</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      void copyToClipboard(buildJoinLink(s.room_code), `تم نسخ رابط دعوة الحصة (${s.room_code})`)
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/50 whitespace-nowrap cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5 text-[#34D399]" />
                    <span>نسخ رابط الدعوة</span>
                  </button>

                  {s.status === 'live' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleEndSession(s)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 px-3 text-xs font-semibold text-[#FB7185] hover:bg-[#FB7185]/20 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <Square className="h-3 w-3" />
                      <span>إنهاء الحصة</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!latestSnap}
                    title={
                      latestSnap
                        ? `فتح لقطة ${formatArDateTime(latestSnap.created_at)}`
                        : 'لسه مفيش لقطة سبورة محفوظة للحصة دي'
                    }
                    onClick={() => {
                      if (!latestSnap) return;
                      navigate(
                        `/room/${encodeURIComponent(s.room_code)}?snapshot=${encodeURIComponent(latestSnap.id)}`
                      );
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#FBBF24]/50 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
                  >
                    <Layers className="h-3.5 w-3.5 text-[#FBBF24]" />
                    <span>{latestSnap ? 'افتح آخر لقطة للسبورة' : 'لسه مفيش لقطة'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPreQuizModalSession(s)}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      data.preQuizSessionIds.has(s.id)
                        ? 'border-[#FBBF24]/50 bg-[#FBBF24]/15 text-[#FBBF24]'
                        : 'border-white/10 bg-[#050A18] text-[#F4F7FF] hover:border-[#FBBF24]/50'
                    }`}
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    <span>{data.preQuizSessionIds.has(s.id) ? 'اختبار الدخول (مفعّل)' : 'اختبار قبل الانتظار'}</span>
                  </button>

                  {confirmDeleteId === s.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDeleteSession(s.id)}
                        className="h-9 rounded-xl bg-[#FB7185] px-3 text-xs font-bold text-[#050A18] cursor-pointer"
                      >
                        تأكيد الحذف
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-2.5 text-xs text-[#A8B6D8] cursor-pointer"
                      >
                        إلغاء
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(s.id)}
                      title="حذف الحصة"
                      className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#FB7185]/40 hover:text-[#FB7185] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <SessionPreQuizManagerModal
        session={preQuizModalSession}
        currentUserId={teacherId}
        onClose={() => setPreQuizModalSession(null)}
        onSaved={() => void onRefresh()}
      />
    </div>
  );
};

/* ========================================================================== */
/* Tab 4: التقارير والتحليلات (ReportsTab)                                    */
/* ========================================================================== */

const ReportsTab: React.FC<{ data: TeacherWorkspaceData }> = ({ data }) => {
  const groupNameMap = useMemo(() => new Map(data.groups.map((g) => [g.id, g.name])), [data.groups]);
  const sessionMap = useMemo(() => new Map(data.sessions.map((s) => [s.id, s])), [data.sessions]);

  const studentOptions = useMemo(() => {
    const map = new Map<string, ProfileRow>();
    for (const p of data.profilesMap.values()) {
      if (p.role === 'student') map.set(p.id, p);
    }
    return Array.from(map.values()).sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar'));
  }, [data.profilesMap]);

  const reportRows = useMemo<AttendanceReportRow[]>(() => {
    const rows: AttendanceReportRow[] = [];

    for (const part of data.participants) {
      const sess = sessionMap.get(part.session_id);
      if (!sess) continue;

      const prof = data.profilesMap.get(part.user_id);
      const logs = data.engagementLogs.filter(
        (l) => l.session_id === sess.id && l.student_id === part.user_id
      );

      const handRaises = logs.filter((l) => l.event_type === 'hand_raise').length;
      const micCount = logs.filter((l) => l.event_type === 'mic_active').length;
      const drawCount = logs.filter((l) => l.event_type === 'draw_action').length;
      const chatTableCount = data.chatMessages.filter(
        (m) => m.session_id === sess.id && m.sender_id === part.user_id
      ).length;
      const chatLogCount = logs.filter((l) => l.event_type === 'chat_msg').length;
      const messagesCount = Math.max(chatTableCount, chatLogCount);

      const sessionPolls = data.polls.filter((p) => p.session_id === sess.id);
      const studentResponses = data.pollResponses.filter(
        (r) => r.session_id === sess.id && r.student_id === part.user_id
      );

      let pollGradedCount = 0;
      let pollCorrectCount = 0;
      let pollSummaryText = '—';
      if (sessionPolls.length > 0) {
        if (studentResponses.length === 0) {
          pollSummaryText = `0 / ${sessionPolls.length} (لم يُجب)`;
        } else {
          const pollById = new Map(sessionPolls.map((p) => [p.id, p]));
          const snippets: string[] = [];
          for (const resp of studentResponses) {
            const p = pollById.get(resp.poll_id);
            if (!p) continue;
            const ev = evaluatePollScore(p, resp);
            if (ev.hasCorrectKey) {
              pollGradedCount++;
              if (ev.isCorrect) pollCorrectCount++;
            }
            snippets.push(ev.answerLabel);
          }
          pollSummaryText =
            pollGradedCount > 0
              ? `${pollCorrectCount}/${sessionPolls.length} صحيح (${snippets.slice(0, 2).join('؛ ')})`
              : `${studentResponses.length}/${sessionPolls.length} (${snippets.slice(0, 2).join('؛ ')})`;
        }
      }

      rows.push({
        id: part.id,
        sessionId: sess.id,
        sessionTitle: sess.title,
        sessionStatus: sess.status,
        groupId: sess.group_id,
        groupName: sess.group_id ? groupNameMap.get(sess.group_id) || 'مجموعة' : 'حصة حرة',
        studentId: part.user_id,
        studentName: prof?.full_name || 'طالب',
        studentEmail: prof?.email || '',
        participantStatus: part.status,
        joinedAt: part.joined_at,
        admittedAt: part.admitted_at ?? null,
        leftAt: part.left_at,
        durationMinutes: computeDurationMinutes(part),
        handRaises,
        messagesCount,
        micCount,
        drawCount,
        pollAnswersCount: studentResponses.length,
        totalPollsInSession: sessionPolls.length,
        pollCorrectCount,
        pollGradedCount,
        pollSummaryText
      });
    }

    return rows.sort((a, b) => new Date(b.joinedAt).getTime() - new Date(a.joinedAt).getTime());
  }, [data, groupNameMap, sessionMap]);

  return (
    <StudentReportsAnalytics
      rows={reportRows}
      groups={data.groups}
      sessions={data.sessions}
      students={studentOptions}
    />
  );
};

/* ========================================================================== */
/* Tab 5: طلبات الطلاب (StudentRequestsTab)                                   */
/* ========================================================================== */

const StudentRequestsTab: React.FC<{
  data: TeacherWorkspaceData;
  autoApprove: boolean;
  teacherWhatsapp: string;
  onUpdateProfile: (args: { whatsappPhone?: string | null; autoApproveStudents?: boolean }) => Promise<{ error: string | null }>;
  onRefresh: () => Promise<void>;
}> = ({ data, autoApprove, teacherWhatsapp, onUpdateProfile, onRefresh }) => {
  const [filterStatus, setFilterStatus] = useState<'all' | 'pending' | 'approved' | 'rejected'>('pending');
  const [whatsappInput, setWhatsappInput] = useState(teacherWhatsapp);
  const [savingAuto, setSavingAuto] = useState(false);
  const [savingPhone, setSavingPhone] = useState(false);
  const [busyReqId, setBusyReqId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<StudentJoinRequestRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  useEffect(() => {
    setWhatsappInput(teacherWhatsapp);
  }, [teacherWhatsapp]);

  const groupNameMap = useMemo(() => new Map(data.groups.map((g) => [g.id, g.name])), [data.groups]);

  const filteredRequests = useMemo(() => {
    if (filterStatus === 'all') return data.joinRequests;
    return data.joinRequests.filter((r) => r.status === filterStatus);
  }, [data.joinRequests, filterStatus]);

  const pendingCount = useMemo(
    () => data.joinRequests.filter((r) => r.status === 'pending').length,
    [data.joinRequests]
  );

  const handleToggleAutoApprove = async () => {
    setSavingAuto(true);
    const nextVal = !autoApprove;
    const res = await onUpdateProfile({ autoApproveStudents: nextVal });
    setSavingAuto(false);
    if (res.error) {
      toast(res.error, 'err');
      return;
    }
    toast(
      nextVal
        ? 'تم تفعيل القبول التلقائي للطلاب الجدد'
        : 'تم تحويل الانضمام إلى المراجعة اليدوية',
      'ok'
    );
  };

  const handleSaveWhatsapp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (whatsappInput.trim() && !isValidWhatsAppPhone(whatsappInput)) {
      toast('أدخل رقم واتساب صحيحاً (10 إلى 15 رقماً)', 'err');
      return;
    }
    setSavingPhone(true);
    const res = await onUpdateProfile({ whatsappPhone: whatsappInput.trim() || null });
    setSavingPhone(false);
    if (res.error) {
      toast(res.error, 'err');
      return;
    }
    toast('تم حفظ رقم الواتساب الخاص بك', 'ok');
  };

  const handleReviewRequest = async (
    requestId: string,
    action: 'approve' | 'reject',
    reason?: string
  ) => {
    if (!supabase) return;
    setBusyReqId(requestId);
    const { error } = await supabase.rpc('teacher_review_student_request', {
      p_request_id: requestId,
      p_action: action,
      p_reason: reason?.trim() || null
    });
    setBusyReqId(null);
    if (error) {
      toast(error.message || 'تعذر معالجة طلب الطالب', 'err');
      return;
    }
    toast(action === 'approve' ? 'تم قبول الطالب وإضافته للمجموعة' : 'تم رفض طلب الانضمام', 'ok');
    setRejectTarget(null);
    setRejectReason('');
    await onRefresh();
  };

  const normalizedPreview = normalizeWhatsApp(whatsappInput);

  return (
    <div className="space-y-5">
      {/* Settings Strip: Auto-Approve Toggle + Teacher WhatsApp */}
      <section className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-6 rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              القبول التلقائي للطلاب الجدد
            </h2>
            <p className="text-xs leading-relaxed text-[#A8B6D8]">
              {autoApprove
                ? 'مفعّل: يُقبل الطالب فوراً ويُضاف إلى المجموعة التي اختارها عند التسجيل.'
                : 'معطّل: يصل الطلب هنا وتستلم رسالة تأكيد واتساب من الطالب قبل قبوله.'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoApprove}
            disabled={savingAuto}
            onClick={() => void handleToggleAutoApprove()}
            className={`relative inline-flex h-7 w-13 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
              autoApprove
                ? 'border-[#34D399]/60 bg-[#34D399]'
                : 'border-white/15 bg-[#050A18]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                autoApprove ? '-translate-x-7' : '-translate-x-1'
              }`}
            />
          </button>
        </div>

        <form
          onSubmit={handleSaveWhatsapp}
          className="lg:col-span-6 rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="teacher-wa-quick" className="text-sm font-bold text-[#F4F7FF]">
              رقم الواتساب لاستقبال تأكيدات الطلاب
            </label>
            {normalizedPreview && (
              <span dir="ltr" className="text-[12px] font-mono text-[#34D399]">
                wa.me/{normalizedPreview}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
              <input
                id="teacher-wa-quick"
                type="tel"
                dir="ltr"
                value={whatsappInput}
                onChange={(e) => setWhatsappInput(e.target.value)}
                placeholder="01012345678"
                className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={savingPhone}
              className="h-10 rounded-xl bg-[#2E7CF6] px-4 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {savingPhone ? 'جارٍ الحفظ…' : 'حفظ الرقم'}
            </button>
          </div>
        </form>
      </section>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
          طلبات انضمام الطلاب ({filteredRequests.length})
        </h3>
        <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0A1226] p-1 text-xs">
          {(
            [
              ['pending', `قيد الانتظار (${pendingCount})`],
              ['approved', 'المقبولون'],
              ['rejected', 'المرفوضون'],
              ['all', 'الكل']
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilterStatus(id)}
              className={`h-8 rounded-lg px-3 font-bold transition-colors whitespace-nowrap cursor-pointer ${
                filterStatus === id ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Requests List */}
      {filteredRequests.length === 0 ? (
        <div className="nb-card p-10 text-center space-y-2">
          <Inbox className="mx-auto h-8 w-8 text-[#7286B3]" />
          <div className="text-sm font-bold text-[#F4F7FF]">مفيش طلبات مستنية دلوقتي</div>
          <p className="text-xs text-[#A8B6D8]">
            أول ما طالب جديد يختار مجموعتك، طلبه هيوصلك هنا عشان تقبله ويدخل على طول.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRequests.map((req) => {
            const student = data.profilesMap.get(req.student_id);
            const groupName = groupNameMap.get(req.group_id) || 'مجموعة';
            const isBusy = busyReqId === req.id;
            const waUrl = buildWhatsAppUrl(
              student?.whatsapp_phone,
              `مرحباً ${student?.full_name || ''}، بخصوص طلب انضمامك لمجموعة ${groupName} على منصة Nagy Space.`
            );

            return (
              <article
                key={req.id}
                className="flex flex-col justify-between gap-4 nb-card p-4 sm:p-5 lg:flex-row lg:items-center"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-base font-bold text-[#F4F7FF]">
                      {student?.full_name || 'طالب جديد'}
                    </h4>
                    <span
                      className={`rounded-lg border px-2 py-0.5 text-[12px] font-bold ${
                        req.status === 'approved'
                          ? 'border-[#34D399]/35 bg-[#34D399]/12 text-[#34D399]'
                          : req.status === 'pending'
                          ? 'border-[#FBBF24]/35 bg-[#FBBF24]/12 text-[#FBBF24]'
                          : 'border-[#FB7185]/35 bg-[#FB7185]/12 text-[#FB7185]'
                      }`}
                    >
                      {req.status === 'approved'
                        ? 'مقبول'
                        : req.status === 'pending'
                        ? 'بانتظار الموافقة'
                        : 'مرفوض'}
                    </span>
                    <span className="rounded-lg border border-[#2E7CF6]/30 bg-[#2E7CF6]/10 px-2 py-0.5 text-[12px] font-semibold text-[#2E7CF6]">
                      {groupName}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#A8B6D8]">
                    {student?.email && (
                      <span dir="ltr" className="font-mono text-[#C9D6F5]">
                        {student.email}
                      </span>
                    )}
                    {student?.whatsapp_phone &&
                      (waUrl ? (
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          dir="ltr"
                          className="inline-flex items-center gap-1 font-mono text-[#34D399] hover:underline no-underline nb-tabular"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          <span>+{student.whatsapp_phone}</span>
                        </a>
                      ) : (
                        <span dir="ltr" className="font-mono text-[#34D399] nb-tabular">
                          +{student.whatsapp_phone}
                        </span>
                      ))}
                    <span className="nb-tabular">بتاريخ: {formatArDateTime(req.created_at)}</span>
                  </div>

                  {req.student_note && (
                    <div className="text-xs text-[#C9D6F5]">ملاحظة الطالب: {req.student_note}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {req.status !== 'approved' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleReviewRequest(req.id, 'approve')}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-4 text-xs font-bold text-[#06231A] hover:brightness-105 disabled:opacity-50 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>قبول</span>
                    </button>
                  )}
                  {req.status !== 'rejected' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setRejectTarget(req);
                        setRejectReason('');
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#FB7185]/35 bg-[#FB7185]/12 px-4 text-xs font-bold text-[#FB7185] hover:bg-[#FB7185]/20 disabled:opacity-50 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>رفض مع سبب</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div
          dir="rtl"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4">
            <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              رفض طلب انضمام الطالب
            </h2>
            <p className="text-xs leading-relaxed text-[#A8B6D8]">
              اكتب سبباً واضحاً يظهر للطالب{' '}
              <strong className="text-[#F4F7FF]">
                {data.profilesMap.get(rejectTarget.student_id)?.full_name || 'الطالب'}
              </strong>{' '}
              في شاشة حالة الحساب.
            </p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="مثال: المجموعة المختارة غير مناسبة للمستوى الحالي، يرجى التسجيل في مجموعة أخرى…"
              className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={busyReqId === rejectTarget.id}
                onClick={() => void handleReviewRequest(rejectTarget.id, 'reject', rejectReason)}
                className="h-9 rounded-xl bg-[#FB7185] px-4 text-xs font-bold text-[#050A18] hover:brightness-105 disabled:opacity-50 cursor-pointer"
              >
                {busyReqId === rejectTarget.id ? 'جارٍ التنفيذ…' : 'تأكيد الرفض'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
