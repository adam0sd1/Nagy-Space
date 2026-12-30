import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Clock,
  Copy,
  GraduationCap,
  Loader2,
  LogOut,
  MessageCircle,
  Phone,
  RefreshCw,
  ShieldAlert,
  Users
} from 'lucide-react';
import { toast } from '../core/dom';
import {
  copyToClipboard,
  formatGroupPricingSummary,
  formatGroupScheduleSlots,
  getEffectiveGroupPaymentModes
} from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import {
  buildTeacherWhatsAppMessage,
  buildWhatsAppUrl,
  isValidWhatsAppPhone,
  normalizeWhatsApp
} from '../lib/whatsapp';
import { navigate } from '../router';
import { useAuth } from '../state/auth';
import type { PaymentPlanType, PendingRequestDetails, RegistrationTeacherOption } from '../types/classroom';

export const AccountStatusPage: React.FC = () => {
  const {
    isConfigured,
    loading,
    user,
    profile,
    refreshProfile,
    completeOAuthOnboarding,
    signOut
  } = useAuth();

  const [detailsLoading, setDetailsLoading] = useState(true);
  const [joinRequest, setJoinRequest] = useState<PendingRequestDetails | null>(null);
  const [directory, setDirectory] = useState<RegistrationTeacherOption[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // First-time OAuth / incomplete student onboarding state
  const [onboardRole, setOnboardRole] = useState<'student' | 'teacher'>('student');
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [paymentPlan, setPaymentPlan] = useState<PaymentPlanType>('bundle');
  const [whatsappInput, setWhatsappInput] = useState('');
  const [studentNote, setStudentNote] = useState('');
  const [submittingOnboard, setSubmittingOnboard] = useState(false);
  const [onboardError, setOnboardError] = useState('');

  const loadJoinRequestDetails = useCallback(async () => {
    if (!supabase || !user) {
      setDetailsLoading(false);
      return;
    }
    setDetailsLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_my_join_request_details');
      if (!error && data && typeof data === 'object') {
        setJoinRequest(data as PendingRequestDetails);
      } else {
        setJoinRequest(null);
      }
    } catch {
      setJoinRequest(null);
    } finally {
      setDetailsLoading(false);
    }
  }, [user]);

  const loadDirectory = useCallback(async () => {
    if (!supabase) return;
    setDirectoryLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_registration_directory');
      if (!error && Array.isArray(data)) {
        const list = (data as RegistrationTeacherOption[]).map((t) => ({
          ...t,
          groups: Array.isArray(t.groups) ? t.groups : []
        }));
        setDirectory(list);
      }
    } finally {
      setDirectoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (loading || !isConfigured) return;
    if (!user) {
      navigate('/auth', true);
      return;
    }
    if (profile?.account_status === 'approved') {
      if (profile.role === 'admin') navigate('/admin', true);
      else if (profile.role === 'teacher') navigate('/teacher', true);
      else navigate('/student', true);
    }
  }, [isConfigured, loading, profile, user]);

  useEffect(() => {
    if (!loading && user && profile && profile.account_status !== 'approved') {
      void loadJoinRequestDetails();
    }
  }, [loading, loadJoinRequestDetails, profile, user]);

  useEffect(() => {
    if (
      !detailsLoading &&
      profile?.role === 'student' &&
      profile.account_status === 'pending' &&
      !joinRequest
    ) {
      void loadDirectory();
    }
  }, [detailsLoading, joinRequest, loadDirectory, profile]);

  useEffect(() => {
    if (profile?.whatsapp_phone && !whatsappInput) {
      setWhatsappInput(profile.whatsapp_phone);
    }
  }, [profile?.whatsapp_phone, whatsappInput]);

  const selectedTeacher = useMemo(
    () => directory.find((t) => t.teacher_id === selectedTeacherId) || null,
    [directory, selectedTeacherId]
  );

  const availableGroups = selectedTeacher?.groups || [];
  const selectedGroup = useMemo(
    () => availableGroups.find((g) => g.id === selectedGroupId) || null,
    [availableGroups, selectedGroupId]
  );

  useEffect(() => {
    if (!selectedGroup) return;
    const modes = getEffectiveGroupPaymentModes(selectedGroup);
    if (!modes.allowBundle && modes.allowPerSession) {
      setPaymentPlan('per_session');
    } else {
      setPaymentPlan('bundle');
    }
  }, [selectedGroup]);

  const handleTeacherChange = (tid: string) => {
    setSelectedTeacherId(tid);
    const t = directory.find((x) => x.teacher_id === tid);
    const firstOpen = t?.groups?.find((g) => !g.is_full && g.is_open_for_join !== false);
    setSelectedGroupId(firstOpen?.id || t?.groups?.[0]?.id || '');
  };

  const handleRefreshStatus = async () => {
    setRefreshing(true);
    const updated = await refreshProfile();
    await loadJoinRequestDetails();
    setRefreshing(false);
    if (updated?.account_status === 'approved') {
      toast('تمت الموافقة على حسابك! جارٍ نقلك إلى لوحتك…', 'ok');
      if (updated.role === 'admin') navigate('/admin', true);
      else if (updated.role === 'teacher') navigate('/teacher', true);
      else navigate('/student', true);
    } else {
      toast('لا يزال الحساب في حالة المراجعة الحالية.', 'info');
    }
  };

  const handleCompleteOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    setOnboardError('');

    if (onboardRole === 'teacher') {
      if (!isValidWhatsAppPhone(whatsappInput)) {
        setOnboardError('يرجى إدخال رقم واتساب صحيح (10 إلى 15 رقماً) للتواصل عند المراجعة.');
        return;
      }
      setSubmittingOnboard(true);
      const res = await completeOAuthOnboarding({
        role: 'teacher',
        whatsappPhone: whatsappInput
      });
      setSubmittingOnboard(false);
      if (res.error) {
        setOnboardError(res.error);
        return;
      }
      toast('تم تسجيل طلبك كمعلم وهو الآن قيد مراجعة إدارة المنصة.', 'ok');
      await refreshProfile();
      return;
    }

    if (!selectedTeacherId || !selectedGroupId) {
      setOnboardError('يرجى اختيار المعلم والمجموعة الدراسية أولاً.');
      return;
    }
    if (selectedGroup?.is_open_for_join === false) {
      setOnboardError('التسجيل في هذه المجموعة مغلق حالياً من قِبل المعلم.');
      return;
    }
    if (selectedGroup?.is_full) {
      setOnboardError('اكتمل العدد الأقصى للطلاب في هذه المجموعة.');
      return;
    }
    if (whatsappInput.trim() && !isValidWhatsAppPhone(whatsappInput)) {
      setOnboardError('صيغة رقم الواتساب غير صحيحة.');
      return;
    }

    setSubmittingOnboard(true);
    const res = await completeOAuthOnboarding({
      role: 'student',
      teacherId: selectedTeacherId,
      groupId: selectedGroupId,
      whatsappPhone: whatsappInput.trim() || null,
      studentNote: studentNote.trim() || null
    });
    setSubmittingOnboard(false);

    if (res.error) {
      setOnboardError(res.error);
      return;
    }

    if (res.autoApproved || res.accountStatus === 'approved') {
      toast('تم قبولك تلقائياً وانضمامك إلى المجموعة بنجاح!', 'ok');
      navigate('/student', true);
      return;
    }

    toast('تم إرسال طلب انضمامك للمعلم بنجاح.', 'ok');
    await loadJoinRequestDetails();
  };

  if (loading || !user || !profile || profile.account_status === 'approved') {
    return (
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#0f1117] px-4 py-14 text-[#e7e9f0]">
        <div className="mx-auto max-w-lg rounded-2xl border border-white/10 bg-[#161922] p-8 text-center">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#7aa2ff]" />
          <p className="mt-3 text-sm text-[#8b93a7]">جارٍ التحقق من حالة الحساب…</p>
        </div>
      </main>
    );
  }

  const normalizedPreview = normalizeWhatsApp(whatsappInput);
  const isRejectedOrSuspended =
    profile.account_status === 'rejected' || profile.account_status === 'suspended';

  const whatsappMsg = joinRequest
    ? buildTeacherWhatsAppMessage({
        teacherName: joinRequest.teacher_name,
        studentName: profile.full_name,
        studentEmail: profile.email || user.email || '',
        groupName: joinRequest.group_name
      })
    : '';
  const whatsappUrl = joinRequest ? buildWhatsAppUrl(joinRequest.teacher_whatsapp, whatsappMsg) : '';

  return (
    <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#070B16] px-4 py-12 text-[#EEF2FF]">
      <div className="mx-auto max-w-xl">
        {/* Rejected / Suspended State */}
        {isRejectedOrSuspended && (
          <section className="rounded-2xl border border-[#ff7b7b]/30 bg-[#161922] p-6 sm:p-8 shadow-2xl space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#ff7b7b]/15 text-[#ff7b7b]">
                {profile.account_status === 'suspended' ? (
                  <Ban className="h-6 w-6" />
                ) : (
                  <ShieldAlert className="h-6 w-6" />
                )}
              </div>
              <div>
                <h1 className="text-xl font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  {profile.account_status === 'suspended'
                    ? 'تم تعليق هذا الحساب'
                    : 'لم تتم الموافقة على الحساب'}
                </h1>
                <p className="mt-1 text-sm text-[#8b93a7]">
                  {profile.account_status === 'suspended'
                    ? 'حسابك معلق حالياً من قِبل إدارة المنصة ولا يمكنك الوصول إلى الفصول الدراسية.'
                    : 'نعتذر، تم رفض طلب تفعيل الحساب أو الانضمام في الوقت الحالي.'}
                </p>
              </div>
            </div>

            {profile.rejection_reason && (
              <div className="rounded-xl border border-[#ff7b7b]/25 bg-[#0f1117] p-4 space-y-1">
                <div className="text-xs font-bold text-[#ff7b7b]">السبب الموضح:</div>
                <p className="text-sm leading-relaxed text-[#e7e9f0]">{profile.rejection_reason}</p>
              </div>
            )}

            <div className="rounded-xl border border-white/[0.06] bg-[#0f1117] p-3.5 text-xs text-[#8b93a7] space-y-1">
              <div>
                الاسم: <strong className="text-[#e7e9f0]">{profile.full_name}</strong>
              </div>
              <div>
                البريد الإلكتروني:{' '}
                <span dir="ltr" className="font-mono text-[#e7e9f0]">
                  {profile.email || user.email}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshStatus()}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-[#1f2331] px-4 text-xs font-bold text-[#e7e9f0] hover:bg-[#282d3e] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#7aa2ff] ${refreshing ? 'animate-spin' : ''}`} />
                <span>تحديث الحالة</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate('/auth', true);
                }}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 px-4 text-xs font-bold text-[#ff7b7b] hover:bg-[#ff7b7b]/20 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </section>
        )}

        {/* Teacher Pending State */}
        {!isRejectedOrSuspended && profile.role === 'teacher' && (
          <section className="rounded-2xl border border-[#f2c25b]/30 bg-[#161922] p-6 sm:p-8 shadow-2xl space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#f2c25b]/15 text-[#f2c25b]">
                <Clock className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  حساب المعلم قيد مراجعة الإدارة
                </h1>
                <p className="mt-1 text-sm leading-relaxed text-[#93A4C8]">
                  شكراً لتسجيلك كمعلم في منصة <strong className="text-[#EEF2FF]">Nagy Space</strong>.
                  حسابك بانتظار اعتماد إدارة المنصة قبل أن تتمكن من إنشاء المجموعات والحصص المباشرة.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-[#0f1117] p-4 space-y-2 text-xs text-[#8b93a7]">
              <div className="flex items-center justify-between gap-2">
                <span>الاسم المسجل:</span>
                <strong className="text-[#e7e9f0]">{profile.full_name}</strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>البريد الإلكتروني:</span>
                <span dir="ltr" className="font-mono text-[#e7e9f0]">
                  {profile.email || user.email}
                </span>
              </div>
              {profile.whatsapp_phone && (
                <div className="flex items-center justify-between gap-2">
                  <span>رقم الواتساب:</span>
                  <span dir="ltr" className="font-mono text-[#5fd4a0] nb-tabular">
                    +{profile.whatsapp_phone}
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshStatus()}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-5 text-xs font-bold text-[#0b1020] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>{refreshing ? 'جارٍ التحقق…' : 'تحديث الحالة'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate('/auth', true);
                }}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-[#1f2331] px-4 text-xs font-semibold text-[#e7e9f0] hover:bg-[#282d3e] cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5 text-[#8b93a7]" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </section>
        )}

        {/* Student Pending State */}
        {!isRejectedOrSuspended && profile.role === 'student' && (
          <>
            {detailsLoading ? (
              <div className="rounded-2xl border border-white/10 bg-[#161922] p-8 text-center">
                <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#7aa2ff]" />
                <p className="mt-3 text-sm text-[#8b93a7]">جارٍ تحميل تفاصيل طلب الانضمام…</p>
              </div>
            ) : !joinRequest ? (
              /* First-time Google OAuth or incomplete student onboarding */
              <section className="rounded-2xl border border-white/10 bg-[#161922] p-6 sm:p-7 shadow-2xl space-y-5">
                <div>
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#7aa2ff]">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>مرحباً {profile.full_name}</span>
                  </div>
                  <h1 className="mt-1 text-xl font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    استكمال بيانات الحساب
                  </h1>
                  <p className="mt-1 text-sm text-[#8b93a7]">
                    اختر نوع حسابك التعليمي وحدد المعلم والمجموعة الدراسية لتفعيل دخولك.
                  </p>
                </div>

                {onboardError && (
                  <div className="flex items-start gap-2 rounded-xl border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 p-3 text-xs text-[#ff7b7b]">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{onboardError}</span>
                  </div>
                )}

                <form onSubmit={handleCompleteOnboarding} className="space-y-4">
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setOnboardRole('student');
                        setOnboardError('');
                      }}
                      className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-center transition-colors cursor-pointer ${
                        onboardRole === 'student'
                          ? 'border-[#7aa2ff] bg-[#7aa2ff]/12 text-[#e7e9f0]'
                          : 'border-white/10 bg-[#0f1117] text-[#8b93a7]'
                      }`}
                    >
                      <Users className={`h-5 w-5 ${onboardRole === 'student' ? 'text-[#7aa2ff]' : 'text-[#8b93a7]'}`} />
                      <span className="text-xs font-bold">طالب</span>
                      <span className="text-[11px] text-[#5b6378]">الانضمام لمعلم ومجموعة</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setOnboardRole('teacher');
                        setOnboardError('');
                      }}
                      className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-center transition-colors cursor-pointer ${
                        onboardRole === 'teacher'
                          ? 'border-[#7aa2ff] bg-[#7aa2ff]/12 text-[#e7e9f0]'
                          : 'border-white/10 bg-[#0f1117] text-[#8b93a7]'
                      }`}
                    >
                      <GraduationCap
                        className={`h-5 w-5 ${onboardRole === 'teacher' ? 'text-[#7aa2ff]' : 'text-[#8b93a7]'}`}
                      />
                      <span className="text-xs font-bold">معلم</span>
                      <span className="text-[11px] text-[#5b6378]">إدارة الفصول والطلاب</span>
                    </button>
                  </div>

                  {onboardRole === 'teacher' ? (
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="oauth-wa-teacher" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                          رقم الواتساب (مطلوب للمعلم)
                        </label>
                        <div className="relative">
                          <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                          <input
                            id="oauth-wa-teacher"
                            type="tel"
                            dir="ltr"
                            value={whatsappInput}
                            onChange={(e) => setWhatsappInput(e.target.value)}
                            placeholder="01012345678 أو 201012345678"
                            className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                          />
                        </div>
                        {normalizedPreview && (
                          <div className="mt-1 text-[11px] text-[#5fd4a0]" dir="ltr">
                            wa.me/{normalizedPreview}
                          </div>
                        )}
                      </div>
                      <div className="rounded-xl border border-[#f2c25b]/25 bg-[#f2c25b]/10 p-3 text-xs text-[#f2c25b]">
                        حساب المعلم يتطلب موافقة إدارة المنصة قبل إنشاء الحصص والمجموعات.
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="oauth-teacher" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                          اختر المعلم
                        </label>
                        <select
                          id="oauth-teacher"
                          disabled={directoryLoading}
                          value={selectedTeacherId}
                          onChange={(e) => handleTeacherChange(e.target.value)}
                          className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
                        >
                          <option value="">
                            {directoryLoading
                              ? 'جارٍ تحميل قائمة المعلمين…'
                              : directory.length === 0
                              ? 'لا يوجد معلمون معتمدون بعد'
                              : '— اختر المعلم —'}
                          </option>
                          {directory.map((t) => (
                            <option key={t.teacher_id} value={t.teacher_id}>
                              {t.full_name} ({t.groups.length} مجموعة)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="oauth-group" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                          اختر المجموعة الدراسية
                        </label>
                        <select
                          id="oauth-group"
                          disabled={!selectedTeacherId || availableGroups.length === 0}
                          value={selectedGroupId}
                          onChange={(e) => setSelectedGroupId(e.target.value)}
                          className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none disabled:opacity-50"
                        >
                          <option value="">
                            {!selectedTeacherId
                              ? 'اختر المعلم أولاً'
                              : availableGroups.length === 0
                              ? 'هذا المعلم لم ينشئ مجموعات بعد'
                              : '— اختر المجموعة —'}
                          </option>
                          {availableGroups.map((g) => {
                            const closed = g.is_open_for_join === false;
                            const full = Boolean(g.is_full);
                            const capText = g.max_students
                              ? ` (${g.current_students_count ?? 0}/${g.max_students})`
                              : '';
                            const suffix = closed ? ' — مغلقة' : full ? ' — مكتملة' : '';
                            return (
                              <option key={g.id} value={g.id} disabled={closed || full}>
                                {g.name}
                                {g.subject ? ` · ${g.subject}` : ''}
                                {capText}
                                {suffix}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      {selectedGroup && (() => {
                        const modes = getEffectiveGroupPaymentModes(selectedGroup);
                        const pricingText = formatGroupPricingSummary(selectedGroup);
                        const scheduleText = formatGroupScheduleSlots(selectedGroup);
                        return (
                          <div className="rounded-xl border border-white/[0.08] bg-[#0f1117] p-3 text-xs text-[#8b93a7] space-y-2 nb-tabular">
                            <div>
                              السعة:{' '}
                              <strong className="text-[#e7e9f0]">
                                {selectedGroup.max_students
                                  ? `${selectedGroup.current_students_count ?? 0} / ${selectedGroup.max_students} طالب`
                                  : `${selectedGroup.current_students_count ?? 0} طالب (مفتوح)`}
                              </strong>
                            </div>
                            {scheduleText && (
                              <div className="text-[#c5cce0]">المواعيد: {scheduleText}</div>
                            )}
                            {pricingText && (
                              <div className="font-semibold text-[#f2c25b]">{pricingText}</div>
                            )}
                            {modes.showPaymentChoice && (
                              <div className="space-y-1.5 border-t border-white/[0.06] pt-2">
                                <div className="text-[11px] font-bold text-[#c5cce0]">
                                  اختر نظام الدفع المفضل:
                                </div>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  {modes.allowBundle && (
                                    <button
                                      type="button"
                                      onClick={() => setPaymentPlan('bundle')}
                                      className={`flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-right cursor-pointer ${
                                        paymentPlan === 'bundle'
                                          ? 'border-[#f2c25b] bg-[#f2c25b]/12 text-[#e7e9f0]'
                                          : 'border-white/10 bg-[#161922] text-[#8b93a7]'
                                      }`}
                                    >
                                      <span className="font-bold text-[#e7e9f0]">
                                        باقة {modes.bundleCount} حصص مرة واحدة
                                      </span>
                                      <span className="text-[11px] text-[#f2c25b]">
                                        {modes.bundlePrice > 0 ? `${modes.bundlePrice} ج.م` : 'بكوبون الباقة'}
                                      </span>
                                    </button>
                                  )}
                                  {modes.allowPerSession && (
                                    <button
                                      type="button"
                                      onClick={() => setPaymentPlan('per_session')}
                                      className={`flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-right cursor-pointer ${
                                        paymentPlan === 'per_session'
                                          ? 'border-[#7aa2ff] bg-[#7aa2ff]/12 text-[#e7e9f0]'
                                          : 'border-white/10 bg-[#161922] text-[#8b93a7]'
                                      }`}
                                    >
                                      <span className="font-bold text-[#e7e9f0]">الدفع حصة بحصة</span>
                                      <span className="text-[11px] text-[#7aa2ff]">
                                        {modes.perSessionPrice > 0 ? `${modes.perSessionPrice} ج.م / حصة` : 'عند الحضور'}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                            {selectedGroup.teacher_notes && (
                              <div className="text-[#c5cce0]">ملاحظة: {selectedGroup.teacher_notes}</div>
                            )}
                          </div>
                        );
                      })()}

                      {selectedTeacher && (
                        <div
                          className={`rounded-xl border p-3 text-xs ${
                            (selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                              ? 'border-[#5fd4a0]/30 bg-[#5fd4a0]/10 text-[#5fd4a0]'
                              : 'border-[#f2c25b]/30 bg-[#f2c25b]/10 text-[#f2c25b]'
                          }`}
                        >
                          {(selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                            ? 'القبول التلقائي مفعّل لهذه المجموعة — سيتم قبولك ودخولك مباشرة.'
                            : 'المعلم يراجع طلبات هذه المجموعة يدوياً — ستظهر لك رسالة تأكيد عبر واتساب بعد الإرسال.'}
                        </div>
                      )}

                      <div>
                        <label htmlFor="oauth-wa-student" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                          رقم واتساب الطالب (اختياري للتواصل مع المعلم)
                        </label>
                        <input
                          id="oauth-wa-student"
                          type="tel"
                          dir="ltr"
                          value={whatsappInput}
                          onChange={(e) => setWhatsappInput(e.target.value)}
                          placeholder="01012345678"
                          className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor="oauth-note" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                          ملاحظة للمعلم (اختياري)
                        </label>
                        <input
                          id="oauth-note"
                          type="text"
                          value={studentNote}
                          onChange={(e) => setStudentNote(e.target.value)}
                          placeholder="مثال: شعبة علمي رياضة"
                          className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 pt-2">
                    <button
                      type="submit"
                      disabled={submittingOnboard}
                      className="inline-flex h-10 flex-1 items-center justify-center rounded-xl bg-[#7aa2ff] px-5 text-xs font-bold text-[#0b1020] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                    >
                      {submittingOnboard ? 'جارٍ حفظ البيانات…' : 'حفظ وإرسال الطلب'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await signOut();
                        navigate('/auth', true);
                      }}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-[#1f2331] px-4 text-xs font-semibold text-[#e7e9f0] cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>خروج</span>
                    </button>
                  </div>
                </form>
              </section>
            ) : (
              /* Student Pending with Join Request -> WhatsApp Confirmation */
              <section className="rounded-2xl border border-[#f2c25b]/30 bg-[#161922] p-6 sm:p-8 shadow-2xl space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#f2c25b]/15 text-[#f2c25b]">
                    <Clock className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="text-xl font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      طلب الانضمام قيد مراجعة المعلم
                    </h1>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#8b93a7]">
                      حسابك قيد المراجعة لدى المعلم{' '}
                      <strong className="text-[#e7e9f0]">{joinRequest.teacher_name}</strong> للانضمام إلى مجموعة{' '}
                      <strong className="text-[#7aa2ff]">{joinRequest.group_name}</strong>.
                    </p>
                  </div>
                </div>

                {/* WhatsApp Confirmation Box */}
                <div className="rounded-2xl border border-[#5fd4a0]/30 bg-[#5fd4a0]/8 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#5fd4a0]">
                    <MessageCircle className="h-4 w-4" />
                    <span>تأكيد الطلب مع المعلم عبر واتساب</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#c5cce0]">
                    {whatsappUrl
                      ? 'اضغط على الزر الأخضر لإرسال رسالة جاهزة لواتساب المعلم تتضمن اسمك واسم المجموعة ورابط قبول الطلب مباشرة.'
                      : 'لم يقم المعلم بإضافة رقم واتساب في ملفه الشخصي بعد. يمكنك نسخ نص الرسالة الجاهز وإرساله له بأي وسيلة تواصل.'}
                  </p>

                  <div className="rounded-xl border border-white/[0.07] bg-[#0f1117] p-3 text-xs leading-relaxed text-[#8b93a7]">
                    {whatsappMsg}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {whatsappUrl && (
                      <a
                        href={whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#25D366] px-4 text-xs font-bold text-[#062413] hover:brightness-105 no-underline"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>إرسال رسالة تأكيد على واتساب للمعلم</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void copyToClipboard(whatsappMsg, 'تم نسخ نص رسالة التأكيد بنجاح')}
                      className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/15 bg-[#1f2331] px-4 text-xs font-semibold text-[#e7e9f0] hover:bg-[#282d3e] cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5 text-[#7aa2ff]" />
                      <span>نسخ نص الرسالة</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.07] pt-4">
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void handleRefreshStatus()}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-5 text-xs font-bold text-[#0b1020] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                    <span>{refreshing ? 'جارٍ التحديث…' : 'تحديث الحالة'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await signOut();
                      navigate('/auth', true);
                    }}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-[#1f2331] px-4 text-xs font-semibold text-[#e7e9f0] hover:bg-[#282d3e] cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5 text-[#8b93a7]" />
                    <span>تسجيل الخروج</span>
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </main>
  );
};
