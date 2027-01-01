import { supabase } from '../lib/supabase.js';
import type { SessionParticipantRow, SessionRow } from '../types/classroom';

export type RoomRole = 'teacher' | 'student' | 'local';

export const DEFAULT_ALLOWED_TOOLS = ['selection', 'hand', 'laser'];

export interface EffectivePermissions {
  role: RoomRole;
  userId: string;
  userName: string;
  sessionId: string | null;
  roomCode: string;
  participantId: string | null;
  participantStatus: SessionParticipantRow['status'] | null;
  canDraw: boolean;
  allowedTools: string[] | null;
  followTeacher: boolean;
  chatEnabled: boolean;
  lockTeacherElements: boolean;
  micAllowed: boolean;
  camAllowed: boolean;
  screenAllowed: boolean;
}

export function normalizeToolsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_ALLOWED_TOOLS];
  const cleaned = raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return cleaned.length ? Array.from(new Set(cleaned)) : [...DEFAULT_ALLOWED_TOOLS];
}

export function computeEffectivePermissions(args: {
  role: RoomRole;
  userId: string;
  userName: string;
  roomCode: string;
  session: SessionRow | null;
  participant: SessionParticipantRow | null;
  lockTeacherElements?: boolean;
}): EffectivePermissions {
  const { role, userId, userName, roomCode, session, participant, lockTeacherElements = true } = args;

  if (role === 'local' || !session) {
    return {
      role: 'local',
      userId,
      userName,
      sessionId: null,
      roomCode,
      participantId: null,
      participantStatus: null,
      canDraw: true,
      allowedTools: null,
      followTeacher: false,
      chatEnabled: true,
      lockTeacherElements: false,
      micAllowed: true,
      camAllowed: true,
      screenAllowed: true
    };
  }

  if (role === 'teacher') {
    return {
      role: 'teacher',
      userId,
      userName,
      sessionId: session.id,
      roomCode: session.room_code,
      participantId: null,
      participantStatus: 'admitted',
      canDraw: true,
      allowedTools: null,
      followTeacher: Boolean(session.follow_teacher),
      chatEnabled: Boolean(session.chat_enabled),
      lockTeacherElements,
      micAllowed: true,
      camAllowed: true,
      screenAllowed: true
    };
  }

  // Student permissions: participant-level overrides always take priority over session defaults
  const canDraw =
    participant?.can_draw_override !== null && participant?.can_draw_override !== undefined
      ? Boolean(participant.can_draw_override)
      : Boolean(session.students_can_draw);

  const effectiveToolList =
    participant?.allowed_tools_override !== null && participant?.allowed_tools_override !== undefined
      ? normalizeToolsList(participant.allowed_tools_override)
      : normalizeToolsList(session.allowed_tools);

  const allowedTools = canDraw
    ? Array.from(new Set(['selection', 'hand', ...effectiveToolList]))
    : effectiveToolList.includes('laser')
    ? ['hand', 'laser']
    : ['hand'];

  return {
    role: 'student',
    userId,
    userName,
    sessionId: session.id,
    roomCode: session.room_code,
    participantId: participant?.id || null,
    participantStatus: participant?.status || null,
    canDraw,
    allowedTools,
    followTeacher: Boolean(session.follow_teacher),
    chatEnabled: Boolean(session.chat_enabled),
    lockTeacherElements,
    micAllowed: Boolean(participant?.mic_allowed),
    camAllowed: Boolean(participant?.cam_allowed),
    screenAllowed: Boolean(participant?.screen_allowed)
  };
}

export interface RoomPermissionsSnapshot {
  session: SessionRow;
  participant: SessionParticipantRow | null;
  participants: SessionParticipantRow[];
  permissions: EffectivePermissions;
}

type SupabaseLikeError = {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
} | null | undefined;

/**
 * True only when PostgREST/Postgres says the RPC itself does not exist
 * (not deployed yet, or deployed with a different signature). Permission /
 * validation failures are NOT missing-RPC errors and must not fall back to
 * a direct table write.
 */
export function isMissingRpcError(error: SupabaseLikeError): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  if (code === 'PGRST202' || code === '42883') return true;
  const msg = `${error.message || ''} ${error.details || ''}`.toLowerCase();
  return (
    msg.includes('could not find the function') ||
    msg.includes('function') && msg.includes('does not exist') ||
    (msg.includes('schema cache') && msg.includes('function'))
  );
}

const RAW_ERROR_MARKERS = [
  'coerce',
  'row-level security',
  'row level security',
  'rls',
  'pgrst',
  'postgres',
  'sqlstate',
  'schema cache',
  'violates',
  'constraint',
  'invalid input syntax',
  'permission denied for',
  'jwt'
];

