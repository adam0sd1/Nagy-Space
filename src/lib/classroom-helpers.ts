import { toast } from '../core/dom';
import { BOARD_ASSETS_BUCKET, supabase } from '../lib/supabase.js';
import type {
  GroupRow,
  GroupScheduleSlot,
  PollResponseRow,
  PollRow,
  RegistrationGroupOption,
  SessionParticipantRow,
  SessionRow
} from '../types/classroom';

export const WEEKDAYS_AR: Array<{ value: string; jsDay: number }> = [
  { value: 'السبت', jsDay: 6 },
  { value: 'الأحد', jsDay: 0 },
  { value: 'الاثنين', jsDay: 1 },
  { value: 'الثلاثاء', jsDay: 2 },
  { value: 'الأربعاء', jsDay: 3 },
  { value: 'الخميس', jsDay: 4 },
  { value: 'الجمعة', jsDay: 5 }
];

export function normalizeGroupScheduleSlots(
  group?: Partial<Pick<GroupRow | RegistrationGroupOption, 'schedule_slots' | 'schedule_days' | 'schedule_time' | 'session_duration_minutes'>> | null
): GroupScheduleSlot[] {
  if (!group) return [];
  const rawSlots = Array.isArray(group.schedule_slots) ? group.schedule_slots : [];
  const parsed: GroupScheduleSlot[] = rawSlots
    .filter((s) => s && typeof s === 'object' && typeof s.day === 'string' && s.day.trim())
    .map((s, idx) => ({
      id: typeof s.id === 'string' && s.id.trim() ? s.id : `slot-${idx}-${s.day}`,
      day: s.day.trim(),
      time: typeof s.time === 'string' && s.time.trim() ? s.time.trim() : (group.schedule_time || '18:00'),
      duration_minutes: Math.max(10, Math.min(480, Number(s.duration_minutes) || group.session_duration_minutes || 60))
    }));

  if (parsed.length > 0) return parsed;

  const days = Array.isArray(group.schedule_days) ? group.schedule_days.filter(Boolean) : [];
  if (!days.length) return [];
  return days.map((day, idx) => ({
    id: `legacy-${idx}-${day}`,
    day,
    time: group.schedule_time || '18:00',
    duration_minutes: group.session_duration_minutes || 60
  }));
}

export function formatGroupScheduleSlots(
  group?: Partial<Pick<GroupRow | RegistrationGroupOption, 'schedule_slots' | 'schedule_days' | 'schedule_time' | 'session_duration_minutes' | 'schedule_recurring_weekly'>> | null
): string {
  const slots = normalizeGroupScheduleSlots(group);
  if (!slots.length) return '';
  const summary = slots
    .map((s) => `${s.day} ${s.time} (${s.duration_minutes}د)`)
    .join(' · ');
  const rec = group?.schedule_recurring_weekly !== false ? 'تكرار أسبوعي' : 'جدول محدد';
  return `${summary} · ${rec}`;
}

export function generateUpcomingDatesForSlots(
  slots: GroupScheduleSlot[],
  weeksCount = 1
): Array<{ slot: GroupScheduleSlot; date: Date; iso: string }> {
  const results: Array<{ slot: GroupScheduleSlot; date: Date; iso: string }> = [];
  const now = new Date();
  const safeWeeks = Math.max(1, Math.min(12, weeksCount));

  for (const slot of slots) {
    const dayMeta = WEEKDAYS_AR.find((w) => w.value === slot.day);
    if (!dayMeta) continue;
    const [hhStr, mmStr] = (slot.time || '18:00').split(':');
    const hh = Math.max(0, Math.min(23, Number(hhStr) || 18));
    const mm = Math.max(0, Math.min(59, Number(mmStr) || 0));

    const base = new Date(now);
    base.setHours(hh, mm, 0, 0);
    const diffDays = (dayMeta.jsDay - base.getDay() + 7) % 7;
    base.setDate(base.getDate() + diffDays);
    if (base.getTime() <= now.getTime()) {
      base.setDate(base.getDate() + 7);
    }

    for (let w = 0; w < safeWeeks; w++) {
      const occ = new Date(base);
      occ.setDate(base.getDate() + w * 7);
      results.push({
        slot,
        date: occ,
        iso: occ.toISOString()
      });
    }
  }

  results.sort((a, b) => a.date.getTime() - b.date.getTime());
  return results;
}

