import React, { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  BarChart3,
  Clock,
  Download,
  FileText,
  Printer,
  Search,
  TrendingUp,
  Users
} from 'lucide-react';
import {
  copyReportMarkdown,
  exportReportCsv,
  formatArDateTime,
  participantStatusLabel,
  printReportPdf
} from '../features/reports-export';
import {
  attendanceStateLabel,
  participantAttendanceState
} from '../lib/classroom-helpers';
import type {
  AttendanceReportRow,
  GroupRow,
  ProfileRow,
  ReportSummary,
  SessionRow
} from '../types/classroom';

interface StudentReportsAnalyticsProps {
  rows: AttendanceReportRow[];
  groups: GroupRow[];
  sessions: SessionRow[];
  students: ProfileRow[];
  teachers?: ProfileRow[];
  isAdmin?: boolean;
  onOpenStudentDetail?: (studentId: string) => void;
}

interface SessionTrendPoint {
  sessionId: string;
  title: string;
  dateLabel: string;
  attendees: number;
  avgDuration: number;
  interactions: number;
  pollAnswers: number;
}

interface StudentAggregate {
  studentId: string;
  name: string;
  email: string;
  attendedCount: number;
  totalDuration: number;
  avgDuration: number;
  handRaises: number;
  messagesCount: number;
  micCount: number;
  drawCount: number;
  pollAnswers: number;
  totalPolls: number;
  pollCorrect: number;
  pollGraded: number;
  totalInteractions: number;
  scorePct: number;
}

const INTERACTION_COLORS = [
  { key: 'hand', label: 'رفع اليد', color: '#2E7CF6' },
  { key: 'chat', label: 'رسائل الدردشة', color: '#34D399' },
  { key: 'mic', label: 'الميكروفون', color: '#FBBF24' },
  { key: 'draw', label: 'الرسم التفاعلي', color: '#a78bfa' },
  { key: 'poll', label: 'الاختبارات السريعة', color: '#38bdf8' }
] as const;

