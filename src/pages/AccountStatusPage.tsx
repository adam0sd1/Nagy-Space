import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Clock,
  GraduationCap,
  KeyRound,
  Loader2,
  LogOut,
  Phone,
  RefreshCw,
  ShieldAlert,
  Users
} from 'lucide-react';
import { toast } from '../core/dom';
import { formatGroupPricingSummary, formatGroupScheduleSlots } from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import { buildAdminWhatsAppMessage, isValidWhatsAppPhone, normalizeWhatsApp } from '../lib/whatsapp';
import { TeacherWhatsAppMessage } from '../components/TeacherWhatsAppMessage';
import { navigate } from '../router';
import { useAuth } from '../state/auth';
import type { PendingRequestDetails } from '../types/classroom';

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
  const [adminContact, setAdminContact] = useState<{
    adminName: string | null;
    adminWhatsApp: string | null;
    pendingReviewKind: string | null;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // First-time OAuth / incomplete student onboarding state
  const [onboardRole, setOnboardRole] = useState<'student' | 'teacher'>('student');
  // Student never picks a teacher: group code from the teacher, or private.
  const [studentMode, setStudentMode] = useState<'code' | 'private'>('code');
  const [groupCode, setGroupCode] = useState('');
  const [validatedGroup, setValidatedGroup] = useState<{
    code: string;
    groupName: string | null;
    teacherName: string | null;
    scheduleText: string | null;
    autoApprove: boolean | null;
    pricingText: string | null;
  } | null>(null);
  const [groupCodeError, setGroupCodeError] = useState('');
  const [checkingGroupCode, setCheckingGroupCode] = useState(false);
  const [privateSubmitted, setPrivateSubmitted] = useState(false);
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
      // Admin WhatsApp for pending cases with no teacher (teacher awaiting
      // review / private student). Tolerant until the migration is run.
      const { data: contact } = await supabase.rpc('get_pending_review_contact');
      if (contact && typeof contact === 'object') {
        const c = contact as Record<string, any>;
        setAdminContact({
          adminName: c.admin_name ? String(c.admin_name) : null,
          adminWhatsApp: c.admin_whatsapp ? String(c.admin_whatsapp) : null,
          pendingReviewKind: c.pending_review_kind ? String(c.pending_review_kind) : null
        });
      }
    } catch {
      setJoinRequest(null);
    } finally {
      setDetailsLoading(false);
    }
  }, [user]);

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
    if (profile?.whatsapp_phone && !whatsappInput) {
      setWhatsappInput(profile.whatsapp_phone);
    }
  }, [profile?.whatsapp_phone, whatsappInput]);

  const validateGroupCode = useCallback(async (rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    if (!code || !supabase) return;
    setCheckingGroupCode(true);
    try {
      const { data, error } = await supabase.rpc('validate_group_code', { p_invite_code: code });
      const row = (Array.isArray(data) ? data[0] : data) as Record<string, any> | null;
      if (error || !row || typeof row !== 'object') {
        setValidatedGroup(null);
        setGroupCodeError('');
      } else if (row.is_open === false) {
        setValidatedGroup(null);
        setGroupCodeError('المجموعة دي مقفولة للتسجيل دلوقتي. كلّم المستر أو جرّب كود تاني.');
      } else if (row.is_full) {
        setValidatedGroup(null);
        setGroupCodeError('المجموعة دي اكتملت. كلّم المستر أو جرّب كود مجموعة تانية.');
      } else if (row.valid === false) {
        setValidatedGroup(null);
        setGroupCodeError('الكود ده مش صح. راجعه حرف حرف وجرّب تاني، أو سجّل برايفت من غير كود.');
      } else if (row.valid === true) {
        setGroupCodeError('');
        setValidatedGroup({
          code,
          groupName: row.group_name ? String(row.group_name) : null,
          teacherName: row.teacher_name ? String(row.teacher_name) : null,
          scheduleText:
            formatGroupScheduleSlots({
              schedule_slots: row.schedule_slots || undefined,
              schedule_days: row.schedule_days || undefined,
              schedule_time: row.schedule_time || undefined,
              session_duration_minutes: row.session_duration_minutes || undefined
            } as any) || null,
          autoApprove: typeof row.auto_approve === 'boolean' ? row.auto_approve : null,
          pricingText: formatGroupPricingSummary(row as any) || null
        });
      }
    } catch {
      setValidatedGroup(null);
      setGroupCodeError('');
    } finally {
      setCheckingGroupCode(false);
    }
  }, []);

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

    if (studentMode === 'code' && !groupCode.trim()) {
      setOnboardError('اكتب كود المجموعة اللي المستر ادّاهولك، أو اختار برايفت من غير كود.');
      return;
    }
    if (whatsappInput.trim() && !isValidWhatsAppPhone(whatsappInput)) {
      setOnboardError('رقم الواتساب شكله مش صح، راجعه وجرّب تاني.');
      return;
    }

    setSubmittingOnboard(true);
    const res = await completeOAuthOnboarding({
      role: 'student',
      groupCode: studentMode === 'code' ? groupCode.trim().toUpperCase() : null,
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

    if (studentMode === 'private') {
      setPrivateSubmitted(true);
      toast('طلبك وصل للإدارة، هتتوزّع على مستر ومجموعة.', 'ok');
      await refreshProfile();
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
  const isPrivatePending =
    privateSubmitted ||
    profile.pending_review_kind === 'private_student' ||
    adminContact?.pendingReviewKind === 'private_student';
  const adminWhatsAppMessage = (senderRole: 'teacher' | 'student') => (
    <TeacherWhatsAppMessage
      teacherName={adminContact?.adminName || 'إدارة Nagy Space'}
      teacherWhatsApp={adminContact?.adminWhatsApp}
      studentName={profile.full_name}
      studentEmail={profile.email || user.email || ''}
      groupName=""
      recipientLabel="الإدارة"
      message={buildAdminWhatsAppMessage({
        adminName: adminContact?.adminName,
        senderName: profile.full_name,
        senderEmail: profile.email || user.email || '',
        senderRole
      })}
    />
  );
  const isRejectedOrSuspended =
    profile.account_status === 'rejected' || profile.account_status === 'suspended';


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

            {adminWhatsAppMessage('teacher')}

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
                    اختر دورك، ولو إنت طالب اكتب كود المجموعة اللي المستر ادّاهولك — مش هتختار مدرس من قائمة.
                  </p>
                </div>

                {isPrivatePending && adminWhatsAppMessage('student')}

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
                      <span className="text-xs leading-relaxed text-[#A8B6D8]">أدخل كود مجموعتي وأبدأ حصصي</span>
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
                      {privateSubmitted && (
                        <div className="rounded-xl border border-[#38BDF8]/30 bg-[#2E7CF6]/10 p-3.5 text-sm leading-relaxed text-[#C9D6F5]">
                          طلبك البرايفت وصل للإدارة، وهيتوزّع على مستر ومجموعة. لو معاك كود مجموعة دلوقتي، اكتبه تحت وادخل بيه على طول.
                        </div>
                      )}
                      <div>
                        <span className="mb-2 block text-sm font-semibold text-[#A8B6D8]">هتدخل مجموعتك إزاي؟</span>
                        <div className="grid grid-cols-2 gap-2.5">
                          <button
                            type="button"
                            onClick={() => { setStudentMode('code'); setOnboardError(''); }}
                            className={`flex min-h-[44px] flex-col items-center gap-1.5 rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                              studentMode === 'code'
                                ? 'border-[#a3e635] bg-[#a3e635]/10 text-[#F4F7FF]'
                                : 'border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#a3e635]/40'
                            }`}
                          >
                            <KeyRound className={`h-6 w-6 ${studentMode === 'code' ? 'text-[#a3e635]' : 'text-[#A8B6D8]'}`} />
                            <span className="text-sm font-bold">معايا كود مجموعة</span>
                            <span className="text-xs leading-relaxed text-[#A8B6D8]">المستر ادّاك كود؟ اكتبه وهتنضم لمجموعته</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setStudentMode('private'); setOnboardError(''); setGroupCodeError(''); }}
                            className={`flex min-h-[44px] flex-col items-center gap-1.5 rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                              studentMode === 'private'
                                ? 'border-[#38BDF8] bg-[#2E7CF6]/15 text-[#F4F7FF]'
                                : 'border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#38BDF8]/40'
                            }`}
                          >
                            <Users className={`h-6 w-6 ${studentMode === 'private' ? 'text-[#38BDF8]' : 'text-[#A8B6D8]'}`} />
                            <span className="text-sm font-bold">برايفت</span>
                            <span className="text-xs leading-relaxed text-[#A8B6D8]">من غير كود، والإدارة هتوزّعك على مستر ومجموعة</span>
                          </button>
                        </div>
                      </div>

                      {studentMode === 'code' ? (
                        <div>
                          <label htmlFor="oauth-group-code" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                            كود المجموعة
                          </label>
                          <div className="relative">
                            <KeyRound className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                            <input
                              id="oauth-group-code"
                              type="text"
                              dir="ltr"
                              autoCapitalize="characters"
                              autoComplete="off"
                              spellCheck={false}
                              value={groupCode}
                              onChange={(e) => {
                                setGroupCode(e.target.value.toUpperCase());
                                setValidatedGroup(null);
                                setGroupCodeError('');
                              }}
                              onBlur={() => void validateGroupCode(groupCode)}
                              placeholder="ABC123"
                              className="nb-tabular h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base tracking-widest text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#a3e635] focus:outline-none"
                            />
                          </div>
                          {checkingGroupCode && (
                            <div className="mt-2 text-sm text-[#A8B6D8]">لحظة، بنتأكد من الكود…</div>
                          )}
                          {groupCodeError && (
                            <div className="mt-2 flex items-start gap-2.5 rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm leading-relaxed text-[#FB7185]">
                              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                              <span>{groupCodeError}</span>
                            </div>
                          )}
                          {validatedGroup && (
                            <div className="mt-2 rounded-xl border border-[#34D399]/30 bg-[#34D399]/10 p-3.5 text-sm leading-relaxed text-[#34D399]">
                              <div className="flex items-start gap-2.5">
                                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                                <span>
                                  تمام! الكود صح
                                  {validatedGroup.groupName ? ` — هتنضم لمجموعة «${validatedGroup.groupName}»` : ''}
                                  {validatedGroup.teacherName ? ` مع ${validatedGroup.teacherName}` : ''}.
                                </span>
                              </div>
                              {validatedGroup.scheduleText && (
                                <div className="mt-1.5 text-[#A8B6D8]">مواعيد حصص المجموعة: {validatedGroup.scheduleText}</div>
                              )}
                              {validatedGroup.pricingText && (
                              <div className="mt-1.5 font-bold text-[#FBBF24]">{validatedGroup.pricingText}</div>
                            )}
                            {validatedGroup.autoApprove !== null && (
                                <div className="mt-1.5 text-[#A8B6D8]">
                                  {validatedGroup.autoApprove
                                    ? 'هتدخل مجموعتك على طول، من غير ما تستنى موافقة.'
                                    : 'بعد ما تكمّل، هنجهزلك رسالة جاهزة تبعتها للمستر على واتساب عشان يسرّع قبولك.'}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-[#38BDF8]/30 bg-[#2E7CF6]/10 p-3.5 text-sm leading-relaxed text-[#C9D6F5]">
                          هتسجل برايفت من غير كود، والإدارة هتراجع طلبك وتوزّعك على المستر والمجموعة المناسبة ليك.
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

                {joinRequest.status === 'pending' && (
                <TeacherWhatsAppMessage
                  teacherName={joinRequest.teacher_name}
                  teacherWhatsApp={joinRequest.teacher_whatsapp}
                  studentName={profile.full_name}
                  studentEmail={profile.email || user.email || ''}
                  groupName={joinRequest.group_name}
                />
                )}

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
