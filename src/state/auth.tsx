import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../lib/supabase.js';
import { normalizeWhatsApp } from '../lib/whatsapp';
import { navigate, parseHash } from '../router';
import type { AccountStatus, ProfileRow } from '../types/classroom';

export type UserRole = 'admin' | 'teacher' | 'student';
export type { AccountStatus };

export interface UserProfile extends ProfileRow {}

export interface SignUpArgs {
  email: string;
  password: string;
  fullName: string;
  role: 'teacher' | 'student';
  whatsappPhone?: string | null;
  requestedTeacherId?: string | null;
  requestedGroupId?: string | null;
  requestedGroupCode?: string | null;
  studentNote?: string | null;
  paymentPlan?: 'bundle' | 'per_session' | null;
}

export interface OnboardingResult {
  error: string | null;
  autoApproved?: boolean;
  accountStatus?: AccountStatus;
  teacherName?: string;
  teacherWhatsApp?: string | null;
  groupName?: string;
}

export interface AuthContextValue {
  isConfigured: boolean;
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  signIn: (args: { email: string; password: string }) => Promise<{ error: string | null; profile?: UserProfile | null }>;
  signInWithGoogle: (redirectHashPath?: string) => Promise<{ error: string | null }>;
  signUp: (args: SignUpArgs) => Promise<{
    error: string | null;
    needsEmailConfirmation: boolean;
    profile?: UserProfile | null;
  }>;
  completeOAuthOnboarding: (args: {
    role: 'teacher' | 'student';
    whatsappPhone?: string | null;
    /** Student signup by group code (null/empty = private). Preferred path. */
    groupCode?: string | null;
    teacherId?: string | null;
    groupId?: string | null;
    studentNote?: string | null;
  }) => Promise<OnboardingResult>;
  submitStudentOnboarding: (args: {
    teacherId: string;
    groupId: string;
    whatsappPhone?: string | null;
    studentNote?: string | null;
    paymentPlan?: 'bundle' | 'per_session' | null;
  }) => Promise<OnboardingResult>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  updateProfile: (args: {
    fullName?: string;
    avatarUrl?: string | null;
    whatsappPhone?: string | null;
    autoApproveStudents?: boolean;
  }) => Promise<{ error: string | null }>;
  updatePassword: (newPassword: string) => Promise<{ error: string | null }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function translateSupabaseAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const msg = raw.toLowerCase();
  if (!msg) return 'حدث خطأ غير متوقع أثناء المصادقة.';
  if (msg.includes('invalid login credentials')) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  if (msg.includes('email not confirmed')) return 'يرجى تأكيد بريدك الإلكتروني أولاً قبل تسجيل الدخول.';
  if (msg.includes('user already registered') || msg.includes('already been registered'))
    return 'هذا البريد الإلكتروني مسجل بالفعل.';
  if (msg.includes('password should be at least') || msg.includes('weak_password'))
    return 'كلمة المرور قصيرة جداً — يجب أن لا تقل عن 6 أحرف.';
  if (msg.includes('invalid email') || msg.includes('unable to validate email') || msg.includes('valid email address'))
    return 'صيغة البريد الإلكتروني غير صالحة.';
  if (msg.includes('rate limit') || msg.includes('too many requests'))
    return 'تم إرسال طلبات كثيرة خلال وقت قصير. انتظر قليلاً ثم أعد المحاولة.';
  if (msg.includes('same_password') || msg.includes('different from the old password'))
    return 'كلمة المرور الجديدة يجب أن تختلف عن كلمة المرور الحالية.';
  if (msg.includes('valid whatsapp phone'))
    return 'يرجى إدخال رقم واتساب صحيح بصيغة صالحة.';
  if (msg.includes('full name must be between'))
    return 'الاسم الكامل يجب أن يكون بين حرفين و120 حرفاً.';
  if (msg.includes('only approved platform admins can create'))
    return 'فقط مشرف المنصة المفعّل يمكنه إنشاء الحسابات.';
  if (msg.includes('only approved teachers can create'))
    return 'فقط المعلم المفعّل يمكنه إنشاء حسابات الطلاب.';
  if (msg.includes('admins can only create'))
    return 'يمكن إنشاء حسابات معلمين أو طلاب فقط من الواجهة.';
  if (msg.includes('owner teacher can enroll'))
    return 'يمكنك تسجيل الطالب في مجموعاتك الخاصة فقط.';
  if (msg.includes('selected group not found'))
    return 'المجموعة المختارة غير موجودة.';
  if (msg.includes('teacher and group selection'))
    return 'اكتب كود المجموعة اللي المستر ادّاهولك، أو اختار برايفت.';
  if (msg.includes('group code not found'))
    return 'الكود ده مش صح. راجعه حرف حرف وجرّب تاني، أو سجّل برايفت من غير كود.';
  if (msg.includes('complete_oauth_by_group_code'))
    return 'خدمة التسجيل بالكود لسه بتتظبط، جرّب تاني كمان شوية.';
  if (msg.includes('selected teacher is unavailable'))
    return 'المعلم المختار غير متاح أو لم تتم الموافقة على حسابه بعد.';
  if (msg.includes('maximum student capacity'))
    return 'اكتمل العدد الأقصى للطلاب المسموح به في هذه المجموعة.';
  if (msg.includes('closed for new registrations'))
    return 'التسجيل في هذه المجموعة مغلق حالياً من قِبل المعلم.';
  if (msg.includes('already in use by another account'))
    return 'هذا البريد الإلكتروني مستخدم بالفعل لحساب آخر.';
  if (msg.includes('account is suspended'))
    return 'تم تعليق هذا الحساب من قِبل إدارة المنصة.';
  if (msg.includes('invalid path specified in request url') || msg.includes('invalid supabaseurl'))
    return 'رابط مشروع Supabase غير صالح — تأكد أن قيمة SUPABASE_URL هي الرابط الأساسي للمشروع (مثل https://xxxxx.supabase.co) بدون مسارات إضافية أو علامات تنصيص.';
  if (msg.includes('network') || msg.includes('failed to fetch'))
    return 'تعذر الاتصال بخادم Supabase. تحقق من اتصال الإنترنت وإعدادات البيئة.';
  return raw;
}

