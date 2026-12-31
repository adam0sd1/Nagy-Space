import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  Filter,
  Layers,
  Link2,
  LogIn,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Square,
  Ticket,
  X
} from 'lucide-react';
import {
  WEEKDAYS_AR,
  buildJoinLink,
  computeDurationMinutes,
  copyToClipboard,
  downloadSnapshotNboard,
  normalizeGroupScheduleSlots,
  sessionStatusText
} from '../lib/classroom-helpers';
import { navigate } from '../router';
import type {
  BoardSnapshotRow,
  GroupRow,
  GroupScheduleSlot,
  ProfileRow,
  SessionParticipantRow,
  SessionRow
} from '../types/classroom';

interface WeeklyCalendarTabProps {
  mode: 'teacher' | 'student' | 'admin';
  sessions: SessionRow[];
  groups: GroupRow[];
  snapshots?: BoardSnapshotRow[];
  participants?: SessionParticipantRow[];
  teachersById?: Map<string, ProfileRow>;
  busySessionId?: string | null;
  onJoinSession?: (roomCode: string) => void | Promise<void>;
  onTeacherOpenOrStartSession?: (session: SessionRow) => void | Promise<void>;
  onTeacherReactivateSession?: (session: SessionRow, openRoom: boolean) => void | Promise<void>;
  onAdminEndSession?: (session: SessionRow) => void | Promise<void>;
  onTeacherCreateSlotSession?: (
    group: GroupRow,
    slot: GroupScheduleSlot,
    scheduledIso: string
  ) => void | Promise<void>;
}

interface ColorToken {
  hex: string;
  border: string;
  bg: string;
  bar: string;
}

const TEACHER_COLOR_PALETTE: ColorToken[] = [
  {
    hex: '#2E7CF6',
    border: 'rgba(122, 162, 255, 0.38)',
    bg: 'rgba(122, 162, 255, 0.12)',
    bar: '#2E7CF6'
  },
  {
    hex: '#34D399',
    border: 'rgba(95, 212, 160, 0.38)',
    bg: 'rgba(95, 212, 160, 0.12)',
    bar: '#34D399'
  },
  {
    hex: '#FBBF24',
    border: 'rgba(242, 194, 91, 0.38)',
    bg: 'rgba(242, 194, 91, 0.12)',
    bar: '#FBBF24'
  },
  {
    hex: '#b794f4',
    border: 'rgba(183, 148, 244, 0.38)',
    bg: 'rgba(183, 148, 244, 0.12)',
    bar: '#b794f4'
  },
  {
    hex: '#38bdf8',
    border: 'rgba(56, 189, 248, 0.38)',
    bg: 'rgba(56, 189, 248, 0.12)',
    bar: '#38bdf8'
  },
  {
    hex: '#fb7185',
    border: 'rgba(251, 113, 133, 0.38)',
    bg: 'rgba(251, 113, 133, 0.12)',
    bar: '#fb7185'
  },
  {
    hex: '#fb923c',
    border: 'rgba(251, 146, 60, 0.38)',
    bg: 'rgba(251, 146, 60, 0.12)',
    bar: '#fb923c'
  },
  {
    hex: '#2dd4bf',
    border: 'rgba(45, 212, 191, 0.38)',
    bg: 'rgba(45, 212, 191, 0.12)',
    bar: '#2dd4bf'
  }
];

const GROUP_COLOR_PALETTE: string[] = [
  '#94b8ff',
  '#7ae2b4',
  '#f6cf78',
  '#c9b0f8',
  '#67d2fc',
  '#fda4af',
  '#fdba74',
  '#5eead4'
];

function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getWeekSaturdayStart(weekOffset: number): Date {
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const daysSinceSaturday = (todayMidnight.getDay() - 6 + 7) % 7;
  const sat = new Date(todayMidnight);
  sat.setDate(todayMidnight.getDate() - daysSinceSaturday + weekOffset * 7);
  return sat;
}

function formatArabicTime(date: Date): string {
  return date.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
}

function formatSlotTimeLabel(hhmm: string): string {
  const [hStr, mStr] = (hhmm || '18:00').split(':');
  const d = new Date();
  d.setHours(Number(hStr) || 18, Number(mStr) || 0, 0, 0);
  return formatArabicTime(d);
}

interface DayBucketSession {
  kind: 'session';
  sortMs: number;
  session: SessionRow;
  refDate: Date;
}

interface DayBucketSlot {
  kind: 'slot';
  sortMs: number;
  group: GroupRow;
  slot: GroupScheduleSlot;
  scheduledDate: Date;
}

type DayCalendarItem = DayBucketSession | DayBucketSlot;

