import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, X } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { levelTitle, normalizeTitles } from '../lib/gamification.js';
import { levelFor } from './RoomPoints';

type Row = Record<string, any>;
const fmt = (v: any) => (v ? new Date(v).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const mins = (s: any) => `${Math.round(Number(s || 0) / 60)} دقيقة`;
const EVENT_AR: Record<string, string> = {
  drawing: 'رسم على السبورة', poll_correct: 'إجابة تصويت صحيحة', poll_participation: 'مشاركة في تصويت',
  reaction: 'تفاعل', raise_hand: 'رفع يد', chat: 'رسالة شات', voice: 'مشاركة صوتية',
  attendance: 'حضور حصة', stay_end: 'البقاء لنهاية الحصة', manual: 'نقاط يدوية من المستر'
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-2">
    <h3 className="text-sm font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo',sans-serif" }}>{title}</h3>
    {children}
  </section>
);
const Empty = () => <p className="text-xs text-[#7286B3]">لسه مفيش بيانات هنا.</p>;
const Card: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="rounded-xl border border-white/[0.08] bg-[#050A18] px-3.5 py-3 text-xs leading-relaxed text-[#C9D6F5]">{children}</div>
);

export const StudentFullReportBody: React.FC<{ studentId?: string }> = ({ studentId }) => {
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    if (!supabase) { setError('الاتصال غير متاح دلوقتي.'); return; }
    void supabase.rpc('get_student_full_report', { p_student_id: studentId ?? null }).then(({ data: d, error: e }) => {
      if (!live) return;
      if (e || !d) setError(e?.message?.includes('get_student_full_report')
        ? 'التقرير لسه بيجهز من الإدارة، جرّب كمان شوية.'
        : (e?.message || 'تعذر تحميل التقرير.'));
      else setData(d as Row);
    });
    return () => { live = false; };
  }, [studentId]);

  const stats = useMemo(() => {
    if (!data) return null;
    const att: Row[] = data.attendance || [];
    const admitted = att.filter((a) => a.admitted_at);
    const polls: Row[] = (data.poll_answers || []).filter((p: Row) => p.has_correct_option);
    const hw: Row[] = data.homework || [];
    const submitted = hw.filter((h) => h.submitted_at);
    return {
      attended: admitted.length, totalSessions: att.length,
      rate: att.length ? Math.round((admitted.length / att.length) * 100) : 0,
      minutes: Math.round(admitted.reduce((s, a) => s + Number(a.total_seconds || 0), 0) / 60),
      pollCorrect: polls.filter((p) => p.is_correct).length, pollTotal: polls.length,
      hwSubmitted: submitted.length, hwTotal: hw.length,
      hwAvg: submitted.length && submitted.some((h) => Number(h.max_score) > 0)
        ? Math.round(submitted.reduce((s, h) => s + (Number(h.max_score) ? Number(h.total_score) / Number(h.max_score) * 100 : 0), 0) / submitted.filter((h) => Number(h.max_score) > 0).length)
        : null
    };
  }, [data]);

  if (error) return <p className="text-sm text-[#FB7185]">{error}</p>;
  if (!data || !stats) return <p className="text-sm text-[#A8B6D8]">بنجهز التقرير المفصل…</p>;
  const st = data.student || {};
  const lvl = levelFor(Number(st.total_points || 0));
  const titles = normalizeTitles(st.level_titles);
  const kpis: [string, string][] = [
    ['المستوى', `${lvl.level} · ${levelTitle(lvl.level, titles)}`],
    ['إجمالي النقاط', `${st.total_points ?? 0} نقطة`],
    ['التقدم للمستوى الجاي', `${lvl.progress}% (${lvl.nextAt} نقطة)`],
    ['الحضور', `${stats.attended}/${stats.totalSessions} حصة · ${stats.rate}%`],
    ['وقت الحضور', `${stats.minutes} دقيقة`],
    ['إجابات التصويت الصحيحة', stats.pollTotal ? `${stats.pollCorrect}/${stats.pollTotal}` : '—'],
    ['الواجبات المسلمة', `${stats.hwSubmitted}/${stats.hwTotal}`],
    ['متوسط درجات الواجب', stats.hwAvg === null ? '—' : `${stats.hwAvg}%`],
    ['رسائل الشات', `${data.activity_counts?.chat_messages ?? 0}`],
    ['رفع اليد / الرسم / الصوت', `${data.activity_counts?.hand_raises ?? 0} / ${data.activity_counts?.draw_actions ?? 0} / ${data.activity_counts?.mic_active ?? 0}`]
  ];

  return (
    <div dir="rtl" className="space-y-5">
      <div>
        <div className="text-base font-extrabold text-[#F4F7FF]">{st.full_name || 'طالب'}</div>
        <div dir="ltr" className="text-right text-xs text-[#A8B6D8]">{st.email}</div>
        <div className="mt-1 text-xs text-[#7286B3]">عضو منذ {fmt(st.created_at)}{st.whatsapp_phone ? ` · واتساب +${st.whatsapp_phone}` : ''}</div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-[#a3e635]" style={{ width: `${lvl.progress}%` }} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {kpis.map(([l, v]) => (
          <div key={l} className="rounded-xl border border-white/[0.08] bg-[#0A1226] px-3 py-2.5">
            <div className="text-[11px] text-[#A8B6D8]">{l}</div>
            <div className="mt-1 text-sm font-bold text-[#F4F7FF] nb-tabular">{v}</div>
          </div>
        ))}
      </div>

      <Section title="المجموعات">
        {(data.groups || []).length ? (data.groups as Row[]).map((g) => (
          <Card key={g.id}><strong className="text-[#F4F7FF]">{g.name}</strong>{g.subject ? ` · ${g.subject}` : ''} · المستر {g.teacher_name || '—'} · انضم {fmt(g.joined_at)}</Card>
        )) : <Empty />}
      </Section>

      <Section title="الحصص والحضور">
        {(data.attendance || []).length ? (data.attendance as Row[]).map((a) => (
          <Card key={a.session_id}>
            <strong className="text-[#F4F7FF]">{a.title}</strong>{a.group_name ? ` · ${a.group_name}` : ''} · {a.teacher_name || ''}
            <br />موعد الحصة: {fmt(a.scheduled_at || a.started_at)} · الحالة: {a.admitted_at ? 'حضر' : a.participant_status === 'waiting' ? 'طلب دخول ولسه ما دخلش' : 'ما حضرش'}
            {a.admitted_at && <> · دخل {fmt(a.admitted_at)}{a.left_at ? ` · خرج ${fmt(a.left_at)}` : ''} · قعد {mins(a.total_seconds)} · نقاط الحصة {a.session_points}</>}
          </Card>
        )) : <Empty />}
      </Section>

      <Section title="إجاباته على الأسئلة (تصويت الحصة)">
        {(data.poll_answers || []).length ? (data.poll_answers as Row[]).map((p) => {
          const opts = Array.isArray(p.options) ? p.options : [];
          const sel = (Array.isArray(p.selected_options) ? p.selected_options : [])
            .map((i: any) => opts[Number(i)]?.text ?? opts[Number(i)] ?? i).join('، ');
          return (
            <Card key={p.poll_id}>
              <strong className="text-[#F4F7FF]">{p.question}</strong> · {p.session_title}
              <br />إجابته: {sel || '—'}{p.has_correct_option ? (p.is_correct ? ' ✅ صح' : ' ❌ غلط') : ''} · {fmt(p.answered_at)}
            </Card>
          );
        }) : <Empty />}
      </Section>

      <Section title="الواجبات ومواعيد التسليم">
        {(data.homework || []).length ? (data.homework as Row[]).map((h) => (
          <Card key={h.assignment_id}>
            <strong className="text-[#F4F7FF]">{h.title}</strong>{h.group_name ? ` · ${h.group_name}` : ''}
            <br />آخر موعد: {fmt(h.due_at)} · {h.submitted_at
              ? <>سلّم {fmt(h.submitted_at)}{h.is_late ? ' (متأخر)' : ' (في الموعد)'} · محاولة {h.attempt_number} · الدرجة {h.total_score}/{h.max_score}{h.teacher_feedback ? ` · ملاحظة المستر: ${h.teacher_feedback}` : ''}</>
              : <span className="text-[#FBBF24]">لسه ما سلّمش</span>}
          </Card>
        )) : <Empty />}
      </Section>

      <Section title="اختبارات الدخول المصغرة">
        {(data.quiz_attempts || []).length ? (data.quiz_attempts as Row[]).map((q, i) => (
          <Card key={i}><strong className="text-[#F4F7FF]">{q.title}</strong> · {q.session_title}<br />{q.score}/{q.max_score} ({q.percent}%) · {q.passed ? 'ناجح' : 'غير ناجح'} · {fmt(q.submitted_at)}</Card>
        )) : <Empty />}
      </Section>

      <Section title="النقاط اللي جمعها">
        {(data.point_events || []).length ? (data.point_events as Row[]).map((e, i) => (
          <Card key={i}>+{e.points} · {EVENT_AR[e.event_type] || e.event_type} · {e.session_title} · {fmt(e.created_at)}</Card>
        )) : <Empty />}
      </Section>

      {(data.join_requests || []).length > 0 && (
        <Section title="طلبات الانضمام">
          {(data.join_requests as Row[]).map((r, i) => (
            <Card key={i}>{r.group_name || 'مجموعة'} · المستر {r.teacher_name || '—'} · {r.status === 'approved' ? 'مقبول' : r.status === 'rejected' ? 'مرفوض' : 'قيد المراجعة'} · طلب {fmt(r.created_at)}{r.reviewed_at ? ` · اتراجع ${fmt(r.reviewed_at)}` : ''}</Card>
          ))}
        </Section>
      )}
    </div>
  );
};

/** Olive report button + modal, used per student in teacher/admin management. */
export const StudentReportButton: React.FC<{ studentId: string; studentName?: string }> = ({ studentId, studentName }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#a3e635]/40 bg-[#a3e635]/15 px-2.5 text-xs font-bold text-[#a3e635] hover:bg-[#a3e635]/25 whitespace-nowrap cursor-pointer">
        <BarChart3 className="h-3.5 w-3.5" /><span>تقرير مفصل</span>
      </button>
      {open && (
        <div dir="rtl" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm" onClick={() => setOpen(false)}>
          <div className="my-auto w-full max-w-2xl rounded-2xl border border-white/15 bg-[#0A1226] p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between border-b border-white/[0.07] pb-3">
              <h2 className="text-lg font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo',sans-serif" }}>
                تقرير مفصل{studentName ? ` — ${studentName}` : ''}
              </h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="إغلاق"
                className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <StudentFullReportBody studentId={studentId} />
          </div>
        </div>
      )}
    </>
  );
};