export function getEffectiveGroupPaymentModes(
  group?: Partial<
    Pick<
      GroupRow | RegistrationGroupOption,
      'price' | 'per_session_price' | 'bundle_sessions_count' | 'bundle_duration_months' | 'allow_bundle_payment' | 'allow_per_session_payment' | 'requires_coupon'
    >
  > | null
): {
  bundleCount: number;
  bundleDurationMonths: number;
  isFree: boolean;
  bundlePrice: number;
  perSessionPrice: number;
  allowBundle: boolean;
  allowPerSession: boolean;
  showPaymentChoice: boolean;
} {
  const bundleCount = Math.max(1, Number(group?.bundle_sessions_count) || 4);
  const bundleDurationMonths = Math.max(0, Math.min(36, Number(group?.bundle_duration_months) || 0));
  const bundlePrice = Math.max(0, Number(group?.price) || 0);
  const perSessionPrice = Math.max(0, Number(group?.per_session_price) || 0);
  const allowBundle = group?.allow_bundle_payment !== false;
  const allowPerSession = group?.allow_per_session_payment !== false;
  const showPaymentChoice =
    Boolean(group?.requires_coupon) || bundlePrice > 0 || perSessionPrice > 0;
  return {
    bundleCount,
    bundleDurationMonths,
    isFree: bundlePrice === 0 && perSessionPrice === 0 && !group?.requires_coupon,
    bundlePrice,
    perSessionPrice,
    allowBundle,
    allowPerSession,
    showPaymentChoice
  };
}

export function formatGroupPricingSummary(
  group?: Partial<
    Pick<
      GroupRow | RegistrationGroupOption,
      'price' | 'per_session_price' | 'bundle_sessions_count' | 'bundle_duration_months' | 'allow_bundle_payment' | 'allow_per_session_payment' | 'requires_coupon'
    >
  > | null
): string {
  if (!group) return '';
  const { bundleCount, bundleDurationMonths, isFree, bundlePrice, perSessionPrice, allowBundle, allowPerSession, showPaymentChoice } =
    getEffectiveGroupPaymentModes(group);
  if (isFree) return 'مجموعة مجانية';
  if (!showPaymentChoice) return '';

  const parts: string[] = [];
  if (allowBundle && bundlePrice > 0) {
    const duration = bundleDurationMonths > 0
      ? ` لمدة ${bundleDurationMonths === 1 ? 'شهر' : bundleDurationMonths === 2 ? 'شهرين' : `${bundleDurationMonths} شهور`}`
      : '';
    parts.push(`باقة ${bundleCount} حصص${duration}: ${bundlePrice} ج.م`);
  }
  if (allowPerSession && perSessionPrice > 0) {
    parts.push(`حصة بحصة: ${perSessionPrice} ج.م/حصة`);
  }
  if (group.requires_coupon) parts.push('بكوبون اشتراك');
  return parts.join(' · ');
}

export function parseCouponRequiredError(message: string | null | undefined): {
  required: boolean;
  targetType?: 'group' | 'session';
  targetId?: string;
  targetTitle?: string;
} {
  const msg = String(message || '');
  const idx = msg.indexOf('COUPON_REQUIRED:');
  if (idx === -1) return { required: false };
  const tail = msg.slice(idx + 'COUPON_REQUIRED:'.length);
  const parts = tail.split(':');
  const rawType = (parts[0] || '').trim();
  const targetType = rawType === 'group' || rawType === 'session' ? rawType : undefined;
  const targetId = (parts[1] || '').trim() || undefined;
  const targetTitle = parts.slice(2).join(':').trim() || undefined;
  return { required: true, targetType, targetId, targetTitle };
}

