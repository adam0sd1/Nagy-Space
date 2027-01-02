import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  BarChart3,
  Calendar,
  CalendarDays,
  Check,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Copy,
  Database,
  Edit3,
  Eye,
  EyeOff,
  FolderKanban,
  GraduationCap,
  KeyRound,
  Link2,
  MessageCircle,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Ticket,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X
} from 'lucide-react';
import { StudentReportButton } from '../components/StudentFullReport';
import { AssignmentsManager } from '../components/AssignmentsManager';
import { GeminiKeysSettings } from '../components/GeminiKeysSettings';
import { CouponsManager } from '../components/CouponsManager';
import { GroupScheduleEditor } from '../components/GroupScheduleEditor';
import { QuestionBanksManager } from '../components/QuestionBanksManager';
import { RoleGuard } from '../components/RoleGuard';
import { SessionPreQuizManagerModal } from '../components/SessionPreQuizManagerModal';
import { StudentReportsAnalytics } from '../components/StudentReportsAnalytics';
import { WeeklyCalendarTab } from '../components/WeeklyCalendarTab';
import { toast } from '../core/dom';
import { formatArDateTime } from '../features/reports-export';
import {
  buildJoinLink,
  computeDurationMinutes,
  copyToClipboard,
  countRollingWeekItems,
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
import { navigate } from '../router';
import { OrbitShell, OrbitKicker } from '../components/OrbitShell';
import { translateSupabaseAuthError, useAuth } from '../state/auth';
import type {
  AccountStatus,
  AttendanceReportRow,
  BoardSnapshotRow,
  ChatMessageRow,
  CouponRedemptionRow,
  CouponRow,
  EngagementLogRow,
  GroupRow,
  GroupScheduleSlot,
  PollResponseRow,
  PollRow,
  ProfileRow,
  SessionParticipantRow,
  SessionRow
} from '../types/classroom';

type AdminTabId =
  | 'requests'
  | 'teachers'
  | 'students'
  | 'groups'
  | 'sessions'
  | 'assignments'
  | 'banks'
  | 'calendar'
  | 'coupons'
  | 'reports'
  | 'ai';

interface AdminGroupMemberLite {
  id: string;
  group_id: string;
  student_id: string;
}

interface AdminJoinRequestLite {
  id: string;
  student_id: string;
  teacher_id: string;
  group_id: string;
  status: 'pending' | 'approved' | 'rejected';
}

interface ReasonModalState {
  target: ProfileRow;
  action: 'reject' | 'suspend';
  reason: string;
}

interface EditUserModalState {
  target: ProfileRow;
  fullName: string;
  email: string;
  whatsapp: string;
  role: 'teacher' | 'student';
  accountStatus: AccountStatus;
  autoApproveStudents: boolean;
  rejectionReason: string;
}

interface CreateUserModalState {
  role: 'teacher' | 'student';
  fullName: string;
  email: string;
  password: string;
  showPassword: boolean;
  whatsapp: string;
  autoApproveStudents: boolean;
  groupId: string;
}

function generateStrongPassword(length = 10): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$';
  const buf = new Uint32Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < length; i++) buf[i] = Math.floor(Math.random() * chars.length);
  }
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

function statusBadge(status: AccountStatus) {
  switch (status) {
    case 'approved':
      return { label: 'مفعّل', cls: 'border-[#34D399]/35 bg-[#34D399]/12 text-[#34D399]' };
    case 'pending':
      return { label: 'قيد المراجعة', cls: 'border-[#FBBF24]/35 bg-[#FBBF24]/12 text-[#FBBF24]' };
    case 'rejected':
      return { label: 'مرفوض', cls: 'border-[#FB7185]/35 bg-[#FB7185]/12 text-[#FB7185]' };
    case 'suspended':
      return { label: 'معلّق', cls: 'border-[#FB7185]/35 bg-[#FB7185]/15 text-[#FB7185]' };
  }
}

