import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, GraduationCap, KeyRound, Mic, MicOff, MonitorOff, MonitorUp, RefreshCw, ShieldCheck, Sliders, Users, Video, VideoOff } from 'lucide-react';
import {
  type PermissionStateValue,
  requestCameraStream,
  requestMicrophoneStream,
  requestScreenShareStream,
  stopMediaStream,
  watchMediaPermission
} from '../core/media-permissions';
import { getMediaPrefs, saveMediaPrefs } from '../core/storage';
import { OrbitShell, OrbitKicker } from '../components/OrbitShell';
import { GeminiKeysSettings } from '../components/GeminiKeysSettings';
import { TeacherWhatsAppMessage } from '../components/TeacherWhatsAppMessage';
import { supabase } from '../lib/supabase.js';
import { useAuth } from '../state/auth';
import {
  confirmScheduleConflicts,
  findScheduleConflicts,
  formatGroupScheduleSlots,
  normalizeGroupScheduleSlots
} from '../lib/classroom-helpers';
import type { GroupScheduleSlot } from '../types/classroom';

type SettingsTab = 'av' | 'board' | 'ai';


interface MyGroup {
  groupId: string;
  name: string;
  scheduleSlots: GroupScheduleSlot[];
  subject?: string | null;
  teacherName?: string | null;
  schedule: string;
}

interface PendingJoinRequest {
  groupId: string;
  name?: string | null;
  subject?: string | null;
  teacherName?: string | null;
  teacherWhatsApp?: string | null;
  createdAt?: string | null;
}

/** PostgREST many-to-one joins normally come back as an object, but tolerate an array too. */
const one = (v: any): any => (Array.isArray(v) ? v[0] ?? null : v ?? null);

const parseMembership = (row: any): MyGroup => {
  const g = one(row?.groups);
  return {
    groupId: String(row?.group_id || g?.id || ''),
    name: g?.name || 'مجموعتي',
    scheduleSlots: g ? normalizeGroupScheduleSlots(g) : [],
    subject: g?.subject ?? null,
    teacherName: one(g?.teacher)?.full_name ?? null,
    schedule: g ? formatGroupScheduleSlots(g) : ''
  };
};

const parsePending = (row: any): PendingJoinRequest => {
  const g = one(row?.groups);
  return {
    groupId: String(row?.group_id || g?.id || ''),
    name: g?.name ?? null,
    subject: g?.subject ?? null,
    teacherName: one(row?.teacher)?.full_name ?? one(g?.teacher)?.full_name ?? null,
    createdAt: row?.created_at ?? null
  };
};

/**
 * Student's own groups only — there is intentionally NO directory/chooser of
 * all teachers or groups here. Joining a new group happens solely by the
 * invite code the teacher gives the student, so a student can belong to
 * several teachers' groups by entering each group's code.
 */