/**
 * Map any backend error to a friendly Arabic message. Raw backend text
 * (coerce / RLS / PostgREST / SQL wording) is never returned; an already
 * Arabic message raised by an RPC is passed through unchanged.
 */
export function friendlyRoomError(error: SupabaseLikeError | Error | string, fallback: string): string {
  const raw =
    typeof error === 'string'
      ? error
      : `${(error as SupabaseLikeError)?.message || ''} ${(error as SupabaseLikeError)?.details || ''}`;
  const code = typeof error === 'object' && error ? String((error as SupabaseLikeError)?.code || '') : '';
  const msg = raw.toLowerCase();

  // Already-friendly Arabic raised by an RPC: keep its specific wording,
  // unless it leaks raw backend terms.
  const messageOnly = (
    typeof error === 'string' ? error : (error as SupabaseLikeError)?.message || ''
  ).trim();
  if (
    /[\u0600-\u06FF]/.test(messageOnly) &&
    !RAW_ERROR_MARKERS.some((marker) => messageOnly.toLowerCase().includes(marker))
  ) {
    return messageOnly;
  }

  if (
    code === '22P02' ||
    code === '22023' ||
    msg.includes('coerce') ||
    msg.includes('invalid input syntax') ||
    msg.includes('invalid uuid') ||
    msg.includes('invalid json')
  ) {
    return 'في قيمة مش مظبوطة في الإعدادات دي — حدّث الصفحة وجرّب تاني.';
  }
  if (
    code === '42501' ||
    msg.includes('row-level security') ||
    msg.includes('row level security') ||
    msg.includes('permission denied') ||
    msg.includes('not authorized') ||
    msg.includes('not authorised') ||
    msg.includes('forbidden') ||
    msg.includes('only the teacher') ||
    msg.includes('not the teacher') ||
    msg.includes('not permitted')
  ) {
    return 'مش مسموح بالتعديل ده دلوقتي — اتأكد إنك صاحب الحصة وجرّب تاني.';
  }
  if (
    code === 'PGRST301' ||
    msg.includes('jwt') ||
    msg.includes('not authenticated') ||
    msg.includes('authentication required') ||
    msg.includes('auth session missing')
  ) {
    return 'جلستك انتهت — سجّل دخولك تاني وارجع للحصة.';
  }
  if (msg.includes('already ended') || msg.includes('session ended') || msg.includes('session has ended')) {
    return 'الحصة دي انتهت بالفعل.';
  }
  if (msg.includes('chat is disabled') || msg.includes('chat disabled') || msg.includes('chat_enabled')) {
    return 'أغلق المعلم الدردشة مؤقتاً.';
  }
  if (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('fetcherror') ||
    msg.includes('load failed')
  ) {
    return 'الاتصال مش ثابت دلوقتي — جرّب تاني بعد لحظة.';
  }
  return fallback;
}

/** Extract a returned row from an RPC result (row, [row], or {row/data}). */
function rpcRow<T extends { id?: unknown }>(data: unknown): T | null {
  if (Array.isArray(data)) {
    const first = data[0] as T | undefined;
    return first && typeof first === 'object' && 'id' in first ? first : null;
  }
  if (data && typeof data === 'object') {
    if ('id' in (data as Record<string, unknown>)) return data as T;
    const nested = (data as Record<string, unknown>).row ?? (data as Record<string, unknown>).data;
    if (nested && typeof nested === 'object' && 'id' in (nested as Record<string, unknown>)) {
      return nested as T;
    }
  }
  return null;
}

export interface RoomPermissionsHandle {
  updateSessionPolicy: (
    patch: Partial<
      Pick<
        SessionRow,
        'students_can_draw' | 'allowed_tools' | 'follow_teacher' | 'chat_enabled' | 'waiting_room_enabled' | 'status'
      >
    >
  ) => Promise<{ error: string | null }>;
  updateParticipantOverride: (
    participantId: string,
    patch: Partial<
      Pick<
        SessionParticipantRow,
        'status' | 'can_draw_override' | 'allowed_tools_override' | 'mic_allowed' | 'cam_allowed' | 'screen_allowed'
      >
    >
  ) => Promise<{ error: string | null }>;
  /** Re-fetch the participant list (teacher) / own row (student) and emit. */
  refreshParticipants: () => Promise<{
    error: string | null;
    participants?: SessionParticipantRow[];
  }>;
  setLocalLockTeacherElements: (locked: boolean) => void;
  unsubscribe: () => void;
}

