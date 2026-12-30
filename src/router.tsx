import React, { useEffect, useState } from 'react';

export interface RouteState {
  pathname: string;
  query: URLSearchParams;
  hash: string;
}

export function parseHash(rawHash = window.location.hash): RouteState {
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
    if (!window.location.hash) {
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