export function translateCouponError(message: string | null | undefined): string {
  const msg = String(message || '');
  if (msg.includes('Coupon code not found')) return 'كود الكوبون غير موجود أو غير صحيح.';
  if (msg.includes('currently disabled')) return 'هذا الكوبون معطّل حالياً من قِبل الإدارة أو المعلم.';
  if (msg.includes('has expired')) return 'انتهت صلاحية هذا الكوبون.';
  if (msg.includes('maximum usage limit')) return 'تم استنفاد الحد الأقصى لاستخدام هذا الكوبون.';
  if (msg.includes('specific student account')) return 'هذا الكوبون مخصص لطالب آخر بعينه ولا يمكن استخدامه من حسابك.';
  if (msg.includes('only valid for its assigned group')) return 'هذا الكوبون مخصص لمجموعة أخرى بعينها.';
  if (msg.includes('only valid for its assigned session')) return 'هذا الكوبون مخصص لحصة أخرى بعينها.';
  if (msg.includes('only valid for the issuing teacher')) return 'هذا الكوبون صالح فقط لمجموعات أو حصص المعلم المُصدِر له.';
  if (msg.includes('specify the group or session')) return 'هذا كوبون عام — اختر المجموعة أو الحصة التي تريد تفعيلها به.';
  if (msg.includes('maximum student capacity')) return 'وصلت هذه المجموعة للحد الأقصى من الطلاب.';
  if (msg.includes('valid coupon code')) return 'أدخل كود كوبون صحيح (3 أحرف على الأقل).';
  if (msg.includes('Only student accounts')) return 'تفعيل الكوبونات متاح لحسابات الطلاب فقط.';
  if (msg.includes('suspended')) return 'حسابك معلق حالياً.';
  return msg || 'تعذر تفعيل الكوبون. تأكد من صحة الكود وحاول مرة أخرى.';
}

export function isMissingCouponsTableError(
  err: { code?: string; message?: string; details?: string; hint?: string } | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  if (code === '42P01' || code === 'PGRST205') return true;
  const msg = String(err.message || '').toLowerCase();
  if (msg.includes('could not find the table')) return true;
  if (msg.includes('relation') && msg.includes('does not exist')) return true;
  return false;
}

export function formatCouponsLoadError(
  err: { code?: string; message?: string } | null | undefined
): string | null {
  if (!err) return null;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').trim();
  if (code === '42P17' || msg.toLowerCase().includes('infinite recursion')) {
    return 'يوجد تعارض في سياسات الأمان (RLS Recursion) بجدول الكوبونات. يرجى إعادة تشغيل ملف الترحيل المحدّث supabase/migration_admin_schedule_coupons.sql في Supabase SQL Editor ثم تحديث الصفحة.';
  }
  if (code === '42501') {
    return 'صلاحيات القراءة غير مكتملة لجدول الكوبونات. يرجى إعادة تشغيل ملف الترحيل supabase/migration_admin_schedule_coupons.sql في Supabase SQL Editor.';
  }
  return msg ? `تعذر تحميل بيانات الكوبونات: ${msg}` : 'تعذر تحميل بيانات الكوبونات من قاعدة البيانات.';
}

export async function copyToClipboard(text: string, okMsg = 'تم النسخ إلى الحافظة'): Promise<void> {
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {}
  }
  if (ok) toast(okMsg, 'ok');
  else toast('تعذر النسخ تلقائياً', 'err');
}

export function buildJoinLink(code: string): string {
  const clean = encodeURIComponent((code || '').trim().toUpperCase());
  return `${window.location.origin}${window.location.pathname}#/join/${clean}`;
}

