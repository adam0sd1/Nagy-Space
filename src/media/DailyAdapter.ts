import DailyIframe, {
  type DailyCall,
  type DailyEventObjectActiveSpeakerChange,
  type DailyEventObjectNetworkQualityEvent,
  type DailyEventObjectParticipant,
  type DailyEventObjectParticipantLeft,
  type DailyEventObjectTrack,
  type DailyParticipant
} from '@daily-co/daily-js';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { setActiveRoomStreams } from '../core/media-permissions';
import { getMediaPrefs } from '../core/storage';
import { invokeEdgeFunction, supabase } from '../lib/supabase.js';
import { awardAuto } from '../lib/gamification.js';
import type { SessionRow } from '../types/classroom';
import {
  TypedEmitter,
  type ForceMutedPayload,
  type MediaAdapter,
  type MediaConnectionQuality,
  type MediaDeviceSelection,
  type MediaParticipantState,
  type MediaPermissionFlags,
  type MediaTrackEventPayload,
  type MediaTrackKind,
  type MediaTrackRemovedPayload,
  type MediaUserProfile,
  type ToggleScreenOptions
} from './MediaAdapter';

type AdapterEvents = {
  participants: (participants: MediaParticipantState[]) => void;
  trackAdded: (payload: MediaTrackEventPayload) => void;
  trackRemoved: (payload: MediaTrackRemovedPayload) => void;
  activeSpeaker: (userId: string | null) => void;
  quality: (overall: MediaConnectionQuality, byUser?: Record<string, MediaConnectionQuality>) => void;
  forceMuted: (payload: ForceMutedPayload) => void;
  pinned: (userId: string | null) => void;
  error: (err: unknown, kind: 'microphone' | 'camera' | 'screen') => void;
};

interface ParticipantPermState {
  micAllowed: boolean;
  camAllowed: boolean;
  screenAllowed: boolean;
}

function mapDailyQuality(
  threshold?: 'good' | 'low' | 'very-low' | string
): MediaConnectionQuality {
  if (threshold === 'good') return 'good';
  if (threshold === 'low') return 'fair';
  if (threshold === 'very-low') return 'poor';
  return 'unknown';
}

/** Daily custom-track name for the virtual-mic (AI agent) audio track. */
const AGENT_TRACK_NAME = 'ai-agent';

function mapDailyTrackKind(type: string): MediaTrackKind | null {
  if (type === 'audio') return 'audio';
  if (type === 'video') return 'video';
  if (type === 'screenVideo') return 'screenVideo';
  if (type === 'screenAudio') return 'screenAudio';
  // Custom tracks surface with their trackName as the event `type` and as a
  // key in participant.tracks (DailyParticipantTracks allows string keys).
  if (type === AGENT_TRACK_NAME) return 'agentAudio';
  return null;
}

export class DailyAdapter implements MediaAdapter {
  readonly provider = 'daily' as const;

  private emitter = new TypedEmitter<AdapterEvents>();
  private call: DailyCall | null = null;
  private session: SessionRow | null = null;
  private profile: MediaUserProfile | null = null;
  private channel: RealtimeChannel | null = null;
  private disposed = false;

  private localPerms: MediaPermissionFlags = { mic: false, cam: false, screen: false };
  private peerPerms = new Map<string, ParticipantPermState>();
  private pinnedUserId: string | null = null;
  private activeSpeakerUserId: string | null = null;
  private audioLevels = new Map<string, number>();
  private overallQuality: MediaConnectionQuality = 'unknown';

  private audioLevelTimer: ReturnType<typeof setInterval> | null = null;
  private lastMicLogAt = 0;

  // Virtual-mic (AI agent) audio, published as a Daily custom track.
  // Caller-owned: never stopped here, only unpublished. Kept across a
  // (re)join so a publish requested before joining goes live on join.
  private localAgentTrack: MediaStreamTrack | null = null;
  private localAgentStream: MediaStream | null = null;