export const StudentReportsAnalytics: React.FC<StudentReportsAnalyticsProps> = ({
  rows,
  groups,
  sessions,
  students,
  teachers = [],
  isAdmin = false,
  onOpenStudentDetail
}) => {
  const [teacherFilter, setTeacherFilter] = useState('all');
  const [groupFilter, setGroupFilter] = useState('all');
  const [sessionFilter, setSessionFilter] = useState('all');
  const [studentFilter, setStudentFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);
  const [hoveredSliceKey, setHoveredSliceKey] = useState<string | null>(null);

  const sessionMap = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const teacherMap = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);

  const scopedGroups = useMemo(() => {
    if (!isAdmin || teacherFilter === 'all') return groups;
    return groups.filter((g) => g.teacher_id === teacherFilter);
  }, [groups, isAdmin, teacherFilter]);

  const scopedSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (isAdmin && teacherFilter !== 'all' && s.teacher_id !== teacherFilter) return false;
      if (groupFilter !== 'all' && s.group_id !== groupFilter) return false;
      return true;
    });
  }, [sessions, isAdmin, teacherFilter, groupFilter]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      const sess = sessionMap.get(r.sessionId);
      if (isAdmin && teacherFilter !== 'all' && sess?.teacher_id !== teacherFilter) return false;
      if (groupFilter !== 'all' && (r.groupId ?? sess?.group_id) !== groupFilter) return false;
      if (sessionFilter !== 'all' && r.sessionId !== sessionFilter) return false;
      if (studentFilter !== 'all' && r.studentId !== studentFilter) return false;
      if (statusFilter !== 'all' && r.participantStatus !== statusFilter) return false;
      if (q) {
        const hit =
          r.studentName.toLowerCase().includes(q) ||
          r.studentEmail.toLowerCase().includes(q) ||
          r.sessionTitle.toLowerCase().includes(q) ||
          r.groupName.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [rows, sessionMap, isAdmin, teacherFilter, groupFilter, sessionFilter, studentFilter, statusFilter, searchQuery]);

  const summary = useMemo<ReportSummary>(() => {
    const uniqSessions = new Set(filteredRows.map((r) => r.sessionId));
    const admittedRows = filteredRows.filter((r) => r.participantStatus === 'admitted');
    // Only students who actually entered (admitted, or kicked after entry)
    // count toward duration/interactions/polls. Waiting = not entered.
    const enteredRows = filteredRows.filter(
      (r) => r.participantStatus === 'admitted' || r.participantStatus === 'kicked'
    );
    const waitingRows = filteredRows.filter(
      (r) => participantAttendanceState(r.participantStatus, r.sessionStatus) === 'waiting'
    );
    const notEnteredRows = filteredRows.filter(
      (r) => participantAttendanceState(r.participantStatus, r.sessionStatus) === 'not_entered'
    );
    const totalDuration = enteredRows.reduce((acc, r) => acc + r.durationMinutes, 0);
    const totalInteractions = enteredRows.reduce(
      (acc, r) => acc + r.handRaises + r.messagesCount + r.micCount + r.drawCount,
      0
    );
    const totalPollAnswers = enteredRows.reduce((acc, r) => acc + r.pollAnswersCount, 0);
    const totalGraded = enteredRows.reduce((acc, r) => acc + (r.pollGradedCount || 0), 0);
    const totalCorrect = enteredRows.reduce((acc, r) => acc + (r.pollCorrectCount || 0), 0);

    const attendanceRatePct = filteredRows.length
      ? Math.round((admittedRows.length / filteredRows.length) * 100)
      : 0;
    const quizAccuracyPct = totalGraded > 0 ? Math.round((totalCorrect / totalGraded) * 100) : null;

    return {
      totalSessions: uniqSessions.size,
      totalRecords: filteredRows.length,
      avgDurationMinutes: enteredRows.length ? Math.round(totalDuration / enteredRows.length) : 0,
      waitingCount: waitingRows.length,
      notEnteredCount: notEnteredRows.length,
      activeStudentsCount: new Set(admittedRows.map((r) => r.studentId)).size,
      totalInteractions,
      totalPollAnswers,
      attendanceRatePct,
      quizAccuracyPct
    };
  }, [filteredRows]);

  // Chart 1: Chronological session attendance & interactions
  const sessionTrend = useMemo<SessionTrendPoint[]>(() => {
    const map = new Map<string, AttendanceReportRow[]>();
    for (const r of filteredRows) {
      const list = map.get(r.sessionId) || [];
      list.push(r);
      map.set(r.sessionId, list);
    }

    const entries: Array<SessionTrendPoint & { sortTs: number }> = [];
    for (const [sid, list] of map.entries()) {
      const sess = sessionMap.get(sid);
      const ts = new Date(sess?.started_at || sess?.created_at || list[0]?.joinedAt || Date.now()).getTime();
      const attendees = list.filter((r) => r.participantStatus === 'admitted').length;
      const entered = list.filter((r) => r.participantStatus === 'admitted' || r.participantStatus === 'kicked');
      const totalDur = entered.reduce((acc, r) => acc + r.durationMinutes, 0);
      const interactions = entered.reduce(
        (acc, r) => acc + r.handRaises + r.messagesCount + r.micCount + r.drawCount + r.pollAnswersCount,
        0
      );
      const pollAnswers = list.reduce((acc, r) => acc + r.pollAnswersCount, 0);
      const title = list[0]?.sessionTitle || sess?.title || 'حصة';
      entries.push({
        sessionId: sid,
        title,
        dateLabel: new Date(ts).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }),
        attendees,
        avgDuration: entered.length ? Math.round(totalDur / entered.length) : 0,
        interactions,
        pollAnswers,
        sortTs: ts
      });
    }

    entries.sort((a, b) => a.sortTs - b.sortTs);
    return entries.slice(-10);
  }, [filteredRows, sessionMap]);

  // Chart 2: Interaction Breakdown Donut
  const interactionBreakdown = useMemo(() => {
    const totals = {
      hand: 0,
      chat: 0,
      mic: 0,
      draw: 0,
      poll: 0
    };
    for (const r of filteredRows) {
      if (r.participantStatus !== 'admitted' && r.participantStatus !== 'kicked') continue;
      totals.hand += r.handRaises;
      totals.chat += r.messagesCount;
      totals.mic += r.micCount;
      totals.draw += r.drawCount;
      totals.poll += r.pollAnswersCount;
    }
    const grandTotal = totals.hand + totals.chat + totals.mic + totals.draw + totals.poll;
    return {
      grandTotal,
      items: INTERACTION_COLORS.map((meta) => {
        const value = totals[meta.key];
        const pct = grandTotal > 0 ? Math.round((value / grandTotal) * 100) : 0;
        return { ...meta, value, pct };
      })
    };
  }, [filteredRows]);

  // Chart 3: Student Aggregates + Leaderboard + Individual Radar
  const studentAggregates = useMemo<StudentAggregate[]>(() => {
    const byStudent = new Map<string, AttendanceReportRow[]>();
    for (const r of filteredRows) {
      const list = byStudent.get(r.studentId) || [];
      list.push(r);
      byStudent.set(r.studentId, list);
    }

    const totalFilteredSessions = Math.max(1, summary.totalSessions);
    const list: StudentAggregate[] = [];
    for (const [sid, allRows] of byStudent.entries()) {
      const admitted = allRows.filter((r) => r.participantStatus === 'admitted');
      const sRows = allRows.filter((r) => r.participantStatus === 'admitted' || r.participantStatus === 'kicked');
      if (!sRows.length) continue; // waiting/rejected only: not an active student
      const totalDuration = sRows.reduce((acc, r) => acc + r.durationMinutes, 0);
      const handRaises = sRows.reduce((acc, r) => acc + r.handRaises, 0);
      const messagesCount = sRows.reduce((acc, r) => acc + r.messagesCount, 0);
      const micCount = sRows.reduce((acc, r) => acc + r.micCount, 0);
      const drawCount = sRows.reduce((acc, r) => acc + r.drawCount, 0);
      const pollAnswers = sRows.reduce((acc, r) => acc + r.pollAnswersCount, 0);
      const totalPolls = sRows.reduce((acc, r) => acc + r.totalPollsInSession, 0);
      const pollCorrect = sRows.reduce((acc, r) => acc + (r.pollCorrectCount || 0), 0);
      const pollGraded = sRows.reduce((acc, r) => acc + (r.pollGradedCount || 0), 0);
      const totalInteractions = handRaises + messagesCount + micCount + drawCount + pollAnswers;

      const attendanceScore = Math.min(100, Math.round((admitted.length / totalFilteredSessions) * 100));
      const quizScore =
        pollGraded > 0
          ? Math.round((pollCorrect / pollGraded) * 100)
          : totalPolls > 0
            ? Math.round((pollAnswers / totalPolls) * 100)
            : attendanceScore;
      const interactionScore = Math.min(100, totalInteractions * 10);
      const scorePct = Math.round(attendanceScore * 0.4 + quizScore * 0.35 + interactionScore * 0.25);

      list.push({
        studentId: sid,
        name: sRows[0].studentName,
        email: sRows[0].studentEmail,
        attendedCount: admitted.length,
        totalDuration,
        avgDuration: sRows.length ? Math.round(totalDuration / sRows.length) : 0,
        handRaises,
        messagesCount,
        micCount,
        drawCount,
        pollAnswers,
        totalPolls,
        pollCorrect,
        pollGraded,
        totalInteractions,
        scorePct
      });
    }

    list.sort((a, b) => b.scorePct - a.scorePct || b.totalInteractions - a.totalInteractions);
    return list;
  }, [filteredRows, summary.totalSessions]);

  const activeStudent = useMemo(() => {
    if (!studentAggregates.length) return null;
    return (
      studentAggregates.find((s) => s.studentId === selectedStudentId) || studentAggregates[0]
    );
  }, [studentAggregates, selectedStudentId]);

  const filterDescription = useMemo(() => {
    const parts: string[] = [];
    if (isAdmin && teacherFilter !== 'all') {
      parts.push(`المعلم: ${teacherMap.get(teacherFilter)?.full_name || 'محدد'}`);
    }
    if (groupFilter !== 'all') {
      parts.push(`المجموعة: ${groups.find((g) => g.id === groupFilter)?.name || 'محددة'}`);
    }
    if (sessionFilter !== 'all') {
      parts.push(`الحصة: ${sessionMap.get(sessionFilter)?.title || 'محددة'}`);
    }
    if (studentFilter !== 'all') {
      parts.push(`الطالب: ${students.find((s) => s.id === studentFilter)?.full_name || 'محدد'}`);
    }
    if (statusFilter !== 'all') parts.push(`الحالة: ${participantStatusLabel(statusFilter)}`);
    if (!parts.length) return 'جميع الحصص والطلاب';
    return parts.join(' · ');
  }, [isAdmin, teacherFilter, teacherMap, groupFilter, groups, sessionFilter, sessionMap, studentFilter, students, statusFilter]);

  const exportMeta = useMemo(
    () => ({
      title: 'تقرير أداء وحضور الطلاب التفاعلي - Nagy Space',
      filterLabel: filterDescription,
      generatedAt: formatArDateTime(new Date().toISOString())
    }),
    [filterDescription]
  );

  // SVG Geometry calculations for Chart 1
  const chartW = 680;
  const chartH = 240;
  const padL = 38;
  const padR = 24;
  const padT = 22;
  const padB = 46;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const maxBarVal = Math.max(
    1,
    ...sessionTrend.map((d) => Math.max(d.attendees, d.interactions))
  );

  // SVG Geometry for Donut (Chart 2)
  const donutRadius = 62;
  const donutCircumference = 2 * Math.PI * donutRadius;

  // Radar Chart 5 axes for selected student
  const radarMetrics = useMemo(() => {
    if (!activeStudent) return [];
    const maxDur = Math.max(30, ...studentAggregates.map((s) => s.avgDuration));
    const maxVoiceHand = Math.max(5, ...studentAggregates.map((s) => s.handRaises + s.micCount));
    const maxChatDraw = Math.max(5, ...studentAggregates.map((s) => s.messagesCount + s.drawCount));
    const totalSess = Math.max(1, summary.totalSessions);

    const avgAttendance =
      studentAggregates.reduce((a, s) => a + Math.min(1, s.attendedCount / totalSess), 0) /
      Math.max(1, studentAggregates.length);
    const avgDurNorm =
      studentAggregates.reduce((a, s) => a + s.avgDuration / maxDur, 0) /
      Math.max(1, studentAggregates.length);
    const avgVoiceNorm =
      studentAggregates.reduce((a, s) => a + (s.handRaises + s.micCount) / maxVoiceHand, 0) /
      Math.max(1, studentAggregates.length);
    const avgChatNorm =
      studentAggregates.reduce((a, s) => a + (s.messagesCount + s.drawCount) / maxChatDraw, 0) /
      Math.max(1, studentAggregates.length);
    const avgQuizNorm =
      studentAggregates.reduce(
        (a, s) =>
          a +
          (s.pollGraded > 0
            ? s.pollCorrect / s.pollGraded
            : s.totalPolls > 0
              ? s.pollAnswers / s.totalPolls
              : 0.5),
        0
      ) / Math.max(1, studentAggregates.length);

    return [
      {
        label: 'الانتظام',
        student: Math.min(1, activeStudent.attendedCount / totalSess),
        groupAvg: avgAttendance
      },
      {
        label: 'مدة البقاء',
        student: Math.min(1, activeStudent.avgDuration / maxDur),
        groupAvg: avgDurNorm
      },
      {
        label: 'الصوت واليد',
        student: Math.min(1, (activeStudent.handRaises + activeStudent.micCount) / maxVoiceHand),
        groupAvg: avgVoiceNorm
      },
      {
        label: 'الدردشة والرسم',
        student: Math.min(1, (activeStudent.messagesCount + activeStudent.drawCount) / maxChatDraw),
        groupAvg: avgChatNorm
      },
      {
        label: 'الاختبارات',
        student:
          activeStudent.pollGraded > 0
            ? activeStudent.pollCorrect / activeStudent.pollGraded
            : activeStudent.totalPolls > 0
              ? activeStudent.pollAnswers / activeStudent.totalPolls
              : 0,
        groupAvg: avgQuizNorm
      }
    ];
  }, [activeStudent, studentAggregates, summary.totalSessions]);

  const buildRadarPoints = (values: number[], cx: number, cy: number, r: number) =>
    values
      .map((val, idx) => {
        const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / values.length;
        const dist = Math.max(0.08, Math.min(1, val)) * r;
        const x = cx + Math.cos(angle) * dist;
        const y = cy + Math.sin(angle) * dist;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <div className="space-y-5">
      {/* Top Filter & Export Toolbar */}
      <div className="nb-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[17px] font-bold text-[#F4F7FF]">
              <BarChart3 className="h-5 w-5 text-[#2E7CF6]" />
              <span>تقارير وتحليلات أداء الطلاب</span>
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[#A8B6D8]">
              مؤشرات حضور وتفاعل دقيقة مع رسوم بيانية تفاعلية قابلة للتصدير.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportReportCsv(filteredRows, exportMeta)}
              className="nb-btn h-9 whitespace-nowrap shrink-0 px-3 text-[12.5px]"
            >
              <Download className="h-3.5 w-3.5 text-[#34D399]" />
              <span>CSV (Excel)</span>
            </button>
            <button
              type="button"
              onClick={() => printReportPdf(filteredRows, summary, exportMeta)}
              className="nb-btn h-9 whitespace-nowrap shrink-0 px-3 text-[12.5px]"
            >
              <Printer className="h-3.5 w-3.5 text-[#2E7CF6]" />
              <span>طباعة / PDF</span>
            </button>
            <button
              type="button"
              onClick={() => copyReportMarkdown(filteredRows, summary, exportMeta)}
              className="nb-btn h-9 whitespace-nowrap shrink-0 px-3 text-[12.5px]"
            >
              <FileText className="h-3.5 w-3.5 text-[#FBBF24]" />
              <span>Markdown</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A8B6D8]" />
            <input
              className="nb-input pr-9"
              placeholder="ابحث باسم الطالب أو الحصة أو المجموعة..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {isAdmin && (
            <select
              className="nb-input"
              value={teacherFilter}
              onChange={(e) => {
                setTeacherFilter(e.target.value);
                setGroupFilter('all');
                setSessionFilter('all');
              }}
            >
              <option value="all">كل المعلمين</option>
              {teachers
                .filter((t) => t.role === 'teacher')
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.full_name}
                  </option>
                ))}
            </select>
          )}

          <select
            className="nb-input"
            value={groupFilter}
            onChange={(e) => {
              setGroupFilter(e.target.value);
              setSessionFilter('all');
            }}
          >
            <option value="all">كل المجموعات</option>
            {scopedGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>

          <select
            className="nb-input"
            value={sessionFilter}
            onChange={(e) => setSessionFilter(e.target.value)}
          >
            <option value="all">كل الحصص</option>
            {scopedSessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>

          <select
            className="nb-input"
            value={studentFilter}
            onChange={(e) => setStudentFilter(e.target.value)}
          >
            <option value="all">كل الطلاب</option>
            {students.map((st) => (
              <option key={st.id} value={st.id}>
                {st.full_name}
              </option>
            ))}
          </select>

          {!isAdmin && (
            <select
              className="nb-input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">كل حالات الحضور</option>
              <option value="admitted">حاضر</option>
              <option value="waiting">في الانتظار</option>
              <option value="rejected">مرفوض</option>
              <option value="kicked">مُبعد</option>
            </select>
          )}
        </div>
      </div>

      {/* Executive KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="nb-card p-4">
          <div className="flex items-center justify-between text-[12px] text-[#A8B6D8]">
            <span>نسبة الحضور الفعلي</span>
            <Users className="h-4 w-4 text-[#34D399]" />
          </div>
          <div className="nb-tabular mt-1.5 text-[24px] font-extrabold text-[#34D399]">
            {summary.attendanceRatePct ?? 0}%
          </div>
          <div className="nb-tabular mt-0.5 text-[11.5px] text-[#A8B6D8]">
            {summary.totalRecords} سجل في {summary.totalSessions} حصة
          </div>
        </div>

        <div className="nb-card p-4">
          <div className="flex items-center justify-between text-[12px] text-[#A8B6D8]">
            <span>متوسط مدة البقاء</span>
            <Clock className="h-4 w-4 text-[#2E7CF6]" />
          </div>
          <div className="nb-tabular mt-1.5 text-[24px] font-extrabold text-[#F4F7FF]">
            {summary.avgDurationMinutes} <span className="text-[13px] font-semibold text-[#A8B6D8]">دقيقة</span>
          </div>
          <div className="mt-0.5 text-[11.5px] text-[#A8B6D8]">لكل سجل حضور</div>
        </div>

        <div className="nb-card p-4">
          <div className="flex items-center justify-between text-[12px] text-[#A8B6D8]">
            <span>إجمالي التفاعلات</span>
            <Activity className="h-4 w-4 text-[#FBBF24]" />
          </div>
          <div className="nb-tabular mt-1.5 text-[24px] font-extrabold text-[#FBBF24]">
            {summary.totalInteractions}
          </div>
          <div className="mt-0.5 text-[11.5px] text-[#A8B6D8]">يد + رسائل + صوت + رسم</div>
        </div>

        <div className="nb-card p-4">
          <div className="flex items-center justify-between text-[12px] text-[#A8B6D8]">
            <span>الاختبارات السريعة</span>
            <Award className="h-4 w-4 text-[#38bdf8]" />
          </div>
          <div className="nb-tabular mt-1.5 text-[24px] font-extrabold text-[#38bdf8]">
            {summary.quizAccuracyPct !== null && summary.quizAccuracyPct !== undefined
              ? `${summary.quizAccuracyPct}%`
              : summary.totalPollAnswers}
          </div>
          <div className="nb-tabular mt-0.5 text-[11.5px] text-[#A8B6D8]">
            {summary.quizAccuracyPct !== null && summary.quizAccuracyPct !== undefined
              ? `دقة الإجابات (${summary.totalPollAnswers} إجابة)`
              : 'إجمالي الإجابات المسجلة'}
          </div>
        </div>

        <div className="nb-card p-4 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-[12px] text-[#A8B6D8]">
            <span>الطلاب النشطون</span>
            <TrendingUp className="h-4 w-4 text-[#a78bfa]" />
          </div>
          <div className="nb-tabular mt-1.5 text-[24px] font-extrabold text-[#F4F7FF]">
            {summary.activeStudentsCount ?? studentAggregates.length}
          </div>
          <div className="mt-0.5 text-[11.5px] text-[#A8B6D8]">
            حضروا فعليًا · في الانتظار {summary.waitingCount ?? 0} · لم يدخلوا {summary.notEnteredCount ?? 0}
          </div>
        </div>
      </div>

      {/* Charts Row: Trend + Interaction Donut */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Chart 1: Session Attendance & Engagement Timeline */}
        <div className="nb-card p-5 lg:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-bold text-[#F4F7FF]">تطور الحضور والتفاعل عبر الحصص</h3>
              <p className="text-[11.5px] text-[#A8B6D8]">مقارنة عدد الحاضرين بإجمالي التفاعلات لآخر {sessionTrend.length} حصص</p>
            </div>
            <div className="flex items-center gap-4 text-[11.5px]">
              <span className="flex items-center gap-1.5 text-[#C9D6F5]">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#2E7CF6]" /> الحاضرون
              </span>
              <span className="flex items-center gap-1.5 text-[#C9D6F5]">
                <span className="h-2.5 w-2.5 rounded-full bg-[#FBBF24]" /> التفاعلات
              </span>
            </div>
          </div>

          {sessionTrend.length === 0 ? (
            <div className="flex h-[240px] items-center justify-center rounded-xl border border-dashed border-[#16244A] text-[13px] text-[#A8B6D8]">
              لا توجد بيانات حصص كافية لعرض الرسم البياني.
            </div>
          ) : (
            <div className="relative">
              <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-auto overflow-visible">
                {/* Grid lines */}
                {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
                  const y = padT + plotH * (1 - t);
                  const val = Math.round(maxBarVal * t);
                  return (
                    <g key={i}>
                      <line
                        x1={padL}
                        x2={chartW - padR}
                        y1={y}
                        y2={y}
                        stroke="#16244A"
                        strokeDasharray={i === 0 ? undefined : '3 3'}
                      />
                      <text
                        x={padL - 6}
                        y={y + 4}
                        textAnchor="end"
                        fill="#A8B6D8"
                        fontSize="10"
                        className="nb-tabular"
                      >
                        {val}
                      </text>
                    </g>
                  );
                })}

                {/* Bars for attendees */}
                {sessionTrend.map((d, idx) => {
                  const step = plotW / sessionTrend.length;
                  const barW = Math.min(34, step * 0.48);
                  const cx = padL + step * idx + step / 2;
                  const h = (d.attendees / maxBarVal) * plotH;
                  const y = padT + plotH - h;
                  const isHovered = hoveredBarIdx === idx;
                  return (
                    <g
                      key={d.sessionId}
                      onMouseEnter={() => setHoveredBarIdx(idx)}
                      onMouseLeave={() => setHoveredBarIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={cx - barW / 2}
                        y={y}
                        width={barW}
                        height={Math.max(2, h)}
                        rx={5}
                        fill={isHovered ? '#2E7CF6' : '#2E7CF6'}
                        opacity={isHovered ? 1 : 0.85}
                      />
                      <text
                        x={cx}
                        y={chartH - 18}
                        textAnchor="middle"
                        fill="#A8B6D8"
                        fontSize="10"
                      >
                        {d.dateLabel}
                      </text>
                    </g>
                  );
                })}

                {/* Line for interactions */}
                {sessionTrend.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#FBBF24"
                    strokeWidth="2.4"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={sessionTrend
                      .map((d, idx) => {
                        const step = plotW / sessionTrend.length;
                        const cx = padL + step * idx + step / 2;
                        const y = padT + plotH - (d.interactions / maxBarVal) * plotH;
                        return `${cx.toFixed(1)},${y.toFixed(1)}`;
                      })
                      .join(' ')}
                  />
                )}

                {sessionTrend.map((d, idx) => {
                  const step = plotW / sessionTrend.length;
                  const cx = padL + step * idx + step / 2;
                  const y = padT + plotH - (d.interactions / maxBarVal) * plotH;
                  const isHovered = hoveredBarIdx === idx;
                  return (
                    <circle
                      key={`dot-${d.sessionId}`}
                      cx={cx}
                      cy={y}
                      r={isHovered ? 5.5 : 3.8}
                      fill="#FBBF24"
                      stroke="#050A18"
                      strokeWidth="1.5"
                      onMouseEnter={() => setHoveredBarIdx(idx)}
                      onMouseLeave={() => setHoveredBarIdx(null)}
                      className="cursor-pointer"
                    />
                  );
                })}
              </svg>

              {hoveredBarIdx !== null && sessionTrend[hoveredBarIdx] && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#16244A] bg-[#050A18] px-3 py-2 text-[12px] nb-tabular">
                  <span className="font-bold text-[#F4F7FF]">{sessionTrend[hoveredBarIdx].title}</span>
                  <div className="flex flex-wrap items-center gap-3 text-[#C9D6F5]">
                    <span>الحضور: <strong className="text-[#2E7CF6]">{sessionTrend[hoveredBarIdx].attendees}</strong></span>
                    <span>متوسط البقاء: <strong>{sessionTrend[hoveredBarIdx].avgDuration}د</strong></span>
                    <span>التفاعلات: <strong className="text-[#FBBF24]">{sessionTrend[hoveredBarIdx].interactions}</strong></span>
                    <span>الاختبارات: <strong className="text-[#34D399]">{sessionTrend[hoveredBarIdx].pollAnswers}</strong></span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Chart 2: Interaction Types Donut */}
        <div className="nb-card p-5 lg:col-span-4">
          <h3 className="text-[15px] font-bold text-[#F4F7FF]">توزيع أنواع التفاعل</h3>
          <p className="mb-3 text-[11.5px] text-[#A8B6D8]">نسبة كل نشاط ضمن التصفية الحالية</p>

          <div className="flex flex-col items-center gap-4">
            <div className="relative flex items-center justify-center">
              <svg width="164" height="164" viewBox="0 0 164 164">
                <circle
                  cx="82"
                  cy="82"
                  r={donutRadius}
                  fill="none"
                  stroke="#1c2131"
                  strokeWidth="18"
                />
                {(() => {
                  let cumulative = 0;
                  return interactionBreakdown.items.map((item) => {
                    if (interactionBreakdown.grandTotal === 0 || item.value === 0) return null;
                    const fraction = item.value / interactionBreakdown.grandTotal;
                    const dash = fraction * donutCircumference;
                    const offset = -cumulative * donutCircumference;
                    cumulative += fraction;
                    const active = hoveredSliceKey === item.key;
                    return (
                      <circle
                        key={item.key}
                        cx="82"
                        cy="82"
                        r={donutRadius}
                        fill="none"
                        stroke={item.color}
                        strokeWidth={active ? 22 : 18}
                        strokeDasharray={`${dash} ${donutCircumference}`}
                        strokeDashoffset={offset}
                        transform="rotate(-90 82 82)"
                        className="cursor-pointer transition-all duration-150"
                        onMouseEnter={() => setHoveredSliceKey(item.key)}
                        onMouseLeave={() => setHoveredSliceKey(null)}
                      />
                    );
                  });
                })()}
              </svg>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                {hoveredSliceKey ? (
                  (() => {
                    const hit = interactionBreakdown.items.find((i) => i.key === hoveredSliceKey);
                    return (
                      <>
                        <span className="text-[12px] text-[#A8B6D8]">{hit?.label}</span>
                        <span className="nb-tabular text-[20px] font-extrabold text-[#F4F7FF]">{hit?.value}</span>
                        <span className="nb-tabular text-[12px] font-bold" style={{ color: hit?.color }}>
                          {hit?.pct}%
                        </span>
                      </>
                    );
                  })()
                ) : (
                  <>
                    <span className="text-[12px] text-[#A8B6D8]">الإجمالي</span>
                    <span className="nb-tabular text-[22px] font-extrabold text-[#F4F7FF]">
                      {interactionBreakdown.grandTotal + summary.totalPollAnswers - (interactionBreakdown.items.find((i) => i.key === 'poll')?.value || 0)}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="w-full space-y-1.5">
              {interactionBreakdown.items.map((item) => (
                <div
                  key={item.key}
                  onMouseEnter={() => setHoveredSliceKey(item.key)}
                  onMouseLeave={() => setHoveredSliceKey(null)}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-[12px] hover:bg-[#0A1226]"
                >
                  <span className="flex items-center gap-2 text-[#C9D6F5]">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                    <span>{item.label}</span>
                  </span>
                  <span className="nb-tabular font-bold text-[#F4F7FF]">
                    {item.value} <span className="text-[12px] font-normal text-[#A8B6D8]">({item.pct}%)</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Leaderboard + Individual Student Radar Deep-Dive */}
      {studentAggregates.length > 0 && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="nb-card p-5 lg:col-span-7">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-[#F4F7FF]">ترتيب ومؤشرات أداء الطلاب</h3>
                <p className="text-[11.5px] text-[#A8B6D8]">اضغط على أي طالب لعرض مخطط الرادار الفردي المقارن</p>
              </div>
            </div>
            <div className="space-y-2 max-h-[340px] overflow-y-auto pl-1">
              {studentAggregates.map((st, idx) => {
                const isSelected = activeStudent?.studentId === st.studentId;
                return (
                  <div
                    key={st.studentId}
                    onClick={() => setSelectedStudentId(st.studentId)}
                    className={`cursor-pointer rounded-xl border p-3 transition ${
                      isSelected
                        ? 'border-[#2E7CF6] bg-[#2E7CF6]/10'
                        : 'border-[#16244A] bg-[#050A18] hover:border-[#3b4462]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="nb-tabular flex h-7 w-7 items-center justify-center rounded-lg bg-[#1c2131] text-[12px] font-extrabold text-[#2E7CF6]">
                          #{idx + 1}
                        </span>
                        <div>
                          <div className="text-[13.5px] font-bold text-[#F4F7FF]">{st.name}</div>
                          <div className="nb-tabular text-[12px] text-[#A8B6D8]">
                            حضر {st.attendedCount} حصة · {st.totalDuration} د إجمالي · {st.totalInteractions} تفاعل
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="nb-tabular text-[13px] font-extrabold text-[#34D399]">
                          {st.scorePct}%
                        </span>
                        {onOpenStudentDetail && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenStudentDetail(st.studentId);
                            }}
                            className="nb-btn h-7 px-2 text-[12px]"
                          >
                            ملف الطالب
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#1c2131]">
                      <div
                        className="h-full rounded-full bg-gradient-to-l from-[#34D399] to-[#2E7CF6]"
                        style={{ width: `${Math.min(100, st.scorePct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Radar Chart */}
          <div className="nb-card p-5 lg:col-span-5">
            {activeStudent && (
              <>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-bold text-[#F4F7FF]">التحليل الخماسي: {activeStudent.name}</h3>
                    <p className="text-[11.5px] text-[#A8B6D8]">مقارنة مستوى الطالب بمتوسط المجموعة</p>
                  </div>
                  <span className="nb-tabular text-[18px] font-extrabold text-[#34D399]">
                    {activeStudent.scorePct}%
                  </span>
                </div>

                <div className="flex justify-center">
                  <svg width="260" height="230" viewBox="0 0 260 230">
                    {/* Concentric pentagons */}
                    {[0.25, 0.5, 0.75, 1].map((lvl, idx) => (
                      <polygon
                        key={idx}
                        points={buildRadarPoints([lvl, lvl, lvl, lvl, lvl], 130, 118, 76)}
                        fill="none"
                        stroke="#16244A"
                        strokeWidth="1"
                      />
                    ))}
                    {/* Axis spokes & labels */}
                    {radarMetrics.map((m, idx) => {
                      const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / radarMetrics.length;
                      const x2 = 130 + Math.cos(angle) * 76;
                      const y2 = 118 + Math.sin(angle) * 76;
                      const lx = 130 + Math.cos(angle) * 98;
                      const ly = 118 + Math.sin(angle) * 94;
                      return (
                        <g key={m.label}>
                          <line x1="130" y1="118" x2={x2} y2={y2} stroke="#16244A" strokeWidth="1" />
                          <text
                            x={lx}
                            y={ly + 4}
                            textAnchor="middle"
                            fill="#C9D6F5"
                            fontSize="10.5"
                            fontWeight="600"
                          >
                            {m.label}
                          </text>
                        </g>
                      );
                    })}
                    {/* Group Avg */}
                    <polygon
                      points={buildRadarPoints(
                        radarMetrics.map((m) => m.groupAvg),
                        130,
                        118,
                        76
                      )}
                      fill="#FBBF24"
                      fillOpacity="0.14"
                      stroke="#FBBF24"
                      strokeWidth="1.5"
                      strokeDasharray="4 3"
                    />
                    {/* Student Polygon */}
                    <polygon
                      points={buildRadarPoints(
                        radarMetrics.map((m) => m.student),
                        130,
                        118,
                        76
                      )}
                      fill="#2E7CF6"
                      fillOpacity="0.28"
                      stroke="#2E7CF6"
                      strokeWidth="2.2"
                    />
                  </svg>
                </div>

                <div className="mt-1 flex items-center justify-center gap-5 text-[11.5px]">
                  <span className="flex items-center gap-1.5 text-[#C9D6F5]">
                    <span className="h-2.5 w-2.5 rounded-sm bg-[#2E7CF6]" /> أداء الطالب
                  </span>
                  <span className="flex items-center gap-1.5 text-[#C9D6F5]">
                    <span className="h-2.5 w-2.5 rounded-sm bg-[#FBBF24]" /> متوسط المجموعة
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Detailed Attendance & Assessment Table */}
      <div className="nb-card p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[15px] font-bold text-[#F4F7FF]">السجل التفصيلي للحضور والتقييم</h3>
          <span className="nb-tabular text-[12px] text-[#A8B6D8]">{filteredRows.length} سجل</span>
        </div>

        {filteredRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#16244A] py-10 text-center text-[13.5px] text-[#A8B6D8]">
            لا توجد سجلات حضور مطابقة للتصفية الحالية.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-right text-[12.5px] nb-tabular">
              <thead>
                <tr className="border-b border-[#16244A] text-[11.5px] text-[#A8B6D8]">
                  <th className="py-2.5 px-3 font-semibold">الطالب</th>
                  <th className="py-2.5 px-3 font-semibold">الحصة / المجموعة</th>
                  <th className="py-2.5 px-3 font-semibold">الحالة</th>
                  <th className="py-2.5 px-3 font-semibold">الدخول / الخروج</th>
                  <th className="py-2.5 px-3 font-semibold">المدة</th>
                  <th className="py-2.5 px-3 font-semibold">التفاعل</th>
                  <th className="py-2.5 px-3 font-semibold">الاختبارات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#16244A]">
                {filteredRows.map((r) => (
                  <tr key={r.id} className="hover:bg-[#0A1226]/70">
                    <td className="py-3 px-3">
                      <div className="font-bold text-[#F4F7FF]">{r.studentName}</div>
                      <div className="text-[12px] text-[#A8B6D8]">{r.studentEmail}</div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[#F4F7FF]">{r.sessionTitle}</div>
                      <div className="text-[12px] text-[#A8B6D8]">{r.groupName}</div>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`font-semibold ${
                          r.participantStatus === 'admitted'
                            ? 'text-[#34D399]'
                            : r.participantStatus === 'waiting'
                              ? 'text-[#FBBF24]'
                              : 'text-[#FB7185]'
                        }`}
                      >
                        {attendanceStateLabel(participantAttendanceState(r.participantStatus, r.sessionStatus))}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-[11.5px] text-[#A8B6D8]">
                      {r.participantStatus === 'admitted' || r.participantStatus === 'kicked' ? (
                        <>
                          <div>دخل: {formatArDateTime(r.admittedAt || r.joinedAt)}</div>
                          <div>{r.leftAt ? `خرج: ${formatArDateTime(r.leftAt)}` : r.sessionStatus === 'live' ? 'لسه في الحصة' : 'حتى نهاية الحصة'}</div>
                        </>
                      ) : (
                        <>
                          <div>طلب الدخول: {formatArDateTime(r.joinedAt)}</div>
                          <div>{r.sessionStatus === 'ended' ? 'الحصة خلصت وهو في الانتظار — لم يدخل' : 'لسه في الانتظار، ما دخلش'}</div>
                        </>
                      )}
                    </td>
                    <td className="py-3 px-3 font-bold text-[#F4F7FF]">{r.durationMinutes} د</td>
                    <td className="py-3 px-3 text-[11.5px] text-[#C9D6F5]">
                      يد: {r.handRaises} · رسائل: {r.messagesCount} · صوت: {r.micCount} · رسم: {r.drawCount}
                    </td>
                    <td className="py-3 px-3 text-[11.5px] text-[#2E7CF6]">{r.pollSummaryText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
