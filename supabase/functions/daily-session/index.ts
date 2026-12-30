import { createClient } from 'npm:@supabase/supabase-js@^2.119.2';

const DAILY_API_BASE = 'https://api.daily.co/v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getAllowedOrigins(): string[] {
  const raw = Deno.env.get('ALLOWED_ORIGINS') ?? '';
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function resolveCorsHeaders(req: Request): { headers: Record<string, string>; originAllowed: boolean } {
  const requestOrigin = req.headers.get('origin') ?? '';
  const allowlist = getAllowedOrigins();

  let allowOriginHeader = '';
  let originAllowed = true;

  if (allowlist.length > 0) {
    if (requestOrigin && allowlist.includes(requestOrigin)) {
      allowOriginHeader = requestOrigin;
    } else if (!requestOrigin) {
      allowOriginHeader = allowlist[0];
    } else {
      originAllowed = false;
    }
  } else if (requestOrigin) {
    allowOriginHeader = requestOrigin;
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };

  if (allowOriginHeader) {
    headers['Access-Control-Allow-Origin'] = allowOriginHeader;
  }

  return { headers, originAllowed };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

function extractRoomNameFromUrl(roomUrl: string): string {
  const parsed = new URL(roomUrl);
  const slug = parsed.pathname.replace(/^\/+/, '').split('/')[0];
  if (!slug) {
    throw new Error('Invalid Daily.co room URL');
  }
  return slug;
}

async function ensureDailyRoom(
  dailyApiKey: string,
  sessionId: string,
  roomCode: string
): Promise<string> {
  const safeCode = roomCode.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'room';
  const roomName = `nb-${sessionId.slice(0, 8)}-${safeCode}`;
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 8; // 8 hours

  const createRes = await fetch(`${DAILY_API_BASE}/rooms`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${dailyApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: roomName,
      privacy: 'private',
      properties: {
        exp,
        enable_screenshare: true,
        enable_chat: false,
        start_audio_off: true,
        start_video_off: true,
      },
    }),
  });

  if (createRes.ok) {
    const created = (await createRes.json()) as { url?: string };
    if (!created.url) {
      throw new Error('Daily.co did not return a room URL.');
    }
    return created.url;
  }

  const errText = await createRes.text();
  // Recover idempotently if room was created concurrently
  if (createRes.status === 400 && /already exists/i.test(errText)) {
    const getRes = await fetch(`${DAILY_API_BASE}/rooms/${encodeURIComponent(roomName)}`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${dailyApiKey}`,
      },
    });
    if (getRes.ok) {
      const existing = (await getRes.json()) as { url?: string };
      if (existing.url) {
        return existing.url;
      }
    }
  }

  throw new Error(`Daily.co room provisioning failed (${createRes.status}): ${errText}`);
}

async function createDailyMeetingToken(params: {
  dailyApiKey: string;
  roomName: string;
  userId: string;
  userName: string;
  isOwner: boolean;
  enableScreenshare: boolean;
}): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 4; // 4 hours

  const tokenRes = await fetch(`${DAILY_API_BASE}/meeting-tokens`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${params.dailyApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {
        room_name: params.roomName,
        user_id: params.userId,
        user_name: params.userName,
        is_owner: params.isOwner,
        enable_screenshare: params.enableScreenshare,
        start_audio_off: !params.isOwner,
        start_video_off: !params.isOwner,
        exp,
      },
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Daily.co meeting-token failed (${tokenRes.status}): ${errText}`);
  }

  const data = (await tokenRes.json()) as { token?: string };
  if (!data.token) {
    throw new Error('Daily.co did not return a meeting token.');
  }
  return data.token;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const { headers: corsHeaders, originAllowed } = resolveCorsHeaders(req);

  if (!originAllowed) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, corsHeaders);
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 204, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, corsHeaders);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase server environment variables are missing.' }, 500, corsHeaders);
    }

    const authHeader = req.headers.get('authorization') ?? '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return jsonResponse({ error: 'Missing Authorization Bearer token.' }, 401, corsHeaders);
    }
    const jwt = authHeader.slice(7).trim();
    if (!jwt) {
      return jsonResponse({ error: 'Empty Authorization token.' }, 401, corsHeaders);
    }

    // Verify caller JWT
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });

    const { data: authData, error: authError } = await userClient.auth.getUser(jwt);
    if (authError || !authData?.user) {
      return jsonResponse({ error: 'Invalid or expired authentication token.' }, 401, corsHeaders);
    }
    const user = authData.user;

    let body: { sessionId?: unknown } = {};
    try {
      body = (await req.json()) as { sessionId?: unknown };
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400, corsHeaders);
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!UUID_RE.test(sessionId)) {
      return jsonResponse({ error: 'Valid sessionId (UUID) is required.' }, 400, corsHeaders);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: sessionRow, error: sessionErr } = await adminClient
      .from('sessions')
      .select('id, teacher_id, group_id, room_code, status, media_provider, daily_room_url')
      .eq('id', sessionId)
      .maybeSingle();

    if (sessionErr) {
      return jsonResponse({ error: `Failed to fetch session: ${sessionErr.message}` }, 500, corsHeaders);
    }
    if (!sessionRow) {
      return jsonResponse({ error: 'Session not found.' }, 404, corsHeaders);
    }
    if (sessionRow.status === 'ended') {
      return jsonResponse({ error: 'Session has already ended.' }, 409, corsHeaders);
    }

    const isOwner = sessionRow.teacher_id === user.id;

    // Fetch participant authorization if not the session teacher
    let participantScreenAllowed = false;
    if (!isOwner) {
      const { data: participant, error: partErr } = await adminClient
        .from('session_participants')
        .select('id, status, screen_allowed')
        .eq('session_id', sessionId)
        .eq('user_id', user.id)
        .maybeSingle();

      if (partErr) {
        return jsonResponse({ error: `Failed to verify participant access: ${partErr.message}` }, 500, corsHeaders);
      }
      if (!participant || participant.status !== 'admitted') {
        return jsonResponse(
          { error: 'Access denied: only the teacher or admitted participants may join media.' },
          403,
          corsHeaders
        );
      }
      participantScreenAllowed = Boolean(participant.screen_allowed);
    }

    // Fetch caller profile name for Daily.co participant display
    const { data: profileRow } = await adminClient
      .from('profiles')
      .select('full_name, email')
      .eq('id', user.id)
      .maybeSingle();

    const userName =
      (profileRow?.full_name && profileRow.full_name.trim()) ||
      profileRow?.email ||
      user.email ||
      (isOwner ? 'Teacher' : 'Student');

    // Compute accurate student count to determine P2P (< 3) vs Daily (>= 3)
    let groupStudentCount = 0;
    if (sessionRow.group_id) {
      const { data: countData, error: countErr } = await adminClient.rpc('get_group_student_count', {
        group_id: sessionRow.group_id,
      });
      if (countErr) {
        return jsonResponse({ error: `Failed to count group students: ${countErr.message}` }, 500, corsHeaders);
      }
      groupStudentCount = typeof countData === 'number' ? countData : Number(countData ?? 0);
    }

    const { count: participantCount, error: partCountErr } = await adminClient
      .from('session_participants')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId)
      .neq('user_id', sessionRow.teacher_id)
      .in('status', ['waiting', 'admitted']);

    if (partCountErr) {
      return jsonResponse({ error: `Failed to count session participants: ${partCountErr.message}` }, 500, corsHeaders);
    }

    const studentsCount = Math.max(groupStudentCount, participantCount ?? 0);

    // Free-tier optimization: use direct WebRTC P2P when < 3 students (no Daily.co quota consumed)
    if (studentsCount < 3) {
      if (sessionRow.media_provider !== 'p2p') {
        await adminClient
          .from('sessions')
          .update({ media_provider: 'p2p' })
          .eq('id', sessionId);
      }

      return jsonResponse(
        {
          provider: 'p2p',
          roomCode: sessionRow.room_code,
          studentsCount,
          isOwner,
        },
        200,
        corsHeaders
      );
    }

    // >= 3 students: provision Daily.co room (if absent) and mint participant/owner meeting token
    const dailyApiKey = Deno.env.get('DAILY_API_KEY') ?? '';
    if (!dailyApiKey || dailyApiKey === 'MY_DAILY_API_KEY') {
      return jsonResponse({ error: 'DAILY_API_KEY is not configured in Edge Function secrets.' }, 503, corsHeaders);
    }

    let dailyRoomUrl = sessionRow.daily_room_url as string | null;
    if (!dailyRoomUrl) {
      dailyRoomUrl = await ensureDailyRoom(dailyApiKey, sessionId, sessionRow.room_code);
    }

    if (sessionRow.media_provider !== 'daily' || sessionRow.daily_room_url !== dailyRoomUrl) {
      const { error: updateErr } = await adminClient
        .from('sessions')
        .update({
          media_provider: 'daily',
          daily_room_url: dailyRoomUrl,
        })
        .eq('id', sessionId);

      if (updateErr) {
        return jsonResponse({ error: `Failed to persist Daily room URL: ${updateErr.message}` }, 500, corsHeaders);
      }
    }

    const roomName = extractRoomNameFromUrl(dailyRoomUrl);
    const token = await createDailyMeetingToken({
      dailyApiKey,
      roomName,
      userId: user.id,
      userName,
      isOwner,
      enableScreenshare: isOwner || participantScreenAllowed,
    });

    return jsonResponse(
      {
        provider: 'daily',
        roomCode: sessionRow.room_code,
        roomUrl: dailyRoomUrl,
        token,
        studentsCount,
        isOwner,
      },
      200,
      corsHeaders
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unexpected error in daily-session function.';
    return jsonResponse({ error: message }, 502, corsHeaders);
  }
});