  async connect(
    session: SessionRow,
    userProfile: MediaUserProfile,
    initialPerms?: MediaPermissionFlags
  ): Promise<void> {
    if (this.call) await this.disconnect();
    this.disposed = false;
    this.session = session;
    this.profile = userProfile;
    this.localPerms =
      userProfile.role === 'teacher'
        ? { mic: true, cam: true, screen: true }
        : initialPerms || { mic: false, cam: false, screen: false };

    // 1. Subscribe to companion Supabase Realtime channel so permission sync, pin & force-mute match P2P identically
    if (supabase) {
      const ch = supabase.channel(`rtc-daily:${session.id}`, {
        config: { broadcast: { self: false } }
      });
      ch.on('broadcast', { event: 'media-cmd' }, ({ payload }: any) => {
        if (this.disposed || !payload || !this.profile) return;
        void this.handleTeacherCommand(payload);
      });
      this.channel = ch;
      ch.subscribe();

      // Seed existing participant permission flags for teacher UI parity
      const { data: partRows } = await supabase
        .from('session_participants')
        .select('user_id, mic_allowed, cam_allowed, screen_allowed')
        .eq('session_id', session.id)
        .eq('status', 'admitted');
      if (partRows) {
        for (const r of partRows) {
          this.peerPerms.set(r.user_id, {
            micAllowed: Boolean(r.mic_allowed),
            camAllowed: Boolean(r.cam_allowed),
            screenAllowed: Boolean(r.screen_allowed)
          });
        }
      }
    }

    // 2. Call Edge Function `daily-session` to get roomUrl & meeting token
    const res = (await invokeEdgeFunction('daily-session', {
      sessionId: session.id
    })) as {
      provider: 'p2p' | 'daily';
      roomUrl?: string;
      token?: string;
    };

    if (res?.provider === 'p2p') {
      // Edge function updated session.media_provider to 'p2p'; Realtime listener switches adapter automatically.
      return;
    }

    if (!res?.roomUrl || !res?.token) {
      throw new Error('لم تُرجع دالة daily-session رابط الغرفة أو رمز الدخول.');
    }

    if (this.disposed) return;

    // 3. Create custom headless Daily CallObject (100% custom UI identical to P2P)
    const call = DailyIframe.createCallObject({
      strictMode: false
    });
    this.call = call;

    call.on('joined-meeting', () => {
      if (this.disposed) return;
      // Publish agent audio requested before the join completed.
      if (this.localAgentTrack && this.localAgentStream) {
        void this.publishAgentAudio(this.localAgentTrack, this.localAgentStream);
      }
      void this.applySelectedInputDevices();
      void call.startLocalAudioLevelObserver(180).catch(() => {});
      void call.startRemoteParticipantsAudioLevelObserver(180).catch(() => {});
      this.syncRecorderStreams();
      this.emitParticipants();
    });

    call.on('participant-joined', (ev?: DailyEventObjectParticipant) => {
      if (this.disposed || !ev?.participant) return;
      this.emitParticipants();
    });

    call.on('participant-updated', (ev?: DailyEventObjectParticipant) => {
      if (this.disposed || !ev?.participant) return;
      if (ev.participant.local) {
        this.syncRecorderStreams();
      }
      this.emitParticipants();
    });

    call.on('participant-left', (ev?: DailyEventObjectParticipantLeft) => {
      if (this.disposed || !ev?.participant) return;
      const uid = this.resolveUserId(ev.participant);
      this.audioLevels.delete(uid);
      if (this.pinnedUserId === uid) {
        this.pinnedUserId = null;
        this.emitter.emit('pinned', null);
      }
      this.emitParticipants();
    });

    call.on('track-started', (ev?: DailyEventObjectTrack) => {
      if (this.disposed || !ev?.participant || !ev.track) return;
      const kind = mapDailyTrackKind(ev.type);
      const uid = this.resolveUserId(ev.participant);
      if (kind && !ev.participant.local) {
        this.emitter.emit('trackAdded', { userId: uid, kind, track: ev.track });
      }
      if (ev.participant.local) {
        this.syncRecorderStreams();
      }
      this.emitParticipants();
    });

    call.on('track-stopped', (ev?: DailyEventObjectTrack) => {
      if (this.disposed || !ev?.participant) return;
      const kind = mapDailyTrackKind(ev.type);
      const uid = this.resolveUserId(ev.participant);
      if (kind && !ev.participant.local) {
        this.emitter.emit('trackRemoved', { userId: uid, kind });
      }
      if (ev.participant.local) {
        this.syncRecorderStreams();
      }
      this.emitParticipants();
    });

    call.on('active-speaker-change', (ev?: DailyEventObjectActiveSpeakerChange) => {
      if (this.disposed) return;
      const peerId = ev?.activeSpeaker?.peerId;
      const mapped = peerId ? this.mapSessionIdToUserId(peerId) : null;
      this.activeSpeakerUserId = mapped;
      this.emitter.emit('activeSpeaker', mapped);
      this.emitParticipants();
    });

    call.on('network-quality-change', (ev?: DailyEventObjectNetworkQualityEvent) => {
      if (this.disposed || !ev) return;
      this.overallQuality = mapDailyQuality(ev.threshold);
      const byUser: Record<string, MediaConnectionQuality> = {};
      for (const p of this.getParticipants()) {
        byUser[p.userId] = p.isLocal ? this.overallQuality : p.quality;
      }
      this.emitter.emit('quality', this.overallQuality, byUser);
      this.emitParticipants();
    });

    await call.join({
      url: res.roomUrl,
      token: res.token,
      startAudioOff: true,
      startVideoOff: true,
      userName: userProfile.full_name,
      userData: { userId: userProfile.id, role: userProfile.role }
    });

    this.startAudioLevelPolling();
  }

