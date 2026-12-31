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
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#050A18] px-4 py-12 text-[#F4F7FF]">
        <div className="mx-auto max-w-xl rounded-2xl border border-[#FBBF24]/30 bg-[#0A1226] p-6 space-y-4">
          <div className="flex items-center gap-3 text-[#FBBF24]">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              إعدادات Supabase مطلوبة
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-[#A8B6D8]">
            لتشغيل لوحات الإدارة والمعلم والطالب واستعلامات قاعدة البيانات، أضف متغيري{' '}
            <span dir="ltr" className="font-mono text-[#F4F7FF]">
              SUPABASE_URL
            </span>{' '}
            و{' '}
            <span dir="ltr" className="font-mono text-[#F4F7FF]">
              SUPABASE_ANON_KEY
            </span>{' '}
            في ملف البيئة ونفّذ ملفات{' '}
            <span dir="ltr" className="font-mono text-[#F4F7FF]">
              supabase/schema.sql
            </span>{' '}
            و{' '}
            <span dir="ltr" className="font-mono text-[#F4F7FF]">
              supabase/migration_accounts_workflow.sql
            </span>
            .
          </p>
          <HashLink
            to="/room/local"
            className="inline-flex items-center justify-center rounded-xl bg-[#2E7CF6] px-4 py-2 text-xs font-bold text-[#050A18] no-underline"
          >
            فتح السبورة الحرة المحلية
          </HashLink>
        </div>
      </main>
    );
  }

  if (loading || !user || !profile || profile.account_status !== 'approved') {
    return (
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#050A18] px-4 py-10 text-[#F4F7FF] sm:px-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="h-9 w-56 animate-pulse rounded-xl bg-[#0A1226]" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0A1226]" />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0A1226]" />
        </div>
      </main>
    );
  }

  if (!allowedRoles.includes(profile.role)) {
    const dest = getDashboardForRole(profile.role);
    return (
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#050A18] px-4 py-12 text-[#F4F7FF]">
        <div className="mx-auto max-w-lg rounded-2xl border border-[#FB7185]/25 bg-[#0A1226] p-6 space-y-4">
          <div className="flex items-center gap-3 text-[#FB7185]">
            <ShieldAlert className="h-5 w-5 shrink-0" />
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              صلاحية الوصول مقيدة
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-[#A8B6D8]">
            هذه الصفحة مخصصة لحسابات{' '}
            <strong className="text-[#F4F7FF]">{getRequiredRoleLabel(allowedRoles)}</strong> فقط، بينما حسابك الحالي
            مسجل بدور <strong className="text-[#F4F7FF]">{dest.label}</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <HashLink
              to={dest.path}
              className="inline-flex items-center gap-2 rounded-xl bg-[#2E7CF6] px-4 py-2 text-xs font-bold text-[#050A18] no-underline whitespace-nowrap shrink-0"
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
              className="inline-flex items-center rounded-xl border border-white/10 bg-[#101B36] px-4 py-2 text-xs font-semibold text-[#F4F7FF] no-underline whitespace-nowrap shrink-0"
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