export async function subscribeRoomPermissions(args: {
  roomCode: string;
  userId: string;
  userName: string;
  userRole: 'teacher' | 'student';
  onUpdate: (snap: RoomPermissionsSnapshot) => void;
  onError: (message: string) => void;
}): Promise<RoomPermissionsHandle | null> {
  if (!supabase) {
    args.onError('خدمة Supabase غير مهيأة.');
    return null;
  }

  const cleanCode = args.roomCode.trim().toUpperCase();
  let session: SessionRow | null = null;
  let participant: SessionParticipantRow | null = null;
  let participants: SessionParticipantRow[] = [];
  let lockTeacherElements = true;
  let disposed = false;

  if (args.userRole === 'student') {
    const { data: partData, error: joinErr } = await supabase.rpc('join_session_by_room_code', {
      p_room_code: cleanCode
    });
    if (joinErr) {
      const msg = String(joinErr.message || '');
      // Protocol messages RoomPage parses (never shown raw to the user).
      if (msg.includes('PRE_QUIZ_REQUIRED:') || msg.includes('COUPON_REQUIRED:')) {
        args.onError(msg);
      } else if (msg.includes('Session room code not found')) {
        args.onError('كود الحصة غير موجود.');
      } else if (msg.includes('already ended')) {
        args.onError('هذه الحصة قد انتهت بالفعل.');
      } else if (msg.includes('not enrolled')) {
        args.onError('هذه الحصة مخصصة لمجموعة غير مسجل بها.');
      } else if (msg.includes('not permitted')) {
        args.onError('غير مسموح لك بالدخول إلى هذه الحصة.');
      } else {
        args.onError(friendlyRoomError(joinErr, 'تعذر الانضمام إلى الحصة — جرّب تاني بعد لحظة.'));
      }
      return null;
    }
    participant = partData as SessionParticipantRow;
  }

  const { data: sessData, error: sessErr } = await supabase
    .from('sessions')
    .select('*')
    .eq('room_code', cleanCode)
    .maybeSingle();

  if (sessErr || !sessData) {
    args.onError(
      sessErr
        ? friendlyRoomError(sessErr, 'تعذر العثور على بيانات الحصة — جرّب تاني بعد لحظة.')
        : 'تعذر العثور على بيانات الحصة.'
    );
    return null;
  }

  session = sessData as SessionRow;

  const effectiveRole: RoomRole =
    args.userRole === 'teacher' && session.teacher_id === args.userId ? 'teacher' : 'student';

  if (effectiveRole === 'teacher') {
    const { data: listData } = await supabase
      .from('session_participants')
      .select('*')
      .eq('session_id', session.id)
      .order('joined_at', { ascending: true });
    participants = (listData || []) as SessionParticipantRow[];
  } else if (!participant) {
    const { data: myPart } = await supabase
      .from('session_participants')
      .select('*')
      .eq('session_id', session.id)
      .eq('user_id', args.userId)
      .maybeSingle();
    participant = (myPart as SessionParticipantRow | null) || null;
  }

  const emitSnapshot = () => {
    if (disposed || !session) return;
    const permissions = computeEffectivePermissions({
      role: effectiveRole,
      userId: args.userId,
      userName: args.userName,
      roomCode: cleanCode,
      session,
      participant,
      lockTeacherElements
    });
    args.onUpdate({
      session,
      participant,
      participants: [...participants],
      permissions
    });
  };

  emitSnapshot();

  const channel = supabase
    .channel(`perm:${session.id}:${args.userId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'sessions',
        filter: `id=eq.${session.id}`
      },
      (payload) => {
        if (disposed) return;
        if (payload.eventType === 'DELETE') {
          args.onError('تم حذف هذه الحصة من قبل المعلم.');
          return;
        }
        if (payload.new) {
          session = payload.new as SessionRow;
          emitSnapshot();
        }
      }
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'session_participants',
        filter: `session_id=eq.${session.id}`
      },
      (payload) => {
        if (disposed) return;
        const row = (payload.new || payload.old) as SessionParticipantRow | undefined;
        if (!row) return;

        if (effectiveRole === 'teacher') {
          if (payload.eventType === 'DELETE') {
            participants = participants.filter((p) => p.id !== row.id);
          } else {
            const idx = participants.findIndex((p) => p.id === row.id);
            if (idx >= 0) participants[idx] = payload.new as SessionParticipantRow;
            else participants.push(payload.new as SessionParticipantRow);
          }
          emitSnapshot();
        } else if (row.user_id === args.userId) {
          participant = payload.eventType === 'DELETE' ? null : (payload.new as SessionParticipantRow);
          emitSnapshot();
        }
      }
    )
    .subscribe();

  const refreshParticipants = async (): Promise<{
    error: string | null;
    participants?: SessionParticipantRow[];
  }> => {
    if (!supabase || !session || disposed) {
      return { error: 'الحصة مش جاهزة دلوقتي — حدّث الصفحة وجرّب تاني.' };
    }
    if (effectiveRole === 'teacher') {
      const { data, error } = await supabase
        .from('session_participants')
        .select('*')
        .eq('session_id', session.id)
        .order('joined_at', { ascending: true });
      if (error) {
        return { error: friendlyRoomError(error, 'تعذر تحديث قائمة المشاركين — جرّب تاني بعد لحظة.') };
      }
      participants = (data || []) as SessionParticipantRow[];
    } else {
      const { data, error } = await supabase
        .from('session_participants')
        .select('*')
        .eq('session_id', session.id)
        .eq('user_id', args.userId)
        .maybeSingle();
      if (error) {
        return { error: friendlyRoomError(error, 'تعذر تحديث حالة مشاركتك — جرّب تاني بعد لحظة.') };
      }
      participant = (data as SessionParticipantRow | null) || null;
    }
    emitSnapshot();
    return { error: null, participants: [...participants] };
  };

  return {
    async updateSessionPolicy(patch) {
      if (!supabase || !session || effectiveRole !== 'teacher') {
        return { error: 'غير مصرح بتعديل إعدادات الحصة.' };
      }
      const sessionId = session.id;
      const { data, error } = await supabase.rpc('update_session_policy', {
        p_session_id: sessionId,
        p_patch: patch
      });
      if (!error) {
        const row = rpcRow<SessionRow>(data);
        // RPC may return the row, or just a count/boolean: merge locally
        // in the latter case; realtime confirms the authoritative row.
        session =
          row && row.id === sessionId ? row : session ? { ...session, ...patch } : session;
        emitSnapshot();
        return { error: null };
      }
      if (!isMissingRpcError(error)) {
        return { error: friendlyRoomError(error, 'تعذر حفظ إعدادات الحصة — جرّب تاني بعد لحظة.') };
      }
      // RPC not deployed yet: direct update, verifying a row actually changed
      // (a silent 0-row update must not read as success).
      const { data: fbData, error: fbError } = await supabase
        .from('sessions')
        .update(patch)
        .eq('id', sessionId)
        .select('*')
        .maybeSingle();
      if (fbError) {
        return { error: friendlyRoomError(fbError, 'تعذر حفظ إعدادات الحصة — جرّب تاني بعد لحظة.') };
      }
      if (!fbData) {
        return { error: 'ما اتحفظش التعديل — يمكن صلاحيتك أو حالة الحصة اتغيّرت، حدّث الصفحة وجرّب تاني.' };
      }
      session = fbData as SessionRow;
      emitSnapshot();
      return { error: null };
    },
    async updateParticipantOverride(participantId, patch) {
      if (!supabase || !session || effectiveRole !== 'teacher') {
        return { error: 'غير مصرح بتعديل صلاحيات الطالب.' };
      }
      const sessionId = session.id;
      const applyUpdated = (updated: SessionParticipantRow) => {
        const idx = participants.findIndex((p) => p.id === updated.id);
        if (idx >= 0) participants[idx] = updated;
        else participants.push(updated);
        emitSnapshot();
      };
      const { data, error } = await supabase.rpc('update_participant_override', {
        p_participant_id: participantId,
        p_patch: patch
      });
      if (!error) {
        const row = rpcRow<SessionParticipantRow>(data);
        if (row && row.id === participantId) {
          applyUpdated(row);
        } else {
          const existing = participants.find((p) => p.id === participantId);
          if (existing) applyUpdated({ ...existing, ...patch });
          else await refreshParticipants();
        }
        return { error: null };
      }
      if (!isMissingRpcError(error)) {
        return { error: friendlyRoomError(error, 'تعذر حفظ صلاحيات الطالب — جرّب تاني بعد لحظة.') };
      }
      const { data: fbData, error: fbError } = await supabase
        .from('session_participants')
        .update(patch)
        .eq('id', participantId)
        .eq('session_id', sessionId)
        .select('*')
        .maybeSingle();
      if (fbError) {
        return { error: friendlyRoomError(fbError, 'تعذر حفظ صلاحيات الطالب — جرّب تاني بعد لحظة.') };
      }
      if (!fbData) {
        return { error: 'ما اتحفظش التعديل — يمكن الطالب خرج أو صلاحيتك اتغيّرت، حدّث الصفحة وجرّب تاني.' };
      }
      applyUpdated(fbData as SessionParticipantRow);
      return { error: null };
    },
    refreshParticipants,
    setLocalLockTeacherElements(locked: boolean) {
      lockTeacherElements = !!locked;
      emitSnapshot();
    },
    unsubscribe() {
      disposed = true;
      if (supabase) {
        void supabase.removeChannel(channel);
      }
    }
  };
}