export const AdminDashboard: React.FC = () => {
  const { user, profile } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTabId>('requests');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [members, setMembers] = useState<AdminGroupMemberLite[]>([]);
  const [joinRequests, setJoinRequests] = useState<AdminJoinRequestLite[]>([]);
  const [participants, setParticipants] = useState<SessionParticipantRow[]>([]);
  const [polls, setPolls] = useState<PollRow[]>([]);
  const [pollResponses, setPollResponses] = useState<PollResponseRow[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageRow[]>([]);
  const [engagementLogs, setEngagementLogs] = useState<EngagementLogRow[]>([]);
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  const [couponRedemptions, setCouponRedemptions] = useState<CouponRedemptionRow[]>([]);
  const [snapshots, setSnapshots] = useState<BoardSnapshotRow[]>([]);
  const [couponsTablesUnavailable, setCouponsTablesUnavailable] = useState(false);
  const [couponsTablesError, setCouponsTablesError] = useState<string | null>(null);
  const [assignmentsCount, setAssignmentsCount] = useState(0);
  const [banksCount, setBanksCount] = useState(0);
  const [preQuizSessionIds, setPreQuizSessionIds] = useState<Set<string>>(new Set());

  const [teacherSearch, setTeacherSearch] = useState('');
  const [teacherStatusFilter, setTeacherStatusFilter] = useState<'all' | AccountStatus>('all');
  const [studentSearch, setStudentSearch] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] = useState<'all' | AccountStatus>('all');

  // Admin Groups CRUD state
  const [groupSearch, setGroupSearch] = useState('');
  const [groupTeacherFilter, setGroupTeacherFilter] = useState('all');
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupTeacherId, setNewGroupTeacherId] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupSubject, setNewGroupSubject] = useState('');
  const [newGroupMaxStudents, setNewGroupMaxStudents] = useState('');
  const [newGroupSlots, setNewGroupSlots] = useState<GroupScheduleSlot[]>([]);
  const [newGroupRecurring, setNewGroupRecurring] = useState(true);
  const [newGroupPrice, setNewGroupPrice] = useState('0');
  const [newGroupPerSessionPrice, setNewGroupPerSessionPrice] = useState('0');
  const [newGroupBundleCount, setNewGroupBundleCount] = useState('4');
  const [newGroupBundleMonths, setNewGroupBundleMonths] = useState('0');
  const [newGroupAutoApproveMode, setNewGroupAutoApproveMode] = useState<'default'|'auto'|'manual'>('default');
  const [newGroupAllowBundle, setNewGroupAllowBundle] = useState(true);
  const [newGroupAllowPerSession, setNewGroupAllowPerSession] = useState(true);
  const [newGroupRequiresCoupon, setNewGroupRequiresCoupon] = useState(false);
  const [newGroupAutoCreate, setNewGroupAutoCreate] = useState(false);
  const [newGroupAutoWeeks, setNewGroupAutoWeeks] = useState(4);
  const [newGroupOpenForJoin, setNewGroupOpenForJoin] = useState(true);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [editGroupModal, setEditGroupModal] = useState<{
    id: string;
    teacherId: string;
    name: string;
    subject: string;
    description: string;
    maxStudents: string;
    slots: GroupScheduleSlot[];
    recurring: boolean;
    price: string;
    perSessionPrice: string;
    bundleSessionsCount: string;
    bundleDurationMonths: string;
    autoApproveMode: 'default' | 'auto' | 'manual';
    allowBundlePayment: boolean;
    allowPerSessionPayment: boolean;
    requiresCoupon: boolean;
    isOpenForJoin: boolean;
  } | null>(null);
  const [savingGroupEdit, setSavingGroupEdit] = useState(false);
  const [expandedAdminMembersGroupId, setExpandedAdminMembersGroupId] = useState<string | null>(null);
  const [adminGroupMemberEmails, setAdminGroupMemberEmails] = useState<Record<string, string>>({});
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);

  // Admin Sessions CRUD state
  const [sessionSearch, setSessionSearch] = useState('');
  const [sessionStatusFilter, setSessionStatusFilter] = useState<'all' | 'live' | 'scheduled' | 'ended'>('all');
  const [showCreateSession, setShowCreateSession] = useState(false);
  const [newSessTeacherId, setNewSessTeacherId] = useState('');
  const [newSessGroupId, setNewSessGroupId] = useState('');
  const [newSessTitle, setNewSessTitle] = useState('');
  const [newSessMode, setNewSessMode] = useState<'live' | 'scheduled'>('live');
  const [newSessScheduledAt, setNewSessScheduledAt] = useState('');
  const [newSessDuration, setNewSessDuration] = useState('60');
  const [newSessPrice, setNewSessPrice] = useState('0');
  const [newSessRequiresCoupon, setNewSessRequiresCoupon] = useState(false);
  const [newSessProvider, setNewSessProvider] = useState<'p2p' | 'daily'>('p2p');
  const [newSessWaitingRoom, setNewSessWaitingRoom] = useState(true);
  const [creatingSession, setCreatingSession] = useState(false);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);
  const [preQuizModalSession, setPreQuizModalSession] = useState<SessionRow | null>(null);

  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [reasonModal, setReasonModal] = useState<ReasonModalState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProfileRow | null>(null);
  const [editModal, setEditModal] = useState<EditUserModalState | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [createModal, setCreateModal] = useState<CreateUserModalState | null>(null);
  const [creatingUser, setCreatingUser] = useState(false);

  const loadData = useCallback(async (silent = false) => {
    if (!supabase) return;
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const [
        profRes,
        grpRes,
        sessRes,
        memRes,
        reqRes,
        partRes,
        pollsRes,
        pollRespRes,
        chatRes,
        engRes,
        couponsRes,
        redemptionsRes,
        snapRes,
        assignCountRes,
        banksCountRes,
        sessionQuizzesRes
      ] = await Promise.all([
        supabase.from('profiles').select('*').order('created_at', { ascending: false }),
        supabase.from('groups').select('*').order('created_at', { ascending: false }),
        supabase.from('sessions').select('*').order('created_at', { ascending: false }),
        supabase.from('group_members').select('id, group_id, student_id'),
        supabase.from('student_join_requests').select('id, student_id, teacher_id, group_id, status'),
        supabase.from('session_participants').select('*'),
        supabase.from('polls').select('*'),
        supabase.from('poll_responses').select('*'),
        supabase.from('chat_messages').select('*'),
        supabase.from('engagement_logs').select('*'),
        supabase.from('coupons').select('*').order('created_at', { ascending: false }),
        supabase.from('coupon_redemptions').select('*').order('redeemed_at', { ascending: false }),
        supabase.from('board_snapshots').select('*').order('created_at', { ascending: false }),
        supabase.from('assignments').select('id', { count: 'exact', head: true }),
        supabase.from('question_banks').select('id', { count: 'exact', head: true }),
        supabase.from('session_quizzes').select('session_id, is_enabled')
      ]);

      if (profRes.error) throw profRes.error;
      setProfiles((profRes.data || []) as ProfileRow[]);
      setGroups((grpRes.data || []) as GroupRow[]);
      setSessions((sessRes.data || []) as SessionRow[]);
      setMembers((memRes.data || []) as AdminGroupMemberLite[]);
      setJoinRequests((reqRes.data || []) as AdminJoinRequestLite[]);
      setParticipants((partRes.data || []) as SessionParticipantRow[]);
      setPolls((pollsRes.data || []) as PollRow[]);
      setPollResponses((pollRespRes.data || []) as PollResponseRow[]);
      setChatMessages((chatRes.data || []) as ChatMessageRow[]);
      setEngagementLogs((engRes.data || []) as EngagementLogRow[]);
      setSnapshots((snapRes.data || []) as BoardSnapshotRow[]);

      const unavailable = isMissingCouponsTableError(couponsRes.error);
      const loadErrMsg = unavailable
        ? null
        : formatCouponsLoadError(couponsRes.error || redemptionsRes.error);
      setCouponsTablesUnavailable(unavailable);
      setCouponsTablesError(loadErrMsg);
      setCoupons(unavailable || couponsRes.error ? [] : ((couponsRes.data || []) as CouponRow[]));
      setCouponRedemptions(
        unavailable || redemptionsRes.error ? [] : ((redemptionsRes.data || []) as CouponRedemptionRow[])
      );

      setAssignmentsCount(!assignCountRes.error && typeof assignCountRes.count === 'number' ? assignCountRes.count : 0);
      setBanksCount(!banksCountRes.error && typeof banksCountRes.count === 'number' ? banksCountRes.count : 0);
      if (!sessionQuizzesRes.error && Array.isArray(sessionQuizzesRes.data)) {
        setPreQuizSessionIds(
          new Set(
            sessionQuizzesRes.data
              .filter((q: any) => q.is_enabled)
              .map((q: any) => String(q.session_id))
          )
        );
      } else {
        setPreQuizSessionIds(new Set());
      }
    } catch (err: any) {
      toast('معلش، ما قدرناش نحمّل مساحة الإدارة دلوقتي — حاول تاني بعد شوية.', 'err');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (user && profile?.role === 'admin' && profile.account_status === 'approved') {
      void loadData(false);
    }
  }, [loadData, profile?.account_status, profile?.role, user]);

  const profilesById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const groupsById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const groupMemberCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of members) {
      counts.set(m.group_id, (counts.get(m.group_id) || 0) + 1);
    }
    return counts;
  }, [members]);

  const teachers = useMemo(() => profiles.filter((p) => p.role === 'teacher'), [profiles]);
  const pendingTeachers = useMemo(
    () => teachers.filter((p) => p.account_status === 'pending'),
    [teachers]
  );
  const students = useMemo(() => profiles.filter((p) => p.role === 'student'), [profiles]);
  const liveSessionsCount = useMemo(
    () => sessions.filter((s) => s.status === 'live').length,
    [sessions]
  );

  // Per-teacher stats
  const teacherStats = useMemo(() => {
    const grpCount = new Map<string, number>();
    const grpTeacher = new Map<string, string>();
    for (const g of groups) {
      grpCount.set(g.teacher_id, (grpCount.get(g.teacher_id) || 0) + 1);
      grpTeacher.set(g.id, g.teacher_id);
    }

    const sessCount = new Map<string, number>();
    for (const s of sessions) {
      sessCount.set(s.teacher_id, (sessCount.get(s.teacher_id) || 0) + 1);
    }

    const studentSetByTeacher = new Map<string, Set<string>>();
    for (const m of members) {
      const tid = grpTeacher.get(m.group_id);
      if (!tid) continue;
      const set = studentSetByTeacher.get(tid) || new Set<string>();
      set.add(m.student_id);
      studentSetByTeacher.set(tid, set);
    }

    return {
      groupsCount: grpCount,
      sessionsCount: sessCount,
      studentsCount: studentSetByTeacher
    };
  }, [groups, members, sessions]);

  // Per-student teacher & group affiliations
  const studentAffiliations = useMemo(() => {
    const map = new Map<string, { teachers: Set<string>; groups: Set<string> }>();
    const ensure = (sid: string) => {
      let entry = map.get(sid);
      if (!entry) {
        entry = { teachers: new Set<string>(), groups: new Set<string>() };
        map.set(sid, entry);
      }
      return entry;
    };

    for (const m of members) {
      const g = groupsById.get(m.group_id);
      if (!g) continue;
      const entry = ensure(m.student_id);
      entry.groups.add(g.name);
      const t = profilesById.get(g.teacher_id);
      if (t) entry.teachers.add(t.full_name);
    }

    for (const r of joinRequests) {
      const g = groupsById.get(r.group_id);
      const t = profilesById.get(r.teacher_id);
      const entry = ensure(r.student_id);
      if (g) entry.groups.add(r.status === 'pending' ? `${g.name} (طلب معلق)` : g.name);
      if (t) entry.teachers.add(t.full_name);
    }

    return map;
  }, [groupsById, joinRequests, members, profilesById]);

  const filteredTeachers = useMemo(() => {
    const q = teacherSearch.trim().toLowerCase();
    return teachers.filter((t) => {
      if (teacherStatusFilter !== 'all' && t.account_status !== teacherStatusFilter) return false;
      if (!q) return true;
      return (
        t.full_name.toLowerCase().includes(q) ||
        t.email.toLowerCase().includes(q) ||
        (t.whatsapp_phone || '').includes(q)
      );
    });
  }, [teacherSearch, teacherStatusFilter, teachers]);

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return students.filter((s) => {
      if (studentStatusFilter !== 'all' && s.account_status !== studentStatusFilter) return false;
      if (!q) return true;
      const aff = studentAffiliations.get(s.id);
      const teacherText = aff ? Array.from(aff.teachers).join(' ').toLowerCase() : '';
      const groupText = aff ? Array.from(aff.groups).join(' ').toLowerCase() : '';
      return (
        s.full_name.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        (s.whatsapp_phone || '').includes(q) ||
        teacherText.includes(q) ||
        groupText.includes(q)
      );
    });
  }, [studentAffiliations, studentSearch, studentStatusFilter, students]);

  const handleReviewAccount = async (
    targetUserId: string,
    action: 'approve' | 'reject' | 'suspend' | 'activate',
    reason?: string
  ) => {
    if (!supabase) return;
    setBusyUserId(targetUserId);
    const { error } = await supabase.rpc('admin_review_account', {
      p_user_id: targetUserId,
      p_action: action,
      p_reason: reason?.trim() || null
    });
    setBusyUserId(null);
    if (error) {
      toast(error.message || 'تعذر تنفيذ الإجراء', 'err');
      return;
    }
    const actionLabels: Record<typeof action, string> = {
      approve: 'تم اعتماد الحساب بنجاح',
      activate: 'تم تفعيل الحساب بنجاح',
      reject: 'تم رفض الحساب وحفظ السبب',
      suspend: 'تم تعليق الحساب'
    };
    toast(actionLabels[action], 'ok');
    setReasonModal(null);
    await loadData(true);
  };

  const handleDeleteAccount = async (target: ProfileRow) => {
    if (!supabase) return;
    setBusyUserId(target.id);
    const { error } = await supabase.rpc('admin_delete_account', {
      p_user_id: target.id
    });
    setBusyUserId(null);
    if (error) {
      toast(error.message || 'تعذر حذف الحساب', 'err');
      return;
    }
    toast(`تم حذف حساب «${target.full_name}» نهائياً`, 'ok');
    setDeleteTarget(null);
    await loadData(true);
  };

  const openEditModal = (target: ProfileRow) => {
    setEditModal({
      target,
      fullName: target.full_name || '',
      email: target.email || '',
      whatsapp: target.whatsapp_phone || '',
      role: target.role === 'teacher' ? 'teacher' : 'student',
      accountStatus: target.account_status,
      autoApproveStudents: Boolean(target.auto_approve_students),
      rejectionReason: target.rejection_reason || ''
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !editModal) return;
    const cleanName = editModal.fullName.trim();
    const cleanEmail = editModal.email.trim().toLowerCase();
    const rawWa = editModal.whatsapp.trim();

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

    setSavingEdit(true);
    const { error } = await supabase.rpc('admin_update_user_profile', {
      p_user_id: editModal.target.id,
      p_full_name: cleanName,
      p_email: cleanEmail,
      p_whatsapp: rawWa === '' ? '' : normalizeWhatsApp(rawWa),
      p_role: editModal.role,
      p_account_status: editModal.accountStatus,
      p_auto_approve_students: editModal.role === 'teacher' ? editModal.autoApproveStudents : false,
      p_rejection_reason:
        editModal.accountStatus === 'rejected' || editModal.accountStatus === 'suspended'
          ? editModal.rejectionReason.trim()
          : ''
    });
    setSavingEdit(false);

    if (error) {
      toast(translateSupabaseAuthError(error), 'err');
      return;
    }
    toast(`تم تحديث بيانات «${cleanName}» بنجاح`, 'ok');
    setEditModal(null);
    await loadData(true);
  };

  const openCreateUserModal = (defaultRole: 'teacher' | 'student') => {
    setCreateModal({
      role: defaultRole,
      fullName: '',
      email: '',
      password: '',
      showPassword: false,
      whatsapp: '',
      autoApproveStudents: false,
      groupId: ''
    });
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !createModal) return;
    const cleanName = createModal.fullName.trim();
    const cleanEmail = createModal.email.trim().toLowerCase();
    const cleanPassword = createModal.password;
    const rawWa = createModal.whatsapp.trim();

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

    setCreatingUser(true);
    try {
      const { error } = await supabase.rpc('admin_create_user_account', {
        p_role: createModal.role,
        p_full_name: cleanName,
        p_email: cleanEmail,
        p_password: cleanPassword,
        p_whatsapp: rawWa === '' ? null : normalizeWhatsApp(rawWa),
        p_auto_approve_students: createModal.role === 'teacher' ? createModal.autoApproveStudents : false,
        p_group_id: createModal.role === 'student' && createModal.groupId ? createModal.groupId : null
      });
      if (error) {
        toast(translateSupabaseAuthError(error), 'err');
        return;
      }
      toast(
        createModal.role === 'teacher'
          ? `تم إنشاء وتفعيل حساب المعلم «${cleanName}» بنجاح`
          : `تم إنشاء وتفعيل حساب الطالب «${cleanName}» بنجاح`,
        'ok'
      );
      setCreateModal(null);
      await loadData(true);
    } finally {
      setCreatingUser(false);
    }
  };

  const approvedTeachers = useMemo(
    () => teachers.filter((t) => t.account_status === 'approved'),
    [teachers]
  );

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    return groups.filter((g) => {
      if (groupTeacherFilter !== 'all' && g.teacher_id !== groupTeacherFilter) return false;
      if (!q) return true;
      const tName = profilesById.get(g.teacher_id)?.full_name?.toLowerCase() || '';
      return (
        g.name.toLowerCase().includes(q) ||
        (g.subject || '').toLowerCase().includes(q) ||
        g.invite_code.toLowerCase().includes(q) ||
        tName.includes(q)
      );
    });
  }, [groups, groupSearch, groupTeacherFilter, profilesById]);

  const filteredSessions = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    return sessions.filter((s) => {
      if (sessionStatusFilter !== 'all' && s.status !== sessionStatusFilter) return false;
      if (!q) return true;
      const tName = profilesById.get(s.teacher_id)?.full_name?.toLowerCase() || '';
      const gName = s.group_id ? groupsById.get(s.group_id)?.name?.toLowerCase() || '' : '';
      return (
        s.title.toLowerCase().includes(q) ||
        s.room_code.toLowerCase().includes(q) ||
        tName.includes(q) ||
        gName.includes(q)
      );
    });
  }, [sessions, sessionStatusFilter, sessionSearch, profilesById, groupsById]);

  const adminReportRows = useMemo<AttendanceReportRow[]>(() => {
    const sessMap = new Map(sessions.map((s) => [s.id, s]));
    const rows: AttendanceReportRow[] = [];
    for (const part of participants) {
      const sess = sessMap.get(part.session_id);
      if (!sess) continue;
      const prof = profilesById.get(part.user_id);
      const logs = engagementLogs.filter((l) => l.session_id === sess.id && l.student_id === part.user_id);
      const handRaises = logs.filter((l) => l.event_type === 'hand_raise').length;
      const micCount = logs.filter((l) => l.event_type === 'mic_active').length;
      const drawCount = logs.filter((l) => l.event_type === 'draw_action').length;
      const chatTableCount = chatMessages.filter((m) => m.session_id === sess.id && m.sender_id === part.user_id).length;
      const chatLogCount = logs.filter((l) => l.event_type === 'chat_msg').length;
      const messagesCount = Math.max(chatTableCount, chatLogCount);
      const sessionPolls = polls.filter((p) => p.session_id === sess.id);
      const studentResponses = pollResponses.filter(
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
        groupName: sess.group_id ? groupsById.get(sess.group_id)?.name || 'مجموعة' : 'حصة حرة',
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
  }, [participants, sessions, profilesById, engagementLogs, chatMessages, polls, pollResponses, groupsById]);

  const handleAdminCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const tId = newGroupTeacherId || approvedTeachers[0]?.id || '';
    if (!tId) {
      toast('يجب وجود معلم مفعّل واحد على الأقل لربط المجموعة به', 'err');
      return;
    }
    if (!newGroupName.trim()) {
      toast('أدخل اسم المجموعة', 'err');
      return;
    }
    const maxNum = newGroupMaxStudents.trim() ? Math.max(1, Number(newGroupMaxStudents) || 1) : null;
    const cleanSlots = newGroupSlots.map((s, idx) => ({
      id: s.id || `slot-${idx}`,
      day: s.day,
      time: s.time || '18:00',
      duration_minutes: Math.max(10, Math.min(480, Number(s.duration_minutes) || 60))
    }));
    const legacyPayload = {
      teacher_id: tId,
      name: newGroupName.trim(),
      subject: newGroupSubject.trim() || null,
      description: '',
      max_students: maxNum,
      schedule_days: Array.from(new Set(cleanSlots.map((s) => s.day))),
      schedule_time: cleanSlots[0]?.time || null,
      session_duration_minutes: cleanSlots[0]?.duration_minutes || 60,
      is_open_for_join: newGroupOpenForJoin,
      auto_approve_override: newGroupAutoApproveMode === 'auto' ? true : newGroupAutoApproveMode === 'manual' ? false : null
    };
    const extendedPayload = {
      ...legacyPayload,
      schedule_slots: cleanSlots,
      schedule_recurring_weekly: newGroupRecurring,
      price: Math.max(0, Number(newGroupPrice) || 0),
      per_session_price: Math.max(0, Number(newGroupPerSessionPrice) || 0),
      bundle_sessions_count: Math.max(1, Math.min(200, Number(newGroupBundleCount) || 4)),
      bundle_duration_months: Math.max(0, Math.min(36, Number(newGroupBundleMonths) || 0)) || null,
      allow_bundle_payment: newGroupAllowBundle,
      allow_per_session_payment: newGroupAllowPerSession,
      requires_coupon: newGroupRequiresCoupon
    };

    setCreatingGroup(true);
    let createdGroup: GroupRow | null = null;
    const res = await supabase.from('groups').insert(extendedPayload).select('*').single();
    if (res.error) {
      const msg = String(res.error.message || '').toLowerCase();
      if (msg.includes('schedule_slots') || msg.includes('requires_coupon') || msg.includes('column')) {
        const fallback = await supabase.from('groups').insert(legacyPayload).select('*').single();
        if (fallback.error) {
          setCreatingGroup(false);
          toast(fallback.error.message || 'تعذر إنشاء المجموعة، حاول تاني', 'err');
          return;
        }
        createdGroup = fallback.data as GroupRow;
      } else {
        setCreatingGroup(false);
        toast(res.error.message || 'تعذر إنشاء المجموعة', 'err');
        return;
      }
    } else {
      createdGroup = res.data as GroupRow;
    }

    if (createdGroup && newGroupAutoCreate && cleanSlots.length > 0) {
      const weeks = newGroupRecurring ? newGroupAutoWeeks : 1;
      const occurrences = generateUpcomingDatesForSlots(cleanSlots, weeks);
      if (occurrences.length > 0) {
        const rows = occurrences.map((occ) => ({
          teacher_id: tId,
          group_id: createdGroup!.id,
          title: `${createdGroup!.name} — حصة ${occ.slot.day}`,
          status: 'scheduled',
          scheduled_at: occ.iso,
          duration_minutes: occ.slot.duration_minutes,
          is_recurring_weekly: newGroupRecurring,
          media_provider: 'p2p',
          waiting_room_enabled: true,
          students_can_draw: false,
          allowed_tools: ['selection', 'hand', 'laser'],
          chat_enabled: true,
          follow_teacher: true
        }));
        const ins = await supabase.from('sessions').insert(rows);
        if (ins.error) {
          const fbRows = rows.map(({ duration_minutes: _d, is_recurring_weekly: _r, ...rest }) => rest);
          await supabase.from('sessions').insert(fbRows);
        }
      }
    }

    setCreatingGroup(false);
    setNewGroupName('');
    setNewGroupSubject('');
    setNewGroupMaxStudents('');
    setNewGroupSlots([]);
    setNewGroupPrice('0');
    setNewGroupPerSessionPrice('0');
    setNewGroupBundleCount('4');
    setNewGroupBundleMonths('0');
    setNewGroupAutoApproveMode('default');
    setNewGroupAllowBundle(true);
    setNewGroupAllowPerSession(true);
    setNewGroupRequiresCoupon(false);
    setShowCreateGroup(false);
    toast('تم إنشاء المجموعة بنجاح', 'ok');
    await loadData(true);
  };

  const handleAdminSaveGroupEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !editGroupModal) return;
    const cleanSlots = editGroupModal.slots.map((s, idx) => ({
      id: s.id || `slot-${idx}`,
      day: s.day,
      time: s.time || '18:00',
      duration_minutes: Math.max(10, Math.min(480, Number(s.duration_minutes) || 60))
    }));
    const legacyPayload = {
      teacher_id: editGroupModal.teacherId,
      name: editGroupModal.name.trim(),
      subject: editGroupModal.subject.trim() || null,
      description: editGroupModal.description.trim(),
      max_students: editGroupModal.maxStudents.trim()
        ? Math.max(1, Number(editGroupModal.maxStudents) || 1)
        : null,
      schedule_days: Array.from(new Set(cleanSlots.map((s) => s.day))),
      schedule_time: cleanSlots[0]?.time || null,
      session_duration_minutes: cleanSlots[0]?.duration_minutes || 60,
      is_open_for_join: editGroupModal.isOpenForJoin,
      auto_approve_override: editGroupModal.autoApproveMode === 'auto' ? true : editGroupModal.autoApproveMode === 'manual' ? false : null
    };
    const extendedPayload = {
      ...legacyPayload,
      schedule_slots: cleanSlots,
      schedule_recurring_weekly: editGroupModal.recurring,
      price: Math.max(0, Number(editGroupModal.price) || 0),
      per_session_price: Math.max(0, Number(editGroupModal.perSessionPrice) || 0),
      bundle_sessions_count: Math.max(1, Math.min(200, Number(editGroupModal.bundleSessionsCount) || 4)),
      bundle_duration_months: Math.max(0, Math.min(36, Number(editGroupModal.bundleDurationMonths) || 0)) || null,
      allow_bundle_payment: editGroupModal.allowBundlePayment,
      allow_per_session_payment: editGroupModal.allowPerSessionPayment,
      requires_coupon: editGroupModal.requiresCoupon
    };

    setSavingGroupEdit(true);
    let { error } = await supabase.from('groups').update(extendedPayload).eq('id', editGroupModal.id);
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('schedule_slots') || msg.includes('requires_coupon') || msg.includes('column')) {
        const fb = await supabase.from('groups').update(legacyPayload).eq('id', editGroupModal.id);
        error = fb.error;
      }
    }
    setSavingGroupEdit(false);
    if (error) {
      toast(error.message || 'تعذر تحديث المجموعة', 'err');
      return;
    }
    setEditGroupModal(null);
    toast('تم تحديث بيانات المجموعة', 'ok');
    await loadData(true);
  };

  const handleAdminDeleteGroup = async (groupId: string) => {
    if (!supabase) return;
    setBusyGroupId(groupId);
    const { error } = await supabase.from('groups').delete().eq('id', groupId);
    setBusyGroupId(null);
    if (error) {
      toast(error.message || 'تعذر حذف المجموعة', 'err');
      return;
    }
    setConfirmDeleteGroupId(null);
    toast('تم حذف المجموعة بنجاح', 'ok');
    await loadData(true);
  };

  const handleAdminAddGroupMember = async (groupId: string) => {
    if (!supabase) return;
    const email = (adminGroupMemberEmails[groupId] || '').trim().toLowerCase();
    if (!email) {
      toast('أدخل بريد الطالب لإضافته', 'err');
      return;
    }
    setBusyGroupId(groupId);
    const rpc = await supabase.rpc('add_student_to_group_by_email', {
      p_group_id: groupId,
      p_email: email
    });
    if (rpc.error) {
      const st = students.find((s) => s.email.toLowerCase() === email);
      if (!st) {
        setBusyGroupId(null);
        toast(rpc.error.message || 'لم يتم العثور على الطالب', 'err');
        return;
      }
      const ins = await supabase
        .from('group_members')
        .upsert({ group_id: groupId, student_id: st.id }, { onConflict: 'group_id,student_id' });
      setBusyGroupId(null);
      if (ins.error) {
        toast(ins.error.message || 'تعذر إضافة الطالب للمجموعة', 'err');
        return;
      }
    } else {
      setBusyGroupId(null);
    }
    setAdminGroupMemberEmails((p) => ({ ...p, [groupId]: '' }));
    toast('تمت إضافة الطالب للمجموعة بنجاح', 'ok');
    await loadData(true);
  };

  const handleAdminRemoveGroupMember = async (groupId: string, studentId: string) => {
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
    toast('تمت إزالة الطالب من المجموعة', 'ok');
    await loadData(true);
  };

  const handleAdminCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const tId = newSessTeacherId || approvedTeachers[0]?.id || '';
    if (!tId) {
      toast('اختر معلماً مفعّلاً أولاً', 'err');
      return;
    }
    if (!newSessTitle.trim()) {
      toast('أدخل عنوان الحصة', 'err');
      return;
    }
    if (newSessMode === 'scheduled' && !newSessScheduledAt) {
      toast('حدد موعد الحصة المجدولة', 'err');
      return;
    }

    setCreatingSession(true);
    const nowIso = new Date().toISOString();
    const basePayload: Record<string, any> = {
      teacher_id: tId,
      group_id: newSessGroupId || null,
      title: newSessTitle.trim(),
      status: newSessMode,
      scheduled_at: newSessMode === 'scheduled' ? new Date(newSessScheduledAt).toISOString() : null,
      started_at: newSessMode === 'live' ? nowIso : null,
      media_provider: newSessProvider,
      waiting_room_enabled: newSessWaitingRoom,
      students_can_draw: false,
      allowed_tools: ['selection', 'hand', 'laser'],
      chat_enabled: true,
      follow_teacher: true
    };
    const fullPayload = {
      ...basePayload,
      duration_minutes: Math.max(10, Math.min(480, Number(newSessDuration) || 60)),
      price: Math.max(0, Number(newSessPrice) || 0),
      requires_coupon: newSessRequiresCoupon
    };

    let { error } = await supabase.from('sessions').insert(fullPayload);
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('duration_minutes') || msg.includes('requires_coupon') || msg.includes('column')) {
        const retry = await supabase.from('sessions').insert(basePayload);
        error = retry.error;
      }
    }
    setCreatingSession(false);
    if (error) {
      toast(error.message || 'تعذر إنشاء الحصة', 'err');
      return;
    }
    setNewSessTitle('');
    setNewSessScheduledAt('');
    setNewSessPrice('0');
    setNewSessRequiresCoupon(false);
    setShowCreateSession(false);
    toast('تم إنشاء الحصة بنجاح', 'ok');
    await loadData(true);
  };

  const handleAdminReactivateSession = async (s: SessionRow, openRoom = false) => {
    if (!supabase) return;
    setBusySessionId(s.id);
    let errMsg: string | null = null;
    const rpc = await supabase.rpc('reactivate_session', { p_session_id: s.id, p_status: 'live' });
    if (rpc.error) {
      const fb = await supabase
        .from('sessions')
        .update({ status: 'live', ended_at: null, started_at: new Date().toISOString() })
        .eq('id', s.id);
      if (fb.error) errMsg = fb.error.message;
    }
    setBusySessionId(null);
    if (errMsg) {
      toast(errMsg || 'تعذر إعادة تفعيل الحصة', 'err');
      return;
    }
    toast(`تمت إعادة تفعيل حصة «${s.title}»`, 'ok');
    await loadData(true);
    if (openRoom) navigate(`/room/${encodeURIComponent(s.room_code)}`);
  };

  const handleAdminEndSession = async (s: SessionRow) => {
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
    toast(`تم إنهاء حصة «${s.title}»`, 'ok');
    await loadData(true);
  };

  const handleAdminDeleteSession = async (sessionId: string) => {
    if (!supabase) return;
    setBusySessionId(sessionId);
    const { error } = await supabase.from('sessions').delete().eq('id', sessionId);
    setBusySessionId(null);
    if (error) {
      toast(error.message || 'تعذر حذف الحصة', 'err');
      return;
    }
    setConfirmDeleteSessionId(null);
    toast('تم حذف الحصة بنجاح', 'ok');
    await loadData(true);
  };

  const handleAdminCalendarOpenOrStart = async (s: SessionRow) => {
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

  const handleAdminCalendarCreateSlotSession = async (
    group: GroupRow,
    slot: GroupScheduleSlot,
    scheduledIso: string
  ) => {
    if (!supabase) return;
    const count = groupMemberCounts.get(group.id) || 0;
    const payload = {
      teacher_id: group.teacher_id,
      group_id: group.id,
      title: `${group.name} — حصة ${slot.day}`,
      status: 'scheduled',
      scheduled_at: scheduledIso,
      duration_minutes: slot.duration_minutes,
      is_recurring_weekly: group.schedule_recurring_weekly !== false,
      media_provider: count < 3 ? 'p2p' : 'daily',
      waiting_room_enabled: true,
      students_can_draw: false,
      allowed_tools: ['selection', 'hand', 'laser'],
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
    await loadData(true);
  };

  const tabs: { id: AdminTabId; label: string; count: number; icon: React.ComponentType<any> }[] = [
    { id: 'requests', label: 'طلبات المعلمين', count: pendingTeachers.length, icon: Clock },
    { id: 'teachers', label: 'المعلمون', count: teachers.length, icon: GraduationCap },
    { id: 'students', label: 'الطلاب', count: students.length, icon: Users },
    { id: 'groups', label: 'المجموعات', count: groups.length, icon: FolderKanban },
    { id: 'sessions', label: 'الحصص', count: sessions.length, icon: Video },
    { id: 'assignments', label: 'مهام الطلاب', count: assignmentsCount, icon: ClipboardList },
    { id: 'banks', label: 'ميدان التدريب', count: banksCount, icon: Database },
    { id: 'calendar', label: 'التقويم الأسبوعي', count: countRollingWeekItems(sessions, groups), icon: CalendarDays },
    { id: 'coupons', label: 'الكوبونات', count: coupons.length, icon: Ticket },
    { id: 'reports', label: 'تقارير الطلاب', count: adminReportRows.length, icon: BarChart3 },
    { id: 'ai', label: 'مفاتيح سيجما Σ', count: 0, icon: KeyRound }
  ];

  return (
    <RoleGuard requiredRole="admin">
      <OrbitShell>
        <div className="mx-auto max-w-6xl space-y-6">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#38BDF8]/[0.12] pb-5">
            <div>
              <OrbitKicker>غرفة قيادة Nagy-Space · {profile?.full_name || 'المدير'}</OrbitKicker>
              <h1 className="mt-1 text-2xl font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                إدارة المنصة والموافقات
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => openCreateUserModal(activeTab === 'students' ? 'student' : 'teacher')}
                className="nb-btn-primary inline-flex h-10 items-center gap-2 px-4 text-xs cursor-pointer"
              >
                <UserPlus className="h-4 w-4" />
                <span>إنشاء حساب جديد</span>
              </button>
              <button
                type="button"
                disabled={refreshing || loading}
                onClick={() => void loadData(true)}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#38BDF8]/15 bg-[#0A1226] px-4 text-xs font-semibold text-[#F4F7FF] hover:bg-[#101B36] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#2E7CF6] ${refreshing ? 'animate-spin' : ''}`} />
                <span>تحديث البيانات</span>
              </button>
            </div>
          </div>

          {/* 4 KPI Cards */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>إجمالي المعلمين</span>
                <GraduationCap className="h-4 w-4 text-[#2E7CF6]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#F4F7FF] nb-tabular">{teachers.length}</div>
              <div className="mt-1 text-[12px] text-[#34D399] nb-tabular">
                {teachers.filter((t) => t.account_status === 'approved').length} معلم مفعّل
              </div>
            </div>

            <div className="rounded-2xl border border-[#FBBF24]/25 bg-[#0A1226] p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>طلبات قيد المراجعة</span>
                <Clock className="h-4 w-4 text-[#FBBF24]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#FBBF24] nb-tabular">{pendingTeachers.length}</div>
              <div className="mt-1 text-[12px] text-[#A8B6D8]">معلمون بانتظار اعتماد الإدارة</div>
            </div>

            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>إجمالي الطلاب</span>
                <Users className="h-4 w-4 text-[#34D399]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#F4F7FF] nb-tabular">{students.length}</div>
              <div className="mt-1 text-[12px] text-[#A8B6D8] nb-tabular">
                {students.filter((s) => s.account_status === 'approved').length} مفعّل ·{' '}
                {students.filter((s) => s.account_status === 'pending').length} بانتظار المعلم
              </div>
            </div>

            <div className="nb-card p-4">
              <div className="flex items-center justify-between text-xs text-[#A8B6D8]">
                <span>الحصص الجارية الآن</span>
                <Radio className="h-4 w-4 text-[#34D399]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-[#34D399] nb-tabular">{liveSessionsCount}</div>
              <div className="mt-1 text-[12px] text-[#A8B6D8] nb-tabular">من إجمالي {sessions.length} حصة</div>
            </div>
          </div>

          {/* 3 Main Tabs */}
          <nav
            aria-label="أقسام مساحة الإدارة"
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
                  <span
                    className={`rounded-md px-1.5 py-0.5 font-mono text-[12px] nb-tabular ${
                      t.id === 'requests' && t.count > 0 && !isOn
                        ? 'bg-[#FBBF24]/20 text-[#FBBF24]'
                        : isOn
                        ? 'bg-[#050A18]/15 text-[#050A18]'
                        : 'text-[#7286B3]'
                    }`}
                  >
                    {t.count}
                  </span>
                </button>
              );
            })}
          </nav>

          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0A1226]" />
              ))}
            </div>
          ) : (
            <>
              {/* Tab 1: طلبات المعلمين */}
              {activeTab === 'requests' && (
                <section className="space-y-3">
                  {pendingTeachers.length === 0 ? (
                    <div className="nb-card p-10 text-center space-y-2">
                      <ShieldCheck className="mx-auto h-8 w-8 text-[#34D399]" />
                      <div className="text-sm font-bold text-[#F4F7FF]">مفيش طلبات معلمين مستنية دلوقتي</div>
                      <p className="text-xs text-[#A8B6D8]">
                        أول ما معلم جديد يسجل، طلبه هيوصلك هنا عشان تعتمد حسابه ويبدأ.
                      </p>
                    </div>
                  ) : (
                    pendingTeachers.map((t) => {
                      const waUrl = buildWhatsAppUrl(
                        t.whatsapp_phone,
                        `مرحباً أستاذ ${t.full_name}، بخصوص طلب تفعيل حساب المعلم الخاص بك على منصة Nagy Space.`
                      );
                      const isBusy = busyUserId === t.id;
                      return (
                        <article
                          key={t.id}
                          className="flex flex-col justify-between gap-4 rounded-2xl border border-[#FBBF24]/25 bg-[#0A1226] p-5 lg:flex-row lg:items-center"
                        >
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="text-base font-bold text-[#F4F7FF]">{t.full_name}</h2>
                              <span className="rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/12 px-2 py-0.5 text-[12px] font-bold text-[#FBBF24]">
                                طلب معلم جديد
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#A8B6D8]">
                              <span dir="ltr" className="font-mono text-[#C9D6F5]">
                                {t.email}
                              </span>
                              {t.whatsapp_phone ? (
                                waUrl ? (
                                  <a
                                    href={waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    dir="ltr"
                                    className="inline-flex items-center gap-1 font-mono text-[#34D399] hover:underline no-underline nb-tabular"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" />
                                    <span>+{t.whatsapp_phone}</span>
                                  </a>
                                ) : (
                                  <span dir="ltr" className="font-mono text-[#34D399] nb-tabular">
                                    +{t.whatsapp_phone}
                                  </span>
                                )
                              ) : (
                                <span className="text-[#7286B3]">بدون رقم واتساب</span>
                              )}
                              <span className="nb-tabular">سجّل في: {formatArDateTime(t.created_at)}</span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleReviewAccount(t.id, 'approve')}
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-4 text-xs font-bold text-[#06231A] hover:brightness-105 disabled:opacity-50 cursor-pointer"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>قبول فوري</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setReasonModal({
                                  target: t,
                                  action: 'reject',
                                  reason: ''
                                })
                              }
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#FB7185]/35 bg-[#FB7185]/12 px-4 text-xs font-bold text-[#FB7185] hover:bg-[#FB7185]/20 disabled:opacity-50 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>رفض مع سبب</span>
                            </button>
                          </div>
                        </article>
                      );
                    })
                  )}
                </section>
              )}

              {/* Tab 2: إدارة المعلمين */}
              {activeTab === 'teachers' && (
                <section className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="relative flex-1 min-w-[240px]">
                      <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                      <input
                        type="text"
                        value={teacherSearch}
                        onChange={(e) => setTeacherSearch(e.target.value)}
                        placeholder="ابحث باسم المعلم أو البريد أو رقم الواتساب…"
                        className="h-10 w-full rounded-xl border border-white/10 bg-[#0A1226] pr-10 pl-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                      />
                    </div>
                    <select
                      value={teacherStatusFilter}
                      onChange={(e) => setTeacherStatusFilter(e.target.value as 'all' | AccountStatus)}
                      className="h-10 rounded-xl border border-white/10 bg-[#0A1226] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                    >
                      <option value="all">كل الحالات ({teachers.length})</option>
                      <option value="approved">المفعّلون</option>
                      <option value="pending">قيد المراجعة</option>
                      <option value="suspended">المعلّقون</option>
                      <option value="rejected">المرفوضون</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => openCreateUserModal('teacher')}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2E7CF6]/35 bg-[#2E7CF6]/12 px-3.5 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 cursor-pointer"
                    >
                      <UserPlus className="h-4 w-4" />
                      <span>إضافة معلم جديد</span>
                    </button>
                  </div>

                  {filteredTeachers.length === 0 ? (
                    <div className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-10 text-center text-sm text-[#A8B6D8]">
                      مفيش معلمين مطابقين لبحثك — جرّب تعدّل الفلاتر.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0A1226]">
                      <table className="w-full text-right text-xs">
                        <thead>
                          <tr className="border-b border-white/[0.08] bg-[#0A1226] text-[#A8B6D8]">
                            <th className="px-4 py-3">المعلم</th>
                            <th className="px-4 py-3">الواتساب</th>
                            <th className="px-4 py-3">المجموعات / الطلاب / الحصص</th>
                            <th className="px-4 py-3">الحالة</th>
                            <th className="px-4 py-3 text-left">إجراءات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                          {filteredTeachers.map((t) => {
                            const badge = statusBadge(t.account_status);
                            const gCnt = teacherStats.groupsCount.get(t.id) || 0;
                            const sCnt = teacherStats.sessionsCount.get(t.id) || 0;
                            const stCnt = teacherStats.studentsCount.get(t.id)?.size || 0;
                            const isBusy = busyUserId === t.id;
                            const waUrl = buildWhatsAppUrl(t.whatsapp_phone, `مرحباً أستاذ ${t.full_name}`);

                            return (
                              <tr key={t.id} className="hover:bg-white/[0.02]">
                                <td className="px-4 py-3">
                                  <div className="font-bold text-sm text-[#F4F7FF]">{t.full_name}</div>
                                  <div dir="ltr" className="text-right font-mono text-[12px] text-[#A8B6D8]">
                                    {t.email}
                                  </div>
                                  {t.rejection_reason && (
                                    <div className="mt-1 text-[12px] text-[#FB7185]">{t.rejection_reason}</div>
                                  )}
                                </td>
                                <td className="px-4 py-3">
                                  {t.whatsapp_phone ? (
                                    waUrl ? (
                                      <a
                                        href={waUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        dir="ltr"
                                        className="inline-flex items-center gap-1 font-mono text-[#34D399] hover:underline no-underline nb-tabular"
                                      >
                                        <MessageCircle className="h-3.5 w-3.5" />
                                        <span>+{t.whatsapp_phone}</span>
                                      </a>
                                    ) : (
                                      <span dir="ltr" className="font-mono text-[#C9D6F5] nb-tabular">
                                        +{t.whatsapp_phone}
                                      </span>
                                    )
                                  ) : (
                                    <span className="text-[#7286B3]">—</span>
                                  )}
                                </td>
                                <td className="px-4 py-3 nb-tabular text-[#C9D6F5]">
                                  <span>{gCnt} مجموعة</span> · <span>{stCnt} طالب</span> · <span>{sCnt} حصة</span>
                                </td>
                                <td className="px-4 py-3">
                                  <span
                                    className={`inline-flex rounded-lg border px-2 py-0.5 text-[12px] font-bold ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                </td>
                                <td className="px-4 py-3">
                                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                                    {t.account_status !== 'approved' && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() =>
                                          void handleReviewAccount(
                                            t.id,
                                            t.account_status === 'suspended' ? 'activate' : 'approve'
                                          )
                                        }
                                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#34D399]/15 border border-[#34D399]/35 px-2.5 font-bold text-[#34D399] hover:bg-[#34D399]/25 cursor-pointer"
                                      >
                                        <UserCheck className="h-3.5 w-3.5" />
                                        <span>{t.account_status === 'suspended' ? 'إعادة تفعيل' : 'قبول'}</span>
                                      </button>
                                    )}
                                    {t.account_status === 'approved' && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() =>
                                          setReasonModal({
                                            target: t,
                                            action: 'suspend',
                                            reason: ''
                                          })
                                        }
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/12 px-2.5 font-bold text-[#FBBF24] hover:bg-[#FBBF24]/20 cursor-pointer"
                                      >
                                        <Ban className="h-3.5 w-3.5" />
                                        <span>تعليق</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => openEditModal(t)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2E7CF6]/30 bg-[#2E7CF6]/12 px-2.5 font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 cursor-pointer"
                                    >
                                      <Edit3 className="h-3.5 w-3.5" />
                                      <span>تعديل</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setDeleteTarget(t)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/30 bg-[#FB7185]/10 px-2.5 font-bold text-[#FB7185] hover:bg-[#FB7185]/20 cursor-pointer"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>حذف</span>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}

              {/* Tab 3: إدارة الطلاب */}
              {activeTab === 'students' && (
                <section className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="relative flex-1 min-w-[240px]">
                      <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                      <input
                        type="text"
                        value={studentSearch}
                        onChange={(e) => setStudentSearch(e.target.value)}
                        placeholder="ابحث باسم الطالب أو بريده أو المعلم أو المجموعة…"
                        className="h-10 w-full rounded-xl border border-white/10 bg-[#0A1226] pr-10 pl-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                      />
                    </div>
                    <select
                      value={studentStatusFilter}
                      onChange={(e) => setStudentStatusFilter(e.target.value as 'all' | AccountStatus)}
                      className="h-10 rounded-xl border border-white/10 bg-[#0A1226] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                    >
                      <option value="all">كل الحالات ({students.length})</option>
                      <option value="approved">المفعّلون</option>
                      <option value="pending">قيد الانتظار</option>
                      <option value="suspended">المعلّقون</option>
                      <option value="rejected">المرفوضون</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => openCreateUserModal('student')}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#34D399]/35 bg-[#34D399]/12 px-3.5 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/20 cursor-pointer"
                    >
                      <UserPlus className="h-4 w-4" />
                      <span>إضافة طالب جديد</span>
                    </button>
                  </div>

                  {filteredStudents.length === 0 ? (
                    <div className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-10 text-center text-sm text-[#A8B6D8]">
                      مفيش طلاب مطابقين لبحثك — جرّب تعدّل الفلاتر.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0A1226]">
                      <table className="w-full text-right text-xs">
                        <thead>
                          <tr className="border-b border-white/[0.08] bg-[#0A1226] text-[#A8B6D8]">
                            <th className="px-4 py-3">الطالب</th>
                            <th className="px-4 py-3">المعلم التابع له</th>
                            <th className="px-4 py-3">المجموعات</th>
                            <th className="px-4 py-3">الحالة</th>
                            <th className="px-4 py-3 text-left">إجراءات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                          {filteredStudents.map((s) => {
                            const badge = statusBadge(s.account_status);
                            const aff = studentAffiliations.get(s.id);
                            const teachersList = aff ? Array.from(aff.teachers) : [];
                            const groupsList = aff ? Array.from(aff.groups) : [];
                            const isBusy = busyUserId === s.id;

                            return (
                              <tr key={s.id} className="hover:bg-white/[0.02]">
                                <td className="px-4 py-3">
                                  <div className="font-bold text-sm text-[#F4F7FF]">{s.full_name}</div>
                                  <div dir="ltr" className="text-right font-mono text-[12px] text-[#A8B6D8]">
                                    {s.email}
                                  </div>
                                  {s.whatsapp_phone && (
                                    <div dir="ltr" className="text-right font-mono text-[12px] text-[#34D399] nb-tabular">
                                      +{s.whatsapp_phone}
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-[#C9D6F5]">
                                  {teachersList.length ? teachersList.join(' · ') : '—'}
                                </td>
                                <td className="px-4 py-3 text-[#C9D6F5]">
                                  {groupsList.length ? groupsList.join(' · ') : '—'}
                                </td>
                                <td className="px-4 py-3">
                                  <span
                                    className={`inline-flex rounded-lg border px-2 py-0.5 text-[12px] font-bold ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                </td>
                                <td className="px-4 py-3">
                                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                                    {s.account_status !== 'approved' && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleReviewAccount(s.id, 'activate')}
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#34D399]/35 bg-[#34D399]/15 px-2.5 font-bold text-[#34D399] hover:bg-[#34D399]/25 cursor-pointer"
                                      >
                                        <UserCheck className="h-3.5 w-3.5" />
                                        <span>تفعيل</span>
                                      </button>
                                    )}
                                    {s.account_status === 'approved' && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() =>
                                          setReasonModal({
                                            target: s,
                                            action: 'suspend',
                                            reason: ''
                                          })
                                        }
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/12 px-2.5 font-bold text-[#FBBF24] hover:bg-[#FBBF24]/20 cursor-pointer"
                                      >
                                        <Ban className="h-3.5 w-3.5" />
                                        <span>تعليق</span>
                                      </button>
                                    )}
                                    <StudentReportButton studentId={s.id} studentName={s.full_name} />
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => openEditModal(s)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2E7CF6]/30 bg-[#2E7CF6]/12 px-2.5 font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 cursor-pointer"
                                    >
                                      <Edit3 className="h-3.5 w-3.5" />
                                      <span>تعديل</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setDeleteTarget(s)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/30 bg-[#FB7185]/10 px-2.5 font-bold text-[#FB7185] hover:bg-[#FB7185]/20 cursor-pointer"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>حذف</span>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}
              {/* Tab 4: إدارة المجموعات (Admin) */}
              {activeTab === 'groups' && (
                <section className="space-y-5">
                  <div className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-bold text-[#F4F7FF]">كل المجموعات الدراسية</h2>
                        <p className="text-xs text-[#A8B6D8]">
                          أضف مجموعات لأي معلم مع تحديد موعد ومدة كل حصة على حدة، التكرار الأسبوعي، التسعير، والأعضاء.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (!newGroupTeacherId && approvedTeachers[0]) {
                            setNewGroupTeacherId(approvedTeachers[0].id);
                          }
                          setShowCreateGroup((v) => !v);
                        }}
                        className="nb-btn nb-btn-primary whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                        <span>{showCreateGroup ? 'إغلاق نموذج الإنشاء' : 'إضافة مجموعة جديدة'}</span>
                      </button>
                    </div>

                    {showCreateGroup && (
                      <form onSubmit={handleAdminCreateGroup} className="space-y-4 border-t border-white/[0.08] pt-4">
                        <div className="grid gap-3 md:grid-cols-4">
                          <div>
                            <label className="nb-label">المعلم المالك *</label>
                            <select
                              className="nb-input"
                              value={newGroupTeacherId}
                              onChange={(e) => setNewGroupTeacherId(e.target.value)}
                              required
                            >
                              <option value="">— اختر المعلم —</option>
                              {approvedTeachers.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.full_name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="nb-label">اسم المجموعة *</label>
                            <input
                              className="nb-input"
                              placeholder="مثال: الصف الثالث الثانوي"
                              value={newGroupName}
                              onChange={(e) => setNewGroupName(e.target.value)}
                              required
                            />
                          </div>
                          <div>
                            <label className="nb-label">المادة (اختياري)</label>
                            <input
                              className="nb-input"
                              placeholder="مثال: الفيزياء"
                              value={newGroupSubject}
                              onChange={(e) => setNewGroupSubject(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="nb-label">أقصى عدد طلاب</label>
                            <input
                              type="number"
                              min={1}
                              dir="ltr"
                              className="nb-input nb-tabular"
                              placeholder="مفتوح"
                              value={newGroupMaxStudents}
                              onChange={(e) => setNewGroupMaxStudents(e.target.value)}
                            />
                          </div>
                        </div>

                        <GroupScheduleEditor
                          slots={newGroupSlots}
                          onChangeSlots={setNewGroupSlots}
                          recurringWeekly={newGroupRecurring}
                          onChangeRecurringWeekly={setNewGroupRecurring}
                          price={newGroupPrice}
                          onChangePrice={setNewGroupPrice}
                          perSessionPrice={newGroupPerSessionPrice}
                          onChangePerSessionPrice={setNewGroupPerSessionPrice}
                          bundleSessionsCount={newGroupBundleCount}
                          onChangeBundleSessionsCount={setNewGroupBundleCount}
                          bundleDurationMonths={newGroupBundleMonths}
                          onChangeBundleDurationMonths={setNewGroupBundleMonths}
                          allowBundlePayment={newGroupAllowBundle}
                          onChangeAllowBundlePayment={setNewGroupAllowBundle}
                          allowPerSessionPayment={newGroupAllowPerSession}
                          onChangeAllowPerSessionPayment={setNewGroupAllowPerSession}
                          requiresCoupon={newGroupRequiresCoupon}
                          onChangeRequiresCoupon={setNewGroupRequiresCoupon}
                          autoCreateSessions={newGroupAutoCreate}
                          onChangeAutoCreateSessions={setNewGroupAutoCreate}
                          autoCreateWeeks={newGroupAutoWeeks}
                          onChangeAutoCreateWeeks={setNewGroupAutoWeeks}
                          showAutoCreateOption
                        />

                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <label className="flex items-center gap-2 text-xs text-[#F4F7FF]">
                            <span>قبول الطلاب:</span>
                            <select className="nb-input h-9 w-auto text-xs" value={newGroupAutoApproveMode} onChange={(e) => setNewGroupAutoApproveMode(e.target.value as 'default'|'auto'|'manual')}>
                              <option value="default">حسب إعداد المعلم العام</option>
                              <option value="auto">أي طالب يشترك مباشرة</option>
                              <option value="manual">لازم المعلم يراجع ويوافق</option>
                            </select>
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#F4F7FF]">
                            <input
                              type="checkbox"
                              checked={newGroupOpenForJoin}
                              onChange={(e) => setNewGroupOpenForJoin(e.target.checked)}
                            />
                            <span>المجموعة مفتوحة لتسجيل طلاب جدد</span>
                          </label>
                          <button
                            type="submit"
                            disabled={creatingGroup}
                            className="nb-btn nb-btn-primary whitespace-nowrap shrink-0"
                          >
                            <Check className="h-4 w-4" />
                            <span>{creatingGroup ? 'جارٍ الحفظ…' : 'إنشاء المجموعة'}</span>
                          </button>
                        </div>
                      </form>
                    )}

                    <div className="grid gap-3 sm:grid-cols-3 pt-1">
                      <div className="relative sm:col-span-2">
                        <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A8B6D8]" />
                        <input
                          className="nb-input pr-9"
                          placeholder="ابحث باسم المجموعة، المادة، كود الدعوة، أو اسم المعلم…"
                          value={groupSearch}
                          onChange={(e) => setGroupSearch(e.target.value)}
                        />
                      </div>
                      <select
                        className="nb-input"
                        value={groupTeacherFilter}
                        onChange={(e) => setGroupTeacherFilter(e.target.value)}
                      >
                        <option value="all">جميع المعلمين</option>
                        {teachers.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.full_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {filteredGroups.length === 0 ? (
                    <div className="nb-card p-10 text-center text-sm text-[#A8B6D8]">
                      مفيش مجموعات مطابقة للفلتر ده — جرّب تعدّله.
                    </div>
                  ) : (
                    <div className="grid gap-4 lg:grid-cols-2">
                      {filteredGroups.map((g) => {
                        const teacher = profilesById.get(g.teacher_id);
                        const groupMembers = members.filter((m) => m.group_id === g.id);
                        const scheduleText = formatGroupScheduleSlots(g);
                        const pricingText = formatGroupPricingSummary(g);
                        const expanded = expandedAdminMembersGroupId === g.id;
                        const isBusy = busyGroupId === g.id;

                        return (
                          <article key={g.id} className="nb-card p-5 space-y-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h3 className="text-base font-bold text-[#F4F7FF]">{g.name}</h3>
                                  {g.subject && (
                                    <span className="text-xs font-semibold text-[#2E7CF6]">· {g.subject}</span>
                                  )}
                                </div>
                                <div className="text-xs text-[#A8B6D8] nb-tabular">
                                  المعلم: <strong className="text-[#C9D6F5]">{teacher?.full_name || 'معلم'}</strong> ·{' '}
                                  الأعضاء: <strong className="text-[#F4F7FF]">{groupMembers.length}</strong>
                                  {g.max_students ? ` / ${g.max_students}` : ' (مفتوح)'} · الكود:{' '}
                                  <span dir="ltr" className="font-mono text-[#FBBF24]">
                                    {g.invite_code}
                                  </span>
                                </div>
                                {pricingText && (
                                  <div className="text-xs font-semibold text-[#FBBF24] nb-tabular">
                                    {pricingText}
                                  </div>
                                )}
                                {scheduleText && (
                                  <div className="flex items-start gap-1.5 text-xs text-[#C9D6F5] nb-tabular">
                                    <Clock className="mt-0.5 h-3.5 w-3.5 text-[#FBBF24] shrink-0" />
                                    <span>{scheduleText}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-3">
                              <button
                                type="button"
                                onClick={() => void copyToClipboard(buildJoinLink(g.invite_code), 'تم نسخ رابط المجموعة')}
                                className="nb-btn h-8 px-2.5 text-xs"
                              >
                                <Link2 className="h-3.5 w-3.5 text-[#34D399]" />
                                <span>نسخ الرابط</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditGroupModal({
                                    id: g.id,
                                    teacherId: g.teacher_id,
                                    name: g.name,
                                    subject: g.subject || '',
                                    description: g.description || '',
                                    maxStudents: g.max_students != null ? String(g.max_students) : '',
                                    slots: normalizeGroupScheduleSlots(g),
                                    recurring: g.schedule_recurring_weekly !== false,
                                    price: String(g.price ?? 0),
                                    perSessionPrice: String(g.per_session_price ?? 0),
                                    bundleSessionsCount: String(g.bundle_sessions_count ?? 4),
                                    bundleDurationMonths: String(g.bundle_duration_months ?? 0),
                                    autoApproveMode: g.auto_approve_override === true ? 'auto' : g.auto_approve_override === false ? 'manual' : 'default',
                                    allowBundlePayment: g.allow_bundle_payment !== false,
                                    allowPerSessionPayment: g.allow_per_session_payment !== false,
                                    requiresCoupon: Boolean(g.requires_coupon),
                                    isOpenForJoin: g.is_open_for_join !== false
                                  })
                                }
                                className="nb-btn h-8 border-[#2E7CF6]/35 bg-[#2E7CF6]/12 px-2.5 text-xs text-[#2E7CF6]"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                <span>تعديل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpandedAdminMembersGroupId(expanded ? null : g.id)}
                                className="nb-btn h-8 px-2.5 text-xs"
                              >
                                <Users className="h-3.5 w-3.5 text-[#2E7CF6]" />
                                <span>الأعضاء ({groupMembers.length})</span>
                              </button>
                              {confirmDeleteGroupId === g.id ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleAdminDeleteGroup(g.id)}
                                    className="h-8 rounded-lg bg-[#FB7185] px-2.5 text-xs font-bold text-[#050A18]"
                                  >
                                    تأكيد الحذف
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteGroupId(null)}
                                    className="nb-btn h-8 px-2 text-xs"
                                  >
                                    إلغاء
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteGroupId(g.id)}
                                  className="nb-btn nb-btn-danger h-8 px-2.5 text-xs"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  <span>حذف</span>
                                </button>
                              )}
                            </div>

                            {expanded && (
                              <div className="space-y-2 rounded-xl border border-white/[0.06] bg-[#050A18] p-3">
                                <div className="flex gap-2">
                                  <input
                                    type="email"
                                    dir="ltr"
                                    value={adminGroupMemberEmails[g.id] || ''}
                                    onChange={(e) =>
                                      setAdminGroupMemberEmails((p) => ({ ...p, [g.id]: e.target.value }))
                                    }
                                    placeholder="بريد الطالب لإضافته مباشرة…"
                                    className="nb-input h-9 flex-1 text-xs"
                                  />
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleAdminAddGroupMember(g.id)}
                                    className="nb-btn nb-btn-primary h-9 px-3 text-xs whitespace-nowrap shrink-0"
                                  >
                                    إضافة طالب
                                  </button>
                                </div>
                                {groupMembers.length === 0 ? (
                                  <div className="py-2 text-center text-xs text-[#A8B6D8]">لسه مفيش طلاب في المجموعة دي — ضيفهم أو ابعتلهم كود الدعوة.</div>
                                ) : (
                                  <ul className="max-h-40 space-y-1.5 overflow-y-auto">
                                    {groupMembers.map((m) => {
                                      const st = profilesById.get(m.student_id);
                                      return (
                                        <li
                                          key={m.id}
                                          className="flex items-center justify-between gap-2 rounded-lg bg-[#0A1226] px-2.5 py-1.5 text-xs"
                                        >
                                          <span className="truncate text-[#F4F7FF]">
                                            {st?.full_name || 'طالب'}{' '}
                                            <span className="text-[#A8B6D8]">({st?.email || m.student_id})</span>
                                          </span>
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleAdminRemoveGroupMember(g.id, m.student_id)}
                                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#FB7185]/30 bg-[#FB7185]/10 px-2 text-[12px] font-semibold text-[#FB7185]"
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
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* Tab 5: إدارة الحصص (Admin) */}
              {activeTab === 'sessions' && (
                <section className="space-y-5">
                  <div className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-bold text-[#F4F7FF]">كل الحصص التعليمية</h2>
                        <p className="text-xs text-[#A8B6D8]">
                          أضف حصصاً جديدة لأي معلم، تحكم في حالتها، أعد تفعيل الحصص المنتهية، أو احذفها.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (!newSessTeacherId && approvedTeachers[0]) {
                            setNewSessTeacherId(approvedTeachers[0].id);
                          }
                          setShowCreateSession((v) => !v);
                        }}
                        className="nb-btn nb-btn-primary whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                        <span>{showCreateSession ? 'إغلاق نموذج الحصة' : 'إضافة حصة جديدة'}</span>
                      </button>
                    </div>

                    {showCreateSession && (
                      <form onSubmit={handleAdminCreateSession} className="space-y-4 border-t border-white/[0.08] pt-4">
                        <div className="grid gap-3 md:grid-cols-3">
                          <div>
                            <label className="nb-label">المعلم *</label>
                            <select
                              className="nb-input"
                              value={newSessTeacherId}
                              onChange={(e) => {
                                setNewSessTeacherId(e.target.value);
                                setNewSessGroupId('');
                              }}
                              required
                            >
                              <option value="">— اختر المعلم —</option>
                              {approvedTeachers.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.full_name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="nb-label">المجموعة (اختياري)</label>
                            <select
                              className="nb-input"
                              value={newSessGroupId}
                              onChange={(e) => setNewSessGroupId(e.target.value)}
                            >
                              <option value="">حصة حرة بدون مجموعة</option>
                              {groups
                                .filter((g) => !newSessTeacherId || g.teacher_id === newSessTeacherId)
                                .map((g) => (
                                  <option key={g.id} value={g.id}>
                                    {g.name}
                                  </option>
                                ))}
                            </select>
                          </div>
                          <div>
                            <label className="nb-label">عنوان الحصة *</label>
                            <input
                              className="nb-input"
                              placeholder="مثال: حصة مراجعة الجبر"
                              value={newSessTitle}
                              onChange={(e) => setNewSessTitle(e.target.value)}
                              required
                            />
                          </div>
                        </div>

                        <div className="grid gap-3 md:grid-cols-5">
                          <div>
                            <label className="nb-label">الحالة المبدئية</label>
                            <select
                              className="nb-input"
                              value={newSessMode}
                              onChange={(e) => setNewSessMode(e.target.value as 'live' | 'scheduled')}
                            >
                              <option value="live">مباشرة الآن</option>
                              <option value="scheduled">مجدولة</option>
                            </select>
                          </div>
                          {newSessMode === 'scheduled' && (
                            <div>
                              <label className="nb-label">موعد الحصة</label>
                              <input
                                type="datetime-local"
                                dir="ltr"
                                className="nb-input nb-tabular"
                                value={newSessScheduledAt}
                                onChange={(e) => setNewSessScheduledAt(e.target.value)}
                                required
                              />
                            </div>
                          )}
                          <div>
                            <label className="nb-label">المدة (دقيقة)</label>
                            <input
                              type="number"
                              min={10}
                              max={480}
                              dir="ltr"
                              className="nb-input nb-tabular"
                              value={newSessDuration}
                              onChange={(e) => setNewSessDuration(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="nb-label">نظام البث</label>
                            <select
                              className="nb-input"
                              value={newSessProvider}
                              onChange={(e) => setNewSessProvider(e.target.value as 'p2p' | 'daily')}
                            >
                              <option value="p2p">مكالمة مباشرة (عدد صغير)</option>
                              <option value="daily">بث جماعي (فصل كامل)</option>
                            </select>
                          </div>
                          <div>
                            <label className="nb-label">سعر الحصة</label>
                            <input
                              type="number"
                              min={0}
                              dir="ltr"
                              className="nb-input nb-tabular"
                              value={newSessPrice}
                              onChange={(e) => setNewSessPrice(e.target.value)}
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-4 text-xs text-[#F4F7FF]">
                            <label className="flex cursor-pointer items-center gap-2">
                              <input
                                type="checkbox"
                                checked={newSessWaitingRoom}
                                onChange={(e) => setNewSessWaitingRoom(e.target.checked)}
                              />
                              <span>تفعيل غرفة الانتظار</span>
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-[#FBBF24]">
                              <input
                                type="checkbox"
                                checked={newSessRequiresCoupon}
                                onChange={(e) => setNewSessRequiresCoupon(e.target.checked)}
                              />
                              <Ticket className="h-3.5 w-3.5" />
                              <span>تتطلب كوبون دفع للدخول</span>
                            </label>
                          </div>
                          <button
                            type="submit"
                            disabled={creatingSession}
                            className="nb-btn nb-btn-primary whitespace-nowrap shrink-0"
                          >
                            <Check className="h-4 w-4" />
                            <span>{creatingSession ? 'جارٍ الإنشاء…' : 'إنشاء الحصة'}</span>
                          </button>
                        </div>
                      </form>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="relative min-w-[220px] flex-1">
                        <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A8B6D8]" />
                        <input
                          className="nb-input pr-9"
                          placeholder="ابحث بعنوان الحصة، الكود، المعلم، أو المجموعة…"
                          value={sessionSearch}
                          onChange={(e) => setSessionSearch(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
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
                            onClick={() => setSessionStatusFilter(id)}
                            className={`nb-btn h-9 px-3 text-xs ${
                              sessionStatusFilter === id ? 'border-[#2E7CF6] bg-[#2E7CF6]/18 text-[#F4F7FF]' : ''
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {filteredSessions.length === 0 ? (
                    <div className="nb-card p-10 text-center text-sm text-[#A8B6D8]">
                      مفيش حصص مطابقة للفلتر ده — جرّب تعدّله أو اعمل حصة جديدة من فوق.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredSessions.map((s) => {
                        const t = profilesById.get(s.teacher_id);
                        const g = s.group_id ? groupsById.get(s.group_id) : null;
                        const isBusy = busySessionId === s.id;
                        return (
                          <article
                            key={s.id}
                            className="nb-card flex flex-col justify-between gap-4 p-4 sm:p-5 lg:flex-row lg:items-center"
                          >
                            <div className="min-w-0 space-y-1">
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
                                <span className="text-[#C9D6F5]">{t?.full_name || 'معلم'}</span>
                                <span className="text-[#7286B3]">·</span>
                                <span className="text-[#A8B6D8]">{g?.name || 'حصة حرة'}</span>
                                <span className="text-[#7286B3]">·</span>
                                <span dir="ltr" className="font-mono text-[#FBBF24] nb-tabular">
                                  {s.room_code}
                                </span>
                                {s.requires_coupon && (
                                  <span className="font-bold text-[#FBBF24]">· بكوبون</span>
                                )}
                              </div>
                              <h3 className="text-base font-bold text-[#F4F7FF] truncate">{s.title}</h3>
                              <div className="text-xs text-[#A8B6D8] nb-tabular">
                                {s.scheduled_at
                                  ? `موعد: ${formatArDateTime(s.scheduled_at)}`
                                  : `أُنشئت: ${formatArDateTime(s.created_at)}`}
                                {s.duration_minutes ? ` · المدة: ${s.duration_minutes} د` : ''}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              {s.status === 'ended' ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleAdminReactivateSession(s, false)}
                                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#34D399]/40 bg-[#34D399]/15 px-3 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/25 whitespace-nowrap cursor-pointer"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  <span>إعادة تفعيل الحصة</span>
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/room/${encodeURIComponent(s.room_code)}`)}
                                    className="nb-btn nb-btn-primary h-9 px-3 text-xs whitespace-nowrap"
                                  >
                                    <Play className="h-3.5 w-3.5" />
                                    <span>فتح الغرفة</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleAdminEndSession(s)}
                                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 px-3 text-xs font-semibold text-[#FB7185] whitespace-nowrap cursor-pointer"
                                  >
                                    <Square className="h-3 w-3" />
                                    <span>إنهاء</span>
                                  </button>
                                </>
                              )}

                              <button
                                type="button"
                                onClick={() => setPreQuizModalSession(s)}
                                className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                                  preQuizSessionIds.has(s.id)
                                    ? 'border-[#FBBF24]/45 bg-[#FBBF24]/15 text-[#FBBF24]'
                                    : 'border-white/10 bg-[#101B36] text-[#F4F7FF] hover:bg-[#16244A]'
                                }`}
                                title="اختبار مصغر قبل دخول غرفة الانتظار"
                              >
                                <ClipboardCheck className="h-3.5 w-3.5" />
                                <span>
                                  {preQuizSessionIds.has(s.id) ? 'اختبار الدخول (مفعّل)' : 'اختبار قبل الانتظار'}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => void copyToClipboard(buildJoinLink(s.room_code), 'تم نسخ رابط الحصة')}
                                className="nb-btn h-9 px-3 text-xs whitespace-nowrap"
                              >
                                <Link2 className="h-3.5 w-3.5 text-[#34D399]" />
                                <span>نسخ الرابط</span>
                              </button>

                              {confirmDeleteSessionId === s.id ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleAdminDeleteSession(s.id)}
                                    className="h-9 rounded-xl bg-[#FB7185] px-3 text-xs font-bold text-[#050A18] cursor-pointer"
                                  >
                                    تأكيد الحذف
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSessionId(null)}
                                    className="nb-btn h-9 px-2.5 text-xs"
                                  >
                                    إلغاء
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSessionId(s.id)}
                                  className="nb-btn nb-btn-danger h-9 px-2.5 text-xs"
                                  title="حذف الحصة"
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
                </section>
              )}

              {/* Tab 6: التقويم الأسبوعي الشامل (Admin) */}
              {activeTab === 'calendar' && (
                <WeeklyCalendarTab
                  mode="admin"
                  sessions={sessions}
                  groups={groups}
                  snapshots={snapshots}
                  teachersById={profilesById}
                  busySessionId={busySessionId}
                  onTeacherOpenOrStartSession={handleAdminCalendarOpenOrStart}
                  onTeacherReactivateSession={handleAdminReactivateSession}
                  onAdminEndSession={handleAdminEndSession}
                  onTeacherCreateSlotSession={handleAdminCalendarCreateSlotSession}
                />
              )}

              {/* Tab 7: إدارة الكوبونات (Admin) */}
              {activeTab === 'coupons' && (
                <CouponsManager
                  isAdmin
                  currentUserId={user!.id}
                  teachers={teachers}
                  groups={groups}
                  sessions={sessions}
                  students={students}
                  coupons={coupons}
                  redemptions={couponRedemptions}
                  onReload={() => loadData(true)}
                  tablesUnavailable={couponsTablesUnavailable}
                  tablesError={couponsTablesError}
                />
              )}

              {/* Tab: مهام الطلاب (Admin) */}
              {activeTab === 'assignments' && user && (
                <AssignmentsManager
                  isAdmin
                  currentUserId={user.id}
                  groups={groups}
                  sessions={sessions}
                  teachers={teachers}
                  students={students}
                />
              )}

              {/* Tab: ميدان التدريب (Admin) */}
              {activeTab === 'banks' && user && (
                <QuestionBanksManager
                  isAdmin
                  currentUserId={user.id}
                  teachers={teachers}
                />
              )}

              {/* Tab: مفاتيح التجربة العامة لسيجما (Admin) */}
              {activeTab === 'ai' && <GeminiKeysSettings scope="admin" />}

              {/* Tab: تقارير وتحليلات الطلاب (Admin) */}
              {activeTab === 'reports' && (
                <StudentReportsAnalytics
                  isAdmin
                  rows={adminReportRows}
                  groups={groups}
                  sessions={sessions}
                  students={students}
                  teachers={teachers}
                />
              )}
            </>
          )}
        </div>

        {/* Admin Edit Group Modal */}
        {editGroupModal && (
          <div
            dir="rtl"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm overflow-y-auto"
          >
            <form
              onSubmit={handleAdminSaveGroupEdit}
              className="w-full max-w-2xl rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4 my-auto"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
                <h2 className="text-lg font-bold text-[#F4F7FF]">تعديل المجموعة — {editGroupModal.name}</h2>
                <button
                  type="button"
                  onClick={() => setEditGroupModal(null)}
                  className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="nb-label">المعلم المالك</label>
                  <select
                    className="nb-input"
                    value={editGroupModal.teacherId}
                    onChange={(e) => setEditGroupModal({ ...editGroupModal, teacherId: e.target.value })}
                  >
                    {approvedTeachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="nb-label">اسم المجموعة *</label>
                  <input
                    className="nb-input"
                    required
                    value={editGroupModal.name}
                    onChange={(e) => setEditGroupModal({ ...editGroupModal, name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="nb-label">المادة</label>
                  <input
                    className="nb-input"
                    value={editGroupModal.subject}
                    onChange={(e) => setEditGroupModal({ ...editGroupModal, subject: e.target.value })}
                  />
                </div>
                <div>
                  <label className="nb-label">الحد الأقصى للطلاب</label>
                  <input
                    type="number"
                    min={1}
                    dir="ltr"
                    className="nb-input nb-tabular"
                    placeholder="مفتوح"
                    value={editGroupModal.maxStudents}
                    onChange={(e) => setEditGroupModal({ ...editGroupModal, maxStudents: e.target.value })}
                  />
                </div>
              </div>

              <GroupScheduleEditor
                slots={editGroupModal.slots}
                onChangeSlots={(slots) => setEditGroupModal({ ...editGroupModal, slots })}
                recurringWeekly={editGroupModal.recurring}
                onChangeRecurringWeekly={(recurring) => setEditGroupModal({ ...editGroupModal, recurring })}
                price={editGroupModal.price}
                onChangePrice={(price) => setEditGroupModal({ ...editGroupModal, price })}
                perSessionPrice={editGroupModal.perSessionPrice}
                onChangePerSessionPrice={(perSessionPrice) =>
                  setEditGroupModal({ ...editGroupModal, perSessionPrice })
                }
                bundleSessionsCount={editGroupModal.bundleSessionsCount}
                onChangeBundleSessionsCount={(bundleSessionsCount) =>
                  setEditGroupModal({ ...editGroupModal, bundleSessionsCount })
                }
                bundleDurationMonths={editGroupModal.bundleDurationMonths}
                onChangeBundleDurationMonths={(bundleDurationMonths) =>
                  setEditGroupModal({ ...editGroupModal, bundleDurationMonths })
                }
                allowBundlePayment={editGroupModal.allowBundlePayment}
                onChangeAllowBundlePayment={(allowBundlePayment) =>
                  setEditGroupModal({ ...editGroupModal, allowBundlePayment })
                }
                allowPerSessionPayment={editGroupModal.allowPerSessionPayment}
                onChangeAllowPerSessionPayment={(allowPerSessionPayment) =>
                  setEditGroupModal({ ...editGroupModal, allowPerSessionPayment })
                }
                requiresCoupon={editGroupModal.requiresCoupon}
                onChangeRequiresCoupon={(requiresCoupon) =>
                  setEditGroupModal({ ...editGroupModal, requiresCoupon })
                }
              />

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <label className="flex items-center gap-2 text-xs text-[#F4F7FF]">
                  <span>قبول الطلاب:</span>
                  <select className="nb-input h-9 w-auto text-xs" value={editGroupModal.autoApproveMode} onChange={(e) => setEditGroupModal({ ...editGroupModal, autoApproveMode: e.target.value as 'default'|'auto'|'manual' })}>
                    <option value="default">حسب إعداد المعلم العام</option>
                    <option value="auto">أي طالب يشترك مباشرة</option>
                    <option value="manual">لازم المعلم يراجع ويوافق</option>
                  </select>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[#F4F7FF]">
                  <input
                    type="checkbox"
                    checked={editGroupModal.isOpenForJoin}
                    onChange={(e) => setEditGroupModal({ ...editGroupModal, isOpenForJoin: e.target.checked })}
                  />
                  <span>مفتوحة للتسجيل</span>
                </label>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setEditGroupModal(null)} className="nb-btn">
                    إلغاء
                  </button>
                  <button type="submit" disabled={savingGroupEdit} className="nb-btn nb-btn-primary">
                    {savingGroupEdit ? 'جارٍ الحفظ…' : 'حفظ التغييرات'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* Reject / Suspend Reason Modal */}
        {reasonModal && (
          <div
            dir="rtl"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          >
            <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4">
              <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                {reasonModal.action === 'reject' ? 'رفض حساب المعلم' : 'تعليق الحساب'}
              </h2>
              <p className="text-xs leading-relaxed text-[#A8B6D8]">
                سيتم إيقاف وصول <strong className="text-[#F4F7FF]">{reasonModal.target.full_name}</strong> وعرض السبب
                المكتوب في شاشة حالة الحساب.
              </p>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">السبب (يظهر للمستخدم)</label>
                <textarea
                  rows={3}
                  value={reasonModal.reason}
                  onChange={(e) => setReasonModal({ ...reasonModal, reason: e.target.value })}
                  placeholder="اكتب سبب الرفض أو التعليق بوضوح…"
                  className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReasonModal(null)}
                  className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={busyUserId === reasonModal.target.id}
                  onClick={() =>
                    void handleReviewAccount(reasonModal.target.id, reasonModal.action, reasonModal.reason)
                  }
                  className="h-9 rounded-xl bg-[#FB7185] px-4 text-xs font-bold text-[#050A18] hover:brightness-105 disabled:opacity-50 cursor-pointer"
                >
                  {busyUserId === reasonModal.target.id
                    ? 'جارٍ التنفيذ…'
                    : reasonModal.action === 'reject'
                    ? 'تأكيد الرفض'
                    : 'تأكيد التعليق'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Delete Confirmation Modal */}
        {deleteTarget && (
          <div
            dir="rtl"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          >
            <div className="w-full max-w-md rounded-2xl border border-[#FB7185]/30 bg-[#0A1226] p-6 shadow-2xl space-y-4">
              <h2 className="text-lg font-bold text-[#FB7185]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                تأكيد حذف الحساب نهائياً
              </h2>
              <p className="text-sm leading-relaxed text-[#A8B6D8]">
                هل أنت متأكد من حذف حساب <strong className="text-[#F4F7FF]">{deleteTarget.full_name}</strong> (
                <span dir="ltr" className="font-mono">
                  {deleteTarget.email}
                </span>
                )؟ سيتم حذف بياناته وعضوياته نهائياً ولا يمكن التراجع عن هذا الإجراء.
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
                >
                  تراجع
                </button>
                <button
                  type="button"
                  disabled={busyUserId === deleteTarget.id}
                  onClick={() => void handleDeleteAccount(deleteTarget)}
                  className="h-9 rounded-xl bg-[#FB7185] px-4 text-xs font-bold text-[#050A18] hover:brightness-105 disabled:opacity-50 cursor-pointer"
                >
                  {busyUserId === deleteTarget.id ? 'جارٍ الحذف…' : 'نعم، حذف الحساب'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Edit Teacher / Student Profile Modal */}
        {editModal && (
          <div
            dir="rtl"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm overflow-y-auto"
          >
            <form
              onSubmit={handleSaveEdit}
              className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4 my-auto"
            >
              <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
                <div>
                  <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    تعديل بيانات {editModal.target.role === 'teacher' ? 'المعلم' : 'الطالب'}
                  </h2>
                  <p className="text-xs text-[#A8B6D8]">{editModal.target.full_name}</p>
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
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الاسم الكامل</label>
                  <input
                    type="text"
                    required
                    value={editModal.fullName}
                    onChange={(e) => setEditModal({ ...editModal, fullName: e.target.value })}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">البريد الإلكتروني</label>
                  <input
                    type="email"
                    dir="ltr"
                    required
                    value={editModal.email}
                    onChange={(e) => setEditModal({ ...editModal, email: e.target.value })}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">رقم الواتساب</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={editModal.whatsapp}
                    onChange={(e) => setEditModal({ ...editModal, whatsapp: e.target.value })}
                    placeholder="اتركه فارغاً للإزالة"
                    className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الدور</label>
                  <select
                    value={editModal.role}
                    onChange={(e) =>
                      setEditModal({ ...editModal, role: e.target.value === 'teacher' ? 'teacher' : 'student' })
                    }
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  >
                    <option value="teacher">معلم</option>
                    <option value="student">طالب</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">حالة الحساب</label>
                  <select
                    value={editModal.accountStatus}
                    onChange={(e) =>
                      setEditModal({ ...editModal, accountStatus: e.target.value as AccountStatus })
                    }
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  >
                    <option value="approved">مفعّل</option>
                    <option value="pending">قيد المراجعة</option>
                    <option value="suspended">معلّق</option>
                    <option value="rejected">مرفوض</option>
                  </select>
                </div>
              </div>

              {editModal.role === 'teacher' && (
                <label className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#050A18] px-3.5 py-2.5 text-xs cursor-pointer">
                  <span className="font-semibold text-[#F4F7FF]">تفعيل القبول التلقائي لطلاب هذا المعلم</span>
                  <input
                    type="checkbox"
                    checked={editModal.autoApproveStudents}
                    onChange={(e) => setEditModal({ ...editModal, autoApproveStudents: e.target.checked })}
                    className="accent-[#34D399]"
                  />
                </label>
              )}

              {(editModal.accountStatus === 'rejected' || editModal.accountStatus === 'suspended') && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">سبب الرفض / التعليق</label>
                  <textarea
                    rows={2}
                    value={editModal.rejectionReason}
                    onChange={(e) => setEditModal({ ...editModal, rejectionReason: e.target.value })}
                    placeholder="يظهر للمستخدم في صفحة حالة الحساب…"
                    className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>
              )}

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
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{savingEdit ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Create Teacher / Student Account Modal */}
        {createModal && (
          <div
            dir="rtl"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm overflow-y-auto"
          >
            <form
              onSubmit={handleCreateUser}
              className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl space-y-4 my-auto"
            >
              <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
                <div>
                  <h2 className="text-lg font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    {createModal.role === 'teacher' ? 'إنشاء حساب معلم جديد' : 'إنشاء حساب طالب جديد'}
                  </h2>
                  <p className="text-xs text-[#A8B6D8]">
                    يُفعَّل الحساب فوراً بدون الحاجة لتأكيد البريد الإلكتروني.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateModal(null)}
                  className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Role Selector (Teacher or Student only) */}
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-[#050A18] p-1">
                <button
                  type="button"
                  onClick={() => setCreateModal({ ...createModal, role: 'teacher', groupId: '' })}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    createModal.role === 'teacher'
                      ? 'bg-[#2E7CF6] text-[#050A18]'
                      : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  <GraduationCap className="h-3.5 w-3.5" />
                  <span>حساب معلم</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreateModal({ ...createModal, role: 'student' })}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    createModal.role === 'student'
                      ? 'bg-[#34D399] text-[#06231A]'
                      : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>حساب طالب</span>
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الاسم الكامل</label>
                  <input
                    type="text"
                    required
                    value={createModal.fullName}
                    onChange={(e) => setCreateModal({ ...createModal, fullName: e.target.value })}
                    placeholder={createModal.role === 'teacher' ? 'أ. أحمد محمد' : 'محمد علي'}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">البريد الإلكتروني</label>
                  <input
                    type="email"
                    dir="ltr"
                    required
                    value={createModal.email}
                    onChange={(e) => setCreateModal({ ...createModal, email: e.target.value })}
                    placeholder="user@example.com"
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">رقم الواتساب (اختياري)</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={createModal.whatsapp}
                    onChange={(e) => setCreateModal({ ...createModal, whatsapp: e.target.value })}
                    placeholder="01012345678"
                    className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[#A8B6D8]">كلمة المرور (6 أحرف على الأقل)</label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCreateModal({
                            ...createModal,
                            password: generateStrongPassword(10),
                            showPassword: true
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-0.5 text-[12px] font-semibold text-[#2E7CF6] hover:bg-white/[0.1] cursor-pointer"
                      >
                        <KeyRound className="h-3 w-3" />
                        <span>توليد عشوائي</span>
                      </button>
                      {createModal.email.trim() && createModal.password.length >= 6 && (
                        <button
                          type="button"
                          onClick={() =>
                            void copyToClipboard(
                              `البريد: ${createModal.email.trim()}\nكلمة المرور: ${createModal.password}`,
                              'تم نسخ بيانات الدخول للمستخدم'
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
                      type={createModal.showPassword ? 'text' : 'password'}
                      dir="ltr"
                      required
                      minLength={6}
                      value={createModal.password}
                      onChange={(e) => setCreateModal({ ...createModal, password: e.target.value })}
                      placeholder="••••••"
                      className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] pl-10 pr-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setCreateModal({ ...createModal, showPassword: !createModal.showPassword })}
                      title={createModal.showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      className="absolute left-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                    >
                      {createModal.showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              {createModal.role === 'teacher' && (
                <label className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#050A18] px-3.5 py-2.5 text-xs cursor-pointer">
                  <span className="font-semibold text-[#F4F7FF]">تفعيل القبول التلقائي لطلاب هذا المعلم</span>
                  <input
                    type="checkbox"
                    checked={createModal.autoApproveStudents}
                    onChange={(e) => setCreateModal({ ...createModal, autoApproveStudents: e.target.checked })}
                    className="accent-[#34D399]"
                  />
                </label>
              )}

              {createModal.role === 'student' && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">
                    تسجيل مباشر في مجموعة (اختياري)
                  </label>
                  <select
                    value={createModal.groupId}
                    onChange={(e) => setCreateModal({ ...createModal, groupId: e.target.value })}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  >
                    <option value="">بدون تسجيل في مجموعة حالياً</option>
                    {groups.map((g) => {
                      const tName = profilesById.get(g.teacher_id)?.full_name || 'معلم';
                      const count = groupMemberCounts.get(g.id) || 0;
                      const isFull = g.max_students != null && count >= g.max_students;
                      const cap = g.max_students != null ? ` (${count}/${g.max_students}${isFull ? ' - مكتملة' : ''})` : ` (${count})`;
                      return (
                        <option key={g.id} value={g.id} disabled={isFull}>
                          {g.name} — {tName}
                          {cap}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] pt-3">
                <button
                  type="button"
                  onClick={() => setCreateModal(null)}
                  className="h-9 rounded-xl border border-white/10 bg-[#101B36] px-4 text-xs font-semibold text-[#F4F7FF] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>{creatingUser ? 'جارٍ الإنشاء…' : 'إنشاء الحساب'}</span>
                </button>
              </div>
            </form>
          </div>
        )}
        {user && (
          <SessionPreQuizManagerModal
            session={preQuizModalSession}
            currentUserId={user.id}
            onClose={() => setPreQuizModalSession(null)}
            onSaved={() => void loadData(true)}
          />
        )}
      </OrbitShell>
    </RoleGuard>
  );
};