  async disconnect(): Promise<void> {
    this.disposed = true;
    if (this.audioLevelTimer) {
      clearInterval(this.audioLevelTimer);
      this.audioLevelTimer = null;
    }

    const call = this.call;
    this.call = null;
    if (call) {
      try {
        call.stopLocalAudioLevelObserver();
        call.stopRemoteParticipantsAudioLevelObserver();
      } catch {}
      try {
        await call.leave();
      } catch {}
      try {
        await call.destroy();
      } catch {}
    }

    setActiveRoomStreams({ audio: null, camera: null, screen: null });

    if (supabase && this.channel) {
      void supabase.removeChannel(this.channel);
      this.channel = null;
    }

    // Leaving the call drops the custom track; just forget our reference
    // (the caller's track itself is not stopped).
    this.localAgentTrack = null;
    this.localAgentStream = null;
    this.audioLevels.clear();
    this.peerPerms.clear();
    this.pinnedUserId = null;
    this.activeSpeakerUserId = null;
    this.emitter.emit('participants', []);
  }

  async toggleMic(enabled: boolean, deviceId?: string): Promise<boolean> {
    if (!this.call || !this.profile) return false;
    if (enabled && this.profile.role === 'student' && !this.localPerms.mic) {
      this.emitter.emit('forceMuted', {
        kind: 'audio',
        reason: 'لم يمنحك المعلم إذن تشغيل الميكروفون بعد',
        byTeacher: true
      });
      return false;
    }
    try {
      if (enabled && deviceId) {
        await this.call.setInputDevicesAsync({ audioDeviceId: deviceId });
      }
      this.call.setLocalAudio(enabled);
      this.syncRecorderStreams();
      this.emitParticipants();
      return enabled;
    } catch (err) {
      this.emitter.emit('error', err, 'microphone');
      return false;
    }
  }

  async publishAgentAudio(track: MediaStreamTrack, stream: MediaStream): Promise<boolean> {
    if (!track || track.kind !== 'audio' || track.readyState !== 'live') return false;
    if (this.profile?.role === 'student' && !this.localPerms.mic) {
      this.emitter.emit('forceMuted', {
        kind: 'audio',
        reason: 'لم يمنحك المعلم إذن تشغيل الميكروفون بعد',
        byTeacher: true
      });
      return false;
    }
    this.localAgentTrack = track;
    this.localAgentStream = stream;
    // startCustomTrack must be called after join(); if we are not in the
    // meeting yet, the joined-meeting handler publishes the stored track.
    if (!this.call || this.call.meetingState() !== 'joined-meeting') {
      return true;
    }
    try {
      // Same trackName replaces any previous agent track; the real mic
      // ('audio') is a separate track and is left untouched.
      await this.call.startCustomTrack({ track, trackName: AGENT_TRACK_NAME, mode: 'speech' });
      this.emitParticipants();
      return true;
    } catch (err) {
      console.warn('[DailyAdapter] publishAgentAudio failed:', err);
      return false;
    }
  }

  async stopAgentAudio(): Promise<void> {
    const hadAgent = Boolean(this.localAgentTrack);
    this.localAgentTrack = null;
    this.localAgentStream = null;
    if (!hadAgent || !this.call) return;
    try {
      await this.call.stopCustomTrack(AGENT_TRACK_NAME);
    } catch {}
    this.emitParticipants();
  }

