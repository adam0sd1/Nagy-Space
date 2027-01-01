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
import { OrbitShell } from '../components/OrbitShell';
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

const PRIVATE_GROUP_ID = '__private__';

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
  const [forgotMode, setForgotMode] = useState(false);
  const [forgotSubmitting, setForgotSubmitting] = useState(false);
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
    setSelectedGroupId(firstOpen?.id || teacher?.groups?.[0]?.id || PRIVATE_GROUP_ID);
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setGoogleSubmitting(true);
    const res = await signInWithGoogle('/auth');
    setGoogleSubmitting(false);
    if (res.error) setErrorMsg(res.error);
  };

  const handleForgotPassword = async () => {
    setErrorMsg('');
    setInfoMsg('');
    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('اكتب إيميلك الأول يا بطل، وهنبعتلك رابط ترجع بيه حسابك.');
      return;
    }
    if (!supabase) {
      setErrorMsg('الخدمة مش جاهزة دلوقتي، جرّب كمان شوية.');
      return;
    }
    setForgotSubmitting(true);
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${window.location.origin}/#/auth`
    });
    setForgotSubmitting(false);
    if (error) {
      setErrorMsg('مقدرناش نبعت الرابط دلوقتي. راجع إيميلك وجرّب تاني كمان شوية.');
      return;
    }
    setInfoMsg('تمام! لو الإيميل ده مسجل عندنا، هيوصلك رابط تغيّر بيه كلمة السر. بص في الإنبوكس والسبام كمان.');
    setForgotMode(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    setPendingConfirmationWa(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('اكتب بريدك الإلكتروني صح عشان نعرف نوصلك.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('كلمة المرور لازم تكون 6 حروف على الأقل.');
      return;
    }

    if (mode === 'register') {
      if (fullName.trim().length < 2) {
        setErrorMsg('اكتب اسمك الكامل عشان المستر يعرفك.');
        return;
      }

      if (role === 'teacher') {
        if (!isValidWhatsAppPhone(whatsappPhone)) {
          setErrorMsg('اكتب رقم واتساب صحيح (من 10 إلى 15 رقمًا، مثل 01012345678) عشان طلبات طلابك توصلك.');
          return;
        }
      } else {
        if (!selectedTeacherId || !selectedGroupId) {
          setErrorMsg('اختار المستر، وبعدين مجموعة أو برايفت من غير مجموعة.');
          return;
        }
        if (selectedGroup?.is_open_for_join === false) {
          setErrorMsg('المجموعة دي مقفولة دلوقتي. اختار مجموعة تانية وكمّل.');
          return;
        }
        if (selectedGroup?.is_full) {
          setErrorMsg('المجموعة دي اكتملت. اختار مجموعة تانية وكمّل.');
          return;
        }
        if (whatsappPhone.trim() && !isValidWhatsAppPhone(whatsappPhone)) {
          setErrorMsg('رقم الواتساب شكله مش صح، راجعه وجرّب تاني.');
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
        requestedGroupId: role === 'student' && selectedGroupId !== PRIVATE_GROUP_ID ? selectedGroupId : null,
        paymentPlan: role === 'student' && selectedGroupId !== PRIVATE_GROUP_ID ? paymentPlan : undefined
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
        setInfoMsg('تمام! حسابك جاهز تقريبًا — أكّده من إيميلك وارجع ادخل الحصة على طول.');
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
    <OrbitShell className="sm:py-12">
      <img
        src="/scene-user-bg.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 lg:hidden"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#050A18]/70 via-[#050A18]/85 to-[#050A18] lg:hidden"
      />
      <div className="relative mx-auto grid max-w-5xl items-stretch gap-6 lg:grid-cols-[1fr_28rem]">
        <aside className="relative hidden overflow-hidden rounded-3xl border border-[#38BDF8]/15 lg:flex">
          <img
            src="/scene-user-bg.jpg"
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#050A18] via-[#050A18]/55 to-[#050A18]/10"
          />
          <div className="relative flex flex-col justify-end gap-4 p-8">
            <span className="inline-flex w-fit items-center gap-2 rounded-full border border-[#FBBF24]/35 bg-[#050A18]/70 px-3 py-1.5 text-xs font-bold text-[#FBBF24]">
              <span aria-hidden="true" className="nb-live-pulse h-2 w-2 rounded-full bg-[#FBBF24]" />
              فيزياء لايف.. مش تسجيلات وخلاص
            </span>
            <p
              className="text-3xl font-extrabold leading-snug text-[#F4F7FF]"
              style={{ fontFamily: "'Cairo', sans-serif" }}
            >
              مش هتتفرج بس..
              <br />
              هتشارك وتكسب نقاط
            </p>
            <ul className="space-y-2 text-sm leading-relaxed text-[#A8B6D8]">
              <li>لايف مع المستر على سبورة تفاعلية: اسأل وشارك في لحظتها</li>
              <li>كل إجابة صح بنقاط، وكل نقطة بتقرّبك من الصدارة</li>
              <li>واقف في سؤال؟ سيجما (Σ) يرد عليك على طول</li>
            </ul>
          </div>
        </aside>
        <div className="nb-card relative p-6 sm:p-7">
          <div className="mb-6 text-center space-y-2.5">
            <div className="flex justify-center">
              <BrandLogo size="md" showWordmark showSubtitle />
            </div>
            <h1
              className="pt-1 text-2xl font-extrabold text-[#F4F7FF] sm:text-3xl"
              style={{ fontFamily: "'Cairo', sans-serif" }}
            >
              {mode === 'login' ? 'رجعت؟ الحصة مستنياك يا بطل' : 'يلا، مكانك في الحصة مستنيك'}
            </h1>
            <p className="text-sm leading-relaxed text-[#A8B6D8]">
              {mode === 'login'
                ? 'ادخل كمّل من حيث وقفت — نقاطك وترتيبك محفوظين.'
                : 'سجّل في دقيقة، وادخل لايف مع مسترك وصحابك وابدأ تجمّع نقاط.'}
            </p>
          </div>

          {!isConfigured && (
            <div className="mb-5 rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/10 p-3.5 text-sm leading-relaxed text-[#FBBF24]">
              بنظبط حاجة صغيرة في التسجيل، جرّب كمان شوية. لحد ما يرجع، تقدر{' '}
              <HashLink to="/room/local" className="underline font-bold text-[#F4F7FF]">
                تجرّب السبورة بنفسك
              </HashLink>{' '}
              من غير حساب.
            </div>
          )}

          {/* Segmented Tabs */}
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-[#050A18] p-1 border border-[#38BDF8]/10">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg('');
              }}
              className={`min-h-[44px] rounded-lg text-sm font-bold transition-colors duration-150 cursor-pointer ${
                mode === 'login' ? 'bg-[#2E7CF6] text-white shadow' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              عندي حساب
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg('');
              }}
              className={`min-h-[44px] rounded-lg text-sm font-bold transition-colors duration-150 cursor-pointer ${
                mode === 'register' ? 'bg-[#2E7CF6] text-white shadow' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              جديد هنا
            </button>
          </div>

          {errorMsg && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm leading-relaxed text-[#FB7185]">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#34D399]/30 bg-[#34D399]/10 p-3.5 text-sm leading-relaxed text-[#34D399]">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {pendingConfirmationWa && (
            <div className="mb-4 rounded-xl border border-[#34D399]/30 bg-[#34D399]/10 p-3.5 space-y-2.5">
              <div className="text-sm font-bold text-[#34D399]">
                فاضل خطوة واحدة بس: أكّد طلبك مع {pendingConfirmationWa.teacherName} ({pendingConfirmationWa.groupName})
              </div>
              <div className="flex flex-wrap gap-2">
                {pendingConfirmationWa.url && (
                  <a
                    href={pendingConfirmationWa.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#25D366] px-3.5 text-sm font-bold text-[#062413] no-underline"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>أكّد على واتساب دلوقتي</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void copyToClipboard(pendingConfirmationWa.message, 'اتنسخت الرسالة، ابعتها للمستر')}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#101B36] px-3.5 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
                >
                  <Copy className="h-4 w-4 text-[#38BDF8]" />
                  <span>انسخها وابعتها بنفسك</span>
                </button>
              </div>
            </div>
          )}

          {/* Google OAuth Button */}
          <button
            type="button"
            disabled={googleSubmitting || !isConfigured}
            onClick={() => void handleGoogleSignIn()}
            className="mb-4 inline-flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl border border-white/15 bg-[#050A18] px-4 text-sm font-bold text-[#F4F7FF] hover:border-[#38BDF8]/50 hover:bg-[#101B36] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <GoogleMark />
            <span>{googleSubmitting ? 'ثواني، بنودّيك لـ Google…' : 'ادخل بـ Google على طول'}</span>
          </button>

          <div className="relative mb-4 flex items-center justify-center">
            <div className="h-px w-full bg-white/[0.08]" />
            <span className="bg-[#0A1226] px-3 text-xs text-[#A8B6D8] whitespace-nowrap">أو بالإيميل</span>
            <div className="h-px w-full bg-white/[0.08]" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <span className="mb-2 block text-sm font-semibold text-[#A8B6D8]">جاي هنا بصفتك إيه؟</span>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRole('teacher');
                        setErrorMsg('');
                      }}
                      className={`flex min-h-[44px] flex-col items-center gap-1.5 rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                        role === 'teacher'
                          ? 'border-[#38BDF8] bg-[#2E7CF6]/15 text-[#F4F7FF]'
                          : 'border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#38BDF8]/40'
                      }`}
                    >
                      <GraduationCap className={`h-6 w-6 ${role === 'teacher' ? 'text-[#38BDF8]' : 'text-[#A8B6D8]'}`} />
                      <span className="text-sm font-bold">أنا المستر</span>
                      <span className="text-xs leading-relaxed text-[#A8B6D8]">حصص لايف ومجموعات ومتابعة لطلابي لحظة بلحظة</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRole('student');
                        setErrorMsg('');
                      }}
                      className={`flex min-h-[44px] flex-col items-center gap-1.5 rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                        role === 'student'
                          ? 'border-[#FBBF24] bg-[#FBBF24]/10 text-[#F4F7FF]'
                          : 'border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#FBBF24]/40'
                      }`}
                    >
                      <Users className={`h-6 w-6 ${role === 'student' ? 'text-[#FBBF24]' : 'text-[#A8B6D8]'}`} />
                      <span className="text-sm font-bold">أنا الطالب البطل</span>
                      <span className="text-xs leading-relaxed text-[#A8B6D8]">أدخل لايف، أجاوب، أجمّع نقاط وأعدّي صحابي</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-name" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                    اسمك الكامل
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                    <input
                      id="auth-name"
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="مثال: أحمد محمد"
                      className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                    />
                  </div>
                </div>

                {role === 'teacher' ? (
                  <>
                    <div>
                      <label htmlFor="auth-wa-teacher" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                        رقم واتسابك (طلبات طلابك هتوصلك عليه)
                      </label>
                      <div className="relative">
                        <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                        <input
                          id="auth-wa-teacher"
                          type="tel"
                          dir="ltr"
                          value={whatsappPhone}
                          onChange={(e) => setWhatsappPhone(e.target.value)}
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
                      طلبك هيتراجع من الإدارة الأول، وبعد الموافقة تقدر تعمل مجموعاتك وتبدأ حصصك اللايف.
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label htmlFor="auth-teacher" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                        اختر المستر
                      </label>
                      <select
                        id="auth-teacher"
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
                      <label htmlFor="auth-group" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                        اختر مجموعتك
                      </label>
                      <select
                        id="auth-group"
                        disabled={!selectedTeacherId}
                        value={selectedGroupId}
                        onChange={(e) => setSelectedGroupId(e.target.value)}
                        className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none disabled:opacity-50"
                      >
                        <option value="">
                          {!selectedTeacherId ? 'اختر المستر الأول' : '— اختر مجموعتك —'}
                        </option>
                        {selectedTeacherId && (
                          <option value={PRIVATE_GROUP_ID}>
                            برايفت — من غير مجموعة (المستر يعملك مجموعة مخصوص)
                          </option>
                        )}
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
                        <div className="rounded-xl border border-white/[0.08] bg-[#050A18] p-3.5 text-sm leading-relaxed text-[#A8B6D8] space-y-2 nb-tabular">
                          <div>
                            الطلاب المسجلون الآن:{' '}
                            <strong className="text-[#F4F7FF]">
                              {selectedGroup.max_students
                                ? `${selectedGroup.current_students_count ?? 0} من ${selectedGroup.max_students} طالبًا`
                                : `${selectedGroup.current_students_count ?? 0} طالبًا، والعدد مفتوح`}
                            </strong>
                          </div>
                          {formatGroupScheduleSlots(selectedGroup) && (
                            <div className="text-[#C9D6F5]">
                              مواعيد الحصص: {formatGroupScheduleSlots(selectedGroup)}
                            </div>
                          )}
                          {pricingText && (
                            <div className="text-[#FBBF24] font-semibold">{pricingText}</div>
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
                                    className={`flex min-h-[44px] flex-col items-start gap-0.5 rounded-lg border p-3 text-right transition-colors cursor-pointer ${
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
                                    className={`flex min-h-[44px] flex-col items-start gap-0.5 rounded-lg border p-3 text-right transition-colors cursor-pointer ${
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

                    {selectedGroupId === PRIVATE_GROUP_ID && selectedTeacher && (
                      <div className="rounded-xl border border-[#38BDF8]/30 bg-[#2E7CF6]/10 p-3.5 text-sm leading-relaxed text-[#C9D6F5]">
                        هتسجل برايفت من غير مجموعة، والمستر هيعملك مجموعة مخصوص بعد ما يوافق عليك. وتقدر تختار مجموعة بعدين من إعداداتك.
                      </div>
                    )}

                    {selectedTeacher && selectedGroupId !== PRIVATE_GROUP_ID && (
                      <div
                        className={`rounded-xl border p-3.5 text-sm leading-relaxed ${
                          (selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                            ? 'border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399]'
                            : 'border-[#FBBF24]/30 bg-[#FBBF24]/10 text-[#FBBF24]'
                        }`}
                      >
                        {(selectedGroup?.auto_approve ?? selectedTeacher.auto_approve_students)
                          ? 'حلو أوي! هتدخل مجموعتك على طول، من غير ما تستنى موافقة.'
                          : 'طلبك هيروح للمستر يوافق عليه، وبعد ما تسجّل ابعتله تأكيد واتساب عشان يسرّعها.'}
                      </div>
                    )}

                    <div>
                      <label htmlFor="auth-wa-student" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                        رقم واتسابك (اختياري، عشان المستر يوصلك)
                      </label>
                      <div className="relative">
                        <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                        <input
                          id="auth-wa-student"
                          type="tel"
                          dir="ltr"
                          value={whatsappPhone}
                          onChange={(e) => setWhatsappPhone(e.target.value)}
                          placeholder="01012345678"
                          className="nb-tabular h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                        />
                      </div>
                    </div>
                  </>
                )}
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                بريدك الإلكتروني
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                <input
                  id="auth-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="auth-pass" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                كلمة المرور
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                <input
                  id="auth-pass"
                  type="password"
                  dir="ltr"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
            </div>

            {mode === 'login' && (
              <div className="-mt-1 text-left">
                <button
                  type="button"
                  onClick={() => { setForgotMode((v) => !v); setErrorMsg(''); setInfoMsg(''); }}
                  className="min-h-[44px] px-1 text-sm font-bold text-[#38BDF8] hover:text-[#F4F7FF] cursor-pointer"
                >
                  نسيت كلمة السر؟
                </button>
                {forgotMode && (
                  <div className="rounded-xl border border-[#38BDF8]/25 bg-[#050A18] p-3.5 space-y-2.5">
                    <p className="text-sm leading-relaxed text-[#A8B6D8]">
                      ولا يهمك يا بطل. اكتب إيميلك فوق وهنبعتلك رابط تعمل بيه كلمة سر جديدة.
                    </p>
                    <button
                      type="button"
                      disabled={forgotSubmitting}
                      onClick={() => void handleForgotPassword()}
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#2E7CF6] px-4 text-sm font-bold text-white disabled:opacity-50 cursor-pointer"
                    >
                      {forgotSubmitting ? 'بنبعت الرابط…' : 'ابعتلي رابط تغيير كلمة السر'}
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !isConfigured}
              className="nb-btn-primary mt-2 min-h-[52px] w-full text-base disabled:opacity-50 cursor-pointer"
            >
              {submitting
                ? 'ثواني وبنجهّزلك مكانك…'
                : mode === 'login'
                ? 'يلا بينا على الحصة'
                : 'اعمل حسابي وابدأ أكسب نقاط'}
            </button>
          </form>

          <div className="mt-6 border-t border-[#38BDF8]/[0.1] pt-3 text-center">
            <HashLink
              to="/room/local"
              className="inline-flex min-h-[44px] items-center px-2 text-sm font-semibold text-[#A8B6D8] hover:text-[#38BDF8] no-underline"
            >
              مش متأكد لسه؟ جرّب السبورة بنفسك الأول، من غير حساب ←
            </HashLink>
          </div>
        </div>
      </div>
    </OrbitShell>
  );
};
