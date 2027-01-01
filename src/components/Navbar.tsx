import React, { useState } from 'react';
import { LogOut, Menu, User as UserIcon, X } from 'lucide-react';
import { HashLink, navigate, useRouter } from '../router';
import { useAuth } from '../state/auth';
import { BrandLogo } from './BrandLogo';

export const Navbar: React.FC = () => {
  const { pathname } = useRouter();
  const { user, profile, signOut } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const dashboardLink = user
    ? profile?.account_status && profile.account_status !== 'approved'
      ? [{ to: '/pending', label: 'حالة الحساب', match: pathname === '/pending' }]
      : profile?.role === 'admin'
      ? [{ to: '/admin', label: 'الإدارة', match: pathname === '/admin' }]
      : profile?.role === 'teacher'
      ? [{ to: '/teacher', label: 'مساحة المعلم', match: pathname === '/teacher' }]
      : [{ to: '/student', label: 'مساحتي', match: pathname === '/student' }]
    : [];

  const navLinks = [
    { to: '/', label: 'الرئيسية', match: pathname === '/' },
    ...dashboardLink,
    { to: '/room/local', label: 'جرّب السبورة', match: pathname.startsWith('/room') },
    { to: '/settings', label: 'الإعدادات', match: pathname === '/settings' },
    ...(user ? [{ to: '/account', label: 'حسابي', match: pathname === '/account' }] : [])
  ];

  // Navigate home (replace, no redirect param) before signing out, so a
  // restricted page's guard cannot bounce to #/auth?redirect=/admin etc.
  const handleSignOut = async () => {
    setMobileOpen(false);
    navigate('/', true);
    await signOut();
  };

  const roleText =
    profile?.role === 'admin' ? 'مدير المنصة' : profile?.role === 'teacher' ? 'معلم' : 'طالب';
  const displayName = profile?.full_name || user?.email?.split('@')[0] || '';

  return (
    <header
      dir="rtl"
      className="sticky top-0 z-40 border-b border-[#38BDF8]/[0.11] bg-[#050A18]/90 backdrop-blur-md"
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:gap-8">
        {/* Zone 1: Brand Logo + Single-line Name */}
        <HashLink
          to="/"
          className="flex items-center whitespace-nowrap shrink-0 text-[#F4F7FF] no-underline transition-opacity duration-150 hover:opacity-90"
        >
          <BrandLogo size="sm" showWordmark showSubtitle={false} />
        </HashLink>

        {/* Zone 2: Clean Single-Line Nav Links */}
        <nav aria-label="التنقل الرئيسي" className="hidden md:flex items-center gap-4 lg:gap-7">
          {navLinks.map((item) => (
            <HashLink
              key={item.to}
              to={item.to}
              className={`relative py-1.5 whitespace-nowrap shrink-0 text-sm font-semibold transition-colors duration-150 no-underline ${
                item.match
                  ? 'text-[#2E7CF6]'
                  : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              <span>{item.label}</span>
              <span
                aria-hidden="true"
                className={`absolute inset-x-0 -bottom-0.5 h-[2px] rounded-full transition-opacity duration-150 ${
                  item.match ? 'bg-[#2E7CF6] opacity-100' : 'bg-[#2E7CF6]/40 opacity-0'
                }`}
              />
            </HashLink>
          ))}
        </nav>

        {/* Zone 3: Single Primary CTA or Account Action */}
        <div className="hidden md:flex items-center gap-3 shrink-0">
          {user ? (
            <>
              <HashLink
                to="/account"
                className="flex min-h-[44px] items-center gap-2 text-sm text-[#F4F7FF] hover:text-[#38BDF8] transition-colors duration-150 no-underline whitespace-nowrap shrink-0"
              >
                {profile?.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt={displayName}
                    className="h-8 w-8 rounded-lg object-cover border border-[#38BDF8]/20"
                  />
                ) : (
                  <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#0A1226] border border-[#38BDF8]/20 text-[#2E7CF6]">
                    <UserIcon className="h-4 w-4" />
                  </span>
                )}
                <span className="font-bold">{displayName}</span>
                <span className="text-xs text-[#A8B6D8]">· {roleText}</span>
              </HashLink>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#38BDF8]/20 bg-[#0A1226] px-3.5 text-sm font-semibold text-[#F4F7FF] hover:bg-[#101B36] transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5 text-[#A8B6D8]" />
                <span>خروج</span>
              </button>
            </>
          ) : (
            <>
              <HashLink
                to="/auth?mode=register"
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#38BDF8]/25 bg-[#0A1226] px-4 text-sm font-bold text-[#F4F7FF] hover:bg-[#101B36] transition-colors duration-150 no-underline whitespace-nowrap shrink-0"
              >
                اعمل حسابك
              </HashLink>
              <HashLink
                to="/auth"
                className="nb-btn-primary inline-flex min-h-[44px] items-center justify-center px-5 text-sm whitespace-nowrap shrink-0 no-underline"
              >
                ادخل حصتك
              </HashLink>
            </>
          )}
        </div>

        {/* Mobile Hamburger */}
        <button
          type="button"
          aria-label={mobileOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
          onClick={() => setMobileOpen((v) => !v)}
          className="md:hidden grid h-11 w-11 place-items-center rounded-xl border border-[#38BDF8]/20 bg-[#0A1226] text-[#F4F7FF] cursor-pointer"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-[#38BDF8]/[0.1] bg-[#0A1226] px-4 py-3 space-y-1.5">
          {navLinks.map((item) => (
            <HashLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileOpen(false)}
              className={`flex min-h-[44px] items-center rounded-xl px-3.5 text-sm font-semibold no-underline transition-colors duration-150 ${
                item.match
                  ? 'bg-[#2E7CF6]/15 text-[#2E7CF6]'
                  : 'text-[#A8B6D8] hover:bg-[#101B36] hover:text-[#F4F7FF]'
              }`}
            >
              {item.label}
            </HashLink>
          ))}
          <div className="pt-2.5 border-t border-[#38BDF8]/[0.08] flex items-center justify-between gap-2">
            {user ? (
              <>
                <span className="text-xs text-[#A8B6D8] truncate">
                  {displayName} · {roleText}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#38BDF8]/20 bg-[#0A1226] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>خروج</span>
                </button>
              </>
            ) : (
              <div className="flex w-full gap-2">
                <HashLink
                  to="/auth?mode=register"
                  onClick={() => setMobileOpen(false)}
                  className="flex min-h-[48px] flex-1 items-center justify-center rounded-xl border border-[#38BDF8]/25 bg-[#050A18] px-4 text-sm font-bold text-[#F4F7FF] no-underline"
                >
                  اعمل حسابك
                </HashLink>
                <HashLink
                  to="/auth"
                  onClick={() => setMobileOpen(false)}
                  className="nb-btn-primary flex min-h-[48px] flex-1 items-center justify-center px-4 text-sm no-underline"
                >
                  ادخل حصتك
                </HashLink>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
