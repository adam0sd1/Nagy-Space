import React, { useEffect, useState } from 'react';

export interface RouteState {
  pathname: string;
  query: URLSearchParams;
  hash: string;
}

export function parseHash(rawHash = window.location.hash): RouteState {
  // Public legal pages must also work as real URLs (e.g. /privacy for
  // Google OAuth), not only as hash routes (#/privacy).
  if (!rawHash && window.location.pathname.replace(/\/+$/, '') === '/privacy') {
    return { pathname: '/privacy', query: new URLSearchParams(window.location.search), hash: '/privacy' };
  }
  const stripped = rawHash.replace(/^#/, '') || '/';
  const normalized = stripped.startsWith('/') ? stripped : '/' + stripped;
  const qIdx = normalized.indexOf('?');
  const pathnameRaw = qIdx >= 0 ? normalized.slice(0, qIdx) : normalized;
  const searchRaw = qIdx >= 0 ? normalized.slice(qIdx + 1) : '';
  const pathname = pathnameRaw.length > 1 ? pathnameRaw.replace(/\/+$/, '') : pathnameRaw || '/';
  return {
    pathname,
    query: new URLSearchParams(searchRaw),
    hash: normalized
  };
}

export function navigate(to: string, replace = false): void {
  const clean = to.startsWith('#') ? to.slice(1) : to;
  const target = clean.startsWith('/') ? clean : '/' + clean;
  if (replace) {
    const url = new URL(window.location.href);
    url.hash = '#' + target;
    window.history.replaceState(null, '', url.toString());
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    if (window.location.hash === '#' + target) return;
    window.location.hash = '#' + target;
  }
}

export type AppRole = 'admin' | 'teacher' | 'student';

export function dashboardPathForRole(role: AppRole): string {
  if (role === 'admin') return '/admin';
  if (role === 'teacher') return '/teacher';
  return '/student';
}

/**
 * A post-login redirect is only honoured when the signed-in role may actually
 * open that page. Without this, logging out of e.g. /admin could leave
 * #/auth?redirect=/admin behind and dump the next (non-admin) login on the
 * admin-denied screen.
 */
export function isRedirectAllowedForRole(redirect: string, role: AppRole): boolean {
  if (!redirect.startsWith('/') || redirect.startsWith('//')) return false;
  const pathname = redirect.split('?')[0].split('#')[0] || '/';
  if (pathname === '/') return true;
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return role === 'admin';
  if (pathname === '/teacher' || pathname.startsWith('/teacher/')) return role === 'teacher';
  if (pathname === '/student' || pathname.startsWith('/student/')) return role === 'student';
  if (pathname === '/room/local') return true;
  if (pathname.startsWith('/room/') || pathname === '/join' || pathname.startsWith('/join/')) {
    return role === 'teacher' || role === 'student';
  }
  if (pathname === '/account' || pathname === '/settings' || pathname === '/pending') return true;
  return false;
}

export function sanitizeRedirectForRole(redirect: string, role: AppRole): string {
  return isRedirectAllowedForRole(redirect, role) ? redirect : dashboardPathForRole(role);
}

/** Students may enter/wait only from 15 minutes before the scheduled start. */
export const SESSION_ENTRY_EARLY_MS = 15 * 60 * 1000;

export interface EarlySessionEntry {
  scheduledAtMs: number;
  opensAtMs: number;
}

/**
 * Returns gate info when entry is still too early, or null when entry is
 * allowed: live classes are always allowed (teacher may start early), ended
 * classes fall through to the ended flow, and a missing/invalid scheduled_at
 * cannot be gated. Callers must not apply this to teachers.
 */
export function getEarlySessionEntry(
  status: string | null | undefined,
  scheduledAt: string | null | undefined,
  nowMs: number = Date.now()
): EarlySessionEntry | null {
  if (status === 'live' || status === 'ended' || !scheduledAt) return null;
  const scheduledAtMs = new Date(scheduledAt).getTime();
  if (!Number.isFinite(scheduledAtMs)) return null;
  const opensAtMs = scheduledAtMs - SESSION_ENTRY_EARLY_MS;
  return nowMs < opensAtMs ? { scheduledAtMs, opensAtMs } : null;
}

export function formatArabicSessionDateTime(ms: number): string {
  return new Date(ms).toLocaleString('ar-EG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

export function formatArabicCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (days > 0) return `${days} يوم و${hours} ساعة و${minutes} دقيقة`;
  if (hours > 0) return `${hours} ساعة و${minutes} دقيقة و${seconds} ثانية`;
  if (minutes > 0) return `${minutes} دقيقة و${seconds} ثانية`;
  return `${seconds} ثانية`;
}

export function matchRoomPath(pathname: string): string | null {
  const m = /^\/room\/([^/]+)$/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

export function matchJoinPath(pathname: string): string | null {
  const m = /^\/join\/([^/]+)$/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

export function useRouter(): RouteState {
  const [route, setRoute] = useState<RouteState>(() => parseHash());

  useEffect(() => {
    if (!window.location.hash && window.location.pathname.replace(/\/+$/, '') !== '/privacy') {
      window.history.replaceState(null, '', '#/'.replace(/^/, ''));
    }
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  return route;
}

export const HashLink: React.FC<
  React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }
> = ({ to, onClick, children, ...rest }) => {
  const href = '#' + (to.startsWith('/') ? to : '/' + to);
  return (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          navigate(to);
        }
      }}
    >
      {children}
    </a>
  );
};