type CalendarStatusFilter = 'all' | 'live' | 'scheduled' | 'upcoming' | 'past' | 'slots';
type CalendarAccessFilter = 'all' | 'group_only' | 'free_only' | 'coupon_only';

export const WeeklyCalendarTab: React.FC<WeeklyCalendarTabProps> = ({
  mode,
  sessions,
  groups,
  snapshots = [],
  participants = [],
  teachersById,
  busySessionId,
  onJoinSession,
  onTeacherOpenOrStartSession,
  onTeacherReactivateSession,
  onAdminEndSession,
  onTeacherCreateSlotSession
}) => {
  const [weekOffset, setWeekOffset] = useState(0);
  const [statusFilter, setStatusFilter] = useState<CalendarStatusFilter>('all');
  const [teacherFilter, setTeacherFilter] = useState<string>('all');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [accessFilter, setAccessFilter] = useState<CalendarAccessFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [creatingSlotKey, setCreatingSlotKey] = useState<string | null>(null);

  const isAdmin = mode === 'admin';
  const todayKey = useMemo(() => toLocalDateKey(new Date()), []);

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const participantBySession = useMemo(
    () => new Map(participants.map((p) => [p.session_id, p])),
    [participants]
  );
  const latestSnapshotBySession = useMemo(() => {
    const map = new Map<string, BoardSnapshotRow>();
    for (const snap of snapshots) {
      if (!map.has(snap.session_id)) map.set(snap.session_id, snap);
    }
    return map;
  }, [snapshots]);

  // Collect all teachers present in sessions or groups (plus any passed in teachersById)
  const platformTeachers = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) if (s.teacher_id) ids.add(s.teacher_id);
    for (const g of groups) if (g.teacher_id) ids.add(g.teacher_id);
    if (teachersById) {
      for (const [id, prof] of teachersById.entries()) {
        if (prof.role === 'teacher') ids.add(id);
      }
    }
    const list = Array.from(ids).map((id) => ({
      id,
      name: teachersById?.get(id)?.full_name || 'معلم'
    }));
    list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    return list;
  }, [groups, sessions, teachersById]);

  const teacherColorMap = useMemo(() => {
    const map = new Map<string, ColorToken>();
    platformTeachers.forEach((t, idx) => {
      map.set(t.id, TEACHER_COLOR_PALETTE[idx % TEACHER_COLOR_PALETTE.length]);
    });
    return map;
  }, [platformTeachers]);

  const groupColorMap = useMemo(() => {
    const map = new Map<string, string>();
    const sortedGroups = [...groups].sort((a, b) => a.id.localeCompare(b.id));
    sortedGroups.forEach((g, idx) => {
      map.set(g.id, GROUP_COLOR_PALETTE[idx % GROUP_COLOR_PALETTE.length]);
    });
    return map;
  }, [groups]);

  const selectableGroups = useMemo(() => {
    if (!isAdmin || teacherFilter === 'all') return groups;
    return groups.filter((g) => g.teacher_id === teacherFilter);
  }, [groups, isAdmin, teacherFilter]);

  const weekDays = useMemo(() => {
    const start = getWeekSaturdayStart(weekOffset);
    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(start);
      date.setDate(start.getDate() + i);
      const dateKey = toLocalDateKey(date);
      const weekdayMeta = WEEKDAYS_AR[i];
      return {
        idx: i,
        dayName: weekdayMeta?.value || date.toLocaleDateString('ar-EG', { weekday: 'long' }),
        jsDay: date.getDay(),
        date,
        dateKey,
        isToday: dateKey === todayKey,
        isPast: dateKey < todayKey
      };
    });
  }, [todayKey, weekOffset]);

  const weekRangeLabel = useMemo(() => {
    const first = weekDays[0]?.date;
    const last = weekDays[6]?.date;
    if (!first || !last) return '';
    const fText = first.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' });
    const lText = last.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', year: 'numeric' });
    return `${fText} – ${lText}`;
  }, [weekDays]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredSessions = useMemo(() => {
    if (statusFilter === 'slots') return [];
    return sessions.filter((s) => {
      if (isAdmin && teacherFilter !== 'all' && s.teacher_id !== teacherFilter) return false;
      if (groupFilter === '__free__' && s.group_id !== null) return false;
      if (groupFilter !== 'all' && groupFilter !== '__free__' && s.group_id !== groupFilter) return false;

      if (statusFilter === 'live' && s.status !== 'live') return false;
      if (statusFilter === 'scheduled' && s.status !== 'scheduled') return false;
      if (statusFilter === 'upcoming' && s.status === 'ended') return false;
      if (statusFilter === 'past' && s.status !== 'ended') return false;

      if (isAdmin) {
        if (accessFilter === 'group_only' && !s.group_id) return false;
        if (accessFilter === 'free_only' && s.group_id !== null) return false;
        if (accessFilter === 'coupon_only') {
          const grp = s.group_id ? groupMap.get(s.group_id) : null;
          if (!s.requires_coupon && !grp?.requires_coupon) return false;
        }
      }

      if (normalizedQuery) {
        const grp = s.group_id ? groupMap.get(s.group_id) : null;
        const teacher = teachersById?.get(s.teacher_id);
        const hay = [
          s.title,
          s.room_code,
          grp?.name || '',
          grp?.subject || '',
          teacher?.full_name || ''
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }

      return true;
    });
  }, [
    accessFilter,
    groupFilter,
    groupMap,
    isAdmin,
    normalizedQuery,
    sessions,
    statusFilter,
    teacherFilter,
    teachersById
  ]);

  const itemsByDayKey = useMemo(() => {
    const map = new Map<string, DayCalendarItem[]>();
    for (const d of weekDays) map.set(d.dateKey, []);

    const coveredGroupDays = new Set<string>();

    for (const sess of filteredSessions) {
      const rawRef = sess.scheduled_at || sess.started_at || sess.created_at;
      const refDate = new Date(rawRef);
      if (Number.isNaN(refDate.getTime())) continue;
      const key = toLocalDateKey(refDate);
      const bucket = map.get(key);
      if (!bucket) continue;
      bucket.push({
        kind: 'session',
        sortMs: refDate.getTime(),
        session: sess,
        refDate
      });
      if (sess.group_id) {
        coveredGroupDays.add(`${sess.group_id}:${key}`);
      }
    }

    // Track concrete group sessions even if statusFilter === 'slots' so we don't duplicate existing sessions
    if (statusFilter === 'slots') {
      for (const sess of sessions) {
        if (!sess.group_id) continue;
        const rawRef = sess.scheduled_at || sess.started_at || sess.created_at;
        const refDate = new Date(rawRef);
        if (Number.isNaN(refDate.getTime())) continue;
        coveredGroupDays.add(`${sess.group_id}:${toLocalDateKey(refDate)}`);
      }
    }

    // Add recurring weekly schedule slots for today & future days when no concrete session exists yet
    const includeSlots =
      statusFilter !== 'past' &&
      statusFilter !== 'live' &&
      groupFilter !== '__free__' &&
      accessFilter !== 'free_only';

    if (includeSlots) {
      for (const grp of groups) {
        if (isAdmin && teacherFilter !== 'all' && grp.teacher_id !== teacherFilter) continue;
        if (groupFilter !== 'all' && grp.id !== groupFilter) continue;
        if (accessFilter === 'coupon_only' && !grp.requires_coupon) continue;
        if (grp.schedule_recurring_weekly === false && weekOffset !== 0) continue;

        if (normalizedQuery) {
          const teacher = teachersById?.get(grp.teacher_id);
          const hay = [grp.name, grp.subject || '', teacher?.full_name || ''].join(' ').toLowerCase();
          if (!hay.includes(normalizedQuery)) continue;
        }

        const slots = normalizeGroupScheduleSlots(grp);
        if (!slots.length) continue;

        for (const day of weekDays) {
          if (day.isPast) continue;
          if (coveredGroupDays.has(`${grp.id}:${day.dateKey}`)) continue;

          for (const slot of slots) {
            if (slot.day !== day.dayName) continue;
            const [hhStr, mmStr] = (slot.time || '18:00').split(':');
            const scheduledDate = new Date(day.date);
            scheduledDate.setHours(
              Math.max(0, Math.min(23, Number(hhStr) || 18)),
              Math.max(0, Math.min(59, Number(mmStr) || 0)),
              0,
              0
            );

            const bucket = map.get(day.dateKey);
            if (bucket) {
              bucket.push({
                kind: 'slot',
                sortMs: scheduledDate.getTime(),
                group: grp,
                slot,
                scheduledDate
              });
            }
          }
        }
      }
    }

    for (const list of map.values()) {
      list.sort((a, b) => a.sortMs - b.sortMs);
    }
    return map;
  }, [
    accessFilter,
    filteredSessions,
    groupFilter,
    groups,
    isAdmin,
    normalizedQuery,
    sessions,
    statusFilter,
    teacherFilter,
    teachersById,
    weekDays,
    weekOffset
  ]);

  const weekSummary = useMemo(() => {
    let liveCount = 0;
    let upcomingCount = 0;
    let endedCount = 0;
    let recurringSlotCount = 0;
    const teacherCounts = new Map<string, number>();

    for (const day of weekDays) {
      const list = itemsByDayKey.get(day.dateKey) || [];
      for (const item of list) {
        const tId = item.kind === 'slot' ? item.group.teacher_id : item.session.teacher_id;
        if (tId) teacherCounts.set(tId, (teacherCounts.get(tId) || 0) + 1);
        if (item.kind === 'slot') {
          recurringSlotCount++;
        } else if (item.session.status === 'live') {
          liveCount++;
        } else if (item.session.status === 'scheduled') {
          upcomingCount++;
        } else {
          endedCount++;
        }
      }
    }
    return {
      totalConcrete: liveCount + upcomingCount + endedCount,
      liveCount,
      upcomingCount,
      endedCount,
      recurringSlotCount,
      teacherCounts
    };
  }, [itemsByDayKey, weekDays]);

  const visibleDays = useMemo(() => {
    if (!selectedDayKey) return weekDays;
    return weekDays.filter((d) => d.dateKey === selectedDayKey);
  }, [selectedDayKey, weekDays]);

  const hasActiveFilters =
    statusFilter !== 'all' ||
    teacherFilter !== 'all' ||
    groupFilter !== 'all' ||
    accessFilter !== 'all' ||
    normalizedQuery !== '' ||
    selectedDayKey !== null;

  const resetAllFilters = () => {
    setStatusFilter('all');
    setTeacherFilter('all');
    setGroupFilter('all');
    setAccessFilter('all');
    setSearchQuery('');
    setSelectedDayKey(null);
  };

  const handleCreateFromSlot = async (group: GroupRow, slot: GroupScheduleSlot, scheduledDate: Date) => {
    if (!onTeacherCreateSlotSession) return;
    const key = `${group.id}:${slot.id}:${scheduledDate.toISOString()}`;
    setCreatingSlotKey(key);
    try {
      await onTeacherCreateSlotSession(group, slot, scheduledDate.toISOString());
    } finally {
      setCreatingSlotKey(null);
    }
  };

  const statusButtons: Array<{ id: CalendarStatusFilter; label: string }> = isAdmin
    ? [
        { id: 'all', label: 'الكل' },
        { id: 'live', label: 'مباشرة الآن' },
        { id: 'scheduled', label: 'مجدولة' },
        { id: 'upcoming', label: 'القادمة والمباشرة' },
        { id: 'past', label: 'المنتهية' },
        { id: 'slots', label: 'المواعيد الدورية' }
      ]
    : [
        { id: 'all', label: 'الكل' },
        { id: 'upcoming', label: 'القادمة والمباشرة' },
        { id: 'past', label: 'الحصص السابقة' }
      ];

  return (
    <div className="space-y-5">
      {/* Header & Week Controls */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2
              className="flex items-center gap-2 text-lg font-bold text-[#F4F7FF]"
              style={{ fontFamily: "'Cairo', sans-serif" }}
            >
              <CalendarDays className="h-5 w-5 text-[#2E7CF6]" />
              <span>
                {isAdmin ? 'التقويم الأسبوعي الشامل للمنصة' : 'التقويم الأسبوعي للحصص'}
              </span>
            </h2>
            <p className="mt-0.5 text-xs text-[#A8B6D8]">
              {isAdmin
                ? 'استعرض جميع الحصص والمواعيد الدورية لكل المدرسين والمجموعات في المنصة مع تمييز لوني لكل معلم ومجموعة وفلاتر متقدمة.'
                : mode === 'teacher'
                  ? 'استعرض حصصك السابقة والقادمة والمواعيد الأسبوعية الدورية للمجموعات مع إمكانية بدء أو إعادة تفعيل أي حصة مباشرة.'
                  : 'تابع جدول حصصك السابقة والقادمة والمواعيد الأسبوعية لمجموعاتك، وادخل الحصص المباشرة أو راجع لقطات السبورات السابقة.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setWeekOffset((w) => w - 1);
                setSelectedDayKey(null);
              }}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4 text-[#2E7CF6]" />
              <span>الأسبوع السابق</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setWeekOffset(0);
                setSelectedDayKey(null);
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                weekOffset === 0
                  ? 'border-[#2E7CF6]/50 bg-[#2E7CF6]/15 text-[#2E7CF6]'
                  : 'border-white/10 bg-[#050A18] text-[#F4F7FF] hover:border-[#2E7CF6]/40'
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>هذا الأسبوع</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setWeekOffset((w) => w + 1);
                setSelectedDayKey(null);
              }}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>الأسبوع القادم</span>
              <ChevronLeft className="h-4 w-4 text-[#2E7CF6]" />
            </button>
          </div>
        </div>

        {/* Summary Strip & Status Tabs */}
        <div className="flex flex-col gap-3 border-t border-white/[0.06] pt-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#A8B6D8] nb-tabular">
            <span className="font-bold text-[#F4F7FF]">{weekRangeLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="text-[#34D399]">{weekSummary.liveCount} مباشرة الآن</span>
            <span aria-hidden="true">·</span>
            <span className="text-[#2E7CF6]">{weekSummary.upcomingCount} مجدولة</span>
            <span aria-hidden="true">·</span>
            <span className="text-[#C9D6F5]">{weekSummary.endedCount} سابقة</span>
            {weekSummary.recurringSlotCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#FBBF24]">{weekSummary.recurringSlotCount} موعد دوري</span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/10 bg-[#050A18] p-1 text-xs">
            {statusButtons.map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setStatusFilter(btn.id)}
                className={`h-7 rounded-lg px-3 font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === btn.id ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {/* Rich Search & Filter Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {isAdmin && (
            <div className="relative min-w-[210px] flex-1">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#A8B6D8]" />
              <input
                type="text"
                aria-label="بحث في التقويم"
                placeholder="ابحث باسم الحصة، الكود، المعلم، أو المجموعة…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-9 w-full rounded-xl border border-white/10 bg-[#050A18] pr-9 pl-3 text-xs text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>
          )}

          {isAdmin && (
            <select
              aria-label="تصفية حسب المعلم"
              value={teacherFilter}
              onChange={(e) => {
                const nextTeacher = e.target.value;
                setTeacherFilter(nextTeacher);
                if (
                  nextTeacher !== 'all' &&
                  groupFilter !== 'all' &&
                  groupFilter !== '__free__' &&
                  groupMap.get(groupFilter)?.teacher_id !== nextTeacher
                ) {
                  setGroupFilter('all');
                }
              }}
              className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
            >
              <option value="all">جميع المعلمين ({platformTeachers.length})</option>
              {platformTeachers.map((t) => (
                <option key={t.id} value={t.id}>
                  أ. {t.name}
                </option>
              ))}
            </select>
          )}

          <select
            aria-label="تصفية حسب المجموعة"
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
          >
            <option value="all">جميع المجموعات</option>
            <option value="__free__">حصص عامة / حرة</option>
            {selectableGroups.map((g) => {
              const tName = isAdmin && teacherFilter === 'all' ? teachersById?.get(g.teacher_id)?.full_name : '';
              return (
                <option key={g.id} value={g.id}>
                  {g.name}
                  {tName ? ` (${tName})` : ''}
                </option>
              );
            })}
          </select>

          {isAdmin && (
            <select
              aria-label="تصفية حسب نوع الحصة والدفع"
              value={accessFilter}
              onChange={(e) => setAccessFilter(e.target.value as CalendarAccessFilter)}
              className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
            >
              <option value="all">كل الأنواع</option>
              <option value="group_only">حصص المجموعات فقط</option>
              <option value="free_only">الحصص الحرة فقط</option>
              <option value="coupon_only">تتطلب كوبون / اشتراك</option>
            </select>
          )}

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#C9D6F5] hover:border-[#FB7185]/40 hover:text-[#FB7185] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              <span>مسح الفلاتر</span>
            </button>
          )}
        </div>

        {/* Admin Teacher Color Legend & Quick Filter Strip */}
        {isAdmin && platformTeachers.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[#A8B6D8] whitespace-nowrap shrink-0">
              <Filter className="h-3 w-3 text-[#2E7CF6]" />
              <span>دليل ألوان المعلمين:</span>
            </span>
            <button
              type="button"
              onClick={() => setTeacherFilter('all')}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                teacherFilter === 'all'
                  ? 'border-[#2E7CF6]/50 bg-[#2E7CF6]/15 text-[#2E7CF6]'
                  : 'border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              <span>الكل</span>
            </button>
            {platformTeachers.map((t) => {
              const token = teacherColorMap.get(t.id) || TEACHER_COLOR_PALETTE[0];
              const isSelected = teacherFilter === t.id;
              const count = weekSummary.teacherCounts.get(t.id) || 0;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    const next = isSelected ? 'all' : t.id;
                    setTeacherFilter(next);
                    if (
                      next !== 'all' &&
                      groupFilter !== 'all' &&
                      groupFilter !== '__free__' &&
                      groupMap.get(groupFilter)?.teacher_id !== next
                    ) {
                      setGroupFilter('all');
                    }
                  }}
                  style={
                    isSelected
                      ? { borderColor: token.bar, backgroundColor: token.bg, color: '#F4F7FF' }
                      : undefined
                  }
                  className={`inline-flex h-7 items-center gap-2 rounded-lg border px-2.5 text-[12px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isSelected ? '' : 'border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-white/25'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-[3px] shrink-0"
                    style={{ backgroundColor: token.bar }}
                  />
                  <span>أ. {t.name}</span>
                  <span className="nb-tabular text-[12px] text-[#A8B6D8]">({count})</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 7-Day Interactive Strip */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {weekDays.map((day) => {
            const dayItems = itemsByDayKey.get(day.dateKey) || [];
            const count = dayItems.length;
            const isSelected = selectedDayKey === day.dateKey;
            const dayTeacherTokens = isAdmin
              ? Array.from(
                  new Set(
                    dayItems
                      .map((it) => (it.kind === 'slot' ? it.group.teacher_id : it.session.teacher_id))
                      .filter(Boolean)
                  )
                ).slice(0, 6)
              : [];

            return (
              <button
                key={day.dateKey}
                type="button"
                onClick={() => setSelectedDayKey((prev) => (prev === day.dateKey ? null : day.dateKey))}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-right transition-colors cursor-pointer ${
                  isSelected
                    ? 'border-[#2E7CF6] bg-[#2E7CF6]/15'
                    : day.isToday
                      ? 'border-[#34D399]/45 bg-[#34D399]/8 hover:border-[#34D399]/70'
                      : 'border-white/[0.07] bg-[#050A18] hover:border-white/20'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1 text-xs">
                  <span className={`font-bold ${day.isToday ? 'text-[#34D399]' : 'text-[#F4F7FF]'}`}>
                    {day.dayName}
                  </span>
                  {day.isToday && <span className="text-[12px] font-bold text-[#34D399]">اليوم</span>}
                </div>
                <div className="nb-tabular text-[12px] text-[#A8B6D8]">
                  {day.date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' })}
                </div>
                <div
                  className={`nb-tabular mt-1 text-[12px] font-semibold ${
                    count > 0 ? 'text-[#2E7CF6]' : 'text-[#7286B3]'
                  }`}
                >
                  {count > 0 ? `${count} موعد` : 'فارغ'}
                </div>
                {isAdmin && dayTeacherTokens.length > 0 && (
                  <div className="mt-1 flex w-full items-center gap-1">
                    {dayTeacherTokens.map((tId) => {
                      const tok = teacherColorMap.get(tId) || TEACHER_COLOR_PALETTE[0];
                      return (
                        <span
                          key={tId}
                          aria-hidden="true"
                          className="h-1 flex-1 rounded-sm"
                          style={{ backgroundColor: tok.bar }}
                        />
                      );
                    })}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {selectedDayKey && (
          <div className="flex items-center justify-between rounded-xl border border-[#2E7CF6]/30 bg-[#2E7CF6]/8 px-3.5 py-2 text-xs">
            <span className="text-[#C9D6F5]">
              عرض يوم واحد فقط:{' '}
              <strong className="text-[#F4F7FF]">
                {weekDays.find((d) => d.dateKey === selectedDayKey)?.dayName}
              </strong>
            </span>
            <button
              type="button"
              onClick={() => setSelectedDayKey(null)}
              className="font-bold text-[#2E7CF6] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              عرض الأسبوع كاملاً
            </button>
          </div>
        )}
      </section>

      {/* Daily Agenda Cards */}
      <div className="space-y-3">
        {visibleDays.map((day) => {
          const items = itemsByDayKey.get(day.dateKey) || [];
          return (
            <section
              key={day.dateKey}
              className={`rounded-2xl border bg-[#0A1226] p-4 sm:p-5 space-y-3 ${
                day.isToday ? 'border-[#34D399]/35' : 'border-white/[0.08]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                <div className="flex items-center gap-2.5">
                  <h3
                    className={`text-base font-bold ${day.isToday ? 'text-[#34D399]' : 'text-[#F4F7FF]'}`}
                    style={{ fontFamily: "'Cairo', sans-serif" }}
                  >
                    {day.dayName}
                  </h3>
                  <span className="nb-tabular text-xs text-[#A8B6D8]">
                    {day.date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' })}
                  </span>
                  {day.isToday && <span className="text-xs font-bold text-[#34D399]">· اليوم</span>}
                </div>
                <span className="nb-tabular text-xs text-[#A8B6D8]">
                  {items.length === 0 ? 'لا توجد حصص' : `${items.length} موعد`}
                </span>
              </div>

              {items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#050A18]/50 px-4 py-4 text-center text-xs text-[#7286B3]">
                  لا توجد حصص مسجلة أو مواعيد مجدولة في هذا اليوم ضمن الفلاتر المختارة.
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {items.map((item) => {
                    if (item.kind === 'slot') {
                      const slotKey = `${item.group.id}:${item.slot.id}:${item.scheduledDate.toISOString()}`;
                      const teacher = teachersById?.get(item.group.teacher_id);
                      const tColor = teacherColorMap.get(item.group.teacher_id) || TEACHER_COLOR_PALETTE[0];
                      const gColor = groupColorMap.get(item.group.id) || '#94b8ff';
                      const isCreatingSlot = creatingSlotKey === slotKey;
                      return (
                        <article
                          key={slotKey}
                          style={isAdmin ? { borderColor: tColor.border } : undefined}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-dashed border-[#FBBF24]/35 bg-[#050A18] p-4"
                        >
                          {isAdmin && (
                            <div
                              className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-bold"
                              style={{ backgroundColor: tColor.bg, color: tColor.hex }}
                            >
                              <span className="inline-flex items-center gap-1.5 truncate">
                                <span
                                  aria-hidden="true"
                                  className="h-2 w-2 rounded-[2px] shrink-0"
                                  style={{ backgroundColor: tColor.bar }}
                                />
                                <span>أ. {teacher?.full_name || 'معلم'}</span>
                              </span>
                              <span className="truncate" style={{ color: gColor }}>
                                {item.group.name}
                              </span>
                            </div>
                          )}

                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="inline-flex items-center gap-1 font-bold text-[#FBBF24]">
                                <Repeat className="h-3.5 w-3.5" />
                                <span>موعد أسبوعي في جدول المجموعة</span>
                              </span>
                              <span className="nb-tabular font-mono text-[#C9D6F5]">
                                {formatSlotTimeLabel(item.slot.time)} · {item.slot.duration_minutes} د
                              </span>
                            </div>

                            <h4 className="text-sm font-bold text-[#F4F7FF]">{item.group.name}</h4>

                            <div className="text-xs text-[#A8B6D8] flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                              {item.group.subject && <span>المادة: {item.group.subject}</span>}
                              {mode === 'student' && teacher && <span>· المعلم: {teacher.full_name}</span>}
                              {item.group.requires_coupon && (
                                <span className="inline-flex items-center gap-1 font-semibold text-[#FBBF24]">
                                  <Ticket className="h-3 w-3" />
                                  <span>بكوبون</span>
                                </span>
                              )}
                            </div>
                          </div>

                          {(mode === 'teacher' || mode === 'admin') && onTeacherCreateSlotSession && (
                            <div className="flex items-center justify-end border-t border-white/[0.06] pt-3">
                              <button
                                type="button"
                                disabled={isCreatingSlot}
                                onClick={() => void handleCreateFromSlot(item.group, item.slot, item.scheduledDate)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                <span>{isCreatingSlot ? 'جارٍ الإنشاء…' : 'تثبيت كحصة مجدولة'}</span>
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    }

                    const sess = item.session;
                    const grp = sess.group_id ? groupMap.get(sess.group_id) : null;
                    const teacher = teachersById?.get(sess.teacher_id);
                    const tColor = teacherColorMap.get(sess.teacher_id) || TEACHER_COLOR_PALETTE[0];
                    const gColor = grp ? groupColorMap.get(grp.id) || '#94b8ff' : '#A8B6D8';
                    const part = participantBySession.get(sess.id);
                    const latestSnap = latestSnapshotBySession.get(sess.id);
                    const isBusy = busySessionId === sess.id;
                    const isLive = sess.status === 'live';
                    const isEnded = sess.status === 'ended';
                    const blocked = part?.status === 'rejected' || part?.status === 'kicked';

                    return (
                      <article
                        key={sess.id}
                        style={isAdmin ? { borderColor: tColor.border } : undefined}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#050A18] p-4"
                      >
                        {isAdmin && (
                          <div
                            className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-bold"
                            style={{ backgroundColor: tColor.bg, color: tColor.hex }}
                          >
                            <span className="inline-flex items-center gap-1.5 truncate">
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 rounded-[2px] shrink-0"
                                style={{ backgroundColor: tColor.bar }}
                              />
                              <span>أ. {teacher?.full_name || 'معلم'}</span>
                            </span>
                            <span className="truncate" style={{ color: gColor }}>
                              {grp ? grp.name : 'حصة عامة / حرة'}
                            </span>
                          </div>
                        )}

                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span
                              className={`font-bold ${
                                isLive ? 'text-[#34D399]' : isEnded ? 'text-[#A8B6D8]' : 'text-[#2E7CF6]'
                              }`}
                            >
                              {sessionStatusText(sess.status)}
                            </span>
                            <div className="flex items-center gap-2 nb-tabular text-[#A8B6D8]">
                              <span className="inline-flex items-center gap-1 text-[#C9D6F5]">
                                <Clock className="h-3 w-3 text-[#2E7CF6]" />
                                {formatArabicTime(item.refDate)}
                              </span>
                              {sess.duration_minutes ? <span>· {sess.duration_minutes} د</span> : null}
                              <span dir="ltr" className="font-mono text-[#FBBF24]">
                                {sess.room_code}
                              </span>
                            </div>
                          </div>

                          <h4 className="text-sm font-bold text-[#F4F7FF]">{sess.title}</h4>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#A8B6D8]">
                            {!isAdmin && <span>{grp ? grp.name : 'حصة عامة / حرة'}</span>}
                            {isAdmin && grp?.subject && <span>المادة: {grp.subject}</span>}
                            {(sess.requires_coupon || grp?.requires_coupon) && (
                              <span className="inline-flex items-center gap-1 font-semibold text-[#FBBF24]">
                                <Ticket className="h-3 w-3" />
                                <span>بكوبون</span>
                              </span>
                            )}
                            {mode === 'student' && teacher && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>أ. {teacher.full_name}</span>
                              </>
                            )}
                            {mode === 'student' && isEnded && (
                              <>
                                <span aria-hidden="true">·</span>
                                {part?.status === 'admitted' ? (
                                  <span className="nb-tabular font-semibold text-[#34D399]">
                                    حضرت ({computeDurationMinutes(part)} د)
                                  </span>
                                ) : part?.status === 'waiting' ? (
                                  <span className="text-[#FBBF24]">في الانتظار</span>
                                ) : (
                                  <span className="text-[#7286B3]">لم تحضر</span>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
                          {mode === 'teacher' || mode === 'admin' ? (
                            <>
                              {!isEnded ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void onTeacherOpenOrStartSession?.(sess)}
                                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-3 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <Play className="h-3 w-3" />
                                    <span>{isLive ? 'دخول الحصة' : 'بدء ودخول'}</span>
                                  </button>
                                  {isAdmin && isLive && onAdminEndSession && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void onAdminEndSession(sess)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/10 px-2.5 text-xs font-semibold text-[#FB7185] hover:bg-[#FB7185]/20 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <Square className="h-3 w-3" />
                                      <span>إنهاء</span>
                                    </button>
                                  )}
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void onTeacherReactivateSession?.(sess, false)}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#34D399]/40 bg-[#34D399]/15 px-2.5 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/25 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    <span>إعادة تفعيل</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void onTeacherReactivateSession?.(sess, true)}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#34D399] px-2.5 text-xs font-bold text-[#06231A] hover:brightness-105 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <Play className="h-3 w-3" />
                                    <span>تفعيل ودخول</span>
                                  </button>
                                </>
                              )}

                              <button
                                type="button"
                                onClick={() =>
                                  void copyToClipboard(
                                    buildJoinLink(sess.room_code),
                                    `تم نسخ رابط الحصة (${sess.room_code})`
                                  )
                                }
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6]/40 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Link2 className="h-3 w-3 text-[#34D399]" />
                                <span>الرابط</span>
                              </button>

                              {latestSnap && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      `/room/${encodeURIComponent(sess.room_code)}?snapshot=${encodeURIComponent(latestSnap.id)}`
                                    )
                                  }
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-xs font-semibold text-[#F4F7FF] hover:border-[#FBBF24]/40 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  <Layers className="h-3 w-3 text-[#FBBF24]" />
                                  <span>اللقطة</span>
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              {!isEnded ? (
                                <button
                                  type="button"
                                  disabled={blocked}
                                  onClick={() => void onJoinSession?.(sess.room_code)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#34D399] px-3.5 text-xs font-bold text-[#06231A] hover:brightness-110 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  <LogIn className="h-3.5 w-3.5" />
                                  <span>{blocked ? 'دخول مقيد' : 'دخول الحصة'}</span>
                                </button>
                              ) : latestSnap ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      navigate(
                                        `/room/${encodeURIComponent(sess.room_code)}?snapshot=${encodeURIComponent(latestSnap.id)}&readonly=1`
                                      )
                                    }
                                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3 text-xs font-semibold text-[#2E7CF6] hover:bg-[#2E7CF6] hover:text-[#050A18] whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    <span>عرض السبورة</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void downloadSnapshotNboard(
                                        latestSnap.file_path,
                                        `${sess.title || sess.room_code}-snapshot`,
                                        latestSnap.summary_json
                                      )
                                    }
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-xs font-semibold text-[#F4F7FF] hover:border-white/25 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <Download className="h-3.5 w-3.5 text-[#34D399]" />
                                    <span>‎.nboard</span>
                                  </button>
                                </>
                              ) : (
                                <span className="text-[12px] text-[#7286B3]">حصة منتهية</span>
                              )}
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
