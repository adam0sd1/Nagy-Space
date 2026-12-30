import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, MonitorOff, MonitorUp, RefreshCw, ShieldCheck, Sliders, Video, VideoOff } from 'lucide-react';
import {
  type PermissionStateValue,
  requestCameraStream,
  requestMicrophoneStream,
  requestScreenShareStream,
  stopMediaStream,
  watchMediaPermission
} from '../core/media-permissions';
import { getMediaPrefs, saveMediaPrefs } from '../core/storage';

type SettingsTab = 'av' | 'board';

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
      setDeviceErr('المتصفح الحالي لا يدعم واجهة أجهزة الصوت والفيديو.');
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
      setDeviceErr('تعذر قراءة قائمة الأجهزة المتصلة.');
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
      setDeviceErr(err?.message || 'تم رفض إذن الميكروفون أو تعذر تشغيله. تحقق من أذونات المتصفح.');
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
      setDeviceErr(err?.message || 'تم رفض إذن الكاميرا أو تعذر فتحها. تحقق من أذونات المتصفح.');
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
      setDeviceErr(err?.message || 'لم يتم منح إذن مشاركة الشاشة أو تم إلغاء الاختيار.');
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
    <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#070B16] px-4 py-10 text-[#EEF2FF] sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-extrabold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              الإعدادات العامة
            </h1>
            <p className="mt-1 text-sm text-[#93A4C8]">
              فحص الميكروفون والكاميرا، وتخصيص لوحات السبورة والخطوط العربية والأدوات.
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-[#94B3FF]/15 bg-[#0F172C] p-1 self-start">
            <button
              type="button"
              onClick={() => setActiveTab('av')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
                activeTab === 'av' ? 'bg-[#2D7DFF] text-white' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
              }`}
            >
              <Mic className="h-3.5 w-3.5" />
              <span>الصوت والكاميرا</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('board')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
                activeTab === 'board' ? 'bg-[#2D7DFF] text-white' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>السبورة والخطوط والأدوات</span>
            </button>
          </div>
        </div>

        {activeTab === 'av' ? (
          <div className="space-y-6">
            {deviceErr && (
              <div className="rounded-xl border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 p-3.5 text-xs text-[#ff7b7b]">
                {deviceErr}
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Microphone Card */}
              <section className="rounded-2xl border border-white/10 bg-[#161922] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Mic className="h-4 w-4 text-[#7aa2ff]" />
                    <h2 className="text-base font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      الميكروفون ومستوى الصوت
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[11px] font-semibold ${
                        micPerm === 'granted'
                          ? 'text-[#5fd4a0]'
                          : micPerm === 'denied'
                          ? 'text-[#ff7b7b]'
                          : 'text-[#8b93a7]'
                      }`}
                    >
                      {micPerm === 'granted' ? 'مصرّح به' : micPerm === 'denied' ? 'مرفوض' : 'يُطلب عند التشغيل'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void refreshDevices()}
                      title="تحديث الأجهزة"
                      className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-[#1f2331] text-[#8b93a7] hover:text-[#e7e9f0] cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="sel-mic" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                    مصدر الإدخال الصوتي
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
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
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

                <div className="space-y-2 rounded-xl border border-white/[0.06] bg-[#0f1117] p-3.5">
                  <div className="flex items-center justify-between text-xs text-[#8b93a7]">
                    <span>مؤشر التقاط الصوت المباشر</span>
                    <span className="font-mono nb-tabular text-[#7aa2ff]">{micLevel}%</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#1f2331]">
                    <div
                      className="h-full rounded-full transition-[width] duration-75"
                      style={{
                        width: `${micLevel}%`,
                        background:
                          micLevel > 75 ? '#f2c25b' : micLevel > 25 ? '#5fd4a0' : '#7aa2ff'
                      }}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => (micTesting ? stopMicTest() : void startMicTest())}
                  className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                    micTesting
                      ? 'border border-[#ff7b7b]/40 bg-[#ff7b7b]/15 text-[#ff7b7b]'
                      : 'bg-[#7aa2ff] text-[#0b1020] hover:brightness-110'
                  }`}
                >
                  {micTesting ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  <span>{micTesting ? 'إيقاف اختبار الميكروفون' : 'بدء اختبار الميكروفون'}</span>
                </button>
              </section>

              {/* Camera Card */}
              <section className="rounded-2xl border border-white/10 bg-[#161922] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Video className="h-4 w-4 text-[#5fd4a0]" />
                    <h2 className="text-base font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      الكاميرا والمعاينة المرئية
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[11px] font-semibold ${
                        camPerm === 'granted'
                          ? 'text-[#5fd4a0]'
                          : camPerm === 'denied'
                          ? 'text-[#ff7b7b]'
                          : 'text-[#8b93a7]'
                      }`}
                    >
                      {camPerm === 'granted' ? 'مصرّح بها' : camPerm === 'denied' ? 'مرفوضة' : 'تُطلب عند التشغيل'}
                    </span>
                    {camInfo && <span className="font-mono text-[11px] text-[#8b93a7] nb-tabular">{camInfo}</span>}
                  </div>
                </div>

                <div>
                  <label htmlFor="sel-cam" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                    جهاز الكاميرا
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
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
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

                <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.06] bg-[#0f1117] grid place-items-center">
                  <video
                    ref={videoElRef}
                    autoPlay
                    playsInline
                    muted
                    className={`h-full w-full object-cover ${camTesting ? 'block' : 'hidden'}`}
                  />
                  {!camTesting && (
                    <div className="flex flex-col items-center gap-2 text-xs text-[#5b6378]">
                      <VideoOff className="h-6 w-6" />
                      <span>اضغط «تشغيل المعاينة» للتحقق من الصورة</span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => (camTesting ? stopCamTest() : void startCamTest())}
                  className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                    camTesting
                      ? 'border border-[#ff7b7b]/40 bg-[#ff7b7b]/15 text-[#ff7b7b]'
                      : 'border border-white/15 bg-[#1f2331] text-[#e7e9f0] hover:bg-[#282d3e]'
                  }`}
                >
                  {camTesting ? <VideoOff className="h-4 w-4" /> : <Video className="h-4 w-4 text-[#5fd4a0]" />}
                  <span>
                    {camTesting
                      ? 'إيقاف الكاميرا'
                      : camPerm === 'granted'
                      ? 'تشغيل المعاينة'
                      : 'طلب الإذن وتشغيل المعاينة'}
                  </span>
                </button>
              </section>
            </div>

            {/* Screen Share On-Demand Permission & Preview Card */}
            <section className="rounded-2xl border border-white/10 bg-[#161922] p-5 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2.5">
                  <MonitorUp className="h-4 w-4 text-[#7aa2ff]" />
                  <div>
                    <h2 className="text-base font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                      مشاركة الشاشة (عند الاستخدام)
                    </h2>
                    <p className="text-xs text-[#8b93a7]">
                      يُطلب إذن مشاركة الشاشة من المتصفح لحظة النقر فقط لاختيار النافذة أو الشاشة المطلوبة.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {screenInfo && <span className="font-mono text-[11px] text-[#8b93a7] nb-tabular">{screenInfo}</span>}
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#8b93a7]">
                    <ShieldCheck className="h-3.5 w-3.5 text-[#7aa2ff]" />
                    <span>يُطلب عند المشاركة</span>
                  </span>
                </div>
              </div>

              <div className="relative aspect-video max-h-64 w-full overflow-hidden rounded-xl border border-white/[0.06] bg-[#0f1117] grid place-items-center">
                <video
                  ref={screenElRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full object-contain ${screenTesting ? 'block' : 'hidden'}`}
                />
                {!screenTesting && (
                  <div className="flex flex-col items-center gap-2 text-xs text-[#5b6378]">
                    <MonitorOff className="h-6 w-6" />
                    <span>اضغط «طلب الإذن ومشاركة الشاشة» لاختبار العرض</span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => (screenTesting ? stopScreenTest() : void startScreenTest())}
                className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl text-xs font-bold transition-colors cursor-pointer sm:w-auto sm:px-6 ${
                  screenTesting
                    ? 'border border-[#ff7b7b]/40 bg-[#ff7b7b]/15 text-[#ff7b7b]'
                    : 'border border-white/15 bg-[#1f2331] text-[#e7e9f0] hover:bg-[#282d3e]'
                }`}
              >
                {screenTesting ? <MonitorOff className="h-4 w-4" /> : <MonitorUp className="h-4 w-4 text-[#7aa2ff]" />}
                <span>{screenTesting ? 'إيقاف مشاركة الشاشة' : 'طلب الإذن ومشاركة الشاشة'}</span>
              </button>
            </section>
          </div>
        ) : (
          <section className="rounded-2xl border border-white/10 bg-[#161922] p-5 sm:p-6">
            <div ref={boardHostRef} className="nb-settings-embedded" />
          </section>
        )}
      </div>
    </main>
  );
};