const MyGroupsSection: React.FC = () => {
  const { user, profile } = useAuth();
  const [memberships, setMemberships] = useState<MyGroup[]>([]);
  const [pending, setPending] = useState<PendingJoinRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyGroupId, setBusyGroupId] = useState('');
  const [code, setCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [readyWhatsApp, setReadyWhatsApp] = useState<{teacherName:string;teacherWhatsApp:string|null;groupName:string}|null>(null);

  const load = useCallback(async (): Promise<MyGroup[]> => {
    if (!supabase || !user) { setLoading(false); return []; }
    setLoading(true);

    // Own memberships, with the group's name/subject/schedule and (when RLS
    // allows reading the teacher's profile) the teacher's name. If the rich
    // join is not permitted, fall back to the group name only.
    let memRows: any[] | null = null;
    const richMem = await supabase
      .from('group_members')
      .select('group_id, joined_at, groups(id, name, subject, schedule_slots, schedule_days, schedule_time, session_duration_minutes, schedule_recurring_weekly, teacher:profiles!teacher_id(full_name))')
      .eq('student_id', user.id)
      .order('joined_at', { ascending: false });
    if (!richMem.error && Array.isArray(richMem.data)) {
      memRows = richMem.data;
    } else {
      const basicMem = await supabase
        .from('group_members')
        .select('group_id, groups(id, name)')
        .eq('student_id', user.id);
      if (!basicMem.error && Array.isArray(basicMem.data)) {
        memRows = basicMem.data;
      } else {
        const bareMem = await supabase
          .from('group_members')
          .select('group_id')
          .eq('student_id', user.id);
        memRows = Array.isArray(bareMem.data) ? bareMem.data : [];
        if (bareMem.error) setErr('مقدرناش نجيب مجموعاتك دلوقتي، حدّث الصفحة وجرّب تاني.');
      }
    }
    const myGroups = (memRows || []).map(parseMembership).filter((g) => g.groupId);
    setMemberships(myGroups);

    // Own pending join requests only, with teacher WhatsApp for the ready
    // message (copy + send). RPC first; table query as fallback.
    const { data: rpcPending, error: rpcPendingError } = await supabase.rpc(
      'get_my_pending_join_requests'
    );
    if (!rpcPendingError && Array.isArray(rpcPending)) {
      setPending(
        rpcPending.map((r: any) => ({
          groupId: String(r.group_id || ''),
          name: r.group_name ?? null,
          subject: r.subject ?? null,
          teacherName: r.teacher_name ?? null,
          teacherWhatsApp: r.teacher_whatsapp ?? null,
          createdAt: r.created_at ?? null
        })).filter((r: PendingJoinRequest) => r.groupId)
      );
      setLoading(false);
      return myGroups;
    }
    let reqRows: any[] = [];
    const richReq = await supabase
      .from('student_join_requests')
      .select('group_id, status, created_at, groups(id, name, subject), teacher:profiles!teacher_id(full_name)')
      .eq('student_id', user.id)
      .eq('status', 'pending')
      .order('created_at', { ascending: false });
    if (!richReq.error && Array.isArray(richReq.data)) {
      reqRows = richReq.data;
    } else {
      const basicReq = await supabase
        .from('student_join_requests')
        .select('group_id, status, created_at')
        .eq('student_id', user.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
      reqRows = Array.isArray(basicReq.data) ? basicReq.data : [];
    }
    setPending(reqRows.map(parsePending).filter((r) => r.groupId));
    setLoading(false);
    return myGroups;
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  if (!user || profile?.role !== 'student') return null;

  const joinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || joining) return;
    const clean = code.trim().toUpperCase().replace(/\s+/g, '');
    setMsg(''); setErr(''); setReadyWhatsApp(null);
    if (!clean) { setErr('اكتب كود المجموعة الأول، الكود بيجيلك من المستر.'); return; }
    const alreadyIds = new Set(memberships.map((g) => g.groupId));
    // Schedule-conflict warning before joining (continue/cancel). The target
    // group's schedule comes from validate_group_code (schedule fields added
    // by migration-conflicts-attendance.sql; tolerant if not yet applied).
    let validated: any = null;
    try {
      const { data: vData } = await supabase.rpc('validate_group_code', { p_invite_code: clean });
      const vRow: any = Array.isArray(vData) ? vData[0] : vData;
      if (vRow?.valid) validated = vRow;
      if (vRow?.valid) {
        const targetSlots = normalizeGroupScheduleSlots({
          schedule_slots: vRow.schedule_slots,
          schedule_days: vRow.schedule_days,
          schedule_time: vRow.schedule_time,
          session_duration_minutes: vRow.session_duration_minutes
        });
        const conflicts = findScheduleConflicts(
          targetSlots,
          memberships.map((g) => ({ id: g.groupId, name: g.name, schedule_slots: g.scheduleSlots }))
        );
        if (!confirmScheduleConflicts(conflicts, `مواعيد مجموعة «${vRow.group_name || ''}» بتتعارض مع مجموعاتك الحالية:`)) return;
      }
    } catch { /* validation unavailable: join RPC still validates the code */ }
    setJoining(true);
    const { data, error } = await supabase.rpc('join_group_by_invite_code', { p_invite_code: clean });
    setJoining(false);
    if (error) {
      const m = String(error.message || '');
      if (m.includes('COUPON_REQUIRED')) {
        setErr('المجموعة دي محتاجة كوبون اشتراك الأول. فعّل الكوبون وبعدين جرّب الكود تاني، أو كلّم المستر.');
      } else if (m.includes('Invalid group invite code')) {
        setErr('الكود ده مش صح. اتأكد منه من المستر وجرّب تاني.');
      } else if (/already/i.test(m)) {
        setErr('انت أصلاً عضو في المجموعة دي يا بطل.');
      } else if (m.includes('closed for new registrations')) {
        setErr('المجموعة دي مقفولة للانضمام دلوقتي، كلّم المستر.');
      } else if (m.includes('maximum student capacity')) {
        setErr('المجموعة دي اكتملت ومفيهاش مكان دلوقتي، كلّم المستر.');
      } else if (m.includes('must be approved')) {
        setErr('حسابك لسه مستني الموافقة، أول ما يتفعّل هتقدر تنضم بالكود.');
      } else {
        setErr('مقدرناش نضمك للمجموعة دلوقتي، اتأكد من الكود وجرّب تاني.');
      }
      return;
    }
    setCode('');
    const joinedId = typeof data === 'string' ? data : '';
    const after = await load();
    if (joinedId && alreadyIds.has(joinedId)) {
      const existing = after.find((g) => g.groupId === joinedId);
      setMsg(existing ? `انت أصلاً عضو في مجموعة «${existing.name}» يا بطل.` : 'انت أصلاً عضو في المجموعة دي يا بطل.');
      return;
    }
    const joined = joinedId ? after.find((g) => g.groupId === joinedId) : undefined;
    if (!joined && validated && validated.auto_approve === false) {
      setMsg(`طلبك وصل للمستر ومستني موافقته على الانضمام لمجموعة «${validated.group_name || ''}».`);
      setReadyWhatsApp({
        teacherName: validated.teacher_name || 'المعلم',
        teacherWhatsApp: validated.teacher_whatsapp || null,
        groupName: validated.group_name || 'المجموعة'
      });
      return;
    }
    setMsg(joined ? `مبروك يا بطل! بقيت في مجموعة «${joined.name}».` : 'مبروك يا بطل! انضميت للمجموعة بنجاح.');
  };

  const leave = async (groupId: string, groupName: string) => {
    if (!supabase || !user) return;
    setMsg(''); setErr(''); setBusyGroupId(groupId);
    const { error } = await supabase.from('group_members').delete().eq('group_id', groupId).eq('student_id', user.id);
    setBusyGroupId('');
    if (error) { setErr('مقدرناش نطلعك من المجموعة دلوقتي، جرّب تاني.'); return; }
    setMsg(`طلعت من مجموعة «${groupName}». تقدر ترجع أي وقت بكود المجموعة.`);
    await load();
  };

  return (
    <section className="nb-card p-5 space-y-4">
      <div className="flex items-center gap-2.5">
        <GraduationCap className="h-5 w-5 text-[#FBBF24]" />
        <div>
          <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>مجموعاتي</h2>
          <p className="text-sm leading-relaxed text-[#A8B6D8]">دي المجموعات اللي انت مشترك فيها بس. عايز تنضم لمجموعة جديدة؟ هات كودها من المستر واكتبه تحت — وتقدر تشترك مع أكتر من مستر.</p>
        </div>
      </div>
      {msg && <div className="rounded-xl border border-[#34D399]/30 bg-[#34D399]/10 p-3.5 text-sm text-[#34D399]">{msg}</div>}
      {err && <div className="rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm text-[#FB7185]">{err}</div>}
      {readyWhatsApp && (
        <TeacherWhatsAppMessage
          teacherName={readyWhatsApp.teacherName}
          teacherWhatsApp={readyWhatsApp.teacherWhatsApp}
          studentName={profile?.full_name || 'طالب'}
          studentEmail={profile?.email || user?.email || ''}
          groupName={readyWhatsApp.groupName}
        />
      )}

      {loading ? (
        <p className="text-sm text-[#A8B6D8]">لحظة، بنجيب مجموعاتك…</p>
      ) : memberships.length === 0 ? (
        <p className="text-sm text-[#A8B6D8]">لسه مش مشترك في أي مجموعة. اكتب كود مجموعة تحت عشان تنضم.</p>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {memberships.map((g) => (
            <div key={g.groupId} className="rounded-lg border border-white/[0.08] bg-[#0A1226] p-3.5 space-y-2">
              <div className="font-bold text-[#F4F7FF]">{g.name}{g.subject ? ` · ${g.subject}` : ''}</div>
              {g.teacherName && (
                <div className="flex items-center gap-1.5 text-sm text-[#C9D6F5]">
                  <Users className="h-4 w-4 text-[#38BDF8]" /> {g.teacherName}
                </div>
              )}
              {g.schedule && <div className="text-sm text-[#C9D6F5]">مواعيد الحصص: {g.schedule}</div>}
              <button type="button" disabled={busyGroupId === g.groupId} onClick={() => void leave(g.groupId, g.name)}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/10 px-3 text-sm font-bold text-[#FB7185] disabled:opacity-50 cursor-pointer">
                {busyGroupId === g.groupId ? 'ثواني…' : 'اطلع من المجموعة دي'}
              </button>
            </div>
          ))}
        </div>
      )}

      {!loading && pending.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#FBBF24]">
            <Clock className="h-4 w-4" /> طلبات مستنية الموافقة
          </h3>
          <div className="space-y-2.5">
            {pending.map((r) => (
              <div key={r.groupId} className="rounded-lg border border-[#FBBF24]/25 bg-[#FBBF24]/[0.06] p-3.5 space-y-2.5">
                <div className="font-bold text-[#F4F7FF]">
                  {r.name ? `${r.name}${r.subject ? ` · ${r.subject}` : ''}` : 'طلب انضمام لمجموعة'}
                </div>
                {r.teacherName && <div className="text-sm text-[#C9D6F5]">{r.teacherName}</div>}
                <div className="text-sm text-[#FBBF24]">حسابك/طلبك في انتظار مراجعة المستر</div>
                <TeacherWhatsAppMessage
                  teacherName={r.teacherName || 'المستر'}
                  teacherWhatsApp={r.teacherWhatsApp}
                  studentName={profile?.full_name || 'طالب'}
                  studentEmail={profile?.email || user?.email || ''}
                  groupName={r.name || 'المجموعة'}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={(e) => void joinByCode(e)} className="rounded-xl border border-white/[0.08] bg-[#050A18] p-4 space-y-3">
        <label htmlFor="join-group-code" className="flex items-center gap-2 font-bold text-[#F4F7FF]">
          <KeyRound className="h-4 w-4 text-[#38BDF8]" /> انضم لمجموعة جديدة بالكود
        </label>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            id="join-group-code"
            type="text"
            dir="ltr"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="AB12CD34"
            className="h-12 flex-1 rounded-xl border border-white/10 bg-[#0A1226] px-3 text-center font-mono text-base tracking-widest text-[#F4F7FF] placeholder:text-[#A8B6D8]/50 focus:border-[#38BDF8] focus:outline-none"
          />
          <button type="submit" disabled={joining}
            className="inline-flex min-h-[48px] items-center justify-center rounded-xl bg-[#2E7CF6] px-6 text-sm font-bold text-white disabled:opacity-50 cursor-pointer">
            {joining ? 'بنضمك…' : 'انضم بالكود'}
          </button>
        </div>
        <p className="text-sm text-[#A8B6D8]">الكود بيجيلك من المستر نفسه. كل مجموعة ليها كودها، فتقدر تنضم لمجموعات أكتر من مستر.</p>
      </form>
    </section>
  );
};

export const SettingsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('av');

  // Audio & Camera devices
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<string>(() => getMediaPrefs().audioInputId);
  const [selectedVideoId, setSelectedVideoId] = useState<string>(() => getMediaPrefs().videoInputId);
  const [deviceErr, setDeviceErr] = useState('');

  // Permission states (queried silently without prompting)
  const [micPerm, setMicPerm] = useState<PermissionStateValue>('prompt');
  const [camPerm, setCamPerm] = useState<PermissionStateValue>('prompt');

  // Live Mic Analyzer
  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micRafRef = useRef<number>(0);

  // Live Camera Preview
  const [camTesting, setCamTesting] = useState(false);
  const [camInfo, setCamInfo] = useState('');
  const camStreamRef = useRef<MediaStream | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);

  // Live Screen Share Preview (on demand)
  const [screenTesting, setScreenTesting] = useState(false);
  const [screenInfo, setScreenInfo] = useState('');
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenElRef = useRef<HTMLVideoElement | null>(null);

  // Embedded Nagy-Board Settings
  const boardHostRef = useRef<HTMLDivElement | null>(null);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setDeviceErr('المتصفح ده مش بيدعم الصوت والكاميرا. جرّب متصفح تاني عشان حصتك تشتغل صح.');
      return;
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const audios = list.filter((d) => d.kind === 'audioinput');
      const videos = list.filter((d) => d.kind === 'videoinput');
      setAudioDevices(audios);
      setVideoDevices(videos);
      if (audios.length && !audios.some((d) => d.deviceId === selectedAudioId)) {
        const nextId = audios[0].deviceId;
        setSelectedAudioId(nextId);
        saveMediaPrefs({ audioInputId: nextId, videoInputId: selectedVideoId });
      }
      if (videos.length && !videos.some((d) => d.deviceId === selectedVideoId)) {
        const nextId = videos[0].deviceId;
        setSelectedVideoId(nextId);
        saveMediaPrefs({ audioInputId: selectedAudioId, videoInputId: nextId });
      }
    } catch {
      setDeviceErr('مقدرناش نقرا أجهزتك. حدّث الصفحة وجرّب تاني.');
    }
  }, [selectedAudioId, selectedVideoId]);

  const stopMicTest = useCallback(() => {
    if (micRafRef.current) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = 0;
    }
    stopMediaStream(micStreamRef.current);
    micStreamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
    setMicTesting(false);
  }, []);

  const stopCamTest = useCallback(() => {
    stopMediaStream(camStreamRef.current);
    camStreamRef.current = null;
    if (videoElRef.current) {
      videoElRef.current.srcObject = null;
    }
    setCamInfo('');
    setCamTesting(false);
  }, []);

  const stopScreenTest = useCallback(() => {
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    if (screenElRef.current) {
      screenElRef.current.srcObject = null;
    }
    setScreenInfo('');
    setScreenTesting(false);
  }, []);

  const startMicTest = async () => {
    stopMicTest();
    setDeviceErr('');
    try {
      const stream = await requestMicrophoneStream(selectedAudioId || undefined);
      micStreamRef.current = stream;
      setMicPerm('granted');
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      setMicTesting(true);
      void refreshDevices();

      const tick = () => {
        if (!micStreamRef.current) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        setMicLevel(Math.min(100, Math.round((avg / 128) * 100)));
        micRafRef.current = requestAnimationFrame(tick);
      };
      micRafRef.current = requestAnimationFrame(tick);
    } catch (err: any) {
      setDeviceErr('الميكروفون مش شغال. اسمح للمتصفح باستخدامه وجرّب تاني.');
      stopMicTest();
    }
  };

  const startCamTest = async () => {
    stopCamTest();
    setDeviceErr('');
    try {
      const stream = await requestCameraStream(selectedVideoId || undefined);
      camStreamRef.current = stream;
      setCamPerm('granted');
      setCamTesting(true);
      void refreshDevices();
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      if (settings?.width && settings?.height) {
        setCamInfo(`${settings.width} × ${settings.height}`);
      }
      requestAnimationFrame(() => {
        if (videoElRef.current && camStreamRef.current) {
          videoElRef.current.srcObject = camStreamRef.current;
          void videoElRef.current.play().catch(() => {});
        }
      });
    } catch (err: any) {
      setDeviceErr('الكاميرا مش شغالة. اسمح للمتصفح باستخدامها وجرّب تاني.');
      stopCamTest();
    }
  };

  const startScreenTest = async () => {
    stopScreenTest();
    setDeviceErr('');
    try {
      const stream = await requestScreenShareStream(false);
      screenStreamRef.current = stream;
      setScreenTesting(true);
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      if (settings?.width && settings?.height) {
        setScreenInfo(`${settings.width} × ${settings.height}`);
      }
      track?.addEventListener('ended', () => {
        stopScreenTest();
      });
      requestAnimationFrame(() => {
        if (screenElRef.current && screenStreamRef.current) {
          screenElRef.current.srcObject = screenStreamRef.current;
          void screenElRef.current.play().catch(() => {});
        }
      });
    } catch (err: any) {
      setDeviceErr('مشاركة الشاشة مكملتش. جرّب تاني واختار الشاشة اللي عايز تعرضها.');
      stopScreenTest();
    }
  };

  useEffect(() => {
    void refreshDevices();
    let unwatchMic: (() => void) | undefined;
    let unwatchCam: (() => void) | undefined;
    void watchMediaPermission('microphone', setMicPerm).then((fn) => {
      unwatchMic = fn;
    });
    void watchMediaPermission('camera', setCamPerm).then((fn) => {
      unwatchCam = fn;
    });
    return () => {
      unwatchMic?.();
      unwatchCam?.();
      stopMicTest();
      stopCamTest();
      stopScreenTest();
    };
  }, [refreshDevices, stopCamTest, stopMicTest, stopScreenTest]);

  useEffect(() => {
    if (activeTab !== 'board') return;
    let cancelled = false;
    void import('../features/settings-modal').then((m) => {
      if (!cancelled && boardHostRef.current) {
        m.renderSettingsTabs(boardHostRef.current, 'panels');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab]);

  return (
    <OrbitShell>
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <OrbitKicker>ظبط مدارك قبل الحصة</OrbitKicker>
            <h1 className="mt-2 text-3xl font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              إعداداتي
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-[#A8B6D8]">
              ظبط صوتك وكاميرتك وسبورتك في Nagy-Space قبل ما حصتك تبدأ، عشان تدخل وانت جاهز.
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-[#38BDF8]/15 bg-[#0A1226] p-1 self-start">
            <button
              type="button"
              onClick={() => setActiveTab('av')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'av' ? 'bg-[#2E7CF6] text-white' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              <Mic className="h-4 w-4" />
              <span>صوتي وكاميرتي</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('board')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'board' ? 'bg-[#2E7CF6] text-white' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              <Sliders className="h-4 w-4" />
              <span>سبورتي وأدواتي</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ai')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'ai' ? 'bg-[#2E7CF6] text-white' : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
              }`}
            >
              <KeyRound className="h-4 w-4" />
              <span>مفاتيح سيجما Σ</span>
            </button>
          </div>
        </div>

        {activeTab === 'ai' ? (
          <GeminiKeysSettings scope="own" />
        ) : activeTab === 'av' ? (
          <div className="space-y-6">
            <MyGroupsSection />
            {deviceErr && (
              <div className="rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm leading-relaxed text-[#FB7185]">
                {deviceErr}
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Microphone Card */}
              <section className="nb-card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Mic className="h-4 w-4 text-[#38BDF8]" />
                    <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      صوتك والميكروفون
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        micPerm === 'granted'
                          ? 'text-[#34D399]'
                          : micPerm === 'denied'
                          ? 'text-[#FB7185]'
                          : 'text-[#A8B6D8]'
                      }`}
                    >
                      {micPerm === 'granted' ? 'جاهز' : micPerm === 'denied' ? 'محظور من المتصفح' : 'هنطلب إذنك عند التشغيل'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void refreshDevices()}
                      title="حدّث قائمة الأجهزة"
                      aria-label="حدّث قائمة الأجهزة"
                      className="grid h-11 w-11 place-items-center rounded-lg border border-white/10 bg-[#101B36] text-[#A8B6D8] hover:text-[#F4F7FF] cursor-pointer"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="sel-mic" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                    اختر الميكروفون
                  </label>
                  <select
                    id="sel-mic"
                    value={selectedAudioId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedAudioId(val);
                      saveMediaPrefs({ audioInputId: val, videoInputId: selectedVideoId });
                      if (micTesting) stopMicTest();
                    }}
                    className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none"
                  >
                    {audioDevices.length ? (
                      audioDevices.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `ميكروفون ${i + 1}`}
                        </option>
                      ))
                    ) : (
                      <option value="">الميكروفون الافتراضي</option>
                    )}
                  </select>
                </div>

                <div className="space-y-2 rounded-xl border border-white/[0.06] bg-[#050A18] p-3.5">
                  <div className="flex items-center justify-between text-sm text-[#A8B6D8]">
                    <span>مستوى صوتك دلوقتي</span>
                    <span className="font-mono nb-tabular text-[#38BDF8]">{micLevel}%</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#101B36]">
                    <div
                      className="h-full rounded-full transition-[width] duration-75"
                      style={{
                        width: `${micLevel}%`,
                        background:
                          micLevel > 75 ? '#FBBF24' : micLevel > 25 ? '#34D399' : '#2E7CF6'
                      }}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => (micTesting ? stopMicTest() : void startMicTest())}
                  className={`inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl text-sm font-bold transition-colors cursor-pointer ${
                    micTesting
                      ? 'border border-[#FB7185]/40 bg-[#FB7185]/15 text-[#FB7185]'
                      : 'bg-[#2E7CF6] text-white hover:brightness-110'
                  }`}
                >
                  {micTesting ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  <span>{micTesting ? 'وقّف اختبار الصوت' : 'جرّب صوتك'}</span>
                </button>
              </section>

              {/* Camera Card */}
              <section className="nb-card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Video className="h-4 w-4 text-[#34D399]" />
                    <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      كاميرتك
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        camPerm === 'granted'
                          ? 'text-[#34D399]'
                          : camPerm === 'denied'
                          ? 'text-[#FB7185]'
                          : 'text-[#A8B6D8]'
                      }`}
                    >
                      {camPerm === 'granted' ? 'جاهزة' : camPerm === 'denied' ? 'محظورة من المتصفح' : 'هنطلب إذنك عند التشغيل'}
                    </span>
                    {camInfo && <span className="font-mono text-xs text-[#A8B6D8] nb-tabular">{camInfo}</span>}
                  </div>
                </div>

                <div>
                  <label htmlFor="sel-cam" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                    اختر الكاميرا
                  </label>
                  <select
                    id="sel-cam"
                    value={selectedVideoId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedVideoId(val);
                      saveMediaPrefs({ audioInputId: selectedAudioId, videoInputId: val });
                      if (camTesting) stopCamTest();
                    }}
                    className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none"
                  >
                    {videoDevices.length ? (
                      videoDevices.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `كاميرا ${i + 1}`}
                        </option>
                      ))
                    ) : (
                      <option value="">الكاميرا الافتراضية</option>
                    )}
                  </select>
                </div>

                <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.06] bg-[#050A18] grid place-items-center">
                  <video
                    ref={videoElRef}
                    autoPlay
                    playsInline
                    muted
                    className={`h-full w-full object-cover ${camTesting ? 'block' : 'hidden'}`}
                  />
                  {!camTesting && (
                    <div className="flex flex-col items-center gap-2 px-4 text-center text-sm text-[#A8B6D8]">
                      <VideoOff className="h-6 w-6" />
                      <span>شغّل الكاميرا وشوف صورتك قبل الحصة</span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => (camTesting ? stopCamTest() : void startCamTest())}
                  className={`inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl text-sm font-bold transition-colors cursor-pointer ${
                    camTesting
                      ? 'border border-[#FB7185]/40 bg-[#FB7185]/15 text-[#FB7185]'
                      : 'border border-white/15 bg-[#101B36] text-[#F4F7FF]'
                  }`}
                >
                  {camTesting ? <VideoOff className="h-4 w-4" /> : <Video className="h-4 w-4 text-[#34D399]" />}
                  <span>
                    {camTesting
                      ? 'وقّف الكاميرا'
                      : camPerm === 'granted'
                      ? 'شغّل كاميرتي'
                      : 'اسمح وشغّل كاميرتي'}
                  </span>
                </button>
              </section>
            </div>

            {/* Screen Share On-Demand Permission & Preview Card */}
            <section className="nb-card p-5 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2.5">
                  <MonitorUp className="h-4 w-4 text-[#38BDF8]" />
                  <div>
                    <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      مشاركة شاشتك
                    </h2>
                    <p className="text-sm leading-relaxed text-[#A8B6D8]">
                      لما تضغط الزر، المتصفح هيطلب منك تختار الشاشة أو النافذة اللي عايز تعرضها.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {screenInfo && <span className="font-mono text-xs text-[#A8B6D8] nb-tabular">{screenInfo}</span>}
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#A8B6D8]">
                    <ShieldCheck className="h-4 w-4 text-[#38BDF8]" />
                    <span>هنطلب إذنك عند المشاركة</span>
                  </span>
                </div>
              </div>

              <div className="relative aspect-video max-h-64 w-full overflow-hidden rounded-xl border border-white/[0.06] bg-[#050A18] grid place-items-center">
                <video
                  ref={screenElRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full object-contain ${screenTesting ? 'block' : 'hidden'}`}
                />
                {!screenTesting && (
                  <div className="flex flex-col items-center gap-2 px-4 text-center text-sm text-[#A8B6D8]">
                    <MonitorOff className="h-6 w-6" />
                    <span>جرّب مشاركة شاشتك هنا قبل الحصة</span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => (screenTesting ? stopScreenTest() : void startScreenTest())}
                className={`inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl text-sm font-bold transition-colors cursor-pointer sm:w-auto sm:px-6 ${
                  screenTesting
                    ? 'border border-[#FB7185]/40 bg-[#FB7185]/15 text-[#FB7185]'
                    : 'border border-white/15 bg-[#101B36] text-[#F4F7FF]'
                }`}
              >
                {screenTesting ? <MonitorOff className="h-4 w-4" /> : <MonitorUp className="h-4 w-4 text-[#38BDF8]" />}
                <span>{screenTesting ? 'وقّف مشاركة الشاشة' : 'جرّب مشاركة شاشتك'}</span>
              </button>
            </section>
          </div>
        ) : (
          <section className="nb-card p-5 sm:p-6">
            <div ref={boardHostRef} className="nb-settings-embedded" />
          </section>
        )}
      </div>
    </OrbitShell>
  );
};
