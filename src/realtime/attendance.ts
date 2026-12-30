import {
  getAuthenticatedSession,
  normalizeSupabaseKey,
  normalizeSupabaseUrl,
  supabase
} from '../lib/supabase.js';

export interface AttendanceTrackerOptions {
  sessionId: string;
  userId: string;
  participantId: string | null;
  role: 'teacher' | 'student';
  initialTotalSeconds?: number;
}

export interface AttendanceTrackerHandle {
  flushNow: (markLeft?: boolean) => Promise<void>;
  destroy: () => void;
}

export function startAttendanceTracker(opts: AttendanceTrackerOptions): AttendanceTrackerHandle {
  let totalSeconds = Math.max(0, Number(opts.initialTotalSeconds || 0));
  let lastTickAt = Date.now();
  let destroyed = false;
  let cachedAccessToken = '';

  const supabaseUrl = normalizeSupabaseUrl(import.meta.env.SUPABASE_URL);
  const supabaseAnonKey = normalizeSupabaseKey(import.meta.env.SUPABASE_ANON_KEY);

  // Keep fresh JWT cached synchronously so visibilitychange/pagehide unload handlers can send authenticated PATCH immediately
  const refreshTokenCache = () => {
    void getAuthenticatedSession()
      .then((s) => {
        if (!destroyed && s?.access_token) cachedAccessToken = s.access_token;
      })
      .catch(() => {});
  };
  refreshTokenCache();

  // Clear stale left_at upon re-entering
  if (supabase && opts.role === 'student' && opts.participantId) {
    void supabase
      .from('session_participants')
      .update({ left_at: null })
      .eq('id', opts.participantId);
  }

  function advanceElapsed(): number {
    const now = Date.now();
    const delta = Math.max(0, Math.round((now - lastTickAt) / 1000));
    lastTickAt = now;
    if (delta > 0) {
      totalSeconds += delta;
    }
    return totalSeconds;
  }

  async function flushAsync(markLeft = false): Promise<void> {
    if (destroyed || !supabase || opts.role !== 'student' || !opts.participantId) return;
    const nextTotal = advanceElapsed();
    const patch: Record<string, any> = { total_seconds: nextTotal };
    if (markLeft) {
      patch.left_at = new Date().toISOString();
    }
    try {
      await supabase
        .from('session_participants')
        .update(patch)
        .eq('id', opts.participantId);
    } catch {
      // Ignore transient offline updates
    }
  }

  function flushOnUnload(markLeft = true): void {
    if (destroyed || opts.role !== 'student' || !opts.participantId) return;
    if (!supabaseUrl || !supabaseAnonKey || !cachedAccessToken) return;

    const nextTotal = advanceElapsed();
    const body = JSON.stringify({
      total_seconds: nextTotal,
      ...(markLeft ? { left_at: new Date().toISOString() } : {})
    });
    const endpoint = `${supabaseUrl}/rest/v1/session_participants?id=eq.${encodeURIComponent(opts.participantId)}`;

    try {
      void fetch(endpoint, {
        method: 'PATCH',
        keepalive: true,
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${cachedAccessToken}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal'
        },
        body
      }).catch(() => {});
    } catch {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        try {
          const blob = new Blob([body], { type: 'application/json' });
          navigator.sendBeacon(endpoint, blob);
        } catch {}
      }
    }
  }

  // Heartbeat every 30 seconds
  const heartbeatTimer = setInterval(() => {
    refreshTokenCache();
    void flushAsync(false);
  }, 30_000);

  const onVisibilityChange = () => {
    if (destroyed) return;
    if (document.visibilityState === 'hidden') {
      flushOnUnload(true);
    } else if (document.visibilityState === 'visible') {
      lastTickAt = Date.now();
      refreshTokenCache();
      if (supabase && opts.role === 'student' && opts.participantId) {
        void supabase
          .from('session_participants')
          .update({ left_at: null })
          .eq('id', opts.participantId);
      }
    }
  };

  const onPageHide = () => {
    flushOnUnload(true);
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onPageHide);

  return {
    flushNow: (markLeft = false) => flushAsync(markLeft),
    destroy() {
      if (destroyed) return;
      flushOnUnload(true);
      destroyed = true;
      clearInterval(heartbeatTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
    }
  };
}
