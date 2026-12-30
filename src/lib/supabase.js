import { createClient } from '@supabase/supabase-js';

export const BOARD_ASSETS_BUCKET = 'board-assets';

export function normalizeSupabaseKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

export function normalizeSupabaseUrl(raw) {
  let cleaned = normalizeSupabaseKey(raw);
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned) && /^[a-z0-9-]+\.supabase\.(co|in)/i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    const dashMatch = /^\/dashboard\/project\/([a-z0-9]+)/i.exec(parsed.pathname);
    if (parsed.hostname === 'supabase.com' && dashMatch) {
      return `https://${dashMatch[1]}.supabase.co`;
    }
    if (
      /\.supabase\.(co|in)$/i.test(parsed.hostname) ||
      /\/(rest|auth|storage|functions|realtime)\/v1\/?$/i.test(parsed.pathname)
    ) {
      return parsed.origin;
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

const supabaseUrl = normalizeSupabaseUrl(import.meta.env.SUPABASE_URL);
const supabaseAnonKey = normalizeSupabaseKey(import.meta.env.SUPABASE_ANON_KEY);

export function isSupabaseConfigured() {
  return Boolean(
    supabaseUrl &&
      supabaseAnonKey &&
      !supabaseUrl.includes('YOUR_PROJECT_REF') &&
      !supabaseAnonKey.includes('YOUR_SUPABASE_ANON')
  );
}

export const supabase = isSupabaseConfigured()
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
      realtime: {
        params: {
          eventsPerSecond: 20,
        },
      },
    })
  : null;

export function getSupabaseClient() {
  if (!supabase) {
    throw new Error(
      'Supabase client is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in your environment.'
    );
  }
  return supabase;
}

export async function getAuthenticatedSession() {
  const client = getSupabaseClient();
  const { data, error } = await client.auth.getSession();
  if (error) {
    throw error;
  }
  if (!data?.session?.access_token) {
    throw new Error('Authentication required. Please sign in first.');
  }
  return data.session;
}

export async function invokeEdgeFunction(functionName, payload = {}, extraHeaders = {}) {
  const client = getSupabaseClient();
  const session = await getAuthenticatedSession();

  const { data, error } = await client.functions.invoke(functionName, {
    body: payload,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {}),
    },
  });

  if (error) {
    let message = error.message || 'Edge Function request failed';
    if (error.context && typeof error.context.json === 'function') {
      try {
        const errBody = await error.context.json();
        if (errBody && typeof errBody.error === 'string') {
          message = errBody.error;
        }
      } catch {
        // Ignore response parse failure and keep original message
      }
    }
    throw new Error(message);
  }

  return data;
}
