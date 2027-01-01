import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GraduationCap, Mic, MicOff, MonitorOff, MonitorUp, RefreshCw, ShieldCheck, Sliders, Users, Video, VideoOff } from 'lucide-react';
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
import { supabase } from '../lib/supabase.js';
import { useAuth } from '../state/auth';
import { formatGroupScheduleSlots } from '../lib/classroom-helpers';
import type { RegistrationTeacherOption } from '../types/classroom';

type SettingsTab = 'av' | 'board';


const TeachersGroupsSection: React.FC = () => {
  const { user, profile, submitStudentOnboarding } = useAuth();
  const [directory, setDirectory] = useState<RegistrationTeacherOption[]>([]);
  const [memberGroupIds, setMemberGroupIds] = useState<Set<string>>(new Set());
  const [pendingGroupIds, setPendingGroupIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busyGroupId, setBusyGroupId] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!supabase || !user) { setLoading(false); return; }
    setLoading(true);
    const [dirRes, memRes, reqRes] = await Promise.all([
      supabase.rpc('get_registration_directory'),
      supabase.from('group_members').select('group_id').eq('student_id', user.id),
      supabase.from('student_join_requests').select('group_id,status').eq('student_id', user.id)
    ]);
    if (Array.isArray(dirRes.data)) {
      setDirectory((dirRes.data as RegistrationTeacherOption[]).map((t) => ({ ...t, groups: Array.isArray(t.groups) ? t.groups : [] })));
    }
    setMemberGroupIds(new Set((memRes.data || []).map((m: any) => m.group_id)));
    setPendingGroupIds(new Set((reqRes.data || []).filter((r: any) => r.status === 'pending').map((r: any) => r.group_id)));
    setLoading(false);
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  if (!user || profile?.role !== 'student') return null;

  const join = async (teacherId: string, groupId: string, groupName: string) => {
    setMsg(''); setErr(''); setBusyGroupId(groupId);
    const res = await submitStudentOnboarding({ teacherId, groupId, paymentPlan: 'per_session' });
    setBusyGroupId('');
    if (res.error) { setErr(res.error); return; }
    setMsg(res.autoApproved ? `مبروك يا بطل! بقيت في مجموعة «${groupName}» على طول.` : `طلبك وصل للمستر عشان تنضم لـ«${groupName}»، هيوافق عليك قريب.`);
    await load();
  };

  const leave = async (groupId: string, groupName: string) => {
    if (!supabase || !user) return;
    setMsg(''); setErr(''); setBusyGroupId(groupId);
    const { error } = await supabase.from('group_members').delete().eq('group_id', groupId).eq('student_id', user.id);
    setBusyGroupId('');
    if (error) { setErr('مقدرناش نطلعك من المجموعة دلوقتي، جرّب تاني.'); return; }
    setMsg(`طلعت من مجموعة «${groupName}». تقدر ترجع أي وقت.`);
    await load();
  };

  return (
    <section className="nb-card p-5 space-y-4">
      <div className="flex items-center gap-2.5">
        <GraduationCap className="h-5 w-5 text-[#FBBF24]" />
        <div>
          <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>مدرسيني ومجموعاتي</h2>
          <p className="text-sm leading-relaxed text-[#A8B6D8]">اختار مسترك ومجموعتك، أو اشترك مع أكتر من مستر. لو سجلت برايفت من غير مجموعة، اختار من هنا أي وقت.</p>
        </div>
      </div>
      {msg && <div className="rounded-xl border border-[#34D399]/30 bg-[#34D399]/10 p-3.5 text-sm text-[#34D399]">{msg}</div>}
      {err && <div className="rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm text-[#FB7185]">{err}</div>}
      {loading ? (
        <p className="text-sm text-[#A8B6D8]">لحظة، بنجهز قائمة المسترين…</p>
      ) : directory.length === 0 ? (
        <p className="text-sm text-[#A8B6D8]">لسه مفيش مسترين متاحين دلوقتي.</p>
      ) : (
        <div className="space-y-4">
          {directory.map((t) => (
            <div key={t.teacher_id} className="rounded-xl border border-white/[0.08] bg-[#050A18] p-4 space-y-3">
              <div className="flex items-center gap-2 font-bold text-[#F4F7FF]">
                <Users className="h-4 w-4 text-[#38BDF8]" /> {t.full_name}
              </div>
              {t.groups.length === 0 ? (
                <p className="text-sm text-[#A8B6D8]">لسه مفيش مجموعات للمستر ده، هيعملك مجموعة مخصوص لو انت برايفت.</p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {t.groups.map((g) => {
                    const joined = memberGroupIds.has(g.id);
                    const pending = pendingGroupIds.has(g.id);
                    const closed = g.is_open_for_join === false || Boolean(g.is_full);
                    return (
                      <div key={g.id} className="rounded-lg border border-white/[0.08] bg-[#0A1226] p-3.5 space-y-2">
                        <div className="font-bold text-[#F4F7FF]">{g.name}{g.subject ? ` · ${g.subject}` : ''}</div>
                        {formatGroupScheduleSlots(g) && <div className="text-sm text-[#C9D6F5]">مواعيد الحصص: {formatGroupScheduleSlots(g)}</div>}
                        <div className="text-sm text-[#A8B6D8]">{g.current_students_count ?? 0} طالب{g.max_students ? ` من ${g.max_students}` : ''}</div>
                        {joined ? (
                          <button type="button" disabled={busyGroupId === g.id} onClick={() => void leave(g.id, g.name)}
                            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/10 px-3 text-sm font-bold text-[#FB7185] disabled:opacity-50 cursor-pointer">
                            {busyGroupId === g.id ? 'ثواني…' : 'أنا في المجموعة دي — اطلع منها'}
                          </button>
                        ) : pending ? (
                          <div className="flex min-h-[44px] items-center justify-center rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-3 text-sm font-bold text-[#FBBF24]">طلبك مستني موافقة المستر</div>
                        ) : (
                          <button type="button" disabled={closed || busyGroupId === g.id} onClick={() => void join(t.teacher_id, g.id, g.name)}
                            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#2E7CF6] px-3 text-sm font-bold text-white disabled:opacity-50 cursor-pointer">
                            {busyGroupId === g.id ? 'بنبعت طلبك…' : closed ? 'المجموعة مقفولة دلوقتي' : 'اشترك في المجموعة دي'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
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
          </div>
        </div>

        {activeTab === 'av' ? (
          <div className="space-y-6">
            <TeachersGroupsSection />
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
