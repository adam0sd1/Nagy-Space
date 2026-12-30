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
      if (msg.includes('PRE_QUIZ_REQUIRED:')) {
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
        args.onError(msg || 'تعذر الانضمام إلى الحصة.');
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
    args.onError(sessErr?.message || 'تعذر العثور على بيانات الحصة.');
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

  return {
    async updateSessionPolicy(patch) {
      if (!supabase || !session || effectiveRole !== 'teacher') {
        return { error: 'غير مصرح بتعديل إعدادات الحصة.' };
      }
      const { data, error } = await supabase
        .from('sessions')
        .update(patch)
        .eq('id', session.id)
        .select('*')
        .single();
      if (error) return { error: error.message };
      session = data as SessionRow;
      emitSnapshot();
      return { error: null };
    },
    async updateParticipantOverride(participantId, patch) {
      if (!supabase || !session || effectiveRole !== 'teacher') {
        return { error: 'غير مصرح بتعديل صلاحيات الطالب.' };
      }
      const { data, error } = await supabase
        .from('session_participants')
        .update(patch)
        .eq('id', participantId)
        .select('*')
        .single();
      if (error) return { error: error.message };
      const updated = data as SessionParticipantRow;
      const idx = participants.findIndex((p) => p.id === updated.id);
      if (idx >= 0) participants[idx] = updated;
      else participants.push(updated);
      emitSnapshot();
      return { error: null };
    },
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