function normalizeLoadedProfile(row: any): UserProfile {
  const role: UserRole =
    row?.role === 'admin' ? 'admin' : row?.role === 'teacher' ? 'teacher' : 'student';
  const accountStatus: AccountStatus =
    row?.account_status === 'pending' ||
    row?.account_status === 'rejected' ||
    row?.account_status === 'suspended' ||
    row?.account_status === 'approved'
      ? row.account_status
      : 'approved';

  return {
    id: String(row.id),
    full_name: String(row.full_name || ''),
    email: String(row.email || ''),
    role,
    avatar_url: row.avatar_url || null,
    account_status: accountStatus,
    whatsapp_phone: row.whatsapp_phone || null,
    auto_approve_students: Boolean(row.auto_approve_students),
    rejection_reason: row.rejection_reason || null,
    approved_by: row.approved_by || null,
    approved_at: row.approved_at || null,
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: row.updated_at || undefined
  };
}

function fallbackProfileFromUser(u: User): UserProfile {
  const meta = (u.user_metadata || {}) as Record<string, any>;
  // Never infer admin from user_metadata fallback
  const role: UserRole = meta.role === 'teacher' ? 'teacher' : 'student';
  const fullName =
    String(meta.full_name || meta.name || (u.email ? u.email.split('@')[0] : '')).trim() || 'مستخدم';
  return {
    id: u.id,
    full_name: fullName,
    email: u.email || '',
    role,
    avatar_url: typeof meta.avatar_url === 'string' && meta.avatar_url ? meta.avatar_url : null,
    account_status: 'pending',
    whatsapp_phone: typeof meta.whatsapp_phone === 'string' && meta.whatsapp_phone ? meta.whatsapp_phone : null,
    auto_approve_students: false,
    rejection_reason: null,
    approved_by: null,
    approved_at: null,
    created_at: u.created_at || new Date().toISOString()
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const configured = isSupabaseConfigured();
  const [loading, setLoading] = useState<boolean>(configured);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);

  const loadProfile = useCallback(async (u: User | null): Promise<UserProfile | null> => {
    if (!u || !supabase) {
      setProfile(null);
      return null;
    }
    try {
      const { data, error } = await supabase.from('profiles').select('*').eq('id', u.id).maybeSingle();
      if (!error && data) {
        const normalized = normalizeLoadedProfile(data);
        setProfile(normalized);
        return normalized;
      }
      const fb = fallbackProfileFromUser(u);
      setProfile(fb);
      return fb;
    } catch {
      const fb = fallbackProfileFromUser(u);
      setProfile(fb);
      return fb;
    }
  }, []);

  useEffect(() => {
    if (!configured || !supabase) {
      setLoading(false);
      return;
    }

    let mounted = true;

    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!mounted) return;
        const s = data?.session || null;
        setSession(s);
        setUser(s?.user || null);
        await loadProfile(s?.user || null);
        if (mounted) setLoading(false);
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession || null);
      setUser(nextSession?.user || null);
      void loadProfile(nextSession?.user || null);
    });

    return () => {
      mounted = false;
      sub?.subscription?.unsubscribe();
    };
  }, [configured, loadProfile]);

  const signIn = useCallback(
    async ({ email, password }: { email: string; password: string }) => {
      if (!supabase) return { error: 'خدمة Supabase غير مهيأة في متغيرات البيئة.' };
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      if (error) return { error: translateSupabaseAuthError(error) };
      setSession(data.session || null);
      setUser(data.user || null);
      const loaded = await loadProfile(data.user || null);
      return { error: null, profile: loaded };
    },
    [loadProfile]
  );

  const signInWithGoogle = useCallback(async (redirectHashPath = '/auth') => {
    if (!supabase) return { error: 'خدمة Supabase غير مهيأة في متغيرات البيئة.' };
    const cleanPath = redirectHashPath.startsWith('/') ? redirectHashPath : `/${redirectHashPath}`;
    const redirectTo = `${window.location.origin}${window.location.pathname}#${cleanPath}`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo }
    });
    if (error) return { error: translateSupabaseAuthError(error) };
    return { error: null };
  }, []);

  const signUp = useCallback(
    async ({
      email,
      password,
      fullName,
      role,
      whatsappPhone,
      requestedTeacherId,
      requestedGroupId,
      requestedGroupCode,
      studentNote,
      paymentPlan
    }: SignUpArgs) => {
      if (!supabase) {
        return { error: 'خدمة Supabase غير مهيأة في متغيرات البيئة.', needsEmailConfirmation: false };
      }
      // Strictly disallow 'admin' registration from frontend
      const cleanRole: 'teacher' | 'student' = role === 'teacher' ? 'teacher' : 'student';
      const cleanName = fullName.trim();
      const normPhone = normalizeWhatsApp(whatsappPhone || '');

      const metadata: Record<string, any> = {
        full_name: cleanName,
        role: cleanRole
      };
      if (normPhone) metadata.whatsapp_phone = normPhone;
      if (cleanRole === 'student' && requestedTeacherId) {
        metadata.requested_teacher_id = requestedTeacherId;
      }
      if (cleanRole === 'student' && requestedGroupId) {
        metadata.requested_group_id = requestedGroupId;
      }
      if (cleanRole === 'student' && requestedGroupCode && requestedGroupCode.trim()) {
        metadata.requested_group_code = requestedGroupCode.trim().toUpperCase();
      }
      if (cleanRole === 'student' && studentNote && studentNote.trim()) {
        metadata.student_note = studentNote.trim();
      }
      if (cleanRole === 'student' && paymentPlan) {
        metadata.payment_plan = paymentPlan;
      }

      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: metadata
        }
      });
      if (error) return { error: translateSupabaseAuthError(error), needsEmailConfirmation: false };
      const needsEmailConfirmation = Boolean(data.user && !data.session);
      let loaded: UserProfile | null = null;
      if (data.session) {
        setSession(data.session);
        setUser(data.user || null);
        loaded = await loadProfile(data.user || null);
      }
      return { error: null, needsEmailConfirmation, profile: loaded };
    },
    [loadProfile]
  );

  const completeOAuthOnboarding = useCallback(
    async ({
      role,
      whatsappPhone,
      groupCode,
      teacherId,
      groupId,
      studentNote
    }: {
      role: 'teacher' | 'student';
      whatsappPhone?: string | null;
      groupCode?: string | null;
      teacherId?: string | null;
      groupId?: string | null;
      studentNote?: string | null;
    }): Promise<OnboardingResult> => {
      if (!supabase || !user) return { error: 'يجب تسجيل الدخول أولاً.' };
      const cleanRole = role === 'teacher' ? 'teacher' : 'student';
      const normPhone = normalizeWhatsApp(whatsappPhone || '');

      // Student never picks a teacher: group code (or private) only.
      const useGroupCode = cleanRole === 'student' && groupCode !== undefined;
      const { data, error } = useGroupCode
        ? await supabase.rpc('complete_oauth_by_group_code', {
            p_role: cleanRole,
            p_whatsapp: normPhone || null,
            p_group_code: groupCode?.trim() ? groupCode.trim().toUpperCase() : null,
            p_student_note: studentNote?.trim() || null
          })
        : await supabase.rpc('complete_oauth_role', {
            p_role: cleanRole,
            p_whatsapp: normPhone || null,
            p_teacher_id: cleanRole === 'student' ? teacherId || null : null,
            p_group_id: cleanRole === 'student' ? groupId || null : null,
            p_student_note: studentNote?.trim() || null
          });
      if (error) return { error: translateSupabaseAuthError(error) };

      await loadProfile(user);
      const res = (data || {}) as Record<string, any>;
      return {
        error: null,
        autoApproved: Boolean(res.auto_approved),
        accountStatus: (res.account_status as AccountStatus) || 'pending',
        teacherName: res.teacher_name ? String(res.teacher_name) : undefined,
        teacherWhatsApp: res.teacher_whatsapp ? String(res.teacher_whatsapp) : null,
        groupName: res.group_name ? String(res.group_name) : undefined
      };
    },
    [loadProfile, user]
  );

  const submitStudentOnboarding = useCallback(
    async ({
      teacherId,
      groupId,
      whatsappPhone,
      studentNote,
      paymentPlan
    }: {
      teacherId: string;
      groupId: string;
      whatsappPhone?: string | null;
      studentNote?: string | null;
      paymentPlan?: 'bundle' | 'per_session' | null;
    }): Promise<OnboardingResult> => {
      if (!supabase || !user) return { error: 'يجب تسجيل الدخول أولاً.' };
      const normPhone = normalizeWhatsApp(whatsappPhone || '');
      let { data, error } = await supabase.rpc('submit_student_onboarding', {
        p_teacher_id: teacherId,
        p_group_id: groupId,
        p_whatsapp: normPhone || null,
        p_student_note: studentNote?.trim() || null,
        p_payment_plan: paymentPlan || 'per_session'
      });
      if (error && String(error.message || '').toLowerCase().includes('submit_student_onboarding')) {
        const retry = await supabase.rpc('submit_student_onboarding', {
          p_teacher_id: teacherId,
          p_group_id: groupId,
          p_whatsapp: normPhone || null,
          p_student_note: studentNote?.trim() || null
        });
        data = retry.data;
        error = retry.error;
      }
      if (error) return { error: translateSupabaseAuthError(error) };

      await loadProfile(user);
      const res = (data || {}) as Record<string, any>;
      return {
        error: null,
        autoApproved: Boolean(res.auto_approved),
        accountStatus: (res.account_status as AccountStatus) || 'pending',
        teacherName: res.teacher_name ? String(res.teacher_name) : undefined,
        teacherWhatsApp: res.teacher_whatsapp ? String(res.teacher_whatsapp) : null,
        groupName: res.group_name ? String(res.group_name) : undefined
      };
    },
    [loadProfile, user]
  );

  const signOut = useCallback(async () => {
    // Leave any restricted page BEFORE the session disappears. Otherwise the
    // role guard sees a signed-out user still on e.g. /admin and bounces to
    // #/auth?redirect=/admin, which then hijacks the next login even when
    // that account is not an admin. Also drop any stale redirect param.
    const { pathname, query } = parseHash();
    const onRestrictedPage =
      ['/admin', '/teacher', '/student', '/account', '/pending', '/settings'].includes(pathname) ||
      pathname.startsWith('/room/') ||
      pathname.startsWith('/join');
    if (onRestrictedPage || (pathname.startsWith('/auth') && query.has('redirect'))) {
      navigate('/', true);
    }
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSession(null);
    setUser(null);
    setProfile(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    return await loadProfile(user);
  }, [loadProfile, user]);

  const updateProfile = useCallback(
    async ({
      fullName,
      avatarUrl,
      whatsappPhone,
      autoApproveStudents
    }: {
      fullName?: string;
      avatarUrl?: string | null;
      whatsappPhone?: string | null;
      autoApproveStudents?: boolean;
    }) => {
      if (!supabase || !user) return { error: 'يجب تسجيل الدخول أولاً.' };
      const payload: Record<string, any> = {};

      if (typeof fullName === 'string') {
        const cleanName = fullName.trim();
        if (!cleanName) return { error: 'الاسم الكامل مطلوب.' };
        payload.full_name = cleanName;
      }
      if (avatarUrl !== undefined) {
        payload.avatar_url = avatarUrl && avatarUrl.trim() ? avatarUrl.trim() : null;
      }
      if (whatsappPhone !== undefined) {
        const norm = normalizeWhatsApp(whatsappPhone || '');
        payload.whatsapp_phone = norm || null;
      }
      if (typeof autoApproveStudents === 'boolean') {
        payload.auto_approve_students = autoApproveStudents;
      }

      if (!Object.keys(payload).length) {
        return { error: null };
      }

      const { data, error } = await supabase
        .from('profiles')
        .update(payload)
        .eq('id', user.id)
        .select('*')
        .single();

      if (error) return { error: translateSupabaseAuthError(error) };

      if (payload.full_name !== undefined || payload.avatar_url !== undefined) {
        await supabase.auth.updateUser({
          data: {
            ...(payload.full_name !== undefined ? { full_name: payload.full_name } : {}),
            ...(payload.avatar_url !== undefined ? { avatar_url: payload.avatar_url || '' } : {})
          }
        });
      }

      setProfile(normalizeLoadedProfile(data));
      return { error: null };
    },
    [user]
  );

  const updatePassword = useCallback(
    async (newPassword: string) => {
      if (!supabase || !user) return { error: 'يجب تسجيل الدخول أولاً.' };
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) return { error: translateSupabaseAuthError(error) };
      return { error: null };
    },
    [user]
  );

  return (
    <AuthContext.Provider
      value={{
        isConfigured: configured,
        loading,
        session,
        user,
        profile,
        signIn,
        signInWithGoogle,
        signUp,
        completeOAuthOnboarding,
        submitStudentOnboarding,
        signOut,
        refreshProfile,
        updateProfile,
        updatePassword
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