export function computeDurationMinutes(
  p: Pick<SessionParticipantRow, 'total_seconds' | 'joined_at' | 'left_at'> &
    Partial<Pick<SessionParticipantRow, 'status' | 'admitted_at'>>
): number {
  // Waiting/rejected never entered: no attendance duration, whatever joined_at says
  // (joined_at is the waiting-room request time, not actual entry).
  if (p.status === 'waiting' || p.status === 'rejected') return 0;
  if (p.total_seconds && p.total_seconds > 0) {
    return Math.max(1, Math.round(p.total_seconds / 60));
  }
  const entryAt = p.admitted_at || p.joined_at;
  if (entryAt && p.left_at) {
    const diffMs = new Date(p.left_at).getTime() - new Date(entryAt).getTime();
    if (diffMs > 0) return Math.max(1, Math.round(diffMs / 60_000));
  }
  return 0;
}

export function formatPollOptionLabel(opt: any, index: number): string {
  if (typeof opt === 'string') return opt;
  if (opt && typeof opt === 'object') {
    return String(opt.label || opt.text || opt.title || opt.value || `خيار ${index + 1}`);
  }
  return String(opt ?? `خيار ${index + 1}`);
}

export function evaluatePollScore(poll: PollRow, response: PollResponseRow): { hasCorrectKey: boolean; isCorrect: boolean; answerLabel: string } {
  const opts = Array.isArray(poll.options) ? poll.options : [];
  const selected = Array.isArray(response.selected_options) ? response.selected_options : [];

  const answerLabels = selected.map((sel) => {
    if (typeof sel === 'number' && opts[sel] !== undefined) {
      return formatPollOptionLabel(opts[sel], sel);
    }
    const foundIdx = opts.findIndex((o, i) => {
      const val = typeof o === 'object' && o ? o.id ?? o.value ?? formatPollOptionLabel(o, i) : o;
      return String(val) === String(sel);
    });
    if (foundIdx >= 0) return formatPollOptionLabel(opts[foundIdx], foundIdx);
    return String(sel);
  });

  const correctIndices = opts
    .map((o, idx) => (o && typeof o === 'object' && (o.isCorrect === true || o.correct === true) ? idx : -1))
    .filter((idx) => idx >= 0);

  if (correctIndices.length === 0) {
    return {
      hasCorrectKey: false,
      isCorrect: true,
      answerLabel: answerLabels.join('، ') || 'تمت الإجابة'
    };
  }

  const chosenIndices = selected
    .map((sel) => {
      if (typeof sel === 'number') return sel;
      return opts.findIndex((o, i) => {
        const val = typeof o === 'object' && o ? o.id ?? o.value ?? formatPollOptionLabel(o, i) : o;
        return String(val) === String(sel);
      });
    })
    .filter((idx) => idx >= 0);

  const isCorrect =
    chosenIndices.length === correctIndices.length &&
    chosenIndices.every((idx) => correctIndices.includes(idx));

  return {
    hasCorrectKey: true,
    isCorrect,
    answerLabel: answerLabels.join('، ') || 'تمت الإجابة'
  };
}

export function computeStudentQuizAverage(
  attendedSessionIds: Set<string>,
  polls: PollRow[],
  responses: PollResponseRow[]
): { label: string; answeredCount: number; totalPolls: number; pct: number | null } {
  const relevantPolls = polls.filter((p) => attendedSessionIds.has(p.session_id));
  const pollMap = new Map(relevantPolls.map((p) => [p.id, p]));
  const studentResponses = responses.filter((r) => pollMap.has(r.poll_id));

  if (!relevantPolls.length) {
    return { label: 'لا توجد اختبارات', answeredCount: 0, totalPolls: 0, pct: null };
  }

  let gradedCount = 0;
  let correctCount = 0;
  for (const r of studentResponses) {
    const p = pollMap.get(r.poll_id);
    if (!p) continue;
    const ev = evaluatePollScore(p, r);
    if (ev.hasCorrectKey) {
      gradedCount++;
      if (ev.isCorrect) correctCount++;
    }
  }

  if (gradedCount > 0) {
    const pct = Math.round((correctCount / relevantPolls.length) * 100);
    return {
      label: `${pct}% (${correctCount}/${relevantPolls.length})`,
      answeredCount: studentResponses.length,
      totalPolls: relevantPolls.length,
      pct
    };
  }

  const participationPct = Math.round((studentResponses.length / relevantPolls.length) * 100);
  return {
    label: `${participationPct}% (${studentResponses.length}/${relevantPolls.length} مشاركة)`,
    answeredCount: studentResponses.length,
    totalPolls: relevantPolls.length,
    pct: participationPct
  };
}