  async toggleCam(enabled: boolean, deviceId?: string): Promise<boolean> {
    if (!this.call || !this.profile) return false;
    if (enabled && this.profile.role === 'student' && !this.localPerms.cam) {
      this.emitter.emit('forceMuted', {
        kind: 'video',
        reason: 'لم يمنحك المعلم إذن تشغيل الكاميرا بعد',
        byTeacher: true
      });
      return false;
    }
    try {
      if (enabled && deviceId) {
        await this.call.setInputDevicesAsync({ videoDeviceId: deviceId });
      }
      this.call.setLocalVideo(enabled);
      this.syncRecorderStreams();
      this.emitParticipants();
      return enabled;
    } catch (err) {
      this.emitter.emit('error', err, 'camera');
      return false;
    }
  }

  async toggleScreenShare(enabled: boolean, opts?: ToggleScreenOptions): Promise<boolean> {
    if (!this.call || !this.profile) return false;
    if (enabled && this.profile.role === 'student' && !this.localPerms.screen) {
      this.emitter.emit('forceMuted', {
        kind: 'screen',
        reason: 'لم يمنحك المعلم إذن مشاركة الشاشة بعد',
        byTeacher: true
      });
      return false;
    }
    if (!enabled) {
      await this.call.stopScreenShare();
      this.syncRecorderStreams();
      this.emitParticipants();
      return false;
    }
    try {
      if (opts?.fallbackStream) {
        await this.call.startScreenShare({ mediaStream: opts.fallbackStream });
      } else {
        const withAudio = opts?.withAudio ?? true;
        await this.call.startScreenShare({
          displayMediaOptions: {
            video: true,
            audio: withAudio,
            systemAudio: withAudio ? 'include' : 'exclude',
            selfBrowserSurface: 'include',
            surfaceSwitching: 'include'
          }
        });
      }
      this.syncRecorderStreams();
      this.emitParticipants();
      return true;
    } catch (err) {
      this.emitter.emit('error', err, 'screen');
      return false;
    }
  }

  async setDevices(devices: MediaDeviceSelection): Promise<void> {
    if (!this.call) return;
    if (devices.audioInputId || devices.videoInputId) {
      await this.call.setInputDevicesAsync({
        ...(devices.audioInputId ? { audioDeviceId: devices.audioInputId } : {}),
        ...(devices.videoInputId ? { videoDeviceId: devices.videoInputId } : {})
      });
    }
    if (devices.audioOutputId) {
      await this.call.setOutputDeviceAsync({ outputDeviceId: devices.audioOutputId });
    }
  }

  applyLocalPermissions(perms: MediaPermissionFlags): void {
    if (!this.profile) return;
    if (this.profile.role === 'teacher') {
      this.localPerms = { mic: true, cam: true, screen: true };
      return;
    }
    const prev = this.localPerms;
    this.localPerms = { ...perms };

    if (!perms.mic && this.localAgentTrack) {
      // Agent audio must not bypass a revoked mic permission.
      void this.stopAgentAudio();
    }
    if (this.call) {
      if (!perms.mic && this.call.localAudio()) {
        this.call.setLocalAudio(false);
        if (prev.mic) {
          this.emitter.emit('forceMuted', {
            kind: 'audio',
            reason: 'تم إلغاء إذن الميكروفون من قبل المعلم',
            byTeacher: true
          });
        }
      }
      if (!perms.cam && this.call.localVideo()) {
        this.call.setLocalVideo(false);
        if (prev.cam) {
          this.emitter.emit('forceMuted', {
            kind: 'video',
            reason: 'تم إلغاء إذن الكاميرا من قبل المعلم',
            byTeacher: true
          });
        }
      }
      if (!perms.screen && this.call.localScreenVideo()) {
        this.call.stopScreenShare();
        if (prev.screen) {
          this.emitter.emit('forceMuted', {
            kind: 'screen',
            reason: 'تم إيقاف مشاركة الشاشة من قبل المعلم',
            byTeacher: true
          });
        }
      }
    }

    this.emitParticipants();
  }

  getPinnedParticipantId(): string | null {
    return this.pinnedUserId;
  }

