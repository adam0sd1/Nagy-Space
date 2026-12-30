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
      ? [{ to: '/admin', label: 'لوحة الإدارة', match: pathname === '/admin' }]
      : profile?.role === 'teacher'
      ? [{ to: '/teacher', label: 'لوحة المعلم', match: pathname === '/teacher' }]
      : [{ to: '/student', label: 'لوحتي', match: pathname === '/student' }]
    : [];

  const navLinks = [
    { to: '/', label: 'الرئيسية', match: pathname === '/' },
    ...dashboardLink,
    { to: '/room/local', label: 'السبورة الحرة', match: pathname.startsWith('/room') },
    { to: '/settings', label: 'الإعدادات', match: pathname === '/settings' },
    ...(user ? [{ to: '/account', label: 'حسابي', match: pathname === '/account' }] : [])
  ];

  const roleText =
    profile?.role === 'admin' ? 'مدير المنصة' : profile?.role === 'teacher' ? 'معلم' : 'طالب';
  const displayName = profile?.full_name || user?.email?.split('@')[0] || '';

  return (
    <header
      dir="rtl"
      className="sticky top-0 z-40 border-b border-[#94B3FF]/[0.11] bg-[#070B16]/90 backdrop-blur-md"
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6">
        {/* Zone 1: Brand Logo + Single-line Name */}
        <HashLink
          to="/"
          className="flex items-center whitespace-nowrap shrink-0 text-[#EEF2FF] no-underline transition-opacity duration-150 hover:opacity-90"
        >
          <BrandLogo size="sm" showWordmark showSubtitle={false} />
        </HashLink>

        {/* Zone 2: Clean Single-Line Nav Links */}
        <nav aria-label="التنقل الرئيسي" className="hidden md:flex items-center gap-7">
          {navLinks.map((item) => (
            <HashLink
              key={item.to}
              to={item.to}
              className={`relative py-1.5 whitespace-nowrap shrink-0 text-sm font-semibold transition-colors duration-150 no-underline ${
                item.match
                  ? 'text-[#4D8DFF]'
                  : 'text-[#93A4C8] hover:text-[#EEF2FF]'
              }`}
            >
              <span>{item.label}</span>
              <span
                aria-hidden="true"
                className={`absolute inset-x-0 -bottom-0.5 h-[2px] rounded-full transition-opacity duration-150 ${
                  item.match ? 'bg-[#4D8DFF] opacity-100' : 'bg-[#4D8DFF]/40 opacity-0'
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
                className="flex items-center gap-2 text-sm text-[#EEF2FF] hover:text-[#4D8DFF] transition-colors duration-150 no-underline whitespace-nowrap shrink-0"
              >
                {profile?.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt={displayName}
                    className="h-8 w-8 rounded-lg object-cover border border-[#94B3FF]/20"
                  />
                ) : (
                  <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#0F172C] border border-[#94B3FF]/20 text-[#4D8DFF]">
                    <UserIcon className="h-4 w-4" />
                  </span>
                )}
                <span className="font-bold">{displayName}</span>
                <span className="text-xs text-[#93A4C8]">· {roleText}</span>
              </HashLink>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate('/');
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#94B3FF]/20 bg-[#0F172C] px-3 text-xs font-semibold text-[#EEF2FF] hover:bg-[#172340] transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5 text-[#93A4C8]" />
                <span>خروج</span>
              </button>
            </>
          ) : (
            <HashLink
              to="/auth"
              className="inline-flex h-10 items-center justify-center rounded-xl bg-[#2D7DFF] px-5 text-xs font-bold text-white shadow-[0_6px_20px_-6px_rgba(45,125,255,0.65)] hover:bg-[#4D8DFF] transition-colors duration-150 no-underline whitespace-nowrap shrink-0"
            >
              دخول / حساب جديد
            </HashLink>
          )}
        </div>

        {/* Mobile Hamburger */}
        <button
          type="button"
          aria-label={mobileOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
          onClick={() => setMobileOpen((v) => !v)}
          className="md:hidden grid h-11 w-11 place-items-center rounded-xl border border-[#94B3FF]/20 bg-[#0F172C] text-[#EEF2FF] cursor-pointer"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-[#94B3FF]/[0.1] bg-[#0B1224] px-4 py-3 space-y-1.5">
          {navLinks.map((item) => (
            <HashLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileOpen(false)}
              className={`flex min-h-[44px] items-center rounded-xl px-3.5 text-sm font-semibold no-underline transition-colors duration-150 ${
                item.match
                  ? 'bg-[#2D7DFF]/15 text-[#4D8DFF]'
                  : 'text-[#93A4C8] hover:bg-[#15203E] hover:text-[#EEF2FF]'
              }`}
            >
              {item.label}
            </HashLink>
          ))}
          <div className="pt-2.5 border-t border-[#94B3FF]/[0.08] flex items-center justify-between gap-2">
            {user ? (
              <>
                <span className="text-xs text-[#93A4C8] truncate">
                  {displayName} · {roleText}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    setMobileOpen(false);
                    await signOut();
                    navigate('/');
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#94B3FF]/20 bg-[#0F172C] px-4 text-xs font-semibold text-[#EEF2FF] cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>خروج</span>
                </button>
              </>
            ) : (
              <HashLink
                to="/auth"
                onClick={() => setMobileOpen(false)}
                className="flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[#2D7DFF] px-4 text-sm font-bold text-white no-underline"
              >
                دخول / حساب جديد
              </HashLink>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