export async function fetchSnapshotFileText(filePath: string, summaryJson?: Record<string, any>): Promise<string | null> {
  if (summaryJson && typeof summaryJson.nboard === 'object' && summaryJson.nboard) {
    return JSON.stringify(summaryJson.nboard);
  }
  if (summaryJson && typeof summaryJson.nboardText === 'string' && summaryJson.nboardText) {
    return summaryJson.nboardText;
  }
  if (!supabase || !filePath) return null;

  if (filePath.startsWith('http://') || filePath.startsWith('https://')) {
    const res = await fetch(filePath);
    if (!res.ok) throw new Error('تعذر تنزيل ملف اللقطة');
    return await res.text();
  }

  const { data, error } = await supabase.storage.from(BOARD_ASSETS_BUCKET).download(filePath);
  if (error || !data) {
    throw new Error(error?.message || 'تعذر تنزيل ملف اللقطة من التخزين السحابي');
  }
  return await data.text();
}

export async function downloadSnapshotNboard(filePath: string, title: string, summaryJson?: Record<string, any>): Promise<void> {
  try {
    const text = await fetchSnapshotFileText(filePath, summaryJson);
    if (!text) {
      toast('ملف اللقطة غير متوفر حالياً', 'err');
      return;
    }
    const safeTitle = (title || 'session-snapshot').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'session-snapshot';
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeTitle}.nboard`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('تم تنزيل اللقطة بصيغة ‎.nboard', 'ok');
  } catch (err: any) {
    toast(err?.message || 'تعذر تنزيل اللقطة', 'err');
  }
}

export function sessionStatusText(status: SessionRow['status']): string {
  if (status === 'live') return 'مباشرة الآن';
  if (status === 'scheduled') return 'مجدولة';
  return 'منتهية';
}

/* ---- Schedule conflicts ---- */
const DAY_ALIASES: Record<string, string> = {
  'السبت': 'السبت', 'الأحد': 'الأحد', 'الاحد': 'الأحد',
  'الاثنين': 'الاثنين', 'الإثنين': 'الاثنين', 'الاتنين': 'الاثنين',
  'الثلاثاء': 'الثلاثاء', 'التلات': 'الثلاثاء', 'الثلاثا': 'الثلاثاء',
  'الأربعاء': 'الأربعاء', 'الاربعاء': 'الأربعاء', 'الأربع': 'الأربعاء',
  'الخميس': 'الخميس', 'الجمعة': 'الجمعة', 'الجمعه': 'الجمعة'
};
export function canonicalDay(day: string): string {
  const d = String(day || '').trim();
  return DAY_ALIASES[d] || d;
}
function slotRange(slot: GroupScheduleSlot): { day: string; start: number; end: number } {
  const [h, m] = String(slot.time || '18:00').split(':').map((x) => Number(x) || 0);
  const start = Math.max(0, Math.min(23, h)) * 60 + Math.max(0, Math.min(59, m));
  return { day: canonicalDay(slot.day), start, end: start + Math.max(10, Math.min(480, Number(slot.duration_minutes) || 60)) };
}
export interface ScheduleConflict {
  groupId: string; groupName: string;
  newSlot: GroupScheduleSlot; existingSlot: GroupScheduleSlot;
}
export function findScheduleConflicts(
  newSlots: GroupScheduleSlot[],
  existingGroups: Array<{ id: string; name: string } & Partial<Pick<GroupRow, 'schedule_slots' | 'schedule_days' | 'schedule_time' | 'session_duration_minutes'>>>,
  excludeGroupId?: string
): ScheduleConflict[] {
  const conflicts: ScheduleConflict[] = [];
  for (const grp of existingGroups) {
    if (excludeGroupId && grp.id === excludeGroupId) continue;
    for (const existingSlot of normalizeGroupScheduleSlots(grp)) {
      const e = slotRange(existingSlot);
      for (const newSlot of newSlots) {
        const n = slotRange(newSlot);
        if (n.day === e.day && n.start < e.end && e.start < n.end) {
          conflicts.push({ groupId: grp.id, groupName: grp.name, newSlot, existingSlot });
        }
      }
    }
  }
  return conflicts;
}
export function describeScheduleConflicts(conflicts: ScheduleConflict[]): string {
  return conflicts
    .map((c) => `• ${canonicalDay(c.newSlot.day)} ${c.newSlot.time} بيصطدم مع مجموعة «${c.groupName}» (${canonicalDay(c.existingSlot.day)} ${c.existingSlot.time}، ${c.existingSlot.duration_minutes} دقيقة)`)
    .join('\n');
}
/** Arabic continue/cancel warning; true = continue despite conflict. */
export function confirmScheduleConflicts(conflicts: ScheduleConflict[], context: string): boolean {
  if (!conflicts.length) return true;
  return window.confirm(
    `⚠️ تنبيه تعارض مواعيد\n${context}\n${describeScheduleConflicts(conflicts)}\n\nالمعاد ده عندك فيه حصة تانية، ومش هتقدر تحضر الاتنين مع بعض.\nتكمل برضه؟ اضغط «موافق» للمتابعة أو «إلغاء» للتراجع.`
  );
}

/* ---- Rolling week (today + 7 days) ---- */
export function getRollingWeekStart(weekOffset = 0, now = new Date()): Date {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  start.setDate(start.getDate() + weekOffset * 7);
  return start;
}
function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/**
 * Count exactly what WeeklyCalendarTab shows by default for "this week":
 * concrete sessions in [today, today+7d) plus recurring group slots in that
 * window not already covered by a concrete session of the same group/day.
 */
export function countRollingWeekItems(sessions: SessionRow[], groups: GroupRow[], now = new Date()): number {
  const start = getRollingWeekStart(0, now);
  const end = new Date(start); end.setDate(end.getDate() + 7);
  const covered = new Set<string>();
  let count = 0;
  for (const s of sessions) {
    const ref = new Date(s.scheduled_at || s.started_at || s.created_at);
    if (Number.isNaN(ref.getTime())) continue;
    if (s.group_id) covered.add(`${s.group_id}:${localDateKey(ref)}`);
    if (ref >= start && ref < end) count++;
  }
  for (const grp of groups) {
    const slots = normalizeGroupScheduleSlots(grp);
    for (let i = 0; i < 7; i++) {
      const day = new Date(start); day.setDate(start.getDate() + i);
      if (covered.has(`${grp.id}:${localDateKey(day)}`)) continue;
      const dayName = WEEKDAYS_AR.find((w) => w.jsDay === day.getDay())?.value;
      count += slots.filter((s) => canonicalDay(s.day) === dayName).length;
    }
  }
  return count;
}

/* ---- Attendance state ---- */
export type AttendanceState = 'admitted' | 'waiting' | 'not_entered' | 'rejected' | 'kicked';
export function participantAttendanceState(
  status: SessionParticipantRow['status'],
  sessionStatus?: SessionRow['status'] | null
): AttendanceState {
  if (status === 'waiting') return sessionStatus === 'ended' ? 'not_entered' : 'waiting';
  return status;
}
export function attendanceStateLabel(state: AttendanceState): string {
  if (state === 'admitted') return 'حاضر';
  if (state === 'waiting') return 'في الانتظار';
  if (state === 'not_entered') return 'لم يدخل';
  if (state === 'rejected') return 'مرفوض';
  return 'مُبعد';
}