  getParticipants(): MediaParticipantState[] {
    if (!this.call) return [];
    const obj = this.call.participants();
    const list: MediaParticipantState[] = [];

    for (const p of Object.values(obj)) {
      if (!p) continue;
      const uid = this.resolveUserId(p);
      const isLocal = Boolean(p.local);
      const role: 'teacher' | 'student' =
        p.owner || (p.userData as any)?.role === 'teacher' ? 'teacher' : 'student';

      const audioTrack = p.tracks?.audio?.persistentTrack || p.tracks?.audio?.track || null;
      const videoTrack = p.tracks?.video?.persistentTrack || p.tracks?.video?.track || null;
      const screenVideoTrack =
        p.tracks?.screenVideo?.persistentTrack || p.tracks?.screenVideo?.track || null;
      const screenAudioTrack =
        p.tracks?.screenAudio?.persistentTrack || p.tracks?.screenAudio?.track || null;
      // Virtual-mic (AI agent) custom track, keyed by its trackName.
      const agentTrackState = p.tracks?.[AGENT_TRACK_NAME];
      const agentAudioTrack =
        agentTrackState?.persistentTrack || agentTrackState?.track || null;
      const agentAudioEnabled =
        (agentTrackState?.state === 'playable' || agentTrackState?.state === 'sendable') &&
        Boolean(agentAudioTrack);

      const audioEnabled =
        (p.tracks?.audio?.state === 'playable' || p.tracks?.audio?.state === 'sendable') &&
        Boolean(audioTrack);
      const videoEnabled =
        (p.tracks?.video?.state === 'playable' || p.tracks?.video?.state === 'sendable') &&
        Boolean(videoTrack);
      const screenEnabled =
        (p.tracks?.screenVideo?.state === 'playable' || p.tracks?.screenVideo?.state === 'sendable') &&
        Boolean(screenVideoTrack);
      const screenAudioEnabled =
        (p.tracks?.screenAudio?.state === 'playable' || p.tracks?.screenAudio?.state === 'sendable') &&
        Boolean(screenAudioTrack);

      const savedPerm = this.peerPerms.get(uid);
      const micAllowed =
        role === 'teacher' ? true : isLocal ? this.localPerms.mic : savedPerm?.micAllowed ?? true;
      const camAllowed =
        role === 'teacher' ? true : isLocal ? this.localPerms.cam : savedPerm?.camAllowed ?? true;
      const screenAllowed =
        role === 'teacher' ? true : isLocal ? this.localPerms.screen : savedPerm?.screenAllowed ?? false;

      const lvl = this.audioLevels.get(uid) || 0;
      list.push({
        userId: uid,
        name: p.user_name || (isLocal ? this.profile?.full_name || 'أنت' : 'مشارك'),
        role,
        isLocal,
        audioEnabled,
        videoEnabled,
        screenEnabled,
        micAllowed,
        camAllowed,
        screenAllowed,
        isSpeaking: audioEnabled && (this.activeSpeakerUserId === uid || lvl >= 14),
        audioLevel: lvl,
        quality: isLocal ? this.overallQuality : mapDailyQuality(p.networkThreshold || p.networkQualityState),
        pinned: this.pinnedUserId === uid,
        audioTrack: audioEnabled ? audioTrack : null,
        videoTrack: videoEnabled ? videoTrack : null,
        screenVideoTrack: screenEnabled ? screenVideoTrack : null,
        screenAudioTrack: screenAudioEnabled ? screenAudioTrack : null,
        agentAudioTrack: agentAudioEnabled ? agentAudioTrack : null
      });
    }

    return list.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'teacher' ? -1 : 1;
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return a.name.localeCompare(b.name, 'ar');
    });
  }

  // Unified Teacher Commands
  async muteStudent(userId: string): Promise<void> {
    if (!this.isTeacher() || !this.call) return;
    const dailySessId = this.findDailySessionId(userId);
    if (dailySessId) {
      this.call.updateParticipant(dailySessId, { setAudio: false });
    }
    await this.sendTeacherCmd({ cmd: 'mute', targetUserId: userId });
  }

  async muteAllStudents(): Promise<void> {
    if (!this.isTeacher() || !this.call) return;
    const updates: Record<string, { setAudio: false }> = {};
    for (const p of Object.values(this.call.participants())) {
      if (p && !p.local && !p.owner) {
        updates[p.session_id] = { setAudio: false };
      }
    }
    if (Object.keys(updates).length) {
      this.call.updateParticipants(updates);
    }
    await this.sendTeacherCmd({ cmd: 'mute-all' });
  }

  async setStudentMediaPermission(
    userId: string,
    perms: Partial<MediaPermissionFlags>
  ): Promise<void> {
    if (!this.isTeacher() || !this.session) return;

    const prev = this.peerPerms.get(userId) || {
      micAllowed: false,
      camAllowed: false,
      screenAllowed: false
    };
    const next: ParticipantPermState = {
      micAllowed: typeof perms.mic === 'boolean' ? perms.mic : prev.micAllowed,
      camAllowed: typeof perms.cam === 'boolean' ? perms.cam : prev.camAllowed,
      screenAllowed: typeof perms.screen === 'boolean' ? perms.screen : prev.screenAllowed
    };
    this.peerPerms.set(userId, next);

    const dbPatch: Record<string, boolean> = {};
    if (typeof perms.mic === 'boolean') dbPatch.mic_allowed = perms.mic;
    if (typeof perms.cam === 'boolean') dbPatch.cam_allowed = perms.cam;
    if (typeof perms.screen === 'boolean') dbPatch.screen_allowed = perms.screen;

    if (supabase && Object.keys(dbPatch).length) {
      await supabase
        .from('session_participants')
        .update(dbPatch)
        .eq('session_id', this.session.id)
        .eq('user_id', userId);
    }

    if (this.call) {
      const dailySessId = this.findDailySessionId(userId);
      if (dailySessId) {
        const canSend: Array<
          'audio' | 'video' | 'screenAudio' | 'screenVideo' | 'customAudio'
        > = [];
        // customAudio rides with mic permission so agent audio is not
        // blocked by Daily's canSend gate when a student may speak.
        if (next.micAllowed) canSend.push('audio', 'customAudio');
        if (next.camAllowed) canSend.push('video');
        if (next.screenAllowed) canSend.push('screenVideo', 'screenAudio');
        this.call.updateParticipant(dailySessId, {
          ...(perms.mic === false ? { setAudio: false } : {}),
          ...(perms.cam === false ? { setVideo: false } : {}),
          ...(perms.screen === false ? { setScreenShare: false } : {}),
          updatePermissions: {
            canSend: canSend.length ? canSend : false
          }
        });
      }
    }

    await this.sendTeacherCmd({
      cmd: 'perm-update',
      targetUserId: userId,
      perms
    });
    this.emitParticipants();
  }

  async setAllMediaPermissions(perms: Partial<MediaPermissionFlags>): Promise<void> {
    if (!this.isTeacher() || !this.session) return;
    const dbPatch: Record<string, boolean> = {};
    if (typeof perms.mic === 'boolean') dbPatch.mic_allowed = perms.mic;
    if (typeof perms.cam === 'boolean') dbPatch.cam_allowed = perms.cam;
    if (typeof perms.screen === 'boolean') dbPatch.screen_allowed = perms.screen;

    if (supabase && Object.keys(dbPatch).length) {
      await supabase
        .from('session_participants')
        .update(dbPatch)
        .eq('session_id', this.session.id)
        .eq('status', 'admitted');
    }

    if (this.call) {
      const updates: Record<string, any> = {};
      for (const p of Object.values(this.call.participants())) {
        if (!p || p.local || p.owner) continue;
        const uid = this.resolveUserId(p);
        const prev = this.peerPerms.get(uid) || {
          micAllowed: false,
          camAllowed: false,
          screenAllowed: false
        };
        const next: ParticipantPermState = {
          micAllowed: typeof perms.mic === 'boolean' ? perms.mic : prev.micAllowed,
          camAllowed: typeof perms.cam === 'boolean' ? perms.cam : prev.camAllowed,
          screenAllowed: typeof perms.screen === 'boolean' ? perms.screen : prev.screenAllowed
        };
        this.peerPerms.set(uid, next);
        updates[p.session_id] = {
          ...(perms.mic === false ? { setAudio: false } : {}),
          ...(perms.cam === false ? { setVideo: false } : {}),
          ...(perms.screen === false ? { setScreenShare: false } : {})
        };
      }
      if (Object.keys(updates).length) {
        this.call.updateParticipants(updates);
      }
    }

    await this.sendTeacherCmd({ cmd: 'perm-update-all', perms });
    this.emitParticipants();
  }

  async stopStudentScreenShare(userId: string): Promise<void> {
    if (!this.isTeacher() || !this.call) return;
    const dailySessId = this.findDailySessionId(userId);
    if (dailySessId) {
      this.call.updateParticipant(dailySessId, { setScreenShare: false });
    }
    await this.sendTeacherCmd({ cmd: 'stop-screen', targetUserId: userId });
  }

  async pinParticipant(userId: string | null): Promise<void> {
    if (!this.isTeacher()) return;
    this.pinnedUserId = userId;
    this.emitter.emit('pinned', userId);
    this.emitParticipants();
    await this.sendTeacherCmd({ cmd: 'pin', pinnedUserId: userId });
  }

  async ejectStudent(userId: string): Promise<void> {
    if (!this.isTeacher() || !this.session) return;
    if (supabase) {
      await supabase
        .from('session_participants')
        .update({ status: 'kicked', mic_allowed: false, cam_allowed: false, screen_allowed: false })
        .eq('session_id', this.session.id)
        .eq('user_id', userId);
    }
    if (this.call) {
      const dailySessId = this.findDailySessionId(userId);
      if (dailySessId) {
        this.call.updateParticipant(dailySessId, { eject: true });
      }
    }
    await this.sendTeacherCmd({ cmd: 'eject', targetUserId: userId });
  }

  // Events
  onParticipantsChanged(cb: (participants: MediaParticipantState[]) => void): () => void {
    return this.emitter.on('participants', cb);
  }
  onTrackAdded(cb: (payload: MediaTrackEventPayload) => void): () => void {
    return this.emitter.on('trackAdded', cb);
  }
  onTrackRemoved(cb: (payload: MediaTrackRemovedPayload) => void): () => void {
    return this.emitter.on('trackRemoved', cb);
  }
  onActiveSpeaker(cb: (userId: string | null) => void): () => void {
    return this.emitter.on('activeSpeaker', cb);
  }
  onConnectionQuality(
    cb: (overall: MediaConnectionQuality, byUser?: Record<string, MediaConnectionQuality>) => void
  ): () => void {
    return this.emitter.on('quality', cb);
  }
  onForceMuted(cb: (payload: ForceMutedPayload) => void): () => void {
    return this.emitter.on('forceMuted', cb);
  }
  onPinnedChanged(cb: (pinnedUserId: string | null) => void): () => void {
    return this.emitter.on('pinned', cb);
  }
  onMediaError(cb: (err: unknown, kind: 'microphone' | 'camera' | 'screen') => void): () => void {
    return this.emitter.on('error', cb);
  }

  // ---- Helpers ----

  private isTeacher(): boolean {
    return this.profile?.role === 'teacher';
  }

  private resolveUserId(p: DailyParticipant): string {
    return p.user_id || (p.userData as any)?.userId || p.session_id;
  }

  private mapSessionIdToUserId(dailySessId: string): string | null {
    if (!this.call) return null;
    const obj = this.call.participants();
    for (const p of Object.values(obj)) {
      if (p && p.session_id === dailySessId) return this.resolveUserId(p);
    }
    return null;
  }

  private findDailySessionId(userId: string): string | null {
    if (!this.call) return null;
    const obj = this.call.participants();
    for (const p of Object.values(obj)) {
      if (p && this.resolveUserId(p) === userId) return p.session_id;
    }
    return null;
  }

  private async applySelectedInputDevices(): Promise<void> {
    if (!this.call) return;
    const prefs = getMediaPrefs();
    if (prefs.audioInputId || prefs.videoInputId) {
      try {
        await this.call.setInputDevicesAsync({
          ...(prefs.audioInputId ? { audioDeviceId: prefs.audioInputId } : {}),
          ...(prefs.videoInputId ? { videoDeviceId: prefs.videoInputId } : {})
        });
      } catch {}
    }
  }

  private async sendTeacherCmd(payload: Record<string, any>): Promise<void> {
    if (!this.channel || !this.profile) return;
    await this.channel.send({
      type: 'broadcast',
      event: 'media-cmd',
      payload: {
        ...payload,
        senderId: this.profile.id
      }
    });
  }

  private async handleTeacherCommand(payload: any): Promise<void> {
    if (!this.profile) return;
    const isTargetMe = !payload.targetUserId || payload.targetUserId === this.profile.id;

    if (payload.cmd === 'pin') {
      this.pinnedUserId = payload.pinnedUserId || null;
      this.emitter.emit('pinned', this.pinnedUserId);
      this.emitParticipants();
      return;
    }

    if (this.profile.role === 'teacher') return;

    if ((payload.cmd === 'mute' || payload.cmd === 'mute-all') && isTargetMe) {
      // A force-mute also silences any agent audio this student publishes.
      if (this.localAgentTrack) void this.stopAgentAudio();
      if (this.call?.localAudio()) {
        this.call.setLocalAudio(false);
        this.syncRecorderStreams();
        this.emitter.emit('forceMuted', {
          kind: 'audio',
          reason: 'قام المعلم بكتم صوتك',
          byTeacher: true
        });
      }
    } else if (payload.cmd === 'stop-screen' && isTargetMe) {
      if (this.call?.localScreenVideo()) {
        this.call.stopScreenShare();
        this.syncRecorderStreams();
        this.emitter.emit('forceMuted', {
          kind: 'screen',
          reason: 'أوقف المعلم مشاركة شاشتك',
          byTeacher: true
        });
      }
    } else if (
      (payload.cmd === 'perm-update' && isTargetMe) ||
      payload.cmd === 'perm-update-all'
    ) {
      const p = payload.perms || {};
      this.applyLocalPermissions({
        mic: typeof p.mic === 'boolean' ? p.mic : this.localPerms.mic,
        cam: typeof p.cam === 'boolean' ? p.cam : this.localPerms.cam,
        screen: typeof p.screen === 'boolean' ? p.screen : this.localPerms.screen
      });
    } else if (payload.cmd === 'eject' && isTargetMe) {
      await this.disconnect();
    }
  }

  private startAudioLevelPolling(): void {
    if (this.audioLevelTimer) clearInterval(this.audioLevelTimer);
    this.audioLevelTimer = setInterval(() => {
      if (!this.call || this.disposed || !this.profile) return;
      let changed = false;

      try {
        const localLvl = Math.min(100, Math.round((this.call.getLocalAudioLevel?.() || 0) * 140));
        const prev = this.audioLevels.get(this.profile.id) || 0;
        if (Math.abs(localLvl - prev) >= 4) {
          this.audioLevels.set(this.profile.id, localLvl);
          changed = true;
        }
        if (
          this.profile.role === 'student' &&
          this.session &&
          supabase &&
          this.call.localAudio() &&
          localLvl >= 16
        ) {
          const now = Date.now();
          if (now - this.lastMicLogAt >= 45_000) {
            this.lastMicLogAt = now;
            awardAuto(this.session.id, 'voice');
            void supabase.from('engagement_logs').insert({
              session_id: this.session.id,
              student_id: this.profile.id,
              event_type: 'mic_active',
              meta: { provider: 'daily', level: localLvl }
            });
          }
        }

        const remoteLvls = this.call.getRemoteParticipantsAudioLevel?.() || {};
        for (const [dailySessId, raw] of Object.entries(remoteLvls)) {
          const uid = this.mapSessionIdToUserId(dailySessId);
          if (!uid) continue;
          const lvl = Math.min(100, Math.round(Number(raw || 0) * 140));
          const old = this.audioLevels.get(uid) || 0;
          if (Math.abs(lvl - old) >= 4) {
            this.audioLevels.set(uid, lvl);
            changed = true;
          }
        }

        let loudestId: string | null = null;
        let loudestVal = 14;
        for (const [uid, lvl] of this.audioLevels.entries()) {
          if (lvl > loudestVal) {
            loudestVal = lvl;
            loudestId = uid;
          }
        }
        if (loudestId !== this.activeSpeakerUserId) {
          this.activeSpeakerUserId = loudestId;
          this.emitter.emit('activeSpeaker', loudestId);
          changed = true;
        }
      } catch {}

      if (changed) this.emitParticipants();
    }, 200);
  }

  private syncRecorderStreams(): void {
    if (!this.call) {
      setActiveRoomStreams({ audio: null, camera: null, screen: null });
      return;
    }
    const local = this.call.participants().local;
    if (!local) return;
    const a = local.tracks?.audio?.persistentTrack;
    const v = local.tracks?.video?.persistentTrack;
    const s = local.tracks?.screenVideo?.persistentTrack;
    setActiveRoomStreams({
      audio: a && local.tracks?.audio?.state === 'sendable' ? new MediaStream([a]) : null,
      camera: v && local.tracks?.video?.state === 'sendable' ? new MediaStream([v]) : null,
      screen: s && local.tracks?.screenVideo?.state === 'sendable' ? new MediaStream([s]) : null
    });
  }

  private emitParticipants(): void {
    this.emitter.emit('participants', this.getParticipants());
  }
}
