import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  GraduationCap,
  Lock,
  Mail,
  MessageCircle,
  Phone,
  User,
  Users
} from 'lucide-react';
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
import { BrandLogo } from '../components/BrandLogo';
import { HashLink, navigate, useRouter } from '../router';
import { useAuth, type UserProfile } from '../state/auth';
import type { PaymentPlanType, RegistrationTeacherOption } from '../types/classroom';

const GoogleMark: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
    <path
      fill="#EA4335"
      d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.6-2.5C16.8 3.4 14.6 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z"
    />
    <path
      fill="#34A853"
      d="M3.5 7.4l3.2 2.4C7.6 7.9 9.6 6.4 12 6.4c1.9 0 3.1.8 3.9 1.5l2.6-2.5C16.8 3.4 14.6 2.4 12 2.4 8.3 2.4 5.1 4.5 3.5 7.4z"
    />
    <path
      fill="#FBBC05"
      d="M12 21.6c2.5 0 4.7-.8 6.3-2.3l-2.9-2.4c-.8.6-1.9 1-3.4 1-2.6 0-4.9-1.8-5.7-4.2l-3.2 2.5c1.6 3.2 5 5.4 8.9 5.4z"
    />
    <path
      fill="#4285F4"
      d="M21.2 12.2c0-.6-.1-1.1-.2-1.6H12v3.9h5.5c-.3 1.2-1 2.2-2.1 2.9l2.9 2.4c1.7-1.6 2.9-3.9 2.9-7.6z"
    />
  </svg>
);

