import React, { useEffect } from 'react';
import { AlertCircle, GraduationCap, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { HashLink, navigate, useRouter } from '../router';
import { useAuth, type UserRole } from '../state/auth';

interface RoleGuardProps {
  requiredRole: UserRole | UserRole[];
  children: React.ReactNode;
}

function getDashboardForRole(role: UserRole): {
  path: string;
  label: string;
  actionLabel: string;
} {
  if (role === 'admin') {
    return {
      path: '/admin',
      label: 'مدير المنصة',
      actionLabel: 'الانتقال إلى لوحة الإدارة'
    };
  }
  if (role === 'teacher') {
    return {
      path: '/teacher',
      label: 'معلم',
      actionLabel: 'الانتقال إلى لوحة المعلم'
    };
  }
  return {
    path: '/student',
    label: 'طالب',
    actionLabel: 'الانتقال إلى لوحة الطالب'
  };
}

function getRequiredRoleLabel(roles: UserRole[]): string {
  if (roles.includes('admin') && roles.length === 1) return 'إدارة المنصة';
  if (roles.includes('teacher') && roles.length === 1) return 'المعلمين';
  if (roles.includes('student') && roles.length === 1) return 'الطلاب';
  return 'المستخدمين المصرح لهم';
}

export const RoleGuard: React.FC<RoleGuardProps> = ({ requiredRole, children }) => {
  const { hash } = useRouter();
  const { isConfigured, loading, user, profile } = useAuth();

  const allowedRoles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];

  useEffect(() => {
    if (!isConfigured || loading) return;
    if (!user) {
      const defaultPath = allowedRoles.includes('admin')
        ? '/admin'
        : allowedRoles.includes('teacher')
        ? '/teacher'
        : '/student';
      const target = hash && hash.startsWith('/') ? hash : defaultPath;
      navigate(`/auth?redirect=${encodeURIComponent(target)}`, true);
      return;
    }
    if (profile && profile.account_status !== 'approved') {
      navigate('/pending', true);
    }
  }, [allowedRoles, hash, isConfigured, loading, profile, user]);

  if (!isConfigured) {
    return (
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#0f1117] px-4 py-12 text-[#e7e9f0]">
        <div className="mx-auto max-w-xl rounded-2xl border border-[#f2c25b]/30 bg-[#161922] p-6 space-y-4">
          <div className="flex items-center gap-3 text-[#f2c25b]">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              إعدادات Supabase مطلوبة
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-[#8b93a7]">
            لتشغيل لوحات الإدارة والمعلم والطالب واستعلامات قاعدة البيانات، أضف متغيري{' '}
            <span dir="ltr" className="font-mono text-[#e7e9f0]">
              SUPABASE_URL
            </span>{' '}
            و{' '}
            <span dir="ltr" className="font-mono text-[#e7e9f0]">
              SUPABASE_ANON_KEY
            </span>{' '}
            في ملف البيئة ونفّذ ملفات{' '}
            <span dir="ltr" className="font-mono text-[#e7e9f0]">
              supabase/schema.sql
            </span>{' '}
            و{' '}
            <span dir="ltr" className="font-mono text-[#e7e9f0]">
              supabase/migration_accounts_workflow.sql
            </span>
            .
          </p>
          <HashLink
            to="/room/local"
            className="inline-flex items-center justify-center rounded-xl bg-[#7aa2ff] px-4 py-2 text-xs font-bold text-[#0b1020] no-underline"
          >
            فتح السبورة الحرة المحلية
          </HashLink>
        </div>
      </main>
    );
  }

  if (loading || !user || !profile || profile.account_status !== 'approved') {
    return (
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#0f1117] px-4 py-10 text-[#e7e9f0] sm:px-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="h-9 w-56 animate-pulse rounded-xl bg-[#161922]" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl border border-white/[0.06] bg-[#161922]" />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-2xl border border-white/[0.06] bg-[#161922]" />
        </div>
      </main>
    );
  }

  if (!allowedRoles.includes(profile.role)) {
    const dest = getDashboardForRole(profile.role);
    return (
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#0f1117] px-4 py-12 text-[#e7e9f0]">
        <div className="mx-auto max-w-lg rounded-2xl border border-[#ff7b7b]/25 bg-[#161922] p-6 space-y-4">
          <div className="flex items-center gap-3 text-[#ff7b7b]">
            <ShieldAlert className="h-5 w-5 shrink-0" />
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              صلاحية الوصول مقيدة
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-[#8b93a7]">
            هذه الصفحة مخصصة لحسابات{' '}
            <strong className="text-[#e7e9f0]">{getRequiredRoleLabel(allowedRoles)}</strong> فقط، بينما حسابك الحالي
            مسجل بدور <strong className="text-[#e7e9f0]">{dest.label}</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <HashLink
              to={dest.path}
              className="inline-flex items-center gap-2 rounded-xl bg-[#7aa2ff] px-4 py-2 text-xs font-bold text-[#0b1020] no-underline whitespace-nowrap shrink-0"
            >
              {profile.role === 'admin' ? (
                <ShieldCheck className="h-4 w-4" />
              ) : profile.role === 'teacher' ? (
                <GraduationCap className="h-4 w-4" />
              ) : (
                <Users className="h-4 w-4" />
              )}
              <span>{dest.actionLabel}</span>
            </HashLink>
            <HashLink
              to="/account"
              className="inline-flex items-center rounded-xl border border-white/10 bg-[#1f2331] px-4 py-2 text-xs font-semibold text-[#e7e9f0] no-underline whitespace-nowrap shrink-0"
            >
              الحساب الشخصي
            </HashLink>
          </div>
        </div>
      </main>
    );
  }

  return <>{children}</>;
};
