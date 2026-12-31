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
      toast('اتقبل طلبك! بنوديك مساحتك دلوقتي…', 'ok');
      if (updated.role === 'admin') navigate('/admin', true);
      else if (updated.role === 'teacher') navigate('/teacher', true);
      else navigate('/student', true);
    } else {
      toast('لسه طلبك بيتراجع، متقلقش — جرّب تحديث الحالة بعد شوية.', 'info');
    }
  };

  const handleCompleteOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    setOnboardError('');

    if (onboardRole === 'teacher') {
      if (!isValidWhatsAppPhone(whatsappInput)) {
        setOnboardError('اكتب رقم واتساب صحيح (من 10 إلى 15 رقمًا) عشان الإدارة توصلك.');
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
      toast('طلبك وصل للإدارة يا مستر، هنفعّل حسابك بعد المراجعة.', 'ok');
      await refreshProfile();
      return;
    }

    if (!selectedTeacherId || !selectedGroupId) {
      setOnboardError('اختار المستر والمجموعة الأول يا بطل.');
      return;
    }
    if (selectedGroup?.is_open_for_join === false) {
      setOnboardError('المجموعة دي مقفولة دلوقتي. اختار مجموعة تانية.');
      return;
    }
    if (selectedGroup?.is_full) {
      setOnboardError('المجموعة دي اكتملت. اختار مجموعة تانية.');
      return;
    }
    if (whatsappInput.trim() && !isValidWhatsAppPhone(whatsappInput)) {
      setOnboardError('رقم الواتساب شكله مش صح، راجعه وجرّب تاني.');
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
      toast('أهلاً بيك في مجموعتك يا بطل!', 'ok');
      navigate('/student', true);
      return;
    }

    toast('طلبك وصل للمستر يا بطل.', 'ok');
    await loadJoinRequestDetails();
  };

  if (loading || !user || !profile || profile.account_status === 'approved') {
    return (
      <main dir="rtl" className="nb-starfield min-h-[calc(100vh-4rem)] bg-[#050A18] px-4 py-14 text-[#F4F7FF]">
        <div className="nb-card mx-auto max-w-lg p-8 text-center">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#38BDF8]" />
          <p className="mt-3 text-sm text-[#A8B6D8]">لحظة، بنشوف حالة طلبك…</p>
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
    <main dir="rtl" className="nb-starfield min-h-[calc(100vh-4rem)] bg-[#050A18] px-4 py-12 text-[#F4F7FF]">
      <div className="mx-auto max-w-xl">
        {/* Rejected / Suspended State */}
        {isRejectedOrSuspended && (
          <section className="nb-card border-[#FB7185]/30 p-6 sm:p-8 space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#FB7185]/15 text-[#FB7185]">
                {profile.account_status === 'suspended' ? (
                  <Ban className="h-6 w-6" />
                ) : (
                  <ShieldAlert className="h-6 w-6" />
                )}
              </div>
              <div>
                <h1 className="text-xl font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  {profile.account_status === 'suspended'
                    ? 'حسابك موقوف مؤقتًا'
                    : 'الطلب لم يُقبل هذه المرة'}
                </h1>
                <p className="mt-1 text-sm leading-relaxed text-[#A8B6D8]">
                  {profile.account_status === 'suspended'
                    ? 'الحساب موقوف من الإدارة دلوقتي، فمش هتقدر تدخل الحصص. كلّم الإدارة أو المستر عشان تعرف السبب وترجع تاني.'
                    : 'متزعلش، ده مش معناه إن الرحلة خلصت. راجع السبب تحت، وكلّم المستر أو الإدارة وهنساعدك.'}
                </p>
              </div>
            </div>

            {profile.rejection_reason && (
              <div className="rounded-xl border border-[#FB7185]/25 bg-[#050A18] p-4 space-y-1">
                <div className="text-sm font-bold text-[#FB7185]">السبب:</div>
                <p className="text-sm leading-relaxed text-[#F4F7FF]">{profile.rejection_reason}</p>
              </div>
            )}

            <div className="rounded-xl border border-white/[0.06] bg-[#050A18] p-3.5 text-sm text-[#A8B6D8] space-y-1">
              <div>
                الاسم: <strong className="text-[#F4F7FF]">{profile.full_name}</strong>
              </div>
              <div>
                بريدك الإلكتروني:{' '}
                <span dir="ltr" className="font-mono text-[#F4F7FF]">
                  {profile.email || user.email}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshStatus()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-[#101B36] px-4 text-sm font-bold text-[#F4F7FF] hover:bg-[#101B36] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-4 w-4 text-[#38BDF8] ${refreshing ? 'animate-spin' : ''}`} />
                <span>حدّث الحالة</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate('/auth', true);
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 px-4 text-sm font-bold text-[#FB7185] hover:bg-[#FB7185]/20 cursor-pointer"
              >
                <LogOut className="h-4 w-4" />
                <span>اخرج من الحساب</span>
              </button>
            </div>
          </section>
        )}

        {/* Teacher Pending State */}
        {!isRejectedOrSuspended && profile.role === 'teacher' && (
          <section className="nb-card border-[#FBBF24]/30 p-6 sm:p-8 space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#FBBF24]/15 text-[#FBBF24]">
                <Clock className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  طلبك وصل للإدارة
                </h1>
                <p className="mt-1 text-sm leading-relaxed text-[#A8B6D8]">
                  أهلاً بيك يا مستر في <strong className="text-[#F4F7FF]">Nagy-Space</strong>.
                  طلبك بيتراجع دلوقتي، وأول ما يتوافق عليه هتقدر تبني مجموعاتك وتبدأ حصصك الحية.
                  متقلقش، بياناتك محفوظة ومش محتاج تعمل حاجة تانية.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-[#050A18] p-4 space-y-2 text-sm text-[#A8B6D8]">
              <div className="flex items-center justify-between gap-2">
                <span>اسمك:</span>
                <strong className="text-[#F4F7FF]">{profile.full_name}</strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>بريدك الإلكتروني:</span>
                <span dir="ltr" className="font-mono text-[#F4F7FF]">
                  {profile.email || user.email}
                </span>
              </div>
              {profile.whatsapp_phone && (
                <div className="flex items-center justify-between gap-2">
                  <span>رقم الواتساب:</span>
                  <span dir="ltr" className="font-mono text-[#34D399] nb-tabular">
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
                className="nb-btn-primary inline-flex min-h-[44px] items-center gap-2 px-5 text-sm disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
                <span>{refreshing ? 'لحظة، بنشوف…' : 'حدّث الحالة'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate('/auth', true);
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-[#101B36] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
              >
                <LogOut className="h-4 w-4 text-[#A8B6D8]" />
                <span>اخرج من الحساب</span>
              </button>
            </div>
          </section>
        )}

        {/* Student Pending State */}
        {!isRejectedOrSuspended && profile.role === 'student' && (
          <>
            {detailsLoading ? (
              <div className="nb-card p-8 text-center">
                <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#38BDF8]" />
                <p className="mt-3 text-sm text-[#A8B6D8]">لحظة، بنجهز تفاصيل طلبك…</p>
              </div>
            ) : !joinRequest ? (
              /* First-time Google OAuth or incomplete student onboarding */
              <section className="nb-card p-6 sm:p-7 space-y-5">
                <div>
                  <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#38BDF8]">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>أهلاً بيك يا بطل، {profile.full_name}</span>
                  </div>
                  <h1 className="mt-1 text-xl font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                    خطوة أخيرة ونبدأ رحلتك
                  </h1>
                  <p className="mt-1 text-sm leading-relaxed text-[#A8B6D8]">
                    اختر دورك، وبعدين المستر والمجموعة، وهنفعّل دخولك على طول.
                  </p>
                </div>

                {onboardError && (
                  <div className="flex items-start gap-2 rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm leading-relaxed text-[#FB7185]">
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
                      className={`flex min-h-[44px] flex-col items-center gap-1.5 rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                        onboardRole === 'student'
                          ? 'border-[#FBBF24] bg-[#FBBF24]/10 text-[#F4F7FF]'
                          : 'border-white/10 bg-[#050A18] text-[#A8B6D8]'
                      }`}
                    >
                      <Users className={`h-6 w-6 ${onboardRole === 'student' ? 'text-[#FBBF24]' : 'text-[#A8B6D8]'}`} />
                      <span className="text-sm font-bold">أنا بطل</span>
                      <span className="text-xs leading-relaxed text-[#A8B6D8]">أنضم لمستر ومجموعة وأبدأ حصصي</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setOnboardRole('teacher');
                        setOnboardError('');
                      }}
                      className={`flex min-h-[44px] flex-col items-center gap-1.5 rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                        onboardRole === 'teacher'
                          ? 'border-[#38BDF8] bg-[#2E7CF6]/15 text-[#F4F7FF]'
                          : 'border-white/10 bg-[#050A18] text-[#A8B6D8]'
                      }`}
                    >
                      <GraduationCap
                        className={`h-6 w-6 ${onboardRole === 'teacher' ? 'text-[#38BDF8]' : 'text-[#A8B6D8]'}`}
                      />
                      <span className="text-sm font-bold">أنا مستر</span>
                      <span className="text-xs leading-relaxed text-[#A8B6D8]">أبني مجموعاتي وأتابع أبطالي</span>
                    </button>
                  </div>

                  {onboardRole === 'teacher' ? (
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="oauth-wa-teacher" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                          رقم واتسابك (طلبات طلابك هتوصلك عليه)
                        </label>
                        <div className="relative">
                          <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                          <input
                            id="oauth-wa-teacher"
                            type="tel"
                            dir="ltr"
                            value={whatsappInput}
                            onChange={(e) => setWhatsappInput(e.target.value)}
                            placeholder="01012345678 أو 201012345678"
                            className="nb-tabular h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                          />
                        </div>
                        {normalizedPreview && (
                          <div className="mt-1 text-xs text-[#34D399]" dir="ltr">
                            wa.me/{normalizedPreview}
                          </div>
                        )}
                      </div>
                      <div className="rounded-xl border border-[#FBBF24]/25 bg-[#FBBF24]/10 p-3.5 text-sm leading-relaxed text-[#FBBF24]">
                        طلبك هيوصل للإدارة للمراجعة الأول، وبعد الموافقة هتقدر تبني مجموعاتك وحصصك.
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="oauth-teacher" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                          اختر المستر
                        </label>
                        <select
                          id="oauth-teacher"
                          disabled={directoryLoading}
                          value={selectedTeacherId}
                          onChange={(e) => handleTeacherChange(e.target.value)}
                          className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none"
                        >
                          <option value="">
                            {directoryLoading
                              ? 'لحظة، بنجهز قائمة المسترين…'
                              : directory.length === 0
                              ? 'لسه مفيش مسترين متاحين دلوقتي'
                              : '— اختر المستر —'}
                          </option>
                          {directory.map((t) => (
                            <option key={t.teacher_id} value={t.teacher_id}>
                              {t.full_name} ({t.groups.length} مجموعة)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="oauth-group" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                          اختر مجموعتك
                        </label>
                        <select
                          id="oauth-group"
                          disabled={!selectedTeacherId || availableGroups.length === 0}
                          value={selectedGroupId}
                          onChange={(e) => setSelectedGroupId(e.target.value)}
                          className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none disabled:opacity-50"
                        >
                          <option value="">
                            {!selectedTeacherId
                              ? 'اختر المستر الأول'
                              : availableGroups.length === 0
                              ? 'لسه مفيش مجموعات للمستر ده'
                              : '— اختر مجموعتك —'}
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
                          <div className="rounded-xl border border-white/[0.08] bg-[#050A18] p-3.5 text-sm leading-relaxed text-[#A8B6D8] space-y-2 nb-tabular">
                            <div>
                              الطلاب المسجلون الآن:{' '}
                              <strong className="text-[#F4F7FF]">
                                {selectedGroup.max_students
                                  ? `${selectedGroup.current_students_count ?? 0} من ${selectedGroup.max_students} طالبًا`
                                  : `${selectedGroup.current_students_count ?? 0} طالبًا، والعدد مفتوح`}
                              </strong>
                            </div>
                            {scheduleText && (
                              <div className="text-[#C9D6F5]">مواعيد الحصص: {scheduleText}</div>
                            )}
                            {pricingText && (
                              <div className="font-semibold text-[#FBBF24]">{pricingText}</div>
                            )}
                            {modes.showPaymentChoice && (
                              <div className="space-y-1.5 border-t border-white/[0.06] pt-2">
                                <div className="text-sm font-bold text-[#C9D6F5]">
                                  اختر طريقة الدفع التي تناسبك:
                                </div>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  {modes.allowBundle && (
                                    <button
                                      type="button"
                                      onClick={() => setPaymentPlan('bundle')}
                                      className={`flex min-h-[44px] flex-col items-start gap-0.5 rounded-lg border p-3 text-right cursor-pointer ${
                                        paymentPlan === 'bundle'
                                          ? 'border-[#FBBF24] bg-[#FBBF24]/12 text-[#F4F7FF]'
                                          : 'border-white/10 bg-[#0A1226] text-[#A8B6D8]'
                                      }`}
                                    >
                                      <span className="font-bold text-[#F4F7FF]">
                                        ادفع باقة {modes.bundleCount} حصص دفعة واحدة
                                      </span>
                                      <span className="text-xs text-[#FBBF24]">
                                        {modes.bundlePrice > 0 ? `${modes.bundlePrice} ج.م` : 'أو استخدم كوبون الباقة'}
                                      </span>
                                    </button>
                                  )}
                                  {modes.allowPerSession && (
                                    <button
                                      type="button"
                                      onClick={() => setPaymentPlan('per_session')}
                                      className={`flex min-h-[44px] flex-col items-start gap-0.5 rounded-lg border p-3 text-right cursor-pointer ${
                                        paymentPlan === 'per_session'
                                          ? 'border-[#38BDF8] bg-[#2E7CF6]/12 text-[#F4F7FF]'
                                          : 'border-white/10 bg-[#0A1226] text-[#A8B6D8]'
                                      }`}
                                    >
                                      <span className="font-bold text-[#F4F7FF]">ادفع كل حصة وحدها</span>
                                      <span className="text-xs text-[#38BDF8]">
                                        {modes.perSessionPrice > 0 ? `${modes.perSessionPrice} ج.م للحصة الواحدة` : 'تدفع عند حضور الحصة'}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                            {selectedGroup.teacher_notes && (
                              <div className="text-[#C9D6F5]">ملاحظة من المستر: {selectedGroup.teacher_notes}</div>
                            )}
                          </div>
                        );
                      })()}

                      {selectedTeacher && (
                        <div
                          className={`rounded-xl border p-3.5 text-sm leading-relaxed ${
                            (selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                              ? 'border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399]'
                              : 'border-[#FBBF24]/30 bg-[#FBBF24]/10 text-[#FBBF24]'
                          }`}
                        >
                          {(selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                            ? 'تمام يا بطل! هتدخل مجموعتك على طول من غير انتظار.'
                            : 'طلبك هيوصل للمستر للمراجعة، وبعد ما تبعته هنجهزلك رسالة تأكيد على واتساب.'}
                        </div>
                      )}

                      <div>
                        <label htmlFor="oauth-wa-student" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                          رقم واتسابك (اختياري، عشان المستر يوصلك)
                        </label>
                        <input
                          id="oauth-wa-student"
                          type="tel"
                          dir="ltr"
                          value={whatsappInput}
                          onChange={(e) => setWhatsappInput(e.target.value)}
                          placeholder="01012345678"
                          className="nb-tabular h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor="oauth-note" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                          كلمة للمستر (اختياري)
                        </label>
                        <input
                          id="oauth-note"
                          type="text"
                          value={studentNote}
                          onChange={(e) => setStudentNote(e.target.value)}
                          placeholder="مثال: شعبة علمي رياضة"
                          className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 pt-2">
                    <button
                      type="submit"
                      disabled={submittingOnboard}
                      className="nb-btn-primary inline-flex min-h-[48px] flex-1 items-center justify-center px-5 text-sm disabled:opacity-50 cursor-pointer"
                    >
                      {submittingOnboard ? 'لحظة، بنبعت طلبك…' : 'ابعت طلبي وابدأ رحلتي'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await signOut();
                        navigate('/auth', true);
                      }}
                      className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#101B36] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>خروج</span>
                    </button>
                  </div>
                </form>
              </section>
            ) : (
              /* Student Pending with Join Request -> WhatsApp Confirmation */
              <section className="nb-card border-[#FBBF24]/30 p-6 sm:p-8 space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#FBBF24]/15 text-[#FBBF24]">
                    <Clock className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="text-xl font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      طلبك وصل للمستر
                    </h1>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#A8B6D8]">
                      أهلاً بيك يا بطل! طلبك عند{' '}
                      <strong className="text-[#F4F7FF]">{joinRequest.teacher_name}</strong> للانضمام لمجموعة{' '}
                      <strong className="text-[#38BDF8]">{joinRequest.group_name}</strong>.
                      أول ما المستر يوافق هتدخل مساحتك على طول، فمتقلقش وخلّيك جاهز.
                    </p>
                  </div>
                </div>

                {/* WhatsApp Confirmation Box */}
                <div className="rounded-2xl border border-[#34D399]/30 bg-[#34D399]/8 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-bold text-[#34D399]">
                    <MessageCircle className="h-4 w-4" />
                    <span>أكّد طلبك مع المستر على واتساب</span>
                  </div>
                  <p className="text-sm leading-relaxed text-[#C9D6F5]">
                    {whatsappUrl
                      ? 'اضغط الزر الأخضر وهنجهزلك رسالة فيها اسمك واسم مجموعتك، ابعتها للمستر على طول.'
                      : 'المستر لسه مضافش رقم واتساب. انسخ الرسالة الجاهزة وابعتها له بأي طريقة توصله.'}
                  </p>

                  <div className="rounded-xl border border-white/[0.07] bg-[#050A18] p-3.5 text-sm leading-relaxed text-[#A8B6D8]">
                    {whatsappMsg}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {whatsappUrl && (
                      <a
                        href={whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#25D366] px-4 text-sm font-bold text-[#062413] hover:brightness-105 no-underline"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>ابعت للمستر على واتساب</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void copyToClipboard(whatsappMsg, 'اتنسخت الرسالة، ابعتها للمستر')}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#101B36] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
                    >
                      <Copy className="h-4 w-4 text-[#38BDF8]" />
                      <span>انسخ الرسالة</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.07] pt-4">
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void handleRefreshStatus()}
                    className="nb-btn-primary inline-flex min-h-[44px] items-center gap-2 px-5 text-sm disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
                    <span>{refreshing ? 'لحظة، بنشوف…' : 'حدّث الحالة'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await signOut();
                      navigate('/auth', true);
                    }}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-[#101B36] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
                  >
                    <LogOut className="h-4 w-4 text-[#A8B6D8]" />
                    <span>اخرج من الحساب</span>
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