export const AuthPages: React.FC<{ forcedMode?: 'login' | 'register' }> = ({ forcedMode }) => {
  const { query } = useRouter();
  const { user, profile, loading, isConfigured, signIn, signInWithGoogle, signUp } = useAuth();

  const rawRedirect = query.get('redirect') || '';
  const safeRedirect = rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : '';

  const getPostAuthPath = useCallback(
    (resolvedProfile?: UserProfile | null): string => {
      const p = resolvedProfile ?? profile;
      if (p && p.account_status !== 'approved') {
        return '/pending';
      }
      if (safeRedirect) return safeRedirect;
      if (p?.role === 'admin') return '/admin';
      if (p?.role === 'teacher') return '/teacher';
      if (p?.role === 'student') return '/student';
      return '/pending';
    },
    [profile, safeRedirect]
  );

  const initialMode: 'login' | 'register' =
    forcedMode || (query.get('mode') === 'register' ? 'register' : 'login');
  const initialRole: 'teacher' | 'student' = query.get('role') === 'teacher' ? 'teacher' : 'student';

  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [role, setRole] = useState<'teacher' | 'student'>(initialRole);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [paymentPlan, setPaymentPlan] = useState<PaymentPlanType>('bundle');

  const [directory, setDirectory] = useState<RegistrationTeacherOption[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [pendingConfirmationWa, setPendingConfirmationWa] = useState<{
    teacherName: string;
    teacherWhatsApp: string | null;
    groupName: string;
    message: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    if (forcedMode) setMode(forcedMode);
    else if (query.get('mode') === 'register') setMode('register');
    else if (query.get('mode') === 'login') setMode('login');
    const qRole = query.get('role');
    if (qRole === 'teacher' || qRole === 'student') setRole(qRole);
  }, [forcedMode, query]);

  useEffect(() => {
    if (!loading && user && profile) {
      navigate(getPostAuthPath(profile), true);
    }
  }, [getPostAuthPath, loading, profile, user]);

  useEffect(() => {
    if (!isConfigured || !supabase || mode !== 'register') return;
    let active = true;
    setDirectoryLoading(true);
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('get_registration_directory');
        if (!active) return;
        if (!error && Array.isArray(data)) {
          const list = (data as RegistrationTeacherOption[]).map((t) => ({
            ...t,
            groups: Array.isArray(t.groups) ? t.groups : []
          }));
          setDirectory(list);
        }
      } finally {
        if (active) setDirectoryLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [isConfigured, mode]);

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
    const teacher = directory.find((t) => t.teacher_id === tid);
    const firstOpen = teacher?.groups?.find((g) => !g.is_full && g.is_open_for_join !== false);
    setSelectedGroupId(firstOpen?.id || teacher?.groups?.[0]?.id || '');
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setGoogleSubmitting(true);
    const res = await signInWithGoogle('/auth');
    setGoogleSubmitting(false);
    if (res.error) setErrorMsg(res.error);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    setPendingConfirmationWa(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('أدخل بريداً إلكترونياً صحيحاً.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.');
      return;
    }

    if (mode === 'register') {
      if (fullName.trim().length < 2) {
        setErrorMsg('أدخل الاسم الكامل (حرفان على الأقل).');
        return;
      }

      if (role === 'teacher') {
        if (!isValidWhatsAppPhone(whatsappPhone)) {
          setErrorMsg('أدخل رقم واتساب صحيحاً للمعلم (10 إلى 15 رقماً، مثل 01012345678).');
          return;
        }
      } else {
        if (!selectedTeacherId || !selectedGroupId) {
          setErrorMsg('يرجى اختيار المعلم والمجموعة الدراسية التي ترغب بالانضمام إليها.');
          return;
        }
        if (selectedGroup?.is_open_for_join === false) {
          setErrorMsg('التسجيل في هذه المجموعة مغلق حالياً من قِبل المعلم. اختر مجموعة أخرى.');
          return;
        }
        if (selectedGroup?.is_full) {
          setErrorMsg('اكتمل العدد الأقصى للطلاب في هذه المجموعة. اختر مجموعة أخرى.');
          return;
        }
        if (whatsappPhone.trim() && !isValidWhatsAppPhone(whatsappPhone)) {
          setErrorMsg('صيغة رقم الواتساب غير صحيحة.');
          return;
        }
      }

      setSubmitting(true);
      const res = await signUp({
        email: cleanEmail,
        password,
        fullName: fullName.trim(),
        role,
        whatsappPhone: whatsappPhone.trim() || null,
        requestedTeacherId: role === 'student' ? selectedTeacherId : null,
        requestedGroupId: role === 'student' ? selectedGroupId : null,
        paymentPlan: role === 'student' ? paymentPlan : undefined
      });
      setSubmitting(false);

      if (res.error) {
        setErrorMsg(res.error);
        return;
      }

      if (res.needsEmailConfirmation) {
        const effectiveAuto = Boolean(selectedGroup?.auto_approve ?? selectedTeacher?.auto_approve_students);
        if (role === 'student' && selectedTeacher && selectedGroup && !effectiveAuto) {
          const msg = buildTeacherWhatsAppMessage({
            teacherName: selectedTeacher.full_name,
            studentName: fullName.trim(),
            studentEmail: cleanEmail,
            groupName: selectedGroup.name
          });
          setPendingConfirmationWa({
            teacherName: selectedTeacher.full_name,
            teacherWhatsApp: selectedTeacher.whatsapp_phone,
            groupName: selectedGroup.name,
            message: msg,
            url: buildWhatsAppUrl(selectedTeacher.whatsapp_phone, msg)
          });
        }
        setInfoMsg('تم إنشاء حسابك بنجاح! تفقد بريدك الإلكتروني لتأكيد الحساب ثم سجّل الدخول.');
        setMode('login');
        return;
      }

      navigate(getPostAuthPath(res.profile), true);
    } else {
      setSubmitting(true);
      const res = await signIn({ email: cleanEmail, password });
      setSubmitting(false);
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      navigate(getPostAuthPath(res.profile), true);
    }
  };

  const normalizedPreview = normalizeWhatsApp(whatsappPhone);

  return (
    <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#070B16] px-4 py-12 text-[#EEF2FF]">
      <div className="mx-auto max-w-md">
        <div className="rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C] p-6 sm:p-7 shadow-[0_24px_64px_-18px_rgba(3,9,28,0.88)]">
          <div className="mb-6 text-center space-y-2">
            <div className="flex justify-center">
              <BrandLogo size="md" showWordmark={false} />
            </div>
            <h1 className="text-2xl font-extrabold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              {mode === 'login' ? 'أهلاً بعودتك إلى Nagy Space' : 'انضم إلى منصة Nagy Space'}
            </h1>
            <p className="text-sm text-[#93A4C8]">
              {mode === 'login'
                ? 'ادخل إلى مجموعاتك وحصصك المباشرة على السبورة التفاعلية'
                : 'اختر دورك التعليمي وابدأ رحلتك التفاعلية في Nagy Space'}
            </p>
          </div>

          {!isConfigured && (
            <div className="mb-5 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-3.5 text-xs leading-relaxed text-[#FBBF24]">
              لم يتم ضبط مفاتيح Supabase في ملف البيئة بعد (<span dir="ltr" className="font-mono">SUPABASE_URL</span>). يمكنك تجربة{' '}
              <HashLink to="/room/local" className="underline font-bold text-[#EEF2FF]">
                السبورة الحرة المحلية
              </HashLink>{' '}
              فوراً بدون تسجيل دخول.
            </div>
          )}

          {/* Segmented Tabs */}
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-[#070B16] p-1 border border-[#94B3FF]/10">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg('');
              }}
              className={`h-10 rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer ${
                mode === 'login' ? 'bg-[#2D7DFF] text-white shadow' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
              }`}
            >
              تسجيل الدخول
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg('');
              }}
              className={`h-10 rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer ${
                mode === 'register' ? 'bg-[#2D7DFF] text-white shadow' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
              }`}
            >
              إنشاء حساب
            </button>
          </div>

          {errorMsg && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 p-3 text-xs text-[#ff7b7b]">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#5fd4a0]/30 bg-[#5fd4a0]/10 p-3 text-xs text-[#5fd4a0]">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {pendingConfirmationWa && (
            <div className="mb-4 rounded-xl border border-[#5fd4a0]/30 bg-[#5fd4a0]/10 p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-[#5fd4a0]">
                تأكيد طلب الانضمام مع أ. {pendingConfirmationWa.teacherName} ({pendingConfirmationWa.groupName})
              </div>
              <div className="flex flex-wrap gap-2">
                {pendingConfirmationWa.url && (
                  <a
                    href={pendingConfirmationWa.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#25D366] px-3 text-xs font-bold text-[#062413] no-underline"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    <span>إرسال رسالة واتساب للمعلم</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void copyToClipboard(pendingConfirmationWa.message, 'تم نسخ نص الرسالة')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-[#1f2331] px-3 text-xs font-semibold text-[#e7e9f0] cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5 text-[#7aa2ff]" />
                  <span>نسخ الرسالة</span>
                </button>
              </div>
            </div>
          )}

          {/* Google OAuth Button */}
          <button
            type="button"
            disabled={googleSubmitting || !isConfigured}
            onClick={() => void handleGoogleSignIn()}
            className="mb-4 inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-xl border border-white/15 bg-[#0f1117] px-4 text-xs font-bold text-[#e7e9f0] hover:border-[#7aa2ff]/50 hover:bg-[#1a1f2d] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <GoogleMark />
            <span>{googleSubmitting ? 'جارٍ التحويل إلى Google…' : 'المتابعة باستخدام Google'}</span>
          </button>

          <div className="relative mb-4 flex items-center justify-center">
            <div className="h-px w-full bg-white/[0.08]" />
            <span className="bg-[#161922] px-3 text-[11px] text-[#5b6378] whitespace-nowrap">أو بالبريد الإلكتروني</span>
            <div className="h-px w-full bg-white/[0.08]" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <span className="mb-2 block text-xs font-semibold text-[#8b93a7]">نوع الحساب</span>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRole('teacher');
                        setErrorMsg('');
                      }}
                      className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-center transition-colors cursor-pointer ${
                        role === 'teacher'
                          ? 'border-[#7aa2ff] bg-[#7aa2ff]/12 text-[#e7e9f0]'
                          : 'border-white/10 bg-[#0f1117] text-[#8b93a7] hover:border-white/20'
                      }`}
                    >
                      <GraduationCap className={`h-5 w-5 ${role === 'teacher' ? 'text-[#7aa2ff]' : 'text-[#8b93a7]'}`} />
                      <span className="text-xs font-bold">معلم</span>
                      <span className="text-[11px] text-[#5b6378]">إنشاء الحصص والمجموعات</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRole('student');
                        setErrorMsg('');
                      }}
                      className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-center transition-colors cursor-pointer ${
                        role === 'student'
                          ? 'border-[#7aa2ff] bg-[#7aa2ff]/12 text-[#e7e9f0]'
                          : 'border-white/10 bg-[#0f1117] text-[#8b93a7] hover:border-white/20'
                      }`}
                    >
                      <Users className={`h-5 w-5 ${role === 'student' ? 'text-[#7aa2ff]' : 'text-[#8b93a7]'}`} />
                      <span className="text-xs font-bold">طالب</span>
                      <span className="text-[11px] text-[#5b6378]">الانضمام للفصول والمشاركة</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-name" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                    الاسم الكامل
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                    <input
                      id="auth-name"
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="مثال: أ. أحمد ناجي"
                      className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                    />
                  </div>
                </div>

                {role === 'teacher' ? (
                  <>
                    <div>
                      <label htmlFor="auth-wa-teacher" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                        رقم الواتساب (مطلوب لاستقبال طلبات الطلاب)
                      </label>
                      <div className="relative">
                        <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                        <input
                          id="auth-wa-teacher"
                          type="tel"
                          dir="ltr"
                          value={whatsappPhone}
                          onChange={(e) => setWhatsappPhone(e.target.value)}
                          placeholder="01012345678 أو 201012345678"
                          className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                        />
                      </div>
                      {normalizedPreview && (
                        <div className="mt-1 text-[11px] text-[#5fd4a0]" dir="ltr">
                          رابط الواتساب: wa.me/{normalizedPreview}
                        </div>
                      )}
                    </div>
                    <div className="rounded-xl border border-[#f2c25b]/25 bg-[#f2c25b]/10 p-3 text-xs leading-relaxed text-[#f2c25b]">
                      حساب المعلم الجديد يخضع لمراجعة إدارة المنصة قبل التفعيل الكامل.
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label htmlFor="auth-teacher" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                        اختر المعلم
                      </label>
                      <select
                        id="auth-teacher"
                        disabled={directoryLoading}
                        value={selectedTeacherId}
                        onChange={(e) => handleTeacherChange(e.target.value)}
                        className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
                      >
                        <option value="">
                          {directoryLoading
                            ? 'جارٍ تحميل قائمة المعلمين…'
                            : directory.length === 0
                            ? 'لا يوجد معلمون متاحون حالياً'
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
                      <label htmlFor="auth-group" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                        اختر المجموعة الدراسية
                      </label>
                      <select
                        id="auth-group"
                        disabled={!selectedTeacherId || availableGroups.length === 0}
                        value={selectedGroupId}
                        onChange={(e) => setSelectedGroupId(e.target.value)}
                        className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none disabled:opacity-50"
                      >
                        <option value="">
                          {!selectedTeacherId
                            ? 'اختر المعلم أولاً'
                            : availableGroups.length === 0
                            ? 'لا توجد مجموعات لهذا المعلم بعد'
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
                          {formatGroupScheduleSlots(selectedGroup) && (
                            <div className="text-[#c5cce0]">
                              المواعيد: {formatGroupScheduleSlots(selectedGroup)}
                            </div>
                          )}
                          {pricingText && (
                            <div className="text-[#f2c25b] font-semibold">{pricingText}</div>
                          )}
                          {modes.showPaymentChoice && (
                            <div className="space-y-1.5 border-t border-white/[0.06] pt-2">
                              <div className="text-[11px] font-bold text-[#c5cce0]">
                                طريقة الدفع المناسبة لك عند الاشتراك:
                              </div>
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {modes.allowBundle && (
                                  <button
                                    type="button"
                                    onClick={() => setPaymentPlan('bundle')}
                                    className={`flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-right transition-colors cursor-pointer ${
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
                                    className={`flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-right transition-colors cursor-pointer ${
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
                        className={`rounded-xl border p-3 text-xs leading-relaxed ${
                          (selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                            ? 'border-[#5fd4a0]/30 bg-[#5fd4a0]/10 text-[#5fd4a0]'
                            : 'border-[#f2c25b]/30 bg-[#f2c25b]/10 text-[#f2c25b]'
                        }`}
                      >
                        {(selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                          ? 'القبول التلقائي مفعّل لهذه المجموعة — سيتم تفعيل حسابك ودخولك مباشرة.'
                          : 'الانضمام يخضع لمراجعة المعلم يدوياً — بعد التسجيل يمكنك إرسال رسالة تأكيد على واتساب للمعلم.'}
                      </div>
                    )}

                    <div>
                      <label htmlFor="auth-wa-student" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                        رقم الواتساب (اختياري للتواصل)
                      </label>
                      <div className="relative">
                        <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                        <input
                          id="auth-wa-student"
                          type="tel"
                          dir="ltr"
                          value={whatsappPhone}
                          onChange={(e) => setWhatsappPhone(e.target.value)}
                          placeholder="01012345678"
                          className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                        />
                      </div>
                    </div>
                  </>
                )}
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                البريد الإلكتروني
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                <input
                  id="auth-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="auth-pass" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                كلمة المرور
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                <input
                  id="auth-pass"
                  type="password"
                  dir="ltr"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || !isConfigured}
              className="mt-2 h-11 w-full rounded-xl bg-[#2D7DFF] text-sm font-bold text-white shadow-[0_8px_22px_-6px_rgba(45,125,255,0.6)] hover:bg-[#4D8DFF] disabled:opacity-50 transition-colors duration-150 cursor-pointer"
            >
              {submitting
                ? 'جارٍ المعالجة…'
                : mode === 'login'
                ? 'تسجيل الدخول'
                : 'إنشاء الحساب'}
            </button>
          </form>

          <div className="mt-6 border-t border-[#94B3FF]/[0.1] pt-4 text-center">
            <HashLink to="/room/local" className="text-xs font-semibold text-[#93A4C8] hover:text-[#4D8DFF] no-underline">
              متابعة مباشرة إلى السبورة الحرة المحلية بدون تسجيل ←
            </HashLink>
          </div>
        </div>
      </div>
    </main>
  );
};
